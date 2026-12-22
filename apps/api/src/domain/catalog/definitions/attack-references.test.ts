import { describe, expect, it } from "vitest";
import { attackReferences } from "./attack-references.js";
import type { AttackKey } from "./catalog-ids.js";
import { createEffectSequence } from "./effect-sequence.js";

const BASE = { kind: "BINDING", targetBindingId: "TGT_BASE" };
const hit = (attackKey?: string) => ({
  kind: "ACTION",
  target: BASE,
  actions: [
    { effectActionDefinitionId: "ACT_HIT", ...(attackKey === undefined ? {} : { attackKey }) },
  ],
});

describe("攻撃ごとのDAMAGE参照の位置 (B37)", () => {
  it("UT-CAT-ATK-013: 参照の位置と、それを囲む分岐・繰り返しを外側から順に求める", () => {
    const { steps } = createEffectSequence(
      {
        targetBindings: [
          { targetBindingId: "TGT_BASE", selector: { kind: "SELECT", side: "ENEMY", count: 1 } },
        ],
        attacks: [{ attackKey: "MAIN", attackType: "SINGLE", origin: BASE }],
        steps: [
          hit("MAIN"),
          {
            kind: "REPEAT",
            count: 2,
            steps: [
              {
                kind: "RANDOM_BRANCH",
                mode: "WEIGHTED_ONE",
                branches: [
                  { weight: 1, steps: [] },
                  { weight: 1, steps: [hit("MAIN")] },
                ],
              },
            ],
          },
          hit(),
        ],
      },
      "resolution",
    );
    const references = attackReferences(steps);
    expect([...references.keys()]).toEqual(["MAIN"]);
    expect(
      references.get("MAIN" as AttackKey)?.map(({ path, enclosing }) => ({ path, enclosing })),
    ).toEqual([
      { path: "steps[0].actions[0]", enclosing: [] },
      {
        path: "steps[1].steps[0].branches[1].steps[0].actions[0]",
        enclosing: [
          { kind: "REPEAT", path: "steps[1]", childPath: "steps[1].steps" },
          {
            kind: "RANDOM_BRANCH",
            path: "steps[1].steps[0]",
            childPath: "steps[1].steps[0].branches[1].steps",
          },
        ],
      },
    ]);
    expect(attackReferences(steps)).toBe(references);
  });
});
