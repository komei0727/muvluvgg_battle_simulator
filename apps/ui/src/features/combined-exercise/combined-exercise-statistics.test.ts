import { describe, expect, it } from "vitest";
import {
  buildCombinedRunsCsv,
  buildCombinedStatisticsSummaryJson,
  buildStageStatistics,
  resolveCombinedUnitLabels,
  selectReplayCandidates,
} from "./combined-exercise-statistics.js";
import type {
  CombinedExerciseAggregate,
  CombinedExerciseRunStage,
} from "./use-combined-exercise-statistics-run.js";
import {
  buildScoreSampleReport,
  buildUnitStatisticsReport,
} from "../exercise-stats/statistics-report.js";
import type { FormationRequest } from "../../shared/api/api-contract.js";

function stage(
  formationNumber: number,
  startTurn: number,
  endTurn: number,
  score: number,
  breakCount: number,
): CombinedExerciseRunStage {
  return {
    formationNumber,
    startTurn,
    endTurn,
    endReason: endTurn - startTurn < 4 ? "DEFEATED" : "TURN_LIMIT_REACHED",
    score,
    breakCount,
  };
}

/** 4試行・2編成（編成1が2体、編成2が1体）。試行番号2は完了していない。 */
const STAGES: CombinedExerciseAggregate["stages"] = [
  [stage(1, 1, 5, 100, 1), stage(2, 6, 10, 300, 3)],
  [stage(1, 1, 3, 200, 2), stage(2, 4, 8, 0, 0)],
  [stage(1, 1, 5, 300, 3), stage(2, 6, 10, -100, 0)],
  [stage(1, 1, 1, 400, 4), stage(2, 2, 6, 200, 1)],
];
const RUN_INDICES = [0, 1, 3, 4];

const AGGREGATE: CombinedExerciseAggregate = {
  sentRuns: 5,
  completedRuns: 4,
  catalogRevision: "rev-1",
  engineRevision: "engine-1",
  seedDerivationVersion: "V1",
  incompleteRunIndices: [2],
  chunkSize: 5,
  runs: RUN_INDICES.map((runIndex) => ({ runIndex, chunkIndex: 0 })),
  sample: {
    scores: [400, 200, 200, 600],
    breakCounts: [4, 2, 3, 5],
    completedTurns: [10, 8, 10, 6],
    completionReasons: STAGES.map(() => "TURN_LIMIT_REACHED"),
    allyUnitDamageTotals: STAGES.map((_stages, index) => [10 + index, 20, 30]),
    allyUnitBreakCounts: STAGES.map(([first, second]) => [
      first?.breakCount ?? 0,
      0,
      second?.breakCount ?? 0,
    ]),
  },
  stages: STAGES,
};

const FORMATIONS: readonly FormationRequest[] = [["UNIT_A", "UNIT_B"], ["UNIT_A"]].map((units) => ({
  units: units.map((unitDefinitionId) => ({
    unitDefinitionId,
    position: { column: 0, row: "FRONT" },
  })),
  memoryDefinitionIds: [],
}));

describe("buildStageStatistics", () => {
  it("UI-UT-CEX-011: summarizes each formation from the stages of the completed runs", () => {
    const [first, second] = buildStageStatistics(AGGREGATE.stages);

    expect(first).toMatchObject({
      formationNumber: 1,
      score: { mean: 250, median: 250, p05: 115, p95: 385 },
      breakMean: 2.5,
      defeatRate: 0.5,
      // 5・3・5・1ターン。
      meanTurns: 3.5,
    });
    // 標本標準偏差（n−1）。
    expect(first?.score.stdev).toBeCloseTo(129.0994, 3);
    // 編成2は途中から出撃するが、終了ターンは編成内で数える。
    expect(second).toMatchObject({
      formationNumber: 2,
      score: { mean: 100, minimum: -100 },
      breakMean: 1,
      defeatRate: 0,
      meanTurns: 5,
    });
  });

  it("leaves the deviation undefined for a single run", () => {
    expect(buildStageStatistics(STAGES.slice(0, 1))[0]?.score.stdev).toBeNull();
  });
});

describe("selectReplayCandidates", () => {
  it("UI-UT-CEX-014: picks real runs, taking the smaller run index on a tie and the lower middle of an even sample", () => {
    expect(selectReplayCandidates(AGGREGATE)).toEqual([
      { kind: "highest", runIndex: 4, score: 600 },
      { kind: "median", runIndex: 1, score: 200 },
      { kind: "lowest", runIndex: 1, score: 200 },
    ]);
  });

  it("takes the smallest run index for all three when every run scored the same", () => {
    const candidates = selectReplayCandidates({
      ...AGGREGATE,
      sample: { ...AGGREGATE.sample, scores: AGGREGATE.sample.scores.map(() => 300) },
    });

    expect(candidates.map(({ runIndex }) => runIndex)).toEqual([0, 0, 0]);
  });
});

describe("resolveCombinedUnitLabels", () => {
  it("keeps the same unit of two formations as two columns", () => {
    expect(resolveCombinedUnitLabels(FORMATIONS)).toEqual([
      { unitIndex: 0, formationNumber: 1, unitDefinitionId: "UNIT_A", displayName: "UNIT_A" },
      { unitIndex: 1, formationNumber: 1, unitDefinitionId: "UNIT_B", displayName: "UNIT_B" },
      { unitIndex: 2, formationNumber: 2, unitDefinitionId: "UNIT_A", displayName: "UNIT_A" },
    ]);
  });
});

describe("combined exercise exports", () => {
  const labels = resolveCombinedUnitLabels(FORMATIONS);

  it("UI-UT-CEX-015: writes one CSV row per completed run with the stages and the units of every formation", () => {
    const [header, , , third] = buildCombinedRunsCsv(AGGREGATE, labels, 'se"ed').split("\n");

    expect(header).toBe(
      [
        "run_index",
        "seed",
        "chunk_index",
        "total_score",
        "break_count",
        "completed_turn",
        "completion_reason",
        "formation_1_score",
        "formation_1_break_count",
        "formation_1_start_turn",
        "formation_1_end_turn",
        "formation_1_end_reason",
        "formation_2_score",
        "formation_2_break_count",
        "formation_2_start_turn",
        "formation_2_end_turn",
        "formation_2_end_reason",
        "formation_1_unit_1_damage",
        "formation_1_unit_2_damage",
        "formation_2_unit_1_damage",
        "formation_1_unit_1_break_count",
        "formation_1_unit_2_break_count",
        "formation_2_unit_1_break_count",
      ].join(","),
    );
    // 完了しなかった試行2は詰めずに抜ける。
    expect(third).toBe(
      '3,"se""ed",0,200,3,10,TURN_LIMIT_REACHED,300,3,1,5,TURN_LIMIT_REACHED,-100,0,6,10,TURN_LIMIT_REACHED,12,20,30,3,0,0',
    );
  });

  it("writes the summary with the formations, and without any daily best metric", () => {
    const summary = JSON.parse(
      buildCombinedStatisticsSummaryJson(
        buildScoreSampleReport(AGGREGATE, { seed: "study", requestedRuns: 5 }),
        buildUnitStatisticsReport(AGGREGATE, labels, 10),
        buildStageStatistics(AGGREGATE.stages),
      ),
    ) as Record<string, unknown>;

    expect(summary).toMatchObject({
      seed: "study",
      requestedRuns: 5,
      completedRuns: 4,
      incompleteRunIndices: [2],
      formations: [
        { formationNumber: 1, defeatRate: 0.5 },
        { formationNumber: 2, defeatRate: 0 },
      ],
      units: [
        { formationNumber: 1, unitDefinitionId: "UNIT_A" },
        { formationNumber: 1, unitDefinitionId: "UNIT_B" },
        { formationNumber: 2, unitDefinitionId: "UNIT_A" },
      ],
    });
    expect(summary).not.toHaveProperty("dailyBest");
  });
});
