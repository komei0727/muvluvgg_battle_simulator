import type { BattleDefinitions } from "../model/battle-definitions.js";
import { NO_MEMORIES } from "../model/battle-definitions.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { ResolutionExecutionGuard } from "../model/resolution-execution-guard.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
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
import type { ActivationOpportunity } from "../triggering/activation-opportunity.js";
import type { CandidateDiagnosticScope } from "../triggering/candidate-diagnostic-scope.js";
import type { ActiveEffectSequenceResolution } from "../triggering/effect-sequence-runtime-counter-matcher.js";
import type { MemoryCandidateGroup } from "../triggering/memory-candidate.js";
import { detectMemoryCandidates } from "../triggering/memory-trigger-matcher.js";
import type { PassiveCandidateGroup } from "../triggering/passive-candidate.js";
import { detectPassiveCandidates } from "../triggering/passive-trigger-matcher.js";
import type { EventProcessingOptions } from "../triggering/resolve-passive-chain.js";
import type { RecordedTriggerEvent } from "../triggering/trigger-event.js";
import {
  applyEffectSourceDefeatRemovals,
  applyExpirationConditions,
  applyMarkerSourceDefeatRemovals,
  type ExpirationMarkerRemovalContext,
} from "./expiration-marker-removal-application-service.js";
import {
  applyEffectRuntimeCounterUpdates,
  applyEffectSequenceRuntimeCounterUpdates,
  skillRuntimeCounterUpdateSteps,
  type RuntimeCounterUpdateContext,
} from "./runtime-counter-update-service.js";

/** 1解決スコープの間、固定の値と最新状態への参照。 */
export interface BattleEventProcessorContext {
  readonly definitions: BattleDefinitions;
  readonly recorder: EventRecorder;
  readonly turnNumber: number;
  readonly cycleNumber: number;
  readonly actionId?: ActionId;
  readonly resolutionScopeId: ResolutionScopeId;
  readonly rootEventId: DomainEventId;
  readonly resolutionPhase?: ResolutionPhase;
  readonly executionGuard: ResolutionExecutionGuard;
  /** 進行中のEffectSequence。登録・削除は解決スコープのライフサイクル管理側が行う。 */
  readonly activeEffectSequenceResolutions: ReadonlyMap<SkillUseId, ActiveEffectSequenceResolution>;
  readonly diagnostics?: CandidateDiagnosticScope;
  getUnits(): readonly BattleUnit[];
  setUnits(units: readonly BattleUnit[]): void;
}

/**
 * 記録済みイベント1件に対する状態更新と候補検出の共通手順（決定B1・B2）。通常行動・PS・
 * メモリーのどの経路が発行したイベントも同じ手順を通る。即時に発動するか保留するかは決めず、
 * 発動機会を制御側（`PassiveChainResolver`）へ返す。
 *
 * 手順は`08_ドメインイベント.md`「イベント発行と処理」に従う。
 * 1. カウンター更新（R-EFF-11: SkillRuntime → AppliedEffect → EffectSequence）
 * 2. 特殊失効（R-EFF-08）— 更新後のカウンター値を読むため、1の後に置く
 * 3. 付与者の戦闘不能による解除（R-EFF-10: Marker → AppliedEffect）
 * 4. PS・メモリー候補の検出（R-PS-01・R-MEM-01）
 *
 * 1〜3が発行したイベントは、4より前に`resolveCaused`で制御側へ渡す。
 */
export class BattleEventProcessor {
  private readonly context: BattleEventProcessorContext;
  private readonly counterContext: RuntimeCounterUpdateContext;
  private readonly removalContext: ExpirationMarkerRemovalContext;
  /**
   * カウンター更新を済ませたイベント。加算は冪等でないため、同じイベントが再び届いても更新は
   * 1回に限る。2つのスコープは別々の対象を持つため独立して記録する。
   */
  private readonly appliedEffectCounterEventIds = new Set<DomainEventId>();
  private readonly effectSequenceCounterEventIds = new Set<DomainEventId>();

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
      ...shared,
      effectActions: context.definitions.effectActions,
      executionGuard: context.executionGuard,
    };
  }

  /** 記録済みイベントを、照合と因果関係の引き継ぎに使う形へ変換する。 */
  toTriggerEvent(event: BattleDomainEvent): RecordedTriggerEvent {
    const targetMaximumHp = this.context.recorder.targetMaximumHpOf(event);
    return {
      eventId: event.eventId,
      sequence: event.sequence,
      ...(event.skillUseId !== undefined ? { skillUseId: event.skillUseId } : {}),
      eventType: event.eventType,
      category: event.category === "DIAGNOSTIC" ? "FACT" : event.category,
      ...(event.sourceUnitId !== undefined ? { sourceUnitId: event.sourceUnitId } : {}),
      ...(event.sourceSide !== undefined ? { sourceSide: event.sourceSide } : {}),
      ...(event.targetUnitIds !== undefined ? { targetUnitIds: event.targetUnitIds } : {}),
      payload: event.payload,
      ...(targetMaximumHp !== undefined ? { targetMaximumHp } : {}),
    };
  }

  process(event: RecordedTriggerEvent, options: EventProcessingOptions): ActivationOpportunity {
    this.maintainState(event, options);
    return {
      event,
      candidates: this.detectPassives(event, options),
      memoryCandidates: this.detectMemories(event, options),
    };
  }

  /**
   * `event`を原因とするSkillRuntimeカウンターの更新。1件ごとに`yield`するため、呼び出し側は
   * その連鎖を終えてから再開する。
   */
  skillRuntimeCounterUpdates(
    event: RecordedTriggerEvent,
    skillUseId?: SkillUseId,
  ): Generator<BattleDomainEvent, void, unknown> {
    return skillRuntimeCounterUpdateSteps(
      this.counterContext,
      this.context.definitions,
      event,
      skillUseId,
    );
  }

  private maintainState(
    event: RecordedTriggerEvent,
    { scope, resolveCaused }: EventProcessingOptions,
  ): void {
    const { executionGuard, activeEffectSequenceResolutions } = this.context;
    const onRemoved = (recorded: BattleDomainEvent): void =>
      resolveCaused(this.toTriggerEvent(recorded));
    const onCounterChanged = (recorded: BattleDomainEvent): void =>
      executionGuard.withinCounterUpdate(() => onRemoved(recorded));

    if (scope === "ACTION") {
      // 連鎖が発行したイベントのSkillRuntime更新は、PSの発動・完了イベントに限って発動処理が
      // 行う。ここで全イベントへ広げると、これまで進まなかったカウンターが進み発動結果が変わる。
      for (const recorded of this.skillRuntimeCounterUpdates(event)) {
        onCounterChanged(recorded);
      }
    }
    applyEffectRuntimeCounterUpdates(
      this.counterContext,
      this.appliedEffectCounterEventIds,
      event,
      event.eventId,
      event.skillUseId,
      onCounterChanged,
    );
    applyEffectSequenceRuntimeCounterUpdates(
      this.counterContext,
      this.effectSequenceCounterEventIds,
      activeEffectSequenceResolutions,
      event,
      event.eventId,
      onCounterChanged,
    );
    applyExpirationConditions(this.removalContext, event, scope, onRemoved);
    applyMarkerSourceDefeatRemovals(this.removalContext, event, onRemoved);
    applyEffectSourceDefeatRemovals(this.removalContext, event, onRemoved);
  }

  private detectPassives(
    event: RecordedTriggerEvent,
    { dispatch, cause, getActivationGuard }: EventProcessingOptions,
  ): PassiveCandidateGroup {
    const { definitions, turnNumber, resolutionPhase, diagnostics } = this.context;
    const candidates = detectPassiveCandidates({
      event,
      units: this.context.getUnits(),
      unitDefinitions: definitions.unitDefinitions,
      skillDefinitions: definitions.skillDefinitions,
      effectActions: definitions.effectActions,
      dispatch,
      activationGuard: getActivationGuard(),
      turnNumber,
      ...(resolutionPhase !== undefined ? { resolutionPhase } : {}),
      triggerSkillUse: this.triggerSkillUseAsOfNow(event),
      ...(diagnostics !== undefined
        ? {
            onSuppressed: ({ reason, missingContext, ...candidate }) =>
              diagnostics.passiveSuppressed(candidate, event, {
                stage: "DETECTION",
                reason,
                ...(cause !== undefined ? { cause } : {}),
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
    { cause }: EventProcessingOptions,
  ): MemoryCandidateGroup {
    const { definitions, turnNumber, resolutionPhase, diagnostics } = this.context;
    const candidates = detectMemoryCandidates({
      event,
      units: this.context.getUnits(),
      memoriesBySide: definitions.memoriesBySide ?? NO_MEMORIES,
      effectActions: definitions.effectActions,
      ...(resolutionPhase !== undefined ? { resolutionPhase } : {}),
      turnNumber,
      ...(diagnostics !== undefined
        ? {
            onSuppressed: ({ candidate, mismatch }) =>
              diagnostics.memorySuppressed(candidate, event, {
                stage: "DETECTION",
                reason: mismatch.reason,
                ...("missingContext" in mismatch
                  ? { missingContext: mismatch.missingContext }
                  : {}),
                ...(cause !== undefined ? { cause } : {}),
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
