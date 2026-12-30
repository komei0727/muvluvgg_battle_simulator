import { describe, expect, it } from "vitest";
import { applyDamageAction } from "../../domain/battle/combat/damage-application-service.js";
import { OUTSIDE_ATTACK } from "../../domain/battle/combat/damage-execution-record.js";
import type { AppliedEffect } from "../../domain/battle/model/applied-effect.js";
import type { BattleUnit } from "../../domain/battle/model/battle-unit.js";
import { createHitPoint } from "../../domain/battle/model/resource-gauge.js";
import { createSkillDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";
import { createBattleUnitId } from "../../domain/shared/ids.js";
import { reproduceDamageCalculated } from "../../testing/audit/damage-calculated-identity.js";
import { incomingDamageModEffect } from "../../testing/fixtures/damage-application.js";
import { seedRecorder } from "../../testing/fixtures/event-seed.js";
import { effectActionFrom, loadProductionSnapshot } from "../../testing/fixtures/index.js";
import {
  PRODUCTION_CATALOG_DIR,
  productionBoard,
} from "../../testing/production-unit/skill-behaviour.js";
import { SequenceRandomSource } from "../../testing/random/sequence-random-source.js";

/**
 * 「HP×N%のダメージを与える」型（R-CRT-04）の実定義について、最終ダメージの上限（R-DMG-02 #5）と
 * 有利属性の倍率が乗らないこと（R-ATR-02）を、原文の割合から確かめる。
 *
 * 使用者は攻撃力1000・最大HP100000、対象は最大HP100000で、使用者が有利属性になる。
 */
const MAXIMUM_HP = 100_000;
const ATTACK = 1_000;
const TARGET_ID = "enemy:front";

interface CappedCase {
  readonly unitDefinitionId: string;
  readonly effectActionDefinitionId: string;
  /** 原文の「攻撃力×M%を上限とする」を攻撃力1000で計算した値。 */
  readonly cap: number;
  /** 割合の基準になるHP。`LOST`は対象の失ったHP。 */
  readonly basis: "TARGET_CURRENT" | "TARGET_LOST" | "SELF_CURRENT";
  /** 基準のHPが400のときの、増減を掛ける前のダメージ（原文の割合×400）。 */
  readonly shareOf400: number;
}

const CAPPED: readonly CappedCase[] = [
  {
    unitDefinitionId: "UNIT_AOI_ELEGANT",
    effectActionDefinitionId: "ACT_AOI_ELEGANT_AS2_BONUS_DAMAGE",
    cap: 500,
    basis: "TARGET_CURRENT",
    shareOf400: 80,
  },
  {
    unitDefinitionId: "UNIT_ELENA_MOODMAKER",
    effectActionDefinitionId: "ACT_ELENA_MOODMAKER_AS2_DAMAGE",
    cap: 500,
    basis: "TARGET_CURRENT",
    shareOf400: 50,
  },
  {
    unitDefinitionId: "UNIT_LILY_SINGER",
    effectActionDefinitionId: "ACT_LILY_SINGER_EX_DAMAGE",
    cap: 750,
    basis: "SELF_CURRENT",
    shareOf400: 300,
  },
  {
    unitDefinitionId: "UNIT_LYDIA_SUMMER",
    effectActionDefinitionId: "ACT_LYDIA_SUMMER_AS1_BACKROW_BONUS",
    cap: 150,
    basis: "TARGET_CURRENT",
    shareOf400: 30,
  },
  {
    unitDefinitionId: "UNIT_LYDIA_SUMMER_TEX",
    effectActionDefinitionId: "ACT_LYDIA_SUMMER_TEX_AS1_BACKROW_BONUS",
    cap: 150,
    basis: "TARGET_CURRENT",
    shareOf400: 30,
  },
  {
    unitDefinitionId: "UNIT_MERU_FLATSPIN",
    effectActionDefinitionId: "ACT_MERU_FLATSPIN_EX_DAMAGE_EXTRA",
    cap: 800,
    basis: "TARGET_LOST",
    shareOf400: 200,
  },
  {
    unitDefinitionId: "UNIT_SHOUKA_BEACH",
    effectActionDefinitionId: "ACT_SHOUKA_BEACH_EX_DAMAGE",
    cap: 750,
    basis: "TARGET_CURRENT",
    shareOf400: 140,
  },
  {
    unitDefinitionId: "UNIT_SHOUKA_BEACH_TEX",
    effectActionDefinitionId: "ACT_SHOUKA_BEACH_TEX_EX_DAMAGE",
    cap: 750,
    basis: "TARGET_CURRENT",
    shareOf400: 140,
  },
  {
    unitDefinitionId: "UNIT_STELLA_STATUE",
    effectActionDefinitionId: "ACT_STELLA_STATUE_PS1_DAMAGE",
    cap: 1500,
    basis: "TARGET_CURRENT",
    shareOf400: 360,
  },
];

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
  ...CAPPED.map(({ unitDefinitionId }) => unitDefinitionId),
  "UNIT_LAYLA_ENTREPRENEUR",
  "UNIT_LILY_HERO",
  "UNIT_MAO_COMMITTEE",
  "UNIT_SAYA_BUNNY",
]);

/** 基準のHPが`basisHp`になる使用者と対象のHP。基準でない側は満タンのままにする。 */
function hitPoints(basis: CappedCase["basis"], basisHp: number) {
  switch (basis) {
    case "SELF_CURRENT":
      return { attackerHp: basisHp, targetHp: MAXIMUM_HP };
    case "TARGET_CURRENT":
      return { attackerHp: MAXIMUM_HP, targetHp: basisHp };
    case "TARGET_LOST":
      return { attackerHp: MAXIMUM_HP, targetHp: MAXIMUM_HP - basisHp };
  }
}

function hitWith(
  unitDefinitionId: string,
  effectActionDefinitionId: string,
  hp: { readonly attackerHp: number; readonly targetHp: number },
  effects: readonly AppliedEffect[] = [],
): Record<string, unknown> {
  const definition = effectActionFrom(snapshot, effectActionDefinitionId);
  if (definition.kind !== "DAMAGE") {
    throw new Error(`${effectActionDefinitionId} is not a DAMAGE EffectAction`);
  }
  const board = productionBoard(snapshot, unitDefinitionId, {
    subject: { attribute: "AGGRESSIVE" },
    combatStats: {
      maximumHp: MAXIMUM_HP,
      attack: ATTACK,
      defense: 0,
      criticalRate: 0,
      affinityBonus: 0.25,
    },
  });
  const units = board.units.map((unit): BattleUnit => {
    if (unit.battleUnitId === board.subject.battleUnitId) {
      return { ...unit, currentHp: createHitPoint(hp.attackerHp, MAXIMUM_HP) };
    }
    return unit.battleUnitId === createBattleUnitId(TARGET_ID)
      ? {
          ...unit,
          attribute: "SHY",
          currentHp: createHitPoint(hp.targetHp, MAXIMUM_HP),
          appliedEffects: effects,
        }
      : unit;
  });
  const attacker = units.find((unit) => unit.battleUnitId === board.subject.battleUnitId)!;
  const seeded = seedRecorder(`B_${effectActionDefinitionId}`);
  applyDamageAction(
    attacker,
    [
      {
        targetUnitId: createBattleUnitId(TARGET_ID),
        effectActionDefinitionId: definition.effectActionDefinitionId,
        hitIndex: 0,
      },
    ],
    definition,
    units,
    new SequenceRandomSource(new Array<number>(8).fill(0.99)),
    {
      recorder: seeded.recorder,
      turnNumber: 1,
      cycleNumber: 1,
      actionId: seeded.recorder.nextActionId(),
      skillUseId: seeded.recorder.nextSkillUseId(),
      resolutionScopeId: seeded.resolutionScopeId,
      rootEventId: seeded.rootEventId,
      attackStartHitPoints: OUTSIDE_ATTACK,
      parentEventId: seeded.rootEventId,
      skillDefinitionId: createSkillDefinitionId("SKL_TEST"),
    },
  );
  return seeded.recorder.getEvents().find((event) => event.eventType === "DamageCalculated")!
    .payload as Record<string, unknown>;
}

const damageUp = incomingDamageModEffect("UP", TARGET_ID, 1);
const damageDown = incomingDamageModEffect("DOWN", TARGET_ID, -0.5);

describe("HP×N%のダメージを与える攻撃（R-DMG-02 #5、R-ATR-02、R-CRT-04）", () => {
  it.each(CAPPED)(
    "IT-CAT-HPSHARE-001 [R-DMG-02] $effectActionDefinitionId は、増加・軽減のどちらが掛かっても上限で止まる",
    ({ unitDefinitionId, effectActionDefinitionId, cap, basis }) => {
      // 基準のHPを80000に置くと、軽減で半減しても全定義が上限を超える。
      const hp = hitPoints(basis, 80_000);
      for (const effects of [[], [damageUp], [damageDown]]) {
        const calculated = hitWith(unitDefinitionId, effectActionDefinitionId, hp, effects);
        expect(calculated).toMatchObject({
          damageCap: cap,
          damageCapApplied: true,
          finalDamage: cap,
        });
        expect(reproduceDamageCalculated(calculated).finalDamage).toBe(cap);
      }
    },
  );

  it.each(CAPPED)(
    "IT-CAT-HPSHARE-002 [R-DMG-02, R-ATR-02] $effectActionDefinitionId は、上限に届かなければ増減がそのまま反映され、有利属性は乗らない",
    ({ unitDefinitionId, effectActionDefinitionId, basis, shareOf400 }) => {
      const hp = hitPoints(basis, 400);
      const damageOf = (effects: readonly AppliedEffect[]) =>
        hitWith(unitDefinitionId, effectActionDefinitionId, hp, effects);
      expect(damageOf([])).toMatchObject({
        attributeMultiplier: 1,
        isFavorableAttribute: true,
        attributeAffinityExcluded: true,
        damageCapApplied: false,
        finalDamage: shareOf400,
      });
      expect(damageOf([damageDown])["finalDamage"]).toBe(shareOf400 / 2);
    },
  );

  it("IT-CAT-HPSHARE-003 [R-ATR-02, R-CRT-04] 上限を持たないレイラPS2の「自身の最大HP×20%のダメージ」にも有利属性は乗らない", () => {
    const calculated = hitWith(
      "UNIT_LAYLA_ENTREPRENEUR",
      "ACT_LAYLA_ENTREPRENEUR_PS2_DAMAGE_MAXHP",
      { attackerHp: MAXIMUM_HP, targetHp: MAXIMUM_HP },
    );
    expect(calculated).toMatchObject({
      attributeMultiplier: 1,
      attributeAffinityExcluded: true,
      finalDamage: 20_000,
    });
    expect(calculated).not.toHaveProperty("damageCap");
  });

  it.each([
    ["UNIT_LILY_HERO", "ACT_LILY_HERO_AS1_DAMAGE_HPCOST"],
    ["UNIT_MAO_COMMITTEE", "ACT_MAO_COMMITTEE_AS1_DAMAGE"],
    ["UNIT_SAYA_BUNNY", "ACT_SAYA_BUNNY_EX_DAMAGE_EXTRA"],
  ])(
    "IT-CAT-HPSHARE-004 [R-ATR-02, R-CRT-04] (negative) 消費分HP型と、会心しない威力攻撃には有利属性が乗る: %s %s",
    (unitDefinitionId, effectActionDefinitionId) => {
      const calculated = hitWith(unitDefinitionId, effectActionDefinitionId, {
        attackerHp: MAXIMUM_HP,
        targetHp: MAXIMUM_HP,
      });
      expect(calculated["attributeMultiplier"]).toBe(1.25);
      expect(calculated).not.toHaveProperty("attributeAffinityExcluded");
      expect(calculated).not.toHaveProperty("damageCap");
    },
  );
});
