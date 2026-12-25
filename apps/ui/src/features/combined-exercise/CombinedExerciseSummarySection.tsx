import { useMemo } from "react";
import type { CombinedExerciseRosterEntry } from "../../entities/roster.js";
import type {
  BattleSimulationCatalogResponse,
  CombinedExerciseResponse,
} from "../../shared/api/api-contract.js";
import { BattleSummarySection } from "../summary/BattleSummarySection.js";
import { selectCombinedExerciseResultView } from "./combined-exercise-result-projector.js";
import { BreakHistoryTable, EscortDefeatTable, StageScoreTable } from "./CombinedExerciseTables.js";
import styles from "./CombinedExerciseSummarySection.module.css";

export interface CombinedExerciseSummarySectionProps {
  readonly response: CombinedExerciseResponse;
  readonly roster: readonly CombinedExerciseRosterEntry[];
  readonly catalog?: BattleSimulationCatalogResponse;
  readonly imageMap?: Readonly<Record<string, string>>;
}

// docs/ui-design/01_UI要求・画面設計.md §7.6（UI-AC-086）: 結果ヘッダー・編成別の成績・
// ブレイク履歴・取り巻きの撃破・ユニット別表。ユニット別表は他のモードと同じ部品へ
// `unitRoster`由来のRosterを渡す。
export function CombinedExerciseSummarySection({
  response,
  roster,
  catalog,
  imageMap,
}: CombinedExerciseSummarySectionProps) {
  const view = useMemo(
    () => selectCombinedExerciseResultView(response, catalog),
    [response, catalog],
  );
  return (
    <BattleSummarySection
      response={response}
      roster={roster}
      {...(catalog !== undefined ? { catalog } : {})}
      {...(imageMap !== undefined ? { imageMap } : {})}
      header={
        <>
          <div className={styles["strip"]}>
            <div className={styles["cell"]}>
              <span className={styles["label"]}>TOTAL SCORE</span>
              <div role="group" aria-label="総スコア" className={styles["scoreValue"]}>
                {view.totalScore.toLocaleString()}
              </div>
            </div>
            <div className={styles["cell"]}>
              <span className={styles["label"]}>BREAK COUNT</span>
              <div role="group" aria-label="ブレイク回数" className={styles["value"]}>
                {view.breakCount.toLocaleString()}
              </div>
            </div>
            <div className={styles["cell"]}>
              <span className={styles["label"]}>COMPLETED TURN</span>
              <div className={styles["monoValue"]}>
                {`${String(view.completedTurn)} / ${String(view.turnLimit)}`}
              </div>
            </div>
            <div className={styles["cell"]}>
              <span className={styles["label"]}>COMPLETION REASON</span>
              <div className={styles["value"]}>{view.completionReasonLabel}</div>
            </div>
            <div className={styles["cell"]}>
              <span className={styles["label"]}>ENCOUNTER</span>
              <div className={styles["value"]}>{view.encounterName}</div>
            </div>
            <div className={styles["cell"]}>
              <span className={styles["label"]}>BATTLE ID</span>
              <div className={styles["monoValue"]}>{view.battleId}</div>
            </div>
            <div className={styles["cell"]}>
              <span className={styles["label"]}>CATALOG REVISION</span>
              <div className={styles["monoValue"]}>{view.catalogRevision}</div>
            </div>
          </div>
          <StageScoreTable
            stages={view.stages}
            total={view.total}
            negativeFormationNumbers={view.negativeFormationNumbers}
          />
          <BreakHistoryTable breaks={view.breaks} />
          <EscortDefeatTable escortDefeats={view.escortDefeats} />
        </>
      }
    />
  );
}
