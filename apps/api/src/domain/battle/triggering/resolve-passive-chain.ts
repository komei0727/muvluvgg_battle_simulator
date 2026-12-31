import type { BattleUnit } from "../model/battle-unit.js";
import type { ResolutionPhase } from "../../catalog/definitions/condition-definition.js";
import type { UnitDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { UnitDefinition } from "../../catalog/definitions/unit-definition.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { PrecedingCandidateRef } from "../model/candidate-diagnostics.js";
import type { ResolutionExecutionGuard } from "../model/resolution-execution-guard.js";
import {
  PendingOpportunityFrame,
  resolvesMemoryCandidatesFirst,
  type ActivationOpportunity,
  type ProcessedEvent,
  type TriggeredPassiveCandidate,
} from "./activation-opportunity.js";
import {
  precedingRef,
  type CandidateDiagnosticScope,
  type CandidateSuppressionDetail,
} from "./candidate-diagnostic-scope.js";
import type { MemoryCandidate } from "./memory-candidate.js";
import type { MemoryActivationRefusal } from "../events/memory-activation-ledger.js";
import type { MemoryTriggerMismatch } from "./memory-trigger-matcher.js";
import {
  createEmptyPassiveActivationGuard,
  hasActivated,
  hasFirstMatch,
  mergeActivationGuards,
  recordActivation,
  recordFirstMatch,
  type PassiveActivationGuard,
} from "./passive-activation-guard.js";
import type { PassiveCandidate } from "./passive-candidate.js";
import { simultaneousActivationLimitGroupsOf } from "./passive-simultaneous-activation-limit.js";
import {
  aggregateMemoryCandidates,
  aggregatePassiveCandidates,
} from "./opportunity-aggregation.js";
import { reconfirmPassiveCandidate } from "./reconfirm-passive-candidate.js";
import type { RecordedTriggerEvent } from "./trigger-event.js";
import type { CandidateDispatch } from "./trigger-requirements.js";

/** 1件のPS発動処理が完了した時点の結果。 */
export interface PassiveActivationCompletion {
  /** R-SKL-01「使用者が戦闘不能になった場合、未解決効果を中断する」がこのPS自身の
   * EffectSequenceに適用され、中断したかどうか。中断してもチェーン全体は継続する
   * （Skill中断接続: 呼び出し側が`PassiveInterrupted`等へ変換できるよう、中断した
   * candidateを結果へ集約するだけに留める）。 */
  readonly interrupted: boolean;
  /** 対象が0件のため、イベントを発行せずに終えた（Memoryのみ、R-MEM-01）。候補診断だけが読む。 */
  readonly suppressed?: "NO_TARGETS";
}

/**
 * PSの発動処理（#34/#73が実装）が`PassiveChainResolver`へ差し出す、1件分の途中
 * 経過。`R-ATM-02`の3フェーズ（前段・効果処理・後段）に対応する。
 *
 * - `TIMING_EVENT`: `EffectActionStarting`・`UnitBeingAttacked`・
 *   `DamageWillBeApplied`のような、EffectActionが実際に解決する前に発行される
 *   TIMINGイベント（`08_ドメインイベント.md`のイベント分類）と、前段・後段
 *   フェーズで発行されるFACTイベント（`PassiveActivated`・`MemoryTriggered`・
 *   完了イベント後の`SKILL_USE`単位期間減算など）。まだ効果は解決して
 *   いない（PSの反応でEffectAction自体が中断・再計算されうる）ため、効果解決数
 *   Guardをカウントしない。`PassiveChainResolver`はイベントを即座に候補解決し、
 *   `.next()`で再開する。
 * - `EFFECT_RESOLVED`: 1つのEffectAction/EffectStepの解決完了と、それが発行した
 *   事後ドメインイベント（`events`、0件以上、発生順、`DamageCalculated`・
 *   `DamageApplied`のようなFACTイベント）をまとめて報告する。効果解決数Guardは、
 *   この`yield`を受け取った時点で直ちに1件としてカウントする — `events`が
 *   新たなPS候補を誘発しても、このカウントは連鎖の深さに影響されない。
 *   `R-ATM-01`により、各イベントの状態保守は即時に行うが候補の**発動**は
 *   この発動自身の保留キューへ積む。
 * - `DEFERRED_EVENT`: 効果処理フェーズの**末尾**で発行されるFACTイベント。
 *   `EFFECT_RESOLVED`と同じく検出のみ即時・発動は保留するが、効果解決数Guardの
 *   対象ではない — Guardが数えるのは「EffectSequenceが実際に解決した効果」であり、
 *   これらはフェーズ境界の後始末として発行されるためである。該当するのは
 *   「このスキル中のみ」の効果の期間減算と失効、そして戦術演習で保留したブレイクの
 *   解決が発行する全イベント（`UnitBroken`・解除の`EffectRemoved`／`MarkerRemoved`・強化の
 *   `CombatStatChanged`・`UnitRevived`。`R-TEX-06` #5／#6）である。後者も同じく
 *   効果ではなくフェーズ末尾の処理であり、その候補は完了イベント自身の候補より前に
 *   後段フェーズで発動する。
 * - `COMPLETION_EVENT`: 完了イベント（`PassiveResolved`／`PassiveInterrupted`／
 *   `MemoryResolved`）。`R-ATM-01`の即時解決規則の唯一の例外として、発行時に
 *   候補を検出したうえで保留キューの末尾へ積み、その保留キューをすべて解決して
 *   から（＝自身の候補が最後に）発動する（`R-ATM-02` #3の後段フェーズ）。
 *
 * 「効果解決」と「その効果が発行した事後イベント」を`EFFECT_RESOLVED`という
 * 1つの`yield`へまとめるのは、もし「イベントを`yield`した後、別の`yield`で
 * 効果解決を報告する」という2段階の契約にすると、最初の`yield`が誘発した子PS
 * 連鎖を解決している間は後段の`yield`へ決して到達できず（子PSもまた同じ
 * パターンで自分の子を誘発し続けるため）、再帰的なPS連鎖では効果解決数Guardが
 * 実質的に機能しなくなるため。`TIMING_EVENT`はこの問題を再発させない —
 * TIMINGイベントに反応したPS自身の効果は、それ自身の`EFFECT_RESOLVED`で
 * カウントされる（未解決のTIMINGイベントの連鎖という形でカウントを回避する
 * ことはできない。カウントされるのは常に「実際に解決した効果」の数）。
 */
export type PassiveActivationStep =
  | { readonly kind: "TIMING_EVENT"; readonly event: RecordedTriggerEvent }
  /**
   * R-PS-05 #2〜#4: PSの発動開始。消費とEXゲージ獲得（`resourceEvents`）への反応は、
   * `PassiveActivated`の連鎖を終えてから・PSの対象を確定する前に解決する。
   */
  | {
      readonly kind: "ACTIVATION_STARTED";
      readonly resourceEvents: readonly RecordedTriggerEvent[];
      readonly event: RecordedTriggerEvent;
    }
  /**
   * R-ATM-03: 1回のスキル使用の攻撃前観測（`UnitBeingAttacked`）を全対象ぶんまとめて
   * 差し出す。前段フェーズのイベントのため`TIMING_EVENT`と同じく即時に解決するが、
   * 候補は全観測を通した1つの発動機会として集約・選択する。
   */
  | { readonly kind: "PRE_ATTACK_OBSERVATIONS"; readonly events: readonly RecordedTriggerEvent[] }
  | { readonly kind: "EFFECT_RESOLVED"; readonly events: readonly RecordedTriggerEvent[] }
  | { readonly kind: "DEFERRED_EVENT"; readonly event: RecordedTriggerEvent }
  | { readonly kind: "COMPLETION_EVENT"; readonly event: RecordedTriggerEvent };

/**
 * PSの発動処理は、上記`PassiveActivationStep`を`yield`するジェネレータとして
 * 提供される。`PassiveChainResolver`は`yield`のたびに効果解決数Guardを確認した
 * 直後、その`events`それぞれについて`R-ATM-01`の解決コンテキストに従った処理
 * （前段・後段フェーズなら即時解決、効果処理フェーズなら状態保守のみ即時で
 * 候補は保留）を行ってから`.next()`で再開する。全stepを解決し終えたら`return`で
 * `PassiveActivationCompletion`を返す。
 *
 * `PassiveChainResolver`が実際に呼び出すのは`next()`だけなので、標準の`Generator`
 * 全体ではなく、この最小限のプル型イテレータ形状だけを契約とする。`function*`で
 * 実装したジェネレータはそのままこの形へ構造的に適合する。
 */
export interface PassiveActivation {
  next(): IteratorResult<PassiveActivationStep, PassiveActivationCompletion>;
}

export interface EventProcessingOptions {
  /**
   * イベントの発動機会を直ちに解決するか保留するか。状態更新が発行したイベントは原因と別の
   * 機会になり得るため、イベントごとに決める。
   */
  readonly dispatchOf: (event: RecordedTriggerEvent) => CandidateDispatch;
  /** 発動機会の原因。攻撃前観測の集約だけが、`event`と異なる最初の観測を渡す。 */
  readonly cause?: RecordedTriggerEvent;
  /**
   * カウンター更新を伴わない失効・解除が発行したイベントを、`event`自身の候補を検出する前に
   * 制御側へ渡す。戻った時点でそのイベントの処理（即時なら連鎖の解決まで）が終わっているため、
   * 続きの解除は最新の状態から進む（R-EFF-09）。
   */
  readonly resolveCaused: (caused: RecordedTriggerEvent) => void;
  /** `resolveCaused`の連鎖が発動を記録し得るため、候補を検出する時点で読み直す。 */
  readonly getActivationGuard: () => PassiveActivationGuard;
}

/**
 * 記録済みイベント1件の状態更新と候補検出（決定B1・B2）。即時に発動するか保留するかは
 * 決めず、発動機会を返すところまでを担う。具象は`resolution`側にあるため関数として受け取る。
 */
export type ProcessRecordedEvent = (
  event: RecordedTriggerEvent,
  options: EventProcessingOptions,
) => ProcessedEvent;

/** `POSITION_RELATION`等の対象解決用。対象不在を条件不成立として扱うため、例外を投げない。 */
export type FindBattleUnit = (battleUnitId: BattleUnitId) => BattleUnit | undefined;

export type ActivatePassiveCandidate = (
  candidate: PassiveCandidate,
  event: RecordedTriggerEvent,
) => PassiveActivation;
export type ActivateMemoryCandidate = (
  candidate: MemoryCandidate,
  event: RecordedTriggerEvent,
) => PassiveActivation;

/**
 * `08_ドメインイベント.md`「発動直前の再確認」Memory候補: trigger conditionが現在も成立するか。
 * 成立すれば`undefined`を返す。対象の有無は対象解決を行う発動処理側だけが判定できる
 * （`PassiveActivationCompletion.suppressed`）。
 */
export type ReconfirmMemoryCandidate = (
  candidate: MemoryCandidate,
  event: RecordedTriggerEvent,
) => MemoryReconfirmationFailure | undefined;

/** 発動直前確認の不成立。契機が成立しなくなったか、発動回数の制限（R-MEM-06）に達している。 */
export type MemoryReconfirmationFailure =
  | MemoryTriggerMismatch
  | { readonly reason: MemoryActivationRefusal };

export interface PassiveChainDependencies {
  readonly processEvent: ProcessRecordedEvent;
  /** 候補の所有者の最新状態。未知のIDは整合性違反として例外にする。 */
  readonly getCurrentUnit: (battleUnitId: BattleUnitId) => BattleUnit;
  readonly activate: ActivatePassiveCandidate;
  readonly reconfirmMemoryCandidate: ReconfirmMemoryCandidate;
  readonly activateMemory: ActivateMemoryCandidate;
  /** 解決スコープの全入口で共有する（決定B8）。 */
  readonly executionGuard: ResolutionExecutionGuard;
  /**
   * 効果処理の外でその場で解決しているブレイク（R-TEX-03 #5）が、まだ復活を終えていないか。
   * 戦術演習だけが渡す。その間の発動機会は復活の後まで保留する（R-TEX-06 #1）。
   */
  readonly isBreakResolving?: () => boolean;
  /** 候補診断が有効な戦闘だけが渡す。判定には使わない。 */
  readonly diagnostics?: CandidateDiagnosticScope;
  /*
   * 以下は発動直前確認（R-PS-04）を候補検出時と同じ文脈で評価するための参照。省略すると、
   * それを必要とする条件の評価が例外になる（`evaluateTriggerCondition`の契約）。
   */
  readonly findUnit?: FindBattleUnit;
  /** 連鎖の途中で盤面が変わるため、都度読み直す関数として渡す。 */
  readonly getAllUnits?: () => readonly BattleUnit[];
  readonly unitDefinitions?: ReadonlyMap<UnitDefinitionId, UnitDefinition>;
  readonly resolutionPhase?: ResolutionPhase;
  readonly turnNumber?: number;
}

/**
 * イベントの発動機会をどこへ渡すか。保留先は制御側が明示し、解決側は開いているフレームを
 * 探さない — 子の連鎖が親のフレームへ登録・排出することを防ぐ（決定B7）。状態更新が発行した
 * 子イベントにも、原因イベントと同じ経路を使う。
 */
export interface OpportunityRoute {
  /** 保留先のフレーム。`undefined`なら直ちに解決する。 */
  readonly frameFor: (event: RecordedTriggerEvent) => PendingOpportunityFrame | undefined;
  /**
   * 保留先のフレームを、元のスキル使用の効果処理より前に解放するか。元の使用の実績はまだ
   * 確定しないため、確定合計を必須とする候補（決定A7-2）は即時の経路と同じく不発にする。
   */
  readonly releasesBeforeEffects?: true;
}

/** PS/メモリーの前段・後段フェーズのイベント（R-ATM-02 #1・#3）。 */
const IMMEDIATE_CHAIN_ROUTE: OpportunityRoute = { frameFor: () => undefined };

/**
 * PS・メモリー連鎖の制御側（決定B2）。1解決スコープに1つ作り、通常行動・連鎖・保留解除の
 * すべての入口が同じインスタンスを通る。記録済みイベントごとの状態更新と候補検出は
 * `PassiveChainDependencies.processEvent`へ任せ、発動機会の即時解決・保留、攻撃前観測の集約、
 * 発動直前確認、深さ優先の連鎖だけを扱う。
 *
 * - R-PS-03: 同時発動制限は候補が発動を開始した時点で発動機会ごとに占有する。発動直前確認で
 *   不成立になった候補は占有せず、次の候補が繰り上がる。
 * - R-PS-04: 候補を処理する直前に必ず最新状態で再確認する。派生した連鎖から戻った次の候補も、
 *   保留フレームから取り出した候補も同じ経路を通る。
 * - R-PS-05 #1 / R-PS-07: 発動の記録はPP消費・イベント発行より先に行い、再入を防ぐ。
 * - R-PS-06 / R-ATM-01〜02: 派生した発動機会へ入るときだけ再帰し、同じ機会の候補はループで
 *   進める（決定B16）。
 *
 * 上限の超過は`ResolutionExecutionGuard`が例外で通知し、解決全体を打ち切る。
 */
export class PassiveChainResolver {
  private readonly deps: PassiveChainDependencies;
  private guard: PassiveActivationGuard;
  private readonly interrupted: PassiveCandidate[] = [];
  /**
   * R-PS-07の反応スコープ。PS/Memoryの発動ごとに1つ積み、その発動に派生する連鎖の間だけ
   * 開いている。攻撃前の発動機会から発動したPSは、解決スコープの`guard`ではなく最も内側の
   * 反応スコープへ記録する（開いた反応スコープが無ければ`guard`へ記録する — 行動中の
   * AS/EX・チャージ解放への反応）。閉じた反応スコープの記録は親へ合流させ、最も外側が
   * 閉じたら破棄する。これにより、同じ連鎖に派生した攻撃から同じPSへ戻る循環は防ぎつつ、
   * 独立した次の攻撃（ターン開始時の別の先制攻撃など）では同じPSが再び発動できる。
   */
  private readonly reactionScopes: PassiveActivationGuard[] = [];
  /** ブレイク解決中の発動機会。経路が保留先を持つ場合はそちらを使い、ここへは登録しない。 */
  private breakHold: PendingOpportunityFrame | undefined;

  constructor(
    deps: PassiveChainDependencies,
    initialGuard: PassiveActivationGuard = createEmptyPassiveActivationGuard(),
  ) {
    this.deps = deps;
    this.guard = initialGuard;
  }

  /** R-PS-07: この解決スコープの発動済み集合。 */
  get activationGuard(): PassiveActivationGuard {
    return this.guard;
  }

  /** R-SKL-01: 使用者の戦闘不能で中断したPS。中断しても連鎖全体は続ける。 */
  get interruptedCandidates(): readonly PassiveCandidate[] {
    return this.interrupted;
  }

  /**
   * イベント1件の状態更新と候補検出を済ませ、生じた発動機会を`route`に従って直ちに解決するか
   * 保留する（R-ATM-01）。即時・保留とも、元の機会とその連鎖を終えてから派生した機会へ進む
   * （決定B11補足①・B14補足①）。
   */
  resolveEvent(event: RecordedTriggerEvent, route: OpportunityRoute): void {
    if (event.eventType === "UnitBeingAttacked") {
      // R-ATM-03: 単独で届いた攻撃前観測も、対象1件の発動機会として同じ規則で解決する。
      this.resolvePreAttackObservations([event], route);
      return;
    }
    const { preceding, origin, derived } = this.process(event, route);
    this.deliver(this.settleAll(preceding, [origin], derived), route);
  }

  /**
   * R-ACT-04: 一組で確定済みの開始イベント群を、発行順に1件ずつ連鎖の終わりまで解決する。
   * 全件の状態更新と候補検出を先に済ませるため、先のイベントの連鎖で前提が崩れた後の候補は
   * 発動直前確認で落ちる。
   */
  resolveStartEvents(events: readonly RecordedTriggerEvent[]): void {
    this.drain(this.holdStartEvents(events));
  }

  private holdStartEvents(events: readonly RecordedTriggerEvent[]): PendingOpportunityFrame {
    const frame = new PendingOpportunityFrame();
    const route: OpportunityRoute = { frameFor: () => frame, releasesBeforeEffects: true };
    for (const event of events) {
      this.resolveEvent(event, route);
    }
    return frame;
  }

  /**
   * R-ATM-03: 1回の攻撃スキル使用の攻撃前観測を1つの発動機会として解決する。
   *
   * 1. 観測ごとに状態更新を確定させ、その直後の状態で候補を検出する — 全観測の更新を先に
   *    済ませると、観測ごとに進むcounterを条件にする候補を取りこぼす。
   * 2. 全観測と直接のカウンター更新へのPS候補を集約し、R-PS-02/R-PS-08順の1つの発動機会
   *    として解決する。
   * 3. Memory候補は観測ごとに、PS候補の後で発行順に解決する（R-MEM-02）。
   * 4. 二次更新・特殊失効への反応は攻撃前の機会に含めず、最後に解決する（決定B12）。
   */
  resolvePreAttackObservations(
    events: readonly RecordedTriggerEvent[],
    route: OpportunityRoute,
  ): void {
    const first = events[0];
    if (first === undefined) {
      return;
    }
    const observed = events.map((event) => this.process(event, route, first));
    const passives: ActivationOpportunity = {
      event: first,
      candidates: observed.flatMap(({ origin }) => origin.candidates),
      memoryCandidates: [],
      isPreAttack: true,
    };
    const memories = observed.flatMap(({ origin }) =>
      origin.memoryCandidates.length > 0 ? [{ ...origin, candidates: [] }] : [],
    );
    this.deliver(
      this.settleAll(
        observed.flatMap(({ preceding }) => preceding),
        [passives, ...memories],
        observed.flatMap(({ derived }) => derived),
      ),
      route,
    );
  }

  /**
   * `R-ATM-02` #3の後段フェーズ: フレームの保留分を登録順に解決する。状態更新と候補検出は
   * 登録時に確定済みのため、ここでは再実行しない（決定B7）。
   */
  drain(frame: PendingOpportunityFrame): void {
    for (let next = frame.takeNext(); next !== undefined; next = frame.takeNext()) {
      this.resolveOpportunity(next);
    }
  }

  private process(
    event: RecordedTriggerEvent,
    route: OpportunityRoute,
    cause: RecordedTriggerEvent = event,
  ): ProcessedEvent {
    return this.deps.processEvent(event, {
      dispatchOf: (dispatched) =>
        this.frameFor(dispatched, route) === undefined || route.releasesBeforeEffects === true
          ? "IMMEDIATE"
          : "DEFERRED",
      cause,
      resolveCaused: (caused) => this.resolveEvent(caused, route),
      getActivationGuard: () => this.guard,
    });
  }

  /**
   * 発動・保留へ進む前に、全機会の候補を確定する。初回一致（R-PS-07）は元の機会から先に
   * 確定する — 派生した機会のイベントは、元の機会のイベントより後に発行されているため。
   */
  private settleAll(
    preceding: readonly ActivationOpportunity[],
    origins: readonly ActivationOpportunity[],
    derived: readonly ActivationOpportunity[],
  ): readonly ActivationOpportunity[] {
    const settledOrigins = origins.map((origin) => this.settle(origin));
    if (preceding.length === 0 && derived.length === 0) {
      return settledOrigins;
    }
    return [
      ...preceding.map((opportunity) => this.settle(opportunity)),
      ...settledOrigins,
      ...derived.map((opportunity) => this.settle(opportunity)),
    ];
  }

  private settle(opportunity: ActivationOpportunity): ActivationOpportunity {
    const { deps } = this;
    const { diagnostics } = deps;
    const candidates = aggregatePassiveCandidates(
      opportunity.candidates,
      deps.getCurrentUnit,
      diagnostics === undefined
        ? undefined
        : (duplicate, kept) =>
            diagnostics.passiveSuppressed(duplicate, duplicate.triggerEvent, {
              stage: "AGGREGATION",
              reason: "DUPLICATE_IN_OPPORTUNITY",
              cause: opportunity.event,
              preceding: precedingRef(kept, kept.triggerEvent.eventId),
            }),
    );
    return {
      ...opportunity,
      candidates: this.consumeFirstTriggers(candidates, opportunity.event),
      memoryCandidates: aggregateMemoryCandidates(opportunity.memoryCandidates),
    };
  }

  private frameFor(
    event: RecordedTriggerEvent,
    route: OpportunityRoute,
  ): PendingOpportunityFrame | undefined {
    const frame = route.frameFor(event);
    if (frame !== undefined || this.deps.isBreakResolving?.() !== true) {
      return frame;
    }
    this.breakHold ??= new PendingOpportunityFrame();
    return this.breakHold;
  }

  private deliver(opportunities: readonly ActivationOpportunity[], route: OpportunityRoute): void {
    if (this.breakHold !== undefined && this.deps.isBreakResolving?.() !== true) {
      // 復活のイベントが届いた。ブレイク解決中の機会を、復活への反応より先に記録順で発動する。
      const held = this.breakHold;
      this.breakHold = undefined;
      this.drain(held);
    }
    for (const opportunity of opportunities) {
      const frame = this.frameFor(opportunity.event, route);
      if (frame === undefined) {
        this.resolveOpportunity(opportunity);
      } else {
        frame.register(opportunity);
      }
    }
  }

  /**
   * R-PS-07 `firstTriggerOnly`: 同じ解決スコープで最初に一致した契機を、発動機会の集約を
   * 終えた時点で確定する。
   * - 最初の一致で発動できない状態（`ineligible`）なら、その契機を使い切る — 発動済みとして
   *   記録し、候補から外す。先に解決される候補の連鎖で発動できる状態へ戻っても発動しない。
   * - 発動できる最初の一致は候補として残し（保留されれば解決時に再確認する）、最初の一致として
   *   記録する。発動済みとはしないため、保留中の最初の候補の発動直前確認を妨げない。
   * - 最初の一致が記録済みの後続の一致は候補から外す。最初の記録を書き換えない。
   */
  private consumeFirstTriggers(
    candidates: readonly TriggeredPassiveCandidate[],
    cause: RecordedTriggerEvent,
  ): readonly TriggeredPassiveCandidate[] {
    if (!candidates.some((candidate) => candidate.skillDefinition.traits.firstTriggerOnly)) {
      return candidates;
    }
    const seen = this.effectiveGuard();
    return candidates.filter((candidate) => {
      if (candidate.skillDefinition.traits.firstTriggerOnly !== true) {
        return true;
      }
      const { triggerEvent } = candidate;
      const unitId = candidate.unit.battleUnitId;
      const skillId = candidate.skillDefinition.skillDefinitionId;
      if (hasFirstMatch(seen, unitId, skillId) || hasActivated(seen, unitId, skillId)) {
        this.suppressPassive(candidate, triggerEvent, {
          stage: "FIRST_MATCH",
          reason: "FIRST_TRIGGER_CONSUMED",
          cause,
        });
        return false;
      }
      this.guard = recordFirstMatch(this.guard, unitId, skillId);
      this.deps.diagnostics?.rememberConsumedTrigger(candidate, triggerEvent);
      if (candidate.ineligible !== undefined) {
        this.guard = recordActivation(this.guard, unitId, skillId);
        this.suppressPassive(candidate, triggerEvent, {
          stage: "FIRST_MATCH",
          reason: candidate.ineligible,
          cause,
        });
        return false;
      }
      return true;
    });
  }

  private resolveOpportunity(opportunity: ActivationOpportunity): void {
    this.deps.executionGuard.withinOpportunity(() => {
      if (resolvesMemoryCandidatesFirst(opportunity)) {
        // R-MEM-02 #3: PS候補の再確認（R-PS-04）と対象選択は、Memoryの効果を反映した状態で行う。
        this.resolveMemoryCandidates(opportunity);
        this.resolvePassiveCandidates(opportunity);
      } else {
        this.resolvePassiveCandidates(opportunity);
        this.resolveMemoryCandidates(opportunity);
      }
    });
  }

  private resolvePassiveCandidates(opportunity: ActivationOpportunity): void {
    // R-PS-03: この発動機会で発動を開始した候補が占有した同時発動制限グループ。
    const claimedLimitGroups = new Map<string, PrecedingCandidateRef>();
    for (const candidate of opportunity.candidates) {
      this.resolvePassiveCandidate(candidate, opportunity, claimedLimitGroups);
    }
  }

  private resolvePassiveCandidate(
    candidate: TriggeredPassiveCandidate,
    opportunity: ActivationOpportunity,
    claimedLimitGroups: Map<string, PrecedingCandidateRef>,
  ): void {
    const { deps } = this;
    const { event: cause } = opportunity;
    const { triggerEvent } = candidate;
    const limitGroups = simultaneousActivationLimitGroupsOf(candidate);
    const claimedGroup = limitGroups.find((group) => claimedLimitGroups.has(group));
    if (claimedGroup !== undefined) {
      // 除外した候補は発動済みとして記録しない。
      const preceding = claimedLimitGroups.get(claimedGroup);
      this.suppressPassive(candidate, triggerEvent, {
        stage: "SIMULTANEOUS_LIMIT",
        reason: "SIMULTANEOUS_LIMIT_CLAIMED",
        cause,
        ...(preceding !== undefined ? { preceding } : {}),
      });
      return;
    }

    const { battleUnitId } = candidate.unit;
    const { skillDefinitionId, traits } = candidate.skillDefinition;
    const currentUnit = deps.getCurrentUnit(battleUnitId);
    const reconfirmation = reconfirmPassiveCandidate(
      candidate,
      currentUnit,
      triggerEvent,
      this.effectiveGuard(),
      deps.findUnit,
      deps.resolutionPhase,
      deps.getAllUnits?.(),
      deps.turnNumber,
      deps.unitDefinitions,
    );
    if (!reconfirmation.ok) {
      if (traits.firstTriggerOnly === true) {
        // R-PS-07: 最初の契機が不成立なら、同じ解決スコープの後続の契機では発動しない。
        this.guard = recordActivation(this.guard, battleUnitId, skillDefinitionId);
      }
      this.suppressPassive(candidate, triggerEvent, {
        stage: "RECONFIRMATION",
        reason: reconfirmation.reason,
        cause,
        ...(reconfirmation.missingContext !== undefined
          ? { missingContext: reconfirmation.missingContext }
          : {}),
      });
      return;
    }

    // R-PS-03 / R-PS-05 #1: 占有と発動済みの記録はPP消費・イベント発行より先に確定させる。
    // 発動を開始した後は、効果が適用されなかったり中断しても占有したままにする。
    for (const group of limitGroups) {
      claimedLimitGroups.set(group, precedingRef(candidate, triggerEvent.eventId));
    }
    this.recordStartedActivation(candidate, opportunity.isPreAttack === true);
    deps.diagnostics?.rememberConsumedTrigger(candidate, triggerEvent);
    const activated: PassiveCandidate = { ...candidate, unit: currentUnit };
    if (this.drive(deps.activate(activated, triggerEvent)).interrupted) {
      this.interrupted.push(activated);
    }
  }

  /**
   * R-MEM-01/02: Memory候補はPP・クールタイム・発動済み集合・同時発動制限を持たないため、
   * trigger conditionが現在も成立することと、発動回数の制限（R-MEM-06）だけを発動直前に確認する。
   */
  private resolveMemoryCandidates({ event, memoryCandidates }: ActivationOpportunity): void {
    const { deps } = this;
    for (const candidate of memoryCandidates) {
      const { triggerEvent } = candidate;
      const mismatch = deps.reconfirmMemoryCandidate(candidate, triggerEvent);
      if (mismatch !== undefined) {
        deps.diagnostics?.memorySuppressed(candidate, triggerEvent, {
          stage: "RECONFIRMATION",
          reason:
            mismatch.reason === "EVENT_MISMATCH" || mismatch.reason === "TRIGGER_NOT_MET"
              ? "CONDITION_NOT_MET"
              : mismatch.reason,
          cause: event,
          ...("missingContext" in mismatch ? { missingContext: mismatch.missingContext } : {}),
        });
        continue;
      }
      const { suppressed } = this.drive(deps.activateMemory(candidate, triggerEvent));
      if (suppressed !== undefined) {
        deps.diagnostics?.memorySuppressed(candidate, triggerEvent, {
          stage: "TARGET_SELECTION",
          reason: suppressed,
          cause: event,
        });
      }
    }
  }

  /**
   * PS/Memoryの発動1件を完了まで進める。
   *
   * `R-ATM-01`: 1回の呼び出しが「1回のスキル効果処理」に対応するため、自分の保留フレームを
   * 開き、効果処理フェーズのイベントの発動機会をそこへ登録する。`COMPLETION_EVENT`を受け取ると
   * フレームを排出する — 完了イベント自身の候補は末尾に登録されるため最後に発動する
   * （`R-ATM-02` #3）。完了イベントを差し出さずに終わった発動が残した保留分も、「中断時も
   * 保留分は解決する」と同じ理由で完了時に排出する。
   */
  private drive(activation: PassiveActivation): PassiveActivationCompletion {
    const frame = new PendingOpportunityFrame();
    const deferredRoute: OpportunityRoute = { frameFor: () => frame };
    this.reactionScopes.push(createEmptyPassiveActivationGuard());
    try {
      for (let step = activation.next(); ; step = activation.next()) {
        if (step.done === true) {
          this.drain(frame);
          return step.value;
        }
        this.handleStep(step.value, frame, deferredRoute);
      }
    } finally {
      this.closeReactionScope();
    }
  }

  private handleStep(
    step: PassiveActivationStep,
    frame: PendingOpportunityFrame,
    deferredRoute: OpportunityRoute,
  ): void {
    switch (step.kind) {
      case "TIMING_EVENT":
        this.resolveEvent(step.event, IMMEDIATE_CHAIN_ROUTE);
        return;
      case "ACTIVATION_STARTED": {
        const held = this.holdStartEvents(step.resourceEvents);
        this.resolveEvent(step.event, IMMEDIATE_CHAIN_ROUTE);
        this.drain(held);
        return;
      }
      case "PRE_ATTACK_OBSERVATIONS":
        this.resolvePreAttackObservations(step.events, IMMEDIATE_CHAIN_ROUTE);
        return;
      case "DEFERRED_EVENT":
        this.resolveEvent(step.event, deferredRoute);
        return;
      case "COMPLETION_EVENT":
        this.resolveEvent(step.event, deferredRoute);
        this.drain(frame);
        return;
      case "EFFECT_RESOLVED":
        this.deps.executionGuard.countResolvedEffect();
        for (const event of step.events) {
          // 保留対象は`R-ATM-01`が名指しするFACTイベントに限り、効果処理の内部で発行された
          // TIMINGイベントは直ちに解決する（トップレベルの効果処理と同じ区分）。
          this.resolveEvent(
            event,
            event.category === "TIMING" ? IMMEDIATE_CHAIN_ROUTE : deferredRoute,
          );
        }
    }
  }

  /** R-PS-07: 解決スコープの発動済み集合と、開いている全反応スコープの記録の和。 */
  private effectiveGuard(): PassiveActivationGuard {
    return this.reactionScopes.length === 0
      ? this.guard
      : mergeActivationGuards(this.guard, ...this.reactionScopes);
  }

  /**
   * R-PS-05 #1 / R-PS-07: 発動を記録する。攻撃前の発動機会から発動したPSは最も内側の
   * 反応スコープ（無ければ解決スコープ）へ記録する。`firstTriggerOnly`のPSは解決スコープ
   * 単位の制限を保つため、常に解決スコープへ記録する。
   */
  private recordStartedActivation(candidate: PassiveCandidate, isPreAttack: boolean): void {
    const { battleUnitId } = candidate.unit;
    const { skillDefinitionId, traits } = candidate.skillDefinition;
    const innermost = this.reactionScopes.length - 1;
    const scope = this.reactionScopes[innermost];
    if (!isPreAttack || scope === undefined || traits.firstTriggerOnly === true) {
      this.guard = recordActivation(this.guard, battleUnitId, skillDefinitionId);
      return;
    }
    this.reactionScopes[innermost] = recordActivation(scope, battleUnitId, skillDefinitionId);
  }

  /** R-PS-07: 最も内側の反応スコープを閉じ、記録を親の反応スコープへ合流させる。 */
  private closeReactionScope(): void {
    const closed = this.reactionScopes.pop();
    const parentIndex = this.reactionScopes.length - 1;
    const parent = this.reactionScopes[parentIndex];
    if (closed !== undefined && parent !== undefined) {
      this.reactionScopes[parentIndex] = mergeActivationGuards(parent, closed);
    }
  }

  private suppressPassive(
    candidate: PassiveCandidate,
    trigger: RecordedTriggerEvent,
    detail: CandidateSuppressionDetail,
  ): void {
    this.deps.diagnostics?.passiveSuppressed(candidate, trigger, detail);
  }
}
