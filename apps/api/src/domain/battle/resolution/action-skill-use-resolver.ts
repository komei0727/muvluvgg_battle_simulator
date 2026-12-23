import { withExerciseResolution } from "../effects/break-resolution-service.js";
import {
  composeResourceGainRate,
  consumeAp,
  consumeExGaugeFully,
  finalizeAction,
  increaseExGauge,
  recordExtraGaugeOverflowDiscardedIfAny,
  recordResourceChangeIfAny,
  requireUnit,
  type ActionResolutionResult,
} from "./action-resolution-shared.js";
import { recordActionCompletion, recordCooldownStart } from "./action-completion.js";
import {
  completeActionIfActorDefeatedAtStart,
  fireContinuousHealsOnActionStart,
} from "./continuous-heal-service.js";
import { applyEffectActionGroups } from "./effect-action-group-resolver.js";
import { emptyFollowUpAttackCapture } from "../combat/damage-application-service.js";
import { PassiveActivationRuntime } from "./passive-activation-service.js";
import type { ReservedActionKind } from "../action/action-queue.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import type { ExerciseRuntime } from "../model/exercise-runtime.js";
import {
  collectPreAttackObservations,
  previewSkillTargetUnitIds,
  resolveSkillOrder,
  type EffectSequencePlan,
} from "../skill/skill-resolution-service.js";
import { emitPreAttackObservations } from "./pre-attack-observation-service.js";
import { evaluateActivationCondition } from "./activation-condition-evaluator.js";
import { isActivationConditionMet } from "../action/action-selection-policy.js";
import {
  decrementSkillUseEffectDurations,
  reapplySkillUseDurationDecrement,
} from "../model/applied-effect-duration.js";
import {
  emitEffectDurationReducedEvents,
  endGrantingSkillUseDurations,
  expireEffects,
  expireEffectsSteps,
  type ExpirationSeed,
} from "../effects/duration-expiry-service.js";
import type {
  ActionId,
  DomainEventId,
  EffectInstanceId,
  ResolutionScopeId,
  SkillUseId,
} from "../../shared/event-ids.js";
import type { EventRecorder } from "../events/event-recorder.js";
import type { TargetBindingDefinition } from "../../catalog/definitions/effect-sequence.js";
import { sequenceContainsAttack } from "../../catalog/definitions/attack-sequence.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { RandomSource } from "../../ports/random-source.js";
import { isDefeated, type BattleUnit } from "../model/battle-unit.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { DepletedAbsorberReason } from "../combat/damage-application-service.js";

/**
 * `08_ドメインイベント.md`「TargetsSelected」payload: targetBindingごとの解決対象。
 * 実際に効果を解決する`plan`の束縛をそのまま写す — 対象を計算し直すと、抽選
 * （R-TGT-11）・混乱の陣営反転（R-CFS-01）・ステルス消費（R-TGT-08）の結果が
 * 実際の対象と食い違いうる。
 */
export function bindingSelectionsOf(
  targetBindings: readonly TargetBindingDefinition[],
  resolvedBindings: EffectSequencePlan["resolvedBindings"],
): readonly { targetBindingId: string; selectedTargetUnitIds: readonly BattleUnitId[] }[] {
  // R-SKL-01: 遅れて評価するbindingは開始時点では選択が確定していないため載せない。
  return targetBindings
    .filter((binding) => binding.evaluation !== "ON_FIRST_REFERENCE")
    .map((binding) => ({
      targetBindingId: binding.targetBindingId,
      selectedTargetUnitIds: (resolvedBindings.get(binding.targetBindingId)?.units ?? []).map(
        (unit) => unit.battleUnitId,
      ),
    }));
}

/**
 * `06_戦闘状態遷移.md` のRESOURCE_CONSUMING〜COMPLETINGのうちAS/EXが共有する
 * 手順（`EX` はASと同じイベント・効果解決手順を使用し、APを消費せず開始時に
 * EXゲージを全量消費する点だけが異なる）。DAMAGE以外のEffectActionKindの解決は
 * 対象外（M6/M7）。
 */
export function resolveSkillUse(
  actor: BattleUnit,
  skill: SkillDefinition,
  effectiveActionType: "AS" | "EX",
  reservedActionType: ReservedActionKind,
  units: readonly BattleUnit[],
  definitions: BattleDefinitions,
  random: RandomSource,
  recorder: EventRecorder,
  turnNumber: number,
  cycleNumber: number,
  actionId: ActionId,
  actionScope: ResolutionScopeId,
  exercise?: ExerciseRuntime,
): ActionResolutionResult {
  const actorUnitId = actor.battleUnitId;
  // R-ACT-03: ASは消費APと同量、EXは増加なし。
  let working =
    effectiveActionType === "EX"
      ? consumeExGaugeFully(units, actorUnitId)
      : consumeAp(units, actorUnitId, skill.cost.amount);
  const actorAfterCost = requireUnit(working, actorUnitId);

  const exGain =
    effectiveActionType === "AS"
      ? increaseExGauge(
          working,
          actorUnitId,
          skill.cost.amount,
          composeResourceGainRate(actorAfterCost, "EX_GAUGE", "AS", definitions.effectActions),
        )
      : undefined;
  if (exGain !== undefined) {
    working = exGain.units;
  }
  const actorAfterExGain = requireUnit(working, actorUnitId);

  const actionStarted = recorder.record({
    eventType: "ActionStarted",
    category: "FACT",
    turnNumber,
    cycleNumber,
    actionId,
    resolutionScopeId: actionScope,
    sourceUnitId: actorUnitId,
    payload: {
      actorUnitId,
      reservedActionType,
      effectiveActionType,
      apBefore: actor.currentAp,
      apAfter: actorAfterCost.currentAp,
      exBefore: actor.currentExtraGauge,
      exAfter: actorAfterExGain.currentExtraGauge,
    },
  });

  // Issue #34 (R-PS-07): PS発動済み集合を1解決スコープ（=1行動）ごとに破棄する
  // ため、`PassiveActivationRuntime`もこの行動専用に1つだけ生成する。
  const passiveRuntime = new PassiveActivationRuntime(
    {
      definitions,
      random,
      recorder,
      turnNumber,
      cycleNumber,
      resolutionScopeId: actionScope,
      rootEventId: actionStarted.eventId,
      actionId,
      ...(exercise !== undefined ? { exercise } : {}),
    },
    working,
  );

  const resourceChangeContext = {
    recorder,
    turnNumber,
    cycleNumber,
    actionId,
    resolutionScopeId: actionScope,
    rootEventId: actionStarted.eventId,
  };
  // R-ACT-04: 消費を先に適用し、その後に増加を適用する（両方とも変化量0では発行しない）。
  let lastEventId =
    effectiveActionType === "EX"
      ? recordResourceChangeIfAny(
          resourceChangeContext,
          actorUnitId,
          "EX_GAUGE",
          actor.currentExtraGauge,
          actorAfterCost.currentExtraGauge,
          actorAfterCost.currentExtraGauge - actor.currentExtraGauge,
          "SKILL_COST",
          actionStarted.eventId,
          actionStarted.eventId,
        )
      : recordResourceChangeIfAny(
          resourceChangeContext,
          actorUnitId,
          "AP",
          actor.currentAp,
          actorAfterCost.currentAp,
          actorAfterCost.currentAp - actor.currentAp,
          "SKILL_COST",
          actionStarted.eventId,
          actionStarted.eventId,
        );
  if (exGain !== undefined) {
    lastEventId = recordResourceChangeIfAny(
      resourceChangeContext,
      actorUnitId,
      "EX_GAUGE",
      exGain.before,
      exGain.after,
      exGain.baseDelta,
      "EX_GAIN",
      lastEventId,
      actionStarted.eventId,
    );
    lastEventId = recordExtraGaugeOverflowDiscardedIfAny(
      resourceChangeContext,
      actorUnitId,
      exGain.baseDelta,
      exGain.requestedAmount,
      exGain.after - exGain.before,
      exGain.discardedAmount,
      lastEventId,
    );
  }

  // R-HEAL-03（M7-005、Issue #184）: 保持者自身の`ActionStarted`を契機とする
  // 継続回復を、スキル本体の解決（対象選択・EffectSequence）より前に発火させる。
  const continuousHeal = fireContinuousHealsOnActionStart(
    working,
    actorUnitId,
    {
      ...resourceChangeContext,
      effectActions: definitions.effectActions,
      // R-TEX-02 #5: 継続回復が敵HPを戻した分をスコアから減算する。
      ...(exercise !== undefined ? { exercise } : {}),
      // R-DOT-01（DMG-008、Issue #189）: 同じ走査で解決する継続ダメージ。
      // 固定継続ダメージがシールドを枯渇させた場合の失効（R-SHD-01第3項）は、
      // `effect-action-group-resolver.ts`のヒット処理とまったく同じ
      // `expireEffectsSteps`経由で行う（R-EFF-09カスケードとCombatStat再計算を共有する）。
      continuousDamage: {
        effectActions: definitions.effectActions,
        // R-TEX-02 #3: 継続ダメージも敵HPへ向かう分をスコアへ計上する。
        // R-TEX-03 #5: 継続ダメージで到達したブレイクの候補は復活の後に発動させる。
        ...(exercise !== undefined
          ? { exercise, passiveActivationDeferral: passiveRuntime.activationDeferralForBreak() }
          : {}),
        expireDepletedAbsorbers: (
          targetUnitId: BattleUnitId,
          depletedEffectInstanceIds: readonly EffectInstanceId[],
          expiryReason: DepletedAbsorberReason,
          unitsForExpiry: readonly BattleUnit[],
          expiryParentEventId: DomainEventId,
        ) =>
          expireEffectsSteps(
            withExerciseResolution(
              {
                recorder,
                turnNumber,
                cycleNumber,
                actionId,
                resolutionScopeId: actionScope,
                rootEventId: actionStarted.eventId,
              },
              exercise,
              definitions.effectActions,
            ),
            unitsForExpiry,
            depletedEffectInstanceIds.map((effectInstanceId) => ({
              battleUnitId: targetUnitId,
              effectInstanceId,
              reason: expiryReason,
            })),
            definitions.effectActions,
            expiryParentEventId,
          ),
      },
    },
    lastEventId,
    (event, unitsForChain) => passiveRuntime.onFactEvent(event, unitsForChain).units,
  );
  working = continuousHeal.units;
  lastEventId = continuousHeal.lastEventId;

  // START_EVENT #4（`06_戦闘状態遷移.md`）: 継続回復と
  // その`HealApplied`起点のPS連鎖で行動者が戦闘不能になった場合、本体を実行せず
  // `COMPLETING`へ進む。
  const interrupted = completeActionIfActorDefeatedAtStart(
    working,
    actorUnitId,
    recorder,
    {
      actionId,
      resolutionScopeId: actionScope,
      rootEventId: actionStarted.eventId,
      turnNumber,
      cycleNumber,
      actorUnitId,
      effectActions: definitions.effectActions,
      exercise,
      onFactEventForPassiveChain: (
        event: BattleDomainEvent,
        unitsForChain: readonly BattleUnit[],
      ) => passiveRuntime.onFactEvent(event, unitsForChain).units,
    },
    effectiveActionType,
    continuousHeal.lastEventId,
    actionScope,
    actionStarted.eventId,
    (completedEventId) => passiveRuntime.finalizeResolutionScope(completedEventId).units,
  );
  if (interrupted !== undefined) {
    return interrupted;
  }

  // R-ATM-02 #1: `SkillUseStarting` には副作用なしで求めた予備対象を載せる。対象の確定
  // （`TargetsSelected`）はスキル使用前のPSと発動条件の再確認を経た後に行う — 先に確定すると、
  // 開始前PSが変えた盤面（全回復した味方など）を効果の対象が反映せず、中断したスキルでも
  // 抽選の乱数やStealthを消費してしまう。
  const preliminaryTargetUnitIds = previewSkillTargetUnitIds(
    skill,
    requireUnit(working, actorUnitId),
    working,
    definitions.effectActions,
    definitions.unitDefinitions,
  );

  const skillUseId = recorder.nextSkillUseId();
  // EFF-006/Issue #212: この解決（`skillUseId`）が宣言するEffectSequence
  // 自身のcounterUpdates（あれば）を、実際のEffectSequence解決前に登録する
  // （`SkillUseStarting`/`SkillUseStarted`のPS即時連鎖からも対象にできる
  // ようにする）。
  passiveRuntime.beginEffectSequenceResolution(
    skillUseId,
    actorUnitId,
    skill.skillDefinitionId,
    skill.resolution.counterUpdates ?? [],
  );

  // `previewSkillTargetUnitIds`がkind==="IMMEDIATE"を検証済み。CHARGEのスキルは
  // `resolveChargeStart`へ振り分けられる（チャージ開始は`SkillUseStarting`を発行せず、
  // 解放側の`resolveChargeRelease`が発行する）。
  const isAttack = sequenceContainsAttack(
    skill.resolution.kind === "IMMEDIATE" ? skill.resolution.steps : [],
    definitions.effectActions,
  );
  const skillUseStarting = recorder.record({
    eventType: "SkillUseStarting",
    category: "TIMING",
    turnNumber,
    cycleNumber,
    actionId,
    skillUseId,
    resolutionScopeId: actionScope,
    parentEventId: lastEventId,
    rootEventId: actionStarted.eventId,
    sourceUnitId: actorUnitId,
    targetUnitIds: preliminaryTargetUnitIds,
    payload: {
      skillDefinitionId: skill.skillDefinitionId,
      skillType: skill.skillType,
      isAttack,
      actorUnitId,
      targetUnitIds: preliminaryTargetUnitIds,
      costResource: skill.cost.resource,
      costAmount: skill.cost.amount,
    },
  });
  working = passiveRuntime.onFactEvent(skillUseStarting, working).units;

  // EXECUTING #3（`06_戦闘状態遷移.md`）: スキル使用前のPS連鎖の後、使用者の生存と発動条件を
  // 確認し直し、崩れていれば対象を確定する前に中断する（クールタイム・抽選・`SkillUseStarted`
  // は起きない）。発動条件は選択後の行動開始時処理（継続ダメージ・ブレイク復活を含む）も
  // 反映した盤面で見る — 選択時点の判定だけで進めると、封じたはずのスキルが本体まで実行される。
  const actorAfterPreSkillChain = requireUnit(working, actorUnitId);
  const preflightFailure: PreStartInterruptionReason | undefined = isDefeated(
    actorAfterPreSkillChain,
  )
    ? "ACTOR_DEFEATED"
    : !isActivationConditionMet(
          skill,
          actorAfterPreSkillChain,
          working,
          definitions.unitDefinitions,
          evaluateActivationCondition,
        )
      ? "ACTIVATION_CONDITION_UNMET"
      : undefined;
  if (preflightFailure !== undefined) {
    return interruptBeforeSkillUseStarted(
      {
        actorUnitId,
        skill,
        effectiveActionType,
        recorder,
        turnNumber,
        cycleNumber,
        actionId,
        skillUseId,
        actionScope,
        rootEventId: actionStarted.eventId,
        definitions,
        exercise,
        targetUnitIds: preliminaryTargetUnitIds,
        reason: preflightFailure,
      },
      passiveRuntime,
      recorder.getEvents().at(-1)?.eventId ?? skillUseStarting.eventId,
    );
  }

  // 対象の確定（R-SKL-01 #1）は再確認を通過した最新の盤面で行う。`TargetsSelected` の
  // payloadは実際に効果を解決する`plan`の束縛をそのまま写す。
  const actorBeforeTargeting = requireUnit(working, actorUnitId);
  const plan = resolveSkillOrder(
    skill,
    actorBeforeTargeting,
    working,
    definitions.effectActions,
    undefined,
    definitions.unitDefinitions,
    random,
  );
  const targetUnitIds = plan.targetUnitIds;
  const targetsSelected = recorder.record({
    eventType: "TargetsSelected",
    category: "FACT",
    turnNumber,
    cycleNumber,
    actionId,
    skillUseId,
    resolutionScopeId: actionScope,
    parentEventId: skillUseStarting.eventId,
    rootEventId: actionStarted.eventId,
    sourceUnitId: actorUnitId,
    targetUnitIds,
    payload: {
      skillDefinitionId: skill.skillDefinitionId,
      bindings:
        skill.resolution.kind === "IMMEDIATE"
          ? bindingSelectionsOf(skill.resolution.targetBindings, plan.resolvedBindings)
          : [],
    },
  });

  // R-SKL-04 #4: 使用したスキルへクールタイムを設定し、現在の行動IDを設定
  // スコープとして記録する（SkillUseStarting発行後、SkillUseStarted発行前）。
  // Issue #143: `SkillUseStarting`のPS解決（あれば）で`working`が変化しうる
  // ため、クールタイムはその後の最新状態（`actorBeforeCooldown`）へ重ねる
  // （`actorAfterExGain`という古いスナップショットへ戻して上書きしない）。
  const actorBeforeCooldown = requireUnit(working, actorUnitId);
  const cooldownResult = recordCooldownStart(
    recorder,
    { actionId, turnNumber, cycleNumber, resolutionScopeId: actionScope, actorUnitId },
    actorBeforeCooldown.cooldowns,
    skill,
    targetsSelected.eventId,
    actionStarted.eventId,
  );
  const actorWithCooldown = { ...actorBeforeCooldown, cooldowns: cooldownResult.cooldowns };
  working = working.map((u) => (u.battleUnitId === actorUnitId ? actorWithCooldown : u));

  const skillUseStarted = recorder.record({
    eventType: "SkillUseStarted",
    category: "FACT",
    turnNumber,
    cycleNumber,
    actionId,
    skillUseId,
    resolutionScopeId: actionScope,
    parentEventId: cooldownResult.lastEventId,
    rootEventId: actionStarted.eventId,
    sourceUnitId: actorUnitId,
    targetUnitIds,
    payload: {
      skillDefinitionId: skill.skillDefinitionId,
      costResource: skill.cost.resource,
      costAmount: skill.cost.amount,
    },
  });
  working = passiveRuntime.onFactEvent(skillUseStarted, working).units;

  // R-ATM-03: 前段フェーズの最後に攻撃前観測を行う（対象束縛の解決後・効果処理
  // フェーズの開始前）。`beginEffectProcessingPhase`より前のため、この観測の
  // PS/Memory候補は保留されず直ちに解決する（R-ATM-02 #1の表、AS/EX行）。
  const observation = emitPreAttackObservations(
    {
      recorder,
      turnNumber,
      cycleNumber,
      actionId,
      skillUseId,
      resolutionScopeId: actionScope,
      rootEventId: actionStarted.eventId,
      skillDefinitionId: skill.skillDefinitionId,
      skillType: skill.skillType,
      attackerUnitId: actorUnitId,
    },
    collectPreAttackObservations(
      skill.resolution.kind === "IMMEDIATE" ? skill.resolution.steps : [],
      plan.resolvedBindings,
      actorBeforeTargeting,
      working,
      definitions.effectActions,
    ),
    working,
    actorUnitId,
    definitions.effectActions,
    skillUseStarted.eventId,
    (events, unitsForChain) =>
      passiveRuntime.onPreAttackObservations(events, unitsForChain, events[0]!.eventId).units,
  );
  working = observation.units;

  // R-FUP-01（Issue #474）: 追撃（攻撃ライダー）の捕捉はAS/EXスキル使用（とチャージ解放）だけが行う。
  // このスキル使用の全DAMAGE EffectActionを横断して、命中判定へ到達した時点の
  // ライダー・攻撃対象・命中/会心を蓄積し、DAMAGE区間の終わりに1回だけ追撃を解決する。
  const followUpAttackCapture = emptyFollowUpAttackCapture();
  const groupContext = {
    definitions,
    actorUnitId,
    random,
    recorder,
    turnNumber,
    cycleNumber,
    actionId,
    skillUseId,
    actionScope,
    rootEventId: actionStarted.eventId,
    // 効果処理フェーズは前段フェーズの続きであり、その終端は最後の攻撃前観測
    // （R-ATM-03）になる。観測が1件も無ければ`SkillUseStarted`のままである。
    parentEventId: observation.lastEventId,
    skillDefinitionId: skill.skillDefinitionId,
    onFactEventForPassiveChain: (
      event: BattleDomainEvent,
      units: readonly BattleUnit[],
    ): readonly BattleUnit[] => passiveRuntime.onFactEvent(event, units).units,
    // R-SKL-08: `passiveRuntime`はこの行動専用に
    // 1つだけ生成されており（上のコメント参照）、その`damageResultsRegistry`を
    // このAS/EX自身のEffectSequenceにも使い回すことで、この行動内で発生した
    // DAMAGE結果をPS連鎖（カウンター等）からも同じ解決スコープ内として参照できる。
    damageResults: passiveRuntime.damageResultsRegistry,
    followUpAttackCapture,
    // R-TEX-02: 戦術演習だけが持つ演習状態をDAMAGE経路へ運ぶ。
    ...(exercise !== undefined ? { exercise } : {}),
  };
  // R-ATM-02 #2: ここから効果処理フェーズ。`onFactEventForPassiveChain`経由で
  // 届くFACTイベントは状態保守だけを即時に確定させ、PS/Memory候補の発動は
  // 完了イベント（`SkillUseCompleted`/`SkillUseInterrupted`）発行後の後段フェーズ
  // まで保留する（R-ATM-01）。追撃（R-FUP-01）も効果処理フェーズの内側として扱う。
  passiveRuntime.beginEffectProcessingPhase();
  // R-ATM-03 #5: 攻撃前観測の候補解決で使用者が戦闘不能になった場合は効果処理
  // フェーズへ進まない。どのACTIONも未開始のため`unresolvedEffectCount: 0`の中断に
  // なる（Q-SKL-03）。保留キューは空でも後段フェーズの排出は下で必ず行う。
  const effectResult = observation.interrupted
    ? {
        units: working,
        outcome: {
          status: "INTERRUPTED" as const,
          reason: "ACTOR_DEFEATED" as const,
          resolvedEffectCount: 0,
          unresolvedEffectCount: 0,
        },
      }
    : applyEffectActionGroups(plan, working, groupContext);
  working = passiveRuntime.currentUnits;

  // R-FUP-01 #3: 追撃は`applyEffectActionGroups`がDAMAGE区間の終わりで解決する。追撃中に
  // 使用者が戦闘不能になった場合は`effectResult.outcome`が`INTERRUPTED`（未解決0）になる。

  // R-TEX-06 #5: 効果処理フェーズ末尾の順序は「全stepの解決（追撃を含む） → 保留ブレイクの
  // 解決 → `EffectSequence`スコープの`RuntimeCounterReset` → 完了イベントの発行」。
  // 全stepの後にするのは、追撃ヒットでHPが0へ到達した場合もその効果処理の保留として
  // 1回にまとめるためであり、counter破棄より前にするのは、ブレイク解決が発行する
  // イベントも当該EffectSequenceのcounter更新対象になり得るためである。
  // R-TEX-06 #7: 中断したスキル使用でも解決する。解決後の`units`は`passiveRuntime`側へ
  // 同期されるため、直下の`finalizeEffectSequenceResolution`の戻り値が引き継ぐ。
  passiveRuntime.resolveDeferredBreak(
    skillUseId,
    recorder.getEvents().at(-1)?.eventId ?? skillUseStarted.eventId,
    working,
  );

  // EFF-006/Issue #212: `working`は`onFactEventForPassiveChain`経由で既に
  // `passiveRuntime`（`this.units`）へ同期済みのため、そのまま
  // `finalizeEffectSequenceResolution`（`this.units`を参照する）を呼べる。
  // このEffectSequence自身の解決が完了した時点（中断でも正常終了でも）で、
  // そのcounterを直ちに破棄する（`SkillUseCompleted`/`SkillUseInterrupted`
  // 発行より前 — この解決自身のcounterであり、行動全体の`resolutionScopeId`
  // 単位で破棄する`finalizeResolutionScope`とは異なるscope）。
  working = passiveRuntime.finalizeEffectSequenceResolution(skillUseId);

  // `timeLimit.countGrantSkillUse`: 「このスキル中のみ」の補正は効果処理の末尾で消す。
  // 完了イベントより前に置くのは、完了を契機にする後段フェーズのPS（保留分を含む）へ
  // 補正を持ち越さないため。中断で打ち切った使用もスキルの終了として扱う。
  const grantScopeEnd = endGrantingSkillUseDurations(
    withExerciseResolution(
      {
        recorder,
        turnNumber,
        cycleNumber,
        actionId,
        skillUseId,
        resolutionScopeId: actionScope,
        rootEventId: actionStarted.eventId,
        onFactEventForPassiveChain: (event, unitsForChain) =>
          passiveRuntime.onFactEvent(event, unitsForChain).units,
      },
      exercise,
      definitions.effectActions,
    ),
    working,
    skillUseId,
    definitions.effectActions,
    recorder.getEvents().at(-1)?.eventId ?? skillUseStarted.eventId,
  );
  working = grantScopeEnd.units;

  // Issue #217設計方針B: `SkillUseInterrupted`/`SkillUseCompleted`の選択は
  // `effectResult.outcome.status`（実際に解決が最後まで進んだか、使用者戦闘
  // 不能で打ち切ったかという事実）だけから決める。`unresolvedEffectCount`の
  // 値からは決して導出しない（`INTERRUPTED`かつ`unresolvedEffectCount: 0`も
  // 正当な結果として扱う）。R-FUP-01: 追撃の解決中に使用者が戦闘不能になった場合も
  // DAMAGE区間の終わりで`INTERRUPTED`（追撃はヒット列に属さないため未解決0）になり、
  // `SkillUseInterrupted`を発行する — 完了契機PSや`SKILL_USE`単位期間減算を誤って
  // 走らせないためである。
  const skillUseCompleted =
    effectResult.outcome.status === "INTERRUPTED"
      ? recorder.record({
          eventType: "SkillUseInterrupted",
          category: "FACT",
          turnNumber,
          cycleNumber,
          actionId,
          skillUseId,
          resolutionScopeId: actionScope,
          parentEventId: skillUseStarted.eventId,
          rootEventId: actionStarted.eventId,
          sourceUnitId: actorUnitId,
          targetUnitIds,
          payload: {
            actorUnitId,
            skillDefinitionId: skill.skillDefinitionId,
            reason: effectResult.outcome.reason,
            resolvedEffectCount: effectResult.outcome.resolvedEffectCount,
            unresolvedEffectCount: effectResult.outcome.unresolvedEffectCount,
          },
        })
      : recorder.record({
          eventType: "SkillUseCompleted",
          category: "FACT",
          turnNumber,
          cycleNumber,
          actionId,
          skillUseId,
          resolutionScopeId: actionScope,
          parentEventId: skillUseStarted.eventId,
          rootEventId: actionStarted.eventId,
          sourceUnitId: actorUnitId,
          targetUnitIds,
          payload: {
            skillDefinitionId: skill.skillDefinitionId,
            skillType: skill.skillType,
            isAttack,
            resolvedStepCount:
              skill.resolution.kind === "IMMEDIATE" ? skill.resolution.steps.length : 0,
            targetUnitIds,
          },
        });
  // TGT-004フェーズ3（Issue #167、08_ドメインイベント.md
  // 「イベント発行と処理」の順序契約）: 原因イベント（`SkillUseCompleted`）
  // 自身のPS/Memory候補は、他の子イベントより先に解決しなければならない
  // （直接の`RuntimeCounterChanged`だけは同じ発動機会へ入る）。そのため
  // `SKILL_USE`単位期間減算より先に、後段フェーズ（保留キュー →
  // `SkillUseCompleted`自身の候補）を完了させる。
  // ただし、この連鎖解決前のunitsスナップショット（`preCompletionChainWorking`）
  // から減算対象（`battleUnitId`+`effectInstanceId`のキーのみ）を決定する
  // ——`SkillUseCompleted`（sourceSelector: SELF等）に反応するPSがこのAS/EX
  // 自身とは別の`skillUseId`で新たな`SKILL_USE`期間効果を付与し得るため、
  // 連鎖解決後のunitsから対象を決定すると、そのPSが付与したばかりの効果
  // （`grantedSkillUseId`がこの外側の`skillUseId`と一致しない）まで
  // 「直前のAS/EX使用分」として誤って減算・即時失効させてしまう。
  // 中断された（`SkillUseInterrupted`）スキル使用
  // はこの減算契機に含めない（`decrementSkillUseEffectDurations`が明示する
  // 仕様固定）。
  const preCompletionChainWorking = working;
  // R-ATM-01: 完了イベント自身の候補も発行時に検出したうえで保留キューの末尾へ
  // 積む。続く`drainEffectProcessingPhase`が「保留候補（発生順）→ 完了イベント
  // 自身の候補」の順で発動させる（R-ATM-02 #3の後段フェーズ）。
  working = passiveRuntime.onFactEvent(skillUseCompleted, working).units;
  working = passiveRuntime.drainEffectProcessingPhase(skillUseCompleted.eventId, working).units;

  if (skillUseCompleted.eventType === "SkillUseCompleted") {
    const skillUseDurationTargets = decrementSkillUseEffectDurations(
      preCompletionChainWorking,
      actorUnitId,
      skillUseId,
    ).changes.map((change) => ({
      battleUnitId: change.battleUnitId,
      effectInstanceId: change.effectInstanceId,
    }));
    // 決定した対象は`reapplySkillUseDurationDecrement`
    // で連鎖解決後のunitsへ適用する——連鎖解決前のスナップショット値
    // （before/after）をそのまま使い回さず、連鎖解決後の現在値から
    // 都度再計算する。`SkillUseCompleted`自身のPS連鎖（上でdispatch済み）の
    // 中で、その子PS自身の`PassiveResolved`が同じ対象へ独立にSKILL_USE単位
    // 減算をかけている場合があるため（このAS/EXとPSはどちらも同じownerの
    // 「1回のスキル使用完了」であり、互いに独立してR-EFF-04と同じ規約で
    // 減算する）——古いスナップショット値をそのまま設定すると、子PSが既に
    // 適用した減算を上書きし、2回分の減算のうち1回を消してしまう。
    // 対象インスタンスが連鎖解決中に既に
    // 除去されていた場合は`reapplySkillUseDurationDecrement`が無視する。
    const skillUseDurationDecrement = reapplySkillUseDurationDecrement(
      working,
      skillUseDurationTargets,
    );
    if (skillUseDurationDecrement.changes.length > 0) {
      working = skillUseDurationDecrement.units;
      // 最初の`EffectDurationReduced`の親は、直前の
      // `skillUseCompleted`自身のPS連鎖解決で記録された最後のイベント（誘発
      // されたPSの`PassiveResolved`やその子イベント等）ではなく、この減算の
      // 直接の原因である`skillUseCompleted.eventId`自身にする——
      // `08_ドメインイベント.md`「現在処理中のイベントから直接発生したイベント
      // を子とする」契約と、PS自身の完了経路（`passive-activation-service.ts`が
      // `terminalEvent.eventId`を親に使う）との一貫性のため。
      const reducedEventsStart = recorder.getEvents().length;
      const skillUseDurationLastEventId = emitEffectDurationReducedEvents(
        {
          recorder,
          turnNumber,
          cycleNumber,
          actionId,
          skillUseId,
          resolutionScopeId: actionScope,
          rootEventId: actionStarted.eventId,
        },
        working,
        skillUseDurationDecrement.changes,
        skillUseCompleted.eventId,
      );
      for (const event of recorder.getEvents().slice(reducedEventsStart)) {
        working = passiveRuntime.onFactEvent(event, working).units;
      }

      const skillUseExpirySeeds: ExpirationSeed[] = skillUseDurationDecrement.changes
        .filter((change) => change.after === 0)
        .map((change) => ({
          battleUnitId: change.battleUnitId,
          effectInstanceId: change.effectInstanceId,
          reason: "TIME_LIMIT",
        }));
      if (skillUseExpirySeeds.length > 0) {
        // 通知は`expireEffects`が1インスタンスの失効ごとに行う
        // （R-EFF-09カスケードで巻き込まれた子効果・子Markerを含む）。
        const skillUseExpiry = expireEffects(
          withExerciseResolution(
            {
              recorder,
              turnNumber,
              cycleNumber,
              actionId,
              skillUseId,
              resolutionScopeId: actionScope,
              rootEventId: actionStarted.eventId,
              onFactEventForPassiveChain: (event, unitsForChain) =>
                passiveRuntime.onFactEvent(event, unitsForChain).units,
            },
            exercise,
            definitions.effectActions,
          ),
          working,
          skillUseExpirySeeds,
          definitions.effectActions,
          skillUseDurationLastEventId,
        );
        working = skillUseExpiry.units;
      }
    }
  }

  const completion = recordActionCompletion(
    recorder,
    {
      actionId,
      resolutionScopeId: actionScope,
      rootEventId: actionStarted.eventId,
      turnNumber,
      cycleNumber,
      actorUnitId,
      effectActions: definitions.effectActions,
      exercise,
      // `ActionCompleting`/Cooldown更新/`ActionCompleted`
      // 自身もこの行動専用の`passiveRuntime`へ接続し、それらを契機とする
      // counter更新・PS候補も（あれば）`finalizeResolutionScope`より前に
      // 解決されるようにする。
      onFactEventForPassiveChain: (event, unitsForChain) =>
        passiveRuntime.onFactEvent(event, unitsForChain).units,
    },
    effectiveActionType,
    skillUseCompleted.eventId,
    working,
  );

  return finalizeAction(passiveRuntime, completion, actionScope, actionStarted.eventId);
}

type PreStartInterruptionReason = "ACTOR_DEFEATED" | "ACTIVATION_CONDITION_UNMET";

interface PreStartInterruptionContext {
  readonly reason: PreStartInterruptionReason;
  readonly actorUnitId: BattleUnitId;
  readonly skill: SkillDefinition;
  readonly effectiveActionType: "AS" | "EX";
  readonly recorder: EventRecorder;
  readonly turnNumber: number;
  readonly cycleNumber: number;
  readonly actionId: ActionId;
  readonly skillUseId: SkillUseId;
  readonly actionScope: ResolutionScopeId;
  readonly rootEventId: DomainEventId;
  readonly definitions: BattleDefinitions;
  readonly exercise: ExerciseRuntime | undefined;
  readonly targetUnitIds: readonly BattleUnitId[];
}

/**
 * `SkillUseStarted` より前の中断。クールタイム設定・効果処理を行わず、どの効果も
 * 未開始のため解決済み・未解決とも0になる。完了イベントとしては `SkillUseInterrupted`
 * を発行し、完了契機のPSや `SKILL_USE` 単位の期間減算を走らせない。
 */
function interruptBeforeSkillUseStarted(
  context: PreStartInterruptionContext,
  passiveRuntime: PassiveActivationRuntime,
  parentEventId: DomainEventId,
): ActionResolutionResult {
  const { recorder, actorUnitId, skill } = context;
  // スキル使用前のPS連鎖の結果は`passiveRuntime`へ同期済みのため、その状態から続ける。
  let working = passiveRuntime.finalizeEffectSequenceResolution(context.skillUseId);
  const skillUseInterrupted = recorder.record({
    eventType: "SkillUseInterrupted",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    actionId: context.actionId,
    skillUseId: context.skillUseId,
    resolutionScopeId: context.actionScope,
    parentEventId,
    rootEventId: context.rootEventId,
    sourceUnitId: actorUnitId,
    targetUnitIds: context.targetUnitIds,
    payload: {
      actorUnitId,
      skillDefinitionId: skill.skillDefinitionId,
      reason: context.reason,
      resolvedEffectCount: 0,
      unresolvedEffectCount: 0,
    },
  });
  working = passiveRuntime.onFactEvent(skillUseInterrupted, working).units;

  const completion = recordActionCompletion(
    recorder,
    {
      actionId: context.actionId,
      resolutionScopeId: context.actionScope,
      rootEventId: context.rootEventId,
      turnNumber: context.turnNumber,
      cycleNumber: context.cycleNumber,
      actorUnitId,
      effectActions: context.definitions.effectActions,
      exercise: context.exercise,
      onFactEventForPassiveChain: (event, unitsForChain) =>
        passiveRuntime.onFactEvent(event, unitsForChain).units,
    },
    context.effectiveActionType,
    skillUseInterrupted.eventId,
    working,
  );
  return finalizeAction(passiveRuntime, completion, context.actionScope, context.rootEventId);
}
