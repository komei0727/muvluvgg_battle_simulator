import { findEffectsMatchingExpirationCondition } from "./effect-expiration-condition-service.js";
import {
  findEffectsRemovedOnSourceDefeat,
  findMarkersRemovedOnSourceDefeat,
} from "./marker-source-defeat-service.js";
import {
  expireEffects,
  expireEffectsSteps,
  type ExpirationSeed,
} from "../effects/duration-expiry-service.js";
import type { LinkedGroupCascadeStep } from "../effects/linked-group-cascade.js";
import { removeMarkersSteps } from "../effects/marker-removal-service.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { ResolutionExecutionGuard } from "../model/resolution-execution-guard.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import type { EventRecorder } from "../events/event-recorder.js";
import type { EventProcessingScope } from "../triggering/resolve-passive-chain.js";
import type { RecordedTriggerEvent } from "../triggering/trigger-event.js";
import type { ActionId, DomainEventId, ResolutionScopeId } from "../../shared/event-ids.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";

/**
 * イベントを契機とする失効・解除に共通する因果関係と、解決スコープの最新状態。
 * `onRemoved`（候補連鎖の解決）が盤面を変えるため、1件ごとに`getUnits`で読み直す。
 */
export interface ExpirationMarkerRemovalContext {
  readonly recorder: EventRecorder;
  readonly turnNumber: number;
  readonly cycleNumber: number;
  readonly actionId?: ActionId;
  readonly resolutionScopeId: ResolutionScopeId;
  readonly rootEventId: DomainEventId;
  readonly effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>;
  readonly executionGuard: ResolutionExecutionGuard;
  getUnits(): readonly BattleUnit[];
  setUnits(units: readonly BattleUnit[]): void;
}

/** 失効・解除が発行したイベントの通知先。戻った時点でその処理が終わっている。 */
export type RemovalEventHandler = (recorded: BattleDomainEvent) => void;

/**
 * R-EFF-08: `event`に対して`expiration.conditions`が成立した効果を失効させる。
 *
 * 通知の単位は経路で異なる。`ACTION`は1インスタンスの失効ごとに通知し（R-EFF-09）、`CHAIN`は
 * 全インスタンスを失効させてから通知する。連鎖中の失効に反応する候補が見る盤面を変えると発動
 * 結果も変わるため、経路の共通化では差を保存する。
 */
export function applyExpirationConditions(
  context: ExpirationMarkerRemovalContext,
  event: RecordedTriggerEvent,
  scope: EventProcessingScope,
  onRemoved: RemovalEventHandler,
): void {
  const matches = findEffectsMatchingExpirationCondition(context.getUnits(), event);
  if (matches.length === 0) {
    return;
  }
  const seeds: ExpirationSeed[] = matches.map((match) => ({
    battleUnitId: match.battleUnitId,
    effectInstanceId: match.effectInstanceId,
    reason: "EXPIRATION_CONDITION",
  }));
  context.executionGuard.withinRemoval("expiration.conditions", () => {
    if (scope === "ACTION") {
      expireStepByStep(context, seeds, event.eventId, onRemoved);
      return;
    }
    const eventsStart = context.recorder.getEvents().length;
    const expiry = expireEffects(
      context,
      context.getUnits(),
      seeds,
      context.effectActions,
      event.eventId,
    );
    context.setUnits(expiry.units);
    for (const recorded of context.recorder.getEvents().slice(eventsStart)) {
      onRemoved(recorded);
    }
  });
}

/**
 * R-EFF-10: `event`が`UnitDefeated`または`UnitBroken`（R-TEX-07 #3）のとき、
 * `duration.removeOnSourceDefeated`を宣言し、付与者がそのユニットであるMarkerを解除する。
 *
 * R-EFF-09のカスケードで連動グループ全体を巻き込むため、1メンバーの除去ごとに通知してから
 * 次へ進む。まとめて除去すると、最初の子の失効を契機とするPSが、既に消えた親Markerを
 * 条件に使うことになる。
 */
export function applyMarkerSourceDefeatRemovals(
  context: ExpirationMarkerRemovalContext,
  event: RecordedTriggerEvent,
  onRemoved: RemovalEventHandler,
): void {
  const seeds = findMarkersRemovedOnSourceDefeat(context.getUnits(), event);
  if (seeds.length === 0) {
    return;
  }
  context.executionGuard.withinRemoval("removeOnSourceDefeated", () =>
    driveRemovalSteps(
      context,
      removeMarkersSteps(context, context.getUnits(), seeds, context.effectActions, event.eventId),
      onRemoved,
    ),
  );
}

/**
 * R-EFF-10の`AppliedEffect`（Shield等）版。`applyMarkerSourceDefeatRemovals`と独立した
 * 機構だが、契機・通知の単位は同じ。
 */
export function applyEffectSourceDefeatRemovals(
  context: ExpirationMarkerRemovalContext,
  event: RecordedTriggerEvent,
  onRemoved: RemovalEventHandler,
): void {
  const seeds = findEffectsRemovedOnSourceDefeat(context.getUnits(), event);
  if (seeds.length === 0) {
    return;
  }
  context.executionGuard.withinRemoval("removeOnSourceDefeated", () =>
    expireStepByStep(context, seeds, event.eventId, onRemoved),
  );
}

function expireStepByStep(
  context: ExpirationMarkerRemovalContext,
  seeds: readonly ExpirationSeed[],
  parentEventId: DomainEventId,
  onRemoved: RemovalEventHandler,
): void {
  driveRemovalSteps(
    context,
    expireEffectsSteps(context, context.getUnits(), seeds, context.effectActions, parentEventId),
    onRemoved,
  );
}

function driveRemovalSteps(
  context: ExpirationMarkerRemovalContext,
  steps: Generator<
    LinkedGroupCascadeStep,
    { readonly units: readonly BattleUnit[] },
    readonly BattleUnit[] | undefined
  >,
  onRemoved: RemovalEventHandler,
): void {
  let step = steps.next();
  while (step.done !== true) {
    // 通知先のPS/Memoryが除去後の状態を観測できるよう、先に反映する。
    context.setUnits(step.value.units);
    for (const recorded of step.value.events) {
      onRemoved(recorded);
    }
    step = steps.next(context.getUnits());
  }
  context.setUnits(step.value.units);
}
