import { describe, expect, it } from "vitest";
import type { CombinedExerciseDraft } from "./combined-exercise-draft.js";
import { validateCombinedExerciseDraft } from "./combined-exercise-draft-validation.js";
import {
  combinedExerciseReducer,
  createInitialCombinedExerciseState,
} from "./combined-exercise-reducer.js";
import type { CombinedExerciseAction } from "./combined-exercise-reducer.js";
import { memorySlotKeyOf, slotKeyOf } from "../formation/types.js";
import type { UiColumn } from "../../entities/battle-draft.js";
import type { BattleSimulationCatalogResponse } from "../../shared/api/api-contract.js";

function catalogUnit(
  unitDefinitionId: string,
  category = "PLAYABLE",
): BattleSimulationCatalogResponse["units"][number] {
  return {
    unitDefinitionId,
    displayName: unitDefinitionId,
    characterName: unitDefinitionId,
    category,
    attribute: "CUTE",
    unitType: "ATTACKER",
    role: "PHYSICAL_ATTACKER",
    positionAptitudes: ["FRONT", "BACK"],
  };
}

const CATALOG: BattleSimulationCatalogResponse = {
  schemaVersion: 1,
  catalogRevision: "rev-1",
  units: [
    catalogUnit("UNIT_A"),
    catalogUnit("UNIT_B"),
    catalogUnit("UNIT_BOSS", "COMBINED_EXERCISE_ENEMY"),
  ],
  memories: [{ memoryDefinitionId: "MEM_1", displayName: "MEM_1" }],
  combinedExerciseEncounters: [
    {
      encounterId: "ENC_1",
      displayName: "固定編成",
      active: true,
      units: [{ unitDefinitionId: "UNIT_BOSS", position: { column: 1, row: "FRONT" }, boss: true }],
    },
  ],
};

function place(column: UiColumn, unitDefinitionId: string): CombinedExerciseAction {
  return { type: "unitSelected", slotKey: slotKeyOf("ally", "FRONT", column), unitDefinitionId };
}

const VALID: readonly CombinedExerciseAction[] = [
  { type: "encounterSelected", encounterId: "ENC_1" },
  place(0, "UNIT_A"),
];

function build(...actions: readonly CombinedExerciseAction[]): CombinedExerciseDraft {
  return actions.reduce(combinedExerciseReducer, createInitialCombinedExerciseState()).draft;
}

describe("validateCombinedExerciseDraft (UI-UT-CEX-004)", () => {
  it("accepts one ally formation against a listed encounter, without any enemy violation", () => {
    expect(validateCombinedExerciseDraft(build(...VALID), CATALOG)).toEqual([]);
  });

  it("validates only the used formations and carries the formation index", () => {
    const violations = validateCombinedExerciseDraft(
      build(...VALID, { type: "formationAdded" }),
      CATALOG,
    );

    expect(violations).toEqual([
      expect.objectContaining({
        path: "/allyFormations/1/units",
        formationIndex: 1,
        code: "UNIT_COUNT_OUT_OF_RANGE",
      }),
    ]);
  });

  it("flags a unit and a memory repeated within one formation, but not across formations", () => {
    const memory = (index: number): CombinedExerciseAction => ({
      type: "memorySelected",
      side: "ally",
      index,
      memoryDefinitionId: "MEM_1",
    });
    const violations = validateCombinedExerciseDraft(
      build(
        ...VALID,
        memory(0),
        { type: "formationAdded" },
        place(0, "UNIT_A"),
        place(2, "UNIT_A"),
        memory(0),
        memory(3),
      ),
      CATALOG,
    );

    expect(violations).toEqual([
      expect.objectContaining({
        code: "DUPLICATE_UNIT_IN_FORMATION",
        slotKey: slotKeyOf("ally", "FRONT", 2),
        formationIndex: 1,
      }),
      expect.objectContaining({
        code: "DUPLICATE_MEMORY_IN_FORMATION",
        slotKey: memorySlotKeyOf("ally", 3),
        formationIndex: 1,
      }),
    ]);
  });

  it("rejects an ally outside the PLAYABLE pool", () => {
    const violations = validateCombinedExerciseDraft(
      build(...VALID, place(1, "UNIT_BOSS")),
      CATALOG,
    );

    expect(violations).toEqual([
      expect.objectContaining({ slotKey: slotKeyOf("ally", "FRONT", 1), severity: "error" }),
    ]);
  });

  it.each([
    ["nothing is selected", undefined, CATALOG, "ENCOUNTER_NOT_SELECTED"],
    ["the selection is not listed", "ENC_GONE", CATALOG, "UNKNOWN_ENCOUNTER"],
    [
      "the list is empty",
      undefined,
      { ...CATALOG, combinedExerciseEncounters: [] },
      "NO_ENCOUNTER_AVAILABLE",
    ],
  ] as const)("reports /encounterId when %s", (_label, encounterId, catalog, code) => {
    const violations = validateCombinedExerciseDraft({ ...build(...VALID), encounterId }, catalog);

    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({ path: "/encounterId", code, severity: "error" });
    expect(violations[0]).not.toHaveProperty("formationIndex");
  });

  it("validates the run count only for a statistics run", () => {
    const invalid = { runCount: 0, seed: "" } as const;
    const draft = build(...VALID);

    expect(
      validateCombinedExerciseDraft(
        { ...draft, execution: { ...invalid, mode: "SINGLE" } },
        CATALOG,
      ),
    ).toEqual([]);
    expect(
      validateCombinedExerciseDraft(
        { ...draft, execution: { ...invalid, mode: "STATISTICS" } },
        CATALOG,
      ),
    ).toMatchObject([{ path: "/runCount", code: "RUN_COUNT_OUT_OF_RANGE" }]);
  });

  // 1試行が戦術演習より長いため、上限を別に持つ。
  it("caps the run count at 100, below the limit of the tactical exercise", () => {
    const validate = (runCount: number) =>
      validateCombinedExerciseDraft(
        { ...build(...VALID), execution: { mode: "STATISTICS", runCount, seed: "" } },
        CATALOG,
      );

    expect(validate(100)).toEqual([]);
    expect(validate(101)).toMatchObject([
      {
        path: "/runCount",
        code: "RUN_COUNT_OUT_OF_RANGE",
        message: "実行回数は1～100の整数で入力してください。",
        severity: "error",
      },
    ]);
  });
});
