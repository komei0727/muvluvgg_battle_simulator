import {
  driveCascadeSteps,
  expireEffectsSteps,
  settleGrantScopeDecrementSteps,
  type ExpireEffectsContext,
  type ExpireEffectsResult,
} from "./duration-expiry-service.js";
import { exhaustedAttractionSeeds } from "./attraction-effect-service.js";
import type { LinkedGroupCascadeStep } from "./linked-group-cascade.js";
import { decrementGrantingSkillUseDurations } from "../model/applied-effect-duration.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { DomainEventId, SkillUseId } from "../../shared/event-ids.js";

/**
 * スキル使用`endingSkillUseId`の効果処理の末尾、完了イベントの発行前に、そのスキルの解決中だけ
 * 残す効果を終わらせる。中断で打ち切った使用でも行う。
 *
 * 1. `timeLimit.countGrantSkillUse`／`countTriggerSkillUse`（R-EFF-04）を減算し、0になったものを
 *    失効させる。
 * 2. このスキルが最後の1回を消費した誘引（R-TGT-14）を、連動する効果ごと失効させる。
 */
export function* endGrantingSkillUseDurationsSteps(
  context: ExpireEffectsContext,
  units: readonly BattleUnit[],
  endingSkillUseId: SkillUseId,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
): Generator<LinkedGroupCascadeStep, ExpireEffectsResult, readonly BattleUnit[] | undefined> {
  const settled = yield* settleGrantScopeDecrementSteps(
    context,
    units,
    decrementGrantingSkillUseDurations(units, endingSkillUseId),
    effectActions,
    parentEventId,
  );
  return yield* expireEffectsSteps(
    context,
    settled.units,
    exhaustedAttractionSeeds(settled.units, endingSkillUseId),
    effectActions,
    settled.lastEventId,
  );
}

/** `endGrantingSkillUseDurationsSteps`を`onFactEventForPassiveChain`（あれば）で駆動する。 */
export function endGrantingSkillUseDurations(
  context: ExpireEffectsContext,
  units: readonly BattleUnit[],
  endingSkillUseId: SkillUseId,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
): ExpireEffectsResult {
  return driveCascadeSteps(
    context,
    endGrantingSkillUseDurationsSteps(
      context,
      units,
      endingSkillUseId,
      effectActions,
      parentEventId,
    ),
  );
}
