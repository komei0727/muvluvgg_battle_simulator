import {
  planGroupRemovals,
  removeGroupMembersSteps,
  type LinkedGroupCascadeContext,
  type LinkedGroupCascadeStep,
  type RemovalRecordContext,
} from "./linked-group-cascade.js";
import { MarkerReductionTally } from "./marker-reduction-tally.js";
import { selectEffectiveInstances } from "../model/effective-effect-selector.js";
import { requireUnit, type BattleUnit } from "../model/battle-unit.js";
import { toEffectSnapshot } from "../events/state-delta.js";
import type { EffectExpirationReason } from "../events/domain-event.js";
import {
  decrementGrantingSkillUseDurations,
  type ConsumptionChange,
  type DecrementEffectDurationsResult,
  type EffectDurationChange,
} from "../model/applied-effect-duration.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { DomainEventId, EffectInstanceId, SkillUseId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";

export type ExpireEffectsContext = LinkedGroupCascadeContext;

/**
 * R-EFF-04/06/07/08: 効果インスタンスが自身の時間制限・消費・特殊失効条件に
 * よって直接失効した契機。R-EFF-09のcascadeで巻き込まれる子効果自身の理由
 * (`LINKED_GROUP_CASCADE`)はこの型に呼び出し側が含めない — `expireEffects`が
 * cascade分を自動導出する。付与した編成の終了による解除（`SOURCE_FORMATION_ENDED`）も
 * 含めない — 観測専用であり、マーカー減少の通知を作らない（`formation-end-resolver.ts`）。
 */
export type ExpirationSeedReason = Exclude<
  EffectExpirationReason,
  "LINKED_GROUP_CASCADE" | "SOURCE_FORMATION_ENDED"
>;

export interface ExpirationSeed {
  readonly battleUnitId: BattleUnitId;
  readonly effectInstanceId: EffectInstanceId;
  readonly reason: ExpirationSeedReason;
}

export interface ExpireEffectsResult {
  readonly units: readonly BattleUnit[];
  readonly lastEventId: DomainEventId;
}

/**
 * R-EFF-04/06: `decrementActionEffectDurations`/`decrementTurnEffectDurations`が
 * 返した`changes`（0になる減算も含む）ごとに`EffectDurationReduced`を発行する
 * （`CooldownReduced`と同じ「減算そのものを独立Reducer復元可能にする」役割）。
 * `units`は減算適用後の状態を渡す — 各インスタンスの`isEffective`（R-EFF-05）は
 * 純粋な残り回数の減算では変化しないため、現在の状態から1回だけ導出し、
 * `before`スナップショットは`duration.remaining`だけを`change.before`へ
 * 差し替えて構築する。`changes`が空の場合は`parentEventId`をそのまま返す。
 */
export function emitEffectDurationReducedEvents(
  context: RemovalRecordContext,
  units: readonly BattleUnit[],
  changes: readonly EffectDurationChange[],
  parentEventId: DomainEventId,
): DomainEventId {
  let lastEventId = parentEventId;
  for (const change of changes) {
    const holder = requireUnit(units, change.battleUnitId);
    const targetEffect = holder.appliedEffects.find(
      (effect) => effect.effectInstanceId === change.effectInstanceId,
    )!;
    const isEffective = selectEffectiveInstances(
      holder.appliedEffects.map((effect) => ({
        effectInstanceId: effect.effectInstanceId,
        kindKey: effect.kindKey,
        duplicate: effect.duplicate,
        magnitude: effect.magnitude,
      })),
    ).has(change.effectInstanceId);
    const afterSnapshot = toEffectSnapshot(targetEffect, isEffective);

    const reduced = context.recorder.record({
      eventType: "EffectDurationReduced",
      category: "FACT",
      turnNumber: context.turnNumber,
      cycleNumber: context.cycleNumber,
      ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
      ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
      resolutionScopeId: context.resolutionScopeId,
      parentEventId: lastEventId,
      rootEventId: context.rootEventId,
      sourceUnitId: change.battleUnitId,
      targetUnitIds: [change.battleUnitId],
      payload: {
        effectInstanceId: change.effectInstanceId,
        battleUnitId: change.battleUnitId,
        unit: change.unit,
        before: change.before,
        after: change.after,
      },
      stateDelta: {
        units: {
          [change.battleUnitId]: {
            effects: {
              [change.effectInstanceId]: {
                before: {
                  ...afterSnapshot,
                  duration: { ...afterSnapshot.duration!, remaining: change.before },
                },
                after: afterSnapshot,
              },
            },
          },
        },
      },
    });
    lastEventId = reduced.eventId;
  }
  return lastEventId;
}

/**
 * R-EFF-07: `consumeEffectDurations`が返した`changes`（0になる消費も含む）
 * ごとに`EffectConsumptionChanged`を発行する。`emitEffectDurationReducedEvents`
 * と同じ形 — `isEffective`は消費では変化しないため現在の状態から1回だけ導出し、
 * `before`スナップショットは`consumptionRemaining`だけを`change.before`へ
 * 差し替えて構築する。`changes`が空の場合は`parentEventId`をそのまま返す。
 */
export function emitEffectConsumptionChangedEvents(
  context: RemovalRecordContext,
  units: readonly BattleUnit[],
  changes: readonly ConsumptionChange[],
  parentEventId: DomainEventId,
): DomainEventId {
  let lastEventId = parentEventId;
  for (const change of changes) {
    const holder = requireUnit(units, change.battleUnitId);
    const targetEffect = holder.appliedEffects.find(
      (effect) => effect.effectInstanceId === change.effectInstanceId,
    )!;
    const isEffective = selectEffectiveInstances(
      holder.appliedEffects.map((effect) => ({
        effectInstanceId: effect.effectInstanceId,
        kindKey: effect.kindKey,
        duplicate: effect.duplicate,
        magnitude: effect.magnitude,
      })),
    ).has(change.effectInstanceId);
    const afterSnapshot = toEffectSnapshot(targetEffect, isEffective);

    const changed = context.recorder.record({
      eventType: "EffectConsumptionChanged",
      category: "FACT",
      turnNumber: context.turnNumber,
      cycleNumber: context.cycleNumber,
      ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
      ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
      resolutionScopeId: context.resolutionScopeId,
      parentEventId: lastEventId,
      rootEventId: context.rootEventId,
      sourceUnitId: change.battleUnitId,
      targetUnitIds: [change.battleUnitId],
      payload: {
        effectInstanceId: change.effectInstanceId,
        battleUnitId: change.battleUnitId,
        kind: change.kind,
        before: change.before,
        after: change.after,
      },
      stateDelta: {
        units: {
          [change.battleUnitId]: {
            effects: {
              [change.effectInstanceId]: {
                before: { ...afterSnapshot, consumptionRemaining: change.before },
                after: afterSnapshot,
              },
            },
          },
        },
      },
    });
    lastEventId = changed.eventId;
  }
  return lastEventId;
}

/**
 * `08_ドメインイベント.md`「EffectExpiredの順序」/R-EFF-09: 呼び出し側が直接失効を確定
 * させた`seeds`（時間制限・消費・特殊失効など）と、その連動グループのメンバー
 * （`MarkerState`を含む）を、1件ずつ`EffectExpired`／`MarkerRemoved`を発行しながら除去する。
 * 連動の有無は失効理由から推測せず、Catalogが明示する`linkedEffectGroupRole`で決まる
 * （消費で失効する親が子を巻き込む定義と、消費で子だけが失効する定義の両方があるため）。
 *
 * `reductions`には、同じ原因処理が別の呼び出しでもマーカーを減らす場合に共有の集計を渡す。
 * 省略時はこの呼び出しだけを1つの原因処理として集計する。
 */
export function* expireEffectsSteps(
  context: ExpireEffectsContext,
  units: readonly BattleUnit[],
  seeds: readonly ExpirationSeed[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
  reductions?: MarkerReductionTally,
): Generator<LinkedGroupCascadeStep, ExpireEffectsResult, readonly BattleUnit[] | undefined> {
  const [first] = seeds;
  if (first === undefined) {
    return { units, lastEventId: parentEventId };
  }
  const tally = reductions ?? new MarkerReductionTally(context, first.reason);
  const removed = yield* removeGroupMembersSteps(
    context,
    units,
    planGroupRemovals(
      units,
      seeds.map(({ battleUnitId, effectInstanceId, reason }) => ({
        member: { kind: "EFFECT", effectInstanceId },
        holderUnitId: battleUnitId,
        reason,
      })),
    ),
    effectActions,
    parentEventId,
    "EffectExpired",
    { onMarkerReduced: tally.add },
  );
  return reductions === undefined
    ? { ...removed, units: yield* tally.settleSteps(removed.units) }
    : removed;
}

/**
 * `expireEffectsSteps`をステップ`yield`を使わずに完了まで駆動する薄いwrapper
 * （`freeze-removal-service.ts`の`removeFreezeEffect`と同じ形）。ステップごとの
 * PS/Memory通知は`context.onFactEventForPassiveChain`が担う。
 */
export function expireEffects(
  context: ExpireEffectsContext,
  units: readonly BattleUnit[],
  seeds: readonly ExpirationSeed[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
  reductions?: MarkerReductionTally,
): ExpireEffectsResult {
  return driveCascadeSteps(
    context,
    expireEffectsSteps(context, units, seeds, effectActions, parentEventId, reductions),
  );
}

/**
 * 期間イベントのステップを最後まで駆動する。1ステップ（1インスタンスの失効とCombatStat
 * 再計算、または減算イベント列）ごとに、次へ進む前に`onFactEventForPassiveChain`へ通知する。
 * callbackが無い呼び出し側は、記録されたイベント列を自分でまとめて扱う。
 */
export function driveCascadeSteps<Result>(
  context: ExpireEffectsContext,
  steps: Generator<LinkedGroupCascadeStep, Result, readonly BattleUnit[] | undefined>,
): Result {
  let step = steps.next();
  while (!step.done) {
    let currentUnits = step.value.units;
    if (context.onFactEventForPassiveChain !== undefined) {
      for (const event of step.value.events) {
        currentUnits = context.onFactEventForPassiveChain(event, currentUnits);
      }
    }
    step = steps.next(currentUnits);
  }
  return step.value;
}

/**
 * 付与した期間そのものの終了（`timeLimit.countGrantSkillUse`／行動外の
 * `countGrantAction`）で求めた減算`decrement`を確定させるステップ列。まず
 * `EffectDurationReduced`をまとめて1ステップとして返し、続いて0になったものを1件ずつ
 * 失効させる（`expireEffectsSteps`）。減算が無ければ何も発行しない。
 */
export function* settleGrantScopeDecrementSteps(
  context: ExpireEffectsContext,
  units: readonly BattleUnit[],
  decrement: DecrementEffectDurationsResult,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
): Generator<LinkedGroupCascadeStep, ExpireEffectsResult, readonly BattleUnit[] | undefined> {
  if (decrement.changes.length === 0) {
    return { units, lastEventId: parentEventId };
  }
  const reducedEventsStart = context.recorder.getNotifications().length;
  const lastEventId = emitEffectDurationReducedEvents(
    context,
    decrement.units,
    decrement.changes,
    parentEventId,
  );
  const injected = yield {
    events: context.recorder.getNotifications().slice(reducedEventsStart),
    units: decrement.units,
  };
  const working = injected ?? decrement.units;
  const seeds: ExpirationSeed[] = decrement.changes
    .filter((change) => change.after === 0)
    .map((change) => ({
      battleUnitId: change.battleUnitId,
      effectInstanceId: change.effectInstanceId,
      reason: "TIME_LIMIT",
    }));
  return yield* expireEffectsSteps(context, working, seeds, effectActions, lastEventId);
}

/** `settleGrantScopeDecrementSteps`を`onFactEventForPassiveChain`（あれば）で駆動する。 */
export function settleGrantScopeDecrement(
  context: ExpireEffectsContext,
  units: readonly BattleUnit[],
  decrement: DecrementEffectDurationsResult,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
): ExpireEffectsResult {
  return driveCascadeSteps(
    context,
    settleGrantScopeDecrementSteps(context, units, decrement, effectActions, parentEventId),
  );
}

/**
 * `timeLimit.countGrantSkillUse`: スキル使用`endingSkillUseId`の効果処理の末尾、完了イベントの
 * 発行前に、その使用で付与した「このスキル中のみ」の効果を減算し、0になったものを失効させる。
 * ステップごとの通知を呼び出し側のdriverへ委ねる経路（PS連鎖の内部）は
 * `settleGrantScopeDecrementSteps`と`decrementGrantingSkillUseDurations`を直接使う。
 */
export function endGrantingSkillUseDurations(
  context: ExpireEffectsContext,
  units: readonly BattleUnit[],
  endingSkillUseId: SkillUseId,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
): ExpireEffectsResult {
  return settleGrantScopeDecrement(
    context,
    units,
    decrementGrantingSkillUseDurations(units, endingSkillUseId),
    effectActions,
    parentEventId,
  );
}
