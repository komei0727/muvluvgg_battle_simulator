import type { EventRecorder } from "../events/event-recorder.js";
import type { MarkerReductionCause, MarkerReductionEntry } from "../model/candidate-diagnostics.js";
import type { MarkerId } from "../../catalog/definitions/catalog-ids.js";
import type { DomainEventId, ResolutionScopeId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";

/** 記録済みの変更イベント1件が表す、マーカーの減少。 */
export interface MarkerReduction {
  readonly battleUnitId: BattleUnitId;
  readonly markerId: MarkerId;
  /** 必ず正。逓減で先に0になった付与分の除去は減少として渡さない。 */
  readonly removedStackCount: number;
  readonly eventId: DomainEventId;
}

/**
 * 1つの原因処理が起こしたマーカー減少を、保持者と`markerId`の組ごとに1件へまとめる。
 * 途中で反応した別PSの変更は、その処理自身の集計に入るため、ここへは渡さない。
 */
export class MarkerReductionTally {
  private readonly recorder: EventRecorder;
  private readonly cause: MarkerReductionCause;
  private readonly resolutionScopeId: ResolutionScopeId;
  private readonly entries = new Map<string, MarkerReductionEntry>();

  constructor(
    recorder: EventRecorder,
    cause: MarkerReductionCause,
    resolutionScopeId: ResolutionScopeId,
  ) {
    this.recorder = recorder;
    this.cause = cause;
    this.resolutionScopeId = resolutionScopeId;
  }

  add({ battleUnitId, markerId, removedStackCount, eventId }: MarkerReduction): void {
    const key = JSON.stringify([battleUnitId, markerId]);
    const held = this.entries.get(key);
    this.entries.set(key, {
      resolutionScopeId: this.resolutionScopeId,
      cause: this.cause,
      battleUnitId,
      markerId,
      removedStackCount: (held?.removedStackCount ?? 0) + removedStackCount,
      changeEventIds: [...(held?.changeEventIds ?? []), eventId],
    });
  }

  /** 原因処理の完了時に1回だけ呼ぶ。 */
  settle(): void {
    for (const entry of this.entries.values()) {
      this.recorder.markerReductions?.recordMarkerReduction(entry);
    }
  }
}

/** 診断が無効な戦闘では集計自体を作らない。 */
export function openMarkerReductionTally(
  context: { readonly recorder: EventRecorder; readonly resolutionScopeId: ResolutionScopeId },
  cause: MarkerReductionCause,
): MarkerReductionTally | undefined {
  return context.recorder.markerReductions === undefined
    ? undefined
    : new MarkerReductionTally(context.recorder, cause, context.resolutionScopeId);
}
