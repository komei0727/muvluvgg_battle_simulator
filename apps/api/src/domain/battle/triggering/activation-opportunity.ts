import type { MemoryCandidate } from "./memory-candidate.js";
import type { PassiveCandidate } from "./passive-candidate.js";
import type { RecordedTriggerEvent } from "./trigger-event.js";

/**
 * 候補が実際に一致したイベント（決定B10）。1つの発動機会には複数のイベントへの反応が入るため、
 * 発動直前確認と`TriggerContext`は機会の原因ではなくこのイベントを使う。
 */
interface MatchedTrigger {
  readonly triggerEvent: RecordedTriggerEvent;
}

export type TriggeredPassiveCandidate = PassiveCandidate & MatchedTrigger;
export type TriggeredMemoryCandidate = MemoryCandidate & MatchedTrigger;

/**
 * 1つの発動機会。原因イベントとそれに直接伴うカウンター更新への反応を、各イベントの時点の
 * 状態で確定した候補として一緒に持つ（R-ATM-01「検出は各イベント発行時点の状態で照合する」）。
 * 解決中の再開位置は`PassiveChainResolver`が持つため、候補の配列は変更しない（決定B16）。
 */
export interface ActivationOpportunity {
  /** 原因イベント。攻撃前観測の集約では最初の観測。 */
  readonly event: RecordedTriggerEvent;
  readonly candidates: readonly TriggeredPassiveCandidate[];
  /** R-MEM-02: PS候補と一緒に保持し、一方を使い切ってからもう一方へ進む。 */
  readonly memoryCandidates: readonly TriggeredMemoryCandidate[];
  /** R-ATM-03: 攻撃前の発動機会。発動済みの記録先（R-PS-07）が通常の機会と異なる。 */
  readonly isPreAttack?: true;
}

/**
 * 記録済みイベント1件を処理して生じた発動機会。候補は検出したままで、同じPSの重複
 * （決定A6-3補足④）と初回一致の確定（決定B11補足③）は制御側が行う。
 */
export interface ProcessedEvent {
  /**
   * カウンター更新と失効が同じ原因から生じたとき、更新を終えるまで発動を待たせた失効への
   * 反応。原因の候補を検出する前の状態変化なので、`origin`より先に解決する。
   */
  readonly preceding: readonly ActivationOpportunity[];
  /** 原因イベントと、それに直接伴うカウンター更新への反応。 */
  readonly origin: ActivationOpportunity;
  /**
   * 更新に伴う特殊失効・再計算と二次以降の更新への反応。契機の発行順に並び、`origin`と
   * その連鎖を終えてから解決する（決定B11補足①・B14補足②）。
   */
  readonly derived: readonly ActivationOpportunity[];
}

/**
 * R-MEM-02 #3: 戦闘開始時・ターン開始時はMemory候補をPS候補より先に解決する
 * （実機の発動順が「戦闘開始時Memory → 戦闘開始時PS → ターン開始時Memory →
 * ターン開始時PS」であるため）。それ以外のイベントはPS候補が先。
 */
const MEMORY_FIRST_EVENT_TYPES: ReadonlySet<string> = new Set(["BattleStarted", "TurnStarted"]);

export function resolvesMemoryCandidatesFirst(opportunity: ActivationOpportunity): boolean {
  return MEMORY_FIRST_EVENT_TYPES.has(opportunity.event.eventType);
}

/**
 * R-ATM-01の保留キュー1つ分（フレーム、決定B7）。保留を始めた側が開き、自分のフレームだけを
 * 排出する。子の発動は自分のフレームを開くため、子の処理が親の保留分を取り出すことはない。
 */
export class PendingOpportunityFrame {
  private readonly opportunities: ActivationOpportunity[] = [];
  private nextIndex = 0;

  /** イベントの発生順に登録する。 */
  register(opportunity: ActivationOpportunity): void {
    this.opportunities.push(opportunity);
  }

  /** 登録順に1件取り出す。残っていなければ`undefined`。 */
  takeNext(): ActivationOpportunity | undefined {
    const next = this.opportunities[this.nextIndex];
    if (next !== undefined) {
      this.nextIndex += 1;
    }
    return next;
  }
}
