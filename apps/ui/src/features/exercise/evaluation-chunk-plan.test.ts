import { describe, expect, it } from "vitest";
import {
  allRunIndices,
  DEFAULT_EVALUATION_CHUNK_POLICY,
  EVALUATION_CHUNK_SIZE,
  generateEvaluationSeed,
  mergeEvaluationChunks,
  nextChunkSize,
  remainingRunIndices,
  shrinkChunkSize,
} from "./evaluation-chunk-plan.js";
import type { EvaluationChunkPlan, EvaluationChunkResult } from "./evaluation-chunk-plan.js";
import type { TacticalExerciseEvaluationRequest } from "../../shared/api/api-contract.js";
import {
  evaluationResponseFor,
  type EvaluationResponseOptions,
} from "../../test/evaluation-response.js";

// UI-UT-EVL-001: 次に送る試行数は、直前の応答の1試行あたりの所要時間から目標時間に収まる
// 数を求め、1回の増加幅と評価APIの1リクエスト上限で頭打ちにする。完了0試行なら半分にする。
describe("nextChunkSize", () => {
  const policy = { ...DEFAULT_EVALUATION_CHUNK_POLICY, targetMs: 10_000 };

  it("starts from the initial size of the default policy and never exceeds the evaluation request limit", () => {
    expect(DEFAULT_EVALUATION_CHUNK_POLICY.initialSize).toBe(10);
    expect(DEFAULT_EVALUATION_CHUNK_POLICY.maxSize).toBe(EVALUATION_CHUNK_SIZE);
    expect(DEFAULT_EVALUATION_CHUNK_POLICY.targetMs).toBe(10_000);
  });

  it("sizes the next request so that it fits the target time at the observed time per run", () => {
    // 1試行500ms → 10秒に20試行。
    expect(nextChunkSize(policy, { size: 10, elapsedMs: 5_000, completedRuns: 10 })).toBe(20);
    // 1試行2秒 → 10秒に5試行（縮める方向は増加幅の上限を受けない）。
    expect(nextChunkSize(policy, { size: 10, elapsedMs: 20_000, completedRuns: 10 })).toBe(5);
  });

  it("measures the time per run from the completed runs of a partial response", () => {
    // 10試行中4試行だけ完了した30秒の応答は、1試行7.5秒として扱う。
    expect(nextChunkSize(policy, { size: 10, elapsedMs: 30_000, completedRuns: 4 })).toBe(1);
  });

  it("grows by at most the growth factor per request", () => {
    expect(nextChunkSize(policy, { size: 10, elapsedMs: 100, completedRuns: 10 })).toBe(40);
    expect(nextChunkSize(policy, { size: 10, elapsedMs: 0, completedRuns: 10 })).toBe(40);
  });

  it("stays within one run and the maximum size", () => {
    expect(nextChunkSize(policy, { size: 200, elapsedMs: 100, completedRuns: 200 })).toBe(
      EVALUATION_CHUNK_SIZE,
    );
    expect(nextChunkSize(policy, { size: 1, elapsedMs: 29_000, completedRuns: 1 })).toBe(1);
  });

  it("halves the size when the request completed no run", () => {
    expect(nextChunkSize(policy, { size: 10, elapsedMs: 30_000, completedRuns: 0 })).toBe(5);
    expect(nextChunkSize(policy, { size: 1, elapsedMs: 30_000, completedRuns: 0 })).toBe(1);
    expect(shrinkChunkSize(7)).toBe(3);
    expect(shrinkChunkSize(1)).toBe(1);
  });
});

// UI-UT-EVL-001: 未完了の試行番号は残りの番号と合わせて昇順に戻し、次のリクエストの先頭へ乗せる。
describe("remainingRunIndices", () => {
  it("returns the unfinished run indices of the sent request ahead of the unsent ones", () => {
    expect(remainingRunIndices([0, 1, 2, 3, 4, 5], [0, 1, 2], [1, 2])).toEqual([1, 2, 3, 4, 5]);
  });

  it("drops the run indices the request completed", () => {
    expect(remainingRunIndices([3, 4, 5], [3, 4, 5], [])).toEqual([]);
  });

  it("builds the initial run indices of a run", () => {
    expect(allRunIndices(4)).toEqual([0, 1, 2, 3]);
    expect(() => allRunIndices(0)).toThrow(RangeError);
    expect(() => allRunIndices(1.5)).toThrow(RangeError);
  });
});

// UI-UT-EVL-002: seed未入力のときだけ自動生成する。生成値は実行の再現キーになる。
describe("generateEvaluationSeed", () => {
  it("generates a non-empty seed that differs between runs", () => {
    const first = generateEvaluationSeed();
    const second = generateEvaluationSeed();

    expect(first).toMatch(/^[0-9a-f]+$/);
    expect(first.length).toBeGreaterThanOrEqual(8);
    expect(second).not.toBe(first);
  });
});

function requestFor(plan: EvaluationChunkPlan, allyUnits = ["UNIT_A", "UNIT_B"]) {
  const formation = (ids: readonly string[]) => ({
    units: ids.map((unitDefinitionId) => ({
      unitDefinitionId,
      position: { column: 0 as const, row: "FRONT" as const },
    })),
    memoryDefinitionIds: [],
  });
  const request: TacticalExerciseEvaluationRequest = {
    seed: "s",
    cases: [
      {
        caseId: "exercise",
        allyFormation: formation(allyUnits),
        enemyFormation: formation(["UNIT_ENEMY"]),
        runIndices: plan.runIndices,
      },
    ],
  };
  return request;
}

function chunkResult(
  plan: EvaluationChunkPlan,
  options: EvaluationResponseOptions = {},
  allyUnits?: readonly string[],
): EvaluationChunkResult {
  return {
    plan,
    response: evaluationResponseFor(requestFor(plan, allyUnits as string[]), options),
  };
}

const CHUNK_0: EvaluationChunkPlan = { index: 0, runIndices: [0, 1] };
const CHUNK_1: EvaluationChunkPlan = { index: 1, runIndices: [2, 3] };
const REQUESTED_RUNS = 4;

/** 応答のあったリクエストだけを送った実行の集約。送信実績を別に渡すテストは直接呼ぶ。 */
function merge(
  results: readonly EvaluationChunkResult[],
  sentRequests: readonly EvaluationChunkPlan[] = results.map((result) => result.plan),
) {
  return mergeEvaluationChunks(results, { requestedRuns: REQUESTED_RUNS, sentRequests });
}

// UI-UT-EVL-003: リクエストの試行レコードを試行番号順に1つの標本へ投影する。未完了の番号は
// 要求した番号のうち最後まで完了しなかったものである。
describe("mergeEvaluationChunks", () => {
  it("projects every run record of every chunk into the per-run arrays in send order", () => {
    const merged = merge([
      chunkResult(CHUNK_0, {
        run: (runIndex) => ({ allyDamage: [runIndex, 10 * runIndex], allyBreaks: [1, 0] }),
      }),
      chunkResult(CHUNK_1, {
        run: (runIndex) => ({
          allyDamage: [runIndex, 10 * runIndex],
          allyBreaks: [0, 2],
          breakCount: 3,
        }),
      }),
    ]);

    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.aggregate.sample).toEqual({
      scores: [1000, 1001, 1002, 1003],
      breakCounts: [1, 1, 3, 3],
      completedTurns: [5, 5, 5, 5],
      completionReasons: Array(4).fill("TURN_LIMIT_REACHED"),
      allyUnitDamageTotals: [
        [0, 0],
        [1, 10],
        [2, 20],
        [3, 30],
      ],
      allyUnitBreakCounts: [
        [1, 0],
        [1, 0],
        [0, 2],
        [0, 2],
      ],
    });
    expect(merged.aggregate).toMatchObject({
      sentRuns: 4,
      completedRuns: 4,
      catalogRevision: "rev-1",
      engineRevision: "engine-1",
      seedDerivationVersion: "MULBERRY32_FNV1A_SPLITMIX32_V1",
      chunkSize: 2,
      incompleteRunIndices: [],
    });
  });

  // UI-UT-CSV-001: CSVの`run_index`／`chunk_index`は連結後の標本からは復元できない
  // （部分結果があると位置と番号がずれる）ため、試行ごとに出所を残す。
  it("records the global run index and the chunk of each run", () => {
    const merged = merge([chunkResult(CHUNK_0), chunkResult(CHUNK_1)]);

    expect(merged.ok ? merged.aggregate.runs : []).toEqual([
      { runIndex: 0, chunkIndex: 0 },
      { runIndex: 1, chunkIndex: 0 },
      { runIndex: 2, chunkIndex: 1 },
      { runIndex: 3, chunkIndex: 1 },
    ]);
  });

  it("keeps a partial chunk as a shorter sample and lists its incomplete run indices without renumbering", () => {
    const merged = merge([chunkResult(CHUNK_0, { completed: 1 }), chunkResult(CHUNK_1)]);

    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.aggregate.completedRuns).toBe(3);
    expect(merged.aggregate.sentRuns).toBe(4);
    expect(merged.aggregate.incompleteRunIndices).toEqual([1]);
    expect(merged.aggregate.runs.map((run) => run.runIndex)).toEqual([0, 2, 3]);
  });

  it("aggregates only the requests that completed before a cancellation and lists the runs never completed", () => {
    const merged = merge([chunkResult(CHUNK_0)]);

    expect(merged.ok ? [merged.aggregate.sentRuns, merged.aggregate.completedRuns] : []).toEqual([
      2, 2,
    ]);
    // 送らなかった番号も、同じseedで送り直せば補える未完了の番号である。
    expect(merged.ok ? merged.aggregate.incompleteRunIndices : undefined).toEqual([2, 3]);
  });

  it("orders resent runs by run index and counts each sent run index once", () => {
    const first: EvaluationChunkPlan = { index: 0, runIndices: [0, 1, 2] };
    const resent: EvaluationChunkPlan = { index: 1, runIndices: [1, 2, 3] };
    const merged = merge([chunkResult(first, { completed: 1 }), chunkResult(resent)]);

    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.aggregate.sample.scores).toEqual([1000, 1001, 1002, 1003]);
    expect(merged.aggregate.runs).toEqual([
      { runIndex: 0, chunkIndex: 0 },
      { runIndex: 1, chunkIndex: 1 },
      { runIndex: 2, chunkIndex: 1 },
      { runIndex: 3, chunkIndex: 1 },
    ]);
    expect(merged.aggregate).toMatchObject({
      sentRuns: 4,
      completedRuns: 4,
      chunkSize: 3,
      incompleteRunIndices: [],
    });
  });

  // 混雑・時間切れで応答の無かったリクエストも送った実績である。応答の一覧から数えると、
  // 送った番号の数・最大試行数・試行の出所（リクエスト番号）がずれる。
  it("counts the requests that failed without a response in the sent runs and the chunk size", () => {
    const failed: EvaluationChunkPlan = { index: 0, runIndices: [0, 1, 2, 3] };
    const first: EvaluationChunkPlan = { index: 1, runIndices: [0, 1] };
    const second: EvaluationChunkPlan = { index: 2, runIndices: [2, 3] };
    const merged = merge([chunkResult(first), chunkResult(second)], [failed, first, second]);

    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.aggregate).toMatchObject({ sentRuns: 4, chunkSize: 4, completedRuns: 4 });
    expect(merged.aggregate.runs.map((run) => run.chunkIndex)).toEqual([1, 1, 2, 2]);
  });

  it("counts the run indices of a request still waiting to be resent when the run stopped", () => {
    const merged = merge([chunkResult(CHUNK_0)], [CHUNK_0, CHUNK_1]);

    expect(merged.ok ? [merged.aggregate.sentRuns, merged.aggregate.completedRuns] : []).toEqual([
      4, 2,
    ]);
  });

  it("builds the same sample whatever order the requests completed the run indices in", () => {
    const inOrder = merge([chunkResult(CHUNK_0), chunkResult(CHUNK_1)]);
    const reversed = merge([
      chunkResult({ index: 0, runIndices: [2, 3] }),
      chunkResult({ index: 1, runIndices: [0, 1] }),
    ]);

    expect(reversed.ok ? reversed.aggregate.sample : undefined).toEqual(
      inOrder.ok ? inOrder.aggregate.sample : null,
    );
  });

  it.each([
    ["catalogRevision", { catalogRevision: "rev-2" }, "rev-2"],
    ["engineRevision", { engineRevision: "engine-2" }, "engine-2"],
    ["seedDerivationVersion", { seedDerivationVersion: "V2" }, "V2"],
  ] as const)(
    "reports a %s that changed between chunks instead of mixing them",
    (field, options, actual) => {
      const merged = merge([chunkResult(CHUNK_0), chunkResult(CHUNK_1, options)]);

      expect(merged).toMatchObject({ ok: false, reason: "RUN_CONDITIONS_CHANGED", field, actual });
    },
  );

  it("reports an ally slot count that changed between chunks", () => {
    const merged = merge([chunkResult(CHUNK_0), chunkResult(CHUNK_1, {}, ["UNIT_A"])]);

    expect(merged).toEqual({
      ok: false,
      reason: "UNIT_COLUMN_COUNT_CHANGED",
      unitCount: 2,
      chunkUnitCount: 1,
    });
  });

  it("accepts chunks that completed no run alongside chunks that did", () => {
    const merged = merge([chunkResult(CHUNK_0, { completed: 0 }), chunkResult(CHUNK_1)]);

    expect(merged.ok ? merged.aggregate.incompleteRunIndices : undefined).toEqual([0, 1]);
  });

  it("rejects an empty chunk list", () => {
    expect(() =>
      mergeEvaluationChunks([], { requestedRuns: REQUESTED_RUNS, sentRequests: [] }),
    ).toThrow(RangeError);
  });
});
