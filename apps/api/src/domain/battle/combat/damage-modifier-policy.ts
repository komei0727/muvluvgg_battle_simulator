import type { DamageType } from "../../catalog/definitions/catalog-enums.js";
import type {
  DamageModConditionDefinition,
  DamageModStateField,
  DamageModUnitReference,
} from "../../catalog/definitions/effect-action-payload.js";
import type { JsonPrimitive } from "../../catalog/definitions/condition-definition.js";
import type { MarkerId } from "../../catalog/definitions/catalog-ids.js";
import { DomainValidationError } from "../../shared/errors.js";
import type { EffectInstanceId, SkillUseId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import { compareWithOperator } from "../skill/comparison-operator.js";
import { markerStackTotal } from "../model/marker-state.js";
import { selectEffectiveInstances } from "../model/effective-effect-selector.js";
import {
  heldAttributes,
  hitPointRatio,
  isDefeated,
  type BattleUnit,
} from "../model/battle-unit.js";
import type { AppliedEffect } from "../model/applied-effect.js";
import { isHiddenFromSkillUse } from "../model/applied-effect-duration.js";
import {
  exactProductOfOnePlus,
  exactRatioToDecimalText,
  exactRatioToNumber,
  type ExactRatio,
} from "../../shared/decimal-sum.js";

/** R-DMG-04の集計文脈。1ヒットの攻撃側・防御側と、そのヒットのダメージタイプ。 */
export interface DamageModifierCompositionInput {
  readonly attacker: BattleUnit;
  readonly defender: BattleUnit;
  readonly damageType: DamageType;
  /**
   * R-DMG-03: 被ダメージ軽減効果のうち軽減方向の補正だけを割合で無視する
   * （`SkillTraits.piercing.damageReductionIgnoreRate`、[0, 1]）。
   */
  readonly damageReductionIgnoreRate: number;
  /**
   * R-DMG-04: このヒットが属する攻撃の開始時点のHP割合（ユニットごと）。
   * `HP_RATIO_COMPARISON`の`evaluation: ATTACK_START`だけが読む。攻撃の外で
   * 計算するヒット（攻撃スコープを持たない経路）では省略し、現在のHP割合で比べる。
   */
  readonly attackStartHitPointRatios?: ReadonlyMap<BattleUnitId, number>;
  /**
   * このヒットが属するスキル使用。`timeLimit.countTriggerSkillUse`の補正は、結びついた
   * スキル使用のヒットにだけ効く。スキル使用に属さないヒットでは省略する。
   */
  readonly skillUseId?: SkillUseId;
}

export interface DamageModifierComposition {
  /** R-DMG-01の与ダメージ倍率。攻撃側の`OUTGOING`補正の合計から`max(0, 1 + 合計)`。 */
  readonly outgoingMultiplier: number;
  /**
   * R-DMG-01の被ダメージ倍率。防御側の`INCOMING`補正（ガードを除く）の合計から
   * `max(0, 1 + 合計)`。
   */
  readonly incomingMultiplier: number;
  /**
   * R-DMG-09のガード倍率。防御側の有効なガードごとの`1 + 値`の10進での正確な積。
   * ガードが無ければ1。ダメージへは`guardedDamage`がこの値のまま掛けて切り捨てる。
   */
  readonly guardRatio: ExactRatio;
  /** `guardRatio`を記録用の`number`へ一度だけ変換した値。 */
  readonly guardMultiplier: number;
  /** `guardRatio`を桁を落とさず書いた10進の文字列（ログから最終ダメージを再現するため）。 */
  readonly guardMultiplierDecimal: string;
  /**
   * R-EFF-07: `consumption.onlyWhenConditionMet`を宣言し、このヒットで`condition`が
   * 成立した攻撃側の補正（`OUTGOING_HIT`で消費する）。付与順。
   */
  readonly conditionMetOutgoingEffectInstanceIds: readonly EffectInstanceId[];
  /** 同じく防御側の補正（`INCOMING_HIT`で消費する）。付与順。 */
  readonly conditionMetIncomingEffectInstanceIds: readonly EffectInstanceId[];
}

/**
 * `DamageModStateField`を`BattleUnit`から解決する（`skill/effect-step-condition-
 * evaluator.ts`・`triggering/trigger-condition-evaluator.ts`の`resolveTargetStateField`
 * と同じ方針の意図的な重複 — `domain/battle/combat`はどちらへも依存できない、
 * module境界）。`UNIT_TYPE`/`ROLE`/`HAS_STATUS`は`DamageModStateField`自体が
 * 持たないため、ここで到達し得ない。`ATTRIBUTE`（R-ATR-04、Issue #687）はメイン属性・
 * サブ属性への存在量化でありスカラー1値へ解決できないため、この関数ではなく
 * `evaluateDamageModCondition`のUNIT_STATE分岐が別途判定する。
 */
function stateFieldValue(unit: BattleUnit, field: DamageModStateField): JsonPrimitive {
  switch (field) {
    case "IS_ALIVE":
      return !isDefeated(unit);
    case "HP_RATIO":
      return hitPointRatio(unit);
    case "POSITION_ROW":
      return unit.position.row;
    case "POSITION_COLUMN":
      return unit.position.column;
    case "RESOURCE_AP":
      return unit.currentAp;
    case "RESOURCE_PP":
      return unit.currentPp;
    case "RESOURCE_EX_GAUGE":
      return unit.currentExtraGauge;
    case "ATTRIBUTE":
      throw new DomainValidationError(
        "condition.field",
        'DamageModStateField "ATTRIBUTE" is existentially quantified over the unit\'s held attributes and must be evaluated by evaluateDamageModCondition, not resolved to a single value',
      );
  }
}

/** R-EFF-10: 同じmarkerIdの全付与分の合計。未所持は0スタック扱い。 */
function markerStackCount(unit: BattleUnit, markerId: MarkerId): number {
  return markerStackTotal(unit.markerStates, markerId) ?? 0;
}

function referencedUnit(
  reference: DamageModUnitReference,
  owner: BattleUnit,
  opponent: BattleUnit,
): BattleUnit {
  return reference === "EFFECT_OWNER" ? owner : opponent;
}

/**
 * R-DMG-04: `HP_RATIO_COMPARISON`が比べるHP割合。`ATTACK_START`は攻撃開始時点の値を使い、
 * 攻撃の途中で被弾・回復してHP割合が逆転しても同じ攻撃の判定を変えない。
 */
function comparedHitPointRatio(
  unit: BattleUnit,
  condition: Extract<DamageModConditionDefinition, { kind: "HP_RATIO_COMPARISON" }>,
  attackStartHitPointRatios: ReadonlyMap<BattleUnitId, number> | undefined,
): number {
  if (condition.evaluation === "ATTACK_START") {
    const atStart = attackStartHitPointRatios?.get(unit.battleUnitId);
    if (atStart !== undefined) {
      return atStart;
    }
  }
  return hitPointRatio(unit);
}

/**
 * `DYNAMIC_DAMAGE_MOD_CONDITION`（DMG-002、Issue #192）: 補正インスタンスの
 * 動的条件を、そのヒットの保持者(`owner`)と相手(`opponent`)に対して評価する。
 * 状態変更もイベント発行も行わない純粋関数。
 */
export function evaluateDamageModCondition(
  condition: DamageModConditionDefinition,
  owner: BattleUnit,
  opponent: BattleUnit,
  attackStartHitPointRatios?: ReadonlyMap<BattleUnitId, number>,
): boolean {
  switch (condition.kind) {
    case "TRUE":
      return true;
    case "AND":
      return condition.conditions.every((child) =>
        evaluateDamageModCondition(child, owner, opponent, attackStartHitPointRatios),
      );
    case "OR":
      return condition.conditions.some((child) =>
        evaluateDamageModCondition(child, owner, opponent, attackStartHitPointRatios),
      );
    case "NOT":
      return !evaluateDamageModCondition(
        condition.condition,
        owner,
        opponent,
        attackStartHitPointRatios,
      );
    case "UNIT_STATE": {
      const unit = referencedUnit(condition.unit, owner, opponent);
      if (condition.field === "ATTRIBUTE") {
        return heldAttributes(unit).some((attribute) =>
          compareWithOperator(attribute, condition.op, condition.value),
        );
      }
      return compareWithOperator(
        stateFieldValue(unit, condition.field),
        condition.op,
        condition.value,
      );
    }
    case "UNIT_HAS_MARKER": {
      const unit = referencedUnit(condition.unit, owner, opponent);
      const stackCount = markerStackCount(unit, condition.markerId);
      // `countCondition`未指定は「1つ以上所持」（`ConditionDefinition`の
      // `TARGET_HAS_MARKER`と同じ規約）。
      return condition.countCondition === undefined
        ? stackCount > 0
        : compareWithOperator(
            stackCount,
            condition.countCondition.op,
            condition.countCondition.value,
          );
    }
    case "HP_RATIO_COMPARISON":
      return compareWithOperator(
        comparedHitPointRatio(
          referencedUnit(condition.left, owner, opponent),
          condition,
          attackStartHitPointRatios,
        ),
        condition.op,
        comparedHitPointRatio(
          referencedUnit(condition.right, owner, opponent),
          condition,
          attackStartHitPointRatios,
        ),
      );
  }
}

/**
 * R-DMG-04: `owner`が保持する有効な`APPLY_DAMAGE_MOD`のうち、`direction`が一致し、
 * `damageType`の絞り込みと動的条件を満たし、このヒットに効くものを付与順に返す。
 * `NON_STACKABLE`は同じ`EffectKindKey`の最強1件だけが残る（R-EFF-05）。
 * 閾値付き補正（R-DMG-07）は入射ダメージ確定前のこの集計に参加しない。
 *
 * R-EFF-07: `consumption.onlyWhenConditionMet`を宣言したものは、ここで効いた
 * インスタンスだけを`conditionMetConsumables`へ積む（ガードも同じ）。
 */
function applicableModifiers(
  owner: BattleUnit,
  opponent: BattleUnit,
  direction: "OUTGOING" | "INCOMING",
  damageType: DamageType,
  attackStartHitPointRatios: ReadonlyMap<BattleUnitId, number> | undefined,
  conditionMetConsumables: EffectInstanceId[],
  skillUseId: SkillUseId | undefined,
): readonly AppliedEffect[] {
  // R-EFF-05: 重複なし（`NON_STACKABLE`）の補正は同種の最強1件だけを採用する。採用されなかった
  // インスタンスは合成にも、条件付き消費（R-EFF-07）にも参加しない。別のスキル使用に
  // 結びついた補正（`countTriggerSkillUse`）は、このヒットには存在しないものとして選択の
  // 前に除く — 先に除かないと、効かない1件が同種の効く1件を押しのける。
  const effective = selectEffectiveInstances(
    owner.appliedEffects.filter(
      (effect) => effect.damageModifier !== undefined && !isHiddenFromSkillUse(effect, skillUseId),
    ),
  );
  return owner.appliedEffects.filter((effect) => {
    const modifier = effect.damageModifier;
    if (
      modifier === undefined ||
      modifier.direction !== direction ||
      !effective.has(effect.effectInstanceId)
    ) {
      return false;
    }
    // R-DMG-07: 閾値付き補正は確定した入射ダメージとの比較でしか適用可否を決められない
    // ため、この合成（入射ダメージ確定前）には参加させない。
    // `threshold-damage-reduction-policy.ts`が計算確定後に独立倍率として適用する。
    if (modifier.damageThreshold !== undefined) {
      return false;
    }
    if (modifier.damageType !== null && modifier.damageType !== damageType) {
      return false;
    }
    if (
      modifier.condition !== undefined &&
      !evaluateDamageModCondition(modifier.condition, owner, opponent, attackStartHitPointRatios)
    ) {
      return false;
    }
    if (effect.duration.definition.consumption?.onlyWhenConditionMet === true) {
      conditionMetConsumables.push(effect.effectInstanceId);
    }
    return true;
  });
}

/**
 * R-DMG-04: ガード以外の補正の`magnitude`（付与時点で評価済みの符号付き割合）を合算する。
 *
 * R-DMG-03: `damageReductionIgnoreRate`は「被ダメージ軽減効果のうち軽減方向の補正
 * だけ」を割合で無視するため、`INCOMING`かつ負の補正にだけ`(1 - rate)`を掛ける。
 * 正の被ダメージ補正（被ダメージ増加デバフ）と`OUTGOING`側は一切変化させない。
 */
function composeRate(
  applicable: readonly AppliedEffect[],
  direction: "OUTGOING" | "INCOMING",
  damageReductionIgnoreRate: number,
): number {
  return applicable.reduce((total, effect) => {
    if (effect.damageModifier?.guard === true) {
      return total;
    }
    const ignoresReduction = direction === "INCOMING" && effect.magnitude < 0;
    return (
      total +
      (ignoresReduction ? effect.magnitude * (1 - damageReductionIgnoreRate) : effect.magnitude)
    );
  }, 0);
}

/**
 * R-DMG-09: ガードはインスタンスごとの`1 + magnitude`の積とする。被ダメージ減少とは別の
 * 倍率であり（両方あれば積になる）、`damageReductionIgnoreRate`は掛からない。値は
 * Catalogが`[-1, 0)`に限るため、積は[0, 1)に収まり0下限を要しない。binary64で逐次掛けると
 * 積が付与順で変わり最終の切り捨てがずれるため、10進で正確に掛ける。
 */
function composeGuardRatio(applicable: readonly AppliedEffect[]): ExactRatio {
  return exactProductOfOnePlus(
    applicable
      .filter((effect) => effect.damageModifier?.guard === true)
      .map((effect) => effect.magnitude),
  );
}

/**
 * R-DMG-04の与/被ダメージ倍率とR-DMG-09のガード倍率をヒット単位で求める。
 * 「倍率が0未満になる場合は0」（R-DMG-04）を両方向に適用する。`calculateDamage`
 * （R-DMG-01）はここで得た2つの倍率を乗算するだけで、`AppliedEffect`自体は知らない
 * （`resolveDamageImmunity`と同じ責務分割）。ガード倍率は肩代わり軽減（R-INT-02）と
 * 並べて丸め前のダメージへ掛ける（`guardedDamage`）。
 */
export function composeDamageModifiers(
  input: DamageModifierCompositionInput,
): DamageModifierComposition {
  const rate = input.damageReductionIgnoreRate;
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
    throw new DomainValidationError(
      "damageReductionIgnoreRate",
      `must be within [0, 1], got ${rate}`,
    );
  }
  const conditionMetOutgoingEffectInstanceIds: EffectInstanceId[] = [];
  const conditionMetIncomingEffectInstanceIds: EffectInstanceId[] = [];
  const outgoing = applicableModifiers(
    input.attacker,
    input.defender,
    "OUTGOING",
    input.damageType,
    input.attackStartHitPointRatios,
    conditionMetOutgoingEffectInstanceIds,
    input.skillUseId,
  );
  const incoming = applicableModifiers(
    input.defender,
    input.attacker,
    "INCOMING",
    input.damageType,
    input.attackStartHitPointRatios,
    conditionMetIncomingEffectInstanceIds,
    input.skillUseId,
  );
  const guardRatio = composeGuardRatio(incoming);
  return {
    outgoingMultiplier: Math.max(0, 1 + composeRate(outgoing, "OUTGOING", rate)),
    incomingMultiplier: Math.max(0, 1 + composeRate(incoming, "INCOMING", rate)),
    guardRatio,
    guardMultiplier: exactRatioToNumber(guardRatio),
    guardMultiplierDecimal: exactRatioToDecimalText(guardRatio),
    conditionMetOutgoingEffectInstanceIds,
    conditionMetIncomingEffectInstanceIds,
  };
}
