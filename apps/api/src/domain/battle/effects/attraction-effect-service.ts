import {
  emitEffectConsumptionChangedEvents,
  type ExpirationSeed,
} from "./duration-expiry-service.js";
import {
  grantEffect,
  type GrantEffectContext,
  type GrantEffectRequest,
} from "./effect-grant-service.js";
import type { LinkedGroupCascadeContext, LinkedGroupCascadeStep } from "./linked-group-cascade.js";
import type { AppliedEffect, EffectDurationState } from "../model/applied-effect.js";
import { consumeEffectDurations } from "../model/applied-effect-duration.js";
import { requireUnit, type BattleUnit } from "../model/battle-unit.js";
import type { AttractionConsumption } from "../targeting/attraction.js";
import type { DomainEventId, EffectInstanceId, SkillUseId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";

interface AttractionResult {
  readonly units: readonly BattleUnit[];
  readonly lastEventId: DomainEventId;
}

function updateDuration(
  units: readonly BattleUnit[],
  battleUnitId: BattleUnitId,
  effectInstanceId: EffectInstanceId,
  update: (duration: EffectDurationState) => EffectDurationState,
): readonly BattleUnit[] {
  return units.map((unit) =>
    unit.battleUnitId === battleUnitId
      ? {
          ...unit,
          appliedEffects: unit.appliedEffects.map((effect) =>
            effect.effectInstanceId === effectInstanceId
              ? { ...effect, duration: update(effect.duration) }
              : effect,
          ),
        }
      : unit,
  );
}

/**
 * R-TGT-14 / R-EFF-07: 引き付けたスキル使用の本確定で、誘引を1回分減らす。使い切っても
 * ここでは失効させず、引き付けたスキル使用を記録して{@link exhaustedAttractionSeeds}へ委ねる
 * （連動する効果を、最後の1回を消費したスキルの解決が終わるまで効かせるため）。
 */
export function* consumeAttractionSteps(
  context: LinkedGroupCascadeContext,
  units: readonly BattleUnit[],
  consumption: AttractionConsumption | undefined,
  parentEventId: DomainEventId,
): Generator<LinkedGroupCascadeStep, AttractionResult, readonly BattleUnit[] | undefined> {
  if (consumption === undefined) {
    return { units, lastEventId: parentEventId };
  }
  const { battleUnitId, effectInstanceId } = consumption;
  const consumed = consumeEffectDurations(units, battleUnitId, "ATTRACTED_SKILL", effectInstanceId);
  const { skillUseId } = context;
  const working =
    skillUseId !== undefined && consumed.changes.some(({ after }) => after === 0)
      ? updateDuration(consumed.units, battleUnitId, effectInstanceId, (duration) => ({
          ...duration,
          exhaustedBySkillUseId: skillUseId,
        }))
      : consumed.units;
  const eventsStart = context.recorder.getNotifications().length;
  const lastEventId = emitEffectConsumptionChangedEvents(
    context,
    working,
    consumed.changes,
    parentEventId,
  );
  const injected = yield {
    events: context.recorder.getNotifications().slice(eventsStart),
    units: working,
  };
  return { units: injected ?? working, lastEventId };
}

/** R-TGT-14: スキル使用`endingSkillUseId`が使い切り、その解決の終わりに失効させる誘引。 */
export function exhaustedAttractionSeeds(
  units: readonly BattleUnit[],
  endingSkillUseId: SkillUseId,
): readonly ExpirationSeed[] {
  return units.flatMap((unit) =>
    unit.appliedEffects
      .filter(({ duration }) => duration.exhaustedBySkillUseId === endingSkillUseId)
      .map(({ effectInstanceId }) => ({
        battleUnitId: unit.battleUnitId,
        effectInstanceId,
        reason: "CONSUMPTION" as const,
      })),
  );
}

/**
 * R-TGT-14: 同じ定義の誘引が残っている対象への付け直しは、インスタンスを増やさず残り回数だけを
 * 定義の回数へ戻す。使い切って失効を待っているものも戻し、失効を取り消す。
 */
export function grantAttractionStatus(
  context: GrantEffectContext,
  units: readonly BattleUnit[],
  request: GrantEffectRequest,
  parentEventId: DomainEventId,
): AttractionResult {
  const existing: AppliedEffect | undefined = requireUnit(
    units,
    request.targetUnitId,
  ).appliedEffects.find(
    (effect) => effect.effectActionDefinitionId === request.definition.effectActionDefinitionId,
  );
  const consumption = request.durationDefinition.consumption;
  if (existing === undefined || consumption === undefined) {
    return grantEffect(context, units, request, parentEventId);
  }
  const before = existing.duration.consumptionRemaining ?? 0;
  if (before === consumption.maxCount) {
    return { units, lastEventId: parentEventId };
  }
  const next = updateDuration(
    units,
    request.targetUnitId,
    existing.effectInstanceId,
    ({ exhaustedBySkillUseId: _exhausted, ...duration }) => ({
      ...duration,
      consumptionRemaining: consumption.maxCount,
    }),
  );
  return {
    units: next,
    lastEventId: emitEffectConsumptionChangedEvents(
      context,
      next,
      [
        {
          battleUnitId: request.targetUnitId,
          effectInstanceId: existing.effectInstanceId,
          kind: consumption.kind,
          before,
          after: consumption.maxCount,
        },
      ],
      parentEventId,
    ),
  };
}
