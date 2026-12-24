import type { EffectActionDefinitionId } from "../definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../definitions/effect-action-definition.js";
import { walkDefinition } from "../definitions/definition-walk.js";

/**
 * R-DMG-04: 攻撃開始時のHP割合（`HP_RATIO_COMPARISON`の`evaluation: ATTACK_START`）を読む効果。
 * 複合条件の内側も対象にする。戦闘側はこの集合との照合だけで記録の要否を決め、定義を
 * 走査し直さない。
 */
export function collectAttackStartEffectActionIds(
  effectActions: Iterable<EffectActionDefinition>,
): ReadonlySet<EffectActionDefinitionId> {
  const ids = new Set<EffectActionDefinitionId>();
  for (const effectAction of effectActions) {
    walkDefinition(effectAction, "", (node) => {
      if (node["kind"] === "HP_RATIO_COMPARISON" && node["evaluation"] === "ATTACK_START") {
        ids.add(effectAction.effectActionDefinitionId);
      }
    });
  }
  return ids;
}
