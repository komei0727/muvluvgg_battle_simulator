import { useId, useState } from "react";
import type { SyntheticEvent } from "react";
import { Block } from "./CombinedExerciseTables.js";
import tableStyles from "./CombinedExerciseTables.module.css";
import { buildStageStatistics, selectReplayCandidates } from "./combined-exercise-statistics.js";
import type { ReplayCandidate, StageStatistics } from "./combined-exercise-statistics.js";
import type { CombinedExerciseAggregate } from "./use-combined-exercise-statistics-run.js";
import styles from "./CombinedExerciseStatistics.module.css";
import { ExerciseStatisticsSummary } from "../exercise-stats/ExerciseStatisticsSummary.js";
import type { ScoreSampleReport } from "../exercise-stats/statistics-report.js";
import { Button } from "../../components/Button.js";
import { combinedExerciseCompletionLabelOf } from "../../entities/combined-exercise.js";

export interface CombinedExerciseStatisticsProps {
  readonly aggregate: CombinedExerciseAggregate;
  readonly score: ScoreSampleReport;
  readonly replayDisabled: boolean;
  readonly onReplay: (runIndex: number) => void;
}

function formatScore(value: number): string {
  return Math.round(value).toLocaleString();
}

function StageStatisticsTable({ stages }: { readonly stages: readonly StageStatistics[] }) {
  return (
    <Block heading="FORMATION STATISTICS / 編成別の統計">
      <div className={tableStyles["scrollArea"]}>
        <table className={tableStyles["table"]} aria-label="編成別の統計">
          <thead>
            <tr>
              <th scope="col">編成</th>
              <th scope="col">平均スコア</th>
              <th scope="col">中央値</th>
              <th scope="col">標準偏差</th>
              <th scope="col">P05 / P95</th>
              <th scope="col">平均ブレイク</th>
              <th scope="col">全滅率</th>
              <th scope="col">平均終了ターン（編成内）</th>
            </tr>
          </thead>
          <tbody>
            {stages.map(({ formationNumber, score, breakMean, defeatRate, meanTurns }) => (
              <tr key={formationNumber}>
                <th scope="row">{`編成${formationNumber.toString()}`}</th>
                <td className={tableStyles["mono"]}>{formatScore(score.mean)}</td>
                <td className={tableStyles["mono"]}>{formatScore(score.median)}</td>
                <td className={tableStyles["mono"]}>
                  {score.stdev === null ? "―" : formatScore(score.stdev)}
                </td>
                <td className={tableStyles["mono"]}>
                  {`${formatScore(score.p05)} / ${formatScore(score.p95)}`}
                </td>
                <td className={tableStyles["mono"]}>{breakMean.toFixed(2)}</td>
                <td className={tableStyles["mono"]}>{`${(defeatRate * 100).toFixed(1)}%`}</td>
                <td className={tableStyles["mono"]}>{meanTurns.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Block>
  );
}

const CANDIDATE_LABELS: Readonly<Record<ReplayCandidate["kind"], string>> = {
  highest: "最高",
  median: "中央",
  lowest: "最低",
};

function ReplaySection({
  aggregate,
  replayDisabled,
  onReplay,
}: Pick<CombinedExerciseStatisticsProps, "aggregate" | "replayDisabled" | "onReplay">) {
  const inputId = useId();
  const errorId = useId();
  const [entered, setEntered] = useState("");
  const [rejected, setRejected] = useState(false);
  // 再生できる番号は集計に入った試行だけにする。完了しなかった番号も同じ乱数列で実行できるが、
  // 統計の画面に対応する値が無く、再生の結果と見比べられない。
  const lastRunIndex = aggregate.runs.at(-1)?.runIndex ?? 0;

  function handleSubmit(event: SyntheticEvent) {
    event.preventDefault();
    const runIndex = entered === "" ? undefined : Number(entered);
    const target = aggregate.runs.find((run) => run.runIndex === runIndex);
    setRejected(target === undefined);
    if (target !== undefined) {
      onReplay(target.runIndex);
    }
  }

  return (
    <Block heading="REPLAY / 試行の再生">
      <div className={styles["replay"]}>
        <p className={styles["hint"]}>
          {
            "選んだ試行を同じ乱数で実行し直し、単一実行と同じ画面で行動トレースまで確かめられます。統計を実行したときの編成を使います。"
          }
        </p>
        <ul className={styles["candidates"]}>
          {selectReplayCandidates(aggregate).map(({ kind, runIndex, score }) => (
            <li key={kind} className={styles["candidate"]}>
              <span className={styles["kind"]}>{CANDIDATE_LABELS[kind]}</span>
              <span className={styles["score"]}>{score.toLocaleString()}</span>
              <span className={styles["runIndex"]}>{`試行${runIndex.toString()}`}</span>
              <Button
                variant="secondary"
                disabled={replayDisabled}
                aria-label={`${CANDIDATE_LABELS[kind]}の試行${runIndex.toString()}を再生`}
                onClick={() => {
                  onReplay(runIndex);
                }}
              >
                この試行を再生
              </Button>
            </li>
          ))}
        </ul>
        <form className={styles["chooser"]} noValidate onSubmit={handleSubmit}>
          <label htmlFor={inputId}>試行番号</label>
          <input
            id={inputId}
            type="number"
            min={0}
            max={lastRunIndex}
            value={entered}
            disabled={replayDisabled}
            aria-invalid={rejected}
            aria-describedby={rejected ? errorId : undefined}
            onChange={(event) => {
              setEntered(event.target.value);
              setRejected(false);
            }}
          />
          <Button type="submit" variant="secondary" disabled={replayDisabled}>
            番号を指定して再生
          </Button>
          {rejected ? (
            <p id={errorId} className={styles["error"]}>
              {`集計に入った試行の番号（0〜${lastRunIndex.toString()}）を入力してください。`}
            </p>
          ) : null}
        </form>
      </div>
    </Block>
  );
}

/**
 * 複合戦術演習の統計サマリ（Panel 02、01_UI要求・画面設計.md §7.7）。全体の統計は戦術演習の
 * 部品をそのまま使い、編成別の統計と試行の再生を加える。日次ベスト指標は「1日5回の最大」を
 * 前提にするため出さない。
 */
export function CombinedExerciseStatistics({
  aggregate,
  score,
  replayDisabled,
  onReplay,
}: CombinedExerciseStatisticsProps) {
  return (
    <div>
      <ExerciseStatisticsSummary
        report={score}
        completionLabelOf={combinedExerciseCompletionLabelOf}
      />
      <StageStatisticsTable stages={buildStageStatistics(aggregate.stages)} />
      <ReplaySection aggregate={aggregate} replayDisabled={replayDisabled} onReplay={onReplay} />
    </div>
  );
}
