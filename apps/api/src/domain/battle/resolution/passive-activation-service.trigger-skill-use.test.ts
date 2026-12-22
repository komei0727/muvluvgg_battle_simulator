import { describe, expect, it } from "vitest";
import { PassiveActivationRuntime } from "./passive-activation-service.js";
import { EventRecorder } from "../events/event-recorder.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import type { BattleUnit } from "../model/battle-unit.js";
import { recordDamageResult } from "../skill/formula-evaluator.js";
import { createBattleId, type BattleUnitId } from "../../shared/ids.js";
import type { SkillUseId } from "../../shared/event-ids.js";
import {
  createEffectActionDefinitionId,
  createRuntimeCounterId,
  createSkillDefinitionId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { TriggerDefinition } from "../../catalog/definitions/trigger-definition.js";
import {
  contextOf,
  definitionsOf,
  passiveSkillOf,
  recordTurnStarted,
  unit,
  unitDefinitionOf,
} from "../../../testing/fixtures/passive-activation-runtime.js";

/**
 * 契機のスキル使用の実績（処理済み対象・命中・確定ダメージ）を、PSの候補検出と発動直前確認が
 * どの時点の値で読むか（R-PS-04、R-SKL-08）。
 */
type Steps = Extract<SkillDefinition["resolution"], { kind: "IMMEDIATE" }>["steps"];
type Trigger = Pick<TriggerDefinition, "eventType" | "category"> & {
  readonly condition?: ConditionDefinition;
};

const OWNER_DEFINITION = createUnitDefinitionId("UNIT_PS_OWNER");
const ALLY_DEFINITION = createUnitDefinitionId("UNIT_ALLY_PS_OWNER");
const OTHER_DEFINITION = createUnitDefinitionId("UNIT_OTHER");
const PASSIVE = createSkillDefinitionId("SKL_PASSIVE");
const ALLY_PASSIVE = createSkillDefinitionId("SKL_ALLY_PASSIVE");
const GAIN_BY_DAMAGE = createEffectActionDefinitionId("ACT_GAIN_BY_DAMAGE");
const GAIN_ONE = createEffectActionDefinitionId("ACT_GAIN_ONE");
const ORIGINAL_ACTION = createEffectActionDefinitionId("ACT_ORIGINAL");

const AFTER_HIT: Trigger = { eventType: "DamageApplied", category: "FACT" };
const DEFEATED: Trigger = { eventType: "UnitDefeated", category: "FACT" };
const BEFORE_ATTACK: Trigger = { eventType: "UnitBeingAttacked", category: "TIMING" };

function gain(id: typeof GAIN_ONE, formula: object): EffectActionDefinition {
  return {
    kind: "MODIFY_RESOURCE",
    effectActionDefinitionId: id,
    metadata: { tags: [] },
    payload: { resource: "EX_GAUGE", operation: "ADD", formula },
  } as EffectActionDefinition;
}

const EFFECT_ACTIONS = new Map(
  [
    gain(GAIN_BY_DAMAGE, {
      kind: "DAMAGE_RECEIVED_RATIO",
      sourceResult: "TRIGGER_SKILL_USE_DAMAGE_RECEIVED",
      ratio: 1,
    }),
    gain(GAIN_ONE, { kind: "CONSTANT", value: 1 }),
  ].map((action) => [action.effectActionDefinitionId, action] as const),
);

const ALWAYS: ConditionDefinition = { kind: "TRUE" };
const actionStep = (
  id: typeof GAIN_ONE,
  overrides: Partial<Extract<Steps[number], { kind: "ACTION" }>> = {},
): Steps[number] => ({
  kind: "ACTION",
  stepCondition: ALWAYS,
  targetCondition: ALWAYS,
  target: { kind: "SELF" },
  actions: [{ effectActionDefinitionId: id }],
  ...overrides,
});
const RECEIVED_AT_MOST_TEN = {
  kind: "TRIGGER_SKILL_USE_DAMAGE",
  field: "RECEIVED",
  op: "LTE",
  value: 10,
} as const;
const BY_FORMULA = [actionStep(GAIN_BY_DAMAGE)];
const BY_STEP_CONDITION = [actionStep(GAIN_ONE, { stepCondition: RECEIVED_AT_MOST_TEN })];
const BY_BRANCH: Steps = [
  {
    kind: "BRANCH",
    condition: RECEIVED_AT_MOST_TEN,
    thenSteps: [actionStep(GAIN_ONE)],
    elseSteps: [],
  },
];

/** 敵の1回のスキル使用を手順ごとに記録し、各イベントを契機としてPSへ通知する。 */
function openAttack(options: {
  readonly triggers: readonly Trigger[];
  readonly steps?: Steps;
  readonly firstTriggerOnly?: true;
  /** ALLY_2が持つPS。OWNERのPSより後に解決する。 */
  readonly allyPassive?: { readonly triggers: readonly Trigger[]; readonly steps: Steps };
  readonly counterUpdates?: SkillDefinition["counterUpdates"];
}) {
  const owner = unit("OWNER", "ALLY", {
    unitDefinitionId: OWNER_DEFINITION,
    currentPp: 3,
    currentExtraGauge: 0,
    maximumExtraGauge: 100,
  });
  const others = [
    unit("ALLY_2", "ALLY", {
      unitDefinitionId: ALLY_DEFINITION,
      currentPp: 3,
      currentExtraGauge: 0,
      maximumExtraGauge: 100,
    }),
    unit("ENEMY_1", "ENEMY", { unitDefinitionId: OTHER_DEFINITION }),
    unit("ENEMY_2", "ENEMY", { unitDefinitionId: OTHER_DEFINITION }),
  ] as const;
  const [ally, enemy, secondEnemy] = others;
  const skillOf = (id: typeof PASSIVE, triggers: readonly Trigger[], steps: Steps) =>
    passiveSkillOf(id, {
      ppCost: 1,
      triggers: triggers.map(({ eventType, category, condition }) => ({
        eventType,
        category,
        sourceSelector: "ANY",
        targetSelector: "ANY",
        condition: condition ?? { kind: "TRUE" },
      })),
      resolution: { kind: "IMMEDIATE", targetBindings: [], steps },
    });
  const base: SkillDefinition = {
    ...skillOf(PASSIVE, options.triggers, options.steps ?? [actionStep(GAIN_ONE)]),
    ...(options.counterUpdates === undefined ? {} : { counterUpdates: options.counterUpdates }),
  };
  const allyPassives =
    options.allyPassive === undefined
      ? []
      : [skillOf(ALLY_PASSIVE, options.allyPassive.triggers, options.allyPassive.steps)];
  const skill: SkillDefinition =
    options.firstTriggerOnly === undefined
      ? base
      : { ...base, traits: { ...base.traits, firstTriggerOnly: true } };
  const recorder = new EventRecorder(createBattleId("B_TRIGGER_SKILL_USE"));
  const root = recordTurnStarted(recorder);
  const runtime = new PassiveActivationRuntime(
    contextOf(
      recorder,
      definitionsOf(
        new Map([
          [OWNER_DEFINITION, unitDefinitionOf(OWNER_DEFINITION, [PASSIVE])],
          [
            ALLY_DEFINITION,
            unitDefinitionOf(
              ALLY_DEFINITION,
              allyPassives.map((passive) => passive.skillDefinitionId),
            ),
          ],
          [OTHER_DEFINITION, unitDefinitionOf(OTHER_DEFINITION, [])],
        ]),
        new Map([skill, ...allyPassives].map((passive) => [passive.skillDefinitionId, passive])),
        EFFECT_ACTIONS,
      ),
      root,
    ),
    [owner, ...others],
  );
  const skillUseId = recorder.nextSkillUseId();
  const envelope = (id: SkillUseId | undefined) => ({
    turnNumber: 1,
    cycleNumber: 0,
    resolutionScopeId: root.resolutionScopeId,
    rootEventId: root.eventId,
    parentEventId: root.eventId,
    sourceUnitId: enemy.battleUnitId,
    ...(id === undefined ? {} : { skillUseId: id }),
  });
  let units: readonly BattleUnit[] = runtime.currentUnits;
  let cursor = root.eventId;
  const notify = (event: BattleDomainEvent): void => {
    const result = runtime.onFactEvent(event, units);
    units = result.units;
    cursor = result.lastEventId;
  };
  const originalSkill = createSkillDefinitionId("SKL_ORIGINAL");
  return {
    recorder,
    runtime,
    owner,
    ally,
    enemy,
    secondEnemy,
    begin: () => runtime.beginEffectProcessingPhase(),
    observeAttack: () =>
      notify(
        recorder.record({
          ...envelope(skillUseId),
          eventType: "UnitBeingAttacked",
          category: "TIMING",
          targetUnitIds: [owner.battleUnitId],
          payload: {
            skillDefinitionId: originalSkill,
            targetUnitId: owner.battleUnitId,
            damageTypes: ["PHYSICAL"],
          },
        }),
      ),
    process: (...targets: readonly BattleUnit[]) => {
      const targetUnitIds = targets.map((target) => target.battleUnitId);
      recorder.record({
        ...envelope(skillUseId),
        eventType: "EffectActionStarting",
        category: "TIMING",
        targetUnitIds,
        payload: {
          effectActionDefinitionId: ORIGINAL_ACTION,
          kind: "DAMAGE",
          targetUnitIds,
        },
      });
    },
    /** スキル使用に属さない撃破を1件通知する。 */
    defeatOutsideSkillUse: (target: BattleUnit) =>
      notify(
        recorder.record({
          ...envelope(undefined),
          eventType: "UnitDefeated",
          category: "FACT",
          targetUnitIds: [target.battleUnitId],
          payload: {
            unitId: target.battleUnitId,
            causeEventId: recorder.getEvents()[0]!.eventId,
          },
        }),
      ),
    hit: (target: BattleUnit, damage: number) => {
      recordDamageResult(
        runtime.damageResultsRegistry,
        enemy.battleUnitId,
        target.battleUnitId,
        damage,
        skillUseId,
      );
      notify(
        recorder.record({
          ...envelope(skillUseId),
          eventType: "DamageApplied",
          category: "FACT",
          targetUnitIds: [target.battleUnitId],
          targetMaximumHp: { [target.battleUnitId]: 100 },
          payload: {
            effectActionDefinitionId: ORIGINAL_ACTION,
            hitIndex: 0,
            targetUnitId: target.battleUnitId,
            calculatedDamage: damage,
            hpDirectDamage: damage,
            typedShieldAbsorbed: 0,
            untypedShieldAbsorbed: 0,
            subUnitAbsorbed: 0,
            discardedDamage: 0,
            hitPointDamage: damage,
            hpBefore: 100,
            hpAfter: 100 - damage,
            defeated: false,
          },
        }),
      );
    },
    finish: (outcome: "COMPLETED" | "INTERRUPTED") => {
      const common = { ...envelope(skillUseId), category: "FACT" as const };
      notify(
        outcome === "COMPLETED"
          ? recorder.record({
              ...common,
              eventType: "SkillUseCompleted",
              targetUnitIds: [enemy.battleUnitId],
              payload: {
                skillDefinitionId: originalSkill,
                skillType: "AS",
                isAttack: true,
                targetUnitIds: [enemy.battleUnitId],
                resolvedStepCount: 1,
              },
            })
          : recorder.record({
              ...common,
              eventType: "SkillUseInterrupted",
              payload: {
                skillDefinitionId: originalSkill,
                actorUnitId: enemy.battleUnitId,
                reason: "ACTOR_DEFEATED",
                resolvedEffectCount: 1,
                unresolvedEffectCount: 1,
              },
            }),
      );
    },
    drain: () => {
      units = runtime.drainEffectProcessingPhase(cursor).units;
    },
    replace: (id: BattleUnitId, changes: Partial<BattleUnit>) => {
      units = units.map((entry) => (entry.battleUnitId === id ? { ...entry, ...changes } : entry));
    },
    closeScope: () => runtime.finalizeResolutionScope(cursor),
    activations: () =>
      recorder.getEvents().filter((event) => event.eventType === "PassiveActivated").length,
    activatedSkills: () =>
      recorder
        .getEvents()
        .flatMap((event) =>
          event.eventType === "PassiveActivated" ? [event.payload.skillDefinitionId] : [],
        ),
    allyNow: () => units.find((entry) => entry.battleUnitId === ally.battleUnitId)!,
    ownerNow: () => units.find((entry) => entry.battleUnitId === owner.battleUnitId)!,
  };
}

/** PSの発動そのものが得るEX（PP消費と同量）。 */
const ACTIVATION_EX = 1;

describe("契機スキル使用の確定ダメージ（R-SKL-08、R-PS-04）", () => {
  it("UT-R-SKL-08-030: 攻撃前の契機は候補外で、効果処理中の被弾で検出した候補が完了後に1回だけ発動する", () => {
    for (const steps of [BY_FORMULA, BY_STEP_CONDITION, BY_BRANCH]) {
      const attack = openAttack({ triggers: [BEFORE_ATTACK, AFTER_HIT], steps });
      attack.observeAttack();
      expect(attack.activations()).toBe(0);
      attack.begin();
      attack.hit(attack.owner, 4);
      attack.hit(attack.owner, 8);
      attack.finish("COMPLETED");
      expect(attack.activations()).toBe(0);
      attack.drain();
      expect(attack.activations()).toBe(1);
      expect(attack.ownerNow().currentPp).toBe(attack.owner.currentPp - 1);
    }
  });

  it("UT-R-SKL-08-031: 完了なら全ヒットの合計、中断なら中断までの合計を読む", () => {
    const extraGaugeAfter = (steps: Steps, finish: "COMPLETED" | "INTERRUPTED"): number => {
      const attack = openAttack({ triggers: [AFTER_HIT], steps });
      attack.begin();
      attack.hit(attack.owner, 4);
      if (finish === "COMPLETED") {
        attack.hit(attack.owner, 8);
      }
      attack.finish(finish);
      attack.drain();
      return attack.ownerNow().currentExtraGauge - ACTIVATION_EX;
    };
    expect(extraGaugeAfter(BY_FORMULA, "COMPLETED")).toBe(12);
    expect(extraGaugeAfter(BY_FORMULA, "INTERRUPTED")).toBe(4);
    for (const steps of [BY_STEP_CONDITION, BY_BRANCH]) {
      expect(extraGaugeAfter(steps, "COMPLETED")).toBe(0);
      expect(extraGaugeAfter(steps, "INTERRUPTED")).toBe(1);
    }
  });

  it("UT-R-SKL-08-032: 契機がスキル使用に属さなければ、消費も発動済みの記録もなく不発にする", () => {
    for (const steps of [BY_FORMULA, BY_STEP_CONDITION, BY_BRANCH]) {
      const attack = openAttack({ triggers: [DEFEATED, AFTER_HIT], steps });
      attack.begin();
      attack.defeatOutsideSkillUse(attack.secondEnemy);
      attack.finish("COMPLETED");
      attack.drain();
      expect(attack.activations()).toBe(0);
      expect(attack.ownerNow()).toEqual(attack.owner);
      // 発動済みとして記録していないため、後の成立する契機では発動する。
      attack.begin();
      attack.hit(attack.owner, 4);
      attack.drain();
      expect(attack.activations()).toBe(1);
    }
  });

  it("UT-R-SKL-08-033: 発動直前にも元の使用が未確定なら不発にし、途中の累計を使わない", () => {
    for (const steps of [BY_FORMULA, BY_STEP_CONDITION, BY_BRANCH]) {
      const attack = openAttack({ triggers: [AFTER_HIT], steps });
      attack.begin();
      attack.hit(attack.owner, 4);
      attack.drain();
      expect(attack.activations()).toBe(0);
      expect(attack.ownerNow()).toEqual(attack.owner);
    }
  });

  it("UT-R-SKL-08-034: 確定した合計0は数値として使い、未確定・使用IDなしと区別する", () => {
    const extraGaugeAfter = (steps: Steps): number => {
      const attack = openAttack({ triggers: [AFTER_HIT], steps });
      attack.begin();
      attack.hit(attack.ally, 4);
      attack.finish("COMPLETED");
      attack.drain();
      expect(attack.activations()).toBe(1);
      return attack.ownerNow().currentExtraGauge - ACTIVATION_EX;
    };
    expect(extraGaugeAfter(BY_FORMULA)).toBe(0);
    expect(extraGaugeAfter(BY_STEP_CONDITION)).toBe(1);
    expect(extraGaugeAfter(BY_BRANCH)).toBe(1);
  });

  it("UT-R-SKL-08-035: 候補外にした攻撃前の契機は、最初の契機としても使い切らない", () => {
    const attack = openAttack({
      triggers: [BEFORE_ATTACK, AFTER_HIT],
      steps: BY_FORMULA,
      firstTriggerOnly: true,
    });
    attack.observeAttack();
    attack.begin();
    attack.hit(attack.owner, 4);
    attack.finish("COMPLETED");
    attack.drain();
    expect(attack.activations()).toBe(1);
  });

  it("UT-R-SKL-08-036: 確定合計を参照しないPSは、攻撃前の契機でも発動する", () => {
    const attack = openAttack({ triggers: [BEFORE_ATTACK] });
    attack.observeAttack();
    expect(attack.activations()).toBe(1);
  });
});

describe("契機スキル使用の処理済み対象（R-PS-04、TRIGGER_PRIMARY_TARGET）", () => {
  const primaryAlive: ConditionDefinition = {
    kind: "TARGET_STATE",
    target: { kind: "TRIGGER_PRIMARY_TARGET" },
    field: "IS_DEFEATED",
    op: "EQ",
    value: false,
  };
  const AFTER_USE: Trigger = {
    eventType: "SkillUseCompleted",
    category: "FACT",
    condition: primaryAlive,
  };

  it("UT-R-PS-04-033: 元の使用が処理した先頭の敵がいなければ、契機イベントの対象で代用せず不発にする", () => {
    const attack = openAttack({ triggers: [AFTER_USE] });
    attack.begin();
    attack.process(attack.owner, attack.ally);
    attack.finish("COMPLETED");
    attack.drain();
    // 完了イベントの対象は敵だが、実際に処理したのは味方だけである。
    expect(attack.activations()).toBe(0);
    expect(attack.ownerNow()).toEqual(attack.owner);
  });

  it("UT-R-PS-04-034: 契機が使用IDを持たなければ、契機イベントの対象が敵でも不発にする", () => {
    const attack = openAttack({ triggers: [{ ...DEFEATED, condition: primaryAlive }] });
    attack.begin();
    attack.defeatOutsideSkillUse(attack.enemy);
    attack.finish("COMPLETED");
    attack.drain();
    expect(attack.activations()).toBe(0);
  });

  it("UT-R-PS-04-030: 先頭の敵が発動までに倒れたら、後続の敵へ繰り上げず不発にする", () => {
    const activationsWith = (defeated: "FIRST" | "SECOND"): number => {
      const attack = openAttack({
        triggers: [{ eventType: "SkillUseCompleted", category: "FACT" }],
        steps: [actionStep(GAIN_ONE, { target: { kind: "TRIGGER_PRIMARY_TARGET" } })],
      });
      attack.begin();
      attack.process(attack.ally, attack.enemy, attack.secondEnemy);
      const target = defeated === "FIRST" ? attack.enemy : attack.secondEnemy;
      attack.replace(target.battleUnitId, { currentHp: 0 });
      attack.finish("COMPLETED");
      attack.drain();
      return attack.activations();
    };
    expect(activationsWith("FIRST")).toBe(0);
    expect(activationsWith("SECOND")).toBe(1);
  });
});

describe("候補検出時点で固定する実績（R-PS-04）", () => {
  it("UT-R-PS-04-031: 検出後に加わった処理済み対象・命中を、発動直前の契機条件の再確認へ含めない", () => {
    const notYetOnOwner = (
      kind: "TRIGGER_SKILL_USE_TARGET" | "TRIGGER_SKILL_USE_HIT",
    ): ConditionDefinition => ({
      kind: "NOT",
      condition: { kind, target: { kind: "SELF" } },
    });
    for (const kind of ["TRIGGER_SKILL_USE_TARGET", "TRIGGER_SKILL_USE_HIT"] as const) {
      const attack = openAttack({
        triggers: [{ ...AFTER_HIT, condition: notYetOnOwner(kind) }],
      });
      attack.begin();
      attack.process(attack.ally);
      attack.hit(attack.ally, 4);
      attack.process(attack.owner);
      attack.recorder.record({
        eventType: "HitConfirmed",
        category: "FACT",
        turnNumber: 1,
        cycleNumber: 0,
        skillUseId: attack.recorder.getEvents().at(-1)!.skillUseId!,
        resolutionScopeId: attack.recorder.getEvents().at(-1)!.resolutionScopeId,
        payload: {
          skillDefinitionId: createSkillDefinitionId("SKL_ORIGINAL"),
          effectActionDefinitionId: ORIGINAL_ACTION,
          hitIndex: 0,
          targetUnitId: attack.owner.battleUnitId,
        },
      });
      attack.finish("COMPLETED");
      attack.drain();
      expect(attack.activations()).toBe(1);
    }
  });
});

describe("実績の保持期間（R-PS-04、R-SKL-08）", () => {
  it("UT-R-SKL-08-037: 先のPSの使用が終わった後の候補も元の使用の合計を読み、子のPSは自分を起こしたPSの使用の実績を読む", () => {
    // OWNERのPSとその連鎖が先に終わる。ALLY_2のPSは、同じ被弾を契機に元の使用の合計を読む。
    const sibling = openAttack({
      triggers: [AFTER_HIT],
      allyPassive: {
        triggers: [AFTER_HIT],
        steps: [
          actionStep(GAIN_ONE, {
            stepCondition: {
              kind: "TRIGGER_SKILL_USE_DAMAGE",
              field: "RECEIVED",
              op: "EQ",
              value: 7,
            },
          }),
        ],
      },
    });
    sibling.begin();
    sibling.hit(sibling.ally, 7);
    sibling.finish("COMPLETED");
    sibling.drain();
    expect(sibling.activatedSkills()).toEqual([PASSIVE, ALLY_PASSIVE]);
    expect(sibling.allyNow().currentExtraGauge - ACTIVATION_EX).toBe(1);

    // OWNERのPSの完了を契機とする子は、元の攻撃ではなくOWNERのPSが処理した対象を読む。
    const child = openAttack({
      triggers: [AFTER_HIT],
      allyPassive: {
        triggers: [
          {
            eventType: "PassiveResolved",
            category: "FACT",
            condition: {
              kind: "AND",
              conditions: [
                { kind: "TRIGGER_SKILL_USE_TARGET", target: { kind: "TRIGGER_SOURCE" } },
                {
                  kind: "NOT",
                  condition: { kind: "TRIGGER_SKILL_USE_TARGET", target: { kind: "SELF" } },
                },
              ],
            },
          },
        ],
        steps: [actionStep(GAIN_ONE)],
      },
    });
    child.begin();
    child.process(child.ally);
    child.hit(child.ally, 7);
    child.finish("COMPLETED");
    child.drain();
    expect(child.activatedSkills()).toEqual([PASSIVE, ALLY_PASSIVE]);
  });

  it("UT-R-PS-04-032: 解決スコープの終了処理が起こした連鎖まで実績を保持し、その後に残さない", () => {
    const attack = openAttack({
      triggers: [{ eventType: "RuntimeCounterReset", category: "FACT" }],
      counterUpdates: [
        {
          kind: "INCREMENT",
          counter: createRuntimeCounterId("RUNTIME_COUNTER_SCOPED"),
          scope: "SKILL_RUNTIME",
          trigger: {
            eventType: "DamageApplied",
            category: "FACT",
            sourceSelector: "ANY",
            targetSelector: "ANY",
            condition: { kind: "TRUE" },
          },
          amount: 1,
          resetScope: "RESOLUTION_SCOPE",
        },
      ],
      allyPassive: {
        triggers: [
          {
            eventType: "PassiveResolved",
            category: "FACT",
            condition: { kind: "TRIGGER_SKILL_USE_TARGET", target: { kind: "TRIGGER_SOURCE" } },
          },
        ],
        steps: [actionStep(GAIN_ONE)],
      },
    });
    attack.begin();
    attack.hit(attack.owner, 4);
    attack.finish("COMPLETED");
    attack.drain();
    expect(attack.activations()).toBe(0);
    expect(attack.recorder.skillUseHistory.heldSkillUseCount).toBe(1);
    attack.closeScope();
    // 終了処理のリセットでOWNERのPSが、その完了でALLY_2のPSが発動する。
    expect(attack.activatedSkills()).toEqual([PASSIVE, ALLY_PASSIVE]);
    expect(attack.recorder.skillUseHistory.heldSkillUseCount).toBe(0);
    const hit = attack.recorder.getEvents().find((event) => event.eventType === "DamageApplied")!;
    expect(attack.recorder.targetMaximumHpOf(hit)).toBeUndefined();
  });
});
