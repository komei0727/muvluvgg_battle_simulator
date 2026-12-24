import { describe, expect, it } from "vitest";
import { resolveCombinedExerciseReappearanceMultipliers } from "./combined-exercise-formation-policy.js";
import type { FormationInput } from "../battle/model/formation-input.js";
import type { PositionColumn } from "../catalog/definitions/catalog-enums.js";
import { createUnitDefinitionId } from "../catalog/definitions/catalog-ids.js";

const COLUMNS: readonly PositionColumn[] = ["LEFT", "CENTER", "RIGHT"];

function formation(...unitIds: readonly string[]): FormationInput {
  return {
    slots: unitIds.map((id, index) => ({
      unitDefinitionId: createUnitDefinitionId(id),
      position: { column: COLUMNS[index]!, row: "FRONT" },
    })),
    memoryDefinitionIds: [],
  };
}

describe("resolveCombinedExerciseReappearanceMultipliers (R-CEX-02)", () => {
  it("UT-R-CEX-02-001: the second appearance takes 0.5 and the third 0.01, without accumulating", () => {
    expect(
      resolveCombinedExerciseReappearanceMultipliers([
        formation("UNIT_A", "UNIT_B"),
        formation("UNIT_A", "UNIT_C"),
        formation("UNIT_A", "UNIT_C", "UNIT_B"),
      ]),
    ).toEqual([
      [1, 1],
      [0.5, 1],
      [0.01, 0.5, 0.5],
    ]);
  });

  it("UT-R-CEX-02-002: counts the formations a unit appeared in, not how far apart they are", () => {
    expect(
      resolveCombinedExerciseReappearanceMultipliers([
        formation("UNIT_A"),
        formation("UNIT_B"),
        formation("UNIT_A"),
      ]),
    ).toEqual([[1], [1], [0.5]]);
  });
});
