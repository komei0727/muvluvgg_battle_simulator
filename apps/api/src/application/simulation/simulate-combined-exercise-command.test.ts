import { describe, expect, it } from "vitest";
import {
  validateCombinedExerciseCommandShape,
  type SimulateCombinedExerciseCommand,
} from "./simulate-combined-exercise-command.js";
import type { FormationInput } from "./simulate-battle-command.js";
import {
  createEncounterId,
  createMemoryDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import { formationSlot } from "../../testing/scenario/definition-builders.js";

function formation(unitIds: readonly string[], memoryIds: readonly string[] = []): FormationInput {
  return {
    slots: unitIds.map((unitId, index) =>
      formationSlot(unitId, (index % 3) as 0 | 1 | 2, index < 3 ? "FRONT" : "REAR"),
    ),
    memoryDefinitionIds: memoryIds.map((memoryId) => createMemoryDefinitionId(memoryId)),
  };
}

function command(
  overrides: Partial<SimulateCombinedExerciseCommand> = {},
): SimulateCombinedExerciseCommand {
  return {
    allyFormations: [formation(["UNIT_A"])],
    encounterId: createEncounterId("ENC_1"),
    logLevel: "SUMMARY",
    ...overrides,
  };
}

describe("validateCombinedExerciseCommandShape", () => {
  it("UT-CEXCOMMAND-001 [R-CEX-01] (R-CEX-01 #1・#3): accepts one to three ally formations, including the same unit and memory in different formations", () => {
    expect(validateCombinedExerciseCommandShape(command())).toEqual([]);
    expect(
      validateCombinedExerciseCommandShape(
        command({
          allyFormations: [
            formation(["UNIT_A"], ["MEM_1"]),
            formation(["UNIT_A"], ["MEM_1"]),
            formation(["UNIT_A"], ["MEM_1"]),
          ],
        }),
      ),
    ).toEqual([]);
  });

  it.each([0, 4])(
    "UT-CEXCOMMAND-002 [R-CEX-01] (R-CEX-01 #1): rejects %i ally formations with the path of the whole list",
    (count) => {
      const violations = validateCombinedExerciseCommandShape(
        command({ allyFormations: Array.from({ length: count }, () => formation(["UNIT_A"])) }),
      );

      expect(violations).toEqual([expect.objectContaining({ path: "allyFormations" })]);
    },
  );

  it("UT-CEXCOMMAND-003 [R-CEX-01] (R-CEX-01 #3): rejects the same unit or the same memory twice within one formation, with indexed paths and the rule id", () => {
    const violations = validateCombinedExerciseCommandShape(
      command({
        allyFormations: [
          formation(["UNIT_A"]),
          formation(["UNIT_A", "UNIT_C", "UNIT_A"], ["MEM_1", "MEM_2", "MEM_1"]),
        ],
      }),
    );

    expect(violations).toEqual([
      expect.objectContaining({
        path: "allyFormations[1].slots[2].unitDefinitionId",
        definitionId: "UNIT_A",
        ruleId: "R-CEX-01",
      }),
      expect.objectContaining({
        path: "allyFormations[1].memoryDefinitionIds[2]",
        definitionId: "MEM_1",
        ruleId: "R-CEX-01",
      }),
    ]);
  });

  it("UT-CEXCOMMAND-004 [R-CEX-01, R-FRM-01] (R-CEX-01 #2): applies the normal formation shape rules to every formation and collects all violations", () => {
    const violations = validateCombinedExerciseCommandShape(
      command({
        allyFormations: [
          formation([]),
          formation(["UNIT_A", "UNIT_B", "UNIT_C", "UNIT_D", "UNIT_E", "UNIT_F"]),
        ],
        logLevel: "DIAGNOSTIC" as SimulateCombinedExerciseCommand["logLevel"],
      }),
    );

    expect(violations.map((violation) => violation.path)).toEqual(
      expect.arrayContaining(["allyFormations[0].slots", "allyFormations[1].slots", "logLevel"]),
    );
  });
});
