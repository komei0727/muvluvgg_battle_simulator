import { describe, expect, it } from "vitest";
import type { BattleLogEventResponse } from "../../shared/api/api-contract.js";
import { createSequenceLocator } from "./trace-sequence-locator.js";

function events(...sequences: number[]): readonly BattleLogEventResponse[] {
  return sequences.map((sequence) => ({ sequence, type: "OTHER", turnNumber: 1 }));
}

// 区間0: ステップ0={1,2} ステップ1={4}（3は欠番）
// 区間1: ステップ0={5,8}（割り込みで6,7が別ステップに入る） ステップ1={6,7}
const STEPS = [
  [{ events: events(1, 2) }, { events: events(4) }],
  [{ events: events(5, 8) }, { events: events(6, 7) }],
];

describe("createSequenceLocator", () => {
  it("UI-UT-ATR-060: sequenceをそのイベントが属する区間・処理ステップの位置へ変換し、範囲で重なるステップでも構成イベントで決まる", () => {
    const locate = createSequenceLocator(STEPS);

    expect(locate(1)).toEqual({ segmentIndex: 0, stepIndex: 0 });
    expect(locate(4)).toEqual({ segmentIndex: 0, stepIndex: 1 });
    expect(locate(5)).toEqual({ segmentIndex: 1, stepIndex: 0 });
    expect(locate(7)).toEqual({ segmentIndex: 1, stepIndex: 1 });
    expect(locate(8)).toEqual({ segmentIndex: 1, stepIndex: 0 });
  });

  it("UI-UT-ATR-061: どのステップにも入らないsequenceは直後のイベントのステップへ寄せ、最後のイベントより後なら最後のステップへ寄せる。イベントが無ければ位置を持たない", () => {
    const locate = createSequenceLocator(STEPS);

    expect(locate(3)).toEqual({ segmentIndex: 0, stepIndex: 1 });
    expect(locate(0)).toEqual({ segmentIndex: 0, stepIndex: 0 });
    expect(locate(99)).toEqual({ segmentIndex: 1, stepIndex: 0 });
    expect(createSequenceLocator([])(1)).toBeUndefined();
  });
});
