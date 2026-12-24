import type { EffectActionApplication } from "../skill/skill-resolution-service.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { DomainEventId, EffectInstanceId } from "../../shared/event-ids.js";
import { resolveDarkness } from "../combat/hit-policy.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import { hasLinkedParentForGrant, recordLinkedParentGrant } from "../model/linked-effect-group.js";
import { isDefeated } from "../model/battle-unit.js";
import { recordDamageResult } from "../skill/formula-evaluator.js";
import { requireUnit } from "./action-resolution-shared.js";
import type { AttackExecution, BlindnessOutcome } from "./attack-execution.js";
import { durationOf } from "../../catalog/integrity/effect-action-inspection.js";
import {
  findActorUnit,
  requireSkillDefinitionId,
  skillTypeOf,
  sourceEnvelopeOf,
  type EffectActionGroupContext,
  type UnitsBox,
} from "./effect-action/effect-action-group-context.js";

/** `resolveBlindnessCheck`の結果。`events`は今回新しく判定した場合だけ空でない。 */
export interface BlindnessCheck extends BlindnessOutcome {
  readonly events: readonly BattleDomainEvent[];
  readonly lastEventId: DomainEventId;
}

/**
 * この対象へは効果を適用しようがないか。戦闘不能で効果を受けられない対象と、連動する親が付与されなかった子は
 * 適用対象に数えず、暗闇の抽選を消費させない。適用側はどちらも`SKIPPED`にする。
 */
export function isInapplicable(
  application: EffectActionApplication,
  effectAction: EffectActionDefinition,
  context: EffectActionGroupContext,
  box: UnitsBox,
): boolean {
  const target = requireUnit(box.units, application.targetUnitId);
  // R-HEAL-01: 即時回復は、戦闘不能者を選べる指定があっても戦闘不能者を回復しない。
  if (isDefeated(target) && (!application.includeDefeated || effectAction.kind === "HEAL")) {
    return true;
  }
  const duration = durationOf(effectAction);
  return (
    duration !== undefined &&
    !hasLinkedParentForGrant(target, duration, context.skillUseId, context.linkedGroupGrants)
  );
}

/**
 * R-HIT-03: 効果1つにつき1回、最初の適用対象が決まった時点で使用者が持つ暗闇を判定する。
 *
 * 結果は効果の参照単位で`outcomes`へ残し、以降の対象・ヒットで使い回す。判定の共有
 * （`blindnessGroupKey`）を明示した参照だけは、攻撃の実行記録へ残して同じ攻撃の別の参照と
 * 共有する。繰り返しの各回は別の攻撃なので持ち越さない。暗闇が0件だった場合も判定済みとし、
 * 途中で付いた暗闇を同じ効果の残りの対象に効かせない。
 */
export function resolveBlindnessCheck(
  application: EffectActionApplication,
  referenceKey: string,
  outcomes: Map<string, BlindnessOutcome>,
  execution: AttackExecution | undefined,
  context: EffectActionGroupContext,
  box: UnitsBox,
  parentEventId: DomainEventId,
): BlindnessCheck {
  const blindnessGroupKey = application.attackReference?.blindnessGroupKey;
  const sharedOutcomes = blindnessGroupKey === undefined ? undefined : execution?.blindnessOutcomes;
  const known =
    blindnessGroupKey !== undefined && sharedOutcomes !== undefined
      ? sharedOutcomes.get(blindnessGroupKey)
      : outcomes.get(referenceKey);
  if (known !== undefined) {
    return { missed: known.missed, events: [], lastEventId: parentEventId };
  }
  // R-MEM-04: Memory由来の解決は、暗闇を持ちうる使用者がいない。
  const actor = findActorUnit(context, box);
  const { checks, missed } =
    actor === undefined ? { checks: [], missed: false } : resolveDarkness(actor, context.random);
  if (blindnessGroupKey !== undefined && sharedOutcomes !== undefined) {
    sharedOutcomes.set(blindnessGroupKey, { missed });
  } else {
    outcomes.set(referenceKey, { missed });
  }
  if (checks.length === 0) {
    return { missed, events: [], lastEventId: parentEventId };
  }

  const attackKey = application.attackReference?.attackKey;
  const identity = {
    blindnessCheckGroupIndex: nextBlindnessCheckGroupIndex(context),
    ...(execution !== undefined ? { attackId: execution.attackId } : {}),
    ...(attackKey !== undefined ? { attackKey } : {}),
    ...(blindnessGroupKey !== undefined ? { blindnessGroupKey } : {}),
  };
  const checkedEffectActionDefinitionId = application.effectActionDefinitionId;
  const events: BattleDomainEvent[] = [];
  let lastEventId = parentEventId;
  const envelope = () => ({
    category: "FACT" as const,
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    skillUseId: context.skillUseId,
    ...(execution !== undefined ? { attackId: execution.attackId } : {}),
    resolutionScopeId: context.actionScope,
    parentEventId: lastEventId,
    rootEventId: context.rootEventId,
    ...sourceEnvelopeOf(context),
  });
  const append = (event: BattleDomainEvent): void => {
    events.push(event);
    lastEventId = event.eventId;
  };
  for (const check of checks) {
    append(
      context.recorder.record({
        eventType: "BlindnessCheckResolved",
        ...envelope(),
        payload: { ...check, ...identity, checkedEffectActionDefinitionId },
      }),
    );
  }
  if (missed) {
    const skillType = skillTypeOf(context);
    const missedByEffectInstanceIds: readonly EffectInstanceId[] = checks
      .filter((check) => check.missed)
      .map((check) => check.effectInstanceId);
    append(
      context.recorder.record({
        eventType: "EffectMissed",
        ...envelope(),
        payload: {
          skillDefinitionId: requireSkillDefinitionId(context),
          ...(skillType !== undefined ? { skillType } : {}),
          ...identity,
          // 判定を共有する組は分割前の1効果なので、個別の効果では識別させない。
          ...(blindnessGroupKey === undefined
            ? { effectActionDefinitionId: checkedEffectActionDefinitionId }
            : { checkedEffectActionDefinitionId }),
          missedByEffectInstanceIds,
        },
      }),
    );
  }
  return { missed, events, lastEventId };
}

/** 効果列1回（`skillUseId`）の中で、暗闇を判定した順の番号を採る。 */
function nextBlindnessCheckGroupIndex(context: EffectActionGroupContext): number {
  const counter = context.blindnessCheckCounter;
  if (counter === undefined) {
    return 0;
  }
  const index = counter.next;
  counter.next += 1;
  return index;
}

/**
 * 適用を始めずにMISSした対象1体について、後続の処理が古い結果を参照しないように残す。
 *
 * `DAMAGE`は0ダメージとして記録し、直前の別の攻撃の結果をFormulaが参照するのを防ぐ。連動する
 * 親は付与されなかったものとして記録し、後続の子が先の付与分へ紐づくのを防ぐ。
 */
export function recordBlindnessMissResult(
  application: EffectActionApplication,
  effectAction: EffectActionDefinition,
  context: EffectActionGroupContext,
): void {
  const { targetUnitId } = application;
  if (effectAction.kind === "DAMAGE" && context.actorUnitId !== undefined) {
    recordDamageResult(
      context.damageResults,
      context.actorUnitId,
      targetUnitId,
      0,
      context.skillUseId,
    );
  }
  recordLinkedParentGrant(
    context.linkedGroupGrants,
    durationOf(effectAction),
    undefined,
    targetUnitId,
    false,
    context.skillUseId,
  );
}
