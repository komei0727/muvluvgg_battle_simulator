import { describe, expect, it, vi } from "vitest";
import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";
import { evaluateConditionLogic, type ConditionTruth } from "./condition-logic.js";

function leaf(truth: ConditionTruth): ConditionDefinition {
  return { kind: "EVENT_PAYLOAD", field: truth, op: "EQ", value: true };
}

const byName = vi.fn(
  (condition: ConditionDefinition) => (condition as { field: string }).field as ConditionTruth,
);

function evaluate(condition: ConditionDefinition): ConditionTruth {
  byName.mockClear();
  return evaluateConditionLogic(condition, byName);
}

const TRUTHS = ["TRUE", "FALSE", "UNKNOWN"] as const;

describe("evaluateConditionLogic (R-SKL-06 三値論理)", () => {
  it("UT-R-SKL-06-089: ANDは1つでもFALSEならFALSE、それ以外で1つでもUNKNOWNならUNKNOWN", () => {
    for (const left of TRUTHS) {
      for (const right of TRUTHS) {
        const expected = [left, right].includes("FALSE")
          ? "FALSE"
          : [left, right].includes("UNKNOWN")
            ? "UNKNOWN"
            : "TRUE";
        expect(
          evaluate({ kind: "AND", conditions: [leaf(left), leaf(right)] }),
          `${left} AND ${right}`,
        ).toBe(expected);
      }
    }
  });

  it("UT-R-SKL-06-090: ORは1つでもTRUEならTRUE、それ以外で1つでもUNKNOWNならUNKNOWN", () => {
    for (const left of TRUTHS) {
      for (const right of TRUTHS) {
        const expected = [left, right].includes("TRUE")
          ? "TRUE"
          : [left, right].includes("UNKNOWN")
            ? "UNKNOWN"
            : "FALSE";
        expect(
          evaluate({ kind: "OR", conditions: [leaf(left), leaf(right)] }),
          `${left} OR ${right}`,
        ).toBe(expected);
      }
    }
  });

  it("UT-R-SKL-06-091: NOTは真偽を反転し、UNKNOWNは入れ子でもUNKNOWNのまま残す", () => {
    expect(evaluate({ kind: "NOT", condition: leaf("TRUE") })).toBe("FALSE");
    expect(evaluate({ kind: "NOT", condition: leaf("FALSE") })).toBe("TRUE");
    expect(evaluate({ kind: "NOT", condition: { kind: "NOT", condition: leaf("UNKNOWN") } })).toBe(
      "UNKNOWN",
    );
  });

  it("UT-R-SKL-06-092: 結果が決まった時点で残りの条件を評価せず、UNKNOWNでは打ち切らない", () => {
    evaluate({ kind: "AND", conditions: [leaf("FALSE"), leaf("TRUE")] });
    expect(byName).toHaveBeenCalledTimes(1);
    evaluate({ kind: "OR", conditions: [leaf("TRUE"), leaf("FALSE")] });
    expect(byName).toHaveBeenCalledTimes(1);
    evaluate({ kind: "AND", conditions: [leaf("UNKNOWN"), leaf("FALSE")] });
    expect(byName).toHaveBeenCalledTimes(2);
  });
});
