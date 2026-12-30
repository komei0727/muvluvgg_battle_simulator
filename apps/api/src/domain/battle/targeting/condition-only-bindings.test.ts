import { describe, expect, it } from "vitest";
import { createTargetBindingId } from "../../catalog/definitions/catalog-ids.js";
import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";
import type { TargetBindingDefinition } from "../../catalog/definitions/effect-sequence.js";
import type { TargetSelectorDefinition } from "../../catalog/definitions/target-selector-definition.js";
import { collectConditionOnlyBindingIds } from "./condition-only-bindings.js";

const BASE = createTargetBindingId("TGT_BASE");
const MIDDLE = createTargetBindingId("TGT_MIDDLE");
const COUNT = createTargetBindingId("TGT_COUNT");
const ATTACK = createTargetBindingId("TGT_ATTACK");

const select = (overrides: Partial<TargetSelectorDefinition> = {}): TargetSelectorDefinition => ({
  kind: "SELECT",
  side: "ENEMY",
  count: 1,
  filters: [],
  order: ["DEFAULT"],
  includeDefeated: false,
  ...overrides,
});
const derivedFrom = (targetBindingId: typeof BASE): TargetSelectorDefinition => ({
  kind: "BINDING_DERIVED",
  side: "ENEMY",
  base: { kind: "BINDING", targetBindingId },
  area: { kind: "SAME_ROW_AS_BASE", includeBase: true },
  filters: [],
  order: ["DEFAULT"],
  includeDefeated: false,
});
const excluding = (targetBindingId: typeof BASE): TargetSelectorDefinition =>
  select({
    filters: [{ kind: "EXCLUDE_RESOLVED_UNIT", reference: { kind: "BINDING", targetBindingId } }],
  });
const counting: ConditionDefinition = {
  kind: "TARGET_SET_COUNT",
  target: { kind: "BINDING", targetBindingId: COUNT },
  countOf: "ALIVE",
  op: "GTE",
  value: 1,
};

function conditionOnly(
  bindings: readonly (readonly [typeof BASE, TargetSelectorDefinition])[],
  placement: "ACTIVATION" | "STEP" | "NONE" = "ACTIVATION",
): readonly string[] {
  const targetBindings: readonly TargetBindingDefinition[] = bindings.map(
    ([targetBindingId, selector]) => ({ targetBindingId, selector }),
  );
  return [
    ...collectConditionOnlyBindingIds(
      {
        targetBindings,
        steps: [
          {
            kind: "ACTION",
            stepCondition: placement === "STEP" ? counting : { kind: "TRUE" },
            targetCondition: { kind: "TRUE" },
            target: { kind: "BINDING", targetBindingId: ATTACK },
            actions: [],
          },
        ],
      },
      new Map(),
      placement === "ACTIVATION" ? counting : undefined,
    ),
  ].sort();
}

describe("collectConditionOnlyBindingIds", () => {
  const dependencies = [
    ["base", derivedFrom(BASE)],
    ["EXCLUDE_RESOLVED_UNIT", excluding(BASE)],
    ["fallback", select({ fallback: derivedFrom(BASE) })],
  ] as const;

  it.each(
    dependencies.flatMap(([dependency, selector]) =>
      (["ACTIVATION", "STEP"] as const).map((placement) => ({ dependency, selector, placement })),
    ),
  )(
    "UT-R-TGT-08-012 [R-TGT-08, R-TGT-14]: $placement の条件が$dependency を通して参照する束縛も、条件だけが参照する束縛とする",
    ({ selector, placement }) => {
      expect(
        conditionOnly(
          [
            [BASE, select()],
            [COUNT, selector],
            [ATTACK, select()],
          ],
          placement,
        ),
      ).toEqual([BASE, COUNT]);
    },
  );

  it("UT-R-TGT-08-013 [R-TGT-08]: 依存先は2段以上でもたどる", () => {
    expect(
      conditionOnly([
        [BASE, select()],
        [MIDDLE, derivedFrom(BASE)],
        [COUNT, excluding(MIDDLE)],
        [ATTACK, select()],
      ]),
    ).toEqual([BASE, COUNT, MIDDLE]);
  });

  it("UT-R-TGT-08-014 [R-TGT-08]: 条件から間接参照されても、効果の対象も決める束縛は含めない", () => {
    expect(
      conditionOnly([
        [BASE, select()],
        [COUNT, derivedFrom(BASE)],
        [ATTACK, excluding(BASE)],
      ]),
    ).toEqual([COUNT]);
  });

  it("UT-R-TGT-08-015 [R-TGT-08]: 条件からも効果からも参照されない束縛と、その依存先は含めない", () => {
    expect(
      conditionOnly(
        [
          [BASE, select()],
          [COUNT, derivedFrom(BASE)],
          [ATTACK, select()],
        ],
        "NONE",
      ),
    ).toEqual([]);
  });
});
