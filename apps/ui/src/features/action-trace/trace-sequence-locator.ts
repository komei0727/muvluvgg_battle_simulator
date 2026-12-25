import { numberOf } from "../../lib/unknown-narrowing.js";
import type { BattleLogEventResponse } from "../../shared/api/api-contract.js";

// 01_UI要求・画面設計.md §8.10「注目」/ 04_コンポーネント・状態管理設計.md `UI-CMP-054`。
// 効果の付与・消費・終了のsequenceを、移動先になる区間・処理ステップの位置へ変換する。
// ステップの`firstSequence`〜`lastSequence`は割り込みを挟むと他のステップと重なり得るため、
// 範囲ではなく構成イベントで引く（全イベントがちょうど1つのステップに属する、UI-UT-ATR-010）。

export interface TraceStepPosition {
  readonly segmentIndex: number;
  readonly stepIndex: number;
}

interface LocatableStep {
  readonly events: readonly BattleLogEventResponse[];
}

/** 時点の表記に要る区間の項目（`ActionSegment`の一部）。 */
export type FocusSegment =
  | { readonly kind: "ACTION"; readonly turnNumber: number; readonly actionOrderInTurn: number }
  | { readonly kind: "SYSTEM"; readonly turnNumber: number };

/** ターン番号の表記。`undefined`を返したターンは「T2」と出す。 */
export type TurnTextOf = (turnNumber: number) => string | undefined;

/** 注目の一覧の時点。「T2・行動3」「T2・システム」、位置が引けなければイベントのターンだけ。 */
export function focusWhenOf(
  segments: readonly FocusSegment[],
  position: TraceStepPosition | undefined,
  turnNumber: number,
  turnTextOf?: TurnTextOf,
): string {
  const turnText = (value: number) => turnTextOf?.(value) ?? `T${value.toString()}`;
  const segment = position === undefined ? undefined : segments[position.segmentIndex];
  if (segment === undefined) {
    return turnText(turnNumber);
  }
  return segment.kind === "ACTION"
    ? `${turnText(segment.turnNumber)}・行動${segment.actionOrderInTurn.toString()}`
    : `${turnText(segment.turnNumber)}・システム`;
}

export type SequenceLocator = (sequence: number) => TraceStepPosition | undefined;

export function createSequenceLocator(
  stepsBySegment: readonly (readonly LocatableStep[])[],
): SequenceLocator {
  const positionBySequence = new Map<number, TraceStepPosition>();
  stepsBySegment.forEach((steps, segmentIndex) => {
    steps.forEach((step, stepIndex) => {
      for (const event of step.events) {
        const sequence = numberOf(event["sequence"]);
        if (sequence !== undefined) {
          positionBySequence.set(sequence, { segmentIndex, stepIndex });
        }
      }
    });
  });
  const sequences = [...positionBySequence.keys()].sort((a, b) => a - b);

  return (sequence) => {
    const exact = positionBySequence.get(sequence);
    if (exact !== undefined) {
      return exact;
    }
    // 欠番（SUMMARYで省かれた等）は直後のイベントの位置へ寄せ、末尾より後は最後へ寄せる
    let low = 0;
    let high = sequences.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((sequences[middle] ?? 0) < sequence) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    const nearest = sequences[Math.min(low, sequences.length - 1)];
    return nearest === undefined ? undefined : positionBySequence.get(nearest);
  };
}
