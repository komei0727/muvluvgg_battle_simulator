import { describe, expect, it } from "vitest";
import {
  definitionsOf,
  passiveSkillOf,
  recordTurnStarted,
  unit,
  unitDefinitionOf,
} from "../../../testing/fixtures/passive-activation-runtime.js";
import {
  createEffectActionDefinitionId,
  createMemoryDefinitionId,
  createRuntimeCounterId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { MemoryDefinition } from "../../catalog/definitions/memory-definition.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import { createEffectInstanceId } from "../../shared/event-ids.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import type { BattleUnit } from "../model/battle-unit.js";
import { CandidateDiagnostics } from "../model/candidate-diagnostics.js";
import { ResolutionExecutionGuard } from "../model/resolution-execution-guard.js";
import { EventRecorder } from "../events/event-recorder.js";
import { CandidateDiagnosticScope } from "../triggering/candidate-diagnostic-scope.js";
import { createEmptyPassiveActivationGuard } from "../triggering/passive-activation-guard.js";
import type { RecordedTriggerEvent } from "../triggering/trigger-event.js";
import { BattleEventProcessor } from "./battle-event-processor.js";
import { indexedInputs } from "../../../testing/fixtures/indexed-resolution.js";

const COUNTER = createRuntimeCounterId("CNT_TURNS");
const UNIT_ID = createUnitDefinitionId("UNIT_COUNTING");
const ON_TURN_STARTED = {
  eventType: "TurnStarted",
  category: "FACT",
  sourceSelector: "ANY",
  targetSelector: "ANY",
  condition: { kind: "TRUE" },
} as const;

function memoryOf(
  id: string,
  triggeredEffects: MemoryDefinition["triggeredEffects"],
): MemoryDefinition {
  return {
    memoryDefinitionId: createMemoryDefinitionId(id),
    triggeredEffects,
    metadata: { displayName: id, tags: [] },
  };
}

function countingSkill(
  counterTrigger: SkillDefinition["triggers"][number] = ON_TURN_STARTED,
): SkillDefinition {
  return {
    ...passiveSkillOf("SKL_COUNTING", {
      ppCost: 1,
      triggers: [{ ...ON_TURN_STARTED, eventType: "TurnCompleted" }, ON_TURN_STARTED],
    }),
    counterUpdates: [
      {
        kind: "INCREMENT",
        counter: COUNTER,
        scope: "SKILL_RUNTIME",
        trigger: counterTrigger,
        amount: 1,
      },
    ],
  };
}

function setup(
  overrides: {
    readonly definitions?: Partial<BattleDefinitions>;
    readonly currentPp?: number;
    readonly effects?: readonly AppliedEffect[];
    readonly counts?: false;
    readonly triggers?: SkillDefinition["triggers"];
    readonly counterTrigger?: SkillDefinition["triggers"][number];
  } = {},
) {
  const counting = {
    ...countingSkill(overrides.counterTrigger),
    ...(overrides.triggers !== undefined ? { triggers: overrides.triggers } : {}),
  };
  const skill = overrides.counts === false ? { ...counting, counterUpdates: [] } : counting;
  const definitions: BattleDefinitions = {
    ...definitionsOf(
      new Map([[UNIT_ID, unitDefinitionOf(UNIT_ID, [skill.skillDefinitionId])]]),
      new Map([[skill.skillDefinitionId, skill]]),
    ),
    ...overrides.definitions,
  };
  let units: readonly BattleUnit[] = [
    {
      ...unit("COUNTING", "ALLY", {
        unitDefinitionId: UNIT_ID,
        currentPp: overrides.currentPp ?? 3,
      }),
      appliedEffects: overrides.effects ?? [],
    },
  ];
  const recorder = new EventRecorder(createBattleId("B_PROCESSOR"));
  const turnStarted = recordTurnStarted(recorder);
  const diagnostics = new CandidateDiagnostics({ catalogRevision: "rev" });
  const processor = new BattleEventProcessor({
    definitions: indexedInputs(definitions, units),
    recorder,
    turnNumber: 1,
    cycleNumber: 0,
    resolutionScopeId: turnStarted.resolutionScopeId,
    rootEventId: turnStarted.eventId,
    executionGuard: new ResolutionExecutionGuard({
      maxPassiveDepth: 8,
      maxEffectsPerScope: 10,
      maxEffectRuntimeCounterDepth: 10,
    }),
    activeEffectSequenceResolutions: new Map(),
    diagnostics: new CandidateDiagnosticScope(diagnostics, turnStarted.resolutionScopeId),
    getUnits: () => units,
    setUnits: (next) => {
      units = next;
    },
    exercise: undefined,
  });
  const process = (
    caused: RecordedTriggerEvent[] = [],
    overrides: Partial<RecordedTriggerEvent> = {},
  ) =>
    processor.process(
      { ...processor.toTriggerEvent(turnStarted), ...overrides },
      {
        dispatchOf: () => "IMMEDIATE",
        resolveCaused: (event) => caused.push(event),
        getActivationGuard: createEmptyPassiveActivationGuard,
      },
    );
  const counterValue = () => units[0]!.skillCounters?.[skill.skillDefinitionId]?.[COUNTER]?.value;
  return { skill, process, counterValue, diagnostics, recorder };
}

describe("BattleEventProcessor (決定B1・B2)", () => {
  it("UT-R-EFF-11-031 [R-EFF-11, R-PS-01]: 直接のカウンター更新を適用し、発動せずに候補を原因の機会へまとめて返す", () => {
    const { skill, process, counterValue, recorder } = setup();
    const caused: RecordedTriggerEvent[] = [];

    const processed = process(caused);

    expect(caused).toEqual([]);
    expect(counterValue()).toBe(1);
    expect(
      processed.origin.candidates.map((c) => [
        c.skillDefinition.skillDefinitionId,
        c.triggerEvent.eventType,
      ]),
    ).toEqual([[skill.skillDefinitionId, "TurnStarted"]]);
    expect([processed.preceding, processed.derived]).toEqual([[], []]);
    expect(recorder.getEvents().map(({ eventType }) => eventType)).toEqual([
      "TurnStarted",
      "RuntimeCounterChanged",
    ]);
  });

  it("UT-R-EFF-11-049 [R-EFF-09, R-EFF-11]: 契機に該当するPS・メモリーが無くても、カウンター更新と特殊失効は行う", () => {
    const actionId = createEffectActionDefinitionId("ACT_EXPIRING");
    const expiring: AppliedEffect = {
      effectInstanceId: createEffectInstanceId("EFFECT_EXPIRING"),
      effectActionDefinitionId: actionId,
      kindKey: effectKindKeyFromDefinitionId(actionId),
      duplicate: true,
      sourceUnitId: createBattleUnitId("COUNTING"),
      targetUnitId: createBattleUnitId("COUNTING"),
      magnitude: 0,
      categories: ["BUFF"],
      duration: {
        definition: {
          dispellable: true,
          linkedEffectGroupId: null,
          expiration: {
            conditions: [{ kind: "EVENT_PAYLOAD", field: "turnNumber", op: "EQ", value: 1 }],
          },
        },
        counters: {},
      },
      appliedTurnNumber: 1,
    };
    const { process, counterValue, recorder } = setup({ effects: [expiring], triggers: [] });

    const processed = process();

    expect(processed.origin.candidates).toEqual([]);
    expect(counterValue()).toBe(1);
    expect(recorder.getEvents().map(({ eventType }) => eventType)).toEqual(
      expect.arrayContaining(["RuntimeCounterChanged", "EffectExpired"]),
    );
  });

  it("UT-R-EFF-11-032 [R-EFF-08, R-EFF-09, R-EFF-11]: 原因自身による失効は、カウンター更新が無ければ1件ずつ制御側へ渡し、あれば発動させずに原因より前の機会として返す", () => {
    const actionId = createEffectActionDefinitionId("ACT_EXPIRING");
    const expiring: AppliedEffect = {
      effectInstanceId: createEffectInstanceId("EFFECT_EXPIRING"),
      effectActionDefinitionId: actionId,
      kindKey: effectKindKeyFromDefinitionId(actionId),
      duplicate: true,
      sourceUnitId: createBattleUnitId("COUNTING"),
      targetUnitId: createBattleUnitId("COUNTING"),
      magnitude: 0,
      categories: ["BUFF"],
      duration: {
        definition: {
          dispellable: true,
          linkedEffectGroupId: null,
          // 原因（TurnStarted）だけに成立し、更新イベントには成立しない。
          expiration: {
            conditions: [{ kind: "EVENT_PAYLOAD", field: "turnNumber", op: "EQ", value: 1 }],
          },
        },
        counters: {},
      },
      appliedTurnNumber: 1,
    };

    const withoutUpdate = setup({ effects: [expiring], counts: false });
    const caused: RecordedTriggerEvent[] = [];
    expect(withoutUpdate.process(caused).preceding).toEqual([]);
    expect(caused.map(({ eventType }) => eventType)).toEqual(["EffectExpired"]);

    const withUpdate = setup({ effects: [expiring] });
    const held: RecordedTriggerEvent[] = [];
    const processed = withUpdate.process(held);
    expect(held).toEqual([]);
    expect(processed.preceding.map(({ event }) => event.eventType)).toEqual(
      caused.map(({ eventType }) => eventType),
    );
    expect(processed.derived).toEqual([]);
  });

  it("UT-R-EFF-11-047 [R-EFF-09, R-EFF-11, R-PS-01]: 更新による連動失効では、子の失効への候補を親が残っている盤面で検出する", () => {
    const linkedEffect = (
      id: string,
      definition: Partial<AppliedEffect["duration"]["definition"]>,
    ): AppliedEffect => {
      const actionId = createEffectActionDefinitionId(`ACT_${id}`);
      return {
        effectInstanceId: createEffectInstanceId(id),
        effectActionDefinitionId: actionId,
        kindKey: effectKindKeyFromDefinitionId(actionId),
        duplicate: true,
        sourceUnitId: createBattleUnitId("COUNTING"),
        targetUnitId: createBattleUnitId("COUNTING"),
        magnitude: 0,
        categories: ["BUFF"],
        duration: {
          definition: { dispellable: true, linkedEffectGroupId: "GROUP_LINKED", ...definition },
          counters: {},
        },
        appliedTurnNumber: 1,
      };
    };
    const child = linkedEffect("EFFECT_CHILD", { linkedEffectGroupRole: "CHILD" });
    const parent = linkedEffect("EFFECT_PARENT", {
      linkedEffectGroupRole: "PARENT",
      counterUpdates: [
        {
          kind: "INCREMENT",
          counter: COUNTER,
          scope: "APPLIED_EFFECT",
          trigger: ON_TURN_STARTED,
          amount: 1,
        },
      ],
      expiration: {
        conditions: [{ kind: "RUNTIME_COUNTER", counter: COUNTER, op: "GTE", value: 1 }],
      },
    });
    const { process } = setup({
      counts: false,
      effects: [parent, child],
      triggers: [
        {
          ...ON_TURN_STARTED,
          eventType: "EffectExpired",
          condition: {
            kind: "TARGET_EFFECT_COUNT",
            target: { kind: "TRIGGER_TARGET" },
            categories: ["BUFF"],
            op: "EQ",
            value: 1,
          },
        },
      ],
    });

    const { derived } = process();

    expect(
      derived.map(({ event, candidates }) => [event.payload.effectInstanceId, candidates.length]),
    ).toEqual([["EFFECT_CHILD", 1]]);
  });

  it.each([
    ["ResourcesRecovered", "FACT", {}],
    ["ResourceChanged", "FACT", { reason: "TURN_RECOVERY" }],
    ["ActionQueueCreated", "FACT", {}],
    ["ActionQueueReordered", "FACT", {}],
    ["CooldownStarted", "FACT", {}],
    ["BattleCompleted", "FACT", {}],
    ["DamageCalculated", "FACT", {}],
    ["EffectDurationReduced", "FACT", {}],
    ["UnitRevived", "FACT", {}],
    ["ExerciseScoreAccumulated", "FACT", {}],
    ["ExerciseScoreDeducted", "FACT", {}],
    ["FormationDefeated", "FACT", {}],
    ["EffectStepStarting", "TIMING", {}],
    ["EffectActionStarting", "TIMING", {}],
    ["DamageWillBeApplied", "TIMING", {}],
  ] as const)(
    "UT-R-PS-01-177-%s [R-PS-01, R-MEM-01, R-EFF-11]: 契機にできないイベントではPS・メモリーを照合せず、カウンター更新だけを行う",
    (eventType, category, payload) => {
      const trigger = { ...ON_TURN_STARTED, eventType, category };
      const { process, diagnostics, counterValue } = setup({
        triggers: [trigger],
        counterTrigger: trigger,
        definitions: {
          memoriesBySide: {
            ALLY: [
              memoryOf("MEM_OBSERVER", [
                { trigger, effectSequence: { targetBindings: [], steps: [] } },
              ]),
            ],
            ENEMY: [],
          },
        },
      });

      const { origin } = process([], { eventType, category, payload });

      expect(origin.candidates).toEqual([]);
      expect(origin.memoryCandidates).toEqual([]);
      expect(diagnostics.report().entries).toEqual([]);
      expect(counterValue()).toBe(1);
    },
  );

  it("UT-DIAG-005 (決定A11-10): 検出した候補に、一致した発動条件の定義内の位置を添える", () => {
    const { process, diagnostics } = setup();

    process();

    expect(diagnostics.report().entries).toMatchObject([
      {
        kind: "PassiveCandidateDetected",
        subject: { kind: "PASSIVE", matchedTriggerIndex: 1 },
        trigger: { eventType: "TurnStarted", sequence: 1 },
      },
    ]);
  });

  it("UT-DIAG-006 (決定B29): 必須の契機情報が無いメモリーは、陣営・装備枠・効果の位置と不足した情報を添えて除外する", () => {
    const actionId = createEffectActionDefinitionId("ACT_UNUSED");
    const triggeredEffect = {
      trigger: ON_TURN_STARTED,
      effectSequence: {
        targetBindings: [],
        steps: [
          {
            kind: "ACTION",
            stepCondition: { kind: "TRUE" },
            targetCondition: { kind: "TRUE" },
            target: { kind: "TRIGGER_SOURCE" },
            actions: [{ effectActionDefinitionId: actionId }],
          },
        ],
      },
    } as const;
    const { process, diagnostics } = setup({
      currentPp: 0,
      definitions: {
        memoriesBySide: {
          ALLY: [],
          ENEMY: [memoryOf("MEM_EMPTY", []), memoryOf("MEM_SOURCE", [triggeredEffect])],
        },
      },
    });

    const { origin } = process();

    expect(origin.memoryCandidates).toEqual([]);
    expect(diagnostics.report().entries).toMatchObject([
      { kind: "PassiveCandidateSuppressed", stage: "DETECTION", reason: "INSUFFICIENT_PP" },
      {
        kind: "MemoryCandidateSuppressed",
        stage: "DETECTION",
        subject: {
          kind: "MEMORY",
          side: "ENEMY",
          memoryIndex: 1,
          memoryDefinitionId: "MEM_SOURCE",
          triggeredEffectIndex: 0,
        },
        reason: "REQUIRED_CONTEXT_UNAVAILABLE",
        missingContext: "SOURCE_UNIT",
      },
    ]);
  });
});
