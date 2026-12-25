import { useId } from "react";
import type { ReactNode } from "react";
import type {
  CombinedExerciseBreakRow,
  CombinedExerciseEscortDefeatRow,
  CombinedExerciseResultView,
} from "./combined-exercise-result-projector.js";
import styles from "./CombinedExerciseTables.module.css";

// docs/ui-design/01_UI要求・画面設計.md §7.6: 編成別の成績・ブレイク履歴・取り巻きの撃破。
// 文言と計算は`selectCombinedExerciseResultView`が持ち、ここは描画だけを担う。

export function Block({
  heading,
  children,
}: {
  readonly heading: string;
  readonly children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section className={styles["section"]} aria-labelledby={headingId}>
      <h3 id={headingId} className={styles["header"]}>
        {heading}
      </h3>
      {children}
    </section>
  );
}

function turnsText(turns: string, turnCount: number): string {
  return `${turns}（${String(turnCount)}ターン）`;
}

export function StageScoreTable({
  stages,
  total,
  negativeFormationNumbers,
}: Pick<CombinedExerciseResultView, "stages" | "total" | "negativeFormationNumbers">) {
  return (
    <Block heading="FORMATION SCORES / 編成別の成績">
      <div className={styles["scrollArea"]}>
        <table className={styles["table"]} aria-label="編成別の成績">
          <thead>
            <tr>
              <th scope="col">編成</th>
              <th scope="col">スコア</th>
              <th scope="col">割合</th>
              <th scope="col">ブレイク</th>
              <th scope="col">戦ったターン（通算）</th>
              <th scope="col">終了</th>
            </tr>
          </thead>
          <tbody>
            {stages.map((stage) => (
              <tr key={stage.formationNumber}>
                <th scope="row">{`編成${String(stage.formationNumber)}`}</th>
                <td className={styles["mono"]}>{stage.score.toLocaleString()}</td>
                <td className={styles["mono"]}>{stage.shareText}</td>
                <td className={styles["mono"]}>{stage.breakCount}</td>
                <td className={styles["mono"]}>{turnsText(stage.turns, stage.turnCount)}</td>
                <td>{stage.endReasonLabel}</td>
              </tr>
            ))}
            <tr className={styles["total"]}>
              <th scope="row">合計</th>
              <td className={styles["mono"]}>{total.score.toLocaleString()}</td>
              <td className={styles["mono"]}>{total.shareText}</td>
              <td className={styles["mono"]}>{total.breakCount}</td>
              <td className={styles["mono"]}>{turnsText(total.turns, total.turnCount)}</td>
              <td />
            </tr>
          </tbody>
        </table>
      </div>
      {negativeFormationNumbers.length > 0 ? (
        <p className={styles["note"]}>
          {`${negativeFormationNumbers.map((value) => `編成${String(value)}`).join("・")}のスコアが負なのは、ボスの回復がその編成のダメージを上回ったためです。`}
        </p>
      ) : null}
    </Block>
  );
}

export function BreakHistoryTable({
  breaks,
}: {
  readonly breaks: readonly CombinedExerciseBreakRow[];
}) {
  return (
    <Block heading="BREAK HISTORY / ブレイク履歴">
      {breaks.length === 0 ? (
        <p className={styles["note"]}>ブレイクは発生しませんでした。</p>
      ) : (
        <div className={styles["scrollArea"]}>
          <table className={styles["table"]} aria-label="ブレイク履歴">
            <thead>
              <tr>
                <th scope="col">回</th>
                <th scope="col">編成・ターン</th>
                <th scope="col">超過ダメージ</th>
                <th scope="col">累計スコア</th>
                <th scope="col">発生源</th>
              </tr>
            </thead>
            <tbody>
              {breaks.map((row) => (
                <tr key={row.breakNumber}>
                  <td className={styles["mono"]}>{row.breakNumber}</td>
                  <td>{row.when}</td>
                  <td className={styles["mono"]}>{row.overkillDamage.toLocaleString()}</td>
                  <td className={styles["mono"]}>{row.cumulativeScoreAtBreak.toLocaleString()}</td>
                  <td>{row.sourceLabel}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Block>
  );
}

export function EscortDefeatTable({
  escortDefeats,
}: {
  readonly escortDefeats: readonly CombinedExerciseEscortDefeatRow[];
}) {
  return (
    <Block heading="ESCORT DEFEATS / 取り巻きの撃破">
      {escortDefeats.length === 0 ? (
        <p className={styles["note"]}>撃破なし</p>
      ) : (
        <div className={styles["scrollArea"]}>
          <table className={styles["table"]} aria-label="取り巻きの撃破">
            <thead>
              <tr>
                <th scope="col">ユニット</th>
                <th scope="col">編成・ターン</th>
              </tr>
            </thead>
            <tbody>
              {escortDefeats.map((row) => (
                <tr key={row.battleUnitId}>
                  <td>{row.displayName}</td>
                  <td>{row.when}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Block>
  );
}
