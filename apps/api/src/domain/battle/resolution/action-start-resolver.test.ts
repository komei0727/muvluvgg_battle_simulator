import { describe, expect, it } from "vitest";
import { resolveChargeRelease, resolveChargeStart } from "./action-charge-resolver.js";
import { resolveSkillUse } from "./action-skill-use-resolver.js";
import { resolveWait } from "./action-wait-resolver.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import { EventRecorder } from "../events/event-recorder.js";
import { reduceStateDeltas } from "../events/state-delta-reducer.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import { isStunned, type BattleUnit } from "../model/battle-unit.js";
import { createActionId } from "../../shared/event-ids.js";
import { createBattleId } from "../../shared/ids.js";
import {
  createEffectActionDefinitionId,
  createTargetBindingId,
  createUnitDefinitionId,
  type UnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";
import { createEffectActionDefinition } from "../../catalog/definitions/effect-action-definition-factory.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import { createMemoryDefinition } from "../../catalog/definitions/memory-definition.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import { initialSnapshotFor } from "../../../testing/fixtures/index.js";
import {
  damageEffectAction,
  passiveSkillOf,
  unit,
  unitDefinitionOf,
} from "../../../testing/fixtures/passive-activation-runtime.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";

/**
 * `06_戦闘状態遷移.md` RESOURCE_CONSUMING〜START_EVENT: 通常AS・EX・待機・チャージ開始・
 * チャージ解放に共通する行動開始処理。消費とEX獲得を確定してから `ActionStarted` を発行し、
 * その連鎖 → EX獲得への反応 → 発行時点で固定した継続効果、の順に進む。
 */

const ACTOR = "ally:actor";
const HELPER = "ally:helper";
const ENEMY = "enemy:1";
const ACTOR_DEFINITION = createUnitDefinitionId("UNIT_TEST_START_ACTOR");
const HELPER_DEFINITION = createUnitDefinitionId("UNIT_TEST_START_HELPER");
const PLAIN_DEFINITION = createUnitDefinitionId("UNIT_A");
const TGT_ENEMY = createTargetBindingId("TGT_ENEMY");

const DAMAGE = "ACT_TEST_START_DAMAGE";
const STUN = "ACT_TEST_START_STUN";
const FREEZE = "ACT_TEST_START_FREEZE";
const CLEANSE = "ACT_TEST_START_CLEANSE";
const DISPEL = "ACT_TEST_START_DISPEL";
const REGENERATION = "ACT_TEST_START_REGENERATION";
const LATE_REGENERATION = "ACT_TEST_START_LATE_REGENERATION";

function effectAction(id: string, kind: string, payload: object): EffectActionDefinition {
  return createEffectActionDefinition(
    { effectActionDefinitionId: id, kind, payload } as never,
    "effectAction",
  );
}

function regeneration(id: string): EffectActionDefinition {
  return effectAction(id, "APPLY_CONTINUOUS_HEAL", {
    formula: { kind: "MAX_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.05 },
    timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
    duration: { dispellable: true, timeLimit: { unit: "ACTION", count: 3 } },
  });
}

const EFFECT_ACTIONS: readonly EffectActionDefinition[] = [
  damageEffectAction(DAMAGE),
  effectAction(STUN, "APPLY_STATUS", {
    status: "STUN",
    duration: { dispellable: true, timeLimit: { unit: "ACTION", count: 1 } },
    probability: 1,
  }),
  effectAction(FREEZE, "APPLY_STATUS", {
    status: "FREEZE",
    duration: { dispellable: true, timeLimit: { unit: "ACTION", count: 3 } },
    damageAmplificationOnBreak: 1.5,
  }),
  effectAction(CLEANSE, "REMOVE_EFFECTS", { categories: ["DEBUFF"] }),
  effectAction(DISPEL, "REMOVE_EFFECTS", { categories: ["BUFF"] }),
  regeneration(REGENERATION),
  regeneration(LATE_REGENERATION),
];

function actionStep(target: object, effectActionIds: readonly string[]) {
  return {
    kind: "ACTION",
    stepCondition: { kind: "TRUE" },
    targetCondition: { kind: "TRUE" },
    target,
    actions: effectActionIds.map((id) => ({
      effectActionDefinitionId: createEffectActionDefinitionId(id),
    })),
  };
}

const ATTACK_BODY = {
  targetBindings: [
    {
      targetBindingId: TGT_ENEMY,
      selector: {
        kind: "SELECT",
        side: "ENEMY",
        count: 1,
        filters: [],
        order: ["DEFAULT"],
        includeDefeated: false,
      },
    },
  ],
  steps: [actionStep({ kind: "BINDING", targetBindingId: TGT_ENEMY }, [DAMAGE])],
};

function actionSkill(
  skillType: "AS" | "EX",
  resolutionKind: "IMMEDIATE" | "CHARGE",
  amount: number,
): SkillDefinition {
  return {
    ...passiveSkillOf(`SKL_TEST_START_${resolutionKind}_${skillType}`, {
      triggers: [],
      cooldown: { unit: "ACTION", count: 2 },
      resolution: (resolutionKind === "IMMEDIATE"
        ? { kind: "IMMEDIATE", ...ATTACK_BODY }
        : {
            kind: "CHARGE",
            targetBindings: [],
            steps: [],
            chargeRelease: ATTACK_BODY,
          }) as SkillDefinition["resolution"],
    }),
    skillType,
    cost: { resource: skillType === "AS" ? "AP" : "EX_GAUGE", amount },
  };
}

const EX_GAIN_CONDITION: ConditionDefinition = {
  kind: "EVENT_PAYLOAD",
  field: "reason",
  op: "EQ",
  value: "EX_GAIN",
};

/** 味方の行動イベントに反応するPS。効果を渡さなければ、発動した事実だけを観測する。 */
function responder(
  id: string,
  eventType: string,
  effectActionIds: readonly string[] = [],
  condition: ConditionDefinition = { kind: "TRUE" },
): SkillDefinition {
  return passiveSkillOf(id, {
    ppCost: 1,
    triggers: [
      {
        eventType,
        category: eventType === "SkillUseStarting" ? "TIMING" : "FACT",
        sourceSelector: "OTHER_ALLY",
        targetSelector: "ANY",
        condition,
      },
    ],
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: [],
      steps:
        effectActionIds.length === 0
          ? []
          : [actionStep({ kind: "TRIGGER_SOURCE" }, effectActionIds)],
    } as unknown as SkillDefinition["resolution"],
  });
}

const onActionStarted = (id: string, ...effects: readonly string[]) =>
  responder(id, "ActionStarted", effects);
const onExGain = (id: string, ...effects: readonly string[]) =>
  responder(id, "ResourceChanged", effects, EX_GAIN_CONDITION);

function definitionsWith(
  helperPassives: readonly SkillDefinition[] = [],
  memories: NonNullable<BattleDefinitions["memoriesBySide"]>["ALLY"] = [],
): BattleDefinitions {
  const passivesOf = (id: UnitDefinitionId) =>
    id === HELPER_DEFINITION ? helperPassives.map((skill) => skill.skillDefinitionId) : [];
  return {
    activeSkillsByUnit: new Map(),
    exSkillByUnit: new Map(),
    effectActions: new Map(
      EFFECT_ACTIONS.map((action) => [action.effectActionDefinitionId, action]),
    ),
    unitDefinitions: new Map(
      [ACTOR_DEFINITION, HELPER_DEFINITION, PLAIN_DEFINITION].map((id) => [
        id,
        unitDefinitionOf(id, passivesOf(id)),
      ]),
    ),
    skillDefinitions: new Map(helperPassives.map((skill) => [skill.skillDefinitionId, skill])),
    memoriesBySide: { ALLY: memories, ENEMY: [] },
  };
}

type ActionRoute = "AS" | "EX" | "WAIT" | "CHARGE_AS" | "CHARGE_EX" | "RELEASE";

const COST = 2;

function actorUnit(overrides: Parameters<typeof unit>[2] = {}): BattleUnit {
  return unit(ACTOR, "ALLY", {
    unitDefinitionId: ACTOR_DEFINITION,
    currentPp: 0,
    currentHp: 40,
    ...overrides,
  });
}

function run(
  route: ActionRoute,
  definitions: BattleDefinitions,
  actor: BattleUnit = actorUnit(),
  helperPp = 3,
) {
  const recorder = new EventRecorder(createBattleId("B_START"));
  const charge = {
    skill: actionSkill("AS", "CHARGE", COST),
    startedActionId: createActionId("B_START:action:0"),
  };
  const prepared: BattleUnit = {
    ...actor,
    currentAp: 3,
    ...(route === "EX" || route === "CHARGE_EX"
      ? { currentExtraGauge: actor.maximumExtraGauge }
      : {}),
    ...(route === "RELEASE" ? { charge } : {}),
  };
  const units = [
    prepared,
    unit(HELPER, "ALLY", { unitDefinitionId: HELPER_DEFINITION, currentPp: helperPp }),
    unit(ENEMY, "ENEMY", { unitDefinitionId: PLAIN_DEFINITION, maximumHp: 1000, currentHp: 1000 }),
  ];
  const common = [
    units,
    definitions,
    new SequenceRandomSource([]),
    recorder,
    1,
    1,
    createActionId("B_START:action:1"),
    recorder.nextResolutionScopeId(),
  ] as const;
  const result = (() => {
    switch (route) {
      case "AS":
      case "EX":
        return resolveSkillUse(
          prepared,
          actionSkill(route, "IMMEDIATE", route === "AS" ? COST : 10),
          route,
          route,
          ...common,
        );
      case "WAIT":
        return resolveWait(prepared, "AS", "NO_USABLE_ACTIVE_SKILL", "AP", ...common);
      case "CHARGE_AS":
        return resolveChargeStart(prepared, charge.skill, "AS", "AS", ...common);
      case "CHARGE_EX":
        return resolveChargeStart(prepared, actionSkill("EX", "CHARGE", 10), "EX", "EX", ...common);
      case "RELEASE":
        return resolveChargeRelease(prepared, "AS", ...common);
    }
  })();
  const events = recorder.getEvents();
  const include = ["effects", "markers", "charge", "cooldowns"] as const;
  return {
    events,
    actor: result.units.find((candidate) => candidate.battleUnitId === ACTOR)!,
    activated: events.flatMap((event) =>
      event.eventType === "PassiveActivated" ? [event.payload.skillDefinitionId as string] : [],
    ),
    /** 記録した差分だけから復元した最終状態と、実際の最終状態。 */
    replayed: reduceStateDeltas(
      initialSnapshotFor(units, { include: [...include] }),
      events.flatMap((event) => (event.stateDelta === undefined ? [] : [event.stateDelta])),
    ).units,
    final: initialSnapshotFor(result.units, { include: [...include] }).units,
  };
}

const typesOf = (events: readonly BattleDomainEvent[]) => events.map((event) => event.eventType);
const ofType = <T extends BattleDomainEvent["eventType"]>(
  events: readonly BattleDomainEvent[],
  type: T,
) =>
  events.filter(
    (event): event is Extract<BattleDomainEvent, { eventType: T }> => event.eventType === type,
  );
const indexOfActivation = (events: readonly BattleDomainEvent[], id: string) =>
  events.findIndex(
    (event) => event.eventType === "PassiveActivated" && event.payload.skillDefinitionId === id,
  );

function interruptionReasons(events: readonly BattleDomainEvent[]) {
  return ofType(events, "SkillUseInterrupted").map(({ payload }) => payload.reason);
}

/** 事前に付与済みの効果。付与イベントを持たないため、効果の付与元は助っ人とする。 */
function withEffect(actor: BattleUnit, id: string, instance = `held-${id}`): BattleUnit {
  const granted = run(
    "WAIT",
    definitionsWith([responder("SKL_GRANT", "ActionWaited", [id])]),
    actor,
  );
  const effect = granted.actor.appliedEffects.at(-1)!;
  return {
    ...actor,
    appliedEffects: [
      ...actor.appliedEffects,
      {
        ...effect,
        effectInstanceId: instance as typeof effect.effectInstanceId,
        appliedActionId: createActionId("B_START:action:0"),
      },
    ],
  };
}

describe("shared action start (RESOURCE_CONSUMING〜START_EVENT)", () => {
  it.each([
    ["AS", ["SKILL_COST", "EX_GAIN"], ["AP", "EX_GAUGE"]],
    ["EX", ["SKILL_COST"], ["EX_GAUGE"]],
    ["WAIT", ["WAIT_COST", "EX_GAIN"], ["AP", "EX_GAUGE"]],
    ["CHARGE_AS", ["SKILL_COST", "EX_GAIN"], ["AP", "EX_GAUGE"]],
    ["CHARGE_EX", ["SKILL_COST"], ["EX_GAUGE"]],
    ["RELEASE", [], []],
  ] as const)(
    "UT-R-ACT-04-018 [R-ACT-04] %s: records ActionStarted, then the cost, then the EX gain, and only ResourceChanged owns the resource delta",
    (route, reasons, resources) => {
      const observed = run(route, definitionsWith());

      const [started, ...rest] = observed.events;
      expect(started?.eventType).toBe("ActionStarted");
      expect(started?.stateDelta).toBeUndefined();
      expect(typesOf(rest.slice(0, reasons.length))).toEqual(reasons.map(() => "ResourceChanged"));
      const changes = ofType(observed.events, "ResourceChanged");
      expect(changes.map(({ payload }) => payload.reason)).toEqual(reasons);
      expect(changes.map(({ payload }) => payload.resource)).toEqual(resources);
      expect(changes.every(({ payload }) => payload.causeEventId === started?.eventId)).toBe(true);
      // 獲得の親は消費、消費の親は行動開始。
      expect(changes.map(({ parentEventId }) => parentEventId)).toEqual(
        [started, ...changes].slice(0, changes.length).map((event) => event?.eventId),
      );
      expect(observed.replayed).toEqual(observed.final);
    },
  );

  it("UT-R-ACT-04-019 [R-ACT-04]: a charge AS start gains EX by its cost, records what overflowed, and owns the overflow under the consumption even when the whole gain is discarded", () => {
    const partial = run("CHARGE_AS", definitionsWith(), actorUnit({ currentExtraGauge: 9 }));
    expect(partial.actor.currentExtraGauge).toBe(10);
    expect(ofType(partial.events, "ExtraGaugeOverflowDiscarded")[0]?.payload).toMatchObject({
      baseDelta: COST,
      requestedAmount: COST,
      actualAmount: 1,
      discardedAmount: 1,
    });

    const full = run("CHARGE_AS", definitionsWith(), actorUnit({ currentExtraGauge: 10 }));
    const [consumed, ...others] = ofType(full.events, "ResourceChanged");
    expect(consumed?.payload.reason).toBe("SKILL_COST");
    expect(others).toEqual([]);
    for (const { events } of [partial, full]) {
      const cost = ofType(events, "ResourceChanged")[0];
      expect(ofType(events, "ExtraGaugeOverflowDiscarded")[0]?.parentEventId).toBe(cost?.eventId);
    }
  });

  it.each(["AS", "WAIT", "CHARGE_AS"] as const)(
    "UT-R-ACT-04-020 [R-ACT-04, R-PS-06] %s: resolves the ActionStarted chain, then the reaction to the EX gain, then the continuous effect",
    (route) => {
      const observed = run(
        route,
        definitionsWith([onExGain("SKL_ON_GAIN"), onActionStarted("SKL_ON_START")]),
        withEffect(actorUnit(), REGENERATION),
      );

      expect(observed.activated).toEqual(["SKL_ON_START", "SKL_ON_GAIN"]);
      const healed = typesOf(observed.events).indexOf("HealApplied");
      expect(healed).toBeGreaterThan(indexOfActivation(observed.events, "SKL_ON_GAIN"));
      expect(observed.replayed).toEqual(observed.final);
    },
  );

  it("UT-R-ACT-04-021 [R-ACT-04, R-PS-04]: a reaction to the EX gain is reconfirmed after the ActionStarted chain and dropped when that chain spent its owner's last PP", () => {
    const observed = run(
      "AS",
      definitionsWith([onExGain("SKL_ON_GAIN"), onActionStarted("SKL_ON_START")]),
      actorUnit(),
      1,
    );

    expect(observed.activated).toEqual(["SKL_ON_START"]);
    expect(typesOf(observed.events)).toContain("SkillUseCompleted");
  });

  it.each(["EX", "RELEASE", "CHARGE_EX"] as const)(
    "UT-R-ACT-04-022 [R-ACT-04] %s: the action start gives PS and Memory an activation opportunity on routes without an EX gain too",
    (route) => {
      const memory = createMemoryDefinition({
        memoryDefinitionId: "MEM_TEST_START",
        triggeredEffects: [
          {
            trigger: {
              eventType: "ActionStarted",
              category: "FACT",
              sourceSelector: "ALLY",
              targetSelector: "ANY",
            },
            effectSequence: {
              targetBindings: [
                {
                  targetBindingId: "TGT_ALL",
                  selector: { kind: "SELECT", side: "ALLY", count: "ALL" },
                },
              ],
              steps: [
                {
                  kind: "ACTION",
                  target: { kind: "BINDING", targetBindingId: "TGT_ALL" },
                  actions: [{ effectActionDefinitionId: LATE_REGENERATION }],
                },
              ],
            },
          },
        ],
        metadata: { displayName: "MEM_TEST_START" },
      } as never);
      const { events } = run(
        route,
        definitionsWith([onActionStarted("SKL_ON_START"), onExGain("SKL_ON_GAIN")], [memory]),
      );

      const started = events[0]!;
      expect(
        ofType(events, "PassiveActivated").map(({ parentEventId, payload }) => [
          payload.skillDefinitionId,
          parentEventId,
        ]),
      ).toEqual([["SKL_ON_START", started.eventId]]);
      expect(ofType(events, "MemoryTriggered").map((event) => event.parentEventId)).toEqual([
        started.eventId,
      ]);
    },
  );

  it.each(["AS", "WAIT", "CHARGE_AS", "RELEASE"] as const)(
    "UT-R-ACT-04-023 [R-HEAL-03] %s: continuous effects are fixed when ActionStarted is issued — one granted by its chain waits for the next action, one removed by it does not fire",
    (route) => {
      const granted = run(
        route,
        definitionsWith([onActionStarted("SKL_ON_START", LATE_REGENERATION)]),
        withEffect(actorUnit(), REGENERATION),
      );
      expect(ofType(granted.events, "HealApplied")).toHaveLength(1);

      const removed = run(
        route,
        definitionsWith([onActionStarted("SKL_ON_START", DISPEL)]),
        withEffect(actorUnit(), REGENERATION),
      );
      expect(ofType(removed.events, "EffectRemoved")).toHaveLength(1);
      expect(ofType(removed.events, "HealApplied")).toHaveLength(0);
    },
  );

  it.each([
    ["AS", [STUN], "STUNNED"],
    ["AS", [FREEZE], "FROZEN"],
    ["AS", [FREEZE, STUN], "STUNNED"],
    ["EX", [STUN], "STUNNED"],
    ["CHARGE_AS", [FREEZE], "FROZEN"],
    ["CHARGE_AS", [STUN], "STUNNED"],
    ["CHARGE_EX", [FREEZE], "FROZEN"],
  ] as const)(
    "UT-R-ACT-04-024 [R-ACT-01] %s with %j granted by the start chain is interrupted as %s without a cooldown, a charge or a refund",
    (route, statuses, reason) => {
      const observed = run(route, definitionsWith([onActionStarted("SKL_ON_START", ...statuses)]));

      const [interruption, ...extra] = ofType(observed.events, "SkillUseInterrupted");
      expect(extra).toEqual([]);
      expect(interruption?.payload).toMatchObject({
        reason,
        resolvedEffectCount: 0,
        unresolvedEffectCount: 0,
      });
      expect(interruption?.skillUseId).toBeDefined();
      for (const absent of [
        "SkillUseStarting",
        "CooldownStarted",
        "ChargeStarted",
        "DamageApplied",
        "ActionWaited",
      ] as const) {
        expect(ofType(observed.events, absent)).toEqual([]);
      }
      expect(
        ofType(observed.events, "TargetsSelected").filter(
          (event) => event.skillUseId === interruption?.skillUseId,
        ),
      ).toEqual([]);
      expect(observed.events.at(-1)?.eventType).toBe("ActionCompleted");
      expect(observed.actor.charge).toBeUndefined();
      // 払い戻しも二重消費もしない。
      expect(
        ofType(observed.events, "ResourceChanged").filter(
          ({ sourceUnitId, payload }) => sourceUnitId === ACTOR && payload.reason === "SKILL_COST",
        ),
      ).toHaveLength(1);
      const usesAp = route === "AS" || route === "CHARGE_AS";
      expect(observed.actor.currentAp).toBe(usesAp ? 3 - COST : 3);
      expect(observed.actor.currentExtraGauge).toBe(usesAp ? COST : 0);
      // この行動を気絶・凍結による待機回数に数えない。
      expect(
        observed.actor.appliedEffects.every(
          ({ duration }) => duration.timeLimitRemaining === duration.definition.timeLimit?.count,
        ),
      ).toBe(true);
      expect(observed.replayed).toEqual(observed.final);
    },
  );

  it("UT-R-ACT-04-025 [R-ACT-01]: a stun granted by the ActionStarted chain and removed by the EX-gain reaction does not interrupt the AS", () => {
    const observed = run(
      "AS",
      definitionsWith([onActionStarted("SKL_ON_START", STUN), onExGain("SKL_ON_GAIN", CLEANSE)]),
    );

    expect(ofType(observed.events, "EffectRemoved")).toHaveLength(1);
    expect(interruptionReasons(observed.events)).toEqual([]);
    expect(typesOf(observed.events)).toContain("SkillUseCompleted");
  });

  it("UT-R-ACT-04-026 [R-ACT-01]: the status check belongs to the action start — a stun granted by the SkillUseStarting chain no longer interrupts the AS", () => {
    const observed = run(
      "AS",
      definitionsWith([responder("SKL_ON_USE", "SkillUseStarting", [STUN])]),
    );

    expect(isStunned(observed.actor)).toBe(true);
    expect(interruptionReasons(observed.events)).toEqual([]);
    expect(typesOf(observed.events)).toContain("SkillUseCompleted");
  });
});

describe("charge release cancelled or held at the action start (R-SKL-05)", () => {
  it.each([
    ["the stun remains", [onActionStarted("SKL_ON_START", STUN)]],
    ["the stun is removed again", [onActionStarted("SKL_ON_START", STUN, CLEANSE)]],
  ] as const)(
    "UT-R-SKL-05-001 [R-SKL-05]: a charge cancelled by a stun in the start chain is not released when %s",
    (_label, passives) => {
      const observed = run("RELEASE", definitionsWith(passives));

      expect(ofType(observed.events, "ChargeCancelled")).toHaveLength(1);
      for (const absent of [
        "SkillUseStarting",
        "SkillUseInterrupted",
        "ChargeReleased",
        "ChargeReleaseInterrupted",
        "ChargeHeldByFreeze",
        "DamageApplied",
      ] as const) {
        expect(ofType(observed.events, absent)).toEqual([]);
      }
      expect(observed.events.at(-1)?.eventType).toBe("ActionCompleted");
      expect(observed.replayed).toEqual(observed.final);
    },
  );

  it("UT-R-SKL-05-002 [R-SKL-05]: a freeze granted by the start chain holds the charge once, and thawing in the chain of that hold does not resume the release", () => {
    const observed = run(
      "RELEASE",
      definitionsWith([
        onActionStarted("SKL_ON_START", FREEZE),
        responder("SKL_ON_HELD", "ChargeHeldByFreeze", [CLEANSE]),
      ]),
    );

    expect(ofType(observed.events, "ChargeHeldByFreeze")).toHaveLength(1);
    expect(observed.activated).toEqual(["SKL_ON_START", "SKL_ON_HELD"]);
    expect(ofType(observed.events, "ChargeReleased")).toEqual([]);
    expect(observed.actor.charge).toBeDefined();
    expect(observed.actor.appliedEffects).toEqual([]);
    expect(observed.actor.currentAp).toBe(3);
    expect(observed.replayed).toEqual(observed.final);
  });

  it("UT-R-SKL-05-003 [R-SKL-05]: stun and freeze together cancel the charge instead of holding it", () => {
    const observed = run(
      "RELEASE",
      definitionsWith([onActionStarted("SKL_ON_START", FREEZE, STUN)]),
    );

    expect(ofType(observed.events, "ChargeCancelled")).toHaveLength(1);
    expect(ofType(observed.events, "ChargeHeldByFreeze")).toEqual([]);
    expect(ofType(observed.events, "ChargeReleased")).toEqual([]);
  });
});

describe("PS activation start (R-PS-05)", () => {
  it("UT-R-PS-05-031 [R-PS-05]: consumption, gain, cooldown and PassiveActivated hang off the trigger event, and no retired resource event is recorded", () => {
    const { events } = run("AS", definitionsWith([onActionStarted("SKL_ON_START")]));

    const activated = ofType(events, "PassiveActivated")[0]!;
    const { triggerEventId } = activated.payload;
    expect(triggerEventId).toBe(events[0]!.eventId);
    expect(activated.parentEventId).toBe(triggerEventId);
    const own = events.filter((event) => event.skillUseId === activated.skillUseId);
    expect(typesOf(own).slice(0, 3)).toEqual([
      "ResourceChanged",
      "ResourceChanged",
      "PassiveActivated",
    ]);
    expect(own[0]?.parentEventId).toBe(triggerEventId);
    expect(own[1]?.parentEventId).toBe(own[0]?.eventId);
    expect(typesOf(events) as readonly string[]).not.toContain("PassivePointConsumed");
    expect(typesOf(events) as readonly string[]).not.toContain("ExtraGaugeIncreased");
  });

  it("UT-R-PS-05-032 [R-PS-05]: the chain of PassiveActivated resolves before the reaction to the PS's own EX gain, and both before the PS selects its targets", () => {
    const definitions = definitionsWith([onActionStarted("SKL_ON_START", LATE_REGENERATION)]);
    const actorPassives = [
      responder("SKL_ACTOR_ON_GAIN", "ResourceChanged", [], EX_GAIN_CONDITION),
      responder("SKL_ACTOR_ON_ACTIVATED", "PassiveActivated"),
    ];
    const observed = run(
      "EX",
      {
        ...definitions,
        unitDefinitions: new Map([
          ...definitions.unitDefinitions,
          [
            ACTOR_DEFINITION,
            unitDefinitionOf(
              ACTOR_DEFINITION,
              actorPassives.map((skill) => skill.skillDefinitionId),
            ),
          ],
        ]),
        skillDefinitions: new Map([
          ...definitions.skillDefinitions,
          ...actorPassives.map((skill) => [skill.skillDefinitionId, skill] as const),
        ]),
      },
      actorUnit({ currentPp: 3 }),
    );

    expect(observed.activated).toEqual([
      "SKL_ON_START",
      "SKL_ACTOR_ON_ACTIVATED",
      "SKL_ACTOR_ON_GAIN",
    ]);
    expect(indexOfActivation(observed.events, "SKL_ACTOR_ON_GAIN")).toBeLessThan(
      typesOf(observed.events).indexOf("EffectStepStarting"),
    );
    for (const { parentEventId, payload } of ofType(observed.events, "PassiveActivated")) {
      expect(parentEventId).toBe(payload.triggerEventId);
    }
    expect(observed.replayed).toEqual(observed.final);
  });
});
