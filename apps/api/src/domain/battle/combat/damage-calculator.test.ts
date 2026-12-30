import { markerHoldingsOf } from "../model/marker-holdings.js";
import { describe, expect, it } from "vitest";
import { calculateDamage, type DamageCalculationInput } from "./damage-calculator.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import type { Attribute } from "../../catalog/definitions/catalog-enums.js";
import { fc, PROPERTY_ASSERT_CONFIG } from "../../../testing/property/index.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import { createBattleUnitId } from "../../shared/ids.js";
import { createMarkerInstanceId } from "../../shared/event-ids.js";
import { createMarkerId, createUnitDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import type { Side } from "../../shared/side.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";

function unitAt(id: string, side: Side, overrides: Partial<BattleUnit> = {}): BattleUnit {
  const position = { row: "FRONT" as const, column: "LEFT" as const };
  const member: BattlePartyMember = {
    enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
    battleUnitId: createBattleUnitId(id),
    unitDefinitionId: createUnitDefinitionId("UNIT_A"),
    attribute: "AGGRESSIVE",
    position,
    globalCoordinate: toGlobalCoordinate(side, position),
    combatStats: {
      maximumHp: 100,
      attack: 50,
      defense: 20,
      criticalRate: 0.1,
      actionSpeed: 10,
      criticalDamageBonus: 0.5,
      affinityBonus: 0.25,
      subAffinityBonus: 0.15,
    },
  };
  return {
    ...createBattleUnit(member, side, { maximumAp: 3, maximumPp: 3, maximumExtraGauge: 100 }),
    ...overrides,
  };
}

function input(overrides: Partial<DamageCalculationInput> = {}): DamageCalculationInput {
  const skillSource = unitAt("U_ATTACKER", "ALLY");
  const target = unitAt("U_TARGET", "ENEMY");
  return {
    attackerAttack: 50,
    attackerAttribute: "AGGRESSIVE",
    attackerAffinityBonus: 0,
    attackerSubAffinityBonus: 0,
    defenderDefense: 20,
    defenderAttribute: "AGGRESSIVE",
    defenseIgnoreRate: 0,
    skillPowerFormula: { kind: "SKILL_POWER", power: 1 },
    damageModifiers: [],
    criticalMultiplier: 1,
    formulaContext: { skillSource, target, allUnits: [skillSource, target] },
    ...overrides,
  };
}

describe("calculateDamage", () => {
  it("UT-R-DMG-01-001: base damage is attack minus defense, scaled by skill power", () => {
    expect(calculateDamage(input()).finalDamage).toBe(30);
  });

  it("UT-R-DMG-01-002: SKILL_POWER formula scales the base damage", () => {
    expect(
      calculateDamage(input({ skillPowerFormula: { kind: "SKILL_POWER", power: 1.5 } }))
        .finalDamage,
    ).toBe(45);
  });

  it("UT-R-DMG-01-003: a favorable attribute applies 100% plus the attacker's affinity bonus (R-ATR-02)", () => {
    // AGGRESSIVE is favorable against SHY。属性相性ボーナスは既定25%（Q-CAT-05）に
    // ギア10ppを足した35%のユニットを想定する。
    const result = calculateDamage(
      input({
        attackerAttribute: "AGGRESSIVE",
        defenderAttribute: "SHY",
        attackerAffinityBonus: 0.35,
      }),
    );
    expect(result.finalDamage).toBe(Math.floor(30 * 1.35));
  });

  it("UT-R-DMG-01-004: a non-favorable attribute never applies the affinity bonus", () => {
    // AGGRESSIVE is only favorable against SHY, not against another AGGRESSIVE.
    const result = calculateDamage(
      input({
        attackerAttribute: "AGGRESSIVE",
        defenderAttribute: "AGGRESSIVE",
        attackerAffinityBonus: 0.5,
      }),
    );
    expect(result.finalDamage).toBe(30);
  });

  it("UT-R-ATR-02-013: excludesAttributeAffinity fixes the attribute multiplier at 1 for both the main and the sub attribute, while the matchup itself is still reported", () => {
    const main = calculateDamage(
      input({
        attackerAttribute: "AGGRESSIVE",
        defenderAttribute: "SHY",
        attackerAffinityBonus: 0.25,
        excludesAttributeAffinity: true,
      }),
    );
    expect(main.attributeMultiplier).toBe(1);
    expect(main.isFavorableAttribute).toBe(true);
    expect(main.finalDamage).toBe(30);

    const sub = calculateDamage(
      input({
        attackerAttribute: "SHY",
        attackerSubAttribute: "AGGRESSIVE",
        defenderAttribute: "SHY",
        attackerSubAffinityBonus: 0.5,
        excludesAttributeAffinity: true,
      }),
    );
    expect(sub.attributeMultiplier).toBe(1);
    expect(sub.isSubAttributeFavorable).toBe(true);
    expect(sub.finalDamage).toBe(30);
  });

  it("UT-R-DMG-01-005: defenseIgnoreRate reduces the effective defense before subtraction", () => {
    const result = calculateDamage(
      input({ attackerAttack: 50, defenderDefense: 40, defenseIgnoreRate: 0.5 }),
    );
    // effective defense = 40 * (1 - 0.5) = 20; base damage = 50 - 20 = 30
    expect(result.finalDamage).toBe(30);
  });

  it("UT-R-DMG-01-006: the resolved critical multiplier scales the final damage", () => {
    expect(calculateDamage(input({ criticalMultiplier: 2 })).finalDamage).toBe(60);
  });

  it("UT-DAMAGE-CALCULATOR-001 (R-DMG-02 finalization, partial): the final result truncates any fractional part", () => {
    const result = calculateDamage(
      input({ skillPowerFormula: { kind: "SKILL_POWER", power: 1.03 } }),
    );
    // 30 * 1.03 = 30.9 -> floor -> 30
    expect(result.finalDamage).toBe(30);
  });

  it("UT-DAMAGE-CALCULATOR-002 (R-DMG-02 finalization, partial): attack at or below defense still deals a minimum of 1 damage", () => {
    expect(calculateDamage(input({ attackerAttack: 10, defenderDefense: 20 })).finalDamage).toBe(1);
    expect(calculateDamage(input({ attackerAttack: 20, defenderDefense: 20 })).finalDamage).toBe(1);
  });

  it("UT-DAMAGE-CALCULATOR-003 (R-NUM-04): a skillPowerFormula kind other than SKILL_POWER bypasses attack/defense entirely — its evaluated result IS the base damage, not a multiplier on (attack - defense)", () => {
    // An HP-ratio base formula such as CURRENT_HP_RATIO(TARGET, 0.25).
    const result = calculateDamage(
      input({
        skillPowerFormula: {
          kind: "CURRENT_HP_RATIO",
          source: { kind: "TARGET" },
          ratio: 0.25,
        },
      }),
    );
    // target.currentHp = 100 (full at creation); baseDamage = 100 * 0.25 = 25.
    // attackerAttack(50) must NOT multiply in here — only SKILL_POWER does that.
    expect(result.skillPower).toBe(1);
    expect(result.finalDamage).toBe(25);
  });

  // 実Catalogの`CURRENT_HP_RATIO`型攻撃のうち`critical.mode: PREVENTED`を宣言した
  // ものは、この関数へ届く`criticalMultiplier`が常に1になる（R-CRT-04）。ここが
  // 固定するのは計算器の契約 — 渡された倍率はFormula種別によらず素通しする。
  it("UT-DAMAGE-CALCULATOR-010 (R-NUM-04): a non-SKILL_POWER base damage still passes the given attribute/critical/actionDamageMultiplier straight through", () => {
    const result = calculateDamage(
      input({
        skillPowerFormula: {
          kind: "CURRENT_HP_RATIO",
          source: { kind: "TARGET" },
          ratio: 0.25,
        },
        attackerAttribute: "AGGRESSIVE",
        defenderAttribute: "SHY",
        attackerAffinityBonus: 0.35,
        criticalMultiplier: 2,
        damageModifiers: [{ kind: "CONSTANT", value: 0.1 }],
      }),
    );
    // baseDamage = 25; attributeMultiplier = 1.35; criticalMultiplier = 2;
    // actionDamageMultiplier = 1.1 -> 25 * 1.35 * 2 * 1.1 = 74.25 -> floor 74.
    expect(result.finalDamage).toBe(74);
  });

  it("UT-R-DMG-01-007: damageModifiers sum as signed ratios into an Action内追加ダメージ倍率 of 1 + Σvalues", () => {
    const result = calculateDamage(
      input({
        damageModifiers: [
          { kind: "CONSTANT", value: 0.1 },
          { kind: "CONSTANT", value: 0.05 },
        ],
      }),
    );
    // 1 + 0.1 + 0.05 = 1.15; 30 * 1.15 = 34.5 -> floor -> 34
    expect(result.finalDamage).toBe(34);
  });

  it("UT-R-DMG-01-008: a damageModifiers sum below -100% clamps the Action内追加ダメージ倍率 to 0, not negative", () => {
    const result = calculateDamage(input({ damageModifiers: [{ kind: "CONSTANT", value: -1.5 }] }));
    // multiplier clamps to 0, so calculated damage is 0 — but the minimum-1-damage floor (R-DMG-02) still applies.
    expect(result.finalDamage).toBe(1);
  });

  it("UT-R-DMG-01-009 (DMG-002, Issue #192): the outgoing and incoming DamageModifier multipliers both scale the calculated damage", () => {
    const result = calculateDamage(
      input({ outgoingDamageMultiplier: 1.1, incomingDamageMultiplier: 0.5 }),
    );
    // base 30 * skillPower 1 * attribute 1 * critical 1 * outgoing 1.1 * incoming 0.5 = 16.5
    expect(result.preTruncationDamage).toBeCloseTo(16.5);
    expect(result.finalDamage).toBe(16);
    expect(result.outgoingDamageMultiplier).toBe(1.1);
    expect(result.incomingDamageMultiplier).toBe(0.5);
  });

  it("UT-R-DMG-01-010 (DMG-002, Issue #192): both DamageModifier multipliers default to 1 when the caller supplies none", () => {
    const result = calculateDamage(input());
    expect(result.outgoingDamageMultiplier).toBe(1);
    expect(result.incomingDamageMultiplier).toBe(1);
    expect(result.finalDamage).toBe(30);
  });

  // --- R-CFS-02 (DMG-009, Issue #193): 混乱時のダメージ ---

  const confusion = { damageReductionRate: 0.3, lowAttackBaseDamageRate: 0.1 };

  it("UT-R-CFS-02-001: applies the confusion multiplier (1 - damageReductionRate) on top of the ordinary calculation", () => {
    const result = calculateDamage(input({ confusion }));
    // 基礎ダメージ 50 - 20 = 30、混乱倍率 0.7 → 21
    expect(result.confusionDamageMultiplier).toBe(0.7);
    expect(result.finalDamage).toBe(21);
  });

  it("UT-R-CFS-02-002: the confusion multiplier is 1 when the attacker is not confused", () => {
    const result = calculateDamage(input());
    expect(result.confusionDamageMultiplier).toBe(1);
    expect(result.finalDamage).toBe(30);
  });

  it("UT-R-CFS-02-003: substitutes attack x lowAttackBaseDamageRate for the base damage when attack is at or below the effective defense", () => {
    // 攻撃力50 = 実効防御力50（境界: 「以下」なので差し替える）。
    // 基礎ダメージ 50 * 0.1 = 5、混乱倍率 0.7 → 3.5 → 切り捨てて3
    const boundary = calculateDamage(input({ attackerAttack: 50, defenderDefense: 50, confusion }));
    expect(boundary.finalDamage).toBe(3);
    // 攻撃力 < 実効防御力でも同じ差し替えを行う（通常なら基礎ダメージ0 → 最低1）。
    const below = calculateDamage(input({ attackerAttack: 50, defenderDefense: 80, confusion }));
    expect(below.finalDamage).toBe(3);
  });

  it("UT-R-CFS-02-004: keeps the ordinary base damage when attack exceeds the effective defense by even 1", () => {
    const result = calculateDamage(input({ attackerAttack: 51, defenderDefense: 50, confusion }));
    // 差分1 × 混乱倍率0.7 = 0.7 → R-DMG-02の最低1ダメージ
    expect(result.finalDamage).toBe(1);
  });

  it("UT-R-CFS-02-005: the substitution follows the effective defense, so defense piercing can lift the attacker back above it", () => {
    const result = calculateDamage(
      input({ attackerAttack: 50, defenderDefense: 80, defenseIgnoreRate: 0.5, confusion }),
    );
    // 実効防御力 40 < 攻撃力 50 なので差し替えない: (50 - 40) * 0.7 = 7
    expect(result.finalDamage).toBe(7);
  });

  it("UT-R-CFS-02-006: leaves non-SKILL_POWER formulas alone — their evaluation result is the base damage and uses no attack-defense difference", () => {
    const result = calculateDamage(
      input({
        attackerAttack: 10,
        defenderDefense: 80,
        skillPowerFormula: { kind: "CONSTANT", value: 200 },
        confusion,
      }),
    );
    // 基礎ダメージは差し替えず200のまま。混乱倍率だけ掛かる: 200 * 0.7 = 140
    expect(result.finalDamage).toBe(140);
  });

  it("UT-DAMAGE-CALCULATOR-004 (R-NUM-04): a damageModifiers entry can use any FormulaKind now, not just CONSTANT (e.g. MARKER_COUNT_SCALE)", () => {
    const skillSource = unitAt("U_ATTACKER", "ALLY", {
      markers: markerHoldingsOf([
        {
          markerInstanceId: createMarkerInstanceId("MARKER_INSTANCE_1"),
          markerId: createMarkerId("MARKER_MOCHI"),
          sourceUnitId: createBattleUnitId("U_ATTACKER"),
          targetUnitId: createBattleUnitId("U_ATTACKER"),
          stackCount: 3,
          stackMax: null,
          decayingStackCount: 0,
          duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
        },
      ]),
    });
    const target = unitAt("U_TARGET", "ENEMY");
    const result = calculateDamage(
      input({
        formulaContext: { skillSource, target, allUnits: [skillSource, target] },
        damageModifiers: [
          {
            kind: "MARKER_COUNT_SCALE",
            target: { kind: "SKILL_SOURCE" },
            markerId: createMarkerId("MARKER_MOCHI"),
            perStack: 0.1,
            max: 1,
          },
        ],
      }),
    );
    // multiplier = 1 + min(3 * 0.1, 1) = 1.3; 30 * 1.3 = 39
    expect(result.actionDamageMultiplier).toBeCloseTo(1.3);
    expect(result.finalDamage).toBe(39);
  });

  it("UT-DAMAGE-CALCULATOR-005 (会心・ダメージイベントの監査可能性): exposes effectiveDefense, the defenseIgnoreRate-adjusted defense used for the base damage subtraction", () => {
    const result = calculateDamage(
      input({ attackerAttack: 50, defenderDefense: 40, defenseIgnoreRate: 0.5 }),
    );
    expect(result.effectiveDefense).toBe(20);
  });

  it("UT-DAMAGE-CALCULATOR-006: exposes attributeMultiplier, the resolved attribute affinity multiplier", () => {
    const result = calculateDamage(
      input({
        attackerAttribute: "AGGRESSIVE",
        defenderAttribute: "SHY",
        attackerAffinityBonus: 0.35,
      }),
    );
    expect(result.attributeMultiplier).toBeCloseTo(1.35);
  });

  it("UT-DAMAGE-CALCULATOR-007: exposes actionDamageMultiplier, the resolved Action内追加ダメージ倍率", () => {
    const result = calculateDamage(input({ damageModifiers: [{ kind: "CONSTANT", value: 0.1 }] }));
    expect(result.actionDamageMultiplier).toBeCloseTo(1.1);
  });

  it("UT-DAMAGE-CALCULATOR-008: exposes preTruncationDamage, the calculated value before the final floor/minimum-1 clamp", () => {
    const result = calculateDamage(
      input({ skillPowerFormula: { kind: "SKILL_POWER", power: 1.03 } }),
    );
    // 30 * 1.03 = 30.9, truncated to 30 as finalDamage.
    expect(result.preTruncationDamage).toBeCloseTo(30.9);
    expect(result.finalDamage).toBe(30);
  });

  it("UT-DAMAGE-CALCULATOR-009: exposes skillPower, the resolved SKILL_POWER formula value", () => {
    const result = calculateDamage(
      input({ skillPowerFormula: { kind: "SKILL_POWER", power: 1.5 } }),
    );
    expect(result.skillPower).toBe(1.5);
  });

  it("UT-DAMAGE-CALCULATOR-011 (DMG-012): exposes baseDamage, the max(0, attack - effectiveDefense) that every multiplier scales", () => {
    const result = calculateDamage(
      input({ attackerAttack: 50, defenderDefense: 40, defenseIgnoreRate: 0.5 }),
    );
    expect(result.baseDamage).toBe(30);
    expect(result.skillPowerFormulaKind).toBe("SKILL_POWER");
  });

  it("UT-DAMAGE-CALCULATOR-012 (DMG-012): a non-SKILL_POWER formula reports its own kind, so skillPower 1 is not mistaken for a SKILL_POWER of power 1", () => {
    const result = calculateDamage(
      input({
        skillPowerFormula: { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.25 },
      }),
    );
    // baseDamage is the formula result itself; attack/defense never enter it.
    expect(result.baseDamage).toBe(25);
    expect(result.skillPower).toBe(1);
    expect(result.skillPowerFormulaKind).toBe("CURRENT_HP_RATIO");
  });

  it("UT-DAMAGE-CALCULATOR-013 (DMG-012, R-CFS-02): the low-attack base damage substitution is visible in baseDamage", () => {
    const result = calculateDamage(
      input({
        attackerAttack: 20,
        defenderDefense: 40,
        confusion: { damageReductionRate: 0.5, lowAttackBaseDamageRate: 0.3 },
      }),
    );
    // 攻撃力20 <= 実効防御40 なので `max(0, 20 - 40) = 0` ではなく `20 * 0.3` を使う。
    // 差し替えの成否は baseDamage・attackerAttack・effectiveDefense の3つから一意に
    // 判別できるため、専用のフラグは公開しない。
    expect(result.baseDamage).toBeCloseTo(6);
  });

  it("UT-DAMAGE-CALCULATOR-014 (DMG-012, R-ATR-02): exposes isFavorableAttribute, so an attributeMultiplier of 1 distinguishes 不利 from 有利かつボーナス0", () => {
    const unfavorable = calculateDamage(
      input({
        attackerAttribute: "AGGRESSIVE",
        defenderAttribute: "AGGRESSIVE",
        attackerAffinityBonus: 0.25,
      }),
    );
    expect(unfavorable.attributeMultiplier).toBe(1);
    expect(unfavorable.isFavorableAttribute).toBe(false);

    const favorableWithoutBonus = calculateDamage(
      input({
        attackerAttribute: "AGGRESSIVE",
        defenderAttribute: "SHY",
        attackerAffinityBonus: 0,
      }),
    );
    expect(favorableWithoutBonus.attributeMultiplier).toBe(1);
    expect(favorableWithoutBonus.isFavorableAttribute).toBe(true);
  });

  it("UT-DAMAGE-CALCULATOR-015 (DMG-012): preTruncationDamage is exactly baseDamage times every exposed multiplier", () => {
    const result = calculateDamage(
      input({
        attackerAttack: 50,
        defenderDefense: 20,
        attackerAttribute: "AGGRESSIVE",
        defenderAttribute: "SHY",
        attackerAffinityBonus: 0.35,
        skillPowerFormula: { kind: "SKILL_POWER", power: 1.5 },
        criticalMultiplier: 2,
        outgoingDamageMultiplier: 1.2,
        incomingDamageMultiplier: 0.8,
        damageModifiers: [{ kind: "CONSTANT", value: 0.1 }],
        confusion: { damageReductionRate: 0.25, lowAttackBaseDamageRate: 0.3 },
      }),
    );
    expect(result.preTruncationDamage).toBeCloseTo(
      result.baseDamage *
        result.skillPower *
        result.attributeMultiplier *
        2 *
        result.outgoingDamageMultiplier *
        result.incomingDamageMultiplier *
        result.actionDamageMultiplier *
        result.confusionDamageMultiplier,
    );
  });
});

/**
 * R-DMG-01（基礎ダメージ）とその最終化（最終切り捨て・最低1ダメージ）の不変条件を
 * property-based test（fast-check）で検証する（`12_テスト戦略.md`「Property／Modelテスト」:
 * ダメージが負にならない・最低1・最終切り捨て）。SKILL_POWER・modifier空では
 * formulaContext は評価されないため、既存の `input()` の文脈をそのまま使う。
 */
const attributeArb = fc.constantFrom<Attribute>(
  "AGGRESSIVE",
  "SHY",
  "CUTE",
  "SMART",
  "COMICAL",
  "CLEVER",
);

const damageScalarsArb = fc.record({
  attackerAttack: fc.integer({ min: 0, max: 2000 }),
  defenderDefense: fc.integer({ min: 0, max: 2000 }),
  defenseIgnoreRate: fc.double({ min: 0, max: 1, noNaN: true }),
  power: fc.double({ min: 0, max: 10, noNaN: true }),
  criticalMultiplier: fc.double({ min: 1, max: 3, noNaN: true }),
  attackerAffinityBonus: fc.double({ min: 0, max: 1, noNaN: true }),
  attackerAttribute: attributeArb,
  defenderAttribute: attributeArb,
});

function inputFromScalars(s: {
  attackerAttack: number;
  defenderDefense: number;
  defenseIgnoreRate: number;
  power: number;
  criticalMultiplier: number;
  attackerAffinityBonus: number;
  attackerAttribute: Attribute;
  defenderAttribute: Attribute;
}): DamageCalculationInput {
  return input({
    attackerAttack: s.attackerAttack,
    defenderDefense: s.defenderDefense,
    defenseIgnoreRate: s.defenseIgnoreRate,
    skillPowerFormula: { kind: "SKILL_POWER", power: s.power },
    criticalMultiplier: s.criticalMultiplier,
    attackerAffinityBonus: s.attackerAffinityBonus,
    attackerAttribute: s.attackerAttribute,
    defenderAttribute: s.defenderAttribute,
  });
}

describe("calculateDamage skill power modifier (R-DMG-08)", () => {
  it("UT-R-DMG-08-001: multiplies skill power independently of the additive outgoing damage multiplier", () => {
    // 与ダメ+20%（R-DMG-04の合成済み倍率1.2）と威力-75%（倍率0.25）が並んでも、
    // 加算合成の×0.45ではなく×1.2×0.25で掛かる。
    const result = calculateDamage(
      input({
        attackerAttack: 1020,
        defenderDefense: 20,
        skillPowerFormula: { kind: "SKILL_POWER", power: 1.5 },
        outgoingDamageMultiplier: 1.2,
        skillPowerMultiplier: 0.25,
      }),
    );
    expect(result.skillPower).toBe(1.5);
    expect(result.skillPowerMultiplier).toBe(0.25);
    expect(result.preTruncationDamage).toBeCloseTo(1000 * 1.5 * 0.25 * 1.2, 10);
    expect(result.finalDamage).toBe(450);
  });

  it("UT-R-DMG-08-002: leaves damage whose formula is not SKILL_POWER unchanged", () => {
    const skillSource = unitAt("U_ATTACKER", "ALLY");
    const target = unitAt("U_TARGET", "ENEMY", { currentHp: 80 });
    const result = calculateDamage(
      input({
        skillPowerFormula: {
          kind: "CURRENT_HP_RATIO",
          source: { kind: "TARGET" },
          ratio: 0.5,
        },
        formulaContext: { skillSource, target, allUnits: [skillSource, target] },
        skillPowerMultiplier: 0.25,
      }),
    );
    expect(result.skillPowerMultiplier).toBe(1);
    expect(result.finalDamage).toBe(40);
  });

  it("UT-R-DMG-08-003: a skill power multiplier of 0 still yields the minimum 1 damage", () => {
    const result = calculateDamage(input({ skillPowerMultiplier: 0 }));
    expect(result.preTruncationDamage).toBe(0);
    expect(result.finalDamage).toBe(1);
  });

  it("UT-R-DMG-08-004: defaults the skill power multiplier to 1 when omitted", () => {
    const result = calculateDamage(input());
    expect(result.skillPowerMultiplier).toBe(1);
    expect(result.finalDamage).toBe(30);
  });
});

describe("calculateDamage skill power bonus (R-DMG-08)", () => {
  it("UT-R-DMG-08-013: adds the bonus to the skill power value (84.8 + 7.5 = 92.3)", () => {
    const result = calculateDamage(
      input({
        attackerAttack: 1020,
        defenderDefense: 20,
        skillPowerFormula: { kind: "SKILL_POWER", power: 0.848 },
        skillPowerBonuses: [0.075],
      }),
    );
    // `skillPower`はCatalogの威力のまま残し、加算値は別欄で公開する。
    expect(result.skillPower).toBe(0.848);
    expect(result.skillPowerBonus).toBe(0.075);
    // 加算と0下限を適用した直後、倍率を掛ける前の威力。
    expect(result.skillPowerAfterBonus).toBe(0.923);
    expect(result.preTruncationDamage).toBeCloseTo(1000 * 0.923, 10);
    expect(result.finalDamage).toBe(923);
  });

  it("UT-R-DMG-08-024 [R-NUM-02]: a bonused skill power yields the same final damage as declaring the summed power directly", () => {
    const bonused = calculateDamage(
      input({
        attackerAttack: 1020,
        defenderDefense: 20,
        skillPowerFormula: { kind: "SKILL_POWER", power: 0.848 },
        skillPowerBonuses: [0.075],
      }),
    );
    const direct = calculateDamage(
      input({
        attackerAttack: 1020,
        defenderDefense: 20,
        skillPowerFormula: { kind: "SKILL_POWER", power: 0.923 },
      }),
    );
    // 0.848 + 0.075 は binary64 で 0.92299…となり、そのまま掛けると 922 へ切り捨てられる。
    expect(direct.finalDamage).toBe(923);
    expect(bonused.finalDamage).toBe(923);
    expect(bonused.preTruncationDamage).toBe(direct.preTruncationDamage);
  });

  it("UT-R-DMG-08-025 [R-NUM-02] (boundary): keeps every significant digit of a dynamically evaluated bonus", () => {
    // 生存割合1/3のような評価値は最短表記 0.3333333333333333 として足す。固定桁で丸めると1099へ下がる。
    const bonused = calculateDamage(
      input({
        attackerAttack: 1520,
        defenderDefense: 20,
        skillPowerFormula: { kind: "SKILL_POWER", power: 0.4 },
        skillPowerBonuses: [1 / 3],
      }),
    );
    const direct = calculateDamage(
      input({
        attackerAttack: 1520,
        defenderDefense: 20,
        skillPowerFormula: { kind: "SKILL_POWER", power: 0.4 + 1 / 3 },
      }),
    );
    expect(direct.finalDamage).toBe(1100);
    expect(bonused.finalDamage).toBe(1100);
  });

  it("UT-R-DMG-08-026 [R-NUM-02]: sums the power and every bonus in decimal, regardless of the grant order", () => {
    const orders = [
      [0.075, 0.075, 1 / 3],
      [1 / 3, 0.075, 0.075],
      [0.075, 1 / 3, 0.075],
    ];
    for (const skillPowerBonuses of orders) {
      const result = calculateDamage(
        input({
          attackerAttack: 1520,
          defenderDefense: 20,
          skillPowerFormula: { kind: "SKILL_POWER", power: 0.312 },
          skillPowerBonuses,
        }),
      );
      // 0.312 + 0.075 + 0.075 + 0.3333333333333333 を10進で合計してから一度だけ変換する。
      expect(result.skillPowerAfterBonus).toBe(0.7953333333333333);
      expect(result.skillPowerBonus).toBe(0.4833333333333333);
      expect(result.finalDamage).toBe(1193);
    }
  });

  it("UT-R-DMG-08-014: applies the bonus before the multiplicative skill power modifier", () => {
    const result = calculateDamage(
      input({
        attackerAttack: 1020,
        defenderDefense: 20,
        skillPowerFormula: { kind: "SKILL_POWER", power: 1.5 },
        skillPowerBonuses: [0.5],
        skillPowerMultiplier: 0.25,
      }),
    );
    // (1.5 + 0.5) × 0.25 = 0.5。乗算を先に掛ける 1.5 × 0.25 + 0.5 = 0.875 ではない。
    expect(result.preTruncationDamage).toBeCloseTo(1000 * 0.5, 10);
    expect(result.finalDamage).toBe(500);
  });

  it("UT-R-DMG-08-015: clamps the bonused skill power at 0, still yielding the minimum 1 damage", () => {
    const result = calculateDamage(
      input({ skillPowerFormula: { kind: "SKILL_POWER", power: 1 }, skillPowerBonuses: [-1.5] }),
    );
    expect(result.preTruncationDamage).toBe(0);
    expect(result.finalDamage).toBe(1);
  });

  it("UT-R-DMG-08-016 (negative): does not add the bonus to damage whose formula is not SKILL_POWER", () => {
    const skillSource = unitAt("U_ATTACKER", "ALLY");
    const target = unitAt("U_TARGET", "ENEMY", { currentHp: 80 });
    const result = calculateDamage(
      input({
        skillPowerFormula: {
          kind: "CURRENT_HP_RATIO",
          source: { kind: "TARGET" },
          ratio: 0.5,
        },
        formulaContext: { skillSource, target, allUnits: [skillSource, target] },
        skillPowerBonuses: [0.075],
      }),
    );
    expect(result.skillPowerBonus).toBe(0);
    expect(result.skillPowerAfterBonus).toBe(1);
    expect(result.finalDamage).toBe(40);
  });

  it("UT-R-DMG-08-028 (boundary): clamps a negative skill power at 0 even without any bonus", () => {
    const withoutBonus = calculateDamage(
      input({
        attackerAttack: 1020,
        defenderDefense: 20,
        skillPowerFormula: { kind: "SKILL_POWER", power: -0.25 },
      }),
    );
    const withZeroBonus = calculateDamage(
      input({
        attackerAttack: 1020,
        defenderDefense: 20,
        skillPowerFormula: { kind: "SKILL_POWER", power: -0.25 },
        skillPowerBonuses: [0],
      }),
    );
    // 加算効果0件の空の合計にも、R-DMG-01の max(0, 威力 + 加算値の合計) を適用する。
    for (const result of [withoutBonus, withZeroBonus]) {
      expect(result.skillPowerAfterBonus).toBe(0);
      expect(result.preTruncationDamage).toBe(0);
      expect(result.finalDamage).toBe(1);
    }
  });

  it("UT-R-DMG-08-017: defaults the skill power bonus to 0 when omitted", () => {
    const result = calculateDamage(input());
    expect(result.skillPowerBonus).toBe(0);
    expect(result.skillPowerAfterBonus).toBe(1);
    expect(result.finalDamage).toBe(30);
  });
});

describe("calculateDamage properties (R-DMG-01)", () => {
  it("PROP-DMG-01-001 [R-DMG-01]: finalDamage is always an integer of at least 1 (min-1 + final truncation)", () => {
    fc.assert(
      fc.property(damageScalarsArb, (s) => {
        const { finalDamage } = calculateDamage(inputFromScalars(s));
        return Number.isInteger(finalDamage) && finalDamage >= 1;
      }),
      PROPERTY_ASSERT_CONFIG,
    );
  });

  it("PROP-DMG-01-002 [R-DMG-01]: preTruncationDamage is non-negative and finalDamage = max(1, floor(preTruncation))", () => {
    fc.assert(
      fc.property(damageScalarsArb, (s) => {
        const result = calculateDamage(inputFromScalars(s));
        return (
          result.preTruncationDamage >= 0 &&
          result.finalDamage === Math.max(1, Math.floor(result.preTruncationDamage))
        );
      }),
      PROPERTY_ASSERT_CONFIG,
    );
  });

  it("PROP-DMG-01-003 [R-DMG-01]: finalDamage is monotonic non-decreasing in attacker attack", () => {
    fc.assert(
      fc.property(
        damageScalarsArb,
        fc.integer({ min: 0, max: 2000 }),
        fc.integer({ min: 0, max: 2000 }),
        (s, attackA, attackB) => {
          const lower = Math.min(attackA, attackB);
          const higher = Math.max(attackA, attackB);
          const damageLower = calculateDamage(
            inputFromScalars({ ...s, attackerAttack: lower }),
          ).finalDamage;
          const damageHigher = calculateDamage(
            inputFromScalars({ ...s, attackerAttack: higher }),
          ).finalDamage;
          return damageHigher >= damageLower;
        },
      ),
      PROPERTY_ASSERT_CONFIG,
    );
  });

  it("PROP-DMG-01-004 [R-DMG-01]: effectiveDefense equals defenderDefense scaled by the defense-ignore rate", () => {
    fc.assert(
      fc.property(damageScalarsArb, (s) => {
        const result = calculateDamage(inputFromScalars(s));
        return (
          Math.abs(result.effectiveDefense - s.defenderDefense * (1 - s.defenseIgnoreRate)) < 1e-9
        );
      }),
      PROPERTY_ASSERT_CONFIG,
    );
  });
});
