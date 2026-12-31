import type { ChainNotification, MarkerReductionNotice } from "./marker-reduction-notice.js";
import type {
  BattleDomainEvent,
  BattleDomainEventPayloadMap,
  BattleDomainEventType,
  EventCategory,
} from "./domain-event.js";
import {
  createActionId,
  createAttackId,
  createDomainEventId,
  createEffectInstanceId,
  createMarkerInstanceId,
  createResolutionScopeId,
  createSkillUseId,
  type ActionId,
  type AttackId,
  type DomainEventId,
  type EffectInstanceId,
  type MarkerInstanceId,
  type ResolutionScopeId,
  type SkillUseId,
} from "../../shared/event-ids.js";
import type { StateDelta } from "./state-delta.js";
import type { Side } from "../../shared/side.js";
import type { BattleId, BattleUnitId } from "../../shared/ids.js";
import { DomainValidationError, ExecutionGuardExceededError } from "../../shared/errors.js";
import {
  capturesHpOwnerMaximumHp,
  capturesTargetMaximumHp,
  type TargetMaximumHpEventType,
} from "../../catalog/definitions/catalog-event-types.js";
import { MemoryActivationLedger } from "./memory-activation-ledger.js";
import { SkillUseHistory } from "./skill-use-history.js";
import type { CandidateDiagnostics } from "../model/candidate-diagnostics.js";

/**
 * `11_インフラストラクチャ設計.md`「SimulationExecutionGuard」の「発行イベント総数」
 * 上限の暫定既定値（M9で設定可能にするまでの固定値）。
 * PS深度・効果解決数Guardは1解決スコープ単位でしか働かないため、
 * `RuntimeCounterChanged`を自身の更新契機にするCatalog定義（`PassiveActivationRuntime`
 * 側にも専用の再帰深度Guardを設けている）のような、複数解決スコープにまたがる
 * 想定外のイベント量産をBattle全体で捕捉する最終防衛線として機能する。
 *
 * 旧値（20,000）は`10_API設計.md`「正常な99ターン戦闘を十分扱える値にする」
 * 契約を満たさなかった。5対5・現行ユニットの最大AP(4)・
 * `logLevel: DETAILED`・99ターンの境界シナリオを実測すると、全員WAITの
 * 最小系（AP消費・EX増加・ActionWaited等のみ）で約25,554件、全員が毎ターン
 * 攻撃（ダメージ計算・適用込み）する系で約164,154件、各ユニットが
 * `DamageApplied`に反応する簡易防御PSを持つ系で約203,754件になる。実行ガードは
 * 「異常な暴走生成」を止める最終防衛線であり、正常系の実測ワーストケースを
 * 詰めすぎないよう、最大実測値(約204,000件)の約5倍の余裕を確保する。
 */
export const DEFAULT_MAX_TOTAL_EVENTS = 1_000_000;

/** 対象ごとの、イベント発生時点の最大HP。 */
export type TargetMaximumHp = Readonly<Record<BattleUnitId, number>>;

/** 発生時点の値を要するイベント（`EventDefinition.eventTimeFacts`）でだけ、それを必須にする。 */
type EventTimeInput<Type extends BattleDomainEventType> = Type extends TargetMaximumHpEventType
  ? { readonly targetMaximumHp: TargetMaximumHp }
  : Type extends "ResourceChanged"
    ? // HPの変化でだけ必須。リソースの種類は型で分けられないため、記録時に確かめる。
      { readonly targetMaximumHp?: TargetMaximumHp }
    : { readonly targetMaximumHp?: never };

export type RecordEventInput<Type extends BattleDomainEventType> = EventEnvelopeInput<Type> &
  EventTimeInput<Type>;

interface EventEnvelopeInput<Type extends BattleDomainEventType> {
  readonly eventType: Type;
  readonly category: EventCategory;
  readonly turnNumber: number;
  readonly cycleNumber: number;
  readonly actionId?: ActionId;
  readonly skillUseId?: SkillUseId;
  readonly attackId?: AttackId;
  readonly resolutionScopeId: ResolutionScopeId;
  readonly parentEventId?: DomainEventId;
  /** 省略時はこのイベント自身のeventIdを使う（`08_ドメインイベント.md`「行動外のトップレベルイベント」）。 */
  readonly rootEventId?: DomainEventId;
  readonly sourceUnitId?: BattleUnitId;
  readonly sourceSide?: Side;
  readonly targetUnitIds?: readonly BattleUnitId[];
  readonly payload: BattleDomainEventPayloadMap[Type];
  readonly stateDelta?: StateDelta;
}

interface MaximumHpInput {
  readonly eventType: BattleDomainEventType;
  readonly targetUnitIds?: readonly BattleUnitId[];
  readonly targetMaximumHp?: TargetMaximumHp;
  readonly payload: BattleDomainEventPayloadMap[BattleDomainEventType];
}

/** 発生時点の最大HPを求めるユニット。求めないイベントでは`undefined`。 */
function unitsRequiringMaximumHp(input: MaximumHpInput): readonly BattleUnitId[] | undefined {
  if (capturesTargetMaximumHp(input.eventType)) {
    return input.targetUnitIds ?? [];
  }
  if (!capturesHpOwnerMaximumHp(input.eventType)) {
    return undefined;
  }
  const { resource, battleUnitId } =
    input.payload as BattleDomainEventPayloadMap["ResourceChanged"];
  return resource === "HP" ? [battleUnitId] : undefined;
}

/** 定義表が発生時点の最大HPを求めるイベントで、該当する全ユニットの値が渡されていることを確かめる。 */
function requireTargetMaximumHp(input: MaximumHpInput): TargetMaximumHp | undefined {
  const unitIds = unitsRequiringMaximumHp(input);
  if (unitIds === undefined) {
    return undefined;
  }
  const { targetMaximumHp } = input;
  if (targetMaximumHp === undefined || unitIds.some((id) => targetMaximumHp[id] === undefined)) {
    throw new DomainValidationError(
      "targetMaximumHp",
      `"${input.eventType}" must be recorded with the maximum HP of every target at the time it occurred`,
    );
  }
  return targetMaximumHp;
}

/**
 * `08_ドメインイベント.md`「イベント発行と処理」を担う採番器。`RandomSource`と
 * 同様、Battle 1つの生存期間につき1インスタンスを生成し、呼び出し側の関数群へ
 * 参照を渡して内部で蓄積させる（ミュータブルなポートとして扱う）。
 */
export class EventRecorder {
  private readonly battleId: BattleId;
  private sequenceCounter = 0;
  private stateVersionCounter = 0;
  private actionCounter = 0;
  private skillUseCounter = 0;
  private attackCounter = 0;
  private scopeCounter = 0;
  private effectInstanceCounter = 0;
  private markerInstanceCounter = 0;
  private readonly recordedEvents: BattleDomainEvent[] = [];
  /** 記録したイベントと、記録しない集約の通知を、起きた順に並べた列。 */
  private readonly notifications: ChainNotification[] = [];
  private readonly maxTotalEvents: number;
  /** 使用ごとの実績。記録に成功したイベントだけを、記録と同じ順で1回ずつ渡す。 */
  readonly skillUseHistory = new SkillUseHistory();
  /** 発動回数を制限したメモリー効果の実績（R-MEM-06）。 */
  readonly memoryActivations = new MemoryActivationLedger();
  /** 発生時点の最大HP。イベント本体へ載せず、解決スコープの終了まで内部で保持する。 */
  private readonly targetMaximumHpByScope = new Map<
    ResolutionScopeId,
    Map<DomainEventId, TargetMaximumHp>
  >();

  /** 診断を有効にした戦闘だけが持つ、マーカー減少の集約結果の記録先。 */
  readonly markerReductions: Pick<CandidateDiagnostics, "recordMarkerReduction"> | undefined;

  constructor(
    battleId: BattleId,
    maxTotalEvents: number = DEFAULT_MAX_TOTAL_EVENTS,
    markerReductions?: Pick<CandidateDiagnostics, "recordMarkerReduction">,
  ) {
    this.battleId = battleId;
    this.maxTotalEvents = maxTotalEvents;
    this.markerReductions = markerReductions;
  }

  /** `08_ドメインイベント.md`「resolutionScopeId」: ユニット行動ではActionIdと対応する。 */
  nextActionId(): ActionId {
    this.actionCounter += 1;
    return createActionId(`${this.battleId}:action:${this.actionCounter}`);
  }

  nextSkillUseId(): SkillUseId {
    this.skillUseCounter += 1;
    return createSkillUseId(`${this.battleId}:skill-use:${this.skillUseCounter}`);
  }

  /** 実行条件を満たした攻撃を開始するたびに採番する。開始しなかった攻撃には採番しない。 */
  nextAttackId(): AttackId {
    this.attackCounter += 1;
    return createAttackId(`${this.battleId}:attack:${this.attackCounter}`);
  }

  /** 行動外のトップレベルイベント（ターン開始・終了など）が発行する新しい解決スコープ。 */
  nextResolutionScopeId(): ResolutionScopeId {
    this.scopeCounter += 1;
    return createResolutionScopeId(`${this.battleId}:scope:${this.scopeCounter}`);
  }

  /** `05_ドメインモデル.md`「AppliedEffect」: 新しい効果インスタンスを付与するたびに採番する。 */
  nextEffectInstanceId(): EffectInstanceId {
    this.effectInstanceCounter += 1;
    return createEffectInstanceId(`${this.battleId}:effect:${this.effectInstanceCounter}`);
  }

  /** `05_ドメインモデル.md`「MarkerState」: 新しいMarkerインスタンスを付与するたびに採番する。 */
  nextMarkerInstanceId(): MarkerInstanceId {
    this.markerInstanceCounter += 1;
    return createMarkerInstanceId(`${this.battleId}:marker:${this.markerInstanceCounter}`);
  }

  /**
   * イベントを1件記録する。`sequence`を1増やし、`eventId = ${battleId}:${sequence}`
   * を採番する。`stateDelta`を持つ場合だけ`stateVersion`を1増やす
   * （「Battleの可変状態へ変更を確定するたびにstateVersionを1増やす」）。
   */
  record<Type extends BattleDomainEventType>(
    input: RecordEventInput<Type>,
  ): Extract<BattleDomainEvent, { eventType: Type }> {
    if (this.recordedEvents.length >= this.maxTotalEvents) {
      throw new ExecutionGuardExceededError(
        `event recording exceeded the SimulationExecutionGuard total-event limit (${this.maxTotalEvents}) for this battle`,
      );
    }
    const targetMaximumHp = requireTargetMaximumHp(input);
    this.sequenceCounter += 1;
    const eventId = createDomainEventId(`${this.battleId}:${this.sequenceCounter}`);
    const stateVersionBefore = this.stateVersionCounter;
    if (input.stateDelta !== undefined) {
      this.stateVersionCounter += 1;
    }
    const stateVersionAfter = this.stateVersionCounter;

    const event = {
      schemaVersion: 1,
      eventId,
      sequence: this.sequenceCounter,
      eventType: input.eventType,
      category: input.category,
      battleId: this.battleId,
      turnNumber: input.turnNumber,
      cycleNumber: input.cycleNumber,
      resolutionScopeId: input.resolutionScopeId,
      rootEventId: input.rootEventId ?? eventId,
      stateVersionBefore,
      stateVersionAfter,
      payload: input.payload,
      ...(input.actionId !== undefined ? { actionId: input.actionId } : {}),
      ...(input.skillUseId !== undefined ? { skillUseId: input.skillUseId } : {}),
      ...(input.attackId !== undefined ? { attackId: input.attackId } : {}),
      ...(input.parentEventId !== undefined ? { parentEventId: input.parentEventId } : {}),
      ...(input.sourceUnitId !== undefined ? { sourceUnitId: input.sourceUnitId } : {}),
      ...(input.sourceSide !== undefined ? { sourceSide: input.sourceSide } : {}),
      ...(input.targetUnitIds !== undefined ? { targetUnitIds: input.targetUnitIds } : {}),
      ...(input.stateDelta !== undefined ? { stateDelta: input.stateDelta } : {}),
    } as Extract<BattleDomainEvent, { eventType: Type }>;

    this.recordedEvents.push(event);
    this.notifications.push(event);
    this.skillUseHistory.observe(event);
    const recorded: BattleDomainEvent = event;
    if (recorded.eventType === "FormationDeployed") {
      this.memoryActivations.startFormation(recorded.payload.side);
    }
    if (targetMaximumHp !== undefined) {
      const inScope = this.targetMaximumHpByScope.get(event.resolutionScopeId);
      if (inScope === undefined) {
        this.targetMaximumHpByScope.set(
          event.resolutionScopeId,
          new Map([[eventId, targetMaximumHp]]),
        );
      } else {
        inScope.set(eventId, targetMaximumHp);
      }
    }
    return event;
  }

  /** 最後に記録したイベントの連番。未記録なら0。 */
  get lastSequence(): number {
    return this.sequenceCounter;
  }

  /** `event`の発生時点の最大HP。その情報を持たない種別では`undefined`。 */
  targetMaximumHpOf(
    event: Pick<BattleDomainEvent, "eventId" | "resolutionScopeId">,
  ): TargetMaximumHp | undefined {
    return this.targetMaximumHpByScope.get(event.resolutionScopeId)?.get(event.eventId);
  }

  /**
   * 解決スコープの全連鎖が終わった後に、判定用に保持していた情報を破棄する。記録済みの
   * イベントは残る。
   */
  releaseResolutionScope(resolutionScopeId: ResolutionScopeId): void {
    this.skillUseHistory.releaseScope(resolutionScopeId);
    this.targetMaximumHpByScope.delete(resolutionScopeId);
  }

  getEvents(): readonly BattleDomainEvent[] {
    return this.recordedEvents;
  }

  /**
   * マーカー減少の集約を通知列へ加える。イベントではないため、記録・採番・件数上限の対象に
   * せず、`getEvents()`にも現れない。
   */
  announce(notice: MarkerReductionNotice): MarkerReductionNotice {
    this.notifications.push(notice);
    return notice;
  }

  /**
   * PS・メモリー連鎖へ渡す通知の列。未通知の分をまとめて渡す処理は、`getEvents()`ではなく
   * この列から切り出す — 記録だけを見ると集約の通知が落ちる。
   */
  getNotifications(): readonly ChainNotification[] {
    return this.notifications;
  }
}
