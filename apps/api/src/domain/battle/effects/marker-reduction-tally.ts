import type { EventRecorder } from "../events/event-recorder.js";
import type { ChainNotification } from "../events/marker-reduction-notice.js";
import type { MarkerReductionCause } from "../model/candidate-diagnostics.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { MarkerId } from "../../catalog/definitions/catalog-ids.js";
import type { DomainEventId, ResolutionScopeId, SkillUseId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";

/** 記録済みの変更イベント1件が表す、マーカーの減少。 */
export interface MarkerReduction {
  readonly battleUnitId: BattleUnitId;
  readonly markerId: MarkerId;
  /** 必ず正。逓減で先に0になった付与分の除去は減少として渡さない。 */
  readonly removedStackCount: number;
  readonly event: { readonly eventId: DomainEventId; readonly sequence: number };
}

interface TallyContext {
  readonly recorder: EventRecorder;
  readonly resolutionScopeId: ResolutionScopeId;
  readonly skillUseId?: SkillUseId;
}

interface TalliedReduction extends MarkerReduction {
  readonly changeEventIds: readonly DomainEventId[];
}

/**
 * 1つの原因処理が起こしたマーカー減少を、保持者と`markerId`の組ごとに1件へまとめる。
 * 途中で反応した別PSの変更は、その処理自身の集計に入るため、ここへは渡さない。
 */
export class MarkerReductionTally {
  private readonly context: TallyContext;
  private readonly cause: MarkerReductionCause;
  private readonly entries = new Map<string, TalliedReduction>();

  constructor(context: TallyContext, cause: MarkerReductionCause) {
    this.context = context;
    this.cause = cause;
  }

  readonly add = (reduction: MarkerReduction): void => {
    const key = JSON.stringify([reduction.battleUnitId, reduction.markerId]);
    const held = this.entries.get(key);
    this.entries.set(key, {
      ...reduction,
      removedStackCount: (held?.removedStackCount ?? 0) + reduction.removedStackCount,
      changeEventIds: [...(held?.changeEventIds ?? []), reduction.event.eventId],
    });
  };

  /**
   * 原因処理の完了時に1回だけ呼び、確定した組ごとに反応の判定を1回起こす。個別の記録への反応は
   * 既に終わっているため、ここから起きる反応はすべてその後になる。
   */
  *settleSteps(
    units: readonly BattleUnit[],
  ): Generator<
    { readonly events: readonly ChainNotification[]; readonly units: readonly BattleUnit[] },
    readonly BattleUnit[],
    readonly BattleUnit[] | undefined
  > {
    const { recorder, resolutionScopeId, skillUseId } = this.context;
    let working = units;
    for (const {
      battleUnitId,
      markerId,
      removedStackCount,
      event,
      changeEventIds,
    } of this.entries.values()) {
      recorder.markerReductions?.recordMarkerReduction({
        resolutionScopeId,
        cause: this.cause,
        battleUnitId,
        markerId,
        removedStackCount,
        changeEventIds,
      });
      const notice = recorder.announce({
        eventType: "MarkerReductionSettled",
        category: "FACT",
        eventId: event.eventId,
        sequence: event.sequence,
        resolutionScopeId,
        ...(skillUseId !== undefined ? { skillUseId } : {}),
        sourceUnitId: battleUnitId,
        targetUnitIds: [battleUnitId],
        payload: { markerId, targetUnitId: battleUnitId, cause: this.cause, removedStackCount },
      });
      working = (yield { events: [notice], units: working }) ?? working;
    }
    return working;
  }
}
