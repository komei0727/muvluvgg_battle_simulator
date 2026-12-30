import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Button } from "../components/Button.js";
import { Panel } from "../components/Panel.js";
import type { CatalogLoadState } from "../features/catalog-selection/catalog-loader.js";
import {
  definitionImageMap,
  memoryImageMap,
  unitImageMap,
} from "../features/catalog-selection/definition-image-map.js";
import type { CombinedExerciseDraft } from "../features/combined-exercise/combined-exercise-draft.js";
import { validateCombinedExerciseDraft } from "../features/combined-exercise/combined-exercise-draft-validation.js";
import { combinedExerciseReducer } from "../features/combined-exercise/combined-exercise-reducer.js";
import {
  buildCombinedExerciseReplay,
  buildCombinedExerciseRequest,
  combinedExerciseSignature,
  isReplayRevisionMismatch,
  mapCombinedExerciseEvaluationViolations,
  mapCombinedExerciseServerViolations,
} from "../features/combined-exercise/combined-exercise-request-mapper.js";
import { selectDefaultEncounterId } from "../features/combined-exercise/encounter-options.js";
import { describeCombinedExerciseResult } from "../features/combined-exercise/combined-exercise-result-projector.js";
import {
  combinedExerciseExportFormat,
  resolveCombinedUnitLabels,
} from "../features/combined-exercise/combined-exercise-statistics.js";
import { CombinedExerciseResultPanels } from "../features/combined-exercise/CombinedExerciseResultPanels.js";
import { CombinedExerciseStatistics } from "../features/combined-exercise/CombinedExerciseStatistics.js";
import { useCombinedExerciseStatisticsRun } from "../features/combined-exercise/use-combined-exercise-statistics-run.js";
import type { UseCombinedExerciseStatisticsRunOptions } from "../features/combined-exercise/use-combined-exercise-statistics-run.js";
import { EncounterPanel } from "../features/combined-exercise/EncounterPanel.js";
import {
  createPersistedCombinedExerciseState,
  useCombinedExercisePersistence,
} from "../features/combined-exercise/use-combined-exercise-persistence.js";
import { StatisticsRunFeedback } from "../features/exercise/StatisticsRunFeedback.js";
import { buildScoreSampleReport } from "../features/exercise-stats/statistics-report.js";
import { UnitStatisticsSection } from "../features/exercise-stats/UnitStatisticsSection.js";
import { selectCanSubmit } from "../features/formation/draft-validation.js";
import { withPlayerEnhancement } from "../features/formation/effective-draft.js";
import { BattleSetupLayout } from "../features/formation/BattleSetupLayout.js";
import { ExecutionParameterForm } from "../features/formation/ExecutionParameterForm.js";
import type { ExerciseExecutionFormProps } from "../features/formation/ExecutionParameterForm.js";
import { FormationEditor } from "../features/formation/FormationEditor.js";
import { FormationResetControls } from "../features/formation/FormationResetControls.js";
import type { SelectionDialogState } from "../features/formation/formation-reducer.js";
import { StatPreviewModeToggle } from "../features/formation/StatPreviewModeToggle.js";
import { SubmitControls } from "../features/formation/SubmitControls.js";
import {
  canOpenUnitEnhancementDialog,
  enhancementForSide,
  MAX_COMBINED_EXERCISE_RUN_COUNT,
  memorySlotsForSide,
  slotsForSide,
} from "../features/formation/types.js";
import type { UnitSlotBadge } from "../features/formation/UnitSlot.js";
import type { UseFormationStatPreviewOptions } from "../features/formation/use-formation-stat-preview.js";
import { useFormationStatPreview } from "../features/formation/use-formation-stat-preview.js";
import type { PlayerEnhancementPersistence } from "../features/formation/use-player-enhancement-persistence.js";
import { ValidationSummary } from "../features/formation/ValidationSummary.js";
import { sideSignatureOf } from "../features/saved-formations/load-notices.js";
import { SavedFormationsDialog } from "../features/saved-formations/SavedFormationsDialog.js";
import {
  loadNoticeProps,
  useSavedFormationEntry,
} from "../features/saved-formations/use-saved-formation-entry.js";
import {
  selectDisplayedSuccess,
  selectIsCatalogRevisionMismatch,
  selectIsResultDirty,
  withoutPreviousSuccess,
} from "../features/simulation/execution-reducer.js";
import { SubmissionFeedback } from "../features/simulation/SubmissionFeedback.js";
import type { UseSimulationExecutionOptions } from "../features/simulation/use-simulation-execution.js";
import { useSimulationExecution } from "../features/simulation/use-simulation-execution.js";
import { FormationTabs } from "../features/total-war/FormationTabs.js";
import { reappearanceSlotId, selectAppearanceNumbers } from "../features/total-war/reappearance.js";
import { FORMATION_INDICES } from "../features/total-war/total-war-draft.js";
import type { FormationIndex } from "../features/total-war/total-war-draft.js";
import type { FormationSlotMap } from "../features/total-war/total-war-request-mapper.js";
import {
  formationHasErrors,
  labelTotalWarViolations,
  violationsForFormation,
} from "../features/total-war/total-war-view.js";
import type { BattleDraft, Side } from "../entities/battle-draft.js";
import {
  COMBINED_EXERCISE_FORMATION_TURN_LIMIT,
  COMBINED_EXERCISE_TURN_LIMIT,
  reappearanceLabelOf,
} from "../entities/combined-exercise.js";
import type { UiViolation } from "../entities/violation.js";
import { simulateCombinedExercise } from "../shared/api/api-client.js";
import type {
  CombinedExerciseRequest,
  CombinedExerciseResponse,
} from "../shared/api/api-contract.js";

import { SelectionDialogs } from "./SelectionDialogs.js";
import styles from "./CombinedExerciseMode.module.css";

const COMBINED_EXERCISE_ENDPOINT = "POST /api/v1/combined-exercise-simulations";

const FIXED_TURN_LIMIT_TEXT = `1編成${String(COMBINED_EXERCISE_FORMATION_TURN_LIMIT)}ターン・最大${String(COMBINED_EXERCISE_TURN_LIMIT)}ターン固定`;

// プレビューAPIは1編成ずつしか受け取らず、再登場の補正を計算できない。
const REAPPEARANCE_PREVIEW_NOTE = "再登場による補正は含みません";

const REPLAY_REVISION_MISMATCH_GUIDANCE = "統計を実行したときと版が違うため再生できません。";

const NO_VIOLATIONS: readonly UiViolation[] = [];

/** 統計実行モードの結果領域が出すもの。再生は統計の状態を変えず、表示だけを切り替える。 */
type StatisticsView =
  | { readonly kind: "statistics" }
  | { readonly kind: "replay"; readonly runIndex: number };

const STATISTICS_VIEW: StatisticsView = { kind: "statistics" };

export interface CombinedExerciseModeProps {
  /** REF-059: `NormalBattleMode`と同じ理由でアンマウントしない（`NormalBattleMode.tsx`参照）。 */
  readonly active: boolean;
  readonly apiBaseUrl: string;
  readonly catalog: CatalogLoadState;
  readonly onReloadCatalog: () => void;
  readonly showBaseStats: boolean;
  readonly onShowBaseStatsChange: (value: boolean) => void;
  readonly playerEnhancement: PlayerEnhancementPersistence;
  readonly selectionDialog: SelectionDialogState;
  readonly onRequestSelectionDialog: (
    selection: Exclude<SelectionDialogState, { kind: "closed" }>,
  ) => void;
  readonly onCloseSelectionDialog: () => void;
  readonly simulateCombinedExerciseImpl?: UseSimulationExecutionOptions<
    CombinedExerciseRequest,
    CombinedExerciseResponse
  >["simulateImpl"];
  readonly previewFormationStatsImpl?: UseFormationStatPreviewOptions["previewImpl"];
  readonly evaluateCombinedExerciseImpl?: UseCombinedExerciseStatisticsRunOptions["evaluateImpl"];
}

/** 1編成ぶんの対応表。編成を複数持つこのモードでは使わない。 */
const NO_SLOT_KEYS = {
  allyUnitSlotKeys: [],
  enemyUnitSlotKeys: [],
  allyMemorySlotKeys: [],
  enemyMemorySlotKeys: [],
  allyGearSlotIndices: [],
  enemyGearSlotIndices: [],
} as const;

/** 表示中の編成の枠のうち、2回目以降の登場（R-CEX-02 #1）に当たる枠へバッジを付ける。 */
function reappearanceBadges(
  appearanceNumbers: ReadonlyMap<string, number>,
  displayed: BattleDraft,
  index: FormationIndex,
): ReadonlyMap<string, UnitSlotBadge> {
  return new Map(
    slotsForSide(displayed, "ally").flatMap(({ slotKey }) => {
      const appearanceNumber = appearanceNumbers.get(reappearanceSlotId(index, slotKey));
      const label =
        appearanceNumber === undefined ? undefined : reappearanceLabelOf(appearanceNumber);
      return label === undefined
        ? []
        : [[slotKey, { label, previewNote: REAPPEARANCE_PREVIEW_NOTE }] as const];
    }),
  );
}

/**
 * 複合戦術演習モード（UI-UC-008）。固定編成のIDと味方3組の編成draft
 * （`combinedExerciseReducer`）・実行state・ステータスプレビューを自身のsliceとして持ち、
 * 他モードのdraftと実行stateに触れない（UI-CMP-059）。味方の編成エディタ・編成タブ・
 * 選択ダイアログは総力戦の味方側と同じ部品を使い、敵は固定編成を読み取り専用で出す。
 */
export function CombinedExerciseMode({
  active,
  apiBaseUrl,
  catalog,
  onReloadCatalog,
  showBaseStats,
  onShowBaseStatsChange,
  playerEnhancement,
  selectionDialog,
  onRequestSelectionDialog,
  onCloseSelectionDialog,
  simulateCombinedExerciseImpl,
  previewFormationStatsImpl,
  evaluateCombinedExerciseImpl,
}: CombinedExerciseModeProps) {
  const [state, dispatch] = useReducer(
    combinedExerciseReducer,
    undefined,
    createPersistedCombinedExerciseState,
  );
  const activeFormation = state.activeFormation;
  const readyCatalog = catalog.status === "ready" ? catalog.response : undefined;

  // 味方の陣営強化・ユニット強化は手持ちデータだけが持つ。固定編成は利用者が選ぶまで
  // 一覧の既定に従い、既定をdraftへは書き戻さない（`combined-exercise-draft.ts`）。
  const effectiveDraft = useMemo<CombinedExerciseDraft>(() => {
    const [first, second, third] = state.draft.formations;
    return {
      ...state.draft,
      encounterId:
        state.draft.encounterId ??
        (readyCatalog === undefined ? undefined : selectDefaultEncounterId(readyCatalog)),
      formations: [
        withPlayerEnhancement(first, playerEnhancement.state),
        withPlayerEnhancement(second, playerEnhancement.state),
        withPlayerEnhancement(third, playerEnhancement.state),
      ],
    };
  }, [state.draft, playerEnhancement.state, readyCatalog]);
  const displayedDraft = effectiveDraft.formations[activeFormation];

  const simulateImpl = simulateCombinedExerciseImpl ?? simulateCombinedExercise;
  const execution = useSimulationExecution<
    CombinedExerciseRequest,
    CombinedExerciseResponse,
    readonly FormationSlotMap[]
  >(apiBaseUrl, { simulateImpl });
  const statisticsRun = useCombinedExerciseStatisticsRun(
    apiBaseUrl,
    evaluateCombinedExerciseImpl !== undefined
      ? { evaluateImpl: evaluateCombinedExerciseImpl }
      : {},
  );
  // 再生は単一実行と同じ仕組みで送るが、結果は別に持つ。共用すると、統計の試行を再生した
  // だけで、単一実行モードに残していた編集中の編成の結果が消える。
  const replay = useSimulationExecution<CombinedExerciseRequest, CombinedExerciseResponse>(
    apiBaseUrl,
    { simulateImpl },
  );
  const [statisticsView, setStatisticsView] = useState<StatisticsView>(STATISTICS_VIEW);
  const isStatisticsMode = state.draft.execution.mode === "STATISTICS";

  const violations = useMemo(
    () =>
      readyCatalog === undefined
        ? NO_VIOLATIONS
        : validateCombinedExerciseDraft(effectiveDraft, readyCatalog),
    [effectiveDraft, readyCatalog],
  );
  const requestBuild = useMemo(
    () => buildCombinedExerciseRequest(effectiveDraft),
    [effectiveDraft],
  );
  const serverViolations = useMemo(
    () =>
      execution.state.status === "failed" &&
      execution.state.error.violations !== undefined &&
      execution.state.slotContext !== undefined
        ? mapCombinedExerciseServerViolations(
            execution.state.error.violations,
            execution.state.slotContext,
          )
        : NO_VIOLATIONS,
    [execution.state],
  );
  const statisticsViolations = useMemo(
    () =>
      isStatisticsMode &&
      statisticsRun.state.status === "failed" &&
      statisticsRun.state.error.kind === "API" &&
      statisticsRun.state.error.error.violations !== undefined
        ? mapCombinedExerciseEvaluationViolations(
            statisticsRun.state.error.error.violations,
            statisticsRun.state.submission.formationSlotMaps,
          )
        : NO_VIOLATIONS,
    [isStatisticsMode, statisticsRun.state],
  );
  const displayedViolations = useMemo(
    () => [...violations, ...serverViolations, ...statisticsViolations],
    [violations, serverViolations, statisticsViolations],
  );
  const appearanceNumbers = useMemo(
    () => selectAppearanceNumbers(effectiveDraft.formations, effectiveDraft.formationCount, "ally"),
    [effectiveDraft.formations, effectiveDraft.formationCount],
  );

  useCombinedExercisePersistence({ draft: state.draft, catalog, violations, dispatch });

  // UI-AC-027: 表示中の味方編成だけを取る。編成ボーナスと配置適性は自陣営の編成だけで
  // 決まるため、敵を送らなくても味方の値は変わらない。
  const statPreview = useFormationStatPreview(apiBaseUrl, displayedDraft, {
    mode: "NORMAL",
    enabled: active,
    ...(previewFormationStatsImpl !== undefined ? { previewImpl: previewFormationStatsImpl } : {}),
  });

  const isReplaying = replay.state.status === "submitting";
  const isStatisticsRunning = statisticsRun.state.status === "running";
  const isSubmitting =
    execution.state.status === "submitting" || isReplaying || isStatisticsRunning;
  const formationDisabled = catalog.status !== "ready" || isSubmitting;
  const canSubmit = catalog.status === "ready" && requestBuild.ok && selectCanSubmit(violations);
  const displayedSuccess = selectDisplayedSuccess(execution.state);
  const isDirty = requestBuild.ok
    ? selectIsResultDirty(requestBuild.request, displayedSuccess?.request)
    : displayedSuccess !== undefined;
  const catalogRevisionMismatch = selectIsCatalogRevisionMismatch(
    displayedSuccess,
    readyCatalog?.catalogRevision,
  );

  const completedStatisticsRun =
    statisticsRun.state.status === "succeeded" || statisticsRun.state.status === "cancelled"
      ? statisticsRun.state
      : undefined;
  const statisticsDirty =
    completedStatisticsRun !== undefined &&
    (!requestBuild.ok ||
      combinedExerciseSignature(requestBuild.request) !==
        completedStatisticsRun.submission.formationSignature);
  const statisticsCatalogMismatch =
    completedStatisticsRun !== undefined &&
    completedStatisticsRun.aggregate.catalogRevision !== readyCatalog?.catalogRevision;
  const statisticsDisplay = useMemo(() => {
    if (completedStatisticsRun === undefined || statisticsCatalogMismatch) {
      return undefined;
    }
    const { aggregate, submission, progress, seed } = completedStatisticsRun;
    const score = buildScoreSampleReport(aggregate, {
      seed,
      requestedRuns: progress.requestedRuns,
    });
    const labels = resolveCombinedUnitLabels(submission.allyFormations, readyCatalog);
    return {
      aggregate,
      score,
      labels,
      exportFormat: combinedExerciseExportFormat(aggregate, labels, score),
    };
  }, [completedStatisticsRun, statisticsCatalogMismatch, readyCatalog]);

  const replaySuccess = replay.state.status === "succeeded" ? replay.state : undefined;
  const replayCatalogMismatch = selectIsCatalogRevisionMismatch(
    replaySuccess,
    readyCatalog?.catalogRevision,
  );

  // 統計と再生を行き来すると、押したボタンごと表示が入れ替わる。フォーカスを入れ替わった
  // 先の領域へ移し、キーボードの位置がページの先頭へ戻らないようにする。
  const statisticsRegionRef = useRef<HTMLElement>(null);
  const movesFocusRef = useRef(false);
  useEffect(() => {
    if (movesFocusRef.current) {
      movesFocusRef.current = false;
      statisticsRegionRef.current?.focus();
    }
  }, [statisticsView]);
  const showStatisticsView = (view: StatisticsView) => {
    movesFocusRef.current = true;
    setStatisticsView(view);
  };

  const openSelection = useCallback(
    (selection: Exclude<SelectionDialogState, { kind: "closed" }>) => {
      if (
        selection.kind === "unitEnhancement" &&
        !canOpenUnitEnhancementDialog(displayedDraft, selection.slotKey)
      ) {
        return;
      }
      onRequestSelectionDialog(selection);
    },
    [displayedDraft, onRequestSelectionDialog],
  );

  const savedFormations = useSavedFormationEntry({
    dispatch,
    signatureOf: useCallback(
      (side: Side, index: FormationIndex) => sideSignatureOf(state.draft.formations[index], side),
      [state.draft.formations],
    ),
    targetIndexOf: useCallback(() => activeFormation, [activeFormation]),
  });
  const { clearNotices, shiftNoticesOnRemoval } = savedFormations;

  const resetDraft = useCallback(() => {
    dispatch({ type: "draftReset" });
    clearNotices();
  }, [clearNotices]);

  const exerciseExecutionForm: ExerciseExecutionFormProps = {
    value: state.draft.execution,
    maxRunCount: MAX_COMBINED_EXERCISE_RUN_COUNT,
    onModeChange: (value) => {
      dispatch({ type: "exerciseExecutionModeChanged", value });
    },
    onRunCountChange: (value) => {
      dispatch({ type: "exerciseRunCountChanged", value });
    },
    onSeedChange: (value) => {
      dispatch({ type: "exerciseSeedChanged", value });
    },
  };

  const replayRun = (runIndex: number) => {
    if (completedStatisticsRun === undefined) {
      return;
    }
    replay.submit({
      request: buildCombinedExerciseReplay(completedStatisticsRun, runIndex),
      ...NO_SLOT_KEYS,
    });
    showStatisticsView({ kind: "replay", runIndex });
  };

  const submit = () => {
    if (isStatisticsMode) {
      const { runCount, seed } = state.draft.execution;
      // 実行回数の値域は送信前検証が押さえているため、ここへ来る時点で整数である。
      if (runCount !== "") {
        setStatisticsView(STATISTICS_VIEW);
        statisticsRun.start({ draft: effectiveDraft, runCount, seed });
      }
      return;
    }
    if (!requestBuild.ok) {
      return;
    }
    // 422は編成ごとの表（`slotContext`）で逆引きする。
    execution.submit({
      request: requestBuild.request,
      ...NO_SLOT_KEYS,
      slotContext: requestBuild.formationSlotMaps,
    });
  };

  if (!active) {
    return null;
  }

  const allyViolations = violationsForFormation(displayedViolations, "ally", activeFormation);

  return (
    <>
      <div role="tabpanel" id="tabpanel-combinedExercise" aria-labelledby="tab-combinedExercise">
        <Panel step="01" title="複合戦術演習パラメータ" meta="FORMATIONS / ENCOUNTER / EXECUTION">
          {catalog.status === "loading" ? <p>Catalogを読込中…</p> : null}
          {/* 401はPageのアクセスキー入力欄が引き受けるため、ここでは出さない。 */}
          {catalog.status === "failed" && catalog.error.kind !== "UNAUTHORIZED" ? (
            <div role="alert">
              <p>{catalog.error.message}</p>
              <button type="button" onClick={onReloadCatalog}>
                再読込
              </button>
            </div>
          ) : null}

          {readyCatalog !== undefined ? (
            <>
              <StatPreviewModeToggle
                showBaseStats={showBaseStats}
                onChange={onShowBaseStatsChange}
              />

              <BattleSetupLayout
                ally={
                  <FormationTabs
                    side="ally"
                    count={effectiveDraft.formationCount}
                    active={activeFormation}
                    formationsWithErrors={FORMATION_INDICES.slice(
                      0,
                      effectiveDraft.formationCount,
                    ).filter((index) => formationHasErrors(displayedViolations, "ally", index))}
                    disabled={formationDisabled}
                    onActivate={(index) => {
                      dispatch({ type: "formationActivated", index });
                    }}
                    onAdd={() => {
                      dispatch({ type: "formationAdded" });
                    }}
                    onRemove={() => {
                      dispatch({ type: "formationRemoved" });
                      // 編成が1つのときはreducerが何もしないため、通知も動かさない。
                      if (effectiveDraft.formationCount > 1) {
                        shiftNoticesOnRemoval("ally", activeFormation);
                      }
                    }}
                  >
                    {/* 移動元など編成グリッドのlocal stateは表示中の編成に属する。削除では
                        表示中のindexが変わらないまま中身が入れ替わるため、編成数も鍵に含める。 */}
                    <FormationEditor
                      key={`${String(activeFormation)}-${String(effectiveDraft.formationCount)}`}
                      side="ally"
                      onOpenSavedFormations={() => {
                        savedFormations.open("ally");
                      }}
                      {...loadNoticeProps(savedFormations.noticeFor("ally", activeFormation))}
                      slots={slotsForSide(displayedDraft, "ally")}
                      memoryDefinitionIds={memorySlotsForSide(displayedDraft, "ally")}
                      catalog={readyCatalog}
                      violations={allyViolations}
                      disabled={formationDisabled}
                      imageMap={definitionImageMap}
                      enhancement={enhancementForSide(displayedDraft, "ally")}
                      statPreview={statPreview}
                      showBaseStats={showBaseStats}
                      slotBadges={reappearanceBadges(
                        appearanceNumbers,
                        displayedDraft,
                        activeFormation,
                      )}
                      onOpenUnitSelection={(slotKey) => {
                        openSelection({ kind: "unit", slotKey });
                      }}
                      onOpenMemorySelection={(side, index) => {
                        openSelection({ kind: "memory", side, index });
                      }}
                      onOpenUnitEnhancement={(slotKey) => {
                        openSelection({ kind: "unitEnhancement", slotKey });
                      }}
                      onEnhancementToggle={(side, enabled) => {
                        dispatch({ type: "enhancementToggled", side, enabled });
                      }}
                      onAcademyLevelChange={(_side, group, key, value) => {
                        playerEnhancement.dispatch({
                          type: "academyLevelChanged",
                          group,
                          key,
                          value,
                        });
                      }}
                      onLevelLinkToggle={(_side, enabled) => {
                        playerEnhancement.dispatch({ type: "levelLinkToggled", enabled });
                      }}
                      onLevelLinkChange={(_side, value) => {
                        playerEnhancement.dispatch({ type: "levelLinkLevelChanged", value });
                      }}
                      onMoveUnit={(fromSlotKey, toSlotKey) => {
                        dispatch({ type: "unitMoved", fromSlotKey, toSlotKey });
                      }}
                    />
                  </FormationTabs>
                }
                enemy={
                  <EncounterPanel
                    catalog={readyCatalog}
                    encounterId={effectiveDraft.encounterId}
                    violations={displayedViolations}
                    disabled={formationDisabled}
                    imageMap={unitImageMap}
                    onSelectEncounter={(encounterId) => {
                      dispatch({ type: "encounterSelected", encounterId });
                    }}
                  />
                }
              />

              <ExecutionParameterForm
                turnLimit=""
                logLevel="DETAILED"
                endpoint={COMBINED_EXERCISE_ENDPOINT}
                disabled={formationDisabled}
                fixedTurnLimit={FIXED_TURN_LIMIT_TEXT}
                violations={displayedViolations}
                exerciseExecution={exerciseExecutionForm}
                onTurnLimitChange={() => undefined}
                onLogLevelChange={() => undefined}
              />

              <ValidationSummary violations={labelTotalWarViolations(violations)} />

              <SubmitControls
                canSubmit={canSubmit}
                isSubmitting={isSubmitting}
                submitLabel="複合戦術演習を開始"
                onSubmit={submit}
                onCancel={
                  isReplaying
                    ? replay.cancel
                    : isStatisticsRunning
                      ? statisticsRun.cancel
                      : execution.cancel
                }
              />

              <FormationResetControls
                disabled={formationDisabled}
                onResetDraft={resetDraft}
                onClearPlayerData={() => {
                  playerEnhancement.dispatch({ type: "cleared" });
                }}
              />
            </>
          ) : null}
        </Panel>

        {!isStatisticsMode ? (
          <>
            <SubmissionFeedback
              state={execution.state}
              isDirty={isDirty}
              successMessage="複合戦術演習が完了しました。"
              resultSummary={
                displayedSuccess === undefined
                  ? ""
                  : describeCombinedExerciseResult(displayedSuccess.response.result)
              }
              catalogRevisionMismatch={catalogRevisionMismatch}
              onReloadCatalog={onReloadCatalog}
            />
            {displayedSuccess !== undefined && !catalogRevisionMismatch ? (
              <CombinedExerciseResultPanels
                request={displayedSuccess.request}
                response={displayedSuccess.response}
                {...(readyCatalog !== undefined ? { catalog: readyCatalog } : {})}
                imageMap={unitImageMap}
              />
            ) : null}
          </>
        ) : null}

        {isStatisticsMode && statisticsView.kind === "statistics" ? (
          <section ref={statisticsRegionRef} tabIndex={-1} aria-label="統計の結果">
            <StatisticsRunFeedback
              state={statisticsRun.state}
              onCancel={statisticsRun.cancel}
              isDirty={statisticsDirty}
              catalogRevisionMismatch={statisticsCatalogMismatch}
              onReloadCatalog={onReloadCatalog}
            />
            {statisticsDisplay !== undefined ? (
              <>
                <Panel
                  step="02"
                  title="複合戦術演習の統計サマリ"
                  meta="SCORE / FORMATIONS / DISTRIBUTION / REPLAY"
                >
                  <CombinedExerciseStatistics
                    aggregate={statisticsDisplay.aggregate}
                    score={statisticsDisplay.score}
                    replayDisabled={isSubmitting}
                    onReplay={replayRun}
                  />
                </Panel>
                <Panel step="03" title="キャラ別統計" meta="DAMAGE / BREAK / EXPORT">
                  <UnitStatisticsSection
                    aggregate={statisticsDisplay.aggregate}
                    labels={statisticsDisplay.labels}
                    exportFormat={statisticsDisplay.exportFormat}
                  />
                </Panel>
              </>
            ) : null}
          </section>
        ) : null}

        {isStatisticsMode && statisticsView.kind === "replay" ? (
          <section ref={statisticsRegionRef} tabIndex={-1} aria-label="試行の再生">
            <div className={styles["replayBar"]}>
              <p className={styles["replayTitle"]}>
                {`統計実行の試行${String(statisticsView.runIndex)}を再生しています`}
              </p>
              <Button
                variant="secondary"
                onClick={() => {
                  // 送信中のまま残すと、統計の画面で次の試行も編集も選べない。
                  replay.cancel();
                  showStatisticsView(STATISTICS_VIEW);
                }}
              >
                統計の結果へ戻る
              </Button>
            </div>
            <SubmissionFeedback
              state={withoutPreviousSuccess(replay.state)}
              isDirty={statisticsDirty}
              successMessage={`試行${String(statisticsView.runIndex)}の再生が完了しました。`}
              resultSummary={
                replaySuccess === undefined
                  ? ""
                  : describeCombinedExerciseResult(replaySuccess.response.result)
              }
              catalogRevisionMismatch={replayCatalogMismatch}
              onReloadCatalog={onReloadCatalog}
              {...(replay.state.status === "failed" && isReplayRevisionMismatch(replay.state.error)
                ? { failureGuidance: REPLAY_REVISION_MISMATCH_GUIDANCE }
                : {})}
            />
            {replaySuccess !== undefined && !replayCatalogMismatch ? (
              <CombinedExerciseResultPanels
                request={replaySuccess.request}
                response={replaySuccess.response}
                {...(readyCatalog !== undefined ? { catalog: readyCatalog } : {})}
                imageMap={unitImageMap}
              />
            ) : null}
          </section>
        ) : null}
      </div>

      {readyCatalog !== undefined ? (
        <SelectionDialogs
          selectionDialog={selectionDialog}
          draft={displayedDraft}
          mode="combinedExercise"
          catalog={readyCatalog}
          unitImageMap={unitImageMap}
          memoryImageMap={memoryImageMap}
          violations={allyViolations}
          statPreview={statPreview}
          dispatch={dispatch}
          playerEnhancementDispatch={playerEnhancement.dispatch}
          onClose={onCloseSelectionDialog}
        />
      ) : null}

      {readyCatalog !== undefined && savedFormations.dialogSide === "ally" ? (
        <SavedFormationsDialog
          side="ally"
          slots={slotsForSide(displayedDraft, "ally")}
          memoryDefinitionIds={memorySlotsForSide(displayedDraft, "ally")}
          catalog={readyCatalog}
          imageMap={definitionImageMap}
          disabled={formationDisabled}
          onLoad={(preset) => {
            savedFormations.load("ally", preset, readyCatalog);
          }}
          onClose={savedFormations.close}
        />
      ) : null}
    </>
  );
}
