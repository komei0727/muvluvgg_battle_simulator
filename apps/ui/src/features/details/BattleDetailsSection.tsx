import { useMemo, useState } from "react";
import { Tabs } from "../../components/Tabs.js";
import { buildRosterIndex } from "./event-formatters.js";
import { EventCausalityTree } from "./EventCausalityTree.js";
import { EventTimeline } from "./EventTimeline.js";
import { RawJsonView } from "./RawJsonView.js";
import { StateTransitionTable } from "./StateTransitionTable.js";
import { UnitActionStateSection } from "./UnitActionStateSection.js";
import { EffectTraceSection } from "../effect-trace/EffectTraceSection.js";
import { SkillTimelineSection } from "../skill-timeline/SkillTimelineSection.js";
import { ActionTraceSection } from "../action-trace/ActionTraceSection.js";
import type { LogLevel } from "../../entities/battle-draft.js";
import { selectRoster } from "../../entities/roster.js";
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
   * `unitRoster`由来を渡し、途中から出撃したユニットも全タブで名前を解決する（§8.9）。
   */
  readonly roster?: readonly RosterEntry[];
  /**
   * 戦術演習の画面からの応答。行動トレースのユニットの詳細でブレイク数を持つかを決める
   * （03_API・データ連携設計.md §12.5「演習の識別」）。
   */
  readonly exercise?: boolean;
}

type DetailsTab =
  | "events"
  | "transitions"
  | "json"
  | "actionState"
  | "causalityTree"
  | "effectTrace"
  | "skillTimeline"
  | "actionTrace";

// causalityTreeを"events"と"transitions"の間へ挿入すると、
// 既存e2e/keyboard.spec.tsが検証する「時系列イベント --ArrowRight--> 状態遷移」
// のtab隣接関係が崩れる。既存tabの相対順序を変更せず、末尾に追加する。
// skillTimeline（Issue #669）・actionTrace（01 §8.10）も同じ理由で末尾に追加する。
const TAB_ITEMS: readonly { readonly id: DetailsTab; readonly label: string }[] = [
  { id: "events", label: "時系列イベント" },
  { id: "transitions", label: "状態遷移" },
  { id: "json", label: "レスポンスJSON" },
  { id: "actionState", label: "ユニット状態" },
  { id: "causalityTree", label: "因果ツリー" },
  { id: "effectTrace", label: "効果トレース" },
  { id: "skillTimeline", label: "スキル時系列" },
  { id: "actionTrace", label: "行動トレース" },
];

const EMPTY_CATALOG: BattleSimulationCatalogResponse = {
  schemaVersion: 1,
  catalogRevision: "",
  units: [],
  memories: [],
};

// docs/ui-design/01_UI要求・画面設計.md §8, 04_コンポーネント・状態管理設計.md
// §2 BattleDetailsSection: イベント・状態遷移・JSONを1ページ内のtabで切り替
// える(UI-AC-010)。stateTransitionIndexを持つイベントから対応する状態遷移
// へ移動できる(§8.1)。
export function BattleDetailsSection({
  response,
  catalog,
  logLevel,
  roster: suppliedRoster,
  exercise = false,
}: BattleDetailsSectionProps) {
  const [activeTab, setActiveTab] = useState<DetailsTab>("events");
  const [highlightedTransitionIndex, setHighlightedTransitionIndex] = useState<number | undefined>(
    undefined,
  );

  const rosterEntries = useMemo(
    () => suppliedRoster ?? selectRoster(response, catalog ?? EMPTY_CATALOG),
    [suppliedRoster, response, catalog],
  );
  const roster = useMemo(() => buildRosterIndex(rosterEntries), [rosterEntries]);
  // スキル・効果の表示名（01_UI要求・画面設計.md §8.1「スキル・効果の表示名」）。失効等は
  // 付与イベントから付与元を引くため、戦闘全体のイベント列から1つ作って各タブへ渡す。
  const labeler = useMemo(
    () => createEffectLabeler(catalog, roster, response.events),
    [catalog, roster, response],
  );

  function jumpToTransition(index: number) {
    setHighlightedTransitionIndex(index);
    setActiveTab("transitions");
  }

  // ログ方針刷新2/3（Issue #464）: `SUMMARY`実行のレスポンスはイベント・状態遷移・
  // `finalState`を持たない。tabを出したままにすると5つとも「空だが正常」に見え、
  // 実行が失敗したのか設定の問題なのか画面から区別できない。案内へ置き換える。
  if (logLevel === "SUMMARY") {
    return (
      <div className={styles["panel"]}>
        <p className={styles["notice"]}>
          詳細ログモード（DETAILED）で実行すると、時系列イベント・状態遷移・因果ツリー・ユニット状態・効果トレース・スキル時系列・行動トレース・レスポンスJSONを閲覧できます。
        </p>
      </div>
    );
  }

  return (
    <div className={styles["panel"]}>
      <Tabs
        label="戦闘詳細"
        items={TAB_ITEMS}
        activeId={activeTab}
        onChange={(id) => {
          setActiveTab(id as DetailsTab);
        }}
      />
      {activeTab === "events" ? (
        <div role="tabpanel" id="tabpanel-events" aria-labelledby="tab-events">
          <EventTimeline
            events={response.events}
            roster={roster}
            labeler={labeler}
            onJumpToTransition={jumpToTransition}
          />
        </div>
      ) : null}
      {activeTab === "transitions" ? (
        <div role="tabpanel" id="tabpanel-transitions" aria-labelledby="tab-transitions">
          <StateTransitionTable
            transitions={response.stateTransitions}
            roster={roster}
            labeler={labeler}
            {...(highlightedTransitionIndex !== undefined
              ? { highlightedIndex: highlightedTransitionIndex }
              : {})}
          />
        </div>
      ) : null}
      {activeTab === "json" ? (
        <div role="tabpanel" id="tabpanel-json" aria-labelledby="tab-json">
          <RawJsonView value={response} />
        </div>
      ) : null}
      {activeTab === "actionState" ? (
        <div role="tabpanel" id="tabpanel-actionState" aria-labelledby="tab-actionState">
          <UnitActionStateSection
            response={response}
            logLevel={logLevel}
            roster={rosterEntries}
            {...(catalog !== undefined ? { catalog } : {})}
          />
        </div>
      ) : null}
      {activeTab === "causalityTree" ? (
        <div role="tabpanel" id="tabpanel-causalityTree" aria-labelledby="tab-causalityTree">
          <EventCausalityTree events={response.events} roster={roster} labeler={labeler} />
        </div>
      ) : null}
      {activeTab === "effectTrace" ? (
        <div role="tabpanel" id="tabpanel-effectTrace" aria-labelledby="tab-effectTrace">
          <EffectTraceSection
            response={response}
            roster={roster}
            {...(catalog !== undefined ? { catalog } : {})}
          />
        </div>
      ) : null}
      {activeTab === "skillTimeline" ? (
        <div role="tabpanel" id="tabpanel-skillTimeline" aria-labelledby="tab-skillTimeline">
          <SkillTimelineSection events={response.events} roster={roster} labeler={labeler} />
        </div>
      ) : null}
      {activeTab === "actionTrace" ? (
        <div role="tabpanel" id="tabpanel-actionTrace" aria-labelledby="tab-actionTrace">
          <ActionTraceSection
            response={response}
            roster={roster}
            labeler={labeler}
            {...(catalog?.effects !== undefined ? { effects: catalog.effects } : {})}
            exercise={exercise}
            onJumpToTransition={jumpToTransition}
          />
        </div>
      ) : null}
    </div>
  );
}
