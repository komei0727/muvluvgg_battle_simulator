import { describe, expect, it } from "vitest";
import type { DamageType } from "../../domain/catalog/definitions/catalog-enums.js";
import { loadProductionSnapshot } from "../../testing/fixtures/index.js";
import {
  observeLifecycleDamageProbe,
  type DamageProbeObservation,
} from "../../testing/production-unit/damage-probe.js";
import {
  PRODUCTION_CATALOG_DIR,
  applyPrecedingActions,
  productionBoard,
} from "../../testing/production-unit/skill-behaviour.js";

/**
 * R-DMG-09: 原文が「攻撃を X% ガードする」自身へのガードは、被ダメージ補正（R-DMG-04、
 * 加算）とは別の倍率として積で効き、攻撃側の被ダメージ軽減無視（R-DMG-03）に貫かれない。
 * 実`catalog/`の定義で確かめる。
 *
 * 被攻撃側（`ally:subject`）へガードと被ダメージ+40%のデバフ（`ACT_URUU_TIMID_PS3_DMG_UP_DEBUFF`）
 * を前提アクションで付け、`enemy:front`から威力1.0の1ヒットを撃つ。盤面は攻撃力1000・
 * 防御力500のため基礎ダメージは500になる。
 */

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
  "UNIT_SENKA_CHRISTMAS",
  "UNIT_DOROTHEA_GRACE",
  "UNIT_LUCIE_MAID",
  "UNIT_SHIRANA_SORA",
  "UNIT_OLGA_NADYA_BOND",
  "UNIT_OLGA_NADYA_BOND_TEX",
  "UNIT_NANAE_SOVEREIGN_TEX",
  "UNIT_URUU_TIMID",
]);

const HOLDER = "ally:subject";
const DAMAGE_UP_40 = "ACT_URUU_TIMID_PS3_DMG_UP_DEBUFF";

interface GuardCase {
  readonly unitDefinitionId: string;
  readonly effectActionDefinitionId: string;
  readonly guardMultiplier: number;
  readonly damageType: DamageType;
  /** ガードだけが効いたときの被ダメージ（500 × ガード倍率）。 */
  readonly guarded: number;
  /** 被ダメージ+40%と同時に効いたときの被ダメージ（500 × 1.4 × ガード倍率）。加算なら別の値になる。 */
  readonly guardedWithDamageUp: number;
}

const GUARDS: readonly GuardCase[] = [
  {
    unitDefinitionId: "UNIT_SENKA_CHRISTMAS",
    effectActionDefinitionId: "ACT_SENKA_CHRISTMAS_PS1_DMG_DOWN_SELF",
    guardMultiplier: 0.5,
    damageType: "PHYSICAL",
    guarded: 250,
    guardedWithDamageUp: 350,
  },
  {
    unitDefinitionId: "UNIT_DOROTHEA_GRACE",
    effectActionDefinitionId: "ACT_DOROTHEA_GRACE_PS1_GUARD",
    guardMultiplier: 0.25,
    damageType: "PHYSICAL",
    guarded: 125,
    guardedWithDamageUp: 175,
  },
  {
    unitDefinitionId: "UNIT_LUCIE_MAID",
    effectActionDefinitionId: "ACT_LUCIE_MAID_PS1_GUARD",
    guardMultiplier: 0.25,
    damageType: "PHYSICAL",
    guarded: 125,
    guardedWithDamageUp: 175,
  },
  {
    unitDefinitionId: "UNIT_SHIRANA_SORA",
    effectActionDefinitionId: "ACT_SHIRANA_SORA_PS2_GUARD",
    guardMultiplier: 0.25,
    damageType: "EN",
    guarded: 125,
    guardedWithDamageUp: 175,
  },
  {
    unitDefinitionId: "UNIT_OLGA_NADYA_BOND",
    effectActionDefinitionId: "ACT_OLGA_NADYA_BOND_PS2_GUARD_30",
    guardMultiplier: 0.7,
    damageType: "PHYSICAL",
    guarded: 350,
    guardedWithDamageUp: 490,
  },
  {
    unitDefinitionId: "UNIT_OLGA_NADYA_BOND",
    effectActionDefinitionId: "ACT_OLGA_NADYA_BOND_PS2_GUARD_75",
    guardMultiplier: 0.25,
    damageType: "PHYSICAL",
    guarded: 125,
    guardedWithDamageUp: 175,
  },
  {
    unitDefinitionId: "UNIT_OLGA_NADYA_BOND_TEX",
    effectActionDefinitionId: "ACT_OLGA_NADYA_BOND_TEX_PS2_GUARD_30",
    guardMultiplier: 0.7,
    damageType: "PHYSICAL",
    guarded: 350,
    guardedWithDamageUp: 490,
  },
  {
    unitDefinitionId: "UNIT_OLGA_NADYA_BOND_TEX",
    effectActionDefinitionId: "ACT_OLGA_NADYA_BOND_TEX_PS2_GUARD_75",
    guardMultiplier: 0.25,
    damageType: "PHYSICAL",
    guarded: 125,
    guardedWithDamageUp: 175,
  },
  {
    unitDefinitionId: "UNIT_NANAE_SOVEREIGN_TEX",
    effectActionDefinitionId: "ACT_NANAE_SOVEREIGN_TEX_PS1_GUARD",
    guardMultiplier: 0.5,
    damageType: "PHYSICAL",
    guarded: 250,
    guardedWithDamageUp: 350,
  },
];

function strike(
  unitDefinitionId: string,
  effectActionDefinitionIds: readonly string[],
  options: { readonly damageType: DamageType; readonly damageReductionIgnoreRate?: number },
): DamageProbeObservation {
  const production = productionBoard(snapshot, unitDefinitionId);
  const units = applyPrecedingActions(
    production,
    effectActionDefinitionIds.map((effectActionDefinitionId) => ({
      effectActionDefinitionId,
      target: "SELF" as const,
    })),
  );
  return observeLifecycleDamageProbe({
    definitions: production.definitions,
    units,
    attackerUnitId: "enemy:front",
    targetUnitId: HOLDER,
    power: 1,
    hitCount: 1,
    damageType: options.damageType,
    accuracy: "GUARANTEED",
    critical: "PREVENTED",
    ...(options.damageReductionIgnoreRate === undefined
      ? {}
      : { piercing: { damageReductionIgnoreRate: options.damageReductionIgnoreRate } }),
  });
}

function hpLossOf(observation: DamageProbeObservation): number {
  return 0 - (observation.hpDeltas[HOLDER] ?? 0);
}

describe("原文「X%ガード」の自身へのガードは独立倍率（R-DMG-09）", () => {
  it.each(GUARDS)(
    "IT-CAT-GUARD-001 [R-DMG-09, R-DMG-04] $effectActionDefinitionId: 被ダメージ+40%のデバフと同時に効くと積になる",
    ({
      unitDefinitionId,
      effectActionDefinitionId,
      guardMultiplier,
      damageType,
      guardedWithDamageUp,
    }) => {
      const observation = strike(unitDefinitionId, [effectActionDefinitionId, DAMAGE_UP_40], {
        damageType,
      });
      expect(observation.calculated.incomingDamageMultiplier).toBeCloseTo(1.4);
      expect(observation.calculated.guardMultiplier).toBe(guardMultiplier);
      expect(hpLossOf(observation)).toBe(guardedWithDamageUp);
    },
  );

  it.each(GUARDS)(
    "IT-CAT-GUARD-002 [R-DMG-09, R-DMG-03] $effectActionDefinitionId: 被ダメージ軽減無視100%の攻撃でもガードは減らない",
    ({ unitDefinitionId, effectActionDefinitionId, guardMultiplier, damageType, guarded }) => {
      const observation = strike(unitDefinitionId, [effectActionDefinitionId], {
        damageType,
        damageReductionIgnoreRate: 1,
      });
      expect(observation.calculated.incomingDamageMultiplier).toBe(1);
      expect(observation.calculated.guardMultiplier).toBe(guardMultiplier);
      expect(hpLossOf(observation)).toBe(guarded);
    },
  );

  it.each(GUARDS)(
    "IT-CAT-GUARD-003 [R-DMG-09, R-EFF-05] Q-CAT-EFF-16 $effectActionDefinitionId: 同じガードが2件残っても重複せず1件分だけ効く",
    ({ unitDefinitionId, effectActionDefinitionId, guardMultiplier, damageType, guarded }) => {
      const observation = strike(
        unitDefinitionId,
        [effectActionDefinitionId, effectActionDefinitionId],
        { damageType },
      );
      expect(observation.calculated.guardMultiplier).toBe(guardMultiplier);
      expect(hpLossOf(observation)).toBe(guarded);
    },
  );

  it.each(["UNIT_OLGA_NADYA_BOND", "UNIT_OLGA_NADYA_BOND_TEX"])(
    "IT-CAT-GUARD-004 [R-DMG-09, R-EFF-05] Q-CAT-EFF-16 %s: PS2の30%ガードと75%ガードが同時に残ると強い75%だけが効く",
    (unitDefinitionId) => {
      const prefix = unitDefinitionId.replace("UNIT_", "ACT_");
      const observation = strike(
        unitDefinitionId,
        [`${prefix}_PS2_GUARD_30`, `${prefix}_PS2_GUARD_75`],
        { damageType: "PHYSICAL" },
      );
      expect(observation.calculated.guardMultiplier).toBe(0.25);
      expect(hpLossOf(observation)).toBe(125);
    },
  );

  it("IT-CAT-GUARD-005 [R-DMG-04] 原文が「被ダメージを X% 減少」の定義（泉花（クリスマス）AS1の20%減少）はガードにならず、被ダメージ補正として加算される", () => {
    const observation = strike(
      "UNIT_SENKA_CHRISTMAS",
      ["ACT_SENKA_CHRISTMAS_AS1_DMG_DOWN", DAMAGE_UP_40],
      { damageType: "PHYSICAL" },
    );
    expect(observation.calculated.guardMultiplier).toBe(1);
    expect(observation.calculated.incomingDamageMultiplier).toBeCloseTo(1.2);
    expect(hpLossOf(observation)).toBe(600);
  });
});
