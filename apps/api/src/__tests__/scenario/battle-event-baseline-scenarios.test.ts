import { describe, expect, it } from "vitest";
import type { BattleLogEvent } from "../../application/observation/battle-log-event.js";
import { createSkillDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";
import { createEffectActionDefinition } from "../../domain/catalog/definitions/effect-action-definition-factory.js";
import type {
  EffectActionDefinition,
  EffectActionDefinitionInput,
} from "../../domain/catalog/definitions/effect-action-definition.js";
import {
  createSkillDefinition,
  type SkillDefinition,
  type SkillDefinitionInput,
} from "../../domain/catalog/definitions/skill-definition.js";
import {
  auditCumulativeDamageCounterUpdates,
  findChargeReleaseTargetOrders,
} from "../../testing/audit/battle-event-audit.js";
import { CatalogBuilder } from "../../testing/scenario/catalog-builder.js";
import {
  battleCommand,
  formationSlot,
  unitDefinition,
} from "../../testing/scenario/definition-builders.js";
import { assertBattleInvariants, runScenario } from "../../testing/scenario/run-scenario.js";

/**
 * 戦闘イベント移行前の通常処理とPS連鎖の差を、合成カタログの最小例で固定する
 * （`docs/戦闘イベント実装計画.md` 第1節）。期待値は移行前の観測であり、各差分を
 * 解消する変更で同じ差分のうちに仕様側の期待値へ置き換える。
 */

function action(input: EffectActionDefinitionInput): EffectActionDefinition {
  return createEffectActionDefinition(input, "effectAction");
}

function skill(input: SkillDefinitionInput): SkillDefinition {
  return createSkillDefinition(input);
}

const ONE_ENEMY = {
  targetBindingId: "TGT_ENEMY",
  selector: { kind: "SELECT", side: "ENEMY", count: 1, order: ["DEFAULT"] },
} as const;

const enemyStep = (effectActionDefinitionId: string) =>
  ({
    kind: "ACTION",
    target: { kind: "BINDING", targetBindingId: "TGT_ENEMY" },
    actions: [{ effectActionDefinitionId }],
  }) as const;

/** 会心判定で乱数を消費しない一定量のダメージ。ASとPSで同じ定義を使い、被弾量を揃える。 */
const HIT = action({
  effectActionDefinitionId: "ACT_HIT",
  kind: "DAMAGE",
  payload: {
    damageType: "PHYSICAL",
    formula: { kind: "SKILL_POWER", power: 1 },
    hitCount: 1,
    critical: { mode: "PREVENTED" },
  },
});

function events(result: { readonly events: readonly BattleLogEvent[] }, type: string) {
  return result.events.filter((event) => event.type === type);
}

function detailsOf(event: BattleLogEvent): Record<string, unknown> {
  return event.details as Record<string, unknown>;
}

describe("cumulative damage counter: an AS hit and a PS hit of the same amount", () => {
  const COUNTER = "CNT_TAKEN";

  /**
   * 敵から受けた累計被ダメージを数えるだけのPS。PSは契機を1つ以上必要とするため、
   * 存在しないカウンターの変化を契機にして発動しないようにする。
   */
  const counterOwner = skill({
    skillDefinitionId: "SKL_COUNTER_OWNER",
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    triggers: [
      {
        eventType: "RuntimeCounterChanged",
        category: "FACT",
        sourceSelector: "SELF",
        targetSelector: "ANY",
        condition: { kind: "EVENT_PAYLOAD", field: "counter", op: "EQ", value: "CNT_UNUSED" },
      },
    ],
    counterUpdates: [
      {
        kind: "CUMULATIVE_DAMAGE_THRESHOLD",
        counter: COUNTER,
        scope: "SKILL_RUNTIME",
        trigger: {
          eventType: "DamageApplied",
          category: "FACT",
          sourceSelector: "ENEMY",
          targetSelector: "SELF",
        },
        maxHpRatio: 0.01,
      },
    ],
    resolution: {
      kind: "IMMEDIATE",
      steps: [
        {
          kind: "ACTION",
          target: { kind: "SELF" },
          actions: [{ effectActionDefinitionId: "ACT_HIT" }],
        },
      ],
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "counter owner" },
  });

  const attack = skill({
    skillDefinitionId: "SKL_ATTACK",
    skillType: "AS",
    cost: { resource: "AP", amount: 1 },
    resolution: { kind: "IMMEDIATE", targetBindings: [ONE_ENEMY], steps: [enemyStep("ACT_HIT")] },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "attack" },
  });

  /** 自身のAS完了を契機に、ASと同じダメージを同じ敵へ与えるPS。 */
  const followUp = skill({
    skillDefinitionId: "SKL_FOLLOW_UP",
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    triggers: [
      {
        eventType: "SkillUseCompleted",
        category: "FACT",
        sourceSelector: "SELF",
        targetSelector: "ANY",
        condition: { kind: "EVENT_PAYLOAD", field: "skillType", op: "EQ", value: "AS" },
      },
    ],
    resolution: { kind: "IMMEDIATE", targetBindings: [ONE_ENEMY], steps: [enemyStep("ACT_HIT")] },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "follow up" },
  });

  function run() {
    const catalog = new CatalogBuilder()
      .withUnit(
        unitDefinition("UNIT_ATTACKER", {
          baseStats: {
            maximumHp: 100000,
            attack: 1000,
            defense: 0,
            actionSpeed: 200,
            maximumAp: 1,
          },
          activeSkillDefinitionIds: [createSkillDefinitionId("SKL_ATTACK")],
          passiveSkillDefinitionIds: [createSkillDefinitionId("SKL_FOLLOW_UP")],
        }),
        unitDefinition("UNIT_COUNTER", {
          baseStats: { maximumHp: 100000, attack: 0, defense: 0, maximumAp: 0 },
          passiveSkillDefinitionIds: [createSkillDefinitionId("SKL_COUNTER_OWNER")],
        }),
      )
      .withSkill(counterOwner, attack, followUp)
      .withEffectAction(HIT)
      .build();
    const result = runScenario({
      catalog,
      command: battleCommand({
        allyFormation: { slots: [formationSlot("UNIT_ATTACKER", 0)], memoryDefinitionIds: [] },
        enemyFormation: { slots: [formationSlot("UNIT_COUNTER", 0)], memoryDefinitionIds: [] },
        turnLimit: 1,
      }),
      randomValues: Array.from({ length: 50 }, () => 0.5),
    });
    return { catalog, result };
  }

  it("SCN-BTL-054 [R-EFF-11]: before the migration, only the AS hit records a counter update; the audit reports the PS hit", () => {
    const { catalog, result } = run();
    assertBattleInvariants(result);

    const hits = events(result, "DAMAGE_APPLIED");
    expect(
      hits.map((hit) => (detailsOf(hit).hpBefore as number) - (detailsOf(hit).hpAfter as number)),
    ).toEqual([1000, 1000]);
    const [asHit, psHit] = hits;
    const updatesFor = (hit: BattleLogEvent) =>
      events(result, "RUNTIME_COUNTER_CHANGED").filter(
        (event) => event.parentSequence === hit.sequence && detailsOf(event).counter === COUNTER,
      );
    expect(updatesFor(asHit!)).toHaveLength(1);
    expect(updatesFor(psHit!)).toHaveLength(0);

    const audit = auditCumulativeDamageCounterUpdates(result.events, result.unitRoster, catalog);
    expect(audit.checked).toBe(2);
    expect(audit.missing).toEqual([
      {
        damageSequence: psHit!.sequence,
        targetUnitId: "enemy:1",
        counter: COUNTER,
        skillDefinitionId: "SKL_COUNTER_OWNER",
        fromPassive: true,
      },
    ]);
  });
});

describe("charge release: target confirmation and the pre-use chain", () => {
  /**
   * 他の味方の使用前の通知を契機に、敵の先頭へステルスを付けるPS。チャージ中の使用者
   * 自身のPSは候補にならない（R-SKL-05）ため、使用者とは別の味方に持たせる。使用者と
   * 同じ列の後列に置き、使用者と同じ敵（左列）を既定順の先頭にする。
   */
  const stealth = action({
    effectActionDefinitionId: "ACT_STEALTH",
    kind: "APPLY_STATUS",
    payload: {
      status: "STEALTH",
      duration: { dispellable: true, timeLimit: { unit: "TURN", count: 1 } },
    },
  });

  const preUseStealth = skill({
    skillDefinitionId: "SKL_PRE_USE_STEALTH",
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    triggers: [
      {
        eventType: "SkillUseStarting",
        category: "TIMING",
        sourceSelector: "OTHER_ALLY",
        targetSelector: "ANY",
        condition: { kind: "EVENT_PAYLOAD", field: "skillType", op: "EQ", value: "AS" },
      },
    ],
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: [ONE_ENEMY],
      steps: [enemyStep("ACT_STEALTH")],
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "pre-use stealth" },
  });

  const immediateAttack = skill({
    skillDefinitionId: "SKL_SINGLE",
    skillType: "AS",
    cost: { resource: "AP", amount: 1 },
    resolution: { kind: "IMMEDIATE", targetBindings: [ONE_ENEMY], steps: [enemyStep("ACT_HIT")] },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "single" },
  });

  const chargeAttack = skill({
    skillDefinitionId: "SKL_SINGLE",
    skillType: "AS",
    cost: { resource: "AP", amount: 1 },
    resolution: {
      kind: "CHARGE",
      targetBindings: [],
      steps: [],
      chargeRelease: { targetBindings: [ONE_ENEMY], steps: [enemyStep("ACT_HIT")] },
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "single (charge)" },
  });

  function run(attackSkill: SkillDefinition, turnLimit: number) {
    const catalog = new CatalogBuilder()
      .withUnit(
        unitDefinition("UNIT_ATTACKER", {
          baseStats: {
            maximumHp: 100000,
            attack: 1000,
            defense: 0,
            actionSpeed: 200,
            maximumAp: 1,
          },
          activeSkillDefinitionIds: [createSkillDefinitionId("SKL_SINGLE")],
        }),
        unitDefinition("UNIT_SUPPORT", {
          baseStats: { maximumHp: 100000, attack: 0, defense: 0, maximumAp: 0 },
          passiveSkillDefinitionIds: [createSkillDefinitionId("SKL_PRE_USE_STEALTH")],
        }),
        unitDefinition("UNIT_TARGET", {
          baseStats: { maximumHp: 100000, attack: 0, defense: 0, maximumAp: 0 },
        }),
      )
      .withSkill(attackSkill, preUseStealth)
      .withEffectAction(HIT, stealth)
      .build();
    return runScenario({
      catalog,
      command: battleCommand({
        allyFormation: {
          slots: [formationSlot("UNIT_ATTACKER", 0), formationSlot("UNIT_SUPPORT", 0, "REAR")],
          memoryDefinitionIds: [],
        },
        enemyFormation: {
          slots: [formationSlot("UNIT_TARGET", 0), formationSlot("UNIT_TARGET", 1)],
          memoryDefinitionIds: [],
        },
        turnLimit,
      }),
      randomValues: Array.from({ length: 50 }, () => 0.5),
    });
  }

  /** ステルスの付与と被弾を発生順に並べる。 */
  const timeline = (result: ReturnType<typeof run>) =>
    result.events.flatMap((event) => {
      if (
        event.type === "EFFECT_APPLIED" &&
        detailsOf(event).effectActionDefinitionId === "ACT_STEALTH"
      ) {
        return [`STEALTH(${String(detailsOf(event).targetUnitId)})`];
      }
      if (event.type === "DAMAGE_APPLIED") {
        return [`HIT(${String(detailsOf(event).targetUnitId)})`];
      }
      return [];
    });

  it("SCN-BTL-055 [R-SKL-05, R-TGT-01]: before the migration, an immediate use confirms targets after the pre-use stealth, but a charge release confirms them first", () => {
    const immediate = run(immediateAttack, 1);
    assertBattleInvariants(immediate);
    expect(timeline(immediate)).toEqual(["STEALTH(enemy:1)", "HIT(enemy:2)"]);

    const charged = run(chargeAttack, 1);
    assertBattleInvariants(charged);
    expect(timeline(charged)).toEqual(["STEALTH(enemy:1)", "HIT(enemy:1)"]);
    expect(findChargeReleaseTargetOrders(charged.events)).toMatchObject([
      { skillDefinitionId: "SKL_SINGLE", targetsBeforePreUse: true },
    ]);
  });
});
