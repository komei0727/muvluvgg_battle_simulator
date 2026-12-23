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
import { createBattleId } from "../../shared/ids.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import type { BattleUnit } from "../model/battle-unit.js";
import { CandidateDiagnostics } from "../model/candidate-diagnostics.js";
import { ResolutionExecutionGuard } from "../model/resolution-execution-guard.js";
import { EventRecorder } from "../events/event-recorder.js";
import { CandidateDiagnosticScope } from "../triggering/candidate-diagnostic-scope.js";
import { createEmptyPassiveActivationGuard } from "../triggering/passive-activation-guard.js";
import type { EventProcessingScope } from "../triggering/resolve-passive-chain.js";
import type { RecordedTriggerEvent } from "../triggering/trigger-event.js";
import { BattleEventProcessor } from "./battle-event-processor.js";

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

function countingSkill(): SkillDefinition {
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
        trigger: ON_TURN_STARTED,
        amount: 1,
      },
    ],
  };
}

function setup(
  overrides: {
    readonly definitions?: Partial<BattleDefinitions>;
    readonly currentPp?: number;
  } = {},
) {
  const skill = countingSkill();
  const definitions: BattleDefinitions = {
    ...definitionsOf(
      new Map([[UNIT_ID, unitDefinitionOf(UNIT_ID, [skill.skillDefinitionId])]]),
      new Map([[skill.skillDefinitionId, skill]]),
    ),
    ...overrides.definitions,
  };
  let units: readonly BattleUnit[] = [
    unit("COUNTING", "ALLY", { unitDefinitionId: UNIT_ID, currentPp: overrides.currentPp ?? 3 }),
  ];
  const recorder = new EventRecorder(createBattleId("B_PROCESSOR"));
  const turnStarted = recordTurnStarted(recorder);
  const diagnostics = new CandidateDiagnostics({ catalogRevision: "rev" });
  const processor = new BattleEventProcessor({
    definitions,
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
  });
  const process = (scope: EventProcessingScope, caused: RecordedTriggerEvent[] = []) =>
    processor.process(processor.toTriggerEvent(turnStarted), {
      scope,
      dispatch: "IMMEDIATE",
      resolveCaused: (event) => caused.push(event),
      getActivationGuard: createEmptyPassiveActivationGuard,
    });
  const counterValue = () => units[0]!.skillCounters?.[skill.skillDefinitionId]?.[COUNTER]?.value;
  return { skill, process, counterValue, diagnostics, recorder };
}

describe("BattleEventProcessor (決定B1・B2)", () => {
  it("UT-R-EFF-11-031 [R-EFF-11, R-PS-01]: カウンター更新を記録して制御側へ渡した後、発動せずに候補を返す", () => {
    const { skill, process, counterValue, recorder } = setup();
    const caused: RecordedTriggerEvent[] = [];

    const opportunity = process("ACTION", caused);

    expect(caused.map(({ eventType }) => eventType)).toEqual(["RuntimeCounterChanged"]);
    expect(counterValue()).toBe(1);
    expect(opportunity.candidates.map((c) => c.skillDefinition.skillDefinitionId)).toEqual([
      skill.skillDefinitionId,
    ]);
    expect(recorder.getEvents().map(({ eventType }) => eventType)).toEqual([
      "TurnStarted",
      "RuntimeCounterChanged",
    ]);
  });

  it("UT-R-EFF-11-032 [R-EFF-11]: 連鎖が発行したイベントのSkillRuntimeカウンターは、発動処理の個別更新へ任せる", () => {
    const { process, counterValue } = setup();
    const caused: RecordedTriggerEvent[] = [];

    process("CHAIN", caused);

    expect(caused).toEqual([]);
    expect(counterValue()).toBeUndefined();
  });

  it("UT-DIAG-005 (決定A11-10): 検出した候補に、一致した発動条件の定義内の位置を添える", () => {
    const { process, diagnostics } = setup();

    process("CHAIN");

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

    const opportunity = process("CHAIN");

    expect(opportunity.memoryCandidates).toEqual([]);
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
