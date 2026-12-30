import type { EffectStepDefinition } from "../../catalog/definitions/effect-sequence.js";
import type { TargetReference } from "../../catalog/definitions/references.js";

/** 効果の適用先になり得る対象参照を、条件評価も乱数消費も行わずに定義順で集める。 */
export function collectStepTargets(step: EffectStepDefinition): readonly TargetReference[] {
  switch (step.kind) {
    case "ACTION":
      return [step.target];
    case "BRANCH":
      return [...step.thenSteps, ...step.elseSteps].flatMap(collectStepTargets);
    case "RANDOM_BRANCH":
      return step.branches.flatMap((branch) => branch.steps.flatMap(collectStepTargets));
    case "REPEAT":
      return step.steps.flatMap(collectStepTargets);
  }
}
