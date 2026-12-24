import {
  planGroupRemovals,
  removeGroupMembersSteps,
  type LinkedGroupCascadeContext,
  type LinkedGroupCascadeStep,
  type LinkedGroupRemovalSeed,
  type RemovalRecordContext,
} from "./linked-group-cascade.js";
import { MarkerReductionTally, type MarkerReduction } from "./marker-reduction-tally.js";
import { requireUnit, type BattleUnit } from "../model/battle-unit.js";
import { toMarkerSnapshot } from "../events/state-delta.js";
import type {
  BattleDomainEvent,
  MarkerRemovalReason,
  MarkerRemovalSummary,
} from "../events/domain-event.js";
import { changeMarkers, markerTotalChange } from "../model/marker-holdings.js";
import type { MarkerDurationChange, MarkerStackDecayChange } from "../model/marker-duration.js";
import type { MarkerState } from "../model/marker-state.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { EffectActionDefinitionId, MarkerId } from "../../catalog/definitions/catalog-ids.js";
import type { DomainEventId, MarkerInstanceId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";

export type RemoveMarkersContext = LinkedGroupCascadeContext;

/**
 * `duration-expiry-service.ts`の`emitEffectDurationReducedEvents`と同じ役割の
 * `MarkerState`版だが、`MarkerState`は専用の減算イベントを持たず`MarkerUpdated`
 * （`policy`省略）へ統合する（`domain-event.ts`の`MarkerUpdated`コメント参照）。
 */
export function emitMarkerDurationChangedEvents(
  context: RemovalRecordContext,
  units: readonly BattleUnit[],
  changes: readonly MarkerDurationChange[],
  parentEventId: DomainEventId,
): DomainEventId {
  let lastEventId = parentEventId;
  for (const change of changes) {
    const holder = requireUnit(units, change.battleUnitId);
    const marker = holder.markers.grants.find(
      (candidate) => candidate.markerInstanceId === change.markerInstanceId,
    )!;
    const updated = context.recorder.record({
      eventType: "MarkerUpdated",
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
        markerInstanceId: change.markerInstanceId,
        markerId: marker.markerId,
        targetUnitId: marker.targetUnitId,
        ...(marker.sourceUnitId !== undefined ? { sourceUnitId: marker.sourceUnitId } : {}),
        ...(marker.sourceSide !== undefined ? { sourceSide: marker.sourceSide } : {}),
        stackBefore: marker.stackCount,
        stackAfter: marker.stackCount,
        ...markerTotalChange(holder.markers, holder.markers, marker.markerId),
        linkedEffectGroupId: marker.duration.definition.linkedEffectGroupId,
        durationUnit: change.unit,
        remainingBefore: change.before,
        remainingAfter: change.after,
      },
      stateDelta: {
        units: {
          [change.battleUnitId]: {
            markers: {
              [change.markerInstanceId]: {
                before: {
                  ...toMarkerSnapshot(marker),
                  duration: { unit: change.unit, remaining: change.before },
                },
                after: toMarkerSnapshot(marker),
              },
            },
          },
        },
      },
    });
    lastEventId = updated.eventId;
  }
  return lastEventId;
}

/**
 * スタック数だけが減った付与分（逓減・`REMOVE_MARKER`の部分減算）を`MarkerUpdated`として
 * 記録する。付与の再適用でも期間の減算でもないため、`policy`と残り回数は持たない。
 */
export function recordMarkerStackReduced(
  context: RemovalRecordContext,
  { battleUnitId, before, after, total }: MarkerStackDecayChange,
  parentEventId: DomainEventId,
): BattleDomainEvent {
  return context.recorder.record({
    eventType: "MarkerUpdated",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
    resolutionScopeId: context.resolutionScopeId,
    parentEventId,
    rootEventId: context.rootEventId,
    sourceUnitId: battleUnitId,
    targetUnitIds: [battleUnitId],
    payload: {
      markerInstanceId: after.markerInstanceId,
      markerId: after.markerId,
      targetUnitId: after.targetUnitId,
      ...(after.sourceUnitId !== undefined ? { sourceUnitId: after.sourceUnitId } : {}),
      ...(after.sourceSide !== undefined ? { sourceSide: after.sourceSide } : {}),
      stackBefore: before.stackCount,
      stackAfter: after.stackCount,
      ...total,
      linkedEffectGroupId: after.duration.definition.linkedEffectGroupId,
    },
    stateDelta: {
      units: {
        [battleUnitId]: {
          markers: {
            [after.markerInstanceId]: {
              before: toMarkerSnapshot(before),
              after: toMarkerSnapshot(after),
            },
          },
        },
      },
    },
  });
}

/** `duration-expiry-service.ts`の`ExpirationSeedReason`と同じ役割のMarker版。 */
export type MarkerRemovalSeedReason = Exclude<
  MarkerRemovalReason,
  "LINKED_GROUP_CASCADE" | "CONSUMPTION" | "EXPIRATION_CONDITION" | "SOURCE_FORMATION_ENDED"
>;

export interface MarkerRemovalSeed {
  readonly battleUnitId: BattleUnitId;
  readonly markerInstanceId: MarkerInstanceId;
  readonly reason: MarkerRemovalSeedReason;
}

export interface RemoveMarkersResult {
  readonly units: readonly BattleUnit[];
  readonly lastEventId: DomainEventId;
}

/**
 * R-EFF-10「Markerが0スタックになった場合は解除」/R-EFF-09: `seeds`（時間制限・逓減・
 * 付与者の戦闘不能などで失効が確定したMarker）と、その連動グループのメンバーを
 * `MarkerRemoved`／`EffectExpired`を発行しながら除去する。連動は`MarkerState`同士に
 * 閉じず、同じグループの`AppliedEffect`も巻き込む。その除去はCombatStat再計算を伴うため
 * `effectActions`を要求する。
 *
 * `reductions`には、同じ原因処理が別の呼び出しでも減らす場合に共有の集計を渡す。
 * 省略時はこの呼び出しだけを1つの原因処理として集計する。
 */
export function removeMarkers(
  context: RemoveMarkersContext,
  units: readonly BattleUnit[],
  seeds: readonly MarkerRemovalSeed[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
  reductions?: MarkerReductionTally,
): RemoveMarkersResult {
  return driveStepsWithCallback(
    context,
    removeMarkersSteps(context, units, seeds, effectActions, parentEventId, reductions),
  );
}

function toRemovalSeed(seed: MarkerRemovalSeed): LinkedGroupRemovalSeed {
  return {
    member: { kind: "MARKER", markerInstanceId: seed.markerInstanceId },
    holderUnitId: seed.battleUnitId,
    reason: seed.reason,
  };
}

/**
 * `removeMarkers`を1メンバーの除去ごとに`yield`するgeneratorとして返す。
 *
 * `onFactEventForPassiveChain`を使えない呼び出し側（PS/Memory自身の発動処理 — 進行中の
 * 連鎖の保留フレームへ参加する必要がある）が、R-EFF-09の「各インスタンスの失効イベントは
 * 次のインスタンスへ進む前にPS/Memoryの即時連鎖へ渡す」契約を満たすために必要になる。
 * 呼び出し側は各yieldの直後にそのステップのイベントを解決し、`.next(updatedUnits)`で
 * 連鎖による外部変化を次のステップへ注入する。
 */
export function* removeMarkersSteps(
  context: RemoveMarkersContext,
  units: readonly BattleUnit[],
  seeds: readonly MarkerRemovalSeed[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
  reductions?: MarkerReductionTally,
): Generator<LinkedGroupCascadeStep, RemoveMarkersResult, readonly BattleUnit[] | undefined> {
  const [first] = seeds;
  if (first === undefined) {
    return { units, lastEventId: parentEventId };
  }
  const tally = reductions ?? new MarkerReductionTally(context, first.reason);
  const removed = yield* removeGroupMembersSteps(
    context,
    units,
    planGroupRemovals(units, seeds.map(toRemovalSeed)),
    effectActions,
    parentEventId,
    "EffectExpired",
    { onMarkerReduced: tally.add },
  );
  return reductions === undefined
    ? { ...removed, units: yield* tally.settleSteps(removed.units) }
    : removed;
}

export interface ReduceMarkerStackResult {
  readonly units: readonly BattleUnit[];
  readonly lastEventId: DomainEventId;
  /** 解除する付与分を選べた場合`true`（対象Markerを所持していなければ`false`）。 */
  readonly changed: boolean;
  /** 完了イベントへ載せる、この操作の集計。 */
  readonly summary: MarkerRemovalSummary;
}

/** 開始前の盤面と完了時の盤面から、1回の`REMOVE_MARKER`の集計を作る。 */
function summarizeMarkerRemoval(
  before: BattleUnit,
  after: BattleUnit,
  markerId: MarkerId,
  removedStackCount: number,
): MarkerRemovalSummary {
  return {
    markerId,
    ...markerTotalChange(before.markers, after.markers, markerId),
    removedStackCount,
  };
}

/** 解除処理へ入らずに見送った`REMOVE_MARKER`（対象の戦闘不能・未所持）の集計。 */
export function skippedMarkerRemoval(target: BattleUnit, markerId: MarkerId): MarkerRemovalSummary {
  return summarizeMarkerRemoval(target, target, markerId, 0);
}

/**
 * `REMOVE_EFFECTS_COUNT_LIMIT`: `reduceMarkerStackSteps`を
 * `context.onFactEventForPassiveChain`（あれば）で同期的に駆動する。
 */
export function reduceMarkerStack(
  context: RemoveMarkersContext,
  units: readonly BattleUnit[],
  targetUnitId: BattleUnitId,
  markerId: MarkerId,
  count: number,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
): ReduceMarkerStackResult {
  return driveStepsWithCallback(
    context,
    reduceMarkerStackSteps(
      context,
      units,
      targetUnitId,
      markerId,
      count,
      effectActions,
      parentEventId,
    ),
  );
}

function driveStepsWithCallback<Result>(
  context: RemoveMarkersContext,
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

/** 操作の開始時に固定した、1つの付与分から減らす予定。 */
interface PlannedGrantReduction {
  readonly markerInstanceId: MarkerInstanceId;
  readonly amount: number;
  readonly exhausts: boolean;
}

/**
 * 付与の古い順に`count`スタックぶんを割り当てる（省略時は全付与分）。逓減で0になった
 * 付与分は、逓減した側が原因を添えて除去するのを待っているため選ばない。
 */
function planGrantReductions(
  target: BattleUnit,
  markerId: MarkerId,
  count = Infinity,
): readonly PlannedGrantReduction[] {
  const planned: PlannedGrantReduction[] = [];
  let remaining = count;
  for (const grant of target.markers.grants) {
    if (remaining <= 0) {
      break;
    }
    if (grant.markerId !== markerId || grant.stackCount <= 0) {
      continue;
    }
    const amount = Math.min(grant.stackCount, remaining);
    planned.push({
      markerInstanceId: grant.markerInstanceId,
      amount,
      exhausts: amount === grant.stackCount,
    });
    remaining -= amount;
  }
  return planned;
}

/**
 * R-EFF-10: `count`を持たない`REMOVE_MARKER`。対象が保持する同じ`markerId`の付与分を
 * すべて除去する。対象Markerを所持しない場合はno-op。
 */
export function removeAllMarkerGrantsSteps(
  context: RemoveMarkersContext,
  units: readonly BattleUnit[],
  targetUnitId: BattleUnitId,
  markerId: MarkerId,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
): Generator<LinkedGroupCascadeStep, ReduceMarkerStackResult, readonly BattleUnit[] | undefined> {
  return reduceMarkerStackSteps(
    context,
    units,
    targetUnitId,
    markerId,
    undefined,
    effectActions,
    parentEventId,
  );
}

/**
 * `REMOVE_MARKER` 1回ぶんの解除。対象の付与分と予定数を開始時に固定し、使い切る付与分を
 * 1つの除去バッチとして除去（`MarkerRemoved`、その付与分の連動グループへR-EFF-09の連動）、
 * 途中で尽きる最後の付与分だけを部分減算する。途中で反応したPSが予定の付与分を消しても、
 * その分を残りや新しい付与分へ振り替えない。
 *
 * 除去・減算は1件ずつ`yield`する。個別の記録はすべて`parentEventId`（この操作の
 * `EffectActionStarting`）を直接の親にする。
 */
export function* reduceMarkerStackSteps(
  context: RemoveMarkersContext,
  units: readonly BattleUnit[],
  targetUnitId: BattleUnitId,
  markerId: MarkerId,
  count: number | undefined,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
): Generator<LinkedGroupCascadeStep, ReduceMarkerStackResult, readonly BattleUnit[] | undefined> {
  const before = requireUnit(units, targetUnitId);
  const planned = planGrantReductions(before, markerId, count);
  if (planned.length === 0) {
    return {
      units,
      lastEventId: parentEventId,
      changed: false,
      summary: skippedMarkerRemoval(before, markerId),
    };
  }

  let removedStackCount = 0;
  const cascaded = new MarkerReductionTally(context, "REMOVED");
  const onMarkerReduced = (reduction: MarkerReduction): void => {
    if (reduction.battleUnitId === targetUnitId && reduction.markerId === markerId) {
      removedStackCount += reduction.removedStackCount;
    } else {
      cascaded.add(reduction);
    }
  };
  let working = units;
  let lastEventId = parentEventId;
  function* removeGrants(
    grants: readonly PlannedGrantReduction[],
  ): Generator<LinkedGroupCascadeStep, void, readonly BattleUnit[] | undefined> {
    const seeds = grants.map(({ markerInstanceId }) =>
      toRemovalSeed({ battleUnitId: targetUnitId, markerInstanceId, reason: "REMOVED" }),
    );
    const removed = yield* removeGroupMembersSteps(
      context,
      working,
      planGroupRemovals(working, seeds),
      effectActions,
      parentEventId,
      "EffectExpired",
      { parenting: "OPERATION", onMarkerReduced },
    );
    working = removed.units;
    // 何も除去しなかったときに限り`parentEventId`が返る。先行する除去の記録は保つ。
    lastEventId = removed.lastEventId === parentEventId ? lastEventId : removed.lastEventId;
  }

  yield* removeGrants(planned.filter(({ exhausts }) => exhausts));

  const partial = planned.find(({ exhausts }) => !exhausts);
  const held = requireUnit(working, targetUnitId).markers;
  const grant =
    partial && held.grants.find((marker) => marker.markerInstanceId === partial.markerInstanceId);
  // 0の付与分は、減らした側が原因を添えて除去するのを待っている。
  if (partial !== undefined && grant !== undefined && grant.stackCount > 0) {
    if (grant.stackCount <= partial.amount) {
      yield* removeGrants([partial]);
    } else {
      const next: MarkerState = { ...grant, stackCount: grant.stackCount - partial.amount };
      const markers = changeMarkers(held, { updated: [next] });
      working = working.map((unit) =>
        unit.battleUnitId === targetUnitId ? { ...unit, markers } : unit,
      );
      const updated = recordMarkerStackReduced(
        context,
        {
          battleUnitId: targetUnitId,
          before: grant,
          after: next,
          total: markerTotalChange(held, markers, markerId),
        },
        parentEventId,
      );
      removedStackCount += partial.amount;
      lastEventId = updated.eventId;
      working = (yield { events: [updated], units: working }) ?? working;
    }
  }

  working = yield* cascaded.settleSteps(working);
  return {
    units: working,
    lastEventId,
    changed: true,
    summary: summarizeMarkerRemoval(
      before,
      requireUnit(working, targetUnitId),
      markerId,
      removedStackCount,
    ),
  };
}
