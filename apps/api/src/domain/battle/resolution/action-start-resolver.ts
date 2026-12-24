import { withExerciseResolution } from "../effects/break-resolution-service.js";
import { expireEffectsSteps } from "../effects/duration-expiry-service.js";
import type { ReservedActionKind } from "../action/action-queue.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { BattleDomainEvent, BattleDomainEventPayloadMap } from "../events/domain-event.js";
import type { EventRecorder } from "../events/event-recorder.js";
import type { BattleResolutionInputs } from "../triggering/battle-resolution-inputs.js";
import {
  activeStatusEffect,
  isDefeated,
  isFrozen,
  isStunned,
  type BattleUnit,
} from "../model/battle-unit.js";
import type { ExerciseRuntime } from "../model/exercise-runtime.js";
import type { RandomSource } from "../../ports/random-source.js";
import type {
  ActionId,
  DomainEventId,
  ResolutionScopeId,
  SkillUseId,
} from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import { recordActionCompletion } from "./action-completion.js";
import {
  finalizeAction,
  recordPayment,
  requireUnit,
  type ActionResolutionResult,
  type ResolvableEffectiveActionType,
  type ResourcePayment,
} from "./action-resolution-shared.js";
import {
  actionStartContinuousEffectIds,
  fireContinuousHealsOnActionStart,
} from "./continuous-heal-service.js";
import { PassiveActivationRuntime } from "./passive-activation-service.js";

/** 1行動の解決に共通する文脈。 */
export interface ActionContext {
  readonly actorUnitId: BattleUnitId;
  readonly effectiveActionType: ResolvableEffectiveActionType;
  readonly definitions: BattleResolutionInputs;
  readonly random: RandomSource;
  readonly recorder: EventRecorder;
  readonly turnNumber: number;
  readonly cycleNumber: number;
  readonly actionId: ActionId;
  readonly actionScope: ResolutionScopeId;
  readonly exercise: ExerciseRuntime | undefined;
}

export interface ActionStart {
  readonly reservedActionType: ReservedActionKind;
  /** 確定済みの消費とEXゲージ獲得。リソースが動かない行動（チャージ解放）では渡さない。 */
  readonly payment?: ResourcePayment;
  readonly waitReason?: string;
}

/** 行動開始時の処理を終えた行動。以降の本体はこの状態から続ける。 */
export interface StartedAction {
  readonly context: ActionContext;
  readonly rootEventId: DomainEventId;
  /** R-PS-07: 発動済み集合を1行動で共有するため、行動ごとに1つだけ生成する。 */
  readonly passiveRuntime: PassiveActivationRuntime;
  readonly units: readonly BattleUnit[];
  /** 本体が最初に発行するイベントの親。 */
  readonly lastEventId: DomainEventId;
}

/**
 * `06_戦闘状態遷移.md` RESOURCE_CONSUMING〜START_EVENT: 通常AS・EX・待機・チャージ開始・
 * チャージ解放のすべてが通る行動開始処理。
 *
 * 1. 確定済みの消費・獲得を反映した状態で`ActionStarted`を発行し、消費 → 獲得を記録する。
 * 2. 発行時点で持つ継続効果を固定する。
 * 3. `ActionStarted`の連鎖 → EXゲージ獲得への反応の順に解決する（R-ACT-04）。
 * 4. 固定した継続効果のうち、まだ有効なものを付与順に解決する（R-HEAL-03／R-DOT-01）。
 *
 * 行動者が戦闘不能なら本体を実行せず、完了まで済ませた結果を`completed`で返す。
 */
export function startAction(
  context: ActionContext,
  unitsBeforePayment: readonly BattleUnit[],
  start: ActionStart,
): { readonly started: StartedAction; readonly completed?: ActionResolutionResult } {
  const { actorUnitId, definitions, recorder, exercise } = context;
  const { payment } = start;
  const units = payment?.units ?? unitsBeforePayment;
  const before = payment?.before ?? requireUnit(units, actorUnitId);
  const after = payment?.after ?? before;

  const actionStarted = recorder.record({
    eventType: "ActionStarted",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    actionId: context.actionId,
    resolutionScopeId: context.actionScope,
    sourceUnitId: actorUnitId,
    payload: {
      actorUnitId,
      reservedActionType: start.reservedActionType,
      effectiveActionType: context.effectiveActionType,
      apBefore: before.currentAp,
      apAfter: after.currentAp,
      exBefore: before.currentExtraGauge,
      exAfter: after.currentExtraGauge,
      ...(start.waitReason !== undefined ? { waitReason: start.waitReason } : {}),
    },
  });
  const rootEventId = actionStarted.eventId;
  const envelope = eventEnvelope(context, rootEventId);
  const paid =
    payment === undefined
      ? { events: [], lastEventId: rootEventId }
      : recordPayment(
          envelope,
          payment,
          context.effectiveActionType === "WAIT" ? "WAIT_COST" : "SKILL_COST",
          rootEventId,
        );
  const continuousEffectIds = actionStartContinuousEffectIds(after, definitions.effectActions);

  const passiveRuntime = new PassiveActivationRuntime(
    {
      definitions,
      random: context.random,
      ...envelope,
      ...(exercise !== undefined ? { exercise } : {}),
    },
    units,
  );
  const unitsAfterChain = passiveRuntime.resolveActionStart([actionStarted, ...paid.events], units);

  const continuous = fireContinuousHealsOnActionStart(
    unitsAfterChain,
    actorUnitId,
    continuousEffectIds,
    {
      ...envelope,
      effectActions: definitions.effectActions,
      // R-TEX-02 #5: 継続回復が敵HPを戻した分をスコアから減算する。
      ...(exercise !== undefined ? { exercise } : {}),
      continuousDamage: {
        effectActions: definitions.effectActions,
        // R-TEX-02 #3: 継続ダメージも敵HPへ向かう分をスコアへ計上する。
        // R-TEX-03 #5: 継続ダメージで到達したブレイクの候補は復活の後に発動させる。
        ...(exercise !== undefined
          ? { exercise, passiveActivationDeferral: passiveRuntime.activationDeferralForBreak() }
          : {}),
        // R-SHD-01 #3: シールドを枯渇させた場合の失効は、ヒット処理と同じ経路を通す。
        expireDepletedAbsorbers: (
          targetUnitId,
          depletedEffectInstanceIds,
          reason,
          unitsForExpiry,
          parentEventId,
        ) =>
          expireEffectsSteps(
            withExerciseResolution(envelope, exercise, definitions.effectActions),
            unitsForExpiry,
            depletedEffectInstanceIds.map((effectInstanceId) => ({
              battleUnitId: targetUnitId,
              effectInstanceId,
              reason,
            })),
            definitions.effectActions,
            parentEventId,
          ),
      },
    },
    paid.lastEventId,
    (event, unitsForChain) => passiveRuntime.onFactEvent(event, unitsForChain).units,
  );

  const started: StartedAction = {
    context,
    rootEventId,
    passiveRuntime,
    units: continuous.units,
    lastEventId: continuous.lastEventId,
  };
  return isDefeated(requireUnit(started.units, actorUnitId))
    ? { started, completed: completeAction(started, started.lastEventId, started.units) }
    : { started };
}

/** COMPLETING: 完了イベントとその連鎖を解決し、この行動の解決スコープを閉じる。 */
export function completeAction(
  { context, rootEventId, passiveRuntime }: StartedAction,
  triggeringEventId: DomainEventId,
  units: readonly BattleUnit[],
): ActionResolutionResult {
  const { recorder, turnNumber, cycleNumber, actionId, actionScope, actorUnitId } = context;
  const completion = recordActionCompletion(
    recorder,
    {
      actionId,
      resolutionScopeId: actionScope,
      rootEventId,
      turnNumber,
      cycleNumber,
      actorUnitId,
      effectActions: context.definitions.effectActions,
      exercise: context.exercise,
      onFactEventForPassiveChain: (event, unitsForChain) =>
        passiveRuntime.onFactEvent(event, unitsForChain).units,
    },
    context.effectiveActionType,
    triggeringEventId,
    units,
  );
  return finalizeAction(passiveRuntime, completion, actionScope, rootEventId);
}

type InterruptionReason = BattleDomainEventPayloadMap["SkillUseInterrupted"]["reason"];

/**
 * R-ACT-01: 行動開始時の処理を終えた時点で残っている、本体を止める状態異常。気絶を凍結より
 * 優先する。ここより後（`SkillUseStarting`以降）に付いたものでは止めない。
 */
export function statusBlockingBody(started: StartedAction): InterruptionReason | undefined {
  const actor = requireUnit(started.units, started.context.actorUnitId);
  return isStunned(actor) ? "STUNNED" : isFrozen(actor) ? "FROZEN" : undefined;
}

/**
 * 本体へ進む前の中断（R-ACT-01／R-ACT-02）。クールタイム設定・チャージ成立・効果処理を行わず、
 * どの効果も未開始のため解決済み・未解決とも0になる。確定済みの消費とEXゲージ獲得は戻さず、
 * 待機へ切り替えもしない。
 */
export function interruptBeforeBody(
  started: StartedAction,
  interruption: {
    readonly skill: SkillDefinition;
    readonly reason: InterruptionReason;
    readonly skillUseId: SkillUseId;
    readonly targetUnitIds: readonly BattleUnitId[];
    readonly parentEventId: DomainEventId;
  },
  units: readonly BattleUnit[],
): ActionResolutionResult {
  const { context, rootEventId, passiveRuntime } = started;
  const skillUseInterrupted = context.recorder.record({
    eventType: "SkillUseInterrupted",
    category: "FACT",
    ...eventFields(context),
    skillUseId: interruption.skillUseId,
    parentEventId: interruption.parentEventId,
    rootEventId,
    sourceUnitId: context.actorUnitId,
    targetUnitIds: interruption.targetUnitIds,
    payload: {
      actorUnitId: context.actorUnitId,
      skillDefinitionId: interruption.skill.skillDefinitionId,
      reason: interruption.reason,
      resolvedEffectCount: 0,
      unresolvedEffectCount: 0,
    },
  });
  return completeAction(
    started,
    skillUseInterrupted.eventId,
    passiveRuntime.onFactEvent(skillUseInterrupted, units).units,
  );
}

/**
 * R-SKL-05: 凍結中でチャージが残っているなら、維持した事実を記録して連鎖まで解決する。
 * 待機の確定後と解放の直前が共用し、どちらも1行動に1回だけ呼ぶ。直前の連鎖がチャージや凍結を
 * 変え得るため、行動開始前の状態ではなく`units`から判定する。
 */
export function holdChargeWhileFrozen(
  { context, rootEventId, passiveRuntime }: StartedAction,
  units: readonly BattleUnit[],
  parentEventId: DomainEventId,
): { readonly event: BattleDomainEvent; readonly units: readonly BattleUnit[] } | undefined {
  const actor = requireUnit(units, context.actorUnitId);
  const freeze = activeStatusEffect(actor, "FREEZE");
  if (actor.charge === undefined || freeze === undefined) {
    return undefined;
  }
  const event = context.recorder.record({
    eventType: "ChargeHeldByFreeze",
    category: "FACT",
    ...eventFields(context),
    parentEventId,
    rootEventId,
    sourceUnitId: context.actorUnitId,
    targetUnitIds: [context.actorUnitId],
    payload: {
      actorUnitId: context.actorUnitId,
      skillDefinitionId: actor.charge.skill.skillDefinitionId,
      startedActionId: actor.charge.startedActionId,
      freezeEffectInstanceId: freeze.effectInstanceId,
    },
  });
  return { event, units: passiveRuntime.onFactEvent(event, units).units };
}

function eventFields(context: ActionContext) {
  return {
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    actionId: context.actionId,
    resolutionScopeId: context.actionScope,
  };
}

function eventEnvelope(context: ActionContext, rootEventId: DomainEventId) {
  return { recorder: context.recorder, ...eventFields(context), rootEventId };
}
