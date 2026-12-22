import { describe, expect, it } from "vitest";
import { sequenceContainsAttack } from "./attack-sequence.js";
import { createEffectActionDefinition } from "./effect-action-definition-factory.js";
import { createEffectSequence } from "./effect-sequence.js";

const damage = createEffectActionDefinition(
  {
    effectActionDefinitionId: "ACT_HIT",
    kind: "DAMAGE",
    payload: {
      damageType: "PHYSICAL",
      formula: { kind: "SKILL_POWER", power: 1 },
      hitCount: 1,
      critical: { mode: "NORMAL" },
    },
  },
  "effectAction",
);
const heal = createEffectActionDefinition(
  {
    effectActionDefinitionId: "ACT_HIT",
    kind: "HEAL",
    payload: { formula: { kind: "CONSTANT", value: 1 }, distribution: "NONE", overheal: "DISCARD" },
  },
  "effectAction",
);

describe("sequenceContainsAttack (R-ATM-02 攻撃を含むスキル)", () => {
  it("UT-R-ATM-02-010: 同じstep列でも参照先の効果定義が違えば、前に求めた値を使い回さない", () => {
    const { steps } = createEffectSequence(
      {
        targetBindings: [
          { targetBindingId: "TGT_MAIN", selector: { kind: "SELECT", side: "ENEMY", count: 1 } },
        ],
        steps: [
          {
            kind: "ACTION",
            target: { kind: "BINDING", targetBindingId: "TGT_MAIN" },
            actions: [{ effectActionDefinitionId: "ACT_HIT" }],
          },
        ],
      },
      "resolution",
    );
    const withDamage = new Map([[damage.effectActionDefinitionId, damage]]);
    const withHeal = new Map([[heal.effectActionDefinitionId, heal]]);
    expect(sequenceContainsAttack(steps, withDamage)).toBe(true);
    expect(sequenceContainsAttack(steps, withHeal)).toBe(false);
    expect(sequenceContainsAttack(steps, new Map(withDamage))).toBe(true);
  });
});
