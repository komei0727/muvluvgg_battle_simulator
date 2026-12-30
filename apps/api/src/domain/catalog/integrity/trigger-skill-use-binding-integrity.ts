import { damageGrantedEffects } from "../definitions/damage-granted-effects.js";
import type { EffectActionDefinitionId } from "../definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../definitions/effect-action-definition.js";
import type { EffectStepDefinition } from "../definitions/effect-sequence.js";
import { collectEffectActionReferences } from "../definitions/effect-step-walk.js";
import type { TriggerDefinition } from "../definitions/trigger-definition.js";
import type { CatalogIntegrityViolation } from "./catalog-integrity-violation.js";
import { durationOf } from "./effect-action-inspection.js";

/**
 * R-EFF-04 `timeLimit.countTriggerSkillUse`: 契機のスキル使用がまだ終わっていない時点で
 * 発行されるイベント。結び付けた効果は契機のスキル使用の終了処理でだけ失効するため、
 * 終了処理の後に発行されるイベント（`SkillUseCompleted`等）を契機にすると、
 * 以後どのスキル使用でも適用されず失効もしない効果が残る。
 */
const IN_PROGRESS_SKILL_USE_EVENT_TYPES: ReadonlySet<string> = new Set(["UnitBeingAttacked"]);

/**
 * `countTriggerSkillUse`の効果を付与できるのは、進行中のスキル使用を契機にするPSだけ。
 * `triggers`が`undefined`なら契機のスキル使用を持たない付与元（AS/EX・Memory）を表す。
 */
export function validateTriggerSkillUseBinding(
  steps: readonly EffectStepDefinition[],
  triggers: readonly TriggerDefinition[] | undefined,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  targetId: string,
  violations: CatalogIntegrityViolation[],
): void {
  const bound = grantedEffectActions(steps, effectActions).find(
    (action) => durationOf(action)?.timeLimit?.countTriggerSkillUse === true,
  );
  if (bound === undefined) {
    return;
  }
  const unsupported =
    triggers === undefined || triggers.length === 0
      ? ["(no triggering skill use)"]
      : triggers
          .map((trigger) => trigger.eventType)
          .filter((eventType) => !IN_PROGRESS_SKILL_USE_EVENT_TYPES.has(eventType));
  if (unsupported.length === 0) {
    return;
  }
  violations.push({
    targetId,
    rule: "TRIGGER_SKILL_USE_BINDING_UNSUPPORTED_TRIGGER",
    message: `EffectAction "${bound.effectActionDefinitionId}" declares timeLimit.countTriggerSkillUse, which only a PS triggered while the triggering skill use is in progress (${[...IN_PROGRESS_SKILL_USE_EVENT_TYPES].join(", ")}) can grant — "${targetId}" is triggered by ${unsupported.join(", ")}, so the effect would never be applied nor expire`,
  });
}

/** ACTION stepが参照するEffectAction（DAMAGEが命中した対象へ付与する効果を含む）。 */
function grantedEffectActions(
  steps: readonly EffectStepDefinition[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
): readonly EffectActionDefinition[] {
  return collectEffectActionReferences(steps).flatMap((reference) => {
    const action = effectActions.get(reference.effectActionDefinitionId);
    if (action === undefined) {
      return [];
    }
    const confirmed =
      action.kind === "DAMAGE"
        ? damageGrantedEffects(action.payload).flatMap((effect) => {
            const granted = effectActions.get(effect.effectActionDefinitionId);
            return granted === undefined ? [] : [granted];
          })
        : [];
    return [action, ...confirmed];
  });
}
