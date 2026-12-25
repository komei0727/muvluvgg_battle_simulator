import { describe, expect, it } from "vitest";
import { createInitialCombinedExerciseDraft } from "./combined-exercise-draft.js";
import type { CombinedExerciseDraft } from "./combined-exercise-draft.js";
import {
  COMBINED_EXERCISE_DRAFT_STORAGE_KEY,
  parseStoredCombinedExerciseDraft,
  toStoredCombinedExerciseDraft,
} from "./combined-exercise-persistence.js";
import {
  combinedExerciseReducer,
  createInitialCombinedExerciseState,
} from "./combined-exercise-reducer.js";
import type { CombinedExerciseAction } from "./combined-exercise-reducer.js";
import { TOTAL_WAR_DRAFT_STORAGE_KEY } from "../total-war/total-war-persistence.js";
import {
  EXERCISE_DRAFT_STORAGE_KEY,
  LAST_DRAFT_STORAGE_KEY,
  PERSISTENCE_SCHEMA_VERSION,
} from "../formation/persistence.js";
import { slotKeyOf } from "../formation/types.js";

/** localStorageはJSONを経由するため、`undefined`の枠は`null`になって戻る。 */
function roundTrip(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function editedDraft(): CombinedExerciseDraft {
  const actions: readonly CombinedExerciseAction[] = [
    { type: "encounterSelected", encounterId: "ENC_2" },
    { type: "unitSelected", slotKey: slotKeyOf("ally", "FRONT", 0), unitDefinitionId: "UNIT_A" },
    { type: "formationAdded" },
    { type: "unitSelected", slotKey: slotKeyOf("ally", "REAR", 2), unitDefinitionId: "UNIT_B" },
    { type: "memorySelected", side: "ally", index: 3, memoryDefinitionId: "MEM_B" },
    { type: "enhancementToggled", side: "ally", enabled: true },
    { type: "exerciseRunCountChanged", value: 40 },
    { type: "exerciseSeedChanged", value: "seed-1" },
  ];
  return actions.reduce(combinedExerciseReducer, createInitialCombinedExerciseState()).draft;
}

describe("combined exercise persistence (UI-UT-CEX-010)", () => {
  it("uses its own storage key distinct from the other modes", () => {
    expect(COMBINED_EXERCISE_DRAFT_STORAGE_KEY).toBe("mlgg:last-draft:combined-exercise");
    expect(
      new Set([
        COMBINED_EXERCISE_DRAFT_STORAGE_KEY,
        LAST_DRAFT_STORAGE_KEY,
        EXERCISE_DRAFT_STORAGE_KEY,
        TOTAL_WAR_DRAFT_STORAGE_KEY,
      ]).size,
    ).toBe(4);
  });

  it("round-trips the encounter id, the ally formations, the count and the execution input", () => {
    const draft = editedDraft();

    expect(
      parseStoredCombinedExerciseDraft(roundTrip(toStoredCombinedExerciseDraft(draft, "rev-1"))),
    ).toEqual(draft);
  });

  it("round-trips a draft whose encounter was never chosen", () => {
    const draft = createInitialCombinedExerciseDraft();

    expect(
      parseStoredCombinedExerciseDraft(roundTrip(toStoredCombinedExerciseDraft(draft))),
    ).toEqual(draft);
  });

  it("stores neither the encounter contents nor the displayed formation", () => {
    expect(Object.keys(roundTrip(toStoredCombinedExerciseDraft(editedDraft()))).toSorted()).toEqual(
      ["encounterId", "execution", "formationCount", "formations", "schemaVersion"],
    );
  });

  it("does not read an enemy formation out of stored data", () => {
    const stored = roundTrip(toStoredCombinedExerciseDraft(editedDraft()));
    const formations = stored["formations"] as { enemySlots: Record<string, unknown>[] }[];
    formations[0]!.enemySlots[0]!["unitDefinitionId"] = "UNIT_E";

    expect(parseStoredCombinedExerciseDraft(stored)).toEqual(editedDraft());
  });

  it("reads a missing execution input with its default", () => {
    const stored = roundTrip(toStoredCombinedExerciseDraft(editedDraft()));
    delete stored["execution"];

    expect(parseStoredCombinedExerciseDraft(stored)?.execution).toEqual(
      createInitialCombinedExerciseDraft().execution,
    );
  });

  it.each([
    ["schemaVersion", PERSISTENCE_SCHEMA_VERSION + 1],
    ["encounterId", 1],
    ["formations", []],
    ["formationCount", 4],
    ["execution", { mode: "UNKNOWN", runCount: 1, seed: "" }],
  ])("discards the whole draft when %s is %j", (key, value) => {
    const stored = roundTrip(toStoredCombinedExerciseDraft(editedDraft()));

    expect(parseStoredCombinedExerciseDraft({ ...stored, [key]: value })).toBeUndefined();
  });

  it("discards a non-record", () => {
    expect(parseStoredCombinedExerciseDraft(null)).toBeUndefined();
  });
});
