import type {
  EffectActionDefinitionId,
  TargetBindingId,
} from "../../catalog/definitions/catalog-ids.js";
import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type {
  EffectSequence,
  EffectStepDefinition,
} from "../../catalog/definitions/effect-sequence.js";
import type { TargetSelectorDefinition } from "../../catalog/definitions/target-selector-definition.js";
import { collectBindingReferenceIds } from "./target-preview.js";

/** `ACTION` stepの対象と、そのstepが適用する効果のpayloadが参照する束縛（分岐・反復の内側を含む）。 */
function collectStepTargetingBindingIds(
  steps: readonly EffectStepDefinition[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  collected: Set<TargetBindingId>,
): void {
  for (const step of steps) {
    switch (step.kind) {
      case "ACTION":
        if (step.target.kind === "BINDING") {
          collected.add(step.target.targetBindingId as TargetBindingId);
        }
        for (const action of step.actions) {
          collectBindingReferenceIds(
            effectActions.get(action.effectActionDefinitionId)?.payload,
            collected,
          );
        }
        break;
      case "BRANCH":
        collectStepTargetingBindingIds(step.thenSteps, effectActions, collected);
        collectStepTargetingBindingIds(step.elseSteps, effectActions, collected);
        break;
      case "RANDOM_BRANCH":
        for (const branch of step.branches) {
          collectStepTargetingBindingIds(branch.steps, effectActions, collected);
        }
        break;
      case "REPEAT":
        collectStepTargetingBindingIds(step.steps, effectActions, collected);
        break;
    }
  }
}

/** `ids`へ、そのselectorが`base`・`EXCLUDE_RESOLVED_UNIT`・`fallback`で推移的に参照する束縛を加える。 */
function addSelectorDependencies(
  ids: Set<TargetBindingId>,
  selectorById: ReadonlyMap<TargetBindingId, TargetSelectorDefinition>,
): void {
  // `Set`の反復は、反復中に加えた要素にも届く。
  for (const id of ids) {
    collectBindingReferenceIds(selectorById.get(id), ids);
  }
}

/**
 * R-TGT-08 / R-TGT-14: 条件（`activationCondition`・stepの各条件）からだけ直接・間接に参照され、
 * 効果の対象を決めない束縛。対象を決める束縛とは、`ACTION` stepの対象・効果payloadの参照先と、
 * それらのselectorが推移的に参照する束縛。
 * どこからも参照されない束縛は従来どおり扱う（ここには含めない）。
 */
export function collectConditionOnlyBindingIds(
  sequence: Pick<EffectSequence, "steps" | "targetBindings">,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  activationCondition: ConditionDefinition | undefined,
): ReadonlySet<TargetBindingId> {
  const targeting = new Set<TargetBindingId>();
  collectStepTargetingBindingIds(sequence.steps, effectActions, targeting);
  const selectorById = new Map(
    sequence.targetBindings.map((binding) => [binding.targetBindingId, binding.selector]),
  );
  addSelectorDependencies(targeting, selectorById);
  const referenced = new Set<TargetBindingId>();
  collectBindingReferenceIds(sequence.steps, referenced);
  collectBindingReferenceIds(activationCondition, referenced);
  addSelectorDependencies(referenced, selectorById);
  return new Set([...referenced].filter((id) => !targeting.has(id)));
}
