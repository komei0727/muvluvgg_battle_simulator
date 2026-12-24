import type { DomainEventId } from "../../shared/event-ids.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import type { AttackExecution } from "./attack-execution.js";
import {
  requireSkillDefinitionId,
  skillTypeOf,
  sourceEnvelopeOf,
  type EffectActionGroupContext,
  type EffectResolutionStep,
} from "./effect-action/effect-action-group-context.js";

/**
 * R-ATM-03: 終了した攻撃ごとに、元の攻撃ターゲットへ`UnitAttacked`を1回記録する。
 *
 * 実際にヒットを受けたユニットではなく攻撃の起点へ記録するため、肩代わり・回避・MISSでも
 * 対象は変わらない。起点を持たない攻撃（選択結果が0体）は記録しない。原因は直前のイベントだが、
 * 後続のイベントの原因にはならない — 攻撃後の反応は、攻撃本体の因果列から分岐する。
 */
export function recordUnitAttacked(
  executions: readonly AttackExecution[],
  context: EffectActionGroupContext,
  parentEventId: DomainEventId,
): readonly BattleDomainEvent[] {
  if (executions.length === 0) {
    return [];
  }
  const skillType = skillTypeOf(context);
  return executions.flatMap(({ attackId, definition, originUnitId }) =>
    originUnitId === undefined
      ? []
      : [
          context.recorder.record({
            eventType: "UnitAttacked",
            category: "FACT",
            turnNumber: context.turnNumber,
            cycleNumber: context.cycleNumber,
            ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
            skillUseId: context.skillUseId,
            attackId,
            resolutionScopeId: context.actionScope,
            parentEventId,
            rootEventId: context.rootEventId,
            ...sourceEnvelopeOf(context),
            targetUnitIds: [originUnitId],
            payload: {
              skillDefinitionId: requireSkillDefinitionId(context),
              targetUnitId: originUnitId,
              ...(skillType !== undefined ? { skillType } : {}),
              attackId,
              attackType: definition.attackType,
            },
          }),
        ],
  );
}

/** 終了した攻撃の`UnitAttacked`を記録し、発動判定へ渡す。攻撃本体の因果列は進めない。 */
export function* completeAttacks(
  executions: readonly AttackExecution[],
  context: EffectActionGroupContext,
  parentEventId: DomainEventId,
): Generator<EffectResolutionStep, void, void> {
  const events = recordUnitAttacked(executions, context, parentEventId);
  if (events.length > 0) {
    yield { kind: "EFFECT_RESOLVED", events };
  }
}
