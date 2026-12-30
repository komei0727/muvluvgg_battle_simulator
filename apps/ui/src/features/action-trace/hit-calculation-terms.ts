// docs/ui-design/03_API・データ連携設計.md §12.1.1（§12.5「ヒットの内訳」が参照）。
//
// 処理の一覧のヒットの行に出す`DAMAGE_CALCULATED`の計算項目。並びはR-DMG-01の乗算順
// （イベントの要約と同じ）。計算を疑うときに一番確かめたい「威力1」「貫通0%」
// 「ダメージ無効なし」が消えないよう、0・1倍・falseでも出し、落とすのはpayloadがその項目
// 自体を持たないときだけとする。値は投影が読んだものをそのまま整形し、再計算しない。
import type { HitCalculation } from "./trace-step-projector.js";

export interface HitCalculationTerm {
  readonly label: string;
  readonly value: string;
}

const NUMBER_FORMAT = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 4 });

function numberText(value: number): string {
  return NUMBER_FORMAT.format(value);
}

function percentText(rate: number): string {
  return `${Number((rate * 100).toPrecision(12)).toString()}%`;
}

type NumericKey = {
  readonly [K in keyof HitCalculation]-?: HitCalculation[K] extends number | undefined ? K : never;
}[keyof HitCalculation];

function amount(
  calculation: HitCalculation,
  key: NumericKey,
  label: string,
): HitCalculationTerm | undefined {
  const value = calculation[key];
  return value !== undefined ? { label, value: numberText(value) } : undefined;
}

/**
 * R-DMG-08: 威力の項（スキル威力・加算値・適用威力・スキル威力倍率）は計算に使った値を
 * 丸めずに出す。4桁へ丸めると適用威力
 * `0.7953333333333333`が`0.7953`になり、表示値から記録されたダメージを再現できない。
 */
function exactAmount(
  calculation: HitCalculation,
  key: NumericKey,
  label: string,
): HitCalculationTerm | undefined {
  const value = calculation[key];
  return value !== undefined ? { label, value: String(value) } : undefined;
}

function rate(
  calculation: HitCalculation,
  key: NumericKey,
  label: string,
): HitCalculationTerm | undefined {
  const value = calculation[key];
  return value !== undefined ? { label, value: percentText(value) } : undefined;
}

function text(label: string, value: string | undefined): HitCalculationTerm | undefined {
  return value !== undefined ? { label, value } : undefined;
}

function flag(
  label: string,
  value: boolean | undefined,
  words: readonly [string, string],
): HitCalculationTerm | undefined {
  return value !== undefined ? { label, value: value ? words[0] : words[1] } : undefined;
}

/**
 * 属性倍率1が「有利でない」のか「有利だが有利属性ダメージ0%」なのかを`isFavorableAttribute`
 * で語に分ける。この欄を持たない古いログでは断定せず、出さない。有利属性の倍率が乗らない攻撃
 * （R-ATR-02）では、有利なのに倍率1である理由も添える。
 */
function matchupTerm(calculation: HitCalculation): HitCalculationTerm | undefined {
  const favorable = calculation.isFavorableAttribute;
  if (favorable === undefined) {
    return undefined;
  }
  const { attackerAttribute, defenderAttribute } = calculation;
  const matchup =
    attackerAttribute !== undefined && defenderAttribute !== undefined
      ? ` ${attackerAttribute}→${defenderAttribute}`
      : "";
  const excluded = calculation.attributeAffinityExcluded === true ? "（倍率の対象外）" : "";
  return { label: "属性相性", value: `${favorable ? "有利" : "有利なし"}${excluded}${matchup}` };
}

/** R-ATR-03: サブ属性の相性。攻撃側がサブ属性を持つときだけ、どの相性かを添える。 */
function subMatchupTerm(calculation: HitCalculation): HitCalculationTerm | undefined {
  const { attackerSubAttribute, defenderAttribute } = calculation;
  const matchup =
    attackerSubAttribute !== undefined && defenderAttribute !== undefined
      ? ` ${attackerSubAttribute}→${defenderAttribute}`
      : "";
  return flag("サブ属性有利", calculation.isSubAttributeFavorable, [
    `あり${matchup}`,
    `なし${matchup}`,
  ]);
}

export function hitCalculationTerms(calculation: HitCalculation): readonly HitCalculationTerm[] {
  return [
    text("種別", calculation.damageType),
    amount(calculation, "attackerAttack", "攻撃力"),
    amount(calculation, "defenderDefense", "防御力"),
    amount(calculation, "effectiveDefense", "実効防御"),
    rate(calculation, "defenseIgnoreRate", "防御貫通"),
    rate(calculation, "shieldIgnoreRate", "シールド貫通"),
    rate(calculation, "damageReductionIgnoreRate", "軽減貫通"),
    amount(calculation, "baseDamage", "基礎ダメージ"),
    exactAmount(calculation, "skillPower", "スキル威力"),
    exactAmount(calculation, "skillPowerBonus", "スキル威力加算"),
    exactAmount(calculation, "skillPowerAfterBonus", "適用威力"),
    exactAmount(calculation, "skillPowerMultiplier", "スキル威力倍率"),
    text("Formula", calculation.skillPowerFormulaKind),
    amount(calculation, "attributeMultiplier", "属性倍率"),
    matchupTerm(calculation),
    rate(calculation, "attackerAffinityBonus", "有利属性ダメージ"),
    subMatchupTerm(calculation),
    rate(calculation, "attackerSubAffinityBonus", "サブ属性有利属性ダメージ"),
    amount(calculation, "criticalMultiplier", "会心倍率"),
    amount(calculation, "outgoingDamageMultiplier", "与ダメージ倍率"),
    amount(calculation, "incomingDamageMultiplier", "被ダメージ倍率"),
    amount(calculation, "actionDamageMultiplier", "Action内追加倍率"),
    amount(calculation, "confusionDamageMultiplier", "混乱倍率"),
    amount(calculation, "rawPreTruncationDamage", "倍率適用後"),
    amount(calculation, "freezeMultiplier", "凍結増幅"),
    rate(calculation, "guardRate", "肩代わり軽減"),
    amount(calculation, "guardMultiplier", "ガード倍率"),
    amount(calculation, "preTruncationDamage", "切り捨て前"),
    amount(calculation, "thresholdReductionMultiplier", "閾値軽減倍率"),
    amount(calculation, "damageCap", "ダメージ上限"),
    flag("上限の適用", calculation.damageCapApplied, ["あり", "なし"]),
    flag("ダメージ無効", calculation.damageImmunityNullified, ["あり", "なし"]),
    amount(calculation, "finalDamage", "計算ダメージ"),
  ].filter((term): term is HitCalculationTerm => term !== undefined);
}
