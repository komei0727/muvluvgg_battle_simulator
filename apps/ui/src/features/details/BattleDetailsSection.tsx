import { useMemo, useState } from "react";
import { Button } from "../../components/Button.js";
import { buildRosterIndex } from "./event-formatters.js";
import { ActionTraceSection } from "../action-trace/ActionTraceSection.js";
import type { FormationStage } from "../../entities/combined-exercise.js";
import type { LogLevel } from "../../entities/battle-draft.js";
import { selectRoster } from "../../entities/roster.js";
import { downloadTextFile } from "../../lib/download-text-file.js";
import { createEffectLabeler } from "../../lib/effect-display-label.js";
import type { RosterEntry } from "../../entities/roster.js";
import type {
  BattleLogResponse,
  BattleSimulationCatalogResponse,
} from "../../shared/api/api-contract.js";

import styles from "./BattleDetailsSection.module.css";

export interface BattleDetailsSectionProps {
  readonly response: BattleLogResponse;
  readonly catalog?: BattleSimulationCatalogResponse;
  readonly logLevel: LogLevel;
  /**
   * 表示用Roster。省略時は`initialState`から作る（通常戦闘・戦術演習）。総力戦は
   * `unitRoster`由来を渡し、途中から出撃したユニットも名前で解決する（§8.9）。
   */
  readonly roster?: readonly RosterEntry[];
  /**
   * 戦術演習の画面からの応答。行動トレースのユニットの詳細でブレイク数を持つかを決める
   * （03_API・データ連携設計.md §12.5「演習の識別」）。
   */
  readonly exercise?: boolean;
  /**
   * 複合戦術演習の編成別の成績（`result.stages`）。渡されたときだけ、行動トレースのターンを
   * 編成内と通算の両方で出し、編成の区切り・ボスを複合戦術演習の規則で示す（§8.11）。
   */
  readonly formationStages?: readonly FormationStage[];
}

const EMPTY_CATALOG: BattleSimulationCatalogResponse = {
  schemaVersion: 1,
  catalogRevision: "",
  units: [],
  memories: [],
};

// docs/ui-design/01_UI要求・画面設計.md §8, 04_コンポーネント・状態管理設計.md
// §2 BattleDetailsSection: 戦闘詳細は行動トレース1画面とし、応答そのものは
// JSONのダウンロードでだけ持ち出す。
export function BattleDetailsSection({
  response,
  catalog,
  logLevel,
  roster: suppliedRoster,
  exercise = false,
  formationStages,
}: BattleDetailsSectionProps) {
  const [downloadFailed, setDownloadFailed] = useState(false);
  const rosterEntries = useMemo(
    () => suppliedRoster ?? selectRoster(response, catalog ?? EMPTY_CATALOG),
    [suppliedRoster, response, catalog],
  );
  const roster = useMemo(() => buildRosterIndex(rosterEntries), [rosterEntries]);
  // スキル・効果の表示名（01_UI要求・画面設計.md §8.10「スキル・効果の表示名」）。失効等は
  // 付与イベントから付与元を引くため、戦闘全体のイベント列から1つ作って渡す。
  const labeler = useMemo(
    () => createEffectLabeler(catalog, roster, response.events),
    [catalog, roster, response],
  );

  // ログ方針刷新2/3（Issue #464）: `SUMMARY`実行のレスポンスはイベント・状態遷移・
  // `finalState`を持たない。行動トレースを出したままにすると「空だが正常」に見え、
  // 実行が失敗したのか設定の問題なのか画面から区別できない。案内へ置き換える。
  if (logLevel === "SUMMARY") {
    return (
      <div className={styles["panel"]}>
        <p className={styles["notice"]}>
          詳細ログ（DETAILED）で実行すると行動トレースを閲覧できます。
        </p>
      </div>
    );
  }

  function handleDownloadJson() {
    const started = downloadTextFile(
      `${response.battleId}.json`,
      "application/json",
      JSON.stringify(response, null, 2),
    );
    setDownloadFailed(!started);
  }

  return (
    <div className={styles["panel"]}>
      <div className={styles["toolbar"]}>
        <Button variant="secondary" onClick={handleDownloadJson}>
          JSONをダウンロード
        </Button>
        {downloadFailed ? (
          <span className={styles["status"]}>この環境ではダウンロードを開始できませんでした。</span>
        ) : null}
      </div>
      <ActionTraceSection
        response={response}
        roster={roster}
        labeler={labeler}
        {...(catalog?.effects !== undefined ? { effects: catalog.effects } : {})}
        exercise={exercise}
        {...(formationStages !== undefined ? { formationStages } : {})}
      />
    </div>
  );
}
