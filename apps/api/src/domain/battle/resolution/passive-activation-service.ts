import {
  composeResourceGainRate,
  consumePp,
  increaseExGauge,
  recordExtraGaugeOverflowDiscardedIfAny,
  recordResourceChangeIfAny,
  requireUnit,
  type ResourceChangeRecordContext,
} from "./action-resolution-shared.js";
import { recordCooldownStart } from "./action-completion.js";
import {
  resolveEffectSequencePlan,
  type EffectActionGroupContext,
  type UnitsBox,
} from "./effect-action-group-resolver.js";
import type { DamageResultRegistry } from "../skill/formula-evaluator.js";
import {
  emitEffectDurationReducedEvents,
  expireEffects,
  settleGrantScopeDecrement,
  settleGrantScopeDecrementSteps,
  type ExpirationSeed,
} from "../effects/duration-expiry-service.js";
import {
  resolveBreakSteps,
  type BreakResolutionContext,
} from "../effects/break-resolution-service.js";
import type { BreakDeferral } from "../model/break-deferral.js";
import {
  decrementGrantingSkillUseDurations,
  decrementOutOfActionGrantDurations,
  decrementSkillUseEffectDurations,
  reapplySkillUseDurationDecrement,
} from "../model/applied-effect-duration.js";
import {
  collectPreAttackObservations,
  resolveMemoryEffectSequenceOrder,
  resolveSkillOrder,
} from "../skill/skill-resolution-service.js";
import { recordPreAttackObservation, shouldObserve } from "./pre-attack-observation-service.js";
import type { TriggerContext } from "../targeting/target-selection-policy.js";
import { isDefeated, type BattleUnit } from "../model/battle-unit.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import type { ExerciseRuntime } from "../model/exercise-runtime.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import type { PassiveActivationDeferral, ResolutionResult } from "./resolution-result.js";
import type { EventRecorder } from "../events/event-recorder.js";
import type {
  ActionId,
  DomainEventId,
  ResolutionScopeId,
  SkillUseId,
} from "../../shared/event-ids.js";
import type { RandomSource } from "../../ports/random-source.js";
import { DomainValidationError } from "../../shared/errors.js";
import {
  findMemoryTriggerMismatch,
  type MemoryTriggerMismatch,
} from "../triggering/memory-trigger-matcher.js";
import type { MemoryCandidate } from "../triggering/memory-candidate.js";
import type { ActiveEffectSequenceResolution } from "../triggering/effect-sequence-runtime-counter-matcher.js";
import {
  beginEffectSequenceResolution as beginEffectSequenceResolutionService,
  finalizeEffectSequenceResolution as finalizeEffectSequenceResolutionService,
  finalizeEffectSequenceResolutionSteps as finalizeEffectSequenceResolutionStepsService,
  finalizeResolutionScope as finalizeResolutionScopeService,
  type ResolutionScopeLifecycleContext,
} from "./resolution-scope-lifecycle-service.js";
import type { RuntimeCounterUpdateDefinition } from "../../catalog/definitions/runtime-counter-update-definition.js";
import type { SkillDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { PassiveChainLimits } from "../model/passive-chain-limits.js";
import { ResolutionExecutionGuard } from "../model/resolution-execution-guard.js";
import { BattleEventProcessor } from "./battle-event-processor.js";
import { PendingOpportunityFrame } from "../triggering/activation-opportunity.js";
import { CandidateDiagnosticScope } from "../triggering/candidate-diagnostic-scope.js";
import type { PassiveCandidate } from "../triggering/passive-candidate.js";
import {
  PassiveChainResolver,
  type OpportunityRoute,
  type PassiveActivationCompletion,
  type PassiveActivationStep,
  type PassiveChainDependencies,
} from "../triggering/resolve-passive-chain.js";
import type { RecordedTriggerEvent } from "../triggering/trigger-event.js";
import { collectEffectActionReferences } from "../../catalog/definitions/effect-step-walk.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { ResolutionPhase } from "../../catalog/definitions/condition-definition.js";
import type {
  ObservedTargetSelection,
  TargetSelectionObserver,
} from "../targeting/stat-target-preview.js";
import type { TargetBindingSelectionObserver } from "../skill/skill-resolution-service.js";

/**
 * `11_インフラストラクチャ設計.md`「SimulationExecutionGuard」の既定値。
 * 運用値は`SIMULATION_MAX_PASSIVE_DEPTH`等の環境変数から
 * `BattleDefinitions.executionLimits`経由で上書きでき、この定数は上書きが
 * 無い場合（テスト・CLI・既定構成）に使われる。
 */
export const DEFAULT_PASSIVE_CHAIN_LIMITS: PassiveChainLimits = {
  maxPassiveDepth: 8,
  /**
   * REL-005（Issue #198）の実測（`LOAD-CAPACITY-002`）で、production Catalogの
   * 5対5・99ターン・DETAILEDの全29編成（ミラー14・混成15）を走査すると、
   * 1解決スコープあたり最大54件の効果解決を必要とする。旧値50はこれを**下回って
   * おり**、正常な混成編成が`EXECUTION_LIMIT_EXCEEDED`（503）で落ちていた
   * （暴走した定義ではなく、対象数の多いEffectSequenceが正しく解決された結果）。
   * 実測値の約1.9倍の100へ引き上げた（`maxPassiveDepth`は実測4に対し8で2倍の余裕が
   * あるため据え置き）。
   *
   * ただし上の走査はMemoryを持たない編成だけだった。戦闘開始時の1解決スコープには
   * 両陣営のMemoryが味方全体・敵全体へ付与する効果と戦闘開始時PSの効果がまとめて
   * 積まれるため、両陣営がMemoryを積むと100を超える（味方4枠・敵6枠の実在編成で115件）。
   * 付与の多いMemory・PS持ちユニットを1枠ずつ入れ替える局所探索で詰めた最大構成
   * （`testing/scenario/memory-heavy-formation.ts`）は、通常戦闘・総力戦とも233件を
   * 必要とする。局所探索は全組み合わせの最悪を保証しないため、実測値の約2.1倍へ
   * 引き上げる。
   */
  maxEffectsPerScope: 500,
  maxEffectRuntimeCounterDepth: 10,
};

/** `PassiveActivationRuntime`が1解決スコープ分の発動処理を行うために必要な依存。 */
export interface PassiveActivationRuntimeContext {
  readonly definitions: BattleDefinitions;
  readonly random: RandomSource;
  readonly recorder: EventRecorder;
  readonly turnNumber: number;
  readonly cycleNumber: number;
  readonly resolutionScopeId: ResolutionScopeId;
  readonly rootEventId: DomainEventId;
  /** 行動外のトップレベルイベント（ターン開始・終了など）から発動する場合は`undefined`。 */
  readonly actionId?: ActionId;
  readonly limits?: PassiveChainLimits;
  /**
   * R-TEX-02: Battleが所有する演習状態。PS/Memoryの連鎖が与えるダメージも
   * 同じ規則で計上するため、解決する`EffectActionGroupContext`へそのまま渡す。
   */
  readonly exercise?: ExerciseRuntime;
  /**
   * `RESOLUTION_PHASE`（TRIGGER_EXCLUSION_TIMING）が参照する、この
   * 解決スコープのroot事象が属するBattle/Turn phase。呼び出し側（`battle.ts`の
   * `TurnStarted`/`TurnCompleting`呼び出し等）が1解決スコープにつき1回だけ決める。
   * 行動中の解決スコープでは`undefined`（既定値、いずれの`phase`とも一致しない）。
   */
  readonly resolutionPhase?: ResolutionPhase;
  /**
   * PS・Memoryの束縛を確定させるたびに知らせる先。戦術演習のプレビューが開始時の処理にだけ
   * 渡す。知らせるだけで、解決・乱数・イベントには影響しない。
   */
  readonly targetSelectionObserver?: TargetSelectionObserver;
}

function toResourceChangeContext(
  context: PassiveActivationRuntimeContext,
  skillUseId?: SkillUseId,
): ResourceChangeRecordContext {
  return {
    recorder: context.recorder,
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    resolutionScopeId: context.resolutionScopeId,
    rootEventId: context.rootEventId,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    ...(skillUseId !== undefined ? { skillUseId } : {}),
  };
}

/**
 * PS・メモリーの発動処理と、通常行動から見た連鎖の入口。1解決スコープ（1行動、または
 * ターン開始・終了などの行動外トップレベルイベント）ごとに1つ生成し、`onFactEvent`を
 * そのスコープ内で起きるFACT/TIMINGイベントの都度呼び出す。`units`の最新状態を保持し、
 * 状態更新と候補検出は`BattleEventProcessor`、発動機会の解決は`PassiveChainResolver`へ任せる。
 * どちらも1つだけ作るため、R-PS-07の発動済み集合と実行上限はスコープの全入口で共有される。
 */
export class PassiveActivationRuntime {
  private readonly context: PassiveActivationRuntimeContext;
  private units: readonly BattleUnit[];
  /**
   * EFF-006: `R-EFF-11`の`EffectSequence`スコープ。`EffectSequence`
   * 自身は状態を持たないため、`BattleEventProcessor`のカウンター更新が
   * `units`だけからcounterUpdates定義を再発見できない（`AppliedEffect`の
   * `units[].appliedEffects[]`、`SkillRuntime`の`SkillDefinition.counterUpdates`
   * と異なる）。呼び出し側（`action-skill-use-resolver.ts`／
   * `action-charge-resolver.ts`／`activatePassiveCandidate`自身）が
   * `beginEffectSequenceResolution`で1回の解決の開始を登録し、
   * `finalizeEffectSequenceResolution`（またはPS連鎖内部用のgenerator版）で
   * その終了時にこのMapからエントリ自体を削除する。
   */
  private readonly activeEffectSequenceResolutions = new Map<
    SkillUseId,
    ActiveEffectSequenceResolution
  >();
  /**
   * R-SKL-08: `DAMAGE_DEALT_RATIO`/`DAMAGE_RECEIVED_RATIO`
   * が参照する「同じ解決スコープ内の直前DAMAGE結果」。このクラス自体が
   * 「1解決スコープ（=1行動、または行動外トップレベルイベント）につき1つだけ
   * 生成される」契約（コンストラクタのコメント、R-PS-07と同じ境界）を持つため、
   * インスタンスフィールドとして持てばスコープ境界と寿命が自然に一致する —
   * 明示的な破棄処理は不要（このインスタンス自体がGCされれば消える）。
   * `getUnitLastDamageResults`経由でPS連鎖内の`groupContext`（このクラス自身が
   * 構築）と、呼び出し元（`action-skill-use-resolver.ts`/`action-charge-resolver.ts`が
   * 構築する、この行動自身のEffectSequence用`EffectActionGroupContext`）の
   * 両方が同じインスタンスを共有する。
   */
  private readonly damageResults: DamageResultRegistry = new Map();
  /**
   * `R-ATM-01`の保留フレーム（トップレベルの効果処理フェーズ用）。AS/EX使用・チャージ解放・
   * ブレイク待ちが`beginEffectProcessingPhase`等で開き、`drainEffectProcessingPhase`で
   * 閉じて排出する。PS/Memory自身の効果処理は`PassiveChainResolver`が別のフレームを開くため、
   * ここへは登録も排出もしない。
   */
  private readonly openFrames: PendingOpportunityFrame[] = [];
  private readonly processor: BattleEventProcessor;
  private readonly resolver: PassiveChainResolver;
  /**
   * トップレベルのイベントの経路（`R-ATM-01`）: 効果処理フェーズの進行中に届いたFACTイベントは
   * 開いているフレームへ保留し、TIMINGイベントとフェーズ外のイベントは直ちに解決する。
   */
  private readonly actionRoute: OpportunityRoute = {
    scope: "ACTION",
    frameFor: (event) =>
      event.category === "TIMING" ? undefined : this.openFrames[this.openFrames.length - 1],
  };

  constructor(context: PassiveActivationRuntimeContext, initialUnits: readonly BattleUnit[]) {
    this.context = context;
    this.units = initialUnits;
    // 上限の解決順: 呼び出し側の明示（単体テスト）→ 戦闘単位の運用設定 → 既定値。
    const executionGuard = new ResolutionExecutionGuard(
      context.limits ?? context.definitions.executionLimits ?? DEFAULT_PASSIVE_CHAIN_LIMITS,
    );
    const { candidateDiagnostics } = context.definitions;
    const diagnostics =
      candidateDiagnostics === undefined
        ? undefined
        : new CandidateDiagnosticScope(candidateDiagnostics, context.resolutionScopeId);
    this.processor = new BattleEventProcessor({
      definitions: context.definitions,
      recorder: context.recorder,
      turnNumber: context.turnNumber,
      cycleNumber: context.cycleNumber,
      ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
      resolutionScopeId: context.resolutionScopeId,
      rootEventId: context.rootEventId,
      ...(context.resolutionPhase !== undefined
        ? { resolutionPhase: context.resolutionPhase }
        : {}),
      executionGuard,
      activeEffectSequenceResolutions: this.activeEffectSequenceResolutions,
      ...(diagnostics !== undefined ? { diagnostics } : {}),
      getUnits: () => this.units,
      setUnits: (units) => {
        this.units = units;
      },
    });
    this.resolver = new PassiveChainResolver(this.chainDependencies(executionGuard, diagnostics));
  }

  /** `action-skill-use-resolver.ts`/`action-charge-resolver.ts`が自身のEffectSequenceへも同じregistryを渡すための公開アクセサ。 */
  get damageResultsRegistry(): DamageResultRegistry {
    return this.damageResults;
  }

  get currentUnits(): readonly BattleUnit[] {
    return this.units;
  }

  /**
   * EFF-006: 呼び出し側（`action-skill-use-resolver.ts`のAS/EX、
   * `action-charge-resolver.ts`のチャージ解放、この行動専用`activatePassiveCandidate`
   * のPS自身のEffectSequence）が、これから解決する1つのEffectSequenceが宣言する
   * `counterUpdates`（あれば）を登録する。実装・詳細な理由は
   * `./resolution-scope-lifecycle-service.js`（REF-063 #3）へ抽出した。
   */
  beginEffectSequenceResolution(
    skillUseId: SkillUseId,
    actorUnitId: BattleUnitId,
    skillDefinitionId: SkillDefinitionId,
    counterUpdates: readonly RuntimeCounterUpdateDefinition[],
  ): void {
    beginEffectSequenceResolutionService(
      this.activeEffectSequenceResolutions,
      skillUseId,
      actorUnitId,
      skillDefinitionId,
      counterUpdates,
    );
  }

  /**
   * `R-ATM-02` #2「効果処理フェーズ」の開始。以降`drainEffectProcessingPhase`までの
   * 間に`onFactEvent`へ届いたFACTイベントは、状態保守だけを即時に確定させ、PS/Memory
   * 候補の**発動**を保留する（`R-ATM-01`）。TIMINGイベント（`EffectStepStarting`・
   * `EffectActionStarting`・`UnitBeingAttacked`・`DamageWillBeApplied`）は保留の
   * 対象外で従来どおり即時解決する — 効果処理中のTIMINGイベントを発動契機から
   * 外すのは`R-ATM-04`の担当であり、本メソッドの責務ではない。
   *
   * 呼び出し側（AS/EX使用・チャージ解放）は`applyEffectActionGroups`の直前に呼び、
   * 完了イベント（`SkillUseCompleted`等）を`onFactEvent`へ渡した直後に
   * `drainEffectProcessingPhase`を必ず対で呼ぶ。
   */
  beginEffectProcessingPhase(): void {
    this.openFrames.push(new PendingOpportunityFrame());
    // R-TEX-03 #5: ブレイク保留フレームは`R-ATM-01`の保留キューと同じ寿命・同じ
    // 入れ子を持つ（`05_ドメインモデル.md`「BreakResolutionService」）ため、同じ位置で
    // 開く。閉じるのは`drainEffectProcessingPhase`ではなく`resolveDeferredBreak`
    // である — 解決は完了イベントの**発行前**であり、保留キューの排出（後段フェーズ、
    // 完了イベントの発行後）より早いためである（R-TEX-06 #5）。
    this.breakDeferral?.beginEffectProcessing();
  }

  /**
   * R-TEX-03 #5: 効果処理フェーズの外でHP0へ到達したブレイク（行動開始時の継続ダメージ）
   * 用の、発動だけの保留フレーム。到達イベントとブレイク解決が発行するイベントの候補を
   * 保留キューへ積み、ブレイク復活の後に`drainEffectProcessingPhase`で発動させる —
   * 効果処理の内側で到達したブレイク（R-TEX-06 #6）と同じ順序にそろえるためである。
   * ブレイク自体は保留しない（`breakDeferral`を開かない）ため、到達時点で解決する。
   */
  activationDeferralForBreak(): PassiveActivationDeferral {
    return {
      begin: () => {
        this.openFrames.push(new PendingOpportunityFrame());
      },
      drain: (cursor, units) => this.drainEffectProcessingPhase(cursor, units),
    };
  }

  /** R-TEX-03 #5の保留先。演習でなければ保留窓そのものが存在しない。 */
  private get breakDeferral(): BreakDeferral | undefined {
    return this.context.exercise?.deferredBreaks;
  }

  /**
   * R-TEX-06 #5: 効果処理フェーズの末尾（追撃を含む全stepの解決後・完了イベントの
   * 発行前）で、保留したブレイクを解決する。トップレベルの効果処理（AS/EX使用・
   * チャージ解放）専用の入口で、`beginEffectProcessingPhase`と対で呼ぶ。
   *
   * R-TEX-06 #6: ここで発行するイベント（`UnitBroken`・解除の`EffectRemoved`／
   * `MarkerRemoved`・`UnitRevived`・強化の`CombatStatChanged`）は`onFactEvent`へ渡す。
   * 効果処理フェーズはまだ開いているため、それらのPS/Memory候補は`R-ATM-01`の保留
   * キューへ積まれ、完了イベント自身の候補より前に後段フェーズで発動する。
   *
   * R-TEX-06 #7: 中断した効果処理でも呼ぶ — 発生済みの事実を中断は消さない。
   */
  resolveDeferredBreak(
    skillUseId: SkillUseId,
    cursor: DomainEventId,
    units?: readonly BattleUnit[],
  ): ResolutionResult {
    if (units !== undefined) {
      this.units = units;
    }
    const pending = this.breakDeferral?.endEffectProcessing();
    const exercise = this.context.exercise;
    if (pending === undefined || exercise === undefined) {
      return { units: this.units, lastEventId: cursor };
    }
    const steps = resolveBreakSteps(
      this.breakResolutionContext(exercise, skillUseId),
      this.units,
      pending.targetUnitId,
      this.context.definitions.effectActions,
      pending.causeEventId,
      pending.defeatSource,
    );
    let step = steps.next();
    while (!step.done) {
      this.units = step.value.units;
      for (const recorded of step.value.events) {
        this.units = this.onFactEvent(recorded, this.units).units;
      }
      step = steps.next(this.units);
    }
    this.units = step.value.units;
    return { units: this.units, lastEventId: step.value.lastEventId };
  }

  /**
   * `resolveDeferredBreak`のPS/Memory自身のEffectSequence版。generator駆動の経路
   * であるため、各stepのイベントを`DEFERRED_EVENT`として`yield`し、進行中の
   * 発動自身の保留フレームへ参加させる（`R-ATM-01`）。
   *
   * `this.onFactEvent`を再帰させてはならない — トップレベルの経路で処理され、この発動の
   * 保留フレームを通らずに候補が発動してしまう。`EFFECT_RESOLVED`ではなく`DEFERRED_EVENT`を使うのは、ブレイク解決が
   * 効果解決数Guardの数える「実際に解決した効果」ではなく効果処理フェーズ境界の処理で
   * あり、同じ位置の`EffectSequence`スコープ`RuntimeCounterReset`と同じ扱いになる
   * ためである。
   */
  private *resolveDeferredBreakSteps(
    skillUseId: SkillUseId,
    cursor: DomainEventId,
  ): Generator<PassiveActivationStep, DomainEventId, unknown> {
    const pending = this.breakDeferral?.endEffectProcessing();
    const exercise = this.context.exercise;
    if (pending === undefined || exercise === undefined) {
      return cursor;
    }
    const steps = resolveBreakSteps(
      this.breakResolutionContext(exercise, skillUseId),
      this.units,
      pending.targetUnitId,
      this.context.definitions.effectActions,
      pending.causeEventId,
      pending.defeatSource,
    );
    let step = steps.next();
    while (!step.done) {
      this.units = step.value.units;
      for (const recorded of step.value.events) {
        yield { kind: "DEFERRED_EVENT", event: this.toTriggerEvent(recorded) };
      }
      step = steps.next(this.units);
    }
    this.units = step.value.units;
    return step.value.lastEventId;
  }

  /**
   * `resolveBreakSteps`が要求する因果関係コンテキスト。`onFactEventForPassiveChain`は
   * 渡さない — 両方の呼び出し側が自分でstepを駆動し、それぞれの経路に合った方法
   * （トップレベルは`onFactEvent`、PS連鎖内部は`DEFERRED_EVENT`のyield）で候補へ
   * 届けるためである。
   */
  private breakResolutionContext(
    exercise: ExerciseRuntime,
    /**
     * HP0へ到達した効果処理の`SkillUseId`。解決位置がフェーズ末尾へ移っても、
     * ブレイク解決が発行するイベントはその効果処理に属する（`08_ドメインイベント.md`
     * 「同じSkillUseIdに属するイベント」）ため、到達時点と同じ`skillUseId`を載せる。
     */
    skillUseId: SkillUseId,
  ): BreakResolutionContext {
    return {
      recorder: this.context.recorder,
      turnNumber: this.context.turnNumber,
      cycleNumber: this.context.cycleNumber,
      ...(this.context.actionId !== undefined ? { actionId: this.context.actionId } : {}),
      skillUseId,
      resolutionScopeId: this.context.resolutionScopeId,
      rootEventId: this.context.rootEventId,
      exercise,
    };
  }

  /**
   * `R-ATM-02` #3「後段フェーズ」: 直前の効果処理フェーズで保留した候補グループを
   * イベント発生順に発動させる。完了イベント自身の候補はキューの末尾に積まれている
   * ため、保留分をすべて解決した後に発動する（`R-ATM-01`の即時解決規則の唯一の例外）。
   *
   * 中断（使用者戦闘不能）で終わった効果処理でも呼ぶ — 「発生済みイベントへの反応を
   * 中断が消すことはない」（`R-ATM-02`）。
   *
   * 戻り値は`onFactEvent`と同じ`ResolutionResult`。この呼び出し自身が何も発行
   * しなければ（保留候補が無い、または全て`R-PS-04`で破棄された場合）、受け取った
   * `cursor`をそのまま`lastEventId`として返す。
   */
  drainEffectProcessingPhase(
    cursor: DomainEventId,
    units?: readonly BattleUnit[],
  ): ResolutionResult {
    if (units !== undefined) {
      this.units = units;
    }
    const frame = this.openFrames.pop();
    if (frame === undefined) {
      return { units: this.units, lastEventId: cursor };
    }
    return this.resolveFrom(cursor, () => this.resolver.drain(frame));
  }

  /**
   * `run`が発行した最後のイベントを因果カーソルとして返す。何も発行しなければ`cursor`のまま。
   * 記録全体の末尾は使わない — 複数のイベントを先に記録してから1件ずつ渡す呼び出し側では、
   * `cursor`より後の無関係なイベントが既に記録されているため。
   */
  private resolveFrom(cursor: DomainEventId, run: () => void): ResolutionResult {
    const eventsStart = this.context.recorder.getEvents().length;
    run();
    const recorded = this.context.recorder.getEvents();
    const last = recorded.length > eventsStart ? recorded[recorded.length - 1] : undefined;
    return { units: this.units, lastEventId: last?.eventId ?? cursor };
  }

  private toTriggerEvent(event: BattleDomainEvent): RecordedTriggerEvent {
    return this.processor.toTriggerEvent(event);
  }

  /** 観測者があれば、束縛の確定を持ち主とターン番号を添えて渡す関数を作る。 */
  private selectionObserverFor(
    owner: Pick<
      ObservedTargetSelection,
      | "ownerKind"
      | "side"
      | "battleUnitId"
      | "skillDefinitionId"
      | "memoryIndex"
      | "triggeredEffectIndex"
      | "sequence"
    >,
  ): TargetBindingSelectionObserver | undefined {
    const observer = this.context.targetSelectionObserver;
    if (observer === undefined) {
      return undefined;
    }
    const turnNumber = this.context.turnNumber;
    return (selection) =>
      observer.record({
        ...owner,
        targetBindingId: selection.targetBindingId,
        turnNumber,
        selectedUnitIds: selection.selected.map((unit) => unit.battleUnitId),
        detail: selection.detail,
      });
  }

  /** 連鎖の制御側へ注入する、共通手順・発動処理・発動直前確認の文脈。 */
  private chainDependencies(
    executionGuard: ResolutionExecutionGuard,
    diagnostics: CandidateDiagnosticScope | undefined,
  ): PassiveChainDependencies {
    const { definitions, turnNumber, resolutionPhase } = this.context;
    return {
      processEvent: (event, options) => this.processor.process(event, options),
      getCurrentUnit: (battleUnitId) => requireUnit(this.units, battleUnitId),
      activate: (candidate, event) => this.activatePassiveCandidate(candidate, event),
      reconfirmMemoryCandidate: (candidate, event) =>
        this.reconfirmMemoryCandidate(candidate, event),
      activateMemory: (candidate, event) => this.activateMemoryCandidate(candidate, event),
      executionGuard,
      ...(diagnostics !== undefined ? { diagnostics } : {}),
      findUnit: (battleUnitId) => this.units.find((unit) => unit.battleUnitId === battleUnitId),
      getAllUnits: () => this.units,
      unitDefinitions: definitions.unitDefinitions,
      ...(resolutionPhase !== undefined ? { resolutionPhase } : {}),
      turnNumber,
    };
  }

  /**
   * `beginEffectSequenceResolution`/`finalizeEffectSequenceResolution(Steps)`/
   * `finalizeResolutionScope`（`./resolution-scope-lifecycle-service.js`、
   * REF-063 #3）へ渡す共通envelope。
   */
  private resolutionScopeLifecycleContext(): ResolutionScopeLifecycleContext {
    return {
      recorder: this.context.recorder,
      turnNumber: this.context.turnNumber,
      cycleNumber: this.context.cycleNumber,
      ...(this.context.actionId !== undefined ? { actionId: this.context.actionId } : {}),
      resolutionScopeId: this.context.resolutionScopeId,
      rootEventId: this.context.rootEventId,
    };
  }

  /**
   * EFF-006: `EffectSequence`は状態を持たないため、1回の解決が
   * 完了した時点で必ずそのcounterを破棄する。実装・詳細な理由は
   * `./resolution-scope-lifecycle-service.js`（REF-063 #3）へ抽出した。
   */
  private *finalizeEffectSequenceResolutionSteps(
    skillUseId: SkillUseId,
  ): Generator<BattleDomainEvent, void, void> {
    yield* finalizeEffectSequenceResolutionStepsService(
      this.resolutionScopeLifecycleContext(),
      this.activeEffectSequenceResolutions,
      () => this.units,
      (units) => {
        this.units = units;
      },
      skillUseId,
    );
  }

  /**
   * EFF-006: `finalizeEffectSequenceResolutionSteps`のトップレベル
   * 版。呼び出し側（AS/EX使用・チャージ解放）が、1つのEffectSequenceの解決
   * （`applyEffectActionGroups`の戻り）を受け取った直後に必ず1回呼ぶ。実装・
   * 詳細な理由は`./resolution-scope-lifecycle-service.js`（REF-063 #3）へ抽出した
   * （PS連鎖内部からはこのメソッドを呼んではならない、代わりに
   * `finalizeEffectSequenceResolutionSteps`を`yield*`委譲すること）。
   */
  finalizeEffectSequenceResolution(skillUseId: SkillUseId): readonly BattleUnit[] {
    return finalizeEffectSequenceResolutionService(
      this.resolutionScopeLifecycleContext(),
      this.activeEffectSequenceResolutions,
      () => this.units,
      (units) => {
        this.units = units;
      },
      skillUseId,
      (event, units) => this.onFactEvent(event, units).units,
    );
  }

  /**
   * `applyDamageAction`等が確定させたFACT/TIMINGイベントの都度呼び出す
   * トップレベルのエントリーポイント。状態更新と候補検出を済ませ、`R-ATM-01`に従って
   * 直ちに解決するか、開いている効果処理フェーズのフレームへ保留する。
   *
   * PS/Memoryの発動処理（`activatePassiveCandidate`等のgenerator本体）から呼び出してはならない。
   * 連鎖が発行したイベントは`PassiveActivationStep`として`yield`し、その発動自身の保留
   * フレームと反応スコープへ参加させる。
   *
   * 戻り値の`lastEventId`は、この呼び出しが発行・解決した連鎖まで含めた終端イベント。
   */
  onFactEvent(event: BattleDomainEvent, units: readonly BattleUnit[]): ResolutionResult {
    this.units = units;
    return this.resolveFrom(event.eventId, () =>
      this.resolver.resolveEvent(this.toTriggerEvent(event), this.actionRoute),
    );
  }

  /**
   * R-ATM-03: トップレベルの攻撃（AS/EX使用・チャージ解放）の攻撃前観測を、全対象ぶん
   * まとめて1つの発動機会として解決する。前段フェーズのイベントのため保留はしない。
   */
  onPreAttackObservations(
    events: readonly BattleDomainEvent[],
    units: readonly BattleUnit[],
    cursor: DomainEventId,
  ): ResolutionResult {
    const last = events[events.length - 1];
    if (last === undefined) {
      return { units, lastEventId: cursor };
    }
    this.units = units;
    return this.resolveFrom(last.eventId, () =>
      this.resolver.resolvePreAttackObservations(
        events.map((event) => this.toTriggerEvent(event)),
        this.actionRoute,
      ),
    );
  }

  /**
   * `R-EFF-11`「解決スコープ終了時にリセットするcounter」。実装・詳細な理由は
   * `./resolution-scope-lifecycle-service.js`（REF-063 #3）へ抽出した。
   */
  finalizeResolutionScope(cursor: DomainEventId, units?: readonly BattleUnit[]): ResolutionResult {
    // このruntimeは`onFactEvent`が渡された`units`だけを
    // 追跡する。イベントを伴わない純粋な状態変化（ターン単位期間の減算など）を
    // 呼び出し側が挟んだ場合、`this.units`はその分だけ古いため、スコープ終了時に
    // 最新の`units`を明示的に同期できるようにする（未指定なら従来どおり
    // `onFactEvent`が最後に受け取った状態から続ける）。
    if (units !== undefined) {
      this.units = units;
    }
    // `timeLimit.countGrantAction`: 行動の外（戦闘開始時・ターン開始時・ターン終了時）で
    // 付与した効果には完了を待つ行動が無いため、付与した解決フェーズの終了で減らす。
    // 行動内のスコープでは行動の完了処理（`action-completion.ts`）が既に減らしている。
    let scopeCursor = cursor;
    if (this.context.actionId === undefined) {
      const settled = settleGrantScopeDecrement(
        {
          recorder: this.context.recorder,
          turnNumber: this.context.turnNumber,
          cycleNumber: this.context.cycleNumber,
          resolutionScopeId: this.context.resolutionScopeId,
          rootEventId: this.context.rootEventId,
          onFactEventForPassiveChain: (event, unitsForChain) =>
            this.onFactEvent(event, unitsForChain).units,
        },
        this.units,
        decrementOutOfActionGrantDurations(this.units),
        this.context.definitions.effectActions,
        cursor,
      );
      this.units = settled.units;
      scopeCursor = settled.lastEventId;
    }
    const result = finalizeResolutionScopeService(
      this.resolutionScopeLifecycleContext(),
      this.context.definitions.unitDefinitions,
      this.context.definitions.skillDefinitions,
      this.units,
      scopeCursor,
      (event, currentUnits) => this.onFactEvent(event, currentUnits),
    );
    this.units = result.units;
    // 終了処理が発行したイベントの連鎖まで解決し終えたため、このスコープの使用を参照する
    // 候補・子の発動は残っていない。
    this.context.recorder.releaseResolutionScope(this.context.resolutionScopeId);
    return result;
  }

  /**
   * `08_ドメインイベント.md`「発動直前の再確認」Memory候補「trigger conditionが
   * 現在も成立」: 候補検出（R-MEM-01）と同じ照合を、発動直前の最新`this.units`で
   * もう一度行う。PS側の`reconfirmPassiveCandidate`（PP・クールタイム・発動済み
   * 集合も見る）と異なり、Memoryはtrigger自身の成立だけを見る（R-MEM-01「Memory
   * triggeredEffects はPP、クールタイム、先制攻撃、1解決スコープ1回制限を
   * 持たない」）。
   */
  private reconfirmMemoryCandidate(
    candidate: MemoryCandidate,
    event: RecordedTriggerEvent,
  ): MemoryTriggerMismatch | undefined {
    return findMemoryTriggerMismatch({
      triggeredEffect: candidate.triggeredEffect,
      effectActions: this.context.definitions.effectActions,
      side: candidate.side,
      event,
      units: this.units,
      ...(this.context.resolutionPhase !== undefined
        ? { resolutionPhase: this.context.resolutionPhase }
        : {}),
      turnNumber: this.context.turnNumber,
    });
  }

  /**
   * R-MEM-04「Memory の `EffectSequence` はスキルと同じく `R-SKL-01` から
   * `R-SKL-08` に従って解決する」: PSの`activatePassiveCandidate`に対応する
   * Memory版。R-MEM-01「Memory triggeredEffects はPP、クールタイム、先制攻撃、
   * 1解決スコープ1回制限を持たない」ため、PP消費・EX増加・クールタイム設定・
   * 発動済み集合への登録を一切行わず、`MemoryTriggered`→EffectSequence解決→
   * `MemoryResolved`だけを行う。使用者BattleUnitを持たない（R-MEM-04）ため
   * R-SKL-01の使用者戦闘不能による中断も持たず、常に`interrupted: false`を返す。
   *
   * `08_ドメインイベント.md`「発動直前の再確認」Memory候補「対象候補が1件以上
   * 存在する」: 対象解決（`resolveMemoryEffectSequenceOrder`）の結果が0件の場合は
   * `MemoryTriggered`自体を発行せずに終える（PS側の`PassiveCandidateSuppressed`
   * と同じくDIAGNOSTICイベントは発行しない — 既存のPS実装が
   * `PassiveCandidateDetected`/`Suppressed`を発行していないのと同じ扱い、
   * `08_ドメインイベント.md`「発行自体を省略する実装も許容する」）。
   */
  private *activateMemoryCandidate(
    candidate: MemoryCandidate,
    event: RecordedTriggerEvent,
  ): Generator<PassiveActivationStep, PassiveActivationCompletion, unknown> {
    const triggerEventId = event.eventId;
    const sequence = candidate.triggeredEffect.effectSequence;
    if (sequence.counterUpdates !== undefined && sequence.counterUpdates.length > 0) {
      // `EFFECT_SEQUENCE`スコープのRuntimeCounterは保持者ユニット
      // （`BattleUnit.effectSequenceCounters`、EFF-006）を前提とするため、
      // 使用者を持たないMemoryからは扱えない。黙って無視せず明確に拒否する。
      throw new DomainValidationError(
        "memory.triggeredEffects.effectSequence.counterUpdates",
        "EffectSequence-scoped RuntimeCounters require an owner BattleUnit, which Memory triggeredEffects do not have (R-MEM-04)",
      );
    }

    // CAP_TRIGGER_CONTEXT（RES-005）/ CAP_TRIGGER_PAYLOAD_IN_RESOLUTION:
    // PS側と同じく、候補検出に使った原因イベントの発生源・対象・payloadを
    // そのまま解決へ渡す（`TRIGGER_SOURCE`/`TRIGGER_TARGET`はMemoryでも使える
    // ——`SELF`と異なり具体的な使用者を必要としないため）。
    const triggerContext: TriggerContext = {
      ...(event.sourceUnitId !== undefined ? { triggerSourceUnitId: event.sourceUnitId } : {}),
      ...(event.targetUnitIds !== undefined ? { triggerTargetUnitIds: event.targetUnitIds } : {}),
      triggerEventPayload: { eventType: event.eventType, payload: event.payload },
    };

    const plan = resolveMemoryEffectSequenceOrder(
      sequence,
      candidate.side,
      this.units,
      this.context.definitions.effectActions,
      triggerContext,
      this.context.definitions.unitDefinitions,
      this.context.random,
      this.selectionObserverFor({
        ownerKind: "MEMORY",
        side: candidate.side,
        memoryIndex: candidate.memoryIndex,
        triggeredEffectIndex: candidate.triggeredEffectIndex,
        sequence: "TRIGGERED_EFFECT",
      }),
    );
    if (plan.targetUnitIds.length === 0) {
      return { interrupted: false, suppressed: "NO_TARGETS" };
    }

    // `08_ドメインイベント.md`「MemoryTriggered から発生するEffectSequenceイベントは、
    // 同じ`effectSequenceId`と`sourceSide`を引き継ぐ」: 1件のMemory解決を識別する
    // 実行時IDとして、PSと同じく`SkillUseId`を採番して全イベントへ伝播させる。
    const skillUseId = this.context.recorder.nextSkillUseId();
    const memoryTriggered = this.context.recorder.record({
      eventType: "MemoryTriggered",
      category: "FACT",
      turnNumber: this.context.turnNumber,
      cycleNumber: this.context.cycleNumber,
      ...(this.context.actionId !== undefined ? { actionId: this.context.actionId } : {}),
      skillUseId,
      resolutionScopeId: this.context.resolutionScopeId,
      parentEventId: triggerEventId,
      rootEventId: this.context.rootEventId,
      // `08_ドメインイベント.md`: Memoryイベントは`sourceUnitId`を持たず`sourceSide`を持つ。
      sourceSide: candidate.side,
      payload: {
        memoryDefinitionId: candidate.memoryDefinitionId,
        triggeredEffectIndex: candidate.triggeredEffectIndex,
        sourceSide: candidate.side,
        triggerEventId,
      },
    });
    // `MemoryTriggered`自身も別のPS/Memoryの発動契機になり得る
    // （`08_ドメインイベント.md`「PS/Memoryからの連鎖」）ため、PSの
    // `PassiveActivated`と同じくTIMING_EVENTとしてyieldし、進行中の連鎖へ参加させる。
    yield { kind: "TIMING_EVENT", event: this.toTriggerEvent(memoryTriggered) };

    // R-ATM-03（R-ATM-02 #1の表、Memory行）の攻撃前観測はこの経路には現れない。
    // `UnitBeingAttacked` payloadは発生源スキル（`skillDefinitionId`）を必須に持つ
    // 一方、MemoryのEffectSequenceは所有スキルを持たない（R-MEM-04）。DAMAGEを
    // 含むMemory定義は`requireSkillDefinitionId`が解決時に拒否するため、観測すべき
    // 攻撃自体がMemoryからは成立しない（現行production Catalogにも該当定義は無い）。
    const groupContext: EffectActionGroupContext = {
      definitions: this.context.definitions,
      // R-MEM-04: 使用者BattleUnitを持たず、Memoryを指定した陣営をsource sideとする。
      sourceSide: candidate.side,
      random: this.context.random,
      recorder: this.context.recorder,
      turnNumber: this.context.turnNumber,
      cycleNumber: this.context.cycleNumber,
      ...(this.context.actionId !== undefined ? { actionId: this.context.actionId } : {}),
      skillUseId,
      actionScope: this.context.resolutionScopeId,
      rootEventId: this.context.rootEventId,
      parentEventId: memoryTriggered.eventId,
      damageResults: this.damageResults,
      ...(this.context.exercise !== undefined ? { exercise: this.context.exercise } : {}),
      ...triggerContext,
    };
    // R-TEX-06 #8: MemoryのEffectSequenceも`R-ATM-02`の3フェーズを持つため、ここから
    // 効果処理フェーズとしてブレイク保留フレームを開く。`R-ATM-01`の保留キュー側の
    // 対応するフレームは`PassiveChainResolver`が持つ。
    this.breakDeferral?.beginEffectProcessing();
    const box: UnitsBox = { units: this.units };
    const generator = resolveEffectSequencePlan(plan, box, groupContext);
    let lastEventId: DomainEventId = memoryTriggered.eventId;
    let step = generator.next();
    while (!step.done) {
      this.units = box.units;
      if (step.value.kind === "TIMING_EVENT") {
        yield { kind: "TIMING_EVENT", event: this.toTriggerEvent(step.value.event) };
      } else {
        yield {
          kind: "EFFECT_RESOLVED",
          events: step.value.events.map((resolved) => this.toTriggerEvent(resolved)),
        };
      }
      box.units = this.units;
      const lastYielded =
        step.value.kind === "TIMING_EVENT"
          ? step.value.event
          : step.value.events[step.value.events.length - 1];
      if (lastYielded !== undefined) {
        lastEventId = lastYielded.eventId;
      }
      step = generator.next();
    }
    this.units = box.units;

    // R-TEX-06 #5: 効果処理フェーズの末尾（`MemoryResolved`の発行前）で保留ブレイクを
    // 解決する。Memory経路は追撃（R-FUP-01はAS/EX・チャージ解放専用）も`EffectSequence`スコープ
    // counter（R-MEM-04により持てない）も無いため、ここが末尾そのものである。
    lastEventId = yield* this.resolveDeferredBreakSteps(skillUseId, lastEventId);

    const memoryResolved = this.context.recorder.record({
      eventType: "MemoryResolved",
      category: "FACT",
      turnNumber: this.context.turnNumber,
      cycleNumber: this.context.cycleNumber,
      ...(this.context.actionId !== undefined ? { actionId: this.context.actionId } : {}),
      skillUseId,
      resolutionScopeId: this.context.resolutionScopeId,
      parentEventId: lastEventId,
      rootEventId: this.context.rootEventId,
      sourceSide: candidate.side,
      payload: {
        memoryDefinitionId: candidate.memoryDefinitionId,
        triggeredEffectIndex: candidate.triggeredEffectIndex,
        sourceSide: candidate.side,
        resolvedStepCount: sequence.steps.length,
      },
    });
    // `R-ATM-02` #3: Memoryの完了イベント。保留キューを排出してから自身の候補を
    // 解決させるため`COMPLETION_EVENT`としてyieldする。
    yield { kind: "COMPLETION_EVENT", event: this.toTriggerEvent(memoryResolved) };

    return { interrupted: false };
  }

  /**
   * R-PS-05「発動と再入防止」#2-6。発動済み集合への追加（#1）は
   * `PassiveChainResolver`が本関数を呼ぶ前に済ませている。
   */
  private *activatePassiveCandidate(
    candidate: PassiveCandidate,
    event: RecordedTriggerEvent,
  ): Generator<PassiveActivationStep, PassiveActivationCompletion, unknown> {
    const skill = candidate.skillDefinition;
    const ownerId = candidate.unit.battleUnitId;
    const triggerEventId = event.eventId;
    // PSも一つのSkillUse（`08_ドメインイベント.md`「同じ
    // SkillUseIdに属するイベントを関連づける。PSも一つのスキル使用として新しい
    // SkillUseIdを持つ」）。以前はEffectSequence解決直前(旧`skillUseId`採番位置)
    // でしか採番しておらず、それより前に発行するリソース・Cooldown・
    // `PassiveActivated`／終了後の`PassiveResolved`/`PassiveInterrupted`に
    // SkillUseIdが付かなかった。PS発動開始時点で採番し、このPSに属する全イベント
    // （終了イベントまで）へ伝播させる。
    const skillUseId = this.context.recorder.nextSkillUseId();
    const resourceCtx = toResourceChangeContext(this.context, skillUseId);

    // R-PS-05 #2: PPを消費し、消費量と同量だけEXゲージを増やす（R-ACT-03/超過切り捨て）。
    const ownerBefore = requireUnit(this.units, ownerId);
    this.units = consumePp(this.units, ownerId, skill.cost.amount);
    const ownerAfterPp = requireUnit(this.units, ownerId);
    let lastEventId = recordResourceChangeIfAny(
      resourceCtx,
      ownerId,
      "PP",
      ownerBefore.currentPp,
      ownerAfterPp.currentPp,
      ownerAfterPp.currentPp - ownerBefore.currentPp,
      "SKILL_COST",
      triggerEventId,
      triggerEventId,
    );
    if (ownerBefore.currentPp !== ownerAfterPp.currentPp) {
      const consumed = this.context.recorder.record({
        eventType: "PassivePointConsumed",
        category: "FACT",
        turnNumber: this.context.turnNumber,
        cycleNumber: this.context.cycleNumber,
        ...(this.context.actionId !== undefined ? { actionId: this.context.actionId } : {}),
        skillUseId,
        resolutionScopeId: this.context.resolutionScopeId,
        parentEventId: lastEventId,
        rootEventId: this.context.rootEventId,
        sourceUnitId: ownerId,
        payload: {
          actorUnitId: ownerId,
          skillDefinitionId: skill.skillDefinitionId,
          before: ownerBefore.currentPp,
          after: ownerAfterPp.currentPp,
          consumedAmount: skill.cost.amount,
        },
      });
      lastEventId = consumed.eventId;
    }

    const resourceGainRate = composeResourceGainRate(
      requireUnit(this.units, ownerId),
      "EX_GAUGE",
      "PS",
      this.context.definitions.effectActions,
    );
    const exGain = increaseExGauge(this.units, ownerId, skill.cost.amount, resourceGainRate);
    this.units = exGain.units;
    lastEventId = recordResourceChangeIfAny(
      resourceCtx,
      ownerId,
      "EX_GAUGE",
      exGain.before,
      exGain.after,
      exGain.baseDelta,
      "EX_GAIN",
      lastEventId,
      triggerEventId,
    );
    if (exGain.after !== exGain.before) {
      const increased = this.context.recorder.record({
        eventType: "ExtraGaugeIncreased",
        category: "FACT",
        turnNumber: this.context.turnNumber,
        cycleNumber: this.context.cycleNumber,
        ...(this.context.actionId !== undefined ? { actionId: this.context.actionId } : {}),
        skillUseId,
        resolutionScopeId: this.context.resolutionScopeId,
        parentEventId: lastEventId,
        rootEventId: this.context.rootEventId,
        sourceUnitId: ownerId,
        payload: {
          battleUnitId: ownerId,
          causeResource: "PP",
          before: exGain.before,
          after: exGain.after,
          increasedAmount: exGain.after - exGain.before,
        },
      });
      lastEventId = increased.eventId;
    }
    lastEventId = recordExtraGaugeOverflowDiscardedIfAny(
      resourceCtx,
      ownerId,
      exGain.baseDelta,
      exGain.requestedAmount,
      exGain.after - exGain.before,
      exGain.discardedAmount,
      lastEventId,
    );

    // R-PS-05 #3: クールタイムを設定する。
    const ownerAfterResources = requireUnit(this.units, ownerId);
    const cooldownResult = recordCooldownStart(
      this.context.recorder,
      {
        ...(this.context.actionId !== undefined ? { actionId: this.context.actionId } : {}),
        skillUseId,
        turnNumber: this.context.turnNumber,
        cycleNumber: this.context.cycleNumber,
        resolutionScopeId: this.context.resolutionScopeId,
        actorUnitId: ownerId,
      },
      ownerAfterResources.cooldowns,
      skill,
      lastEventId,
      this.context.rootEventId,
    );
    this.units = this.units.map((unit) =>
      unit.battleUnitId === ownerId ? { ...unit, cooldowns: cooldownResult.cooldowns } : unit,
    );
    lastEventId = cooldownResult.lastEventId;

    // R-PS-05 #4: 発動済み集合への登録とPP消費後に`PassiveActivated`を発行する。
    const passiveActivated = this.context.recorder.record({
      eventType: "PassiveActivated",
      category: "FACT",
      turnNumber: this.context.turnNumber,
      cycleNumber: this.context.cycleNumber,
      ...(this.context.actionId !== undefined ? { actionId: this.context.actionId } : {}),
      skillUseId,
      resolutionScopeId: this.context.resolutionScopeId,
      parentEventId: lastEventId,
      rootEventId: this.context.rootEventId,
      sourceUnitId: ownerId,
      payload: {
        actorUnitId: ownerId,
        skillDefinitionId: skill.skillDefinitionId,
        ppBefore: ownerBefore.currentPp,
        ppAfter: ownerAfterPp.currentPp,
        exBefore: exGain.before,
        exAfter: exGain.after,
        triggerEventId,
      },
    });
    lastEventId = passiveActivated.eventId;
    // 連鎖が発行したイベントのうち、SkillRuntimeカウンターを更新するのは発動と完了の
    // イベントだけである（「パッシブスキルをN回使用するたびに発動」等）。更新は
    // ここで記録し、候補解決は`TIMING_EVENT`としてyieldして進行中の連鎖へ渡す
    // （`RuntimeCounterChanged`→`PassiveActivated`の順。前者の候補解決を後者より
    // 先に完了させる「複合処理と状態差分の所有」のpre-matching例外と同じ順序）。
    const runtimeCounterChanges = this.processor.skillRuntimeCounterUpdates(
      this.toTriggerEvent(passiveActivated),
      skillUseId,
    );
    for (const changed of runtimeCounterChanges) {
      yield { kind: "TIMING_EVENT", event: this.toTriggerEvent(changed) };
      lastEventId = changed.eventId;
    }
    yield { kind: "TIMING_EVENT", event: this.toTriggerEvent(passiveActivated) };
    // 上記の候補解決で`ownerId`自身の状態が変わりうるため、`resolveSkillOrder`
    // へ渡す`actor`スナップショットを最新の`this.units`から取り直す
    // （クールタイム設定直後の古いスナップショットのままだと、直前の連鎖が
    // 加えた変更を`plan`の解決から見落とす）。
    const ownerAfterChainedActivations = requireUnit(this.units, ownerId);

    // CAP_TRIGGER_CONTEXT（RES-005）: このPSを発動させた原因
    // イベント（`event`、候補検出に使ったもの）の発生源・対象。
    // `TargetReference.kind: TRIGGER_SOURCE`/`TRIGGER_TARGET`はこれを参照する。
    // AS/EX使用や行動外トップレベルイベントには存在しないフィールドのため、
    // `event.sourceUnitId`/`targetUnitIds`が無ければ対応するフィールドを
    // 持たないまま素通しする。ここでは`BattleUnit`へ解決
    // せずIDのまま保持する — 先行するEffectActionや子PS連鎖が対象のHP・
    // combatStatsを変更した後も、実際に参照する各時点（`resolveReference`の
    // JIT解決、Formula評価、DAMAGE解決）で最新の`box.units`/`working`から
    // 都度引き直させるため。
    // CAP_TRIGGER_PAYLOAD_IN_RESOLUTION（M7-001D）: この同じ原因
    // イベントの`payload`も、`resolution.steps`側の`EVENT_PAYLOAD`条件が
    // 参照できるよう素通しする（`triggers[].condition`が参照する
    // `EVENT_PAYLOAD`とは独立に、発動後の一部stepだけを条件付けられる）。
    const processedTargetUnitIds = candidate.requirements.has("PRIMARY_TARGET")
      ? candidate.triggerSkillUse.processedTargetUnitIds()
      : undefined;
    const triggerSkillUseId = event.skillUseId;
    const triggerContext: TriggerContext = {
      ...(triggerSkillUseId !== undefined ? { triggerSkillUseId } : {}),
      ...(event.sourceUnitId !== undefined ? { triggerSourceUnitId: event.sourceUnitId } : {}),
      ...(event.targetUnitIds !== undefined ? { triggerTargetUnitIds: event.targetUnitIds } : {}),
      ...(processedTargetUnitIds !== undefined
        ? { triggerProcessedTargetUnitIds: processedTargetUnitIds }
        : {}),
      triggerEventPayload: { eventType: event.eventType, payload: event.payload },
    };

    // R-PS-05 #5: EffectSequenceをR-SKL-01〜08に従って解決する。
    const plan = resolveSkillOrder(
      skill,
      ownerAfterChainedActivations,
      this.units,
      this.context.definitions.effectActions,
      triggerContext,
      this.context.definitions.unitDefinitions,
      this.context.random,
      this.selectionObserverFor({
        ownerKind: "UNIT",
        side: ownerAfterChainedActivations.side,
        battleUnitId: ownerAfterChainedActivations.battleUnitId,
        skillDefinitionId: skill.skillDefinitionId,
        sequence: "RESOLUTION",
      }),
    );
    // ターン開始・終了など行動外の
    // トップレベルイベントから発動したPS（`actionId`を持たない）も実効果を
    // 解決できる。`EffectActionGroupContext`以下は`actionId`を任意にして
    // 素通しする。`EffectSequence.steps`はCatalog検証で非空のため、
    // `resolveEffectSequencePlan`は常に呼び出し、step単位のイベントを発行する
    // （#73: R-SKL-06）。
    //
    // 以前は`applyEffectActionGroups`でplan全体を同期的に
    // 適用してから、記録された全イベントを一つの`EFFECT_RESOLVED`として
    // まとめてyieldしていた。そのため最初のEffectAction Aが子PSを誘発しても、
    // その子PSが解決される時点では後続EffectAction Bも適用済みになり
    // （「親A→子PS→親B」ではなく「親A→親B→子PS」）、R-PS-06の親処理復帰契約に
    // 反していた。`resolveEffectSequencePlan`（generator）へ`yield*`委譲する
    // ことで、`PassiveChainResolver`が管理する発動済み集合と実行ガードへ参加し、
    // 各EffectAction/step境界で子PS連鎖を完全に解決してから次へ進むように
    // なる。
    // EFF-006: このPS自身のEffectSequence解決を開始する前に登録する
    // （`SkillUseStarting`相当のTIMINGはPSには無いため、前段フェーズの攻撃前観測
    // 以降に発行される全イベントを対象にできるようにする）。
    this.beginEffectSequenceResolution(
      skillUseId,
      ownerId,
      skill.skillDefinitionId,
      skill.resolution.counterUpdates ?? [],
    );

    // R-ATM-03: 前段フェーズの最後に攻撃前観測を行う（R-ATM-02 #1の表、PS行）。
    // 全対象の観測を記録してから1つの発動機会として差し出す。前段フェーズのため
    // 候補は進行中の連鎖で直ちに解決される（効果処理フェーズはこの後に始まる）。
    const observationEvents: RecordedTriggerEvent[] = [];
    for (const observation of collectPreAttackObservations(
      skill.resolution.kind === "IMMEDIATE" ? skill.resolution.steps : [],
      plan.resolvedBindings,
      ownerAfterChainedActivations,
      this.units,
      this.context.definitions.effectActions,
      triggerContext,
    )) {
      if (!shouldObserve(this.units, observation.targetUnitId)) {
        continue;
      }
      const recorded = recordPreAttackObservation(
        {
          recorder: this.context.recorder,
          turnNumber: this.context.turnNumber,
          cycleNumber: this.context.cycleNumber,
          ...(this.context.actionId !== undefined ? { actionId: this.context.actionId } : {}),
          skillUseId,
          resolutionScopeId: this.context.resolutionScopeId,
          rootEventId: this.context.rootEventId,
          skillDefinitionId: skill.skillDefinitionId,
          skillType: skill.skillType,
          attackerUnitId: ownerId,
        },
        observation,
        lastEventId,
      );
      lastEventId = recorded.eventId;
      observationEvents.push(this.toTriggerEvent(recorded));
    }
    let observationInterrupted = false;
    if (observationEvents.length > 0) {
      yield { kind: "PRE_ATTACK_OBSERVATIONS", events: observationEvents };
      // R-ATM-03 #5: PS所有者が戦闘不能になった場合は効果処理フェーズへ進まずに
      // `PassiveInterrupted`で終える。
      const owner = this.units.find((unit) => unit.battleUnitId === ownerId);
      observationInterrupted = owner === undefined || isDefeated(owner);
    }

    const groupContext: EffectActionGroupContext = {
      definitions: this.context.definitions,
      actorUnitId: ownerId,
      random: this.context.random,
      recorder: this.context.recorder,
      turnNumber: this.context.turnNumber,
      cycleNumber: this.context.cycleNumber,
      ...(this.context.actionId !== undefined ? { actionId: this.context.actionId } : {}),
      skillUseId,
      actionScope: this.context.resolutionScopeId,
      rootEventId: this.context.rootEventId,
      parentEventId: lastEventId,
      skillDefinitionId: skill.skillDefinitionId,
      damageResults: this.damageResults,
      ...(this.context.exercise !== undefined ? { exercise: this.context.exercise } : {}),
      ...triggerContext,
      ...(usesTriggerSkillUseHitCondition(skill)
        ? { triggerSkillUseHitUnitIds: candidate.triggerSkillUse.hitUnitIds() }
        : {}),
    };

    // R-TEX-06 #8: PSのEffectSequenceも`R-ATM-02`の3フェーズを持つため、攻撃前観測
    // （前段フェーズ、R-ATM-03）の後・効果処理フェーズの開始と同じ位置でブレイク保留
    // フレームを開く。観測の候補解決で所有者が戦闘不能になった場合
    // （`observationInterrupted`）も開く — 対で必ず閉じるほうが単純であり、その場合は
    // 保留が1件も入らないまま空のフレームを閉じるだけになる。
    this.breakDeferral?.beginEffectProcessing();
    const box: UnitsBox = { units: this.units };
    const generator = observationInterrupted
      ? undefined
      : resolveEffectSequencePlan(plan, box, groupContext);
    let step = generator?.next() ?? {
      done: true as const,
      value: {
        units: this.units,
        outcome: {
          status: "INTERRUPTED" as const,
          reason: "ACTOR_DEFEATED" as const,
          resolvedEffectCount: 0,
          unresolvedEffectCount: 0,
        },
      },
    };
    while (!step.done) {
      // このyieldを`PassiveChainResolver`が処理する前に、ここまでの状態変化
      // （box.units）を`this.units`へ反映し、子PSの候補検出・発動が最新状態を
      // 見られるようにする。
      this.units = box.units;
      if (step.value.kind === "TIMING_EVENT") {
        yield { kind: "TIMING_EVENT", event: this.toTriggerEvent(step.value.event) };
      } else {
        yield {
          kind: "EFFECT_RESOLVED",
          events: step.value.events.map((event) => this.toTriggerEvent(event)),
        };
      }
      // 子PS連鎖（あれば）が`this.units`を書き換えている可能性があるため、
      // 一時停止していたgeneratorを再開する前に`box.units`へ取り込む。
      box.units = this.units;
      const lastYielded =
        step.value.kind === "TIMING_EVENT"
          ? step.value.event
          : step.value.events[step.value.events.length - 1];
      if (lastYielded !== undefined) {
        lastEventId = lastYielded.eventId;
      }
      step = generator!.next();
    }
    this.units = box.units;
    const effectResult = step.value;
    const outcome = effectResult.outcome;

    // R-TEX-06 #5: 保留ブレイクの解決は、全stepの解決後・`EffectSequence`スコープの
    // `RuntimeCounterReset`より前・完了イベントの発行前に置く。counter破棄より前に
    // するのは、ブレイク解決が発行するイベントも当該EffectSequenceのcounter更新対象に
    // なり得るためである。R-TEX-06 #7: 中断（`outcome.status === "INTERRUPTED"`）でも
    // 解決する。
    lastEventId = yield* this.resolveDeferredBreakSteps(skillUseId, lastEventId);

    // EFF-006: このPS自身のEffectSequence解決が完了した時点で、
    // そのcounterを直ちに破棄する（`resolveEffectSequencePlan`が中断で終わった
    // 場合も含め、必ず1回だけ呼ぶ）。PS連鎖内部（このgenerator自身が
    // `PassiveChainResolver`に駆動されている）から呼んでいるため、
    // `finalizeEffectSequenceResolution`（トップレベル専用、内部で
    // `this.onFactEvent`を再帰させる）ではなく、`finalizeEffectSequenceResolutionSteps`
    // を`yield*`委譲し、進行中の連鎖の中で候補を解決させる。
    // `EffectSequence`スコープのResetは効果処理の末尾（完了イベント発行前）に
    // 発行されるため、候補は検出のみ行い発動は後段フェーズへ回す
    // （`R-ATM-02`、`08_ドメインイベント.md`「RuntimeCounterイベント」の分類表）。
    for (const recorded of this.finalizeEffectSequenceResolutionSteps(skillUseId)) {
      yield { kind: "DEFERRED_EVENT", event: this.toTriggerEvent(recorded) };
      lastEventId = recorded.eventId;
    }

    // `timeLimit.countGrantSkillUse`: 「このPS中のみ」の補正は完了イベントの前に消す
    // （AS/EXの`resolveSkillUse`と同じ位置）。候補は検出だけ行い発動は後段フェーズへ回す。
    // 1インスタンスの失効ごとに保留キューへ検出させてから次へ進む（R-ATM-01）。
    const grantScopeSteps = settleGrantScopeDecrementSteps(
      {
        recorder: this.context.recorder,
        turnNumber: this.context.turnNumber,
        cycleNumber: this.context.cycleNumber,
        ...(this.context.actionId !== undefined ? { actionId: this.context.actionId } : {}),
        skillUseId,
        resolutionScopeId: this.context.resolutionScopeId,
        rootEventId: this.context.rootEventId,
      },
      this.units,
      decrementGrantingSkillUseDurations(this.units, skillUseId),
      this.context.definitions.effectActions,
      lastEventId,
    );
    let grantScopeStep = grantScopeSteps.next();
    while (!grantScopeStep.done) {
      this.units = grantScopeStep.value.units;
      for (const event of grantScopeStep.value.events) {
        yield { kind: "DEFERRED_EVENT", event: this.toTriggerEvent(event) };
      }
      grantScopeStep = grantScopeSteps.next(this.units);
    }
    this.units = grantScopeStep.value.units;
    lastEventId = grantScopeStep.value.lastEventId;

    // 設計方針B: `PassiveInterrupted`/`PassiveResolved`の選択は
    // `outcome.status`（実際に解決が最後まで進んだか、PS所有者戦闘不能で
    // 打ち切ったかという事実）だけから決める。`unresolvedEffectCount`の値
    // からは決して導出しない（`INTERRUPTED`かつ`unresolvedEffectCount: 0`も
    // 正当な結果として扱う）。
    const resolvedStepCount =
      skill.resolution.kind === "IMMEDIATE" ? skill.resolution.steps.length : 0;
    let terminalEvent: BattleDomainEvent;
    if (outcome.status === "INTERRUPTED") {
      terminalEvent = this.context.recorder.record({
        eventType: "PassiveInterrupted",
        category: "FACT",
        turnNumber: this.context.turnNumber,
        cycleNumber: this.context.cycleNumber,
        ...(this.context.actionId !== undefined ? { actionId: this.context.actionId } : {}),
        skillUseId,
        resolutionScopeId: this.context.resolutionScopeId,
        parentEventId: lastEventId,
        rootEventId: this.context.rootEventId,
        sourceUnitId: ownerId,
        payload: {
          actorUnitId: ownerId,
          skillDefinitionId: skill.skillDefinitionId,
          reason: "OWNER_DEFEATED",
          unresolvedEffectCount: outcome.unresolvedEffectCount,
        },
      });
    } else {
      terminalEvent = this.context.recorder.record({
        eventType: "PassiveResolved",
        category: "FACT",
        turnNumber: this.context.turnNumber,
        cycleNumber: this.context.cycleNumber,
        ...(this.context.actionId !== undefined ? { actionId: this.context.actionId } : {}),
        skillUseId,
        resolutionScopeId: this.context.resolutionScopeId,
        parentEventId: lastEventId,
        rootEventId: this.context.rootEventId,
        sourceUnitId: ownerId,
        payload: {
          actorUnitId: ownerId,
          skillDefinitionId: skill.skillDefinitionId,
          resolvedStepCount,
        },
      });
    }
    // `PassiveActivated`と同じ理由で、
    // `PassiveResolved`/`PassiveInterrupted`もPS発動契機にできる契約
    // （08_ドメインイベント.md「同じSkillUseIdに属するイベント」節、
    // 「味方のPS解決後」を条件とするPS等）を満たすため、`COMPLETION_EVENT`として
    // yieldし進行中の連鎖の中で候補を解決させる。
    // `RuntimeCounterChanged`（`terminalCounterChanges`）は`08_ドメインイベント.md`
    // が明示する唯一の前倒し例外のため、引き続き`terminalEvent`自身より先に
    // 保留キューへ積む（R-ATM-01の保留コンテキストでは「先に解決する」が
    // 「キュー内で前に並べる」へ読み替わる）。
    const terminalCounterChanges = this.processor.skillRuntimeCounterUpdates(
      this.toTriggerEvent(terminalEvent),
      skillUseId,
    );
    for (const changed of terminalCounterChanges) {
      yield { kind: "DEFERRED_EVENT", event: this.toTriggerEvent(changed) };
    }
    // TGT-004フェーズ3（08_ドメインイベント.md
    // 「イベント発行と処理」の順序契約）: `RuntimeCounterChanged`以外の子イベント
    // （`SKILL_USE`単位期間減算）は、原因イベント（`terminalEvent`＝
    // `PassiveResolved`）自身のPS/Memory候補解決より後でなければならない。
    // そのためSKILL_USE単位減算はこの`yield`より後で行う。ただし、この連鎖
    // 解決前のunitsスナップショット（`preTerminalChainUnits`）から減算対象
    // （`battleUnitId`+`effectInstanceId`のキーのみ）を決定する——
    // `PassiveResolved`に反応するPSがこのPS自身とは別の`skillUseId`で新たな
    // `SKILL_USE`期間効果を付与し得るため、連鎖解決後のunitsから対象を決定
    // すると、そのPSが付与したばかりの効果まで誤って減算・即時失効させてしまう。
    const preTerminalChainUnits = this.units;
    yield { kind: "COMPLETION_EVENT", event: this.toTriggerEvent(terminalEvent) };

    if (outcome.status !== "INTERRUPTED") {
      const skillUseDurationTargets = decrementSkillUseEffectDurations(
        preTerminalChainUnits,
        ownerId,
        skillUseId,
      ).changes.map((change) => ({
        battleUnitId: change.battleUnitId,
        effectInstanceId: change.effectInstanceId,
      }));
      // 決定した対象は`reapplySkillUseDurationDecrement`
      // で連鎖解決後のunitsへ適用する——連鎖解決前のスナップショット値
      // （before/after）をそのまま使い回さず、連鎖解決後の現在値から都度
      // 再計算する。`terminalEvent`自身のPS連鎖（上でyield済み）の中で、
      // その子PS自身の`PassiveResolved`が同じ対象へ独立にSKILL_USE単位減算を
      // かけている場合があるため（この親PSと子PSはどちらも同じownerの
      // 「1回のスキル使用完了」であり、互いに独立してR-EFF-04と同じ規約で
      // 減算する）——古いスナップショット値をそのまま設定すると、子PSが既に
      // 適用した減算を上書きし、2回分の減算のうち1回を消してしまう。対象インスタンスが
      // 連鎖解決中に既に除去されていた場合は`reapplySkillUseDurationDecrement`が無視する。
      const skillUseDurationDecrement = reapplySkillUseDurationDecrement(
        this.units,
        skillUseDurationTargets,
      );
      if (skillUseDurationDecrement.changes.length > 0) {
        this.units = skillUseDurationDecrement.units;
        const reducedEventsStart = this.context.recorder.getEvents().length;
        lastEventId = emitEffectDurationReducedEvents(
          {
            recorder: this.context.recorder,
            turnNumber: this.context.turnNumber,
            cycleNumber: this.context.cycleNumber,
            ...(this.context.actionId !== undefined ? { actionId: this.context.actionId } : {}),
            skillUseId,
            resolutionScopeId: this.context.resolutionScopeId,
            rootEventId: this.context.rootEventId,
          },
          this.units,
          skillUseDurationDecrement.changes,
          terminalEvent.eventId,
        );
        for (const event of this.context.recorder.getEvents().slice(reducedEventsStart)) {
          yield { kind: "TIMING_EVENT", event: this.toTriggerEvent(event) };
        }

        const skillUseExpirySeeds: ExpirationSeed[] = skillUseDurationDecrement.changes
          .filter((change) => change.after === 0)
          .map((change) => ({
            battleUnitId: change.battleUnitId,
            effectInstanceId: change.effectInstanceId,
            reason: "TIME_LIMIT",
          }));
        if (skillUseExpirySeeds.length > 0) {
          const expiryEventsStart = this.context.recorder.getEvents().length;
          const skillUseExpiry = expireEffects(
            {
              recorder: this.context.recorder,
              turnNumber: this.context.turnNumber,
              cycleNumber: this.context.cycleNumber,
              ...(this.context.actionId !== undefined ? { actionId: this.context.actionId } : {}),
              skillUseId,
              resolutionScopeId: this.context.resolutionScopeId,
              rootEventId: this.context.rootEventId,
            },
            this.units,
            skillUseExpirySeeds,
            this.context.definitions.effectActions,
            lastEventId,
          );
          this.units = skillUseExpiry.units;
          for (const event of this.context.recorder.getEvents().slice(expiryEventsStart)) {
            yield { kind: "TIMING_EVENT", event: this.toTriggerEvent(event) };
          }
        }
      }
    }

    return { interrupted: outcome.status === "INTERRUPTED" };
  }
}

function usesTriggerSkillUseHitCondition(skill: SkillDefinition): boolean {
  const steps = skill.resolution.kind === "IMMEDIATE" ? skill.resolution.steps : [];
  return collectEffectActionReferences(steps).some(
    (ref) => ref.hitCondition !== undefined && "scope" in ref.hitCondition,
  );
}
