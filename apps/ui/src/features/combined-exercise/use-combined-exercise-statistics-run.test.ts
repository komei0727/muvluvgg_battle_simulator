import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  combinedExerciseReducer,
  createInitialCombinedExerciseState,
} from "./combined-exercise-reducer.js";
import type { CombinedExerciseAction } from "./combined-exercise-reducer.js";
import { useCombinedExerciseStatisticsRun } from "./use-combined-exercise-statistics-run.js";
import type { UseCombinedExerciseStatisticsRunOptions } from "./use-combined-exercise-statistics-run.js";
import { selectStatisticsAggregate } from "../exercise/use-exercise-statistics-run.js";
import { slotKeyOf } from "../formation/types.js";
import type { CombinedExerciseEvaluationRequest } from "../../shared/api/api-contract.js";
import { combinedEvaluationResponseFor } from "../../test/combined-evaluation-response.js";

type EvaluateImpl = NonNullable<UseCombinedExerciseStatisticsRunOptions["evaluateImpl"]>;

function place(column: 0 | 1 | 2, unitDefinitionId: string): CombinedExerciseAction {
  return { type: "unitSelected", slotKey: slotKeyOf("ally", "FRONT", column), unitDefinitionId };
}

/** 編成1が2体、編成2が1体。 */
const DRAFT = (
  [
    { type: "encounterSelected", encounterId: "ENC_1" },
    place(0, "UNIT_A"),
    place(1, "UNIT_B"),
    { type: "formationAdded" },
    place(0, "UNIT_A"),
  ] as const satisfies readonly CombinedExerciseAction[]
).reduce(combinedExerciseReducer, createInitialCombinedExerciseState()).draft;

function runIndicesOf(request: CombinedExerciseEvaluationRequest): readonly number[] {
  return request.cases[0]?.runIndices ?? [];
}

function renderRun(evaluateImpl: EvaluateImpl, options: UseCombinedExerciseStatisticsRunOptions) {
  return renderHook(() =>
    useCombinedExerciseStatisticsRun("https://api.example.com", { evaluateImpl, ...options }),
  );
}

describe("useCombinedExerciseStatisticsRun", () => {
  it("UI-UT-CEX-013: starts small, grows by the measured time up to the server limit, and resends what is left", async () => {
    // 1試行100msの速さ。3回目のリクエストだけ、期限切れで2試行が残る。
    let clock = 0;
    let call = 0;
    const evaluateImpl = vi.fn<EvaluateImpl>((request) => {
      clock += runIndicesOf(request).length * 100;
      call += 1;
      return Promise.resolve({
        ok: true,
        response: combinedEvaluationResponseFor(request, call === 3 ? { completed: 38 } : {}),
      });
    });
    const { result } = renderRun(evaluateImpl, { now: () => clock });

    act(() => {
      result.current.start({ draft: DRAFT, runCount: 80, seed: "study" });
    });
    await waitFor(() => {
      expect(result.current.state.status).toBe("succeeded");
    });

    const sent = evaluateImpl.mock.calls.map(([request]) => runIndicesOf(request));
    expect(sent.map((indices) => indices.length)).toEqual([5, 20, 40, 17]);
    expect(sent[3]?.slice(0, 3)).toEqual([63, 64, 65]);
    expect(selectStatisticsAggregate(result.current.state)).toMatchObject({
      completedRuns: 80,
      incompleteRunIndices: [],
    });
  });

  it("keeps the stages of every run beside the sample, with columns ordered by formation", async () => {
    // 完了の順が試行番号の順と違っても、成績は同じ試行の行に付く。
    let call = 0;
    const evaluateImpl = vi.fn<EvaluateImpl>((request) => {
      call += 1;
      return Promise.resolve({
        ok: true,
        response: combinedEvaluationResponseFor(request, call === 1 ? { completed: 1 } : {}),
      });
    });
    const { result } = renderRun(evaluateImpl, { chunkPolicy: { initialSize: 2, maxSize: 2 } });

    act(() => {
      result.current.start({ draft: DRAFT, runCount: 3, seed: "study" });
    });
    await waitFor(() => {
      expect(result.current.state.status).toBe("succeeded");
    });

    const aggregate = selectStatisticsAggregate(result.current.state)!;
    expect(aggregate.sample.scores).toEqual([3000, 3002, 3004]);
    expect(aggregate.stages.map((stages) => stages.map((stage) => stage.score))).toEqual([
      [1000, 2000],
      [1001, 2001],
      [1002, 2002],
    ]);
    // 編成1の枠0・枠1、編成2の枠0の順。`unitIndex`だけで並べると編成が混ざる。
    expect(aggregate.sample.allyUnitDamageTotals[0]).toEqual([100, 101, 200]);
    expect(aggregate.sample.allyUnitBreakCounts[0]).toEqual([1, 0, 2]);
  });

  it("remembers the submitted formations and the encounter for the replay", async () => {
    const evaluateImpl = vi.fn<EvaluateImpl>((request) =>
      Promise.resolve({ ok: true, response: combinedEvaluationResponseFor(request) }),
    );
    const { result } = renderRun(evaluateImpl, {});

    act(() => {
      result.current.start({ draft: DRAFT, runCount: 1, seed: "study" });
    });
    await waitFor(() => {
      expect(result.current.state.status).toBe("succeeded");
    });

    const { allyFormations, encounterId } = evaluateImpl.mock.calls[0]![0].cases[0]!;
    expect(result.current.state).toMatchObject({ submission: { allyFormations, encounterId } });
  });
});
