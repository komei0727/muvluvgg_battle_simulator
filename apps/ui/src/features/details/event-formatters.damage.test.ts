// DMG-010 (Issue #191): 「M8 高度ダメージ拡張」完了条件
// 「calculated、shield absorbed、HP damageを混同せず表示する」。
// 各payloadの正本は apps/api/src/domain/battle/events/domain-event.ts と
// apps/api/src/presentation/http/schemas/battle-log/battle-log-schema.ts。
import { describe, expect, it } from "vitest";
import { buildRosterIndex, formatEvent } from "./event-formatters.js";
import type { RosterEntry } from "../../entities/roster.js";
import type { BattleLogEventResponse } from "../../shared/api/api-contract.js";

const roster: readonly RosterEntry[] = [
  { battleUnitId: "ally:1", unitDefinitionId: "UNIT_A", side: "ALLY", displayName: "エー" },
  { battleUnitId: "ally:2", unitDefinitionId: "UNIT_C", side: "ALLY", displayName: "シー" },
  { battleUnitId: "enemy:1", unitDefinitionId: "UNIT_B", side: "ENEMY", displayName: "ビー" },
];

const rosterIndex = buildRosterIndex(roster);

function event(
  overrides: Partial<BattleLogEventResponse> & { type: string },
): BattleLogEventResponse {
  return {
    sequence: 1,
    category: "FACT",
    turnNumber: 1,
    cycleNumber: 1,
    rootSequence: 1,
    targetUnitIds: [],
    details: {},
    stateVersionBefore: 0,
    stateVersionAfter: 0,
    ...overrides,
  };
}

describe("DAMAGE_APPLIED breakdown (R-SHD-02/R-SUB-01/R-SHD-03, DMG-004/005)", () => {
  // UI-UT-DMG-001
  it("separates calculated damage, typed/untyped shield absorption, sub unit absorption and HP damage", () => {
    const presentation = formatEvent(
      event({
        type: "DAMAGE_APPLIED",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details: {
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 2,
          targetUnitId: "enemy:1",
          calculatedDamage: 250,
          hpDirectDamage: 20,
          typedShieldAbsorbed: 30,
          untypedShieldAbsorbed: 10,
          subUnitAbsorbed: 5,
          discardedDamage: 15,
          hitPointDamage: 190,
          hpBefore: 190,
          hpAfter: 0,
          defeated: true,
        },
      }),
      rosterIndex,
    );

    expect(presentation.title).toBe("DAMAGE_APPLIED");
    expect(presentation.summary).toContain("ヒット3");
    expect(presentation.summary).toContain("計算ダメージ250");
    expect(presentation.summary).toContain("タイプありシールド吸収30");
    expect(presentation.summary).toContain("タイプなしシールド吸収10");
    expect(presentation.summary).toContain("サブユニット吸収5");
    expect(presentation.summary).toContain("破棄15");
    expect(presentation.summary).toContain("HPダメージ190");
    expect(presentation.summary).toContain("HP 190 → 0");
    expect(presentation.severity).toBe("negative");
  });

  // UI-UT-DMG-002: M4〜M7 fixtureは内訳フィールドを持たない。
  it("keeps rendering an M4-era DAMAGE_APPLIED without the M8 breakdown fields", () => {
    const presentation = formatEvent(
      event({
        type: "DAMAGE_APPLIED",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details: {
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 0,
          targetUnitId: "enemy:1",
          calculatedDamage: 120,
          hitPointDamage: 80,
          hpBefore: 80,
          hpAfter: 0,
          defeated: true,
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("HPダメージ80");
    expect(presentation.summary).toContain("HP 80 → 0");
    expect(presentation.summary).not.toContain("シールド吸収");
    expect(presentation.summary).not.toContain("サブユニット吸収");
  });

  // UI-UT-DMG-003: 吸収が0のヒットで内訳ノイズを増やさない。
  it("omits zero-valued absorption terms so an ordinary hit stays readable", () => {
    const presentation = formatEvent(
      event({
        type: "DAMAGE_APPLIED",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details: {
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 0,
          targetUnitId: "enemy:1",
          calculatedDamage: 100,
          hpDirectDamage: 0,
          typedShieldAbsorbed: 0,
          untypedShieldAbsorbed: 0,
          subUnitAbsorbed: 0,
          discardedDamage: 0,
          hitPointDamage: 100,
          hpBefore: 300,
          hpAfter: 200,
          defeated: false,
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("計算ダメージ100");
    expect(presentation.summary).toContain("HPダメージ100");
    expect(presentation.summary).not.toContain("シールド吸収");
    expect(presentation.summary).not.toContain("サブユニット吸収");
    expect(presentation.summary).not.toContain("破棄");
  });

  // UI-UT-DMG-004: R-INT-03第3項 / R-LNK-03第1項。反射・リンク由来を通常ヒットと混同しない。
  it("labels reflected and linked damage instead of showing them as an ordinary hit", () => {
    const reflected = formatEvent(
      event({
        type: "DAMAGE_APPLIED",
        sourceUnitId: "enemy:1",
        targetUnitIds: ["ally:1"],
        details: {
          effectActionDefinitionId: "ACT_REFLECT",
          hitIndex: 0,
          targetUnitId: "ally:1",
          calculatedDamage: 30,
          hitPointDamage: 30,
          hpBefore: 100,
          hpAfter: 70,
          defeated: false,
          isReflectedDamage: true,
        },
      }),
      rosterIndex,
    );
    const linked = formatEvent(
      event({
        type: "DAMAGE_APPLIED",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details: {
          effectActionDefinitionId: "ACT_LINK",
          hitIndex: 0,
          targetUnitId: "enemy:1",
          calculatedDamage: 40,
          hitPointDamage: 40,
          hpBefore: 100,
          hpAfter: 60,
          defeated: false,
          isLinkedDamage: true,
        },
      }),
      rosterIndex,
    );

    expect(reflected.summary).toContain("反射ダメージ");
    expect(reflected.summary).not.toContain("ヒット1");
    expect(linked.summary).toContain("リンクダメージ");
    expect(linked.summary).not.toContain("ヒット1");
  });
});

describe("damage pipeline events (R-DMG-01〜05, DMG-001〜003)", () => {
  // UI-UT-DMG-005
  it("shows the DAMAGE_CALCULATED inputs including defense ignore and the final damage", () => {
    const presentation = formatEvent(
      event({
        type: "DAMAGE_CALCULATED",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details: {
          skillDefinitionId: "SKL_A",
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 1,
          targetUnitId: "enemy:1",
          attackerAttack: 500,
          defenderDefense: 200,
          effectiveDefense: 120,
          defenseIgnoreRate: 0.4,
          shieldIgnoreRate: 0,
          damageReductionIgnoreRate: 0,
          skillPower: 1.5,
          attributeMultiplier: 1.2,
          criticalMultiplier: 1.5,
          outgoingDamageMultiplier: 1.1,
          incomingDamageMultiplier: 0.9,
          actionDamageMultiplier: 1,
          confusionDamageMultiplier: 1,
          preTruncationDamage: 312.4,
          finalDamage: 312,
          damageType: "PHYSICAL",
        },
      }),
      rosterIndex,
    );

    expect(presentation.title).toBe("DAMAGE_CALCULATED");
    expect(presentation.summary).toContain("ヒット2");
    expect(presentation.summary).toContain("計算ダメージ312");
    expect(presentation.summary).toContain("実効防御120");
    expect(presentation.summary).toContain("防御貫通40%");
    expect(presentation.summary).toContain("PHYSICAL");
    expect(presentation.severity).toBe("neutral");
  });

  // UI-UT-DMG-006: R-CFS-02の混乱倍率は与ダメージ倍率と別枠で表示する。
  it("shows the confusion multiplier separately from the outgoing damage multiplier", () => {
    const presentation = formatEvent(
      event({
        type: "DAMAGE_CALCULATED",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details: {
          skillDefinitionId: "SKL_A",
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 0,
          targetUnitId: "enemy:1",
          attackerAttack: 500,
          defenderDefense: 200,
          effectiveDefense: 200,
          defenseIgnoreRate: 0,
          shieldIgnoreRate: 0,
          damageReductionIgnoreRate: 0,
          skillPower: 1,
          attributeMultiplier: 1,
          criticalMultiplier: 1,
          outgoingDamageMultiplier: 1,
          incomingDamageMultiplier: 1,
          actionDamageMultiplier: 1,
          confusionDamageMultiplier: 0.5,
          preTruncationDamage: 150,
          finalDamage: 150,
          damageType: "EN",
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("混乱倍率0.5");
  });

  // UI-UT-DMG-026 (DMG-012): ダメージ計算の全項目を、等倍・ゼロでも省略せず出す。
  // 隠すと「スキル威力1」「属性倍率1」のような一番調べたい状態ほど文から消える。
  it("shows every DAMAGE_CALCULATED calculation term in the R-DMG-01 multiplication order, including neutral ones", () => {
    const presentation = formatEvent(
      event({
        type: "DAMAGE_CALCULATED",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details: {
          skillDefinitionId: "SKL_A",
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 0,
          targetUnitId: "enemy:1",
          attackerAttack: 500,
          defenderDefense: 200,
          effectiveDefense: 200,
          defenseIgnoreRate: 0,
          shieldIgnoreRate: 0,
          damageReductionIgnoreRate: 0,
          baseDamage: 300,
          skillPower: 1,
          skillPowerFormulaKind: "SKILL_POWER",
          attributeMultiplier: 1,
          attackerAttribute: "AGGRESSIVE",
          defenderAttribute: "SHY",
          isFavorableAttribute: true,
          attackerAffinityBonus: 0,
          criticalMultiplier: 1,
          outgoingDamageMultiplier: 1,
          incomingDamageMultiplier: 1,
          actionDamageMultiplier: 1,
          confusionDamageMultiplier: 1,
          rawPreTruncationDamage: 300,
          preTruncationDamage: 450,
          freezeMultiplier: 1.5,
          guardRate: 0,
          thresholdReductionMultiplier: 1,
          damageImmunityNullified: false,
          finalDamage: 450,
          damageType: "PHYSICAL",
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("基礎ダメージ300");
    // 0%でも消えない貫通3割合。`DAMAGE_WILL_BE_APPLIED`が0%でも出すのと同じ規約で、
    // 「宣言が無い」と「0%」を読み分けられるようにする（R-DMG-03）。
    expect(presentation.summary).toContain("防御貫通0%");
    expect(presentation.summary).toContain("シールド貫通0%");
    expect(presentation.summary).toContain("軽減貫通0%");
    // 等倍でも消えない項目（従来は`multiplierTerm`/`positiveTerm`が落としていた）。
    expect(presentation.summary).toContain("スキル威力1");
    expect(presentation.summary).toContain("属性倍率1");
    // 不成立でも消えないダメージ無効（R-DMG-02 #2）。booleanを持つ限り両状態を出し、
    // DMG-012以前の「項目なし」と区別する。
    expect(presentation.summary).toContain("ダメージ無効なし");
    expect(presentation.summary).toContain("会心倍率1");
    // 有利属性ダメージ％。倍率1が「不利」ではなく「有利かつボーナス0」であることを示す。
    expect(presentation.summary).toContain("有利属性");
    expect(presentation.summary).toContain("凍結増幅1.5");
    expect(presentation.summary).toContain("計算ダメージ450");
  });

  // UI-UT-DMG-030 (R-DMG-08): スキル威力の加算値・倍率を威力の隣に出す。無いと「威力1」と
  // 「倍率適用後150」が並び、基礎ダメージ100からの計算を追えない。
  it("shows the skill power bonus and multiplier right after the skill power", () => {
    const presentation = formatEvent(
      event({
        type: "DAMAGE_CALCULATED",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details: {
          skillDefinitionId: "SKL_A",
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 0,
          targetUnitId: "enemy:1",
          attackerAttack: 110,
          defenderDefense: 10,
          effectiveDefense: 10,
          baseDamage: 100,
          skillPower: 1,
          skillPowerBonus: 0.5,
          skillPowerAfterBonus: 1.5,
          skillPowerMultiplier: 1,
          skillPowerFormulaKind: "SKILL_POWER",
          attributeMultiplier: 1,
          rawPreTruncationDamage: 150,
          preTruncationDamage: 150,
          finalDamage: 150,
          damageType: "PHYSICAL",
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain(
      "スキル威力1、スキル威力加算0.5、適用威力1.5、スキル威力倍率1、Formula SKILL_POWER",
    );
  });

  // UI-UT-DMG-029 (R-DMG-06, Issue #560): 加算モデルの`attackDamageBonus`は廃止された。
  // 廃止前に録取したログはこの項目を持ち続けるが、監査行はもう項目として出さない
  // （R-DMG-06の追加攻撃は独立したヒットとして自分の`DAMAGE_CALCULATED`を持つため、
  // 元のヒットの計算過程に加算段は存在しない）。
  it("does not surface the retired attackDamageBonus term for a log recorded before R-DMG-06 became an additional attack", () => {
    const presentation = formatEvent(
      event({
        type: "DAMAGE_CALCULATED",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details: {
          skillDefinitionId: "SKL_A",
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 0,
          targetUnitId: "enemy:1",
          attackerAttack: 500,
          defenderDefense: 200,
          effectiveDefense: 200,
          defenseIgnoreRate: 0,
          shieldIgnoreRate: 0,
          damageReductionIgnoreRate: 0,
          baseDamage: 300,
          skillPower: 1,
          skillPowerFormulaKind: "SKILL_POWER",
          attributeMultiplier: 1,
          attackerAttribute: "AGGRESSIVE",
          defenderAttribute: "SHY",
          isFavorableAttribute: true,
          attackerAffinityBonus: 0,
          criticalMultiplier: 1,
          outgoingDamageMultiplier: 1,
          incomingDamageMultiplier: 1,
          actionDamageMultiplier: 1,
          confusionDamageMultiplier: 1,
          rawPreTruncationDamage: 300,
          preTruncationDamage: 306,
          freezeMultiplier: 1,
          // 廃止済みの項目。値を持っていても読まない。
          attackDamageBonus: 6,
          guardRate: 0,
          thresholdReductionMultiplier: 1,
          damageImmunityNullified: false,
          finalDamage: 306,
          damageType: "PHYSICAL",
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).not.toContain("攻撃時追加ダメージ");
    // 監査行そのものは従来どおり組み立てる（項目1つが消えるだけ）。
    expect(presentation.summary).toContain("凍結増幅1");
    expect(presentation.summary).toContain("切り捨て前306");
  });

  // UI-UT-DMG-027 (DMG-012): M4〜M7のfixtureは新項目を持たない。欠けていても
  // generic fallbackへ落とさず、その項目だけを文から消す（`formatDamageApplied`と同じ規約）。
  it("still formats a DAMAGE_CALCULATED payload recorded before the DMG-012 audit fields existed", () => {
    const presentation = formatEvent(
      event({
        type: "DAMAGE_CALCULATED",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details: {
          skillDefinitionId: "SKL_A",
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 0,
          targetUnitId: "enemy:1",
          attackerAttack: 500,
          defenderDefense: 200,
          effectiveDefense: 200,
          defenseIgnoreRate: 0,
          shieldIgnoreRate: 0,
          damageReductionIgnoreRate: 0,
          skillPower: 1.5,
          attributeMultiplier: 1.2,
          criticalMultiplier: 1,
          outgoingDamageMultiplier: 1,
          incomingDamageMultiplier: 1,
          actionDamageMultiplier: 1,
          confusionDamageMultiplier: 1,
          preTruncationDamage: 540,
          finalDamage: 540,
          damageType: "PHYSICAL",
        },
      }),
      rosterIndex,
    );

    expect(presentation.title).toBe("DAMAGE_CALCULATED");
    expect(presentation.summary).toContain("計算ダメージ540");
    expect(presentation.summary).toContain("スキル威力1.5");
    expect(presentation.summary).not.toContain("基礎ダメージ");
    expect(presentation.summary).not.toContain("凍結増幅");
    // 項目自体を持たない場合だけ落とす。「なし」と断定しない。
    expect(presentation.summary).not.toContain("ダメージ無効");
  });

  // UI-UT-DMG-028 (DMG-012): 攻撃力0（R-STA-01の補正で戦闘中攻撃力が0まで落ちた攻撃側）も
  // 基礎ダメージの計算入力であり、0だからと省略すると式が追えなくなる。
  it("keeps a zero attacker attack in the DAMAGE_CALCULATED audit summary", () => {
    const presentation = formatEvent(
      event({
        type: "DAMAGE_CALCULATED",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details: {
          skillDefinitionId: "SKL_A",
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 0,
          targetUnitId: "enemy:1",
          attackerAttack: 0,
          defenderDefense: 200,
          effectiveDefense: 200,
          defenseIgnoreRate: 0,
          shieldIgnoreRate: 0,
          damageReductionIgnoreRate: 0,
          baseDamage: 0,
          skillPower: 1,
          skillPowerFormulaKind: "SKILL_POWER",
          attributeMultiplier: 1,
          attackerAttribute: "AGGRESSIVE",
          defenderAttribute: "AGGRESSIVE",
          isFavorableAttribute: false,
          attackerAffinityBonus: 0.25,
          criticalMultiplier: 1,
          outgoingDamageMultiplier: 1,
          incomingDamageMultiplier: 1,
          actionDamageMultiplier: 1,
          confusionDamageMultiplier: 1,
          rawPreTruncationDamage: 0,
          preTruncationDamage: 0,
          freezeMultiplier: 1,
          guardRate: 0,
          thresholdReductionMultiplier: 1,
          damageImmunityNullified: false,
          finalDamage: 1,
          damageType: "PHYSICAL",
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("攻撃力0");
    expect(presentation.summary).toContain("基礎ダメージ0");
    // R-ATR-02: 有利でないため属性倍率1。「有利かつボーナス0」と混同させない。
    expect(presentation.summary).toContain("有利属性なし");
  });

  it("UI-UT-DMG-035: shows the damage cap and whether it applied, and marks the affinity as excluded (R-DMG-02, R-ATR-02)", () => {
    const summaryOf = (details: Record<string, unknown>) =>
      formatEvent(
        event({
          type: "DAMAGE_CALCULATED",
          sourceUnitId: "ally:1",
          targetUnitIds: ["enemy:1"],
          details: {
            targetUnitId: "enemy:1",
            effectiveDefense: 0,
            attributeMultiplier: 1,
            attackerAttribute: "AGGRESSIVE",
            defenderAttribute: "SHY",
            isFavorableAttribute: true,
            attackerAffinityBonus: 0.25,
            finalDamage: 8000,
            damageType: "PHYSICAL",
            ...details,
          },
        }),
        rosterIndex,
      ).summary;

    const capped = summaryOf({
      attributeAffinityExcluded: true,
      damageCap: 8000,
      damageCapApplied: true,
    });
    expect(capped).toContain("有利属性の倍率は対象外 AGGRESSIVE→SHY");
    expect(capped).not.toContain("有利属性ダメージ25%");
    expect(capped).toContain("ダメージ上限8000（適用）");
    expect(summaryOf({ damageCap: 9000, damageCapApplied: false })).toContain(
      "ダメージ上限9000（未到達）",
    );
    const plain = summaryOf({});
    expect(plain).toContain("有利属性ダメージ25%");
    expect(plain).not.toContain("ダメージ上限");
  });

  it("UI-UT-DMG-036: サブ属性が有利なヒットを「有利属性なし」とせず、サブ属性の相性と補正値を出す（R-ATR-03）", () => {
    const summaryOf = (details: Record<string, unknown>) =>
      formatEvent(
        event({
          type: "DAMAGE_CALCULATED",
          sourceUnitId: "ally:1",
          targetUnitIds: ["enemy:1"],
          details: {
            targetUnitId: "enemy:1",
            effectiveDefense: 0,
            attributeMultiplier: 1.15,
            attackerAttribute: "CUTE",
            defenderAttribute: "SHY",
            isFavorableAttribute: false,
            isSubAttributeFavorable: true,
            attackerAffinityBonus: 0.25,
            finalDamage: 115,
            damageType: "PHYSICAL",
            ...details,
          },
        }),
        rosterIndex,
      ).summary;
    const sub = { attackerSubAttribute: "AGGRESSIVE", attackerSubAffinityBonus: 0.15 };

    expect(summaryOf(sub)).toContain("サブ属性有利属性ダメージ15% AGGRESSIVE→SHY");
    expect(summaryOf(sub)).not.toContain("有利属性なし");
    // 補正値を持たない古いログでは、分からない相性を補わず、有利だったことだけを出す。
    expect(summaryOf({})).toMatch(/サブ属性有利属性[、）]/);
    expect(summaryOf({})).not.toContain("CUTE→SHY");
    // 倍率が乗らない攻撃では、メイン属性と同じく対象外と出す。
    expect(summaryOf({ ...sub, attributeAffinityExcluded: true })).toContain(
      "有利属性の倍率は対象外 AGGRESSIVE→SHY",
    );
    // どちらも有利でないヒットは、サブ属性の有無によらず変わらない。
    expect(summaryOf({ ...sub, isSubAttributeFavorable: false })).toContain(
      "有利属性なし CUTE→SHY",
    );
  });

  // UI-UT-DMG-007: R-DMG-03の貫通3割合（DamageWillBeApplied）。
  it("shows the three piercing rates of DAMAGE_WILL_BE_APPLIED", () => {
    const presentation = formatEvent(
      event({
        type: "DAMAGE_WILL_BE_APPLIED",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details: {
          skillDefinitionId: "SKL_A",
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 0,
          targetUnitId: "enemy:1",
          damageType: "PHYSICAL",
          isCritical: true,
          criticalMultiplier: 1.5,
          defenseIgnoreRate: 0.3,
          shieldIgnoreRate: 0.2,
          damageReductionIgnoreRate: 0.1,
          outgoingDamageMultiplier: 1,
          incomingDamageMultiplier: 1,
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("防御貫通30%");
    expect(presentation.summary).toContain("シールド貫通20%");
    expect(presentation.summary).toContain("軽減貫通10%");
    expect(presentation.summary).toContain("会心");
  });

  // UI-UT-DMG-008: R-CRT-01。
  it("shows the effective critical rate and the resolved result", () => {
    const presentation = formatEvent(
      event({
        type: "CRITICAL_CHECK_RESOLVED",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details: {
          mode: "PROBABILISTIC",
          baseCriticalRate: 1.2,
          effectiveCriticalRate: 1,
          result: true,
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("会心");
    expect(presentation.summary).toContain("100%");
    expect(presentation.summary).toContain("PROBABILISTIC");
  });

  // UI-UT-DMG-009: HitPointReducedがHP変化のStateDeltaを持つ（DamageAppliedは持たない）。
  it("shows the HP reduction of HIT_POINT_REDUCED", () => {
    const presentation = formatEvent(
      event({
        type: "HIT_POINT_REDUCED",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details: {
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 0,
          targetUnitId: "enemy:1",
          hitPointDamage: 80,
          hpBefore: 100,
          hpAfter: 20,
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("HPダメージ80");
    expect(presentation.summary).toContain("HP 100 → 20");
    expect(presentation.severity).toBe("negative");
  });
});

describe("shield and sub unit absorption events (R-SHD-01〜03, R-SUB-01)", () => {
  // UI-UT-DMG-010
  it("shows the consumed shield pool type and the absorbed amount", () => {
    const presentation = formatEvent(
      event({
        type: "SHIELD_CONSUMED",
        targetUnitIds: ["enemy:1"],
        details: {
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 0,
          battleUnitId: "enemy:1",
          reason: "DAMAGE_ABSORPTION",
          shieldType: "PHYSICAL",
          before: 100,
          after: 40,
          absorbed: 60,
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("ビー");
    expect(presentation.summary).toContain("PHYSICAL");
    expect(presentation.summary).toContain("60");
    expect(presentation.summary).toContain("100 → 40");
    expect(presentation.summary).toContain("DAMAGE_ABSORPTION");
  });

  // UI-UT-DMG-031 (R-SHD-04): シールド被ダメージ補正が掛かった吸収は倍率を併記する。
  it("shows the shield damage multiplier when the absorbed amount differs from the pool drain", () => {
    const presentation = formatEvent(
      event({
        type: "SHIELD_CONSUMED",
        targetUnitIds: ["enemy:1"],
        details: {
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 0,
          battleUnitId: "enemy:1",
          reason: "DAMAGE_ABSORPTION",
          shieldType: null,
          before: 2000,
          after: 800,
          absorbed: 1000,
          shieldDamageMultiplier: 1.2,
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("1000吸収");
    expect(presentation.summary).toContain("2000 → 800");
    expect(presentation.summary).toContain("シールド被ダメージ倍率 ×1.2");
  });

  // UI-UT-DMG-011: `shieldType: null`はタイプなしプール。
  it("names the untyped shield pool instead of printing null", () => {
    const presentation = formatEvent(
      event({
        type: "SHIELD_CONSUMED",
        targetUnitIds: ["enemy:1"],
        details: {
          battleUnitId: "enemy:1",
          reason: "DECAY",
          shieldType: null,
          before: 30,
          after: 25,
          absorbed: 5,
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("タイプなし");
    expect(presentation.summary).not.toContain("null");
    expect(presentation.summary).toContain("DECAY");
  });

  // UI-UT-DMG-012: R-SUB-01第3項。サブユニットはインスタンス単位。
  it("shows the sub unit instance durability change", () => {
    const presentation = formatEvent(
      event({
        type: "SUB_UNIT_DAMAGED",
        targetUnitIds: ["enemy:1"],
        details: {
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 1,
          battleUnitId: "enemy:1",
          effectInstanceId: "battle:effect:7",
          subUnitDefinitionId: "ACT_SUBUNIT_DRONE",
          reason: "DAMAGE_ABSORPTION",
          before: 50,
          after: 0,
          absorbed: 50,
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("ACT_SUBUNIT_DRONE");
    expect(presentation.summary).toContain("50");
    expect(presentation.summary).toContain("50 → 0");
    expect(presentation.summary).toContain("ヒット2");
  });
});

describe("defensive intervention events (R-INT-01〜03, R-LNK-01〜03)", () => {
  // UI-UT-DMG-013
  it("distinguishes a target redirect from a cover with its guard rate", () => {
    const redirect = formatEvent(
      event({
        type: "DAMAGE_REDIRECTED",
        sourceUnitId: "ally:1",
        details: {
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 0,
          reason: "TARGET_REDIRECT",
          originalTargetUnitId: "enemy:1",
          newTargetUnitId: "ally:2",
          effectInstanceId: "battle:effect:1",
          causeEffectActionDefinitionId: "ACT_TAUNT",
        },
      }),
      rosterIndex,
    );
    const cover = formatEvent(
      event({
        type: "DAMAGE_REDIRECTED",
        sourceUnitId: "ally:1",
        details: {
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 0,
          reason: "COVER",
          originalTargetUnitId: "enemy:1",
          newTargetUnitId: "ally:2",
          effectInstanceId: "battle:effect:2",
          causeEffectActionDefinitionId: "ACT_COVER",
          damageShareRate: 1,
          guardRate: 0.3,
        },
      }),
      rosterIndex,
    );

    expect(redirect.summary).toContain("引き寄せ");
    expect(redirect.summary).toContain("ビー");
    expect(redirect.summary).toContain("シー");
    expect(redirect.summary).not.toContain("軽減率");
    expect(cover.summary).toContain("肩代わり");
    expect(cover.summary).toContain("軽減率30%");
  });

  // UI-UT-DMG-032
  it("names the moved effect instead of a hit when an attack skill's effect is redirected", () => {
    const presentation = formatEvent(
      event({
        type: "DAMAGE_REDIRECTED",
        sourceUnitId: "ally:1",
        details: {
          effectActionDefinitionId: "ACT_REMOVE_BUFFS",
          hitIndex: 0,
          reason: "TARGET_REDIRECT",
          originalTargetUnitId: "enemy:1",
          newTargetUnitId: "ally:2",
          effectInstanceId: "battle:effect:1",
          causeEffectActionDefinitionId: "ACT_TAUNT",
          isEffectRedirect: true,
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("ACT_REMOVE_BUFFS");
    expect(presentation.summary).toContain("引き寄せ");
    expect(presentation.summary).not.toContain("ヒット");
    expect(presentation.logicalNames).toEqual(["ACT_REMOVE_BUFFS", "ACT_TAUNT"]);
  });

  // UI-UT-DMG-033 (R-DMG-09): 自身へのガード倍率を肩代わり軽減の隣に出す。無いと
  // 「倍率適用後7500」から「切り捨て前6000」への計算を追えない。
  it("shows the self-guard multiplier next to the cover guard rate", () => {
    const presentation = formatEvent(
      event({
        type: "DAMAGE_CALCULATED",
        details: {
          skillDefinitionId: "SKL_ATTACK",
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 0,
          targetUnitId: "enemy:1",
          effectiveDefense: 10,
          incomingDamageMultiplier: 0.75,
          rawPreTruncationDamage: 7500,
          freezeMultiplier: 1,
          guardRate: 0,
          guardMultiplier: 0.8,
          preTruncationDamage: 6000,
          finalDamage: 6000,
          damageType: "PHYSICAL",
        },
      }),
      rosterIndex,
    );

    const summary = presentation.summary;
    expect(summary).toContain("ガード倍率0.8");
    expect(summary.indexOf("肩代わり軽減")).toBeLessThan(summary.indexOf("ガード倍率"));
    expect(summary.indexOf("ガード倍率")).toBeLessThan(summary.indexOf("切り捨て前"));
  });

  // UI-UT-DMG-014: R-INT-03。
  it("shows the reflected damage with its source amount", () => {
    const presentation = formatEvent(
      event({
        type: "REFLECTED_DAMAGE_GENERATED",
        details: {
          sourceDamageEventId: "battle:event:12",
          effectInstanceId: "battle:effect:3",
          effectActionDefinitionId: "ACT_REFLECT",
          reflectedByUnitId: "enemy:1",
          reflectToUnitId: "ally:1",
          sourceDamage: 200,
          formulaResult: 40.5,
          reflectedDamage: 40,
          damageType: "EN",
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("ビー");
    expect(presentation.summary).toContain("エー");
    expect(presentation.summary).toContain("元ダメージ200");
    expect(presentation.summary).toContain("反射ダメージ40");
    expect(presentation.summary).toContain("EN");
  });

  // UI-UT-DMG-015: R-LNK-01/02。
  it("shows the link rate and whether the linked damage bypasses shields", () => {
    const presentation = formatEvent(
      event({
        type: "LINKED_DAMAGE_GENERATED",
        details: {
          sourceDamageEventId: "battle:event:20",
          effectInstanceId: "battle:effect:4",
          effectActionDefinitionId: "ACT_LINK",
          linkedFromUnitId: "enemy:1",
          linkToUnitId: "ally:2",
          sourceDamage: 300,
          linkRate: 0.25,
          linkedDamage: 75,
          damageType: "PHYSICAL",
          shieldApplicable: false,
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("元ダメージ300");
    expect(presentation.summary).toContain("リンク率25%");
    expect(presentation.summary).toContain("リンクダメージ75");
    expect(presentation.summary).toContain("シールド適用なし");
  });

  // UI-UT-DMG-016: R-INT-01 #5。
  it("shows the survival HP of a lethal damage that was survived", () => {
    const presentation = formatEvent(
      event({
        type: "LETHAL_DAMAGE_SURVIVED",
        details: {
          effectInstanceId: "battle:effect:5",
          effectActionDefinitionId: "ACT_GUTS",
          battleUnitId: "ally:1",
          lethalDamage: 500,
          hpBefore: 120,
          survivalHp: 1,
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("エー");
    expect(presentation.summary).toContain("致死");
    expect(presentation.summary).toContain("500");
    expect(presentation.summary).toContain("HP 120 → 1");
    expect(presentation.severity).toBe("positive");
  });

  // UI-UT-DMG-017: R-DTH-01（DMG-009）。ダメージではなく回復として読める。
  it("shows a damage-to-heal conversion as healing, not as damage", () => {
    const presentation = formatEvent(
      event({
        type: "DAMAGE_CONVERTED_TO_HEAL",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details: {
          effectActionDefinitionId: "ACT_ATTACK",
          hitIndex: 0,
          targetUnitId: "enemy:1",
          calculatedDamage: 200,
          healRate: 0.5,
          healAmount: 100,
          appliedHeal: 60,
          hpBefore: 40,
          hpAfter: 100,
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("計算ダメージ200");
    expect(presentation.summary).toContain("回復60");
    expect(presentation.summary).toContain("HP 40 → 100");
    expect(presentation.severity).toBe("positive");
  });
});

describe("continuous damage events (R-DOT-01〜04, DMG-008)", () => {
  // UI-UT-DMG-018
  it("shows the continuous damage kind and its shield absorption breakdown", () => {
    const presentation = formatEvent(
      event({
        type: "CONTINUOUS_DAMAGE_APPLIED",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details: {
          effectInstanceId: "battle:effect:6",
          effectActionDefinitionId: "ACT_BURN",
          continuousDamageKind: "BURN",
          damageType: "EN",
          targetUnitId: "enemy:1",
          snapshotAttack: 400,
          formulaResult: 40,
          burnStackMultiplier: 2,
          cappedBySnapshotAttack: false,
          calculatedDamage: 80,
          typedShieldAbsorbed: 0,
          untypedShieldAbsorbed: 0,
          discardedDamage: 0,
          hitPointDamage: 80,
          hpBefore: 200,
          hpAfter: 120,
          defeated: false,
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("BURN");
    expect(presentation.summary).toContain("計算ダメージ80");
    expect(presentation.summary).toContain("HPダメージ80");
    expect(presentation.summary).toContain("HP 200 → 120");
    expect(presentation.summary).toContain("炎上3スタック");
    expect(presentation.severity).toBe("negative");
  });

  // UI-UT-DMG-018B: R-SUB-01第1項どおり`FIXED`継続ダメージは
  // サブユニットへも吸収される。この項が内訳から落ちると`計算ダメージ100 → HPダメージ20`の
  // 差分80を説明できない。
  it("shows the sub unit absorption of a FIXED continuous damage so the breakdown still adds up", () => {
    const presentation = formatEvent(
      event({
        type: "CONTINUOUS_DAMAGE_APPLIED",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details: {
          effectInstanceId: "battle:effect:7",
          effectActionDefinitionId: "ACT_DOT",
          continuousDamageKind: "FIXED",
          damageType: "PHYSICAL",
          targetUnitId: "enemy:1",
          snapshotAttack: 400,
          formulaResult: 100,
          burnStackMultiplier: 1,
          cappedBySnapshotAttack: false,
          calculatedDamage: 100,
          typedShieldAbsorbed: 30,
          untypedShieldAbsorbed: 0,
          subUnitAbsorbed: 50,
          discardedDamage: 0,
          hitPointDamage: 20,
          hpBefore: 200,
          hpAfter: 180,
          defeated: false,
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("計算ダメージ100");
    expect(presentation.summary).toContain("タイプありシールド吸収30");
    expect(presentation.summary).toContain("サブユニット吸収50");
    expect(presentation.summary).toContain("HPダメージ20");
  });

  // UI-UT-DMG-019: R-DOT-04の上限到達。
  it("flags a continuous damage capped by the snapshot attack", () => {
    const presentation = formatEvent(
      event({
        type: "CONTINUOUS_DAMAGE_APPLIED",
        targetUnitIds: ["enemy:1"],
        details: {
          effectInstanceId: "battle:effect:6",
          effectActionDefinitionId: "ACT_POISON",
          continuousDamageKind: "POISON",
          damageType: "PHYSICAL",
          targetUnitId: "enemy:1",
          snapshotAttack: 100,
          formulaResult: 350,
          burnStackMultiplier: 1,
          cappedBySnapshotAttack: true,
          calculatedDamage: 100,
          typedShieldAbsorbed: 0,
          untypedShieldAbsorbed: 0,
          discardedDamage: 0,
          hitPointDamage: 100,
          hpBefore: 300,
          hpAfter: 200,
          defeated: false,
        },
      }),
      rosterIndex,
    );

    expect(presentation.summary).toContain("POISON");
    expect(presentation.summary).toContain("上限");
  });

  // UI-UT-DMG-020: R-DOT-04の毒統合。
  it("shows the merged magnitude and duration of a re-applied poison", () => {
    const presentation = formatEvent(
      event({
        type: "EFFECT_MERGED",
        targetUnitIds: ["enemy:1"],
        details: {
          effectInstanceId: "battle:effect:6",
          battleUnitId: "enemy:1",
          effectActionDefinitionId: "ACT_POISON_STRONG",
          reason: "POISON_REAPPLY",
          magnitudeBefore: 0.05,
          magnitudeAfter: 0.1,
        },
      }),
      rosterIndex,
    );

    expect(presentation.title).toBe("EFFECT_MERGED");
    expect(presentation.summary).toContain("ビー");
    expect(presentation.summary).toContain("POISON_REAPPLY");
    expect(presentation.summary).toContain("0.05 → 0.1");
  });
});

describe("contract mismatch fallback (UI-AC-011)", () => {
  // UI-UT-DMG-021: 想定shapeでないdetailsはgeneric fallbackへ落ちる。
  it("falls back to the generic presentation when a damage payload loses a required field", () => {
    const presentation = formatEvent(
      event({
        type: "SHIELD_CONSUMED",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details: { battleUnitId: "enemy:1", reason: "DAMAGE_ABSORPTION" },
      }),
      rosterIndex,
    );

    expect(presentation.title).toBe("SHIELD_CONSUMED");
    expect(presentation.summary).toBe("エー → ビー");
    expect(presentation.severity).toBe("neutral");
  });
});

describe("UNIT_ATTACKED (R-ATM-03)", () => {
  const attacked = (details: Record<string, unknown>) =>
    formatEvent(
      event({
        type: "UNIT_ATTACKED",
        sourceUnitId: "ally:1",
        targetUnitIds: ["enemy:1"],
        details,
      }),
      rosterIndex,
    );

  it("UI-UT-DMG-034: names the attacker, the attack type and the original target", () => {
    const presentation = attacked({
      skillDefinitionId: "SKL_1",
      targetUnitId: "enemy:1",
      skillType: "AS",
      attackId: "B:attack:1",
      attackType: "RANGE",
    });

    expect(presentation.summary).toBe("エーの攻撃（RANGE）が終わりました（元の対象: ビー）。");
    expect(presentation.logicalNames).toEqual(["SKL_1"]);
    expect(presentation.severity).toBe("neutral");
  });

  it("falls back to the generic presentation when the payload is malformed", () => {
    expect(attacked({ targetUnitId: "enemy:1" }).summary).not.toContain("攻撃（");
  });
});
