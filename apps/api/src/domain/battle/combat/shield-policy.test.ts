import { describe, expect, it } from "vitest";
import {
  absorbFromShieldPool,
  composeShieldDamageMultiplier,
  decayActionShields,
  functioningShare,
  shieldDecayHolders,
  shieldDecayPools,
  shieldPoolsOf,
} from "./shield-policy.js";
import type { AppliedEffect, ShieldState } from "../model/applied-effect.js";
import { effectKindKeyFromDefinitionId } from "../model/applied-effect.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import { createBattleUnitId } from "../../shared/ids.js";
import { createActionId, createEffectInstanceId } from "../../shared/event-ids.js";
import {
  createEffectActionDefinitionId,
  createEffectKindKey,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";

function unitWithShields(shields: readonly AppliedEffect[]): BattleUnit {
  const position = { row: "FRONT" as const, column: "LEFT" as const };
  const member: BattlePartyMember = {
    enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
    battleUnitId: createBattleUnitId("ally:1"),
    unitDefinitionId: createUnitDefinitionId("UNIT_A"),
    attribute: "AGGRESSIVE",
    position,
    globalCoordinate: toGlobalCoordinate("ALLY", position),
    combatStats: {
      maximumHp: 1000,
      attack: 50,
      defense: 20,
      criticalRate: 0.1,
      actionSpeed: 10,
      criticalDamageBonus: 0.5,
      affinityBonus: 0.25,
      subAffinityBonus: 0.15,
    },
  };
  const unit = createBattleUnit(member, "ALLY", {
    maximumAp: 3,
    maximumPp: 3,
    maximumExtraGauge: 100,
  });
  return { ...unit, appliedEffects: shields };
}

let counter = 0;

function shieldEffect(
  amount: number,
  shield: Omit<ShieldState, "remaining"> & { remaining?: number },
): AppliedEffect {
  counter += 1;
  const definitionId = createEffectActionDefinitionId(`ACT_SHIELD_${counter}`);
  return {
    effectInstanceId: createEffectInstanceId(`EFFECT_INSTANCE_${counter}`),
    effectActionDefinitionId: definitionId,
    kindKey: effectKindKeyFromDefinitionId(definitionId),
    duplicate: true,
    targetUnitId: createBattleUnitId("ally:1"),
    magnitude: amount,
    categories: ["SHIELD"],
    shield: {
      shieldType: shield.shieldType,
      remaining: shield.remaining ?? amount,
      ...(shield.decay !== undefined ? { decay: shield.decay } : {}),
      ...(shield.grantedActionId !== undefined ? { grantedActionId: shield.grantedActionId } : {}),
    },
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    appliedTurnNumber: 1,
  };
}

describe("shield-policy (R-SHD-01/02/03)", () => {
  it("UT-R-SHD-01-001: sums shield instances of the same type into one pool", () => {
    const unit = unitWithShields([
      shieldEffect(100, { shieldType: "PHYSICAL" }),
      shieldEffect(50, { shieldType: "PHYSICAL" }),
      shieldEffect(30, { shieldType: "EN" }),
      shieldEffect(20, { shieldType: null }),
    ]);
    expect(shieldPoolsOf(unit.appliedEffects)).toEqual({ physical: 150, energy: 30, untyped: 20 });
  });

  it("UT-R-SHD-01-002: ignores non-shield effects and reports zero pools when none are held", () => {
    expect(shieldPoolsOf(unitWithShields([]).appliedEffects)).toEqual({
      physical: 0,
      energy: 0,
      untyped: 0,
    });
  });

  it("UT-R-SHD-01-003: drains instances of the selected pool in grant order and reports depleted ones", () => {
    const first = shieldEffect(10, { shieldType: null });
    const second = shieldEffect(50, { shieldType: null });
    const unit = unitWithShields([first, second]);
    const result = absorbFromShieldPool(unit, 30, null);
    expect(result.absorbed).toBe(30);
    expect(result.change?.depletedEffectInstanceIds).toEqual([first.effectInstanceId]);
    expect(result.appliedEffects.map((effect) => effect.shield?.remaining)).toEqual([0, 30]);
  });

  it("UT-R-SHD-01-004: reports no change when the pool is empty or nothing is routed into it", () => {
    const unit = unitWithShields([shieldEffect(100, { shieldType: null })]);
    const noDamage = absorbFromShieldPool(unit, 0, null);
    expect(noDamage.absorbed).toBe(0);
    expect(noDamage.change).toBeUndefined();
    expect(noDamage.appliedEffects).toBe(unit.appliedEffects);

    const emptyPool = absorbFromShieldPool(unit, 40, "PHYSICAL");
    expect(emptyPool.absorbed).toBe(0);
    expect(emptyPool.change).toBeUndefined();
    expect(emptyPool.appliedEffects).toBe(unit.appliedEffects);
  });

  it("UT-R-SHD-01-011: reports the whole pool total as before/after, including same-type instances this absorption did not touch", () => {
    const first = shieldEffect(10, { shieldType: null });
    const second = shieldEffect(50, { shieldType: null });
    const unit = unitWithShields([first, second]);
    // 5だけ吸収するので変化するのは`first`だけだが、プール前後値は 60 → 55。
    const result = absorbFromShieldPool(unit, 5, null);
    expect(result.change).toMatchObject({ poolBefore: 60, poolAfter: 55, absorbed: 5 });
    expect(result.change?.instances).toEqual([
      { effectInstanceId: first.effectInstanceId, before: 10, after: 5 },
    ]);
  });

  it("UT-R-SHD-02-001: absorbs only from the selected pool, leaving the other pools untouched", () => {
    const unit = unitWithShields([
      shieldEffect(100, { shieldType: "PHYSICAL" }),
      shieldEffect(40, { shieldType: null }),
      shieldEffect(500, { shieldType: "EN" }),
    ]);
    const result = absorbFromShieldPool(unit, 200, "PHYSICAL");
    expect(result.absorbed).toBe(100);
    const pools = shieldPoolsOf(result.appliedEffects);
    expect(pools).toEqual({ physical: 0, energy: 500, untyped: 40 });
  });

  it("UT-R-SHD-02-002 (Q-SRV-01): the functioning share is the remainder times (1 - shieldIgnoreRate), truncated", () => {
    expect(functioningShare(2000, 0.5)).toBe(1000);
    expect(functioningShare(4500, 0.2)).toBe(3600);
    expect(functioningShare(123, 0.3)).toBe(86);
    expect(functioningShare(101, 0.5)).toBe(50);
    expect(functioningShare(40, 1)).toBe(0);
    expect(functioningShare(40, 0)).toBe(40);
    // 貫通の合成値（1 - 0.8 × 0.75）でも整数の機能分を1減らさない。
    expect(functioningShare(1000, 1 - 0.8 * 0.75)).toBe(600);
  });

  it("UT-R-SHD-02-003: never absorbs from a typed pool of a different damage type", () => {
    const unit = unitWithShields([shieldEffect(100, { shieldType: "EN" })]);
    const result = absorbFromShieldPool(unit, 60, "PHYSICAL");
    expect(result.absorbed).toBe(0);
    expect(shieldPoolsOf(result.appliedEffects).energy).toBe(100);
  });

  it("UT-R-SHD-03-001: caps the absorption at the pool total so the overflow can pass to the next destination", () => {
    const unit = unitWithShields([
      shieldEffect(6, { shieldType: "PHYSICAL" }),
      shieldEffect(4, { shieldType: "PHYSICAL" }),
    ]);
    const result = absorbFromShieldPool(unit, 100, "PHYSICAL");
    expect(result.absorbed).toBe(10);
    expect(result.change).toMatchObject({ poolBefore: 10, poolAfter: 0 });
    expect(result.change?.depletedEffectInstanceIds).toHaveLength(2);
  });

  it("UT-R-SHD-03-002: keeps poolAfter equal to poolBefore minus absorbed for every partial absorption", () => {
    const unit = unitWithShields([
      shieldEffect(37, { shieldType: "PHYSICAL" }),
      shieldEffect(11, { shieldType: "PHYSICAL" }),
    ]);
    for (const amount of [1, 37, 38, 48]) {
      const result = absorbFromShieldPool(unit, amount, "PHYSICAL");
      const change = result.change!;
      expect(change.poolBefore).toBe(48);
      expect(change.poolAfter).toBe(48 - result.absorbed);
      expect(change.absorbed).toBe(result.absorbed);
      expect(result.absorbed).toBe(Math.min(amount, 48));
    }
  });
});

function shieldDamageModEffect(
  magnitude: number,
  options: { readonly duplicate?: boolean; readonly kindKey?: string } = {},
): AppliedEffect {
  counter += 1;
  const definitionId = createEffectActionDefinitionId(`ACT_SHIELD_DAMAGE_MOD_${counter}`);
  return {
    effectInstanceId: createEffectInstanceId(`EFFECT_INSTANCE_${counter}`),
    effectActionDefinitionId: definitionId,
    kindKey:
      options.kindKey === undefined
        ? effectKindKeyFromDefinitionId(definitionId)
        : createEffectKindKey(options.kindKey),
    duplicate: options.duplicate ?? false,
    targetUnitId: createBattleUnitId("ally:1"),
    magnitude,
    isShieldDamageModifier: true,
    categories: [magnitude > 0 ? "DEBUFF" : "BUFF"],
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    appliedTurnNumber: 1,
  };
}

describe("shield damage modifier (R-SHD-04)", () => {
  it("UT-R-SHD-04-001: a +20% modifier makes a 1000-damage hit drain 1200 from a 2000 pool, fully absorbing the hit", () => {
    const unit = unitWithShields([
      shieldEffect(2000, { shieldType: null }),
      shieldDamageModEffect(0.2),
    ]);
    const result = absorbFromShieldPool(unit, 1000, null);
    expect(result.absorbed).toBe(1000);
    expect(result.change).toMatchObject({
      poolBefore: 2000,
      poolAfter: 800,
      absorbed: 1000,
      shieldDamageMultiplier: 1.2,
    });
  });

  it("UT-R-SHD-04-002: when the scaled damage exceeds the pool, the pool breaks and absorbs floor(remaining / multiplier) of the hit", () => {
    const shield = shieldEffect(500, { shieldType: null });
    const unit = unitWithShields([shield, shieldDamageModEffect(0.2)]);
    const result = absorbFromShieldPool(unit, 1000, null);
    // 500 ÷ 1.2 = 416.66… → 416。残り584が次の吸収先・HPへ進む。
    expect(result.absorbed).toBe(416);
    expect(result.change).toMatchObject({ poolBefore: 500, poolAfter: 0, absorbed: 416 });
    expect(result.change?.depletedEffectInstanceIds).toEqual([shield.effectInstanceId]);
  });

  it("UT-R-SHD-04-003: a -20% modifier drains 400 from a 500 pool for a 500-damage hit, truncating the scaled drain", () => {
    const unit = unitWithShields([
      shieldEffect(500, { shieldType: "PHYSICAL" }),
      shieldDamageModEffect(-0.2),
    ]);
    const result = absorbFromShieldPool(unit, 500, "PHYSICAL");
    expect(result.absorbed).toBe(500);
    expect(result.change).toMatchObject({ poolBefore: 500, poolAfter: 100 });
    // 7 × 0.8 = 5.6 → 5
    const small = absorbFromShieldPool(unit, 7, "PHYSICAL");
    expect(small.change).toMatchObject({ poolBefore: 500, poolAfter: 495, absorbed: 7 });
  });

  it("UT-R-SHD-04-004: modifiers of different kinds add up (+20% and -20% cancel out to the plain absorption)", () => {
    const unit = unitWithShields([
      shieldEffect(500, { shieldType: null }),
      shieldDamageModEffect(0.2),
      shieldDamageModEffect(-0.2),
    ]);
    expect(composeShieldDamageMultiplier(unit)).toBe(1);
    const result = absorbFromShieldPool(unit, 300, null);
    expect(result.change).toMatchObject({ poolAfter: 200, absorbed: 300 });
    expect(result.change).not.toHaveProperty("shieldDamageMultiplier");
  });

  it("UT-R-SHD-04-005 (R-EFF-05): only the strongest non-stackable modifier of a kind applies; stackable ones all add up", () => {
    const nonStackable = unitWithShields([
      shieldDamageModEffect(0.2, { kindKey: "KIND_SHIELD_VULN" }),
      shieldDamageModEffect(0.7, { kindKey: "KIND_SHIELD_VULN" }),
      shieldDamageModEffect(0.45, { kindKey: "KIND_SHIELD_VULN" }),
    ]);
    expect(composeShieldDamageMultiplier(nonStackable)).toBeCloseTo(1.7, 10);
    const stackable = unitWithShields([
      shieldDamageModEffect(0.2, { duplicate: true, kindKey: "KIND_SHIELD_VULN" }),
      shieldDamageModEffect(0.2, { duplicate: true, kindKey: "KIND_SHIELD_VULN" }),
    ]);
    expect(composeShieldDamageMultiplier(stackable)).toBeCloseTo(1.4, 10);
  });

  it("UT-R-SHD-04-006: the multiplier never drops below 0, and a 0 multiplier absorbs the whole hit without draining the pool", () => {
    const unit = unitWithShields([
      shieldEffect(100, { shieldType: null }),
      shieldDamageModEffect(-0.6, { duplicate: true }),
      shieldDamageModEffect(-0.6, { duplicate: true }),
    ]);
    expect(composeShieldDamageMultiplier(unit)).toBe(0);
    const result = absorbFromShieldPool(unit, 5000, null);
    expect(result.absorbed).toBe(5000);
    expect(result.change).toMatchObject({ poolBefore: 100, poolAfter: 100, absorbed: 5000 });
    expect(result.change?.depletedEffectInstanceIds).toEqual([]);
  });

  it("UT-R-SHD-04-007 (R-DMG-03): with shield ignore, the functioning share caps the absorbed damage first, then the multiplier scales that", () => {
    const unit = unitWithShields([
      shieldEffect(1000, { shieldType: null }),
      shieldDamageModEffect(-0.2),
    ]);
    // 機能分 = 1000 × 0.5 = 500 で受け止めを500に確定し、500 × 0.8 = 400 だけ減る。
    // 残り100は次の吸収先・HPへ進む。
    const capped = absorbFromShieldPool(unit, 600, null, new Set(), 0.5);
    expect(capped.absorbed).toBe(500);
    expect(capped.change).toMatchObject({ poolBefore: 1000, poolAfter: 600, absorbed: 500 });
    expect(capped.change?.depletedEffectInstanceIds).toEqual([]);

    const amplified = unitWithShields([
      shieldEffect(1000, { shieldType: null }),
      shieldDamageModEffect(0.2),
    ]);
    // 受け止め500 × 1.2 = 600 ≤ 1000 なので割れない。
    const within = absorbFromShieldPool(amplified, 2000, null, new Set(), 0.5);
    expect(within.absorbed).toBe(500);
    expect(within.change).toMatchObject({ poolAfter: 400 });
    // 受け止め500 × 3 = 1500 > 1000 なら割れ、受け止めは 1000 ÷ 3 → 333。
    const tripled = unitWithShields([
      shieldEffect(1000, { shieldType: null }),
      shieldDamageModEffect(2),
    ]);
    const broken = absorbFromShieldPool(tripled, 2000, null, new Set(), 0.5);
    expect(broken.absorbed).toBe(333);
    expect(broken.change).toMatchObject({ poolAfter: 0 });
  });

  it("UT-R-SHD-04-015 (R-DMG-03): a 0 multiplier still keeps the absorption within the functioning share", () => {
    const unit = unitWithShields([
      shieldEffect(1000, { shieldType: null }),
      shieldDamageModEffect(-1),
    ]);
    const result = absorbFromShieldPool(unit, 2000, null, new Set(), 0.5);
    expect(result.absorbed).toBe(500);
    expect(result.change).toMatchObject({ poolBefore: 1000, poolAfter: 1000, absorbed: 500 });
  });

  it("UT-R-SHD-04-016 (R-SHD-01): the multiplier is applied and truncated once per pool, then the drain is spread oldest-first", () => {
    const older = shieldEffect(50, { shieldType: null });
    const newer = shieldEffect(50, { shieldType: null });
    const unit = unitWithShields([older, newer, shieldDamageModEffect(0.2)]);
    // 83 × 1.2 = 99.6 → 99 ≤ 合計100。83を全量受け止め、古い方から使い切る。
    const result = absorbFromShieldPool(unit, 83, null);
    expect(result.absorbed).toBe(83);
    expect(result.change).toMatchObject({ poolBefore: 100, poolAfter: 1, absorbed: 83 });
    expect(result.change?.instances).toEqual([
      { effectInstanceId: older.effectInstanceId, before: 50, after: 0 },
      { effectInstanceId: newer.effectInstanceId, before: 50, after: 1 },
    ]);
    expect(result.change?.depletedEffectInstanceIds).toEqual([older.effectInstanceId]);
  });

  it("UT-R-SHD-04-017 (R-EFF-07): a modifier used up by another attack of the step is excluded before the strongest pick", () => {
    const consumed = shieldDamageModEffect(0.7, { kindKey: "KIND_SHIELD_VULN" });
    const unit = unitWithShields([
      shieldEffect(1000, { shieldType: null }),
      consumed,
      shieldDamageModEffect(0.2, { kindKey: "KIND_SHIELD_VULN" }),
    ]);
    const excluded = new Set([consumed.effectInstanceId]);
    expect(composeShieldDamageMultiplier(unit, excluded)).toBe(1.2);
    const result = absorbFromShieldPool(unit, 100, null, excluded);
    expect(result.change).toMatchObject({ poolAfter: 880, shieldDamageMultiplier: 1.2 });
  });

  it("UT-R-SHD-04-018: truncation keeps representable fractions instead of rounding them up", () => {
    const shield = shieldEffect(10, { shieldType: null });
    const unit = unitWithShields([shield, shieldDamageModEffect(-5e-11)]);
    const multiplier = composeShieldDamageMultiplier(unit);
    expect(10 * multiplier).toBeLessThan(10);
    // 10 × 0.99999999995 = 9.9999999995 → 9。残量1が残る。
    const result = absorbFromShieldPool(unit, 10, null);
    expect(result.absorbed).toBe(10);
    expect(result.change).toMatchObject({ poolBefore: 10, poolAfter: 1 });
    expect(result.change?.depletedEffectInstanceIds).toEqual([]);
  });

  it("UT-R-SHD-04-008 (R-DMG-03): ignoredAbsorbable is what the shield would have taken without ignore, minus what it took", () => {
    const unit = unitWithShields([
      shieldEffect(6, { shieldType: null }),
      shieldDamageModEffect(-0.2),
    ]);
    // 無視なし: 10 × 0.8 = 8 > 6 なので 6 ÷ 0.8 = 7.5 → 7 を受け止める。
    // 無視50%: 機能分3を受け止める。無視で通した量は 7 − 3 = 4。
    const result = absorbFromShieldPool(unit, 10, null, new Set(), 0.5);
    expect(result.absorbed).toBe(3);
    expect(result.ignoredAbsorbable).toBe(4);
    expect(absorbFromShieldPool(unit, 10, null).ignoredAbsorbable).toBe(0);
  });

  it("UT-R-SHD-04-014: a remainder too small to absorb even 1 damage under the multiplier still breaks instead of lingering forever", () => {
    const shield = shieldEffect(1, { shieldType: null });
    const unit = unitWithShields([shield, shieldDamageModEffect(0.2)]);
    // 1 ÷ 1.2 → 0。受け止めは0でも、1 × 1.2 > 1 なので残量1は失われる。
    const result = absorbFromShieldPool(unit, 100, null);
    expect(result.absorbed).toBe(0);
    expect(result.change).toMatchObject({ poolBefore: 1, poolAfter: 0, absorbed: 0 });
    expect(result.change?.depletedEffectInstanceIds).toEqual([shield.effectInstanceId]);
  });

  it("UT-R-SHD-04-019 (R-DMG-03): a shield whose functioning share is 0 takes no part in the hit and keeps its remainder", () => {
    const tiny = shieldEffect(1, { shieldType: null });
    const first = shieldEffect(6, { shieldType: null });
    const second = shieldEffect(6, { shieldType: null });
    const unit = unitWithShields([tiny, first, second, shieldDamageModEffect(0.2)]);
    // 機能分は 0・3・3。受け止め6 × 1.2 = 7.2 → 7 を、機能分を持つ2枚だけで配る。
    const result = absorbFromShieldPool(unit, 6, null, new Set(), 0.5);
    expect(result.absorbed).toBe(6);
    expect(result.change).toMatchObject({ poolBefore: 13, poolAfter: 6 });
    expect(result.change?.instances).toEqual([
      { effectInstanceId: first.effectInstanceId, before: 6, after: 2 },
      { effectInstanceId: second.effectInstanceId, before: 6, after: 3 },
    ]);
    expect(result.change?.depletedEffectInstanceIds).toEqual([]);
  });

  it("UT-R-SHD-04-020: a product just below an integer is truncated, not rounded up", () => {
    const unit = unitWithShields([
      shieldEffect(1, { shieldType: null }),
      shieldDamageModEffect(-(2 ** -53)),
    ]);
    // 1 × (1 − 2^-53) < 1 なので減少は0。
    const result = absorbFromShieldPool(unit, 1, null);
    expect(result.absorbed).toBe(1);
    expect(result.change).toMatchObject({ poolBefore: 1, poolAfter: 1 });
  });

  it("UT-R-SHD-04-021: a multiplier large enough to overflow the product breaks the shield and absorbs nothing", () => {
    const shield = shieldEffect(50, { shieldType: null });
    const unit = unitWithShields([shield, shieldDamageModEffect(1e308)]);
    const result = absorbFromShieldPool(unit, 2, null);
    expect(result.absorbed).toBe(0);
    expect(result.change).toMatchObject({ poolBefore: 50, poolAfter: 0, absorbed: 0 });
    expect(result.change?.depletedEffectInstanceIds).toEqual([shield.effectInstanceId]);
  });

  it("UT-R-SHD-04-023: pool totals beyond binary64 are compared as integers instead of crashing", () => {
    const unit = unitWithShields([
      shieldEffect(1e308, { shieldType: null }),
      shieldEffect(1e308, { shieldType: null }),
    ]);
    const result = absorbFromShieldPool(unit, 1, null);
    expect(result.absorbed).toBe(1);
    expect(result.change?.instances).toHaveLength(1);
  });

  it("UT-R-SHD-04-024: a combined multiplier beyond binary64 is reported as the largest finite number", () => {
    const unit = unitWithShields([
      shieldEffect(50, { shieldType: null }),
      shieldDamageModEffect(1e308, { duplicate: true }),
      shieldDamageModEffect(1e308, { duplicate: true }),
    ]);
    expect(composeShieldDamageMultiplier(unit)).toBe(Number.MAX_VALUE);
    const result = absorbFromShieldPool(unit, 2, null);
    expect(result.absorbed).toBe(0);
    expect(result.change).toMatchObject({ poolAfter: 0, shieldDamageMultiplier: Number.MAX_VALUE });
  });

  it("UT-R-SHD-04-025: the multiplier is reported whenever the exact value is not 1, even if it rounds to 1", () => {
    const shield = shieldEffect(1, { shieldType: null });
    const unit = unitWithShields([
      shield,
      shieldDamageModEffect(0.30000000000000004, { duplicate: true }),
      shieldDamageModEffect(-0.3, { duplicate: true }),
    ]);
    // 1 × (1 + 0.00000000000000004) > 1 なので割れ、受け止めは0。
    const result = absorbFromShieldPool(unit, 1, null);
    expect(result.absorbed).toBe(0);
    expect(result.change).toMatchObject({ poolAfter: 0 });
    expect(result.change).toHaveProperty("shieldDamageMultiplier");
  });

  it("UT-R-SHD-04-027: the drain stays an exact integer until distributed, even beyond binary64", () => {
    const first = shieldEffect(1.5 * 2 ** 1023, { shieldType: null });
    const second = shieldEffect(1.5 * 2 ** 1023, { shieldType: null });
    const unit = unitWithShields([first, second, shieldDamageModEffect(1)]);
    // 2^1023 × 2 = 2^1024 を古い順に配る。1枚目は割れ、2枚目に 2^1023 が残る。
    const result = absorbFromShieldPool(unit, 2 ** 1023, null);
    expect(result.absorbed).toBe(2 ** 1023);
    expect(result.change?.instances).toEqual([
      { effectInstanceId: first.effectInstanceId, before: 1.5 * 2 ** 1023, after: 0 },
      { effectInstanceId: second.effectInstanceId, before: 1.5 * 2 ** 1023, after: 2 ** 1023 },
    ]);
    expect(result.change?.depletedEffectInstanceIds).toEqual([first.effectInstanceId]);
  });

  it("UT-R-SHD-04-028: public pool totals come from exact remainders and saturate at Number.MAX_SAFE_INTEGER", () => {
    const huge = unitWithShields([
      shieldEffect(1e308, { shieldType: null }),
      shieldEffect(1e308, { shieldType: null }),
    ]);
    expect(absorbFromShieldPool(huge, 1, null).change).toMatchObject({
      poolBefore: Number.MAX_SAFE_INTEGER,
      poolAfter: Number.MAX_SAFE_INTEGER,
    });
    const large = shieldEffect(2 ** 53, { shieldType: null });
    const small = shieldEffect(1, { shieldType: null });
    // 2^53 + 1 から 2^53 を減らすと、残量1の盾が残る。
    const result = absorbFromShieldPool(unitWithShields([large, small]), 2 ** 53, null);
    expect(result.change).toMatchObject({
      poolBefore: Number.MAX_SAFE_INTEGER,
      poolAfter: 1,
      depletedEffectInstanceIds: [large.effectInstanceId],
    });
  });

  it("UT-R-SHD-04-009: holders without a modifier keep the plain 1:1 absorption", () => {
    const unit = unitWithShields([shieldEffect(500, { shieldType: null })]);
    expect(composeShieldDamageMultiplier(unit)).toBe(1);
    const result = absorbFromShieldPool(unit, 1000, null);
    expect(result.absorbed).toBe(500);
    expect(result.change).toMatchObject({ poolAfter: 0, absorbed: 500 });
    expect(result.change).not.toHaveProperty("shieldDamageMultiplier");
  });
});

describe("shield decay over time (SHIELD_DECAY_OVER_TIME, DMG-004)", () => {
  const decay = { unit: "ACTION" as const, ratio: 0.25 };

  it("UT-R-SHD-01-007: reduces the remaining amount by the declared ratio of the granted maximum on the holder's action", () => {
    const holder = unitWithShields([shieldEffect(100, { shieldType: null, decay })]);
    const first = decayActionShields([holder], holder.battleUnitId, holder.battleUnitId, null);
    expect(first.change).toMatchObject({
      shieldType: null,
      poolBefore: 100,
      poolAfter: 75,
      absorbed: 25,
    });
    // 減少量は「その時点の残量」ではなく付与時最大値に対する割合なので、等差で減る。
    const second = decayActionShields(first.units, holder.battleUnitId, holder.battleUnitId, null);
    expect(second.change).toMatchObject({ poolBefore: 75, poolAfter: 50, absorbed: 25 });
  });

  it("UT-R-SHD-01-008: depletes at the ratio's reciprocal and reports the instance as depleted", () => {
    let units: readonly BattleUnit[] = [
      unitWithShields([shieldEffect(100, { shieldType: null, decay })]),
    ];
    const holderId = units[0]!.battleUnitId;
    for (let i = 0; i < 3; i++) {
      const step = decayActionShields(units, holderId, holderId, null);
      expect(step.change!.depletedEffectInstanceIds).toEqual([]);
      units = step.units;
    }
    const last = decayActionShields(units, holderId, holderId, null);
    expect(last.change).toMatchObject({ poolBefore: 25, poolAfter: 0, absorbed: 25 });
    expect(last.change!.depletedEffectInstanceIds).toHaveLength(1);
  });

  it("UT-R-SHD-01-009: leaves shields without a decay declaration, and other units' actions, untouched", () => {
    const holder = unitWithShields([
      shieldEffect(100, { shieldType: null }),
      shieldEffect(80, { shieldType: "EN", decay }),
    ]);
    const other = createBattleUnitId("ally:2");
    expect(shieldDecayHolders([holder], other)).toEqual([]);
    expect(shieldDecayPools([holder], other, holder.battleUnitId)).toEqual([]);
    expect(decayActionShields([holder], other, holder.battleUnitId, "EN").change).toBeUndefined();

    expect(shieldDecayHolders([holder], holder.battleUnitId)).toEqual([holder.battleUnitId]);
    // 漸減対象は`EN`プールだけ（タイプなしは`decay`宣言を持たない）。
    expect(shieldDecayPools([holder], holder.battleUnitId, holder.battleUnitId)).toEqual(["EN"]);
    const result = decayActionShields([holder], holder.battleUnitId, holder.battleUnitId, "EN");
    expect(result.change!.shieldType).toBe("EN");
    expect(shieldPoolsOf(result.units[0]!.appliedEffects).untyped).toBe(100);
  });

  it("UT-R-SHD-01-022: does not decay a shield on the completion of the action that granted it, only from the holder's next action", () => {
    const grantingActionId = createActionId("B_1:action:1");
    const holder = unitWithShields([
      shieldEffect(10000, { shieldType: null, decay, grantedActionId: grantingActionId }),
    ]);
    const holderId = holder.battleUnitId;

    expect(shieldDecayHolders([holder], holderId, grantingActionId)).toEqual([]);
    expect(shieldDecayPools([holder], holderId, holderId, grantingActionId)).toEqual([]);
    expect(
      decayActionShields([holder], holderId, holderId, null, grantingActionId).change,
    ).toBeUndefined();

    let units: readonly BattleUnit[] = [holder];
    const remaining: number[] = [];
    for (let action = 2; action <= 5; action++) {
      const step = decayActionShields(
        units,
        holderId,
        holderId,
        null,
        createActionId(`B_1:action:${action}`),
      );
      units = step.units;
      remaining.push(step.change!.poolAfter);
    }
    expect(remaining).toEqual([7500, 5000, 2500, 0]);
  });

  it("UT-R-SHD-01-012: reports the whole pool total per pool, including same-pool instances that do not decay", () => {
    const holder = unitWithShields([
      shieldEffect(100, { shieldType: null }),
      shieldEffect(40, { shieldType: null, decay }),
      shieldEffect(80, { shieldType: "EN", decay }),
    ]);
    // R-SHD-02の適用順と同じ並び（タイプあり→タイプなし）で解決する。
    expect(shieldDecayPools([holder], holder.battleUnitId, holder.battleUnitId)).toEqual([
      "EN",
      null,
    ]);

    const en = decayActionShields([holder], holder.battleUnitId, holder.battleUnitId, "EN");
    expect(en.change).toMatchObject({ poolBefore: 80, poolAfter: 60, absorbed: 20 });
    // タイプなしプールは 140 のうち漸減対象は40だけ（10減る）で、プール前後値は 140 → 130。
    const untyped = decayActionShields(en.units, holder.battleUnitId, holder.battleUnitId, null);
    expect(untyped.change).toMatchObject({ poolBefore: 140, poolAfter: 130, absorbed: 10 });
  });

  it("UT-R-SHD-01-015: decaying one pool leaves the holder's other decaying pools untouched", () => {
    const holder = unitWithShields([
      shieldEffect(80, { shieldType: "EN", decay }),
      shieldEffect(40, { shieldType: null, decay }),
    ]);
    const en = decayActionShields([holder], holder.battleUnitId, holder.battleUnitId, "EN");
    // 先行プールを解決した時点で、後続のタイプなしプールはまだ手つかず。
    expect(shieldPoolsOf(en.units[0]!.appliedEffects)).toEqual({
      physical: 0,
      energy: 60,
      untyped: 40,
    });
  });
});
