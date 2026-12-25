// docs/ui-design/01_UI要求・画面設計.md §7.7（複合戦術演習の統計）。統計量の定義は
// `exercise-stats`と共有し、ここは編成別の集計・再生する試行の選び方・書き出しの形式だけを持つ。
import type {
  CombinedExerciseAggregate,
  CombinedExerciseRunStage,
} from "./use-combined-exercise-statistics-run.js";
import { summarizeScores } from "../exercise-stats/descriptive-statistics.js";
import type { ScoreSummary } from "../exercise-stats/descriptive-statistics.js";
import {
  csvField,
  scoreSummaryEntries,
  unitSummaryEntries,
} from "../exercise-stats/statistics-export.js";
import type { StatisticsExportFormat } from "../exercise-stats/statistics-export.js";
import { resolveAllyUnitLabels } from "../exercise-stats/statistics-report.js";
import type {
  AllyUnitLabel,
  ScoreSampleReport,
  UnitStatisticsReport,
} from "../exercise-stats/statistics-report.js";
import type {
  BattleSimulationCatalogResponse,
  FormationRequest,
} from "../../shared/api/api-contract.js";

const DEFEATED = "DEFEATED";

export interface StageStatistics {
  readonly formationNumber: number;
  readonly score: ScoreSummary;
  readonly breakMean: number;
  /** この編成が全滅で終わった試行の割合。 */
  readonly defeatRate: number;
  /** 終了したターンの平均。通算ではなく、出撃したターンを1と数えた編成内のターン。 */
  readonly meanTurns: number;
}

function mean(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0) / values.length;
}

/** 編成別の統計。完了した試行だけを母数にする。 */
export function buildStageStatistics(
  stagesByRun: CombinedExerciseAggregate["stages"],
): readonly StageStatistics[] {
  const formationNumbers = [
    ...new Set(stagesByRun.flatMap((stages) => stages.map((stage) => stage.formationNumber))),
  ].toSorted((left, right) => left - right);
  return formationNumbers.map((formationNumber) => {
    const stages = stagesByRun.flatMap((run) =>
      run.filter((stage) => stage.formationNumber === formationNumber),
    );
    return {
      formationNumber,
      score: summarizeScores(stages.map((stage) => stage.score)),
      breakMean: mean(stages.map((stage) => stage.breakCount)),
      defeatRate: stages.filter((stage) => stage.endReason === DEFEATED).length / stages.length,
      meanTurns: mean(stages.map((stage) => stage.endTurn - stage.startTurn + 1)),
    };
  });
}

export interface ReplayCandidate {
  readonly kind: "highest" | "median" | "lowest";
  readonly runIndex: number;
  readonly score: number;
}

/**
 * スコアが最高・中央・最低の試行。再生できるのは実在する試行だけなので、偶数件の「中央」は
 * 中央値（2件の平均）ではなく低い側の試行を採る。同点は試行番号の小さい方とし、標本だけで
 * 決まるようにする。
 */
export function selectReplayCandidates({
  sample,
  runs,
}: Pick<CombinedExerciseAggregate, "sample" | "runs">): readonly ReplayCandidate[] {
  const ascending = runs
    .map(({ runIndex }, position) => ({ runIndex, score: sample.scores[position] ?? 0 }))
    .toSorted((left, right) => left.score - right.score || left.runIndex - right.runIndex);
  // 昇順の並びから、同じスコアのうち試行番号が最も小さい試行を採る。
  const firstWithScoreAt = (position: number) => {
    const score = ascending.at(position)?.score;
    return ascending.find((run) => run.score === score);
  };
  const highest = firstWithScoreAt(-1);
  const median = firstWithScoreAt(Math.floor((ascending.length - 1) / 2));
  const lowest = firstWithScoreAt(0);
  return highest === undefined || median === undefined || lowest === undefined
    ? []
    : [
        { kind: "highest", ...highest },
        { kind: "median", ...median },
        { kind: "lowest", ...lowest },
      ];
}

/**
 * 応答の列へ、送信した編成から編成番号と名前を付ける。列は編成順・編成内の枠順に並ぶ
 * （`evaluation-chunk-plan.ts`）。同じユニットが別の編成にいれば別の列になる。
 */
export function resolveCombinedUnitLabels(
  formations: readonly FormationRequest[],
  catalog?: BattleSimulationCatalogResponse,
): readonly AllyUnitLabel[] {
  return formations
    .flatMap((formation, index) =>
      resolveAllyUnitLabels(
        formation.units.map((unit) => unit.unitDefinitionId),
        catalog,
      ).map((label) => ({ ...label, formationNumber: index + 1 })),
    )
    .map((label, unitIndex) => ({ ...label, unitIndex }));
}

const RUN_COLUMNS = [
  "run_index",
  "seed",
  "chunk_index",
  "total_score",
  "break_count",
  "completed_turn",
  "completion_reason",
] as const;

const STAGE_COLUMNS: readonly {
  readonly name: string;
  readonly valueOf: (stage: CombinedExerciseRunStage) => string | number;
}[] = [
  { name: "score", valueOf: (stage) => stage.score },
  { name: "break_count", valueOf: (stage) => stage.breakCount },
  { name: "start_turn", valueOf: (stage) => stage.startTurn },
  { name: "end_turn", valueOf: (stage) => stage.endTurn },
  { name: "end_reason", valueOf: (stage) => stage.endReason },
];

/** `formation_2_unit_1`。戦術演習の`unit_<n>`と違い、枠は編成番号と編成内の番号で指す。 */
function unitColumnPrefixes(labels: readonly AllyUnitLabel[]): readonly string[] {
  const slots = new Map<number, number>();
  return labels.map(({ formationNumber = 1 }) => {
    const slot = (slots.get(formationNumber) ?? 0) + 1;
    slots.set(formationNumber, slot);
    return `formation_${formationNumber.toString()}_unit_${slot.toString()}`;
  });
}

/**
 * 試行ごとの生値のCSV。戦術演習のCSVとは列が異なる別の形式である。`run_index`・`seed`・
 * `chunk_index`の意味と、完了しなかった番号を詰めずに抜くことは`buildRunsCsv`と同じ。
 */
export function buildCombinedRunsCsv(
  { sample, runs, stages }: CombinedExerciseAggregate,
  labels: readonly AllyUnitLabel[],
  seed: string,
): string {
  const formationNumbers = (stages[0] ?? []).map((stage) => stage.formationNumber);
  const unitPrefixes = unitColumnPrefixes(labels);
  const header = [
    ...RUN_COLUMNS,
    ...formationNumbers.flatMap((formationNumber) =>
      STAGE_COLUMNS.map(({ name }) => `formation_${formationNumber.toString()}_${name}`),
    ),
    ...unitPrefixes.map((prefix) => `${prefix}_damage`),
    ...unitPrefixes.map((prefix) => `${prefix}_break_count`),
  ].join(",");

  const rows = runs.map(({ runIndex, chunkIndex }, position) =>
    [
      runIndex,
      seed,
      chunkIndex,
      sample.scores[position] ?? 0,
      sample.breakCounts[position] ?? 0,
      sample.completedTurns[position] ?? 0,
      sample.completionReasons[position] ?? "",
      ...(stages[position] ?? []).flatMap((stage) =>
        STAGE_COLUMNS.map(({ valueOf }) => valueOf(stage)),
      ),
      ...labels.map((_label, column) => sample.allyUnitDamageTotals[position]?.[column] ?? 0),
      ...labels.map((_label, column) => sample.allyUnitBreakCounts[position]?.[column] ?? 0),
    ]
      .map(csvField)
      .join(","),
  );
  return [header, ...rows, ""].join("\n");
}

/** 統計サマリのJSON。日次ベスト指標を持たず、編成別の統計（`formations`）を持つ。 */
export function buildCombinedStatisticsSummaryJson(
  score: ScoreSampleReport,
  units: UnitStatisticsReport,
  formations: readonly StageStatistics[],
): string {
  return JSON.stringify(
    { ...scoreSummaryEntries(score), formations, ...unitSummaryEntries(units) },
    null,
    2,
  );
}

export function combinedExerciseExportFormat(
  aggregate: CombinedExerciseAggregate,
  labels: readonly AllyUnitLabel[],
  score: ScoreSampleReport,
): StatisticsExportFormat {
  return {
    csvFileName: `combined-exercise-runs-${score.completedRuns.toString()}.csv`,
    buildCsv: () => buildCombinedRunsCsv(aggregate, labels, score.seed),
    buildSummaryJson: (units) =>
      buildCombinedStatisticsSummaryJson(score, units, buildStageStatistics(aggregate.stages)),
  };
}
