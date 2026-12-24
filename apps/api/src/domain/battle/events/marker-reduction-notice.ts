import type { MarkerId } from "../../catalog/definitions/catalog-ids.js";
import type { DomainEventId, ResolutionScopeId, SkillUseId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { MarkerReductionCause } from "../model/candidate-diagnostics.js";
import type { BattleDomainEvent } from "./domain-event.js";

/** 共通手順が任意のpayloadとして読むため、索引を持てる型別名にする。 */
export type MarkerReductionSettledPayload = {
  readonly markerId: MarkerId;
  readonly targetUnitId: BattleUnitId;
  readonly cause: MarkerReductionCause;
  /** この原因処理が実際に減らしたスタック数の合計。必ず正。 */
  readonly removedStackCount: number;
};

/**
 * 1つの原因処理が、1体の保持者の1つの`markerId`を減らし終えたことの通知（決定A10-3②補足③・④）。
 *
 * 戦闘イベントではない — 記録・採番せず、公開ログにも出ない。最後の減少を記録した変更イベントの
 * IDと連番を名乗り、反応したPS・メモリー・カウンター更新はそのイベントを親にする。
 */
export interface MarkerReductionNotice {
  readonly eventType: "MarkerReductionSettled";
  readonly category: "FACT";
  readonly eventId: DomainEventId;
  readonly sequence: number;
  readonly resolutionScopeId: ResolutionScopeId;
  readonly skillUseId?: SkillUseId;
  readonly sourceUnitId: BattleUnitId;
  readonly sourceSide?: undefined;
  readonly targetUnitIds: readonly BattleUnitId[];
  readonly payload: MarkerReductionSettledPayload;
}

/** PS・メモリーの候補検出とカウンター更新へ渡すもの。記録したイベントと、記録しない通知。 */
export type ChainNotification = BattleDomainEvent | MarkerReductionNotice;

/**
 * 通知列のうち最後に記録されたイベントのID。集約の通知は過去の変更イベントのIDを名乗るため、
 * 因果の起点に使うと、間に記録されたイベントを飛ばして古いイベントへ戻ってしまう。
 */
export function lastRecordedEventId(
  notifications: readonly ChainNotification[],
): DomainEventId | undefined {
  return notifications.findLast(({ eventType }) => eventType !== "MarkerReductionSettled")?.eventId;
}
