import { effectCategoriesOf } from "./effect-category-classifier.js";
import { selectEffectiveInstances } from "../model/effective-effect-selector.js";
import { requireUnit, type BattleUnit } from "../model/battle-unit.js";
import { toEffectSnapshot } from "../events/state-delta.js";
import type { AppliedEffect, EffectImmunityState } from "../model/applied-effect.js";
import type { EventRecorder } from "../events/event-recorder.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { EffectImmunityCategory } from "../../catalog/definitions/catalog-enums.js";
import type {
  ContinuousDamageKind,
  StatusKind,
} from "../../catalog/definitions/effect-action-payload.js";
import type {
  ActionId,
  DomainEventId,
  ResolutionScopeId,
  SkillUseId,
} from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { Side } from "../../shared/side.js";

/**
 * R-EFF-03（M7-001B、Issue #243）: これから付与しようとしている効果の候補。
 * まだ`AppliedEffect`として存在しないため、`grantEffect`/`applyMarker`へ渡す
 * 直前の値（`magnitude`/`statusKind`）と、`SPECIFIC_EFFECT`一致判定に使う
 * `effectActionDefinitionId`だけを持つ。
 */
export interface ImmunityBlockCandidate {
  readonly effectActionDefinitionId: EffectActionDefinitionId;
  readonly magnitude: number;
  readonly statusKind?: StatusKind;
}

/** 付与を防ぐ免疫と、防がれる付与の分類。拒否の記録は判定と同じ値をそのまま使う。 */
export interface ImmunityBlock {
  readonly blockingEffect: AppliedEffect;
  readonly effectActionDefinitionId: EffectActionDefinitionId;
  readonly effectKind: EffectActionDefinition["kind"];
  /** どのカテゴリにも属さない効果（効果量0の能力値補正など）では空になる。 */
  readonly categories: readonly EffectImmunityCategory[];
  readonly statusKind?: StatusKind;
  readonly continuousDamageKind?: ContinuousDamageKind;
}

/**
 * `category`単独が候補をブロックするかどうかを判定する。`immunity.statusKinds`
 * が指定されている場合（`categories`が`STATUS`を含むことが前提、Catalog
 * factoryが強制する）、候補が状態異常（`isStatusAilment`、R-STS-01により
 * `STATUS`と`DEBUFF`の両方に分類される）であれば、一致したカテゴリが`STATUS`
 * 自身か`DEBUFF`かに関わらず`statusKinds`一覧で絞り込む — `DEBUFF`側の一致を
 * 経由した迂回を防ぐ。候補が状態異常でない
 * （通常のstat debuff等）場合は`DEBUFF`が無条件でブロックする（従来の粒度）。
 */
function categoryBlocks(
  category: EffectImmunityCategory,
  immunity: EffectImmunityState,
  candidate: ImmunityBlockCandidate,
  candidateIsStatusAilment: boolean,
  definition: EffectActionDefinition,
): boolean {
  // R-EFF-03: `statKinds`は`BUFF`/`DEBUFF`での一致だけを、対象ステータスを変える
  // `APPLY_STAT_MOD`へ絞り込む。状態異常が兼ねる`DEBUFF`経由でも素通りさせない —
  // 状態異常を拒否したい場合は`STATUS`カテゴリで宣言する（そちらは絞り込まない）。
  if ((category === "BUFF" || category === "DEBUFF") && immunity.statKinds !== undefined) {
    return (
      definition.kind === "APPLY_STAT_MOD" && immunity.statKinds.includes(definition.payload.stat)
    );
  }
  const isAilmentClassifiedCategory =
    category === "STATUS" || (category === "DEBUFF" && candidateIsStatusAilment);
  if (isAilmentClassifiedCategory && immunity.statusKinds !== undefined) {
    return (
      candidate.statusKind !== undefined && immunity.statusKinds.includes(candidate.statusKind)
    );
  }
  return true;
}

/**
 * R-EFF-03「無効効果が有効な間は、対象カテゴリの新規付与を拒否する」:
 * `target`が保持する`AppliedEffect`のうち、`candidate`の新規付与を拒否する
 * 有効な`EFFECT_IMMUNITY`由来インスタンスを1件返す（複数一致する場合は
 * 付与順で最初に見つかったもの、`appliedEffects`配列順）。`maxBlocks`に
 * 達した免疫はもう拒否しない（`duration`自体の失効・解除とは独立）。
 *
 * `SPECIFIC_EFFECT`は定義IDの完全一致で判定し、同じ`kindKey`の別定義は防がない
 * （同種の効果にも及ぶ`REMOVE_EFFECTS`とは異なる）。
 *
 * 大半の付与は免疫と照合せずに終わるため、分類は初めて必要になった時に1回だけ求める。
 */
export function findBlockingImmunity(
  target: Pick<BattleUnit, "appliedEffects">,
  candidate: ImmunityBlockCandidate,
  definition: EffectActionDefinition,
): ImmunityBlock | undefined {
  let classified: readonly EffectImmunityCategory[] | undefined;
  const candidateCategories = (): readonly EffectImmunityCategory[] =>
    (classified ??= effectCategoriesOf(candidate, definition));
  const blockingEffect = target.appliedEffects.find((effect) => {
    const immunity = effect.immunity;
    if (immunity === undefined) {
      return false;
    }
    if (immunity.maxBlocks !== null && immunity.blockedCount >= immunity.maxBlocks) {
      return false;
    }
    if (
      immunity.categories.includes("SPECIFIC_EFFECT") &&
      immunity.effectActionDefinitionIds?.includes(candidate.effectActionDefinitionId) === true
    ) {
      return true;
    }
    return immunity.categories.some(
      (category) =>
        category !== "SPECIFIC_EFFECT" &&
        candidateCategories().includes(category) &&
        categoryBlocks(
          category,
          immunity,
          candidate,
          candidateCategories().includes("STATUS"),
          definition,
        ),
    );
  });
  if (blockingEffect === undefined) {
    return undefined;
  }
  return {
    blockingEffect,
    effectActionDefinitionId: candidate.effectActionDefinitionId,
    effectKind: definition.kind,
    categories: candidateCategories(),
    ...(candidate.statusKind !== undefined ? { statusKind: candidate.statusKind } : {}),
    ...(definition.kind === "APPLY_CONTINUOUS_DAMAGE"
      ? { continuousDamageKind: definition.payload.continuousDamageKind }
      : {}),
  };
}

/** 免疫が実際に1件ブロックした後、そのインスタンスの`blockedCount`を1増やす。 */
export function incrementImmunityBlockedCount(effect: AppliedEffect): AppliedEffect {
  if (effect.immunity === undefined) {
    return effect;
  }
  return {
    ...effect,
    immunity: { ...effect.immunity, blockedCount: effect.immunity.blockedCount + 1 },
  };
}

export interface RejectEffectApplicationContext {
  readonly recorder: EventRecorder;
  readonly turnNumber: number;
  readonly cycleNumber: number;
  readonly actionId?: ActionId;
  readonly skillUseId?: SkillUseId;
  readonly resolutionScopeId: ResolutionScopeId;
  readonly rootEventId: DomainEventId;
}

export interface RejectEffectApplicationRequest {
  /** R-MEM-04（Issue #179）: Memory由来の付与では`sourceSide`へ置き換わる（`GrantEffectRequest`と同じ規約）。 */
  readonly sourceUnitId?: BattleUnitId;
  readonly sourceSide?: Side;
  readonly targetUnitId: BattleUnitId;
  readonly block: ImmunityBlock;
}

export interface RejectEffectApplicationResult {
  readonly units: readonly BattleUnit[];
  readonly lastEventId: DomainEventId;
}

/**
 * R-EFF-03「付与拒否もドメインイベントとして記録できるものとする」:
 * `findBlockingImmunity`が見つけた免疫インスタンスの`blockedCount`を1増やし、
 * `EffectApplicationRejected`を発行する。実際に新しい`AppliedEffect`は作らない
 * （`EffectApplied`は発行しない）ため、`grantEffect`とは異なりCombatStat再計算も
 * 行わない（`blockedCount`はどのCombatStatにも影響しない）。
 */
export function rejectEffectApplication(
  context: RejectEffectApplicationContext,
  units: readonly BattleUnit[],
  request: RejectEffectApplicationRequest,
  parentEventId: DomainEventId,
): RejectEffectApplicationResult {
  const target = requireUnit(units, request.targetUnitId);
  const { blockingEffect: before, statusKind, continuousDamageKind } = request.block;
  const after = incrementImmunityBlockedCount(before);
  const isEffective = selectEffectiveInstances(target.appliedEffects).has(before.effectInstanceId);

  const nextUnits = units.map((unit) =>
    unit.battleUnitId === request.targetUnitId
      ? {
          ...unit,
          appliedEffects: unit.appliedEffects.map((effect) =>
            effect.effectInstanceId === before.effectInstanceId ? after : effect,
          ),
        }
      : unit,
  );

  const rejected = context.recorder.record({
    eventType: "EffectApplicationRejected",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
    resolutionScopeId: context.resolutionScopeId,
    parentEventId,
    rootEventId: context.rootEventId,
    ...(request.sourceUnitId !== undefined ? { sourceUnitId: request.sourceUnitId } : {}),
    ...(request.sourceSide !== undefined ? { sourceSide: request.sourceSide } : {}),
    targetUnitIds: [request.targetUnitId],
    payload: {
      battleUnitId: request.targetUnitId,
      effectActionDefinitionId: request.block.effectActionDefinitionId,
      effectKind: request.block.effectKind,
      categories: request.block.categories,
      ...(request.sourceUnitId !== undefined ? { sourceUnitId: request.sourceUnitId } : {}),
      ...(request.sourceSide !== undefined ? { sourceSide: request.sourceSide } : {}),
      blockingEffectInstanceId: before.effectInstanceId,
      reason: "IMMUNITY",
      ...(statusKind !== undefined ? { statusKind } : {}),
      ...(continuousDamageKind !== undefined ? { continuousDamageKind } : {}),
    },
    stateDelta: {
      units: {
        [request.targetUnitId]: {
          effects: {
            [before.effectInstanceId]: {
              before: toEffectSnapshot(before, isEffective),
              after: toEffectSnapshot(after, isEffective),
            },
          },
        },
      },
    },
  });

  return { units: nextUnits, lastEventId: rejected.eventId };
}
