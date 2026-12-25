import { useCallback, useMemo, useReducer, useState } from "react";
import {
  formationTurnShortTextAt,
  formationTurnTextAt,
  type FormationStage,
} from "../../entities/combined-exercise.js";
import { isRecord, numberOf } from "../../lib/unknown-narrowing.js";
import { createBattleStateReplay } from "../../entities/battle-state-replay.js";
import type { BattleLogResponse, BattleStateResponse } from "../../shared/api/api-contract.js";
import type { RosterIndex } from "../details/event-presentation.js";
import type { EffectLabeler, EffectLabelEffectSummary } from "../../lib/effect-display-label.js";
import { buildCombatStatTimeline } from "./combat-stat-timeline.js";
import { projectEffectTrace } from "./effect-trace-projector.js";
import { projectActionSegments, type ActionSegment } from "./action-segment-projector.js";
import { projectSkillTimeline } from "./skill-timeline-projector.js";
import { projectEffectFocus, projectEffectFocusOptions } from "./effect-focus-projector.js";
import {
  NO_SKILL_FOCUS_FILTER,
  projectSkillFocus,
  projectSkillFocusOptions,
  reconcileSkillFocusFilter,
  type SkillFocusFilter,
} from "./skill-focus-projector.js";
import { TraceActionOrder } from "./TraceActionOrder.js";
import { TraceBoard } from "./TraceBoard.js";
import { projectTraceBoard, selectActionOrders } from "./trace-board-projector.js";
import { projectTraceChanges } from "./trace-change-projector.js";
import { TraceChangeTable } from "./TraceChangeTable.js";
import { TraceControls, type TracePositionView } from "./TraceControls.js";
import {
  createInitialTraceCursor,
  createTraceIndex,
  traceCursorReducer,
  type TraceIndex,
} from "./trace-cursor-reducer.js";
import { createSequenceLocator, type TraceStepPosition } from "./trace-sequence-locator.js";
import { selectTraceRange } from "./trace-range.js";
import { segmentLabelOf } from "./trace-segment-label.js";
import { projectTraceSteps } from "./trace-step-projector.js";
import { TraceEffectFocus } from "./TraceEffectFocus.js";
import { TraceFocus, type TraceFocusMode } from "./TraceFocus.js";
import { TraceSkillFocus } from "./TraceSkillFocus.js";
import { TraceStepList } from "./TraceStepList.js";
import { createTraceUnitDetailSource } from "./trace-unit-detail-projector.js";
import { TraceTimeline, type TraceTimelineTick } from "./TraceTimeline.js";
import { useTracePlayback } from "./use-trace-playback.js";
import styles from "./ActionTraceSection.module.css";

// docs/ui-design/01_UI要求・画面設計.md §8.10 / 04_コンポーネント・状態管理設計.md §3
// 「ActionTraceSection」（UI-CMP-042・UI-CMP-045）。状態の組み立て直し・区間・処理ステップの
// 投影は応答ごとに1回だけ作り、stateへ複製しない。componentが持つのは位置と再生の設定
// （`traceCursorReducer`）だけで、子へは現在の範囲から作った表示用の値を渡す。

export interface ActionTraceSectionProps {
  readonly response: BattleLogResponse;
  readonly roster: RosterIndex;
  /** スキル・効果の表示名の解決器（01_UI要求・画面設計.md §8.10「スキル・効果の表示名」）。 */
  readonly labeler?: EffectLabeler;
  /** Catalog効果要約。ユニットの詳細で最大HPを固定する効果を見分ける（03 §12.5「内訳不明」）。 */
  readonly effects?: readonly EffectLabelEffectSummary[];
  /**
   * 戦術演習の画面からの応答。ブレイク数を持つかはこれだけで決め、応答の中身から推定しない
   * （03 §12.5「演習の識別」）。
   */
  readonly exercise?: boolean;
  /**
   * 複合戦術演習の編成別の成績。渡されたときだけ、ターンを編成内と通算の両方で出し、編成の
   * 全滅とボスのブレイク回数を示す（01_UI要求・画面設計.md §8.11）。
   */
  readonly formationStages?: readonly FormationStage[];
}

/**
 * 区間の中で全滅した編成の番号。最後の編成の全滅は編成の終了（`FORMATION_ENDED`）を伴わず、
 * 倒した行動の区間に埋もれるため、タイムラインの印で区切りを示す。
 */
function wipedFormationOf(segment: ActionSegment): number | undefined {
  const event = segment.events.find((candidate) => candidate.type === "FORMATION_DEFEATED");
  const details = event?.["details"];
  return isRecord(details) ? numberOf(details["formationNumber"]) : undefined;
}

// 絞り込みなし。描画ごとに新しい空の絞り込みを作ると、スキルの注目の投影を毎回作り直すため共有する

function useTraceProjection(
  response: BattleLogResponse,
  roster: RosterIndex,
  labeler: EffectLabeler | undefined,
  effects: readonly EffectLabelEffectSummary[] | undefined,
  exercise: boolean,
  formationStages: readonly FormationStage[] | undefined,
) {
  return useMemo(() => {
    const segments = projectActionSegments(response.events, [...roster.values()]);
    const context = formationStages !== undefined ? { formationStages } : undefined;
    const stepsBySegment = segments.map((segment) =>
      projectTraceSteps(segment, roster, labeler, context),
    );
    // 区間の先頭の版にだけ完全な状態を持ち、その間の版は直前のcheckpointから求める
    // （長い戦闘で1回の移動ごとに戦闘全体を組み立て直さない）
    const replay = createBattleStateReplay<BattleStateResponse>(
      response.initialState,
      response.stateTransitions,
      segments.map((segment) => segment.stateVersionBefore),
    );
    // ステータスの系列は応答ごとに1回だけ作り、区間・ステップごとに作り直さない（UI-CMP-047）
    const detailSource = createTraceUnitDetailSource(response, {
      timeline: buildCombatStatTimeline(response),
      ...(effects !== undefined ? { effects } : {}),
      ...(exercise || formationStages !== undefined ? { exercise: replay } : {}),
    });
    const index = createTraceIndex(
      segments,
      stepsBySegment.map((steps) => steps.length),
    );
    const ticks = segments.map((segment): TraceTimelineTick => {
      const label = segmentLabelOf(segment, roster, labeler, formationStages);
      const full = formationTurnTextAt(formationStages, segment.turnNumber);
      const short = formationTurnShortTextAt(formationStages, segment.turnNumber);
      const wipedFormation = formationStages !== undefined ? wipedFormationOf(segment) : undefined;
      return {
        segmentIndex: segment.index,
        turnNumber: segment.turnNumber,
        ...(full !== undefined && short !== undefined ? { turnText: { full, short } } : {}),
        ...(wipedFormation !== undefined ? { wipedFormation } : {}),
        system: segment.kind === "SYSTEM",
        ...(segment.kind === "ACTION" && segment.side !== undefined ? { side: segment.side } : {}),
        title: label.title,
        short: label.short,
        ...(label.skill !== undefined ? { skill: label.skill } : {}),
        containsDefeat: segment.containsDefeat,
      };
    });
    // 注目（§8.10「注目」）: 効果の一生はログ全体の投影から作り、時点は構成イベントで引く
    const effectTrace = projectEffectTrace(response.events);
    const locate = createSequenceLocator(stepsBySegment);
    const effectOptions = projectEffectFocusOptions(effectTrace, roster, labeler);
    // スキルの発動の束ね方・結果はスキルの発動の投影から作る（§8.10「注目（スキル）」）
    const skillTimeline = projectSkillTimeline(response.events);
    return {
      segments,
      stepsBySegment,
      replay,
      detailSource,
      index,
      ticks,
      effectTrace,
      locate,
      effectOptions,
      skillTimeline,
    };
  }, [response, roster, labeler, effects, exercise, formationStages]);
}

export function ActionTraceSection({
  response,
  roster,
  labeler,
  effects,
  exercise = false,
  formationStages,
}: ActionTraceSectionProps) {
  const projection = useTraceProjection(
    response,
    roster,
    labeler,
    effects,
    exercise,
    formationStages,
  );
  const turnTextOf = useCallback(
    (turnNumber: number) => formationTurnTextAt(formationStages, turnNumber),
    [formationStages],
  );
  const { segments, stepsBySegment, replay, detailSource, index, ticks } = projection;
  // 注目は応答（索引）と組で持ち、応答が変わったら注目なし・絞り込みなしへ戻す（UI-CMP-045と
  // 同じ扱い）。効果とスキルは同時に注目せず、切り替えても他方の選択は保つ
  const [mode, setMode] = useState<TraceFocusMode>("EFFECT");
  const [focus, setFocus] = useState<{
    readonly index: TraceIndex;
    readonly effectActionDefinitionId?: string;
    readonly skillFilter: SkillFocusFilter;
  }>({ index, skillFilter: NO_SKILL_FOCUS_FILTER });
  const current = focus.index === index ? focus : { index, skillFilter: NO_SKILL_FOCUS_FILTER };
  const selectedEffectId = current.effectActionDefinitionId;
  const focusedEffectId = mode === "EFFECT" ? selectedEffectId : undefined;
  const skillFilter = current.skillFilter;
  const focusView = useMemo(
    () =>
      focusedEffectId === undefined
        ? undefined
        : projectEffectFocus({
            trace: projection.effectTrace,
            turnTextOf,
            effectActionDefinitionId: focusedEffectId,
            locate: projection.locate,
            segments,
            roster,
            ...(labeler !== undefined ? { labeler } : {}),
          }),
    [focusedEffectId, projection, segments, roster, labeler, turnTextOf],
  );
  const skillOptions = useMemo(
    () =>
      projectSkillFocusOptions({
        timeline: projection.skillTimeline,
        roster,
        ...(labeler !== undefined ? { labeler } : {}),
        actorUnitIds: skillFilter.actorUnitIds,
      }),
    [projection, roster, labeler, skillFilter.actorUnitIds],
  );
  const skillView = useMemo(
    () =>
      projectSkillFocus({
        timeline: projection.skillTimeline,
        filter: skillFilter,
        turnTextOf,
        locate: projection.locate,
        segments,
        stepsBySegment,
        roster,
        ...(labeler !== undefined ? { labeler } : {}),
      }),
    [projection, skillFilter, segments, stepsBySegment, roster, labeler, turnTextOf],
  );
  const changeSkillFilter = (next: SkillFocusFilter) => {
    setFocus({
      ...current,
      skillFilter: reconcileSkillFocusFilter(projection.skillTimeline, next),
    });
  };
  const [state, dispatch] = useReducer(traceCursorReducer, index, createInitialTraceCursor);

  // 再実行中、`BattleDetailsSection`はこのcomponentをunmountせず応答だけを差し替える。
  // 前回の結果の位置を持ち込まないよう、索引が変わった描画で初期へ戻す（UI-CMP-045）。
  // 戻すまでの描画では、新しい索引の初期位置を使う。
  if (state.index !== index) {
    dispatch({ type: "reset", index });
  }
  const cursor = state.index === index ? state : createInitialTraceCursor(index);
  const { onKeyDown } = useTracePlayback(cursor, dispatch);
  // 詳細パネルの差し込み口。子のeffectより先に要素が要るため、refではなくstateで渡す
  const [detailSlot, setDetailSlot] = useState<HTMLDivElement | null>(null);
  const [sideColumn, setSideColumn] = useState<HTMLDivElement | null>(null);

  const range = selectTraceRange(segments, stepsBySegment, cursor);
  if (range === undefined) {
    return (
      <section className={styles.section} aria-label="行動トレースの再生">
        <p className={styles.notice}>行動トレースに表示するイベントがありません。</p>
      </section>
    );
  }

  const segment = range.segment;
  const segmentSteps = stepsBySegment[cursor.segmentIndex] ?? [];
  // 状態を変えないイベントの版が最後の遷移を超えても落ちないよう、遷移のある範囲へ寄せる
  const clampVersion = (version: number) => Math.min(Math.max(0, version), replay.latestVersion);
  const before = replay.stateAt(clampVersion(range.beforeVersion));
  const afterVersion = clampVersion(range.afterVersion);
  const after = replay.stateAt(afterVersion);
  const board = projectTraceBoard({
    before,
    after,
    segment,
    steps: range.steps,
    roster,
    actionOrders: selectActionOrders(segments, segment.turnNumber),
    ...(labeler !== undefined ? { labeler } : {}),
    detail: { source: detailSource, stateVersion: afterVersion },
    ...(focusedEffectId !== undefined ? { focusedEffectDefinitionId: focusedEffectId } : {}),
    ...(formationStages !== undefined
      ? // 一度もブレイクしていない演習では演習の値そのものが無い
        { bossBreakCount: replay.exerciseAt(afterVersion)?.breakCount ?? 0 }
      : {}),
  });
  const changes = projectTraceChanges(before, after, roster, labeler);
  const currentStep = segmentSteps[cursor.stepIndex];
  const turnText = turnTextOf(segment.turnNumber);
  const position: TracePositionView = {
    turnNumber: segment.turnNumber,
    ...(turnText !== undefined ? { turnText } : {}),
    segmentNumber: cursor.segmentIndex + 1,
    segmentTotal: segments.length,
    ...(range.stepMode
      ? { step: { number: cursor.stepIndex + 1, total: segmentSteps.length } }
      : {}),
    firstSequence: currentStep?.firstSequence ?? segment.firstSequence,
    lastSequence: currentStep?.lastSequence ?? segment.lastSequence,
  };
  // 詳細パネルの時点の表記。「行動 n」は現在位置の表示と同じ通し番号にそろえる
  const timeLabel = `${turnText ?? `T${segment.turnNumber.toString()}`}・行動${position.segmentNumber.toString()}${
    position.step !== undefined ? `・処理${position.step.number.toString()}` : ""
  }の後`;
  const label = segmentLabelOf(segment, roster, labeler, formationStages);
  const kickerTurn = turnText ?? `ターン ${segment.turnNumber.toString()}`;
  const turnActions = segments.filter(
    (candidate) => candidate.kind === "ACTION" && candidate.turnNumber === segment.turnNumber,
  );
  const jump = (segmentIndex: number) => {
    dispatch({ type: "jumped", segmentIndex });
  };
  const marksBySegment = mode === "EFFECT" ? focusView?.marksBySegment : skillView.marksBySegment;
  const focusedTicks =
    marksBySegment === undefined || marksBySegment.size === 0
      ? ticks
      : ticks.map((tick) => {
          const focusMarks = marksBySegment.get(tick.segmentIndex);
          return focusMarks === undefined ? tick : { ...tick, focusMarks };
        });
  const jumpToStep = (position: TraceStepPosition) => {
    dispatch({
      type: "jumped",
      segmentIndex: position.segmentIndex,
      stepIndex: position.stepIndex,
    });
  };
  // 処理単位では同じステップの行だけ、行動・ターン単位では同じ区間の行を今いる位置とする
  const isCurrentPosition = (position: TraceStepPosition) =>
    position.segmentIndex === cursor.segmentIndex &&
    (!range.stepMode || position.stepIndex === cursor.stepIndex);

  return (
    // キー操作は領域の中のフォーカスだけで受ける（ページ全体の←→やスクロールを奪わないため）
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <section className={styles.section} aria-label="行動トレースの再生" onKeyDown={onKeyDown}>
      <TraceControls cursor={cursor} dispatch={dispatch} position={position}>
        <div className={styles.timelineScroll}>
          <TraceTimeline
            ticks={focusedTicks}
            currentSegmentIndex={cursor.segmentIndex}
            follow={cursor.follow}
            {...(range.stepMode
              ? { progress: (cursor.stepIndex + 1) / Math.max(1, segmentSteps.length) }
              : {})}
            onJump={jump}
          />
        </div>
      </TraceControls>
      <div className={styles.main}>
        <section className={styles.card} aria-label="盤面">
          <h3 className={styles.cardTitle}>盤面</h3>
          <div className={styles.cardBody}>
            <TraceBoard
              view={board}
              timeLabel={timeLabel}
              resetKey={index}
              detailSlot={detailSlot}
              detailHoldArea={sideColumn}
            />
            <TraceActionOrder
              turnNumber={segment.turnNumber}
              {...(turnText !== undefined ? { turnText } : {})}
              items={turnActions.map((action) => {
                const actionLabel = segmentLabelOf(action, roster);
                return {
                  segmentIndex: action.index,
                  ...(action.kind === "ACTION" && action.side !== undefined
                    ? { side: action.side }
                    : {}),
                  title: actionLabel.title,
                  short: actionLabel.short,
                };
              })}
              currentSegmentIndex={cursor.segmentIndex}
              onJump={jump}
            />
          </div>
        </section>
        <div ref={setSideColumn} className={styles.sideColumn}>
          {/* 詳細パネルの差し込み口。右の列の先頭（1列の幅では盤面の下）に通常の要素として置き、
              盤面のカードにも処理の一覧にも重ねない */}
          <div ref={setDetailSlot} className={styles.detailSlot} />
          <TraceFocus mode={mode} onModeChange={setMode}>
            {mode === "EFFECT" ? (
              <TraceEffectFocus
                options={projection.effectOptions}
                {...(selectedEffectId !== undefined ? { selectedId: selectedEffectId } : {})}
                {...(focusView !== undefined ? { view: focusView } : {})}
                isCurrent={isCurrentPosition}
                onSelect={(effectActionDefinitionId) => {
                  setFocus({
                    index,
                    skillFilter,
                    ...(effectActionDefinitionId !== undefined ? { effectActionDefinitionId } : {}),
                  });
                }}
                onJump={jumpToStep}
              />
            ) : (
              <TraceSkillFocus
                options={skillOptions}
                filter={skillFilter}
                view={skillView}
                isCurrent={isCurrentPosition}
                onFilterChange={changeSkillFilter}
                onReset={() => {
                  setFocus({ ...current, skillFilter: NO_SKILL_FOCUS_FILTER });
                }}
                onJump={jumpToStep}
              />
            )}
          </TraceFocus>
          <section className={styles.card} aria-label="この区間の処理">
            <div className={styles.segmentHead}>
              <span className={styles.kicker}>
                {segment.kind === "ACTION"
                  ? `${kickerTurn} · 行動 ${segment.actionOrderInTurn.toString()} / ${turnActions.length.toString()}`
                  : `${kickerTurn} · システム処理`}
              </span>
              <h3 className={styles.segmentTitle}>
                <span
                  className={
                    segment.kind === "SYSTEM"
                      ? styles.whoSystem
                      : segment.side === "ALLY"
                        ? styles.whoAlly
                        : styles.whoEnemy
                  }
                >
                  {label.title}
                </span>
                {label.skill !== undefined ? (
                  <span className={styles.skill} title={label.skillDefinitionId}>
                    {label.skill}
                  </span>
                ) : null}
              </h3>
            </div>
            <TraceStepList
              steps={segmentSteps}
              {...(range.stepMode ? { currentStepIndex: cursor.stepIndex } : {})}
              roster={roster}
              onSelect={(stepIndex) => {
                dispatch({ type: "jumped", segmentIndex: cursor.segmentIndex, stepIndex });
              }}
            />
            <TraceChangeTable rows={changes} stepMode={range.stepMode} />
          </section>
        </div>
      </div>
    </section>
  );
}
