import { describe, expect, it } from "vitest";
import {
  contextOf,
  definitionsOf,
  passiveSkillOf,
  recordTurnStarted,
  statusEffectAction,
  unit,
  unitDefinitionOf,
} from "../../../testing/fixtures/passive-activation-runtime.js";
import {
  createEffectActionDefinitionId,
  createMemoryDefinitionId,
  createRuntimeCounterId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { MemoryDefinition } from "../../catalog/definitions/memory-definition.js";
import type { RuntimeCounterUpdateDefinition } from "../../catalog/definitions/runtime-counter-update-definition.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { TriggerDefinition } from "../../catalog/definitions/trigger-definition.js";
import { createActionId, createEffectInstanceId } from "../../shared/event-ids.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import { EventRecorder } from "../events/event-recorder.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import type { BattleUnit } from "../model/battle-unit.js";
import { PassiveActivationRuntime } from "../../../testing/fixtures/indexed-resolution.js";

const HITS = createRuntimeCounterId("RUNTIME_COUNTER_OPP_HITS");
const FOLLOW = createRuntimeCounterId("RUNTIME_COUNTER_OPP_FOLLOW");
const CURSE = createRuntimeCounterId("RUNTIME_COUNTER_OPP_CURSE");
const PARENT_FOLLOW = createRuntimeCounterId("RUNTIME_COUNTER_OPP_PARENT_FOLLOW");
const HOLDER = createBattleUnitId("HOLDER");
const ENEMY = createBattleUnitId("ENEMY");

const TRUE = { kind: "TRUE" } as const;

function on(eventType: string, condition: ConditionDefinition = TRUE): TriggerDefinition {
  return {
    eventType,
    category: "FACT",
    sourceSelector: "ANY",
    targetSelector: "ANY",
    condition,
  };
}

/** `counter`の更新イベントだけに一致する契機。 */
function onCounter(counter: string, extra: readonly ConditionDefinition[] = []): TriggerDefinition {
  return on("RuntimeCounterChanged", {
    kind: "AND",
    conditions: [{ kind: "EVENT_PAYLOAD", field: "counter", op: "EQ", value: counter }, ...extra],
  });
}

function counterIs(counter: typeof HITS, value: number): ConditionDefinition {
  return { kind: "RUNTIME_COUNTER", counter, op: "EQ", value };
}

function increment(
  counter: typeof HITS,
  amount: number,
  trigger: TriggerDefinition,
  scope: RuntimeCounterUpdateDefinition["scope"] = "SKILL_RUNTIME",
): RuntimeCounterUpdateDefinition {
  return { kind: "INCREMENT", counter, scope, trigger, amount };
}

function ps(
  id: string,
  triggers: readonly TriggerDefinition[],
  overrides: {
    readonly counterUpdates?: readonly RuntimeCounterUpdateDefinition[];
    readonly traits?: Partial<SkillDefinition["traits"]>;
    readonly ppCost?: number;
  } = {},
): SkillDefinition {
  const base = passiveSkillOf(id, { ppCost: overrides.ppCost ?? 1, triggers });
  return {
    ...base,
    counterUpdates: overrides.counterUpdates ?? [],
    traits: { ...base.traits, ...overrides.traits },
  };
}

function effectWithCounter(
  id: string,
  definition: Partial<AppliedEffect["duration"]["definition"]>,
): AppliedEffect {
  const actionId = createEffectActionDefinitionId(`ACT_${id}`);
  return {
    effectInstanceId: createEffectInstanceId(id),
    effectActionDefinitionId: actionId,
    kindKey: effectKindKeyFromDefinitionId(actionId),
    duplicate: true,
    sourceUnitId: ENEMY,
    targetUnitId: HOLDER,
    magnitude: 0,
    categories: ["DEBUFF"],
    duration: {
      definition: { dispellable: true, linkedEffectGroupId: null, ...definition },
      counters: {},
    },
    appliedTurnNumber: 1,
  };
}

interface Owner {
  readonly id: string;
  readonly actionSpeed?: number;
  readonly currentPp?: number;
  readonly skills: readonly SkillDefinition[];
  readonly effects?: readonly AppliedEffect[];
}

function setup(
  owners: readonly Owner[],
  options: {
    readonly memories?: readonly MemoryDefinition[];
    readonly effectActions?: readonly EffectActionDefinition[];
  } = {},
) {
  const unitDefinitions = owners.map((owner) =>
    unitDefinitionOf(
      createUnitDefinitionId(`UNIT_${owner.id}`),
      owner.skills.map((skill) => skill.skillDefinitionId),
    ),
  );
  const enemyDefinition = unitDefinitionOf(createUnitDefinitionId("UNIT_ENEMY"), []);
  const definitions = {
    ...definitionsOf(
      new Map(
        [...unitDefinitions, enemyDefinition].map((definition) => [
          definition.unitDefinitionId,
          definition,
        ]),
      ),
      new Map(
        owners.flatMap((owner) =>
          owner.skills.map((skill) => [skill.skillDefinitionId, skill] as const),
        ),
      ),
      new Map(
        (options.effectActions ?? []).map((action) => [action.effectActionDefinitionId, action]),
      ),
    ),
    memoriesBySide: { ALLY: options.memories ?? [], ENEMY: [] },
  };
  const allies: BattleUnit[] = owners.map((owner) => {
    const built = unit(owner.id, "ALLY", {
      unitDefinitionId: createUnitDefinitionId(`UNIT_${owner.id}`),
      currentPp: owner.currentPp ?? 3,
    });
    return {
      ...built,
      combatStats: { ...built.combatStats, actionSpeed: owner.actionSpeed ?? 10 },
      appliedEffects: owner.effects ?? [],
    };
  });
  const units = [
    ...allies,
    unit("ENEMY", "ENEMY", { unitDefinitionId: enemyDefinition.unitDefinitionId }),
  ];
  const recorder = new EventRecorder(createBattleId("B_COUNTER_OPPORTUNITY"));
  const turnStarted = recordTurnStarted(recorder);
  const runtime = new PassiveActivationRuntime(
    contextOf(recorder, definitions, turnStarted, createActionId("B_1:action:1")),
    units,
  );
  const hit = (): BattleDomainEvent =>
    recorder.record({
      eventType: "DamageApplied",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 1,
      actionId: createActionId("B_1:action:1"),
      skillUseId: recorder.nextSkillUseId(),
      resolutionScopeId: turnStarted.resolutionScopeId,
      rootEventId: turnStarted.eventId,
      sourceUnitId: ENEMY,
      targetUnitIds: [HOLDER],
      targetMaximumHp: { [HOLDER]: 100 },
      payload: {
        effectActionDefinitionId: createEffectActionDefinitionId("ACT_HIT"),
        hitIndex: 1,
        targetUnitId: HOLDER,
        calculatedDamage: 10,
        hpDirectDamage: 0,
        typedShieldAbsorbed: 0,
        untypedShieldAbsorbed: 0,
        subUnitAbsorbed: 0,
        discardedDamage: 0,
        hitPointDamage: 10,
        hpBefore: 100,
        hpAfter: 90,
        defeated: false,
      },
    });
  const notify = (event: BattleDomainEvent) => runtime.onFactEvent(event, runtime.currentUnits);
  const changes = (counter: string) =>
    recorder
      .getEvents()
      .flatMap((event) =>
        event.eventType === "RuntimeCounterChanged" && event.payload.counter === counter
          ? [[event.payload.before, event.payload.after]]
          : [],
      );
  /** 発動順に、スキルIDと採用された契機の種別。 */
  const activations = () => {
    const events = recorder.getEvents();
    return events.flatMap((event) =>
      event.eventType === "PassiveActivated"
        ? [
            [
              event.payload.skillDefinitionId as string,
              events.find((candidate) => candidate.eventId === event.payload.triggerEventId)
                ?.eventType,
            ],
          ]
        : [],
    );
  };
  return { runtime, recorder, turnStarted, hit, notify, changes, activations };
}

/** 被弾で`HITS`を1進めるだけの、発動しないPS。 */
const COUNTS_HITS = ps("SKL_COUNTS_HITS", [on("BattleStarted")], {
  counterUpdates: [increment(HITS, 1, on("DamageApplied"))],
});

describe("カウンター更新と発動機会 (決定A6・B10〜B15)", () => {
  it("UT-R-EFF-11-033 [R-EFF-11]: 同じ原因に一致した定義を配列順に1回ずつ適用し、同じイベントが再び届いても更新しない", () => {
    const skill = ps("SKL_TWO_UPDATES", [on("BattleStarted")], {
      counterUpdates: [
        increment(HITS, 1, on("DamageApplied")),
        increment(HITS, 2, on("DamageApplied")),
      ],
    });
    const { hit, notify, changes } = setup([{ id: "HOLDER", skills: [skill] }]);

    const first = hit();
    notify(first);
    notify(first);
    expect(changes(HITS)).toEqual([
      [0, 1],
      [1, 3],
    ]);

    notify(hit());
    expect(changes(HITS)).toEqual([
      [0, 1],
      [1, 3],
      [3, 4],
      [4, 6],
    ]);
  });

  it("UT-R-EFF-11-034 [R-EFF-11, R-PS-01]: 各更新の候補はその更新直後の値で、原因の候補は直接更新をすべて終えた値で判定する", () => {
    const updates = [
      increment(HITS, 1, on("DamageApplied")),
      increment(HITS, 2, on("DamageApplied")),
    ];
    const skillAt = (id: string, trigger: TriggerDefinition) =>
      ps(id, [trigger], { counterUpdates: updates });
    const { hit, notify, activations } = setup([
      {
        id: "HOLDER",
        currentPp: 3,
        skills: [
          skillAt("SKL_CAUSE_AT_1", on("DamageApplied", counterIs(HITS, 1))),
          skillAt("SKL_CAUSE_AT_3", on("DamageApplied", counterIs(HITS, 3))),
          skillAt("SKL_CHANGE_AT_1", onCounter(HITS, [counterIs(HITS, 1)])),
        ],
      },
    ]);

    notify(hit());

    expect(activations()).toEqual([
      ["SKL_CAUSE_AT_3", "DamageApplied"],
      ["SKL_CHANGE_AT_1", "RuntimeCounterChanged"],
    ]);
  });

  it("UT-R-EFF-11-035 [R-PS-02, R-EFF-11]: 原因と直接更新に反応する同じユニットのPSは、契機の種別によらず定義順に発動する", () => {
    const reactsToCause = (id: string) => ps(id, [on("DamageApplied")]);
    const reactsToChange = (id: string) => ps(id, [onCounter(HITS)]);
    const causeFirst = setup([
      {
        id: "HOLDER",
        skills: [reactsToCause("SKL_CAUSE"), reactsToChange("SKL_CHANGE"), COUNTS_HITS],
      },
    ]);
    causeFirst.notify(causeFirst.hit());
    expect(causeFirst.activations().map(([id]) => id)).toEqual(["SKL_CAUSE", "SKL_CHANGE"]);

    const changeFirst = setup([
      {
        id: "HOLDER",
        skills: [reactsToChange("SKL_CHANGE"), reactsToCause("SKL_CAUSE"), COUNTS_HITS],
      },
    ]);
    changeFirst.notify(changeFirst.hit());
    expect(changeFirst.activations().map(([id]) => id)).toEqual(["SKL_CHANGE", "SKL_CAUSE"]);
  });

  it("UT-R-EFF-11-036 [R-PS-02, R-EFF-11]: 別ユニットのPSは、直接更新への反応も含めて行動速度順に発動する", () => {
    const { hit, notify, activations } = setup([
      { id: "HOLDER", actionSpeed: 5, skills: [ps("SKL_SLOW", [onCounter(HITS)]), COUNTS_HITS] },
      { id: "FAST", actionSpeed: 20, skills: [ps("SKL_FAST", [on("DamageApplied")])] },
    ]);

    notify(hit());

    expect(activations().map(([id]) => id)).toEqual(["SKL_FAST", "SKL_SLOW"]);
  });

  it("UT-R-EFF-11-037 [R-PS-07, R-EFF-11]: 原因と直接更新の両方に一致したPSは、発行連番が最小の原因を契機に1回だけ発動する", () => {
    const { hit, notify, activations } = setup([
      {
        id: "HOLDER",
        skills: [ps("SKL_BOTH", [onCounter(HITS), on("DamageApplied")]), COUNTS_HITS],
      },
    ]);

    notify(hit());

    expect(activations()).toEqual([["SKL_BOTH", "DamageApplied"]]);
  });

  it("UT-R-EFF-11-038 [R-PS-03, R-EFF-11]: 原因と直接更新への反応は、同時発動制限の枠を共有する", () => {
    const limited = { traits: { simultaneousActivationLimited: true } };
    const { hit, notify, activations } = setup([
      {
        id: "HOLDER",
        skills: [
          ps("SKL_LIMITED_CAUSE", [on("DamageApplied")], limited),
          ps("SKL_LIMITED_CHANGE", [onCounter(HITS)], limited),
          COUNTS_HITS,
        ],
      },
    ]);

    notify(hit());

    expect(activations().map(([id]) => id)).toEqual(["SKL_LIMITED_CAUSE"]);
  });

  it("UT-R-EFF-11-039 [R-EFF-11, R-PS-01]: 二次更新は直接更新と原因の候補検出の後に適用し、その反応は元の機会を終えてから発動する", () => {
    const counting = ps("SKL_STAGED", [on("DamageApplied", counterIs(HITS, 1))], {
      counterUpdates: [
        increment(FOLLOW, 1, on("DamageApplied")),
        increment(HITS, 10, onCounter(FOLLOW)),
        increment(HITS, 1, on("DamageApplied")),
      ],
    });
    const { hit, notify, changes, activations, recorder } = setup([
      { id: "HOLDER", actionSpeed: 5, skills: [counting] },
      {
        id: "FAST",
        actionSpeed: 20,
        skills: [
          ps("SKL_SECONDARY", [
            onCounter(HITS, [{ kind: "EVENT_PAYLOAD", field: "after", op: "EQ", value: 11 }]),
          ]),
        ],
      },
    ]);

    notify(hit());

    expect(changes(HITS)).toEqual([
      [0, 1],
      [1, 11],
    ]);
    expect(activations().map(([id]) => id)).toEqual(["SKL_STAGED", "SKL_SECONDARY"]);
    const types = recorder.getEvents().map((event) => event.eventType);
    expect(types.lastIndexOf("RuntimeCounterChanged")).toBeLessThan(
      types.indexOf("PassiveActivated"),
    );
  });

  it("UT-R-EFF-11-040 [R-EFF-08, R-EFF-11]: 更新で失効した効果へは残りの更新を適用せず、反応は元の機会→失効→二次更新の順に発動する", () => {
    const curse = effectWithCounter("EFFECT_CURSE", {
      counterUpdates: [
        increment(CURSE, 1, on("DamageApplied"), "APPLIED_EFFECT"),
        increment(CURSE, 1, on("DamageApplied"), "APPLIED_EFFECT"),
      ],
      expiration: {
        conditions: [{ kind: "RUNTIME_COUNTER", counter: CURSE, op: "GTE", value: 1 }],
      },
    });
    const { hit, notify, changes, activations, runtime } = setup([
      {
        id: "HOLDER",
        actionSpeed: 5,
        effects: [curse],
        skills: [
          ps("SKL_ORIGIN", [on("DamageApplied")], {
            counterUpdates: [increment(FOLLOW, 1, onCounter(CURSE))],
          }),
        ],
      },
      {
        id: "FAST",
        actionSpeed: 20,
        skills: [
          ps("SKL_SECONDARY", [onCounter(FOLLOW)]),
          ps("SKL_EXPIRED", [on("EffectExpired")]),
        ],
      },
    ]);

    notify(hit());

    expect(changes(CURSE)).toEqual([[0, 1]]);
    expect(runtime.currentUnits[0]!.appliedEffects).toEqual([]);
    expect(activations()).toEqual([
      ["SKL_ORIGIN", "DamageApplied"],
      ["SKL_EXPIRED", "EffectExpired"],
      ["SKL_SECONDARY", "RuntimeCounterChanged"],
    ]);
  });

  it("UT-R-EFF-11-041 [R-EFF-11, R-ATM-01]: 効果処理中に保留した場合も、解除後は元の機会→失効の順に発動する", () => {
    const curse = effectWithCounter("EFFECT_CURSE", {
      counterUpdates: [increment(CURSE, 1, on("DamageApplied"), "APPLIED_EFFECT")],
      expiration: {
        conditions: [{ kind: "RUNTIME_COUNTER", counter: CURSE, op: "GTE", value: 1 }],
      },
    });
    const { hit, runtime, activations } = setup([
      {
        id: "HOLDER",
        actionSpeed: 5,
        effects: [curse],
        skills: [ps("SKL_ORIGIN", [on("DamageApplied")])],
      },
      { id: "FAST", actionSpeed: 20, skills: [ps("SKL_EXPIRED", [on("EffectExpired")])] },
    ]);

    runtime.beginEffectProcessingPhase();
    const event = hit();
    runtime.onFactEvent(event, runtime.currentUnits);
    expect(activations()).toEqual([]);
    runtime.drainEffectProcessingPhase(event.eventId);

    expect(activations().map(([id]) => id)).toEqual(["SKL_ORIGIN", "SKL_EXPIRED"]);
  });

  it("UT-R-EFF-11-042 [R-PS-07, R-EFF-11]: firstTriggerOnlyは最小連番の一致だけを使い、発動できなくても直接更新への一致へ振り替えない", () => {
    const firstOnly = ps("SKL_FIRST_ONLY", [on("DamageApplied"), onCounter(HITS)], {
      traits: { firstTriggerOnly: true },
    });
    const exhausted = setup([{ id: "HOLDER", currentPp: 0, skills: [firstOnly, COUNTS_HITS] }]);
    exhausted.notify(exhausted.hit());
    // 最初の一致で使い切っているため、同じスコープでPPが戻っても次の被弾には反応しない。
    exhausted.runtime.onFactEvent(
      exhausted.hit(),
      exhausted.runtime.currentUnits.map((held) => ({ ...held, currentPp: 3 })),
    );
    expect(exhausted.activations()).toEqual([]);

    const payable = setup([{ id: "HOLDER", skills: [firstOnly, COUNTS_HITS] }]);
    payable.notify(payable.hit());
    payable.notify(payable.hit());
    expect(payable.activations()).toEqual([["SKL_FIRST_ONLY", "DamageApplied"]]);
  });

  it("UT-R-EFF-11-043 [R-MEM-02, R-EFF-11]: メモリー候補は機会全体で装備順・効果定義順に並べ、同じ効果でも契機ごとに残す", () => {
    const actionId = createEffectActionDefinitionId("ACT_MEMORY_STEALTH");
    const effectSequence: MemoryDefinition["triggeredEffects"][number]["effectSequence"] = {
      targetBindings: [],
      steps: [
        {
          kind: "ACTION",
          stepCondition: TRUE,
          targetCondition: TRUE,
          target: { kind: "TRIGGER_TARGET" },
          actions: [{ effectActionDefinitionId: actionId }],
        },
      ],
    };
    const memory = (id: string, triggers: readonly TriggerDefinition[]): MemoryDefinition => ({
      memoryDefinitionId: createMemoryDefinitionId(id),
      triggeredEffects: triggers.map((trigger) => ({ trigger, effectSequence })),
      metadata: { displayName: id, tags: [] },
    });
    const counterUpdates = [
      increment(HITS, 1, on("DamageApplied")),
      increment(HITS, 1, on("DamageApplied")),
    ];
    const { hit, notify, recorder } = setup(
      [
        {
          id: "HOLDER",
          skills: [ps("SKL_COUNTS_TWICE", [on("BattleStarted")], { counterUpdates })],
        },
      ],
      {
        memories: [
          memory("MEM_FIRST", [onCounter(HITS), on("DamageApplied")]),
          memory("MEM_SECOND", [on("DamageApplied")]),
        ],
        effectActions: [statusEffectAction("ACT_MEMORY_STEALTH", 1)],
      },
    );

    notify(hit());

    expect(
      recorder
        .getEvents()
        .flatMap((event) =>
          event.eventType === "MemoryTriggered"
            ? [
                [
                  event.payload.memoryDefinitionId as string,
                  recorder.getEvents().find((e) => e.eventId === event.payload.triggerEventId)
                    ?.eventType,
                ],
              ]
            : [],
        ),
    ).toEqual([
      ["MEM_FIRST", "RuntimeCounterChanged"],
      ["MEM_FIRST", "RuntimeCounterChanged"],
      ["MEM_FIRST", "DamageApplied"],
      ["MEM_SECOND", "DamageApplied"],
    ]);
  });

  it("UT-R-EFF-11-044 [R-EFF-11]: RuntimeCounterChangedは、原因イベントのスキル使用IDを引き継ぐ", () => {
    const { hit, notify, recorder } = setup([{ id: "HOLDER", skills: [COUNTS_HITS] }]);

    const event = hit();
    notify(event);

    const changed = recorder.getEvents().find((e) => e.eventType === "RuntimeCounterChanged")!;
    expect(changed.parentEventId).toBe(event.eventId);
    expect(changed.skillUseId).toBe(event.skillUseId);
  });

  it("UT-R-EFF-11-045 [R-EFF-08, R-EFF-11, R-PS-01]: カウンター更新による失効への候補は、失効に直接伴う更新の後、その二次更新の前の値で判定する", () => {
    const curse = effectWithCounter("EFFECT_CURSE", {
      counterUpdates: [increment(CURSE, 1, on("DamageApplied"), "APPLIED_EFFECT")],
      expiration: {
        conditions: [{ kind: "RUNTIME_COUNTER", counter: CURSE, op: "GTE", value: 1 }],
      },
    });
    const { hit, notify, changes, activations } = setup([
      {
        id: "HOLDER",
        effects: [curse],
        skills: [
          ps(
            "SKL_EXPIRED",
            [
              on("EffectExpired", {
                kind: "AND",
                conditions: [counterIs(FOLLOW, 1), counterIs(HITS, 0)],
              }),
            ],
            {
              counterUpdates: [
                increment(FOLLOW, 1, on("EffectExpired")),
                increment(HITS, 1, onCounter(FOLLOW)),
              ],
            },
          ),
        ],
      },
    ]);

    notify(hit());

    expect(changes(FOLLOW)).toEqual([[0, 1]]);
    expect(changes(HITS)).toEqual([[0, 1]]);
    expect(activations()).toEqual([["SKL_EXPIRED", "EffectExpired"]]);
  });

  it("UT-R-EFF-11-046 [R-EFF-08, R-EFF-09, R-EFF-11]: 連動失効では、子の失効に直接伴う更新を、親を含めてすべて適用してから親を失効させる", () => {
    const linked = (role: "PARENT" | "CHILD") => ({
      linkedEffectGroupId: "GROUP_CURSE",
      linkedEffectGroupRole: role,
    });
    const childExpired = on("EffectExpired", {
      kind: "EVENT_PAYLOAD",
      field: "cascaded",
      op: "EQ",
      value: true,
    });
    const child = effectWithCounter("EFFECT_CHILD", linked("CHILD"));
    const parent = effectWithCounter("EFFECT_PARENT", {
      ...linked("PARENT"),
      counterUpdates: [
        increment(CURSE, 1, on("DamageApplied"), "APPLIED_EFFECT"),
        increment(PARENT_FOLLOW, 1, childExpired, "APPLIED_EFFECT"),
      ],
      expiration: {
        conditions: [{ kind: "RUNTIME_COUNTER", counter: CURSE, op: "GTE", value: 1 }],
      },
    });
    const { hit, notify, changes, activations, recorder } = setup([
      {
        id: "HOLDER",
        effects: [parent, child],
        skills: [
          ps(
            "SKL_CHILD_EXPIRED",
            [
              on("EffectExpired", {
                kind: "AND",
                conditions: [
                  { kind: "EVENT_PAYLOAD", field: "cascaded", op: "EQ", value: true },
                  counterIs(FOLLOW, 1),
                ],
              }),
            ],
            { counterUpdates: [increment(FOLLOW, 1, childExpired)] },
          ),
        ],
      },
    ]);

    notify(hit());

    expect(changes(PARENT_FOLLOW)).toEqual([[0, 1]]);
    expect(
      recorder
        .getEvents()
        .flatMap((event) =>
          event.eventType === "EffectExpired" ? [event.payload.effectInstanceId as string] : [],
        ),
    ).toEqual(["EFFECT_CHILD", "EFFECT_PARENT"]);
    expect(activations()).toEqual([["SKL_CHILD_EXPIRED", "EffectExpired"]]);
  });
});
