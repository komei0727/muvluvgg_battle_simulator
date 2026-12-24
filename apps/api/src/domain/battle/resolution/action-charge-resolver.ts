import type { ChainNotification } from "../events/marker-reduction-notice.js";
import { withExerciseResolution } from "../effects/break-resolution-service.js";
import { isActivationConditionMet } from "../action/action-selection-policy.js";
import { evaluateActivationCondition } from "./activation-condition-evaluator.js";
import type { StateDelta } from "../events/state-delta.js";
import {
  payResources,
  requireUnit,
  type ActionResolutionResult,
} from "./action-resolution-shared.js";
import { recordCooldownStart } from "./action-completion.js";
import {
  completeAction,
  holdChargeWhileFrozen,
  interruptBeforeBody,
  startAction,
  statusBlockingBody,
} from "./action-start-resolver.js";
import { applyEffectActionGroups } from "./effect-action-group-resolver.js";
import type { ReservedActionKind } from "../action/action-queue.js";
import type { BattleResolutionInputs } from "../triggering/battle-resolution-inputs.js";
import type { ExerciseRuntime } from "../model/exercise-runtime.js";
import {
  collectPreAttackObservations,
  initialTargetConfirmation,
  previewSkillTargets,
  resolveChargeReleaseOrder,
  type EffectSequencePlan,
} from "../skill/skill-resolution-service.js";
import { emitPreAttackObservations } from "./pre-attack-observation-service.js";
import { confirmTargetSelection } from "./target-selection-recorder.js";
import { endGrantingSkillUseDurations } from "../effects/duration-expiry-service.js";
import type { ActionId, DomainEventId, ResolutionScopeId } from "../../shared/event-ids.js";
import type { EventRecorder } from "../events/event-recorder.js";
import { sequenceContainsAttack } from "../../catalog/definitions/attack-sequence.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { RandomSource } from "../../ports/random-source.js";
import { DomainValidationError } from "../../shared/errors.js";
import { isDefeated, type BattleUnit } from "../model/battle-unit.js";
import { emptyFollowUpAttackCapture } from "../combat/damage-application-service.js";

/**
 * `06_戦闘状態遷移.md`「チャージ開始」: 元スキルのコストはRESOURCE_CONSUMINGで
 * 消費し、行動開始時の処理を終えてからクールタイムを設定してユニットをチャージ中にする。
 * チャージ開始自体は予約種別(AS/EX)と同じeffectiveActionTypeとして完了する（R-ACT-03）。
 */
export function resolveChargeStart(
  actor: BattleUnit,
  skill: SkillDefinition,
  effectiveActionType: "AS" | "EX",
  reservedActionType: ReservedActionKind,
  units: readonly BattleUnit[],
  definitions: BattleResolutionInputs,
  random: RandomSource,
  recorder: EventRecorder,
  turnNumber: number,
  cycleNumber: number,
  actionId: ActionId,
  actionScope: ResolutionScopeId,
  exercise?: ExerciseRuntime,
): ActionResolutionResult {
  const actorUnitId = actor.battleUnitId;
  const { started, completed } = startAction(
    {
      actorUnitId,
      effectiveActionType,
      definitions,
      random,
      recorder,
      turnNumber,
      cycleNumber,
      actionId,
      actionScope,
      exercise,
    },
    units,
    {
      reservedActionType,
      // R-ACT-03: チャージ開始も通常のAS・EXと同じ規則で消費し、ASならEXゲージを得る。
      payment: payResources(
        units,
        actorUnitId,
        {
          resource: effectiveActionType === "EX" ? "EX_GAUGE" : "AP",
          amount: skill.cost.amount,
        },
        effectiveActionType === "AS" ? "AS" : undefined,
        definitions.effectActions,
      ),
    },
  );
  if (completed !== undefined) {
    return completed;
  }
  const { rootEventId, passiveRuntime } = started;
  let working = started.units;

  // R-ACT-02（選択後の再確認）: チャージ開始は`SkillUseStarting`を発行しないため、行動開始時の
  // 処理を終えた直後に状態異常と発動条件を確認し直す。
  const reason =
    statusBlockingBody(started) ??
    (isActivationConditionMet(
      skill,
      requireUnit(working, actorUnitId),
      working,
      definitions.unitDefinitions,
      evaluateActivationCondition,
    )
      ? undefined
      : "ACTIVATION_CONDITION_UNMET");
  if (reason !== undefined) {
    // チャージ開始は`SkillUseId`を持たないため、中断イベントのためだけに採番する。
    return interruptBeforeBody(
      started,
      {
        skill,
        reason,
        skillUseId: recorder.nextSkillUseId(),
        targetUnitIds: [],
        parentEventId: started.lastEventId,
      },
      working,
    );
  }

  // R-SKL-05 #2: 元スキルへクールタイムを設定し、現在の行動IDを設定スコープとして記録する。
  const cooldownResult = recordCooldownStart(
    recorder,
    { actionId, turnNumber, cycleNumber, resolutionScopeId: actionScope, actorUnitId },
    requireUnit(working, actorUnitId).cooldowns,
    skill,
    started.lastEventId,
    rootEventId,
  );

  const chargingUnit: BattleUnit = {
    ...requireUnit(working, actorUnitId),
    cooldowns: cooldownResult.cooldowns,
    charge: { skill, startedActionId: actionId },
  };
  working = working.map((u) => (u.battleUnitId === actorUnitId ? chargingUnit : u));

  const chargeStarted = recorder.record({
    eventType: "ChargeStarted",
    category: "FACT",
    turnNumber,
    cycleNumber,
    actionId,
    resolutionScopeId: actionScope,
    parentEventId: cooldownResult.lastEventId,
    rootEventId,
    sourceUnitId: actorUnitId,
    // このイベントには外部の対象がなく、チャージを
    // 開始した本人自身が観測対象であるため、`targetUnitIds`へ自分自身を含める
    // （`targetSelector: ALLY`等で「ALLYがチャージ開始した」を判定するPS、
    // 例: production Catalog Harriet PS2が候補化できるようにする）。
    targetUnitIds: [actorUnitId],
    payload: {
      actorUnitId,
      skillDefinitionId: skill.skillDefinitionId,
      startedActionId: actionId,
    },
    stateDelta: {
      units: {
        [actorUnitId]: {
          charge: {
            before: undefined,
            after: { skillDefinitionId: skill.skillDefinitionId, startedActionId: actionId },
          },
        },
      },
    },
  });

  working = passiveRuntime.onFactEvent(chargeStarted, working).units;
  return completeAction(started, chargeStarted.eventId, working);
}

/**
 * `06_戦闘状態遷移.md`「チャージ効果発動」: AP・EXゲージを消費せず、
 * `chargeRelease` EffectSequenceを解決する。チャージ開始とは別の一つの行動
 * として完了する（`completedEventId`のActionIdは呼び出し元が新規採番した
 * ものであり、`charge.startedActionId`とは異なる）。
 */
export function resolveChargeRelease(
  actor: BattleUnit,
  reservedActionType: ReservedActionKind,
  units: readonly BattleUnit[],
  definitions: BattleResolutionInputs,
  random: RandomSource,
  recorder: EventRecorder,
  turnNumber: number,
  cycleNumber: number,
  actionId: ActionId,
  actionScope: ResolutionScopeId,
  exercise?: ExerciseRuntime,
): ActionResolutionResult {
  const actorUnitId = actor.battleUnitId;
  const charge = actor.charge;
  if (charge === undefined) {
    throw new DomainValidationError(
      "actor.charge",
      "resolveChargeRelease requires a pending charge",
    );
  }
  const skill = charge.skill;

  const { started, completed } = startAction(
    {
      actorUnitId,
      effectiveActionType: "CHARGE_RELEASE",
      definitions,
      random,
      recorder,
      turnNumber,
      cycleNumber,
      actionId,
      actionScope,
      exercise,
    },
    units,
    { reservedActionType },
  );
  if (completed !== undefined) {
    return completed;
  }
  const { rootEventId, passiveRuntime } = started;
  let working = started.units;

  // R-SKL-05: 行動開始時の処理で気絶しチャージを失っていれば、気絶がその後に解除されていても
  // 解放しない。凍結してチャージが残っていれば次の行動機会へ延期し、延期を記録した後の連鎖で
  // 凍結が解けても同じ行動の中では解放しない。
  if (requireUnit(working, actorUnitId).charge === undefined) {
    return completeAction(started, started.lastEventId, working);
  }
  const held = holdChargeWhileFrozen(started, working, started.lastEventId);
  if (held !== undefined) {
    return completeAction(started, held.event.eventId, held.units);
  }

  // R-ATM-02 #1（チャージ解放行）: 解放の前段で発行する2件には、副作用なしで1回だけ求めた予備対象を
  // 載せる。選び直すと、`SkillUseStarting`の連鎖が変えた盤面の対象を本確定のように見せてしまう。
  const preview = previewSkillTargets(
    skill,
    requireUnit(working, actorUnitId),
    working,
    definitions.effectActions,
    definitions.unitDefinitions,
  );

  const skillUseId = recorder.nextSkillUseId();
  // EFF-006/Issue #212: `resolveSkillUse`と同様、この解決が宣言する
  // `chargeRelease`のEffectSequence自身のcounterUpdates（あれば）を登録する。
  if (skill.resolution.kind === "CHARGE") {
    passiveRuntime.beginEffectSequenceResolution(
      skillUseId,
      actorUnitId,
      skill.skillDefinitionId,
      skill.resolution.chargeRelease.counterUpdates ?? [],
    );
  }
  // 失効・期間終了の記録に使う、この解放の文脈。
  const eventContext = withExerciseResolution(
    {
      recorder,
      turnNumber,
      cycleNumber,
      actionId,
      skillUseId,
      resolutionScopeId: actionScope,
      rootEventId,
      onFactEventForPassiveChain: (
        event: ChainNotification,
        unitsForChain: readonly BattleUnit[],
      ) => passiveRuntime.onFactEvent(event, unitsForChain).units,
    },
    exercise,
    definitions.effectActions,
  );

  // 解放は元ASの攻撃そのものであるため、AS/EX経路と
  // 同じ`SkillUseStarting`を解放の前段で発行し、「アクティブスキルで攻撃する前」の
  // PSを解放の直前に発動させる（チャージ開始は攻撃しないため発行しない）。保持者
  // 自身はまだチャージ中であり、自身のPSはR-SKL-05により候補にならない。解放は
  // AP・EXゲージを消費しないため、コストは0として報告する。
  const releaseSteps =
    skill.resolution.kind === "CHARGE" ? skill.resolution.chargeRelease.steps : [];
  const skillUseStarting = recorder.record({
    eventType: "SkillUseStarting",
    category: "TIMING",
    turnNumber,
    cycleNumber,
    actionId,
    skillUseId,
    resolutionScopeId: actionScope,
    parentEventId: started.lastEventId,
    rootEventId,
    sourceUnitId: actorUnitId,
    targetUnitIds: preview.targetUnitIds,
    payload: {
      skillDefinitionId: skill.skillDefinitionId,
      skillType: skill.skillType,
      isAttack: sequenceContainsAttack(releaseSteps, definitions.effectActions),
      actorUnitId,
      targetUnitIds: preview.targetUnitIds,
      targetSelections: preview.selections,
      costResource: skill.cost.resource,
      costAmount: 0,
    },
  });
  working = passiveRuntime.onFactEvent(skillUseStarting, working).units;

  const chargeReleased = recorder.record({
    eventType: "ChargeReleased",
    category: "FACT",
    turnNumber,
    cycleNumber,
    actionId,
    skillUseId,
    resolutionScopeId: actionScope,
    parentEventId: skillUseStarting.eventId,
    rootEventId,
    sourceUnitId: actorUnitId,
    targetUnitIds: preview.targetUnitIds,
    payload: {
      actorUnitId,
      skillDefinitionId: skill.skillDefinitionId,
      chargeStartActionId: charge.startedActionId,
      releaseActionId: actionId,
      targetSelections: preview.selections,
    },
    // `06_戦闘状態遷移.md`「チャージ効果発動」: `ChargeReleased`はトリガー
    // (#1)を示すだけで、チャージ状態を終了する状態差分(#4)は効果解決後に発行する
    // `ChargeReleaseCompleted`/`ChargeReleaseInterrupted`(#5)が所有する
    // （下記`chargeClosingStateDelta`）。
  });
  // `ChargeReleased`はEffectSequence解決開始のトリガーで
  // あり、`chargeRelease.counterUpdates`のtriggerにもなり得る
  // （`08_ドメインイベント.md`「ChargeReleased」）。`applyEffectActionGroups`
  // （実効果解決）より前に`passiveRuntime.onFactEvent`へ渡し、`beginEffectSequenceResolution`
  // で登録済みのEFFECT_SEQUENCEスコープcounterUpdatesとPS/Memory候補の両方へ
  // 届けるとともに、`working`を最新化する。
  working = passiveRuntime.onFactEvent(chargeReleased, working).units;

  // R-ATM-02 #1（チャージ解放行）: 使用前と解放の両方の連鎖を終えた盤面で対象を本確定する。
  // 連鎖で使用者が戦闘不能になっていれば、対象を確定せず（抽選もステルス消費もせず）に中断する。
  const actorBeforeTargeting = requireUnit(working, actorUnitId);
  let targetUnitIds = preview.targetUnitIds;
  let prepared:
    | { readonly plan: EffectSequencePlan; readonly lastEventId: DomainEventId }
    | undefined;
  if (!isDefeated(actorBeforeTargeting)) {
    const plan = resolveChargeReleaseOrder(
      skill,
      actorBeforeTargeting,
      working,
      definitions.effectActions,
      definitions.unitDefinitions,
      random,
    );
    targetUnitIds = plan.targetUnitIds;
    const targetSelection = confirmTargetSelection(
      eventContext,
      {
        owner: { skillDefinitionId: skill.skillDefinitionId },
        envelope: { sourceUnitId: actorUnitId },
      },
      working,
      initialTargetConfirmation(plan),
      definitions.effectActions,
      chargeReleased.eventId,
    );
    working = targetSelection.units;

    // R-ATM-03: 前段フェーズの最後に攻撃前観測を行う。
    const observation = emitPreAttackObservations(
      {
        recorder,
        turnNumber,
        cycleNumber,
        actionId,
        skillUseId,
        resolutionScopeId: actionScope,
        rootEventId,
        skillDefinitionId: skill.skillDefinitionId,
        skillType: skill.skillType,
        attackerUnitId: actorUnitId,
      },
      collectPreAttackObservations(
        releaseSteps,
        plan.resolvedBindings,
        requireUnit(working, actorUnitId),
        working,
        definitions.effectActions,
      ),
      working,
      actorUnitId,
      // R-FUP-01 #2: チャージ解放の攻撃にも追撃ライダーが相乗りするため、その型を含める。
      definitions.effectActions,
      targetSelection.lastEventId,
      (events, unitsForChain) =>
        passiveRuntime.onPreAttackObservations(events, unitsForChain, events[0]!.eventId).units,
    );
    working = observation.units;
    if (!observation.interrupted) {
      prepared = { plan, lastEventId: observation.lastEventId };
    }
  }

  // R-ATM-02 #2: ここから効果処理フェーズ（AS/EX経路と同じ規約）。候補の発動は
  // `ChargeReleaseCompleted`/`ChargeReleaseInterrupted`発行後の後段フェーズまで保留する。
  passiveRuntime.beginEffectProcessingPhase();
  // R-ATM-03 #5: 前段の連鎖で使用者が戦闘不能になったなら効果処理フェーズへ進まない。
  const effectResult =
    prepared === undefined
      ? {
          units: working,
          outcome: {
            status: "INTERRUPTED" as const,
            reason: "ACTOR_DEFEATED" as const,
            resolvedEffectCount: 0,
            unresolvedEffectCount: 0,
          },
        }
      : applyEffectActionGroups(prepared.plan, working, {
          definitions,
          actorUnitId,
          random,
          recorder,
          turnNumber,
          cycleNumber,
          actionId,
          skillUseId,
          actionScope,
          rootEventId,
          parentEventId: prepared.lastEventId,
          skillDefinitionId: skill.skillDefinitionId,
          onFactEventForPassiveChain: (event, unitsForChain) =>
            passiveRuntime.onFactEvent(event, unitsForChain).units,
          // R-FUP-01 #2〜#3: 解放の攻撃もAS/EXと同じく追撃ライダーを捕捉し、DAMAGE区間の
          // 終わりで追撃を解決する（解放直前に発動した追撃系PSのバフが解放攻撃へ乗る）。
          followUpAttackCapture: emptyFollowUpAttackCapture(),
          // R-SKL-08: `action-skill-use-resolver.ts`と
          // 同じ理由で、この行動専用の`passiveRuntime`が持つregistryをチャージ解放
          // 自身のEffectSequenceにも使い回す。
          damageResults: passiveRuntime.damageResultsRegistry,
          // R-TEX-02: 戦術演習だけが持つ演習状態をDAMAGE経路へ運ぶ。
          ...(exercise !== undefined ? { exercise } : {}),
        });
  // R-TEX-06 #5: 効果処理フェーズ末尾で保留ブレイクを解決する（`EffectSequence`
  // スコープの`RuntimeCounterReset`より前・完了イベントの発行前）。R-FUP-01の追撃は
  // `applyEffectActionGroups`の内側（DAMAGE区間の終わり）で解決済みである。
  // R-TEX-06 #7: 中断でも解決する。
  // 解決後の`units`は`passiveRuntime`側へ同期されるため、直下の
  // `finalizeEffectSequenceResolution`の戻り値が引き継ぐ。
  passiveRuntime.resolveDeferredBreak(
    skillUseId,
    recorder.getEvents().at(-1)?.eventId ?? chargeReleased.eventId,
  );

  // EFF-006/Issue #212: `applyEffectActionGroups`の戻り値は
  // `onFactEventForPassiveChain`経由で既に`passiveRuntime`（`this.units`）へ
  // 同期済みのため、そのまま`finalizeEffectSequenceResolution`（`this.units`を
  // 参照する）を呼べる。`resolveSkillUse`と同様、このEffectSequence自身の
  // 解決が完了した時点で直ちにそのcounterを破棄する。
  working = passiveRuntime.finalizeEffectSequenceResolution(skillUseId);

  // `timeLimit.countGrantSkillUse`／`countTriggerSkillUse`: 解放というスキル使用で付与した
  // 「このスキル中のみ」の効果と、解放の攻撃前観測を契機に付与された「その攻撃だけ」の
  // 効果を、AS/EX経路と同じく効果処理の末尾・完了イベントの前で消す。中断でも行う。
  working = endGrantingSkillUseDurations(
    eventContext,
    working,
    skillUseId,
    definitions.effectActions,
    recorder.getEvents().at(-1)?.eventId ?? chargeReleased.eventId,
  ).units;

  // `06_戦闘状態遷移.md`「チャージ効果発動」#4: チャージ状態を終了するのは効果解決
  // （とPS解決、M6）の後（M6でPS解決が入った時に所有者のPSが「チャージ中ではない」と
  // 誤判定するのを防ぐ）。
  //
  // ただし解放中もactorはチャージを保持したままなので、この間のPS連鎖などでactorへ
  // STUNが成立すると`cancelChargeOnStun`（R-STS-02/R-SKL-05）が既に
  // `ChargeCancelled`とcharge削除の`StateDelta`を発行している。charge削除の所有者は
  // 必ず1件でなければならない — 二重に発行すると、2件目の`before`が実状態
  // （既に`undefined`）と食い違い、独立Reducerの再生が落ちる。
  const chargeStillHeld = working.find((u) => u.battleUnitId === actorUnitId)?.charge !== undefined;
  if (chargeStillHeld) {
    working = working.map((u) => {
      if (u.battleUnitId !== actorUnitId) {
        return u;
      }
      const { charge: _charge, ...withoutCharge } = u;
      return withoutCharge;
    });
  }

  // 「チャージ効果発動」#5: 解放が終わったことを表すFACTイベント。AS/EX経路の
  // `SkillUseCompleted`/`SkillUseInterrupted`に相当する — チャージ経路は
  // `SkillUseCompleted`を発行しないため、これが無いと
  // 「自身がアクティブスキルで攻撃した後に発動」を表すtriggerが
  // `resolution.kind: CHARGE` のスキルからは一度も成立しない（`SKL_SIENA_OFFSTAGE_PS2`）。
  //
  // 発行位置が #1（`ChargeReleased`）でも #2〜#3の途中でもなく**#4の後**なのは、
  // 前2者ではどちらもPSが連鎖できないか、連鎖しても意味が変わるためである:
  // - #1で発行すると、PSが付ける与ダメージバフが解放攻撃自身へ乗ってしまう
  //   （原文の「攻撃した後」に反する）。
  // - #2〜#3の間はまだチャージ状態が残っており、`passive-trigger-matcher.ts` が
  //   「チャージ中は自身のパッシブスキルが使用できない」（R-SKL-05）として保持者の
  //   PSを候補から外すため、一度も発動しない。
  //
  // チャージ終了の状態差分はこのイベント自身が所有する。`ActionCompleting`（さらに
  // 後続）へ持たせると、公開差分を順に当て直す独立Reducerではこの時点でまだ
  // チャージ中に見え、「チャージ状態終了後に発行する」という契約と食い違う。
  // 解放中のSTUNで`ChargeCancelled`が既に削除を所有している場合は付けない（上記）。
  const chargeClosingStateDelta: StateDelta | undefined = chargeStillHeld
    ? {
        units: {
          [actorUnitId]: {
            charge: {
              before: {
                skillDefinitionId: skill.skillDefinitionId,
                startedActionId: charge.startedActionId,
              },
              after: undefined,
            },
          },
        },
      }
    : undefined;

  // Issue #217設計方針B（`action-skill-use-resolver.ts`と同じ）: 完了と中断の選択は
  // `outcome.status`（実際に解決が最後まで進んだか、使用者戦闘不能で打ち切ったか
  // という事実）だけから決める。無条件に完了イベントを出すと、中断された解放を
  // 契機に「攻撃した後」のPSが候補化されてしまう。
  const chargeReleaseFinished =
    effectResult.outcome.status === "INTERRUPTED"
      ? recorder.record({
          eventType: "ChargeReleaseInterrupted",
          category: "FACT",
          turnNumber,
          cycleNumber,
          actionId,
          skillUseId,
          resolutionScopeId: actionScope,
          parentEventId: chargeReleased.eventId,
          rootEventId,
          sourceUnitId: actorUnitId,
          targetUnitIds,
          ...(chargeClosingStateDelta === undefined ? {} : { stateDelta: chargeClosingStateDelta }),
          payload: {
            actorUnitId,
            skillDefinitionId: skill.skillDefinitionId,
            chargeStartActionId: charge.startedActionId,
            releaseActionId: actionId,
            reason: effectResult.outcome.reason,
            resolvedEffectCount: effectResult.outcome.resolvedEffectCount,
            unresolvedEffectCount: effectResult.outcome.unresolvedEffectCount,
          },
        })
      : recorder.record({
          eventType: "ChargeReleaseCompleted",
          category: "FACT",
          turnNumber,
          cycleNumber,
          actionId,
          skillUseId,
          resolutionScopeId: actionScope,
          parentEventId: chargeReleased.eventId,
          rootEventId,
          sourceUnitId: actorUnitId,
          targetUnitIds,
          ...(chargeClosingStateDelta === undefined ? {} : { stateDelta: chargeClosingStateDelta }),
          payload: {
            actorUnitId,
            skillDefinitionId: skill.skillDefinitionId,
            skillType: skill.skillType,
            chargeStartActionId: charge.startedActionId,
            releaseActionId: actionId,
            resolvedStepCount:
              skill.resolution.kind === "CHARGE" ? skill.resolution.chargeRelease.steps.length : 0,
            targetUnitIds,
          },
        });
  // R-ATM-02 #3: 完了イベント自身の候補も保留キューの末尾へ積んだうえで、保留分を
  // 発生順に発動させてから最後に解決する。
  working = passiveRuntime.onFactEvent(chargeReleaseFinished, working).units;
  working = passiveRuntime.drainEffectProcessingPhase(chargeReleaseFinished.eventId, working).units;

  // チャージ終了の状態差分は完了イベントが所有済みのため、行動完了側へは渡さない。
  return completeAction(started, chargeReleaseFinished.eventId, working);
}
