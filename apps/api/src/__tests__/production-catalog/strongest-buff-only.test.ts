import { describe, expect, it } from "vitest";
import type { BattleUnit } from "../../domain/battle/model/battle-unit.js";
import type { CombatStats } from "../../domain/battle/model/starting-combat-stats.js";
import { loadProductionSnapshot, skillFrom } from "../../testing/fixtures/index.js";
import {
  observeLifecycleDamageProbe,
  type DamageProbeOptions,
} from "../../testing/production-unit/damage-probe.js";
import { observeEffectExpiry } from "../../testing/production-unit/effect-expiry.js";
import { observeExGaugeGain } from "../../testing/production-unit/resource-gain.js";
import {
  PRODUCTION_CATALOG_DIR,
  SUBJECT_ID,
  applyPrecedingActions,
  productionBoard,
} from "../../testing/production-unit/skill-behaviour.js";

/**
 * R-STA-03／R-EFF-05: 原文に「重複可」の無いバフは、付与したユニット・スキルが違っても
 * 同種の最強1件だけが計算に使われる。採用されないバフも保持し、強い方が失効・解除されたら
 * 次点が有効になる。実`catalog/`の定義を`ally:subject`へ付けて確かめる。
 *
 * 盤面は攻撃力1000・防御力500・会心率0・会心ダメージ0.5。威力1.0の1ヒットは500になる。
 */

const UNIT = "UNIT_RATOROWA_ICEWITCH";
const snapshot = loadProductionSnapshot(
  PRODUCTION_CATALOG_DIR,
  [
    UNIT,
    "UNIT_FEE_ORGANIZER",
    "UNIT_OLGA_NADYA_BOND",
    "UNIT_NADYA_SUCCESSOR",
    "UNIT_SENKA_CHRISTMAS",
    "UNIT_SHIRANA_SORA",
    "UNIT_URUU_TIMID",
    "UNIT_SAYA_BUNNY",
    "UNIT_URUU_SUMMER",
    "UNIT_FLUTE_VAMPIRE",
    "UNIT_ELENA_MOODMAKER",
    "UNIT_MAO_SUMMER",
    "UNIT_ELENA_SAUNA",
    "UNIT_KARINA_DOWNER",
    "UNIT_SHOUKA_SCHEMER",
    "UNIT_LAURA_MOUNTAIN",
  ],
  ["MEM_HARD_WARMUP", "MEM_GIDDY_CIRCUMSTANCES"],
);
const board = productionBoard(snapshot, UNIT);

const RATOROWA_ATK_225 = "ACT_RATOROWA_ICEWITCH_PS2_ATK_UP_3";
const FEE_ATK_15 = "ACT_FEE_ORGANIZER_PS1_ATK_UP";
const NADYA_BOND_THIS_SKILL_ATK_35 = "ACT_OLGA_NADYA_BOND_PS1_ATK_UP";

function holding(...effectActionDefinitionIds: readonly string[]): readonly BattleUnit[] {
  return applyPrecedingActions(
    board,
    effectActionDefinitionIds.map((effectActionDefinitionId) => ({
      effectActionDefinitionId,
      target: "SELF" as const,
    })),
  );
}

function subjectIn(units: readonly BattleUnit[]): BattleUnit {
  return units.find((unit) => unit.battleUnitId === SUBJECT_ID)!;
}

/** 基準値からの倍率。 */
function ratioOf(units: readonly BattleUnit[], stat: keyof CombatStats): number {
  const holder = subjectIn(units);
  return holder.combatStats[stat] / holder.baseCombatStats[stat];
}

/** 基準値からの増分。会心率・会心ダメージは割合点を足す。 */
function gainOf(units: readonly BattleUnit[], stat: keyof CombatStats): number {
  const holder = subjectIn(units);
  return holder.combatStats[stat] - holder.baseCombatStats[stat];
}

function strike(units: readonly BattleUnit[], options: Partial<DamageProbeOptions> = {}) {
  return observeLifecycleDamageProbe({
    definitions: board.definitions,
    units,
    attackerUnitId: SUBJECT_ID,
    targetUnitId: "enemy:front",
    ...options,
  });
}

describe("「重複可」の無いバフは付与元をまたいで最強の1件だけが有効（R-STA-03, R-EFF-05）", () => {
  it.each([
    { order: [RATOROWA_ATK_225, FEE_ATK_15], label: "強い方が先" },
    { order: [FEE_ATK_15, RATOROWA_ATK_225], label: "弱い方が先" },
  ])(
    "IT-CAT-BUFFSTACK-004 [R-STA-03, R-EFF-05]: ラトロワの+22.5%とフィーの+15%は+22.5%だけが効き、2件とも保持する（$label）",
    ({ order }) => {
      const units = holding(...order);
      expect(ratioOf(units, "attack")).toBeCloseTo(1.225, 10);
      expect(
        subjectIn(units).appliedEffects.map((effect) => effect.effectActionDefinitionId),
      ).toEqual(order);
    },
  );

  it("IT-CAT-BUFFSTACK-005 [R-EFF-05, R-EFF-06]: 強い方が失効すると次点が有効になり、次点も切れれば基準値へ戻る", () => {
    // 白奈（虚空）EXの防御力+35%は1行動、ラトロワPS2の防御力+22.5%は期限なし。
    const observed = observeEffectExpiry({
      units: holding("ACT_SHIRANA_SORA_EX_DEF_UP", "ACT_RATOROWA_ICEWITCH_PS2_DEF_UP_3"),
      definitions: board.definitions,
      steps: [
        { kind: "ACTION_END", actor: SUBJECT_ID },
        { kind: "ACTION_END", actor: SUBJECT_ID },
      ],
      watch: [{ unitId: SUBJECT_ID, stat: "defense" }],
    });
    expect(
      ratioOf(
        holding("ACT_SHIRANA_SORA_EX_DEF_UP", "ACT_RATOROWA_ICEWITCH_PS2_DEF_UP_3"),
        "defense",
      ),
    ).toBeCloseTo(1.35, 10);
    expect(
      observed.steps.flatMap((step) => step.expired ?? []).map((e) => e.effectActionDefinitionId),
    ).toEqual(["ACT_SHIRANA_SORA_EX_DEF_UP"]);
    expect(ratioOf(observed.units, "defense")).toBeCloseTo(1.225, 10);
    const changed = observed.recorder
      .getEvents()
      .filter((event) => event.eventType === "EffectiveEffectChanged");
    expect(changed).toHaveLength(1);
  });

  it("IT-CAT-BUFFSTACK-006 [R-EFF-05, R-EFF-02]: 強い方が解除されると次点の+15%が有効になる", () => {
    const units = holding(RATOROWA_ATK_225, FEE_ATK_15);
    const [strongest] = subjectIn(units).appliedEffects;
    // 解除可能なバフを古い順に1件だけ解除する（ラトロワの+22.5%が先に付いている）。
    const removed = applyPrecedingActions({ ...board, units }, [
      { effectActionDefinitionId: "ACT_SHOUKA_SCHEMER_AS3_REMOVE_BUFF", target: "SELF" },
    ]);
    expect(strongest!.effectActionDefinitionId).toBe(RATOROWA_ATK_225);
    expect(ratioOf(removed, "attack")).toBeCloseTo(1.15, 10);
  });

  it("IT-CAT-BUFFSTACK-007 [R-STA-02, R-STA-03]: 「重複可」のバフとメモリーのバフは、最強の1件とは別に加算する", () => {
    // ナージャPS3の攻撃力+7.5%（重複可）を2件、メモリー「ハードな準備運動」の+4%。
    expect(
      ratioOf(
        holding(
          RATOROWA_ATK_225,
          FEE_ATK_15,
          "ACT_NADYA_SUCCESSOR_PS3_ATK_UP",
          "ACT_NADYA_SUCCESSOR_PS3_ATK_UP",
          "ACT_MEM_HARD_WARMUP_FRONT_ATK_UP",
        ),
        "attack",
      ),
    ).toBeCloseTo(1 + 0.225 + 0.075 * 2 + 0.04, 10);
  });

  it("IT-CAT-BUFFSTACK-008 [R-STA-03]: 防御力・会心率・会心ダメージも最強の1件だけが効く", () => {
    expect(
      ratioOf(
        holding("ACT_SENKA_CHRISTMAS_AS2_DEF_UP", "ACT_RATOROWA_ICEWITCH_PS2_DEF_UP_3"),
        "defense",
      ),
    ).toBeCloseTo(1.35, 10);
    // うるう（内気）PS3の会心率+10%と、沙耶（バニー）AS2の会心率+15%。
    expect(
      gainOf(holding("ACT_URUU_TIMID_PS3_CRIT_UP", "ACT_SAYA_BUNNY_AS2_CRIT_UP"), "criticalRate"),
    ).toBeCloseTo(0.15, 10);
    // うるう（夏）PS3の会心ダメージ+15%を2体から受けた場合。
    expect(
      gainOf(
        holding("ACT_URUU_SUMMER_PS3_CRIT_DAMAGE_UP", "ACT_URUU_SUMMER_PS3_CRIT_DAMAGE_UP"),
        "criticalDamageBonus",
      ),
    ).toBeCloseTo(0.15, 10);
  });

  it("IT-CAT-BUFFSTACK-009 [R-STA-03]: 同じ強さのバフが2件あっても1件分だけ効く", () => {
    expect(
      ratioOf(holding("ACT_SENKA_CHRISTMAS_AS2_DEF_UP", "ACT_SHIRANA_SORA_EX_DEF_UP"), "defense"),
    ).toBeCloseTo(1.35, 10);
  });

  it("IT-CAT-BUFFSTACK-010 [R-STA-01, R-STA-03]: 割合の上昇と固定値の上昇は両方が効く", () => {
    expect(
      subjectIn(holding(RATOROWA_ATK_225, "ACT_MEM_GIDDY_CIRCUMSTANCES_SMART_ATK_UP")).combatStats
        .attack,
    ).toBeCloseTo(1000 * 1.225 + 1500, 6);
  });

  it("IT-CAT-BUFFSTACK-011 [R-DMG-04, R-STA-03]: 条件の無い与ダメージ増加どうしは最強の1件だけ、条件の違う増加は両方が効く", () => {
    const FLUTE_25 = "ACT_FLUTE_VAMPIRE_PS1_DMG_UP";
    const ELENA_10 = "ACT_ELENA_MOODMAKER_EX_DMGUP_HIGH";
    // 真緒（夏）PS2の+10%は「自身よりHP割合が高い敵」に限る。
    const MAO_10_HIGHER_HP = "ACT_MAO_SUMMER_PS2_DMG_UP";
    expect(strike(holding(FLUTE_25, ELENA_10)).calculated.outgoingDamageMultiplier).toBeCloseTo(
      1.25,
      10,
    );

    const wounded = holding(FLUTE_25, ELENA_10, MAO_10_HIGHER_HP).map((unit) =>
      unit.battleUnitId === SUBJECT_ID ? { ...unit, currentHp: unit.currentHp / 2 } : unit,
    );
    expect(strike(wounded).calculated.outgoingDamageMultiplier).toBeCloseTo(1.35, 10);
  });

  it("IT-CAT-BUFFSTACK-012 [R-DMG-04, R-STA-03]: 被ダメージ減少も最強の1件だけが効く", () => {
    const observation = strike(
      holding(
        "ACT_FEE_ORGANIZER_PS1_DMG_DOWN",
        "ACT_ELENA_SAUNA_PS1_ROW_GUARD",
        "ACT_ELENA_SAUNA_EX_GUARD",
      ),
      { attackerUnitId: "enemy:front", targetUnitId: SUBJECT_ID },
    );
    expect(observation.calculated.incomingDamageMultiplier).toBeCloseTo(1 - 0.675, 10);
  });

  it("IT-CAT-BUFFSTACK-013 [R-STA-03, R-EFF-07]: 「このスキル中のみ」の上昇が継続バフより強ければスキル中はそれだけが効き、終われば継続バフへ戻る", () => {
    const units = holding(RATOROWA_ATK_225, NADYA_BOND_THIS_SKILL_ATK_35);
    expect(ratioOf(units, "attack")).toBeCloseTo(1.35, 10);
    const after = strike(units);
    // (1350 − 500) × 1.0。加算なら 1075 になる。
    expect(after.calculated.finalDamage).toBe(850);
    expect(after.expirations.map((expired) => expired.effectActionDefinitionId)).toEqual([
      NADYA_BOND_THIS_SKILL_ATK_35,
    ]);
    expect(ratioOf(after.units, "attack")).toBeCloseTo(1.225, 10);
  });

  it("IT-CAT-BUFFSTACK-014 [R-STA-03, R-EFF-07]: 継続バフより弱い一時的な上昇は、スキル中も値を変えない", () => {
    // ラウラPS1の攻撃力上昇は最大+7%で、その攻撃に使われて消える。
    const units = holding(RATOROWA_ATK_225, "ACT_LAURA_MOUNTAIN_PS1_ATK_BUFF");
    expect(ratioOf(units, "attack")).toBeCloseTo(1.225, 10);
    const after = strike(units);
    expect(after.calculated.finalDamage).toBe(725);
    expect(after.expirations.map((expired) => expired.effectActionDefinitionId)).toEqual([
      "ACT_LAURA_MOUNTAIN_PS1_ATK_BUFF",
    ]);
    expect(ratioOf(after.units, "attack")).toBeCloseTo(1.225, 10);
  });

  it("IT-CAT-BUFFSTACK-015 [R-ACT-04, R-STA-03]: 獲得経路が同じEXゲージ獲得量の増加は最強の1件だけ、経路の限定が違えば両方が効く", () => {
    const skill = skillFrom(snapshot, "SKL_RATOROWA_ICEWITCH_AS1");
    const gained = (...ids: readonly string[]) =>
      observeExGaugeGain({
        units: holding(...ids),
        definitions: board.definitions,
        skill,
        actorUnitId: SUBJECT_ID,
      }).published;
    const base = gained("ACT_KARINA_DOWNER_PS2_EX_GAIN_UP")!.baseDelta;
    const KARINA_50 = "ACT_KARINA_DOWNER_PS2_EX_GAIN_UP";
    const FEE_AS_ONLY_100 = "ACT_FEE_ORGANIZER_PS2_EX_GAIN_UP";
    expect(gained(KARINA_50, KARINA_50)!.delta).toBe(Math.trunc(base * 1.5));
    expect(gained(FEE_AS_ONLY_100, FEE_AS_ONLY_100)!.delta).toBe(base * 2);
    expect(gained(KARINA_50, FEE_AS_ONLY_100)!.delta).toBe(Math.trunc(base * 2.5));
  });
});
