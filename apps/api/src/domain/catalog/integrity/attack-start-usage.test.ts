import { describe, expect, it } from "vitest";
import { collectAttackStartEffectActionIds } from "./attack-start-usage.js";
import type { EffectActionDefinition } from "../definitions/effect-action-definition.js";
import type { DamageModConditionDefinition } from "../definitions/effect-action-payload.js";
import { createEffectActionDefinitionId } from "../definitions/catalog-ids.js";

const comparison = (evaluation?: "ATTACK_START"): DamageModConditionDefinition => ({
  kind: "HP_RATIO_COMPARISON",
  left: "OPPONENT",
  op: "GT",
  right: "EFFECT_OWNER",
  ...(evaluation !== undefined ? { evaluation } : {}),
});

const damageMod = (id: string, condition: DamageModConditionDefinition): EffectActionDefinition =>
  ({
    effectActionDefinitionId: createEffectActionDefinitionId(id),
    kind: "APPLY_DAMAGE_MOD",
    payload: { direction: "INCOMING", damageType: null, condition },
  }) as unknown as EffectActionDefinition;

describe("collectAttackStartEffectActionIds (R-DMG-04)", () => {
  it("UT-R-DMG-04-024: finds ATTACK_START inside AND/OR/NOT and ignores the default per-hit comparison", () => {
    const nested = (condition: DamageModConditionDefinition): DamageModConditionDefinition => ({
      kind: "AND",
      conditions: [
        { kind: "TRUE" },
        { kind: "OR", conditions: [{ kind: "NOT", condition }, { kind: "TRUE" }] },
      ],
    });
    const ids = collectAttackStartEffectActionIds([
      damageMod("ACT_DIRECT", comparison("ATTACK_START")),
      damageMod("ACT_NESTED", nested(comparison("ATTACK_START"))),
      damageMod("ACT_PER_HIT", nested(comparison())),
      damageMod("ACT_ALWAYS", { kind: "TRUE" }),
    ]);
    expect([...ids]).toEqual(["ACT_DIRECT", "ACT_NESTED"]);
  });
});
