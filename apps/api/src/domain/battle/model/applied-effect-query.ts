import {
  compareNumbers,
  isComparisonSettled,
} from "../../catalog/definitions/numeric-comparison.js";
import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";
import type { StatusKind } from "../../catalog/definitions/effect-action-payload.js";
import type { AppliedEffect } from "./applied-effect.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { BattleUnit } from "./battle-unit.js";

/**
 * M7-001E（Issue #248、`TARGET_STATE_QUERY_BUFF_DEBUFF`、`CAP_TARGET_EFFECT_QUERY`）:
 * `ConditionDefinition`の`TARGET_HAS_EFFECT`だけを取り出した形。
 */
export type TargetHasEffectQuery = Extract<ConditionDefinition, { kind: "TARGET_HAS_EFFECT" }>;

/**
 * Issue #649: `ConditionDefinition`の`TARGET_EFFECT_COUNT`（`TARGET_HAS_EFFECT`の
 * 個数版）だけを取り出した形。
 */
export type TargetEffectCountQuery = Extract<ConditionDefinition, { kind: "TARGET_EFFECT_COUNT" }>;

/**
 * `matchesQuery`が実際に読むnarrowingフィールドだけを抜き出した形。
 * `TargetHasEffectQuery`/`TargetEffectCountQuery`はどちらも`kind`以外の
 * narrowing規約（`categories`/`continuousDamageKinds`/`statKinds`/
 * `effectActionDefinitionIds`/`grantedBy`/`dispellable`）が同一のため、判定ロジックを
 * 1つの関数へ共有する（Issue #649、`dispellable`はIssue #650レビュー）。
 */
type EffectMatchQuery = Pick<
  TargetHasEffectQuery,
  | "categories"
  | "continuousDamageKinds"
  | "statKinds"
  | "effectActionDefinitionIds"
  | "grantedBy"
  | "dispellable"
>;

/**
 * 1つの`AppliedEffect`が`TARGET_HAS_EFFECT`/`TARGET_EFFECT_COUNT`の照会条件に
 * 一致するか。
 *
 * カテゴリ判定は`AppliedEffect.categories`（付与時点に`effect-category-classifier.ts`の
 * `effectCategoriesOf`が確定した分類、R-EFF-02/03の解除・免疫判定と同じ正本）だけを
 * 見る。絞り込み（`continuousDamageKinds`/`statKinds`）は`REMOVE_EFFECTS`/
 * `EFFECT_IMMUNITY`のselectorと同じく、カテゴリ一致へANDで重ねる — 指定がある場合、
 * 対応するfieldを持たない効果（例: 継続ダメージでないデバフ）は一致しない。
 */
function matchesQuery(
  effect: AppliedEffect,
  query: EffectMatchQuery,
  evaluatorUnitId: BattleUnitId | undefined,
): boolean {
  if (!query.categories.some((category) => effect.categories.includes(category))) {
    return false;
  }
  // DMG-007（Issue #187）: 特定のEffectAction定義由来かどうか。分類軸ではなく定義IDの
  // 直接一致であるため、`categories`とはANDで重ねる（`EFFECT_IMMUNITY`と同じ扱い）。
  if (
    query.effectActionDefinitionIds !== undefined &&
    !query.effectActionDefinitionIds.some((id) => id === effect.effectActionDefinitionId)
  ) {
    return false;
  }
  // DMG-007（Issue #187）: `grantedBy: SELF`は「この条件を評価しているユニット自身が
  // 付与した」インスタンスだけに一致する。付与者を持たない付与（Memory由来など
  // `sourceUnitId`が無いもの）は自身が付与したとは言えないため一致しない。評価元が
  // 渡されていない呼び出し経路も同じ理由で一致させない — 黙って全インスタンスへ
  // 広がるより、条件が成立しない方が安全側である。
  if (
    query.grantedBy === "SELF" &&
    (evaluatorUnitId === undefined || effect.sourceUnitId !== evaluatorUnitId)
  ) {
    return false;
  }
  if (
    query.continuousDamageKinds !== undefined &&
    !query.continuousDamageKinds.some(
      (kind) => effect.continuousDamage?.continuousDamageKind === kind,
    )
  ) {
    return false;
  }
  if (
    query.statKinds !== undefined &&
    !query.statKinds.some((stat) => effect.statModStat === stat)
  ) {
    return false;
  }
  // Issue #650レビュー: `REMOVE_EFFECTS`は`dispellable: false`を常に除外する
  // （`effect-removal-service.ts`）。`dispellable`を指定した照会はこの除外と同じ軸で
  // 絞り込む——「解除可能な分だけ数える／持っているか問う」ガードが、実際には
  // 解除できない同カテゴリの効果まで数えてしまう食い違いを防ぐ。
  if (
    query.dispellable !== undefined &&
    effect.duration.definition.dispellable !== query.dispellable
  ) {
    return false;
  }
  return true;
}

/**
 * 対象が照会条件に一致する`AppliedEffect`を1つ以上保持しているか（存在量化）。
 * 評価時点の`unit.appliedEffects`だけを読むため、直前のstepやPS連鎖が付与・解除した
 * 結果がそのまま反映される（`TARGET_HAS_MARKER`が合計表を読むのと同じ規約）。
 *
 * `Marker`は`AppliedEffect`ではないため対象外である（`TARGET_HAS_MARKER`が担い、
 * `condition-definition.ts`の`TARGET_HAS_EFFECT_CATEGORIES`が`MARKER`を拒否する）。
 */
export function holdsMatchingEffect(
  unit: BattleUnit,
  query: TargetHasEffectQuery,
  /**
   * DMG-007（Issue #187）: `query.grantedBy: "SELF"`が指す「自身」— この条件を
   * 評価しているユニット（PSの保持者／EffectSequenceの使用者）。`grantedBy`を
   * 持たない照会では使わないため省略できる。
   */
  evaluatorUnitId?: BattleUnitId,
): boolean {
  return unit.appliedEffects.some((effect) => matchesQuery(effect, query, evaluatorUnitId));
}

/**
 * 照会条件に一致する`AppliedEffect`の数が`op`/`value`の比較を満たすか
 * （`holdsMatchingEffect`の個数版）。`evaluatorUnitId`の意味は`holdsMatchingEffect`と
 * 同じ。結果が決まった時点で数えるのをやめるため、件数そのものは返さない。
 */
export function satisfiesEffectCount(
  unit: BattleUnit,
  query: TargetEffectCountQuery,
  evaluatorUnitId?: BattleUnitId,
): boolean {
  let count = 0;
  for (const effect of unit.appliedEffects) {
    if (isComparisonSettled(count, query.op, query.value)) {
      break;
    }
    if (matchesQuery(effect, query, evaluatorUnitId)) {
      count += 1;
    }
  }
  return compareNumbers(count, query.op, query.value);
}

/**
 * M7-001E（Issue #248、`CAP_TARGET_STATE_EXTENDED_FIELD`）: `TARGET_STATE.field:
 * HAS_STATUS`が照会する、対象が今保持している`APPLY_STATUS`由来の状態種別。
 * `TARGET_HAS_EFFECT`と違い`ConditionDefinition.op`/`value`との比較は呼び出し側
 * （`compareWithOperator`を持つevaluator）が行う — `domain/battle/model`は
 * 他の`domain/battle/*`サブモジュールへ依存できないため（module境界）。
 */
export function heldStatusKinds(unit: BattleUnit): readonly StatusKind[] {
  return unit.appliedEffects.flatMap((effect) =>
    effect.statusKind !== undefined ? [effect.statusKind] : [],
  );
}
