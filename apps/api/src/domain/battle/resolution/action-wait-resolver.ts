import { payResources, type ActionResolutionResult } from "./action-resolution-shared.js";
import { completeAction, holdChargeWhileFrozen, startAction } from "./action-start-resolver.js";
import type { ReservedActionKind } from "../action/action-queue.js";
import type { BattleResolutionInputs } from "../triggering/battle-resolution-inputs.js";
import type { ExerciseRuntime } from "../model/exercise-runtime.js";
import type { ActionId, ResolutionScopeId } from "../../shared/event-ids.js";
import type { EventRecorder } from "../events/event-recorder.js";
import type { RandomSource } from "../../ports/random-source.js";
import type { BattleUnit } from "../model/battle-unit.js";

/**
 * 待機で消費するリソース（Q-BTL-06）。`NONE`は予約後にAPを0にされ、EXゲージも
 * 満タンでないまま手番を迎えた待機で、何も消費せずEXゲージも増えない。
 */
export type WaitCost = "AP" | "EX_GAUGE" | "NONE";

/**
 * `06_戦闘状態遷移.md`「待機」: `通常の待機`（AP1消費、R-ACT-03によりEXゲージも
 * 同量増加する）、`Q-BTL-06`の「AP0・EX満タン・行動不能」（EXゲージ全量消費、
 * 増加なし）、「AP0・EX未満タン」（消費・増加なし）の3通りを共通で扱う。
 */
export function resolveWait(
  actor: BattleUnit,
  reservedActionType: ReservedActionKind,
  waitReason: string,
  waitCost: WaitCost,
  units: readonly BattleUnit[],
  definitions: BattleResolutionInputs,
  random: RandomSource,
  recorder: EventRecorder,
  turnNumber: number,
  cycleNumber: number,
  actionId: ActionId,
  actionScope: ResolutionScopeId,
  exercise?: ExerciseRuntime,
): ActionResolutionResult {
  const actorUnitId = actor.battleUnitId;
  // `ActionWaited.consumedResource`はAP・PP・EXゲージのいずれかを持つため、無消費は
  // AP 0消費として記録する。
  const consumedResource = waitCost === "EX_GAUGE" ? "EX_GAUGE" : "AP";
  const consumedAmount =
    waitCost === "AP" ? 1 : waitCost === "EX_GAUGE" ? actor.currentExtraGauge : 0;
  const { started, completed } = startAction(
    {
      actorUnitId,
      effectiveActionType: "WAIT",
      definitions,
      random,
      recorder,
      turnNumber,
      cycleNumber,
      actionId,
      actionScope,
      exercise,
    },
    units,
    {
      reservedActionType,
      waitReason,
      payment: payResources(
        units,
        actorUnitId,
        { resource: consumedResource, amount: consumedAmount },
        waitCost === "AP" ? "WAIT" : undefined,
        definitions.effectActions,
      ),
    },
  );
  if (completed !== undefined) {
    return completed;
  }

  const actionWaited = recorder.record({
    eventType: "ActionWaited",
    category: "FACT",
    turnNumber,
    cycleNumber,
    actionId,
    resolutionScopeId: actionScope,
    parentEventId: started.lastEventId,
    rootEventId: started.rootEventId,
    sourceUnitId: actorUnitId,
    payload: {
      actorUnitId,
      waitReason,
      consumedResource,
      consumedAmount,
    },
  });
  const working = started.passiveRuntime.onFactEvent(actionWaited, started.units).units;

  // R-SKL-05: 待機の確定時点で維持しているチャージを記録する。連鎖が凍結やチャージを変え得る
  // ため、待機の理由ではなく連鎖後の状態で決める。
  const held = holdChargeWhileFrozen(started, working, actionWaited.eventId);
  return held === undefined
    ? completeAction(started, actionWaited.eventId, working)
    : completeAction(started, held.event.eventId, held.units);
}
