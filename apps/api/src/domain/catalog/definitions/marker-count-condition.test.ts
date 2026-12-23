import { describe, expect, it } from "vitest";
import { createConditionDefinition } from "./condition-definition.js";
import { createEffectActionDefinition } from "./effect-action-definition-factory.js";
import { createTargetFilterDefinition } from "./target-selector-definition.js";
import { DomainValidationError } from "../../shared/errors.js";

/** 所持数の比較を受け取る3種類の所持条件。検証は同じ規則でなければならない。 */
const CONSUMERS = {
  TARGET_HAS_MARKER: (countCondition: never) =>
    createConditionDefinition(
      {
        kind: "NOT",
        condition: {
          kind: "TARGET_HAS_MARKER",
          target: { kind: "SELF" },
          markerId: "MARKER_X",
          countCondition,
        },
      },
      "condition",
      undefined,
    ),
  HAS_MARKER: (countCondition: never) =>
    createTargetFilterDefinition(
      { kind: "HAS_MARKER", markerId: "MARKER_X", countCondition },
      "filter",
    ),
  UNIT_HAS_MARKER: (countCondition: never) =>
    createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_GUARD",
        kind: "APPLY_DAMAGE_MOD",
        payload: {
          direction: "INCOMING",
          damageType: null,
          formula: { kind: "CONSTANT", value: -0.1 },
          condition: {
            kind: "UNIT_HAS_MARKER",
            unit: "OPPONENT",
            markerId: "MARKER_X",
            countCondition,
          },
          stacking: { mode: "STACKABLE" },
          duration: { dispellable: true, linkedEffectGroupId: null },
        },
      },
      "effectAction",
    ),
};

function expectSameCountRule(create: (countCondition: never) => unknown): void {
  const attempt = (op: unknown, value: unknown) => () => create({ op, value } as never);
  for (const op of ["GT", "GTE", "LT", "LTE", "EQ", "NEQ"]) {
    expect(attempt(op, 3), op).not.toThrow();
  }
  for (const [op, value] of [
    ["GT", 0],
    ["GTE", 0],
    ["NEQ", 0],
    ["LTE", 1],
  ] as const) {
    expect(attempt(op, value), `${op} ${value}`).not.toThrow();
  }
  for (const [op, value] of [
    ["IN", 3],
    ["CONTAINS", 3],
    ["GTE", -1],
    ["GTE", 1.5],
    ["GTE", undefined],
    ["GTE", "3"],
    ["EQ", 0],
    ["LT", 0],
    ["LTE", 0],
    ["LT", 1],
  ] as const) {
    expect(attempt(op, value), `${op} ${String(value)}`).toThrow(DomainValidationError);
    expect(attempt(op, value), `${op} ${String(value)}`).toThrow(/countCondition/);
  }
}

describe("createMarkerCountCondition", () => {
  it("UT-CAT-COND-077 [R-EFF-10]: TARGET_HAS_MARKERは数値比較6種と0以上の整数だけを受理し、所持を前提に成立しない比較を拒否する", () => {
    expectSameCountRule(CONSUMERS.TARGET_HAS_MARKER);
  });

  it("UT-CAT-COND-078 [R-EFF-10]: HAS_MARKERは数値比較6種と0以上の整数だけを受理し、所持を前提に成立しない比較を拒否する", () => {
    expectSameCountRule(CONSUMERS.HAS_MARKER);
  });

  it("UT-CAT-COND-079 [R-EFF-10]: UNIT_HAS_MARKERは数値比較6種と0以上の整数だけを受理し、所持を前提に成立しない比較を拒否する", () => {
    expectSameCountRule(CONSUMERS.UNIT_HAS_MARKER);
  });
});
