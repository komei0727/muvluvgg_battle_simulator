import { describe, expect, it } from "vitest";
import {
  combinedExerciseReducer,
  createInitialCombinedExerciseState,
} from "./combined-exercise-reducer.js";
import type { CombinedExerciseAction, CombinedExerciseState } from "./combined-exercise-reducer.js";
import type { FormationIndex } from "../total-war/total-war-draft.js";
import { createInitialDraft, slotKeyOf } from "../formation/types.js";

const FRONT_0 = slotKeyOf("ally", "FRONT", 0);
const FRONT_1 = slotKeyOf("ally", "FRONT", 1);
const ENEMY_FRONT_0 = slotKeyOf("enemy", "FRONT", 0);

function apply(...actions: readonly CombinedExerciseAction[]): CombinedExerciseState {
  return actions.reduce(combinedExerciseReducer, createInitialCombinedExerciseState());
}

function select(slotKey: string, unitDefinitionId: string): CombinedExerciseAction {
  return { type: "unitSelected", slotKey, unitDefinitionId };
}

function unitAt(state: CombinedExerciseState, index: FormationIndex, slotKey: string) {
  return state.draft.formations[index].allySlots.find((slot) => slot.slotKey === slotKey)
    ?.unitDefinitionId;
}

describe("combinedExerciseReducer — routing (UI-UT-CEX-001)", () => {
  it("sends ally unit and memory actions only to the active formation", () => {
    const state = apply(
      select(FRONT_0, "UNIT_1"),
      { type: "formationAdded" },
      select(FRONT_0, "UNIT_2"),
      { type: "memorySelected", side: "ally", index: 1, memoryDefinitionId: "MEM_2" },
    );

    expect(state.activeFormation).toBe(1);
    expect(unitAt(state, 0, FRONT_0)).toBe("UNIT_1");
    expect(unitAt(state, 1, FRONT_0)).toBe("UNIT_2");
    expect(state.draft.formations[0].allyMemoryDefinitionIds[1]).toBeUndefined();
    expect(state.draft.formations[1].allyMemoryDefinitionIds[1]).toBe("MEM_2");
  });

  it("applies the ally enhancement toggle to all three formations", () => {
    const state = apply({ type: "enhancementToggled", side: "ally", enabled: true });

    expect(state.draft.formations.map((draft) => draft.allyEnhancement.enabled)).toEqual([
      true,
      true,
      true,
    ]);
  });

  it.each<CombinedExerciseAction>([
    select(ENEMY_FRONT_0, "UNIT_E"),
    { type: "unitMoved", fromSlotKey: ENEMY_FRONT_0, toSlotKey: slotKeyOf("enemy", "REAR", 0) },
    { type: "memorySelected", side: "enemy", index: 0, memoryDefinitionId: "MEM_E" },
    { type: "enhancementToggled", side: "enemy", enabled: true },
    {
      type: "sideFormationLoaded",
      side: "enemy",
      slots: [{ row: "FRONT", column: 0, unitDefinitionId: "UNIT_E" }],
      memoryDefinitionIds: [],
    },
    select("unknown:FRONT:0", "UNIT_A"),
    { type: "turnLimitChanged", value: 3 },
    { type: "logLevelChanged", value: "SUMMARY" },
    { type: "unknownDefinitionsCleared", slotKeys: [FRONT_0] },
  ])("ignores $type that is not an ally formation edit", (action) => {
    const state = apply(select(FRONT_0, "UNIT_1"));

    expect(combinedExerciseReducer(state, action)).toBe(state);
  });

  it("writes exercise execution actions to the execution input only", () => {
    const before = apply(select(FRONT_0, "UNIT_1"));
    const actions: readonly CombinedExerciseAction[] = [
      { type: "exerciseExecutionModeChanged", value: "STATISTICS" },
      { type: "exerciseRunCountChanged", value: 40 },
      { type: "exerciseSeedChanged", value: "seed-1" },
    ];
    const state = actions.reduce(combinedExerciseReducer, before);

    expect(state.draft.execution).toEqual({ mode: "STATISTICS", runCount: 40, seed: "seed-1" });
    expect(state.draft.formations).toBe(before.draft.formations);
  });
});

describe("combinedExerciseReducer — formations and encounter (UI-UT-CEX-002)", () => {
  function threeFormations(): CombinedExerciseState {
    return apply(
      select(FRONT_0, "UNIT_1"),
      { type: "formationAdded" },
      select(FRONT_0, "UNIT_2"),
      { type: "formationAdded" },
      select(FRONT_0, "UNIT_3"),
    );
  }

  it("adds an empty formation up to three and activates it", () => {
    const state = threeFormations();

    expect(state.draft.formationCount).toBe(3);
    expect(state.activeFormation).toBe(2);
    expect(combinedExerciseReducer(state, { type: "formationAdded" })).toBe(state);
  });

  it("removes the displayed formation, shifting the later ones forward", () => {
    const removed = [
      { type: "formationActivated", index: 0 },
      { type: "formationRemoved" },
    ] as const;
    const state = removed.reduce(combinedExerciseReducer, threeFormations());

    expect(state.draft.formationCount).toBe(2);
    expect(state.activeFormation).toBe(0);
    expect([
      unitAt(state, 0, FRONT_0),
      unitAt(state, 1, FRONT_0),
      unitAt(state, 2, FRONT_0),
    ]).toEqual(["UNIT_2", "UNIT_3", undefined]);
  });

  it("keeps the only formation and ignores activating an unused one", () => {
    const state = apply();

    expect(combinedExerciseReducer(state, { type: "formationRemoved" })).toBe(state);
    expect(combinedExerciseReducer(state, { type: "formationActivated", index: 1 })).toBe(state);
  });

  it("changes only the encounter on encounterSelected", () => {
    const before = threeFormations();
    const state = combinedExerciseReducer(before, {
      type: "encounterSelected",
      encounterId: "ENC_2",
    });

    expect(state.draft).toEqual({ ...before.draft, encounterId: "ENC_2" });
    expect(state.draft.formations).toBe(before.draft.formations);
    expect(state.activeFormation).toBe(before.activeFormation);
  });

  it("resets the allies to one empty formation while keeping the encounter", () => {
    const actions: readonly CombinedExerciseAction[] = [
      { type: "encounterSelected", encounterId: "ENC_2" },
      { type: "exerciseSeedChanged", value: "seed-1" },
      { type: "draftReset" },
    ];
    const state = actions.reduce(combinedExerciseReducer, threeFormations());

    expect(state).toEqual({
      draft: { ...createInitialCombinedExerciseState().draft, encounterId: "ENC_2" },
      activeFormation: 0,
    });
  });

  it("clears unknown definitions per formation", () => {
    const state = combinedExerciseReducer(threeFormations(), {
      type: "unknownDefinitionsClearedByFormation",
      slotKeys: { 0: [], 1: [FRONT_0], 2: [FRONT_1] },
    });

    expect([
      unitAt(state, 0, FRONT_0),
      unitAt(state, 1, FRONT_0),
      unitAt(state, 2, FRONT_0),
    ]).toEqual(["UNIT_1", undefined, "UNIT_3"]);
  });

  // UI-CMP-059/060: 敵の編成を持たない。
  it("never fills the enemy side of the drafts", () => {
    const { enemySlots } = createInitialDraft();

    for (const draft of threeFormations().draft.formations) {
      expect(draft.enemySlots).toEqual(enemySlots);
    }
  });
});
