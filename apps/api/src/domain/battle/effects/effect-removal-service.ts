import {
  planGroupRemovals,
  removeGroupMembersSteps,
  type GroupRemovalOptions,
  type LinkedGroupCascadeContext,
  type LinkedGroupCascadeStep,
  type LinkedGroupRemovalSeed,
} from "./linked-group-cascade.js";
import { driveCascadeSteps } from "./duration-expiry-service.js";
import { MarkerReductionTally } from "./marker-reduction-tally.js";
import { linkedGroupKeyOf } from "../model/linked-effect-group.js";
import { requireUnit, type BattleUnit } from "../model/battle-unit.js";
import { effectKindKeyOf, type AppliedEffect } from "../model/applied-effect.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type {
  DamageModDirection,
  EffectImmunityCategory,
} from "../../catalog/definitions/catalog-enums.js";
import type { DomainEventId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";

export type RemoveEffectsContext = LinkedGroupCascadeContext;

/**
 * R-EFF-02「解除」の解除条件。`categories`（`SPECIFIC_EFFECT`を含みうる）と
 * `SPECIFIC_EFFECT`用の`effectActionDefinitionIds`、および`maxRemovals`
 * （`REMOVE_EFFECTS_COUNT_LIMIT`、省略時は該当全件）を持つ。
 */
export interface EffectRemovalCriteria {
  readonly categories: readonly EffectImmunityCategory[];
  readonly effectActionDefinitionIds?: readonly EffectActionDefinitionId[];
  readonly maxRemovals?: number;
  /**
   * `BUFF`/`DEBUFF`での一致を、`direction`が列挙に含まれる`APPLY_DAMAGE_MOD`へ
   * 絞り込む（raw原文「与ダメージバフを全て解除」）。他のカテゴリでの一致には
   * 影響しない。
   */
  readonly damageModDirections?: readonly DamageModDirection[];
}

export interface RemoveEffectsResult {
  readonly units: readonly BattleUnit[];
  readonly lastEventId: DomainEventId;
  /** 解除条件に一致して選んだ効果の数（R-EFF-02 #3の「解除数」。連動だけで加わった分は含めない）。 */
  readonly removedCount: number;
}

/**
 * R-EFF-02 #2「バフ、デバフ、状態異常、シールドなど一致する効果を抽出する」: 解除条件に
 * 一致する効果を付与の古い順に選び、`maxRemovals`件で打ち切る。
 *
 * 分類・種類・与／被ダメージ方向は付与時に保存した値で判定し、所持判定と食い違わせない。
 * `SPECIFIC_EFFECT`は定義IDの一致に加え、指定先と`kindKey`を共有する別の定義由来の効果も
 * 一致とする（付与元ごとに定義を分けても、由来を問わず1つの種類として解除できる）。
 *
 * R-EFF-01/R-EFF-02: 解除不可（`dispellable: false`）の効果は選ばない。R-EFF-09の連動は
 * これとは別扱いで、`dispellable`を問わず巻き込む。
 */
function selectRemovableEffects(
  target: BattleUnit,
  criteria: EffectRemovalCriteria,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
): readonly AppliedEffect[] {
  const { categories, damageModDirections, maxRemovals = Infinity } = criteria;
  const matchesSpecific = categories.includes("SPECIFIC_EFFECT")
    ? specificEffectMatcher(criteria.effectActionDefinitionIds ?? [], effectActions)
    : () => false;
  const matchesCategory = (effect: AppliedEffect): boolean =>
    categories.some(
      (category) =>
        category !== "SPECIFIC_EFFECT" &&
        effect.categories.includes(category) &&
        // 分類だけでは与ダメージ増加バフと攻撃力バフを区別できないため、方向まで見る。
        (damageModDirections === undefined ||
          (category !== "BUFF" && category !== "DEBUFF") ||
          (effect.damageModifier !== undefined &&
            damageModDirections.includes(effect.damageModifier.direction))),
    );

  const selected: AppliedEffect[] = [];
  for (const effect of target.appliedEffects) {
    if (selected.length >= maxRemovals) {
      break;
    }
    if (
      effect.duration.definition.dispellable !== false &&
      (matchesSpecific(effect) || matchesCategory(effect)) &&
      effectActions.has(effect.effectActionDefinitionId)
    ) {
      selected.push(effect);
    }
  }
  return selected;
}

/**
 * 種類はCatalogの定義から決まる鍵どうしで比べる。`AppliedEffect.kindKey`は重複なしのバフでは
 * 能力の種類だけで決まるため、それと比べると別ユニットの同種バフまで解除してしまう。
 *
 * 鍵は、IDが一致しない候補と比べるときに初めて求め、以後の候補で使い回す。
 */
function specificEffectMatcher(
  referencedIds: readonly EffectActionDefinitionId[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
): (effect: AppliedEffect) => boolean {
  const kindKeys = new Map<EffectActionDefinitionId, string | undefined>();
  const kindKeyOf = (definitionId: EffectActionDefinitionId): string | undefined => {
    if (!kindKeys.has(definitionId)) {
      const definition = effectActions.get(definitionId);
      kindKeys.set(definitionId, definition && effectKindKeyOf(definition));
    }
    return kindKeys.get(definitionId);
  };
  return (effect) =>
    referencedIds.some(
      (referencedId) =>
        referencedId === effect.effectActionDefinitionId ||
        kindKeyOf(referencedId) === kindKeyOf(effect.effectActionDefinitionId),
    );
}

/**
 * 選んだ効果のうち、除去の起点にするもの。同じ連動グループの親（または役割なし）も選ばれて
 * いる子は起点にせず、親の連動として「子を先に、親を最後に」除去する。親が上限で選ばれ
 * なければ、子は直接の解除対象のまま残る。
 */
function toRemovalSeeds(
  selected: readonly AppliedEffect[],
  targetUnitId: BattleUnitId,
): readonly LinkedGroupRemovalSeed[] {
  const cascadingKeys = new Set<string>();
  for (const { duration } of selected) {
    const groupKey = linkedGroupKeyOf(duration, targetUnitId);
    if (groupKey !== null && duration.definition.linkedEffectGroupRole !== "CHILD") {
      cascadingKeys.add(groupKey);
    }
  }
  return selected
    .filter(({ duration }) => {
      const groupKey = linkedGroupKeyOf(duration, targetUnitId);
      return !(
        duration.definition.linkedEffectGroupRole === "CHILD" &&
        groupKey !== null &&
        cascadingKeys.has(groupKey)
      );
    })
    .map(({ effectInstanceId }) => ({
      member: { kind: "EFFECT", effectInstanceId },
      holderUnitId: targetUnitId,
      reason: "REMOVED",
    }));
}

/**
 * マーカーの逓減（`decay.linkedEffects`）に伴う解除。`REMOVE_EFFECTS`と同じ規則で対象を
 * 選ぶが、逓減という1つの原因処理の続きなので、記録は直前のイベントへつなぎ、マーカーの
 * 減少は逓減と同じ`reductions`へ集計する。
 */
export function removeEffects(
  context: RemoveEffectsContext,
  units: readonly BattleUnit[],
  targetUnitId: BattleUnitId,
  criteria: EffectRemovalCriteria,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
  reductions?: MarkerReductionTally,
): RemoveEffectsResult {
  return driveCascadeSteps(
    context,
    removeSelectedEffectsSteps(
      context,
      units,
      targetUnitId,
      criteria,
      effectActions,
      parentEventId,
      {
        parenting: "CHAINED",
        onMarkerReduced: reductions?.add,
      },
    ),
  );
}

/**
 * R-EFF-02「解除」#1〜#5: `REMOVE_EFFECTS`の即時効果として、`targetUnitId`が保持する効果の
 * うち`criteria`に一致するものを解除する。失効ではなく能動的な解除のため`EffectRemoved`を
 * 発行し、連動するMarkerは`MarkerRemoved`で記録する。直接・連動とも`parentEventId`
 * （この操作の`EffectActionStarting`）を親にする。
 *
 * 1メンバーの除去ごとに`yield`する — R-EFF-09の「各インスタンスの失効イベントは次の
 * インスタンスへ進む前にPS/Memoryの即時連鎖へ渡す」を、評価経路を問わず満たすため。
 */
export function* removeEffectsSteps(
  context: RemoveEffectsContext,
  units: readonly BattleUnit[],
  targetUnitId: BattleUnitId,
  criteria: EffectRemovalCriteria,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
): Generator<LinkedGroupCascadeStep, RemoveEffectsResult, readonly BattleUnit[] | undefined> {
  const cascaded = new MarkerReductionTally(context, "REMOVED");
  const result = yield* removeSelectedEffectsSteps(
    context,
    units,
    targetUnitId,
    criteria,
    effectActions,
    parentEventId,
    {
      parenting: "OPERATION",
      onMarkerReduced: cascaded.add,
    },
  );
  return { ...result, units: yield* cascaded.settleSteps(result.units) };
}

function* removeSelectedEffectsSteps(
  context: RemoveEffectsContext,
  units: readonly BattleUnit[],
  targetUnitId: BattleUnitId,
  criteria: EffectRemovalCriteria,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
  options: GroupRemovalOptions,
): Generator<LinkedGroupCascadeStep, RemoveEffectsResult, readonly BattleUnit[] | undefined> {
  const selected = selectRemovableEffects(
    requireUnit(units, targetUnitId),
    criteria,
    effectActions,
  );
  if (selected.length === 0) {
    return { units, lastEventId: parentEventId, removedCount: 0 };
  }
  const removed = yield* removeGroupMembersSteps(
    context,
    units,
    planGroupRemovals(units, toRemovalSeeds(selected, targetUnitId)),
    effectActions,
    parentEventId,
    "EffectRemoved",
    options,
  );
  return { ...removed, removedCount: selected.length };
}
