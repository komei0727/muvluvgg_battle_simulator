import { describe, expect, it } from "vitest";
import { satisfiesEffectCount } from "./applied-effect-query.js";
import type { AppliedEffect } from "./applied-effect.js";
import {
  NUMERIC_COMPARISON_OPERATORS,
  compareNumbers,
} from "../../catalog/definitions/numeric-comparison.js";
import { testBattleUnit } from "../../../testing/fixtures/battle-actors.js";

const HOLDER = testBattleUnit({ battleUnitId: "U_HOLDER", unitDefinitionId: "UNIT_HOLDER" });

describe("satisfiesEffectCount", () => {
  it("UT-R-EFF-02-037 [R-EFF-02]: 走査を途中で打ち切っても、一致する効果を全件数えてから比べた結果と一致する", () => {
    for (let matching = 0; matching <= 4; matching++) {
      // 一致しない効果を挟み、保持数ではなく一致数で打ち切ることも確かめる。
      const appliedEffects = Array.from({ length: matching }, () => [
        { categories: ["DEBUFF"] },
        { categories: ["BUFF"] },
      ]).flat() as unknown as readonly AppliedEffect[];
      const holder = { ...HOLDER, appliedEffects };
      for (const op of NUMERIC_COMPARISON_OPERATORS) {
        for (let value = 0; value <= 5; value++) {
          expect(
            satisfiesEffectCount(holder, {
              kind: "TARGET_EFFECT_COUNT",
              target: { kind: "SELF" },
              categories: ["BUFF"],
              op,
              value,
            }),
            `${matching} ${op} ${value}`,
          ).toBe(compareNumbers(matching, op, value));
        }
      }
    }
  });
});
