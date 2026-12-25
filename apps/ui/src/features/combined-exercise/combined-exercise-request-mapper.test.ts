import { describe, expect, it } from "vitest";
import {
  buildCombinedExerciseRequest,
  mapCombinedExerciseServerViolations,
} from "./combined-exercise-request-mapper.js";
import {
  combinedExerciseReducer,
  createInitialCombinedExerciseState,
} from "./combined-exercise-reducer.js";
import type { CombinedExerciseAction } from "./combined-exercise-reducer.js";
import { memorySlotKeyOf, slotKeyOf } from "../formation/types.js";
import type { UiColumn, UiRow } from "../../entities/battle-draft.js";
import invalidCommandFixture from "../../test/fixtures/combined-exercise-error-invalid-command.json";

function place(row: UiRow, column: UiColumn, unitDefinitionId: string): CombinedExerciseAction {
  return { type: "unitSelected", slotKey: slotKeyOf("ally", row, column), unitDefinitionId };
}

function build(...actions: readonly CombinedExerciseAction[]) {
  return actions.reduce(combinedExerciseReducer, createInitialCombinedExerciseState()).draft;
}

const TWO_FORMATIONS: readonly CombinedExerciseAction[] = [
  { type: "encounterSelected", encounterId: "ENC_1" },
  place("FRONT", 1, "UNIT_A"),
  { type: "formationAdded" },
  place("REAR", 2, "UNIT_B"),
  place("FRONT", 0, "UNIT_A"),
  { type: "memorySelected", side: "ally", index: 4, memoryDefinitionId: "MEM_1" },
];

// UI-API-058。
describe("buildCombinedExerciseRequest (UI-UT-CEX-006)", () => {
  it("sends only the used ally formations and the encounter id, always as DETAILED", () => {
    const result = buildCombinedExerciseRequest(build(...TWO_FORMATIONS));

    expect(result.ok && result.request).toEqual({
      allyFormations: [
        {
          units: [{ unitDefinitionId: "UNIT_A", position: { column: 1, row: "FRONT" } }],
          memoryDefinitionIds: [],
        },
        {
          units: [
            { unitDefinitionId: "UNIT_A", position: { column: 0, row: "FRONT" } },
            { unitDefinitionId: "UNIT_B", position: { column: 2, row: "REAR" } },
          ],
          memoryDefinitionIds: ["MEM_1"],
        },
      ],
      encounterId: "ENC_1",
      options: { logLevel: "DETAILED" },
    });
  });

  it("does not build without an encounter", () => {
    expect(buildCombinedExerciseRequest(build(place("FRONT", 0, "UNIT_A"))).ok).toBe(false);
  });
});

// UI-API-061。
describe("mapCombinedExerciseServerViolations", () => {
  function map(path: string) {
    const result = buildCombinedExerciseRequest(build(...TWO_FORMATIONS));
    if (!result.ok) {
      throw new Error("the draft must build");
    }
    return mapCombinedExerciseServerViolations(
      [{ path, message: "invalid" }],
      result.formationSlotMaps,
    )[0];
  }

  it("maps unit and memory paths to the slot of the submitted formation", () => {
    expect(map("/allyFormations/1/units/1/position")).toMatchObject({
      slotKey: slotKeyOf("ally", "REAR", 2),
      formationIndex: 1,
    });
    expect(map("/allyFormations/1/memoryDefinitionIds/0")).toMatchObject({
      slotKey: memorySlotKeyOf("ally", 4),
      formationIndex: 1,
    });
  });

  it("maps the real HTTP 422 fixture to the second unit of formation 2", () => {
    const { path } = invalidCommandFixture.body.error.violations[0]!;

    expect(map(path)).toMatchObject({ slotKey: slotKeyOf("ally", "REAR", 2), formationIndex: 1 });
  });

  it("keeps /encounterId as a violation without a slot or a formation", () => {
    expect(map("/encounterId")).toEqual({
      path: "/encounterId",
      code: "SERVER_VIOLATION",
      message: "invalid",
      severity: "error",
    });
  });
});
