import type { ChainNotification } from "../events/marker-reduction-notice.js";
import { canCauseActivation } from "../../catalog/definitions/catalog-event-types.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { ExerciseRuntime } from "../model/exercise-runtime.js";
import { withExerciseResolution } from "../effects/break-resolution-service.js";
import type { ResolutionExecutionGuard } from "../model/resolution-execution-guard.js";
import type { EventRecorder } from "../events/event-recorder.js";
import type {
  ActionId,
  DomainEventId,
  ResolutionScopeId,
  SkillUseId,
} from "../../shared/event-ids.js";
import type { ResolutionPhase } from "../../catalog/definitions/condition-definition.js";
import {
  NO_TRIGGER_SKILL_USE,
  type TriggerSkillUseRecord,
} from "../targeting/trigger-primary-target.js";
import type {
  ActivationOpportunity,
  ProcessedEvent,
  TriggeredMemoryCandidate,
  TriggeredPassiveCandidate,
} from "../triggering/activation-opportunity.js";
import {
  conditionTurnNumber,
  type BattleResolutionInputs,
} from "../triggering/battle-resolution-inputs.js";
import type { CandidateDiagnosticScope } from "../triggering/candidate-diagnostic-scope.js";
import type { ActiveEffectSequenceResolution } from "../triggering/effect-sequence-runtime-counter-matcher.js";
import type { MemoryCandidateGroup } from "../triggering/memory-candidate.js";
import { detectMemoryCandidates } from "../triggering/memory-trigger-matcher.js";
import type { PassiveCandidateGroup } from "../triggering/passive-candidate.js";
import { detectPassiveCandidates } from "../triggering/passive-trigger-matcher.js";
import type { EventProcessingOptions } from "../triggering/resolve-passive-chain.js";
import type { RecordedTriggerEvent } from "../triggering/trigger-event.js";
import { createUnitBoard, type UnitBoard } from "../triggering/unit-board.js";
import {
  applyEffectSourceDefeatRemovals,
  applyExpirationConditions,
  applyMarkerSourceDefeatRemovals,
  type ExpirationMarkerRemovalContext,
  type RemovalEventHandler,
} from "./expiration-marker-removal-application-service.js";
import {
  applyCounterUpdate,
  matchCounterUpdates,
  type MatchedCounterUpdate,
  type RuntimeCounterUpdateContext,
} from "./runtime-counter-update-service.js";

/** 1解決スコープの間、固定の値と最新状態への参照。 */
export interface BattleEventProcessorContext {
  readonly definitions: BattleResolutionInputs;
  readonly recorder: EventRecorder;
  readonly turnNumber: number;
  readonly cycleNumber: number;
  readonly actionId?: ActionId;
  readonly resolutionScopeId: ResolutionScopeId;
  readonly rootEventId: DomainEventId;
  readonly resolutionPhase?: ResolutionPhase;
  /** R-TEX-04 #4: 失効・解除に伴う再計算の基準値。演習でない戦闘でも明示させる。 */
  readonly exercise: ExerciseRuntime | undefined;
  readonly executionGuard: ResolutionExecutionGuard;
  /** 進行中のEffectSequence。登録・削除は解決スコープのライフサイクル管理側が行う。 */
  readonly activeEffectSequenceResolutions: ReadonlyMap<SkillUseId, ActiveEffectSequenceResolution>;
  readonly diagnostics?: CandidateDiagnosticScope;
  getUnits(): readonly BattleUnit[];
  setUnits(units: readonly BattleUnit[]): void;
}

/** 検出した候補を集めている途中の発動機会。候補は後の段階の更新からも加わる。 */
interface OpportunityDraft {
  readonly event: RecordedTriggerEvent;
  /** 診断に残す発動機会の原因。攻撃前観測の集約では最初の観測。 */
  readonly cause: RecordedTriggerEvent;
  readonly candidates: TriggeredPassiveCandidate[];
  readonly memoryCandidates: TriggeredMemoryCandidate[];
}

/** 1つのイベントが起こすカウンター更新。対象はイベントの記録直後に列挙済み。 */
interface CounterUpdateBatch {
  readonly cause: RecordedTriggerEvent;
  readonly updates: readonly MatchedCounterUpdate[];
  /** 原因からの因果の深さ。原因自身の更新が1。 */
  readonly depth: number;
  /**
   * 更新への反応を加える発動機会。更新が起こした更新（二次以降）は、同じ親から生じたものを
   * まとめて別の機会にするため、最初に記録した時点で作る（決定B11）。
   */
  readonly draft?: OpportunityDraft;
}

/** 1回の`process`が集めている、派生した発動機会と次の段階の更新。 */
interface CascadeState {
  readonly options: EventProcessingOptions;
  /** 契機の発行順。記録と同時に加えるため並べ替えない（決定B14補足②）。 */
  readonly derived: OpportunityDraft[];
  nextStage: CounterUpdateBatch[];
}

/**
 * 記録済みイベント1件に対する状態更新と候補検出の共通手順（決定B1・B2）。通常行動・PS・
 * メモリーのどの経路が発行したイベントも同じ手順を通る。即時に発動するか保留するかは決めず、
 * 発動機会を制御側（`PassiveChainResolver`）へ返す。
 *
 * 手順は`08_ドメインイベント.md`「イベント発行と処理」に従う。
 * 1. 直接のカウンター更新（R-EFF-11）。1件ごとに特殊失効（R-EFF-08）を反映してから、
 *    その更新への候補を検出する。
 * 2. 原因自身による特殊失効と、付与者の戦闘不能による解除（R-EFF-08・R-EFF-10）
 * 3. 原因へのPS・メモリー候補の検出（R-PS-01・R-MEM-01）。発動の原因になり得ない観測専用
 *    イベントでは照合しない。
 * 4. 二次以降のカウンター更新。更新が起こした更新を、因果の段階ごとに適用する。
 *
 * 1・3の候補は1つの発動機会に集約し、1・4の失効・再計算と4の更新への反応は別の機会に分ける。
 * 途中で発動は始めない。2の解除だけは更新を伴わなければ1件ごとに`resolveCaused`で制御側へ渡す。
 */
export class BattleEventProcessor {
  private readonly context: BattleEventProcessorContext;
  private readonly counterContext: RuntimeCounterUpdateContext;
  private readonly removalContext: ExpirationMarkerRemovalContext;
  /**
   * カウンター更新の対象を列挙したイベント。加算は冪等でないため、同じイベントが再び届いても
   * 更新は1回に限る（決定B13）。候補検出は省略しない。
   */
  private readonly counterUpdatedEventKeys = new Set<string>();

  constructor(context: BattleEventProcessorContext) {
    this.context = context;
    const shared = {
      recorder: context.recorder,
      turnNumber: context.turnNumber,
      cycleNumber: context.cycleNumber,
      ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
      resolutionScopeId: context.resolutionScopeId,
      rootEventId: context.rootEventId,
      getUnits: () => context.getUnits(),
      setUnits: (units: readonly BattleUnit[]) => context.setUnits(units),
    };
    this.counterContext = shared;
    this.removalContext = {
      ...withExerciseResolution(shared, context.exercise, context.definitions.effectActions),
      effectActions: context.definitions.effectActions,
      executionGuard: context.executionGuard,
      pendingRemovals: new Set(),
    };
  }

  /** 記録済みイベントを、照合と因果関係の引き継ぎに使う形へ変換する。 */
  toTriggerEvent(event: ChainNotification): RecordedTriggerEvent {
    const targetMaximumHp = this.context.recorder.targetMaximumHpOf(event);
    const undeterminedTargets =
      "targetSelections" in event.payload
        ? event.payload.targetSelections.filter((entry) => entry.status === "UNDETERMINED")
        : [];
    return {
      eventId: event.eventId,
      sequence: event.sequence,
      ...(event.skillUseId !== undefined ? { skillUseId: event.skillUseId } : {}),
      eventType: event.eventType,
      category: event.category === "DIAGNOSTIC" ? "FACT" : event.category,
      ...(event.sourceUnitId !== undefined ? { sourceUnitId: event.sourceUnitId } : {}),
      ...(event.sourceSide !== undefined ? { sourceSide: event.sourceSide } : {}),
      ...(event.targetUnitIds !== undefined ? { targetUnitIds: event.targetUnitIds } : {}),
      ...(undeterminedTargets.length > 0 ? { undeterminedTargets } : {}),
      payload: event.payload,
      ...(targetMaximumHp !== undefined ? { targetMaximumHp } : {}),
    };
  }

  process(event: RecordedTriggerEvent, options: EventProcessingOptions): ProcessedEvent {
    const origin = openDraft(event, options.cause);
    const state: CascadeState = { options, derived: [], nextStage: [] };
    const direct = this.matchUpdates(event);
    if (direct.length > 0) {
      this.applyBatch({ cause: event, updates: direct, depth: 1, draft: origin }, state);
    }
    const preceding = this.removeByCause(event, options, direct.length > 0);
    this.detectInto(origin, event, options);
    while (state.nextStage.length > 0) {
      const stage = state.nextStage;
      state.nextStage = [];
      for (const batch of stage) {
        this.applyBatch(batch, state);
      }
    }
    return {
      preceding,
      origin: toOpportunity(origin),
      derived: state.derived.filter(hasCandidates).map(toOpportunity),
    };
  }

  /** `event`が起こす更新を、記録直後の盤面から一度だけ列挙する。 */
  private matchUpdates(event: RecordedTriggerEvent): readonly MatchedCounterUpdate[] {
    // マーカー減少の集約は、最後の変更イベントと同じIDを名乗る。
    const key = `${event.eventType}:${event.eventId}`;
    if (this.counterUpdatedEventKeys.has(key)) {
      return NO_UPDATES;
    }
    this.counterUpdatedEventKeys.add(key);
    const { definitions, activeEffectSequenceResolutions } = this.context;
    return matchCounterUpdates(
      this.context.getUnits(),
      definitions,
      activeEffectSequenceResolutions,
      event,
    );
  }

  /**
   * 1つのイベントが起こす更新を定義順に適用する。更新1件ごとに、次の段階の対象を決め、
   * 特殊失効を反映し、その時点の値で候補を検出する。失効したインスタンスへの残りの更新は
   * 適用も記録もしない（決定B14）。
   */
  private applyBatch(batch: CounterUpdateBatch, state: CascadeState): void {
    const { cause, updates, depth } = batch;
    this.context.executionGuard.checkCounterUpdateDepth(depth);
    let { draft } = batch;
    for (const update of updates) {
      const recorded = applyCounterUpdate(this.counterContext, cause, update);
      if (recorded === undefined) {
        continue;
      }
      const changed = this.toTriggerEvent(recorded);
      if (draft === undefined) {
        draft = openDraft(changed);
        state.derived.push(draft);
      }
      this.scheduleUpdates(changed, depth, state);
      this.expireByCounterChange(changed, depth, state);
      this.detectInto(draft, changed, state.options);
    }
  }

  /** カウンター更新`event`が起こす更新を、次の段階へ送る。 */
  private scheduleUpdates(event: RecordedTriggerEvent, depth: number, state: CascadeState): void {
    const updates = this.matchUpdates(event);
    if (updates.length > 0) {
      state.nextStage.push({ cause: event, updates, depth: depth + 1 });
    }
  }

  /**
   * カウンター更新が成立させた特殊失効と、その失効・再計算が成立させた特殊失効。1件ごとに
   * 盤面へ反映して候補を検出し、項目ごとに独立した発動機会として後へ回す（決定B14補足①・B15）。
   * 失効・再計算に直接伴う更新も、次の失効へ進む前に適用する。後の段階へ送ると、連動して
   * 失効する親がその更新を受けられず、候補も親が消えた盤面で判定される。
   */
  private expireByCounterChange(
    event: RecordedTriggerEvent,
    depth: number,
    state: CascadeState,
  ): void {
    applyExpirationConditions(this.removalContext, event, (recorded) => {
      const removed = this.toTriggerEvent(recorded);
      const draft = openDraft(removed);
      state.derived.push(draft);
      const updates = this.matchUpdates(removed);
      if (updates.length > 0) {
        this.applyBatch({ cause: removed, updates, depth: depth + 1, draft }, state);
      }
      this.expireByCounterChange(removed, depth, state);
      this.detectInto(draft, removed, state.options);
    });
  }

  /**
   * 原因イベント自身が成立させた失効と、付与者の戦闘不能による解除。
   *
   * 更新を伴わなければ、1件ごとに制御側へ渡して連鎖を終えてから次へ進む（R-EFF-09）。更新を
   * 伴う場合は、更新の途中に発動を挟まないよう発動機会として集め、原因の機会より先に返す。
   */
  private removeByCause(
    event: RecordedTriggerEvent,
    options: EventProcessingOptions,
    holdsActivations: boolean,
  ): readonly ActivationOpportunity[] {
    const held: ActivationOpportunity[] = [];
    const hold = (caused: RecordedTriggerEvent): void => {
      // 集約の原因（攻撃前の最初の観測）は、解除への反応には引き継がない。
      const { dispatchOf, getActivationGuard } = options;
      const processed = this.process(caused, {
        dispatchOf,
        getActivationGuard,
        resolveCaused: hold,
      });
      held.push(...processed.preceding, processed.origin, ...processed.derived);
    };
    const resolveCaused = holdsActivations ? hold : options.resolveCaused;
    const onRemoved: RemovalEventHandler = (recorded) =>
      resolveCaused(this.toTriggerEvent(recorded));
    applyExpirationConditions(this.removalContext, event, onRemoved);
    applyMarkerSourceDefeatRemovals(this.removalContext, event, onRemoved);
    applyEffectSourceDefeatRemovals(this.removalContext, event, onRemoved);
    return held;
  }

  private detectInto(
    draft: OpportunityDraft,
    trigger: RecordedTriggerEvent,
    options: EventProcessingOptions,
  ): void {
    // PSとメモリーは同じ盤面を読むため、検索表を共有する（決定B19）。
    const board = createUnitBoard(this.context.getUnits());
    if (canCauseActivation(trigger, "UNIT")) {
      for (const candidate of this.detectPassives(trigger, board, draft, options)) {
        draft.candidates.push({ ...candidate, triggerEvent: trigger });
      }
    }
    if (canCauseActivation(trigger, "MEMORY")) {
      for (const candidate of this.detectMemories(trigger, board, draft)) {
        draft.memoryCandidates.push({ ...candidate, triggerEvent: trigger });
      }
    }
  }

  private detectPassives(
    event: RecordedTriggerEvent,
    board: UnitBoard,
    draft: OpportunityDraft,
    { dispatchOf, getActivationGuard }: EventProcessingOptions,
  ): PassiveCandidateGroup {
    const { cause } = draft;
    const { definitions, turnNumber, resolutionPhase, diagnostics } = this.context;
    const candidates = detectPassiveCandidates({
      event,
      board,
      triggerIndexes: definitions.triggerIndexes,
      unitDefinitions: definitions.unitDefinitions,
      effectActions: definitions.effectActions,
      dispatch: dispatchOf(draft.event),
      activationGuard: getActivationGuard(),
      turnNumber: conditionTurnNumber(definitions, turnNumber),
      ...(resolutionPhase !== undefined ? { resolutionPhase } : {}),
      triggerSkillUse: this.triggerSkillUseAsOfNow(event),
      ...(diagnostics !== undefined
        ? {
            onSuppressed: ({ reason, missingContext, ...candidate }) =>
              diagnostics.passiveSuppressed(candidate, event, {
                stage: "DETECTION",
                reason,
                cause,
                ...(missingContext !== undefined ? { missingContext } : {}),
              }),
          }
        : {}),
    });
    if (diagnostics !== undefined) {
      for (const candidate of candidates) {
        diagnostics.passiveDetected(candidate, event, cause);
      }
    }
    return candidates;
  }

  private detectMemories(
    event: RecordedTriggerEvent,
    board: UnitBoard,
    { cause }: OpportunityDraft,
  ): MemoryCandidateGroup {
    const { definitions, turnNumber, resolutionPhase, diagnostics } = this.context;
    const candidates = detectMemoryCandidates({
      event,
      board,
      triggerIndexes: definitions.triggerIndexes,
      effectActions: definitions.effectActions,
      ...(resolutionPhase !== undefined ? { resolutionPhase } : {}),
      turnNumber: conditionTurnNumber(definitions, turnNumber),
      ...(diagnostics !== undefined
        ? {
            onSuppressed: ({ candidate, mismatch }) =>
              diagnostics.memorySuppressed(candidate, event, {
                stage: "DETECTION",
                reason: mismatch.reason,
                ...("missingContext" in mismatch
                  ? { missingContext: mismatch.missingContext }
                  : {}),
                cause,
              }),
          }
        : {}),
    });
    if (diagnostics !== undefined) {
      for (const candidate of candidates) {
        diagnostics.memoryDetected(candidate, event, cause);
      }
    }
    return candidates;
  }

  /**
   * R-PS-04: `event`が属するスキル使用の、現在の最終イベントまでの実績。`event`自身の連番では
   * 区切らない — 1ヒットの複数イベントは記録し終えてから順に通知されるため、通知の時点では
   * 後続のイベントが表す命中・処理も既に起きている。
   */
  private triggerSkillUseAsOfNow(event: RecordedTriggerEvent): TriggerSkillUseRecord {
    const { recorder } = this.context;
    return event.skillUseId === undefined
      ? NO_TRIGGER_SKILL_USE
      : recorder.skillUseHistory.recordAsOf(event.skillUseId, recorder.lastSequence);
  }
}

const NO_UPDATES: readonly MatchedCounterUpdate[] = [];

function openDraft(
  event: RecordedTriggerEvent,
  cause: RecordedTriggerEvent = event,
): OpportunityDraft {
  return { event, cause, candidates: [], memoryCandidates: [] };
}

function hasCandidates({ candidates, memoryCandidates }: OpportunityDraft): boolean {
  return candidates.length > 0 || memoryCandidates.length > 0;
}

function toOpportunity({
  event,
  candidates,
  memoryCandidates,
}: OpportunityDraft): ActivationOpportunity {
  return { event, candidates, memoryCandidates };
}
