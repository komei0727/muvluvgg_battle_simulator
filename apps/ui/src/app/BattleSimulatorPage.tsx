import { useCallback, useMemo, useState } from "react";
import { AppShell } from "../components/AppShell.js";
import { Button } from "../components/Button.js";
import { Panel } from "../components/Panel.js";
import { AccessKeyForm } from "../features/access-key/AccessKeyForm.js";
import { useAccessKeyGate } from "../features/access-key/use-access-key-gate.js";
import { ApiAccessContext, type ApiAccess } from "../shared/api/access-key.js";
import type { BattleMode } from "../entities/battle-mode.js";
import type {
  CombinedExerciseRequest,
  CombinedExerciseResponse,
  TacticalExerciseRequest,
  TacticalExerciseResponse,
  TotalWarRequest,
  TotalWarResponse,
} from "../shared/api/api-contract.js";
import { ModeTabs } from "../features/exercise/ModeTabs.js";
import type { SelectionDialogState } from "../features/formation/formation-reducer.js";
import { usePlayerEnhancementPersistence } from "../features/formation/use-player-enhancement-persistence.js";
import type { UseFormationStatPreviewOptions } from "../features/formation/use-formation-stat-preview.js";
import type { UseCatalogLoaderOptions } from "../features/catalog-selection/catalog-loader.js";
import { useCatalogLoader } from "../features/catalog-selection/catalog-loader.js";
import type { UseSimulationExecutionOptions } from "../features/simulation/use-simulation-execution.js";
import type { UseCombinedExerciseStatisticsRunOptions } from "../features/combined-exercise/use-combined-exercise-statistics-run.js";
import type { UseExerciseStatisticsRunOptions } from "../features/exercise/use-exercise-statistics-run.js";

import { CombinedExerciseMode } from "./CombinedExerciseMode.js";
import { NormalBattleMode } from "./NormalBattleMode.js";
import { TacticalExerciseMode } from "./TacticalExerciseMode.js";
import { TotalWarMode } from "./TotalWarMode.js";
import { resolveManualUrl } from "../lib/manual-url.js";

export interface BattleSimulatorPageProps {
  readonly apiBaseUrl: string;
  readonly buildRevision?: string;
  readonly getCatalogImpl?: UseCatalogLoaderOptions["getCatalogImpl"];
  readonly simulateImpl?: UseSimulationExecutionOptions["simulateImpl"];
  readonly simulateTacticalExerciseImpl?: UseSimulationExecutionOptions<
    TacticalExerciseRequest,
    TacticalExerciseResponse
  >["simulateImpl"];
  readonly simulateCombinedExerciseImpl?: UseSimulationExecutionOptions<
    CombinedExerciseRequest,
    CombinedExerciseResponse
  >["simulateImpl"];
  readonly simulateTotalWarImpl?: UseSimulationExecutionOptions<
    TotalWarRequest,
    TotalWarResponse
  >["simulateImpl"];
  readonly previewFormationStatsImpl?: UseFormationStatPreviewOptions["previewImpl"];
  readonly evaluateTacticalExerciseImpl?: UseExerciseStatisticsRunOptions["evaluateImpl"];
  readonly evaluateCombinedExerciseImpl?: UseCombinedExerciseStatisticsRunOptions["evaluateImpl"];
}

/**
 * モード選択・Catalog取得・味方の共有育成データ（学園レベル・レベルリンク・
 * ユニット強化）だけを持つ（REF-059 / Issue #604）。編成draft・実行状態・
 * 統計実行はモード別コンテナ（`NormalBattleMode`／`TacticalExerciseMode`／
 * `CombinedExerciseMode`／`TotalWarMode`）が持つ。
 *
 * 各コンテナは常時マウントしたまま、非活性時は`active=false`でnullを返すだけに
 * する——実行状態・統計実行はlocalStorageへ永続化されないため、タブ切替でアン
 * マウントすると再訪時に消えてしまう（`UI-CT-032`）。
 */
export function BattleSimulatorPage({
  apiBaseUrl,
  buildRevision,
  getCatalogImpl,
  simulateImpl,
  simulateTacticalExerciseImpl,
  simulateCombinedExerciseImpl,
  simulateTotalWarImpl,
  previewFormationStatsImpl,
  evaluateTacticalExerciseImpl,
  evaluateCombinedExerciseImpl,
}: BattleSimulatorPageProps) {
  const accessKeyGate = useAccessKeyGate();
  const catalogLoader = useCatalogLoader(apiBaseUrl, {
    ...(getCatalogImpl !== undefined ? { getCatalogImpl } : {}),
    ...(accessKeyGate.accessKey !== undefined ? { accessKey: accessKeyGate.accessKey } : {}),
    accessKeyGeneration: accessKeyGate.generation,
    onUnauthorized: accessKeyGate.reportUnauthorized,
  });
  const apiAccess = useMemo<ApiAccess>(
    () => ({
      accessKey: accessKeyGate.accessKey,
      generation: accessKeyGate.generation,
      onUnauthorized: accessKeyGate.reportUnauthorized,
    }),
    [accessKeyGate.accessKey, accessKeyGate.generation, accessKeyGate.reportUnauthorized],
  );
  // UI-AC-018: 戦術演習を既定モードにする。
  const [mode, setMode] = useState<BattleMode>("exercise");
  // UI-AC-034: プレビューの表示モード。編成の内容ではなく見え方なので、
  // formation-reducerのstateへ入れず保存対象にもしない。両陣営・全枠で共有する。
  const [showBaseStats, setShowBaseStats] = useState(false);
  // ダイアログ選択状態はモードに紐づかないPageのlocal state
  // （04_コンポーネント・状態管理設計.md §4、REF-058 / Issue #603）。
  // どのモードのcontainerを起点に開いたかに関わらず、開閉のON/OFFだけをここが持つ。
  const [selectionDialog, setSelectionDialog] = useState<SelectionDialogState>({ kind: "closed" });
  const closeSelectionDialog = useCallback(() => {
    setSelectionDialog({ kind: "closed" });
  }, []);

  const catalog = catalogLoader.state;
  // 味方の学園レベル・レベルリンク・ユニット強化はモードに依らない単一slice
  // （REF-058 / Issue #603）。モード別コンテナへは`withPlayerEnhancement`で重ね合わせる。
  const playerEnhancement = usePlayerEnhancementPersistence(catalog);

  return (
    <AppShell
      manualHref={resolveManualUrl(import.meta.env.BASE_URL)}
      {...(buildRevision !== undefined ? { buildRevision } : {})}
      {...(accessKeyGate.keySaved
        ? {
            systemStatus: (
              <Button variant="ghost" onClick={accessKeyGate.reset}>
                アクセスキーを再設定
              </Button>
            ),
          }
        : {})}
    >
      {accessKeyGate.status !== "unknown" ? (
        <Panel step="00" title="API接続" meta="ACCESS KEY">
          <AccessKeyForm status={accessKeyGate.status} onSubmit={accessKeyGate.submit} />
        </Panel>
      ) : null}
      <ApiAccessContext.Provider value={apiAccess}>
        <ModeTabs
          mode={mode}
          onChange={(nextMode) => {
            setMode(nextMode);
            closeSelectionDialog();
          }}
        />

        <NormalBattleMode
          active={mode === "battle"}
          apiBaseUrl={apiBaseUrl}
          catalog={catalog}
          onReloadCatalog={catalogLoader.reload}
          showBaseStats={showBaseStats}
          onShowBaseStatsChange={setShowBaseStats}
          playerEnhancement={playerEnhancement}
          selectionDialog={selectionDialog}
          onRequestSelectionDialog={setSelectionDialog}
          onCloseSelectionDialog={closeSelectionDialog}
          {...(simulateImpl !== undefined ? { simulateImpl } : {})}
          {...(previewFormationStatsImpl !== undefined ? { previewFormationStatsImpl } : {})}
        />
        <TacticalExerciseMode
          active={mode === "exercise"}
          apiBaseUrl={apiBaseUrl}
          catalog={catalog}
          onReloadCatalog={catalogLoader.reload}
          showBaseStats={showBaseStats}
          onShowBaseStatsChange={setShowBaseStats}
          playerEnhancement={playerEnhancement}
          selectionDialog={selectionDialog}
          onRequestSelectionDialog={setSelectionDialog}
          onCloseSelectionDialog={closeSelectionDialog}
          {...(simulateTacticalExerciseImpl !== undefined ? { simulateTacticalExerciseImpl } : {})}
          {...(previewFormationStatsImpl !== undefined ? { previewFormationStatsImpl } : {})}
          {...(evaluateTacticalExerciseImpl !== undefined ? { evaluateTacticalExerciseImpl } : {})}
        />
        <CombinedExerciseMode
          active={mode === "combinedExercise"}
          apiBaseUrl={apiBaseUrl}
          catalog={catalog}
          onReloadCatalog={catalogLoader.reload}
          showBaseStats={showBaseStats}
          onShowBaseStatsChange={setShowBaseStats}
          playerEnhancement={playerEnhancement}
          selectionDialog={selectionDialog}
          onRequestSelectionDialog={setSelectionDialog}
          onCloseSelectionDialog={closeSelectionDialog}
          {...(simulateCombinedExerciseImpl !== undefined ? { simulateCombinedExerciseImpl } : {})}
          {...(evaluateCombinedExerciseImpl !== undefined ? { evaluateCombinedExerciseImpl } : {})}
          {...(previewFormationStatsImpl !== undefined ? { previewFormationStatsImpl } : {})}
        />
        <TotalWarMode
          active={mode === "totalWar"}
          apiBaseUrl={apiBaseUrl}
          catalog={catalog}
          onReloadCatalog={catalogLoader.reload}
          showBaseStats={showBaseStats}
          onShowBaseStatsChange={setShowBaseStats}
          playerEnhancement={playerEnhancement}
          selectionDialog={selectionDialog}
          onRequestSelectionDialog={setSelectionDialog}
          onCloseSelectionDialog={closeSelectionDialog}
          {...(simulateTotalWarImpl !== undefined ? { simulateTotalWarImpl } : {})}
          {...(previewFormationStatsImpl !== undefined ? { previewFormationStatsImpl } : {})}
        />
      </ApiAccessContext.Provider>
    </AppShell>
  );
}
