import type { MemoryCandidateGroup } from "./memory-candidate.js";
import type { PassiveCandidate, PassiveCandidateGroup } from "./passive-candidate.js";
import type { RecordedTriggerEvent } from "./trigger-event.js";

/**
 * 1つの発動機会。原因イベントと、その時点の状態で確定したPS・メモリー候補を一緒に持つ
 * （R-ATM-01「検出は各イベント発行時点の状態で照合する」）。解決中の再開位置は
 * `PassiveChainResolver`が持つため、候補の配列は変更しない（決定B16）。
 */
export interface ActivationOpportunity {
  readonly event: RecordedTriggerEvent;
  readonly candidates: PassiveCandidateGroup;
  /** R-MEM-02: 同じイベントのPS候補と一緒に保持し、一方を使い切ってからもう一方へ進む。 */
  readonly memoryCandidates: MemoryCandidateGroup;
  /**
   * R-ATM-03: 攻撃前観測を集約した発動機会だけが持つ、候補ごとの契機イベント
   * （`event`は最初の観測）。
   */
  readonly preAttackTriggerEventOf?: ReadonlyMap<PassiveCandidate, RecordedTriggerEvent>;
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
