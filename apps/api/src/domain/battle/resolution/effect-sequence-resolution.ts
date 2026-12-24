import { expireEffectsSteps } from "../effects/duration-expiry-service.js";
import {
  resolveDeferredBinding,
  type EffectSequencePlan,
  type EffectStepPlan,
} from "../skill/skill-resolution-service.js";
import { confirmTargetSelectionSteps } from "./target-selection-recorder.js";
import type { LinkedGroupCascadeStep } from "../effects/linked-group-cascade.js";
import type { TargetBindingId } from "../../catalog/definitions/catalog-ids.js";
import { emptySubUnitAdditionLedger } from "../combat/damage-event-context.js";
import { releasePendingSubUnitAdditionsSteps } from "./effect-action/damage-effect-action.js";
import { resolveFollowUpAttacksAfterSkillUse } from "./follow-up-attack-service.js";
import type { DomainEventId } from "../../shared/event-ids.js";
import { isDefeated, type BattleUnit } from "../model/battle-unit.js";
import { requireUnit } from "./action-resolution-shared.js";
import { AttackExecutionTracker, type AttackExecution } from "./attack-execution.js";
import { completeAttacks, recordUnitAttacked } from "./unit-attacked-recorder.js";
import { resolveDarkness } from "../combat/hit-policy.js";
import {
  eventContextOf,
  findActorUnit,
  isActorDefeated,
  requireActorUnit,
  requireSkillDefinitionId,
  resolutionSourceOf,
  sourceEnvelopeOf,
  type EffectActionGroupContext,
  type EffectResolutionStep,
  type UnitsBox,
} from "./effect-action/effect-action-group-context.js";
import {
  resolveActionStepBody,
  resolveRawStep,
  stepDefinitionMayContainDamage,
  type LastResultState,
  type StepWalkResult,
} from "./effect-step-resolution.js";

/**
 * Issue #217設計方針B: resolverの終了状態を判別可能unionにする。`COMPLETED`/
 * `INTERRUPTED`は、実際に解決が最後まで進んだか、使用者戦闘不能で解決を
 * 打ち切ったかという事実だけから決まり、`unresolvedEffectCount`の値からは
 * 決して導出しない（`INTERRUPTED`かつ`unresolvedEffectCount: 0`の組合せを
 * 正当な結果として許容する — 例えば`EffectStepStarting`自身が誘発した
 * PS/Memory連鎖で使用者が戦闘不能になり、そのstepのACTIONが1件も開始
 * されなかった場合）。
 */
export type EffectSequenceOutcome =
  | {
      readonly status: "COMPLETED";
      /** 実際に処理したヒット・適用の総数。 */
      readonly resolvedEffectCount: number;
    }
  | {
      readonly status: "INTERRUPTED";
      readonly reason: "ACTOR_DEFEATED";
      /** 使用者が戦闘不能になる前に到達し、実際に処理したヒット・適用の総数。 */
      readonly resolvedEffectCount: number;
      /**
       * Issue #217設計方針C（案1、厳密値のみを公開）: 中断が起きた時点で実際に
       * 開いていたACTION適用一覧のうち、未処理のまま残った「効果単位」数の厳密値。
       * `countHits`（`application.hits.length`の合計）と同じ計数単位 —
       * DAMAGEは残りヒットごとに1、非DAMAGEは残りapplication（対象1件×
       * EffectAction1件、常にhits.length === 1）ごとに1として数える。
       * まだ開始していないstep・branch・iterationは、その内容を静的に
       * 見積もらず常に0として扱う（実行状態を二重に解釈する見積もり器を
       * 持たないための唯一の情報源）。
       */
      readonly unresolvedEffectCount: number;
    };

export interface EffectActionGroupsResult {
  readonly units: readonly BattleUnit[];
  readonly outcome: EffectSequenceOutcome;
}

/**
 * R-SHD-01第3項（DMG-004、Issue #194）: このEffectSequence
 * 解決で残量0のまま残ったシールドを、解決の最後に`SHIELD_DEPLETED`として失効させる。
 *
 * 対象になるのは付与時点で既に0だったシールド（Formula結果が負値・0、または
 * R-NUM-02の切り捨てで0）だけである — 吸収で枯渇した分は
 * `damage-application-service.ts`がプールごとにその場で失効させ、漸減で枯渇した分は
 * `action-completion.ts`が同じくその場で失効させるため、ここへは到達しない。
 *
 * 付与直後ではなく解決の最後に行うのは次の2点による。
 *
 * - R-EFF-09のカスケードは「その時点で存在するメンバー」しか収集できない。
 *   production例`SKL_LILY_SINGER_PS2`は同じACTION stepで`SHIELD`(PARENT)→
 *   `ATK_UP`(CHILD)の順に付与するため、付与直後に親を失効させるとCHILDがまだ
 *   存在せず、後から付与されたCHILDだけが親を失って残ってしまう
 * - PS/Memory自身のEffectSequence解決（`onFactEventForPassiveChain`未指定）では、
 *   `EffectApplied`はEffectAction完了時に`EFFECT_RESOLVED`としてdriverへ渡る。
 *   付与と同じEffectAction内で同期失効まで進めると、`EffectApplied`を契機とする
 *   PS/Memoryが「付与直後（シールドが存在する）」状態を一度も観測できない
 *
 * 反応の解決は、遅れて確定した対象のステルス消費と同じく`yieldCascadeSteps`でdriverへ委ねる。
 */
function* sweepDepletedShields(
  box: UnitsBox,
  context: EffectActionGroupContext,
  parentEventId: DomainEventId,
): Generator<EffectResolutionStep, DomainEventId, void> {
  // R-SUB-01（DMG-005、Issue #190）: 耐久力0で付与されたサブユニットもまったく
  // 同じ理由でここへ含める（吸収で枯渇した分は`damage-application-service.ts`が
  // その場で失効させるため到達しない）。
  const seeds = box.units.flatMap((unit) =>
    unit.appliedEffects
      .filter(
        (effect) =>
          (effect.shield !== undefined && effect.shield.remaining <= 0) ||
          (effect.subUnit !== undefined && effect.subUnit.durability <= 0),
      )
      .map((effect) => ({
        battleUnitId: unit.battleUnitId,
        effectInstanceId: effect.effectInstanceId,
        reason:
          effect.shield !== undefined
            ? ("SHIELD_DEPLETED" as const)
            : ("SUBUNIT_DEPLETED" as const),
      })),
  );
  if (seeds.length === 0) {
    return parentEventId;
  }
  const steps = expireEffectsSteps(
    eventContextOf(context),
    box.units,
    seeds,
    context.definitions.effectActions,
    parentEventId,
  );
  return (yield* yieldCascadeSteps(steps, box)).lastEventId;
}

/**
 * R-SKL-01〜R-SKL-08を通じた`EffectSequence`解決のトップレベルgenerator。
 * `plan.steps`を定義順に解決し、`ActionStepPlan`（既定計画済みACTION）は
 * `resolveActionStepBody`へ、`DeferredStepPlan`（BRANCH/RANDOM_BRANCH/REPEAT、
 * またはLAST_RESULT/LAST_*_TARGETSに依存するACTION）は`resolveRawStep`へ
 * それぞれ委譲する。戻り値は`EffectSequenceOutcome`（Issue #217設計方針B）—
 * `COMPLETED`/`INTERRUPTED`は解決が実際に最後まで進んだか、使用者戦闘不能で
 * 打ち切ったかという事実だけから決まり、`unresolvedEffectCount`の値からは
 * 決して導出しない。
 *
 * PSの`EffectSequence`自身の解決（`passive-activation-service.ts`）
 * はこのgeneratorへ`yield*`委譲することで、進行中の`PassiveChainResolver`の連鎖へ
 * 参加する。同期callbackで解決してはならない — その発動自身の保留フレームと
 * 反応スコープを通らず、「親A→子PS→親B」の順序（R-PS-06）が崩れる。
 */
/** 遅延bindingの評価に渡す契機の文脈（`resolveRawStep`の対象解決と同じ組み立て）。 */
function triggerContextOf(context: EffectActionGroupContext) {
  return {
    ...(context.triggerSourceUnitId !== undefined
      ? { triggerSourceUnitId: context.triggerSourceUnitId }
      : {}),
    ...(context.triggerTargetUnitIds !== undefined
      ? { triggerTargetUnitIds: context.triggerTargetUnitIds }
      : {}),
    ...(context.triggerProcessedTargetUnitIds !== undefined
      ? { triggerProcessedTargetUnitIds: context.triggerProcessedTargetUnitIds }
      : {}),
    ...(context.triggerEventPayload !== undefined
      ? { triggerEventPayload: context.triggerEventPayload }
      : {}),
  };
}

/**
 * 失効の処理列を、1件ごとに`EFFECT_RESOLVED`として`yield`しながら進める。反応の解決はdriver
 * （AS/EX・チャージ解放は`applyEffectActionGroups`、PS/Memory自身の解決は`PassiveChainResolver`）が
 * 担い、`box`を通じて反応後の盤面が次の処理へ渡る。
 */
function* yieldCascadeSteps<Result extends { readonly units: readonly BattleUnit[] }>(
  steps: Generator<LinkedGroupCascadeStep, Result, readonly BattleUnit[] | undefined>,
  box: UnitsBox,
): Generator<EffectResolutionStep, Result, void> {
  let step = steps.next();
  while (!step.done) {
    // driverが`box.units`を書き換える前に、このステップ時点の状態を反映しておく。
    box.units = step.value.units;
    yield { kind: "EFFECT_RESOLVED", events: step.value.events };
    step = steps.next(box.units);
  }
  box.units = step.value.units;
  return step.value;
}

export function* resolveEffectSequencePlan(
  plan: EffectSequencePlan,
  box: UnitsBox,
  incomingContext: EffectActionGroupContext,
): Generator<EffectResolutionStep, EffectActionGroupsResult, void> {
  const subUnitAdditions = emptySubUnitAdditionLedger();
  const followUps = incomingContext.followUpAttackCapture;
  const attackExecutions = new AttackExecutionTracker(
    plan.attackSteps ?? [],
    plan.attacks ?? new Map(),
    (attackId) =>
      // 倒した対象への追加ヒットは発生しないため待たない（R-SUB-02）。
      [...subUnitAdditions.pending].some(
        ([targetUnitId, entries]) =>
          entries.some((entry) => entry.attackId === attackId) &&
          box.units.some((unit) => unit.battleUnitId === targetUnitId && !isDefeated(unit)),
      ) || [...(followUps?.riders.values() ?? [])].some((rider) => rider.attackId === attackId),
  );
  // R-LNK-01/02（DMG-007、Issue #187）: `APPLY_DAMAGE_LINK.linkTo`の`BINDING`は
  // 付与時点でリンク先ユニットへ解決する必要があるが、EffectAction単位の解決
  // （`resolveOneEffectActionApplication`）は`EffectSequencePlan`を受け取らない。
  // 呼び出し側すべてに解決済みbindingの引き回しを強いる代わりに、この入口で
  // contextへ載せ替えて以降の全経路へ届ける。
  const context: EffectActionGroupContext = {
    ...incomingContext,
    resolvedBindings: plan.resolvedBindings,
    attackExecutions,
    linkedGroupGrants: new Map(),
    subUnitAdditions,
    heldAttackConsumptions: [],
    heldDeathSurvivals: [],
    attackScopesByDefender: new Map(),
  };
  const lastResultState: LastResultState = {
    lastActionTargetUnitIds: [],
    lastDamagedTargetUnitIds: [],
    hitTargetsByDamageAction: new Map(),
  };
  let lastEventId = context.parentEventId;
  let resolvedCount = 0;

  // R-HIT-03/R-STS-04（M7-004、Issue #183）: スキル使用ごとに1回、使用者
  // （`context.actorUnitId`、AS/EXの実行者・PSの所有者どちらも同じ`SkillUseId`単位）
  // に付与された暗闇を判定する。命中判定より前、対象選択・step解決より前で
  // 一括判定する — いずれか一つでもMISSになれば、このEffectSequence全体の
  // step解決を一切開始しない（「MISSの場合、対象へのダメージと効果を適用
  // しない」、DAMAGE以外のEffectActionも含む）。必中を持つスキルにも適用する
  // （`accuracyMode`を一切参照しない — 呼び出し元のACTION step条件によらず
  // 一律に適用する）。
  // R-MEM-04（Issue #179）: Memory由来の解決には暗闇を持ちうる使用者が存在しない
  // （暗闇は使用者へ付与された`AppliedEffect`から判定するため、判定対象そのものが
  // 無い）。判定自体を行わず、常に命中として扱う。
  const actorForDarkness = findActorUnit(context, box);
  const darkness =
    actorForDarkness === undefined
      ? { checks: [] as const, missed: false }
      : resolveDarkness(actorForDarkness, context.random);
  // 攻撃は暗闇の判定より前に始まっているため、MISSでも元の攻撃ターゲットへの攻撃後の事実を残す。
  // 実行条件や対象が後で決まる攻撃は、判定の時点では始まっていない。
  const missedAttacks = darkness.missed
    ? beginPlannedAttacks(plan, attackExecutions, context, box)
    : [];
  if (darkness.checks.length > 0) {
    const innerEventsStart = context.recorder.getEvents().length;
    for (const check of darkness.checks) {
      const blindnessCheckResolved = context.recorder.record({
        eventType: "BlindnessCheckResolved",
        category: "FACT",
        turnNumber: context.turnNumber,
        cycleNumber: context.cycleNumber,
        ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
        skillUseId: context.skillUseId,
        resolutionScopeId: context.actionScope,
        parentEventId: lastEventId,
        rootEventId: context.rootEventId,
        ...sourceEnvelopeOf(context),
        payload: {
          effectActionDefinitionId: check.effectActionDefinitionId,
          effectInstanceId: check.effectInstanceId,
          probability: check.probability,
          missed: check.missed,
        },
      });
      lastEventId = blindnessCheckResolved.eventId;
    }
    if (darkness.missed) {
      const skillMissed = context.recorder.record({
        eventType: "SkillMissed",
        category: "FACT",
        turnNumber: context.turnNumber,
        cycleNumber: context.cycleNumber,
        ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
        skillUseId: context.skillUseId,
        resolutionScopeId: context.actionScope,
        parentEventId: lastEventId,
        rootEventId: context.rootEventId,
        ...sourceEnvelopeOf(context),
        payload: {
          skillDefinitionId: requireSkillDefinitionId(context),
          missedByEffectInstanceIds: darkness.checks
            .filter((check) => check.missed)
            .map((check) => check.effectInstanceId),
        },
      });
      lastEventId = skillMissed.eventId;
      recordUnitAttacked(missedAttacks, context, lastEventId);
    }
    // PS自身のEffectSequence（`yield*`委譲）は`onFactEventForPassiveChain`を持たないため、
    // PS/Memory即時連鎖の契機になり得るこれらのイベントもdriverへ委ねる。
    if (context.onFactEventForPassiveChain !== undefined) {
      for (const event of context.recorder.getEvents().slice(innerEventsStart)) {
        box.units = context.onFactEventForPassiveChain(event, box.units);
      }
    } else {
      const innerEvents = context.recorder.getEvents().slice(innerEventsStart);
      yield { kind: "EFFECT_RESOLVED", events: innerEvents };
    }
    if (darkness.missed) {
      return { units: box.units, outcome: { status: "COMPLETED", resolvedEffectCount: 0 } };
    }
  }

  // 中断で抜けた場合の未解決数。`undefined`なら最後まで解決し切ったことを表す。
  // 中断の`return`を分岐ごとに書くと、step間で中断した
  // 経路（前のstepの最後のEffectActionで使用者が戦闘不能になり、後続stepが
  // 残っている場合）だけ`sweepDepletedShields`を通らず、残量0シールドが
  // `EffectExpired`なしで永続していた。全ての終了経路が必ず掃除を通るよう、
  // ループからは`break`だけで抜けて後始末と`return`を1か所に集約する。
  let interruptedUnresolvedCount: number | undefined;

  // R-SUB-02（Issue #836）: サブユニット追加ヒットは、DAMAGEを含むstepが続く区間（DAMAGE区間）
  // が終わるまで持ち越し、後続DAMAGEの会心も継承させる。`containsDamageFrom[i]`は
  // i番目以降のトップレベルstepにDAMAGEが現れうるか（分岐の腕・繰り返しの中も含む）。
  const containsDamageFrom = plan.steps
    .map((step) => stepMayContainDamage(step, context))
    .reduceRight<boolean[]>((acc, contains) => [contains || (acc[0] ?? false), ...acc], []);

  for (const [stepPosition, plannedStep] of plan.steps.entries()) {
    if (isActorDefeated(context, box)) {
      interruptedUnresolvedCount = 0;
      break;
    }
    const endsDamageSection = containsDamageFrom[stepPosition + 1] !== true;
    const step = plannedStep;
    // R-SKL-01: 遅れて評価するbindingは、それを対象に持つ最初のstepの直前の盤面で評価する。
    if (
      step.planKind === "DEFERRED" &&
      step.definition.kind === "ACTION" &&
      step.definition.target.kind === "BINDING"
    ) {
      const confirmation = resolveDeferredBinding(
        plan,
        step.definition.target.targetBindingId as TargetBindingId,
        resolutionSourceOf(context, box),
        box.units,
        triggerContextOf(context),
        context.definitions.unitDefinitions,
        context.random,
      );
      if (confirmation !== undefined) {
        const steps = confirmTargetSelectionSteps(
          eventContextOf(context),
          {
            owner: context.memoryEffect ?? {
              skillDefinitionId: requireSkillDefinitionId(context),
            },
            envelope: sourceEnvelopeOf(context),
          },
          box.units,
          confirmation,
          context.definitions.effectActions,
          lastEventId,
        );
        lastEventId = (yield* yieldCascadeSteps(steps, box)).lastEventId;
      }
    }

    const result: { readonly lastEventId: DomainEventId; readonly walkResult: StepWalkResult } =
      step.planKind === "ACTION_PLAN"
        ? yield* resolveActionStepBody(
            step.stepIndex,
            step.conditionKind,
            step.satisfied,
            step.actions,
            step.applications,
            box,
            context,
            lastResultState,
            lastEventId,
          )
        : yield* resolveRawStep(
            step.stepIndex,
            step.definition,
            box,
            context,
            plan,
            lastResultState,
            lastEventId,
          );

    lastEventId = result.lastEventId;
    resolvedCount += result.walkResult.resolvedCount;

    if (result.walkResult.interrupted) {
      interruptedUnresolvedCount = result.walkResult.unresolvedCount;
      break;
    }

    if (endsDamageSection) {
      const released = yield* releasePendingSubUnitAdditionsSteps(context, box, lastEventId);
      lastEventId = released.lastEventId;
      if (released.interrupted) {
        interruptedUnresolvedCount = 0;
        break;
      }
      yield* completeAttacks(attackExecutions.completeAwaiting(), context, lastEventId);
      // R-FUP-01 #3: 追撃は元攻撃に属する追加ダメージであり、サブユニット追加と同じく
      // DAMAGE区間の終わりで1回だけ解決する。後続stepの吸収（`SUM_DAMAGE_DEALT`）が
      // 追撃分を含めた攻撃全体の合計を参照できるようにするため（R-SKL-08）。
      const followUp = resolvePendingFollowUpAttacks(context, box, lastEventId);
      lastEventId = followUp.lastEventId;
      if (followUp.interrupted) {
        interruptedUnresolvedCount = 0;
        break;
      }
      yield* completeAttacks(attackExecutions.completeAwaiting(), context, lastEventId);
    }
  }

  // R-SUB-02: 中断で抜けた場合も、追加ヒットのために残していた消費済み効果を失効させる
  // （使用者が戦闘不能なので追加ヒット自体は解決しない）。
  if (interruptedUnresolvedCount !== undefined) {
    lastEventId = (yield* releasePendingSubUnitAdditionsSteps(context, box, lastEventId, false))
      .lastEventId;
    // 始まっていて終わっていない攻撃は、残りのヒットを計算せずに閉じる。致死耐えの精算まで
    // 終えた、攻撃の終わりの状態で記録する。
    yield* completeAttacks(attackExecutions.interrupt(), context, lastEventId);
  }

  // 正常終了・中断のどちらでも掃除する。付与自体は確定済みの状態変更であり、
  // 残量0のまま残せば期間満了まで居座る（R-SKL-01「解決済みの効果を巻き戻さない」
  // には反しない — 巻き戻しではなく、成立済みの個別消滅条件の実行である）。
  yield* sweepDepletedShields(box, context, lastEventId);

  return interruptedUnresolvedCount !== undefined
    ? {
        units: box.units,
        outcome: {
          status: "INTERRUPTED",
          reason: "ACTOR_DEFEATED",
          resolvedEffectCount: resolvedCount,
          unresolvedEffectCount: interruptedUnresolvedCount,
        },
      }
    : { units: box.units, outcome: { status: "COMPLETED", resolvedEffectCount: resolvedCount } };
}

/**
 * R-FUP-01: AS/EXスキル使用（チャージ解放を含む）が捕捉した追撃をDAMAGE区間の終わりで
 * 解決する。捕捉（`followUpAttackCapture`）を持たないPS・Memoryの解決では何もしない。
 * 解決済みの捕捉は`resolved`で印を付け、同じスキル使用で2回解決しない。
 */
function resolvePendingFollowUpAttacks(
  context: EffectActionGroupContext,
  box: UnitsBox,
  parentEventId: DomainEventId,
): { readonly lastEventId: DomainEventId; readonly interrupted: boolean } {
  const capture = context.followUpAttackCapture;
  if (capture === undefined || capture.resolved) {
    return { lastEventId: parentEventId, interrupted: false };
  }
  capture.resolved = true;
  const followUp = resolveFollowUpAttacksAfterSkillUse(context, capture, box.units, parentEventId);
  box.units = followUp.units;
  if (!followUp.interrupted) {
    // 全弾が外れて追撃を行わなかった場合も、相乗りした攻撃をここで待ち終える。
    capture.riders.clear();
  }
  return { lastEventId: followUp.lastEventId, interrupted: followUp.interrupted };
}

/** 計画時点で実行が決まっている攻撃を定義順に開始し、そのまま閉じて返す。 */
function beginPlannedAttacks(
  plan: EffectSequencePlan,
  attackExecutions: AttackExecutionTracker,
  context: EffectActionGroupContext,
  box: UnitsBox,
): readonly AttackExecution[] {
  const attacker = requireActorUnit(context, box);
  for (const step of plan.steps) {
    if (step.planKind !== "ACTION_PLAN") {
      continue;
    }
    for (const { attackReference, targetUnitId, includeDefeated } of step.applications) {
      if (
        attackReference !== undefined &&
        (includeDefeated || !isDefeated(requireUnit(box.units, targetUnitId)))
      ) {
        attackExecutions.begin(attackReference, {
          attackId: () => context.recorder.nextAttackId(),
          attacker,
          units: box.units,
          targetUnitIds: [targetUnitId],
        });
      }
    }
  }
  return attackExecutions.interrupt();
}

/** R-SUB-02: そのトップレベルstepがDAMAGEを解決しうるか（分岐の腕・繰り返しの中も含む）。 */
function stepMayContainDamage(step: EffectStepPlan, context: EffectActionGroupContext): boolean {
  return step.planKind === "ACTION_PLAN"
    ? stepDefinitionMayContainDamage(step.actions, context)
    : stepDefinitionMayContainDamage(step.definition, context);
}
