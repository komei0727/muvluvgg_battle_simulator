import { sumDecimalValues, sumDecimalValuesAtLeastZero } from "../../shared/decimal-sum.js";
import { isFavorableAttribute, resolveAttributeMultiplier } from "./attribute-affinity-policy.js";
import { createPercentage } from "../../shared/percentage.js";
import type { Attribute } from "../../catalog/definitions/catalog-enums.js";
import type {
  FormulaDefinition,
  FormulaKind,
} from "../../catalog/definitions/formula-definition.js";
import { evaluateFormula, type FormulaEvaluationContext } from "../skill/formula-evaluator.js";

export interface DamageCalculationInput {
  readonly attackerAttack: number;
  readonly attackerAttribute: Attribute;
  readonly attackerAffinityBonus: number;
  /** R-ATR-03: サブ属性付きユニットのみ持つ。 */
  readonly attackerSubAttribute?: Attribute;
  /** R-ATR-03: `attackerSubAttribute`が有利判定になった場合に使う属性ダメージボーナス。 */
  readonly attackerSubAffinityBonus: number;
  /**
   * R-ATR-02: `true`なら、有利属性でも属性倍率を1に固定する（R-CRT-04の「HP×N%分のダメージ」型）。
   * Formulaの形からは導けないため、Catalogの宣言を読む呼び出し側が渡す。
   */
  readonly excludesAttributeAffinity?: boolean;
  readonly defenderDefense: number;
  readonly defenderAttribute: Attribute;
  /** R-DMG-01の実効防御力に使う。0なら通常処理、1なら防御力を全量無視する。 */
  readonly defenseIgnoreRate: number;
  /** R-DMG-01: スキル威力Formula（R-NUM-04のFormulaEvaluatorで評価する）。 */
  readonly skillPowerFormula: FormulaDefinition;
  /** R-DMG-01のAction内追加ダメージ倍率。各エントリを符号付き割合として評価し合計する。 */
  readonly damageModifiers: readonly FormulaDefinition[];
  /** `CriticalPolicy`が解決済みの会心倍率（R-CRT-02）。 */
  readonly criticalMultiplier: number;
  /**
   * R-DMG-01の与ダメージ倍率。`damage-modifier-policy.ts`の
   * `composeDamageModifiers`が攻撃側の`APPLY_DAMAGE_MOD direction: OUTGOING`から
   * 解決済み（R-DMG-04）。未指定は補正なし（1倍）。
   */
  readonly outgoingDamageMultiplier?: number;
  /** R-DMG-01の被ダメージ倍率（防御側の`INCOMING`、R-DMG-04）。未指定は1倍。 */
  readonly incomingDamageMultiplier?: number;
  /**
   * R-DMG-08: 攻撃側の`APPLY_SKILL_POWER_MOD`を乗算で合成した倍率（0以上）。
   * `skillPowerFormula`が`SKILL_POWER`の場合だけスキル威力へ掛かる。未指定は1倍。
   */
  readonly skillPowerMultiplier?: number;
  /**
   * R-DMG-08: 攻撃側が保持する`APPLY_SKILL_POWER_BONUS`の加算値（Catalogの`power`と同じ尺度）。
   * `skillPowerFormula`が`SKILL_POWER`の場合だけ、倍率より先に威力へ足す。未指定は加算なし。
   * 合計はここで威力と併せて10進で行う（R-NUM-02）ため、合計前の値を全件渡す。
   */
  readonly skillPowerBonuses?: readonly number[];
  /** R-NUM-04: `skillPowerFormula`/`damageModifiers`を評価するための実行時文脈。 */
  readonly formulaContext: FormulaEvaluationContext;
  /**
   * R-CFS-02（DMG-009、Issue #193）: 攻撃側が混乱（`CONFUSION`）を保持したまま
   * ASで攻撃する場合だけ、その混乱インスタンスの数値を渡す。未指定なら混乱倍率は
   * 1、基礎ダメージの差し替えも行わない（＝従来どおりの計算）。「ASであること」の
   * 判定は`damage-application-service.ts`が済ませてからここへ渡す — この関数は
   * `AppliedEffect`もスキル種別も知らない純粋な数値計算に保つ
   * （`outgoingDamageMultiplier`／`resolveDamageImmunity`と同じ責務分割）。
   */
  readonly confusion?: ConfusionDamageInput;
}

/** R-CFS-02: 混乱が基礎ダメージと計算ダメージへ与える2つの割合。 */
export interface ConfusionDamageInput {
  /** 混乱倍率は `1 - damageReductionRate` になる。 */
  readonly damageReductionRate: number;
  /** 攻撃力が実効防御力以下のとき、基礎ダメージへ使う攻撃力の割合。 */
  readonly lowAttackBaseDamageRate: number;
}

/** `DamageCalculated`イベントでの監査に必要な計算過程を含む結果。 */
export interface DamageCalculationResult {
  /** R-DMG-01の実効防御力（`defenderDefense * (1 - defenseIgnoreRate)`）。 */
  readonly effectiveDefense: number;
  /**
   * R-DMG-01の基礎ダメージ（DMG-012）。全倍率が掛かる元の値であり、これが無いと
   * `max(0, 攻撃力 - 実効防御力)`とFormula直値（`CURRENT_HP_RATIO`等）のどちらで
   * 求まったのか、R-CFS-02の低攻撃力差し替えが働いたのかをログから判別できない。
   */
  readonly baseDamage: number;
  readonly skillPower: number;
  /**
   * `skillPowerFormula.kind`（DMG-012）。非`SKILL_POWER`のFormulaでは`skillPower`が
   * 常に`1`になるため、この欄が無いと「`SKILL_POWER`で威力1」と区別できない。
   */
  readonly skillPowerFormulaKind: FormulaKind;
  /**
   * R-DMG-08: スキル威力へ実際に掛けた倍率。`skillPower`はCatalogの威力のまま残し、
   * 補正は別欄で公開する（ログから威力の補正前後を区別できるようにする）。
   * `SKILL_POWER`以外のFormulaでは常に1。
   */
  readonly skillPowerMultiplier: number;
  /**
   * R-DMG-08: スキル威力へ足した加算値の合計（内訳表示用。10進で合計して一度だけ変換した値）。
   * `SKILL_POWER`以外のFormulaでは常に0。
   */
  readonly skillPowerBonus: number;
  /**
   * R-DMG-08 #10: 加算と0下限を適用した直後、`skillPowerMultiplier`を掛ける前の威力。
   * 計算に使うのはこの値で、`skillPower`・`skillPowerBonus`は内訳である。加算が無ければ`max(0, skillPower)`。
   */
  readonly skillPowerAfterBonus: number;
  readonly attributeMultiplier: number;
  /**
   * R-ATR-01の有利属性判定（DMG-012）。`attributeMultiplier === 1`は「有利でない」と
   * 「有利だが属性相性ボーナスが0」の2通りあり、この欄だけが両者を分ける。
   * `excludesAttributeAffinity`で倍率を外した場合も、相性の判定結果はそのまま返す。
   */
  readonly isFavorableAttribute: boolean;
  /**
   * R-ATR-03（DMG-012）: メイン属性が有利でなく、代わりに攻撃側のサブ属性が
   * 有利判定になった場合だけ`true`。`isFavorableAttribute`と同時に`true`になることは
   * ない（メインが有利ならサブ属性は判定しない）。
   */
  readonly isSubAttributeFavorable: boolean;
  /** R-DMG-04の与ダメージ倍率（監査用に入力をそのまま返す）。 */
  readonly outgoingDamageMultiplier: number;
  /** R-DMG-04の被ダメージ倍率（R-DMG-03の`damageReductionIgnoreRate`適用済み）。 */
  readonly incomingDamageMultiplier: number;
  readonly actionDamageMultiplier: number;
  /** R-CFS-02: 混乱倍率（混乱を保持しない攻撃では常に1）。 */
  readonly confusionDamageMultiplier: number;
  /** 最終切り捨て・最低1ダメージ（R-DMG-02）を適用する前の値。 */
  readonly preTruncationDamage: number;
  readonly finalDamage: number;
}

/**
 * R-DMG-01: 基礎ダメージ(攻撃力-防御力)へ乗算できるのは`SKILL_POWER`だけ。
 * それ以外のFormula種別（`CURRENT_HP_RATIO`
 * 等）はスキル威力の倍率ではなく、評価結果そのものが基礎ダメージとなる —
 * 攻撃力・防御力を経由しない。実Catalogの`ACT_ELENA_MOODMAKER_AS2_DAMAGE`
 * （対象の現在HP×12.5%を基礎とする定義）を攻撃側の攻撃力でさらに
 * 乗算してしまうと、意図した量から桁違いに拡大される。Action内追加ダメージ倍率は
 * Formula種別によらず通常どおり適用する（`ACT_AOI_GUARDIAN_PS2_COUNTER`
 * 等はaccuracy/piercingを上書きせず、通常の命中判定を経る前提であるため）。
 *
 * 会心倍率（`criticalMultiplier`）と、属性倍率を外すか（`excludesAttributeAffinity`）は
 * この関数にとって入力であり、Formula種別で分岐しない。HP割合を基礎とする攻撃に両者が
 * 乗るかはR-CRT-04のとおりCatalogの`critical.mode`宣言で決まり、Formulaの形からは
 * 導けない — この関数は`AppliedEffect`も会心率も知らない純粋な数値計算に保つ。
 */
function resolveBaseDamageAndSkillPower(
  formula: FormulaDefinition,
  attackerAttack: number,
  effectiveDefense: number,
  context: FormulaEvaluationContext,
  confusion: ConfusionDamageInput | undefined,
): { readonly baseDamage: number; readonly skillPower: number } {
  if (formula.kind === "SKILL_POWER") {
    // R-CFS-02「攻撃側の戦闘中攻撃力が防御側の実効防御力**以下**の場合、基礎
    // ダメージ`max(0, 攻撃力 - 実効防御力)`の代わりに`攻撃力 ×
    // lowAttackBaseDamageRate`を基礎ダメージとする」。比較も差し替えも実効防御力
    // （R-DMG-03の`defenseIgnoreRate`適用後）を基準にする — R-DMG-01が基礎
    // ダメージに使う「防御力」がまさにこの値であり、貫通で実効防御力が下がった
    // 攻撃は差し替え条件からも外れるのが一貫するためである。
    const substituted =
      confusion !== undefined && attackerAttack <= effectiveDefense
        ? attackerAttack * confusion.lowAttackBaseDamageRate
        : Math.max(0, attackerAttack - effectiveDefense);
    return { baseDamage: substituted, skillPower: formula.power };
  }
  return {
    baseDamage: evaluateFormula(formula, context, "skillPowerFormula"),
    skillPower: 1,
  };
}

/**
 * R-DMG-01のAction内追加ダメージ倍率。R-DMG-04の与/被ダメージ倍率と同じ合成
 * パターン（符号付き割合の合計、倍率は`1 + 合計補正`、0未満は0とする）を適用する。
 */
function resolveActionDamageMultiplier(
  damageModifiers: readonly FormulaDefinition[],
  context: FormulaEvaluationContext,
): number {
  const sum = damageModifiers.reduce(
    (total, modifier, index) =>
      total + evaluateFormula(modifier, context, `damageModifiers[${index}]`),
    0,
  );
  return Math.max(0, 1 + sum);
}

/**
 * `DamageCalculator` (R-DMG-01, R-DMG-02の一部)。基礎値、スキル威力、属性倍率、
 * 会心倍率、与/被ダメージ倍率、Action内追加ダメージ倍率から計算ダメージを求め、
 * 最終切り捨てと最低1ダメージ（R-DMG-02の一部）を適用する。
 *
 * 与/被ダメージ倍率（R-DMG-04）自体の集計は`damage-modifier-policy.ts`が担い、
 * この関数は解決済みの倍率だけを受け取る — `AppliedEffect`を知らない純粋な
 * 数値計算に保つため（`resolveDamageImmunity`と同じ責務分割）。R-DMG-02の残り（最終ダメージの
 * 上限・ダメージ無効効果）は、この関数の後に掛かる軽減まで終えてから適用するため対象外。
 */
export function calculateDamage(input: DamageCalculationInput): DamageCalculationResult {
  const effectiveDefense = input.defenderDefense * (1 - input.defenseIgnoreRate);
  const { baseDamage, skillPower } = resolveBaseDamageAndSkillPower(
    input.skillPowerFormula,
    input.attackerAttack,
    effectiveDefense,
    input.formulaContext,
    input.confusion,
  );
  const favorable = isFavorableAttribute(input.attackerAttribute, input.defenderAttribute);
  const subFavorable =
    !favorable &&
    input.attackerSubAttribute !== undefined &&
    isFavorableAttribute(input.attackerSubAttribute, input.defenderAttribute);
  const attributeMultiplier =
    input.excludesAttributeAffinity === true
      ? 1
      : resolveAttributeMultiplier(
          input.attackerAttribute,
          input.defenderAttribute,
          createPercentage(input.attackerAffinityBonus),
          input.attackerSubAttribute,
          createPercentage(input.attackerSubAffinityBonus),
        );
  const actionDamageMultiplier = resolveActionDamageMultiplier(
    input.damageModifiers,
    input.formulaContext,
  );

  // R-DMG-01の乗算順どおり: 与ダメージ倍率・被ダメージ倍率は会心倍率の後、
  // Action内追加ダメージ倍率の前に掛ける（乗算は可換だが、監査ログ
  // （`DamageCalculated`）が式と同じ並びで読めるようにこの順で書く）。
  const outgoingDamageMultiplier = input.outgoingDamageMultiplier ?? 1;
  const incomingDamageMultiplier = input.incomingDamageMultiplier ?? 1;
  // R-CFS-02: 混乱倍率は与ダメージ倍率（R-DMG-04）とは独立した専用の倍率であり、
  // `DamageCalculated`が個別に公開する。R-DMG-04の集計へ混ぜ込むと、`APPLY_DAMAGE_MOD`
  // 由来ではない減少が与ダメージ補正のsnapshotに紛れて監査できなくなる。
  const confusionDamageMultiplier =
    input.confusion === undefined ? 1 : 1 - input.confusion.damageReductionRate;
  // R-DMG-08: スキル威力補正はスキル威力の項にだけ掛かる。威力の項を持たない
  // Formula（評価結果そのものが基礎ダメージ、R-DMG-01）には掛けない。
  const skillPowerMultiplier =
    input.skillPowerFormula.kind === "SKILL_POWER" ? (input.skillPowerMultiplier ?? 1) : 1;
  const skillPowerBonuses =
    input.skillPowerFormula.kind === "SKILL_POWER" ? (input.skillPowerBonuses ?? []) : [];
  // R-DMG-08 #10・R-NUM-02: 威力と全加算値を10進で合計し、0以上に制限してから一度だけ変換する。
  // 加算は倍率より先に適用する。加算が無い（空の合計）ときも0下限は適用し、威力の変換は行わない。
  const skillPowerAfterBonus =
    skillPowerBonuses.length === 0
      ? Math.max(0, skillPower)
      : sumDecimalValuesAtLeastZero([skillPower, ...skillPowerBonuses]);
  const skillPowerBonus = skillPowerBonuses.length === 0 ? 0 : sumDecimalValues(skillPowerBonuses);
  const preTruncationDamage =
    baseDamage *
    skillPowerAfterBonus *
    skillPowerMultiplier *
    attributeMultiplier *
    input.criticalMultiplier *
    outgoingDamageMultiplier *
    incomingDamageMultiplier *
    actionDamageMultiplier *
    confusionDamageMultiplier;

  return {
    effectiveDefense,
    baseDamage,
    skillPower,
    skillPowerFormulaKind: input.skillPowerFormula.kind,
    skillPowerMultiplier,
    skillPowerBonus,
    skillPowerAfterBonus,
    attributeMultiplier,
    isFavorableAttribute: favorable,
    isSubAttributeFavorable: subFavorable,
    outgoingDamageMultiplier,
    incomingDamageMultiplier,
    actionDamageMultiplier,
    confusionDamageMultiplier,
    preTruncationDamage,
    finalDamage: Math.max(1, Math.floor(preTruncationDamage)),
  };
}
