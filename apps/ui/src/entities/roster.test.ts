import { describe, expect, it } from "vitest";
import {
  formationHeadingAt,
  isCombinedExerciseRosterEntry,
  isTotalWarRosterEntry,
  selectRosterOf,
} from "./roster.js";
import type { CombinedExerciseRosterEntry, RosterEntry, TotalWarRosterEntry } from "./roster.js";

function combined(
  battleUnitId: string,
  formationNumber: number,
  side = "ALLY",
): CombinedExerciseRosterEntry {
  return {
    battleUnitId,
    unitDefinitionId: "UNIT_A",
    side,
    displayName: "アルファ",
    formationNumber,
    appearanceNumber: 1,
    boss: false,
  };
}

function totalWar(battleUnitId: string, formationNumber: number): TotalWarRosterEntry {
  return {
    battleUnitId,
    unitDefinitionId: "UNIT_A",
    side: "ALLY",
    displayName: "アルファ",
    formationNumber,
    reappearance: false,
    deployed: true,
  };
}

const plain: RosterEntry = {
  battleUnitId: "ally:1",
  unitDefinitionId: "UNIT_A",
  side: "ALLY",
  displayName: "アルファ",
};

describe("selectRosterOf (UI-UT-TWR-015)", () => {
  it("builds the Roster from any unit list in its order, falling back to the definition ID", () => {
    const roster = selectRosterOf(
      [
        { battleUnitId: "ally:2", unitDefinitionId: "UNIT_A", side: "ALLY" },
        { battleUnitId: "ally:1", unitDefinitionId: "UNIT_X", side: "ALLY" },
      ],
      { units: [{ unitDefinitionId: "UNIT_A", displayName: "アルファ" }] },
    );

    expect(roster.map((entry) => [entry.battleUnitId, entry.displayName])).toEqual([
      ["ally:2", "アルファ"],
      ["ally:1", "UNIT_X"],
    ]);
  });
});

describe("isTotalWarRosterEntry", () => {
  it("tells total war entries from regular ones", () => {
    expect(isTotalWarRosterEntry(totalWar("ally:1", 1))).toBe(true);
    expect(isTotalWarRosterEntry(plain)).toBe(false);
  });
});

describe("isCombinedExerciseRosterEntry", () => {
  it("tells combined exercise entries from regular and total war ones", () => {
    expect(isCombinedExerciseRosterEntry(combined("ally:1", 1))).toBe(true);
    expect(isTotalWarRosterEntry(combined("ally:1", 1))).toBe(false);
    expect(isCombinedExerciseRosterEntry(totalWar("ally:1", 1))).toBe(false);
    expect(isCombinedExerciseRosterEntry(plain)).toBe(false);
  });
});

describe("formationHeadingAt", () => {
  it("separates only the allies of a combined exercise, whose enemies are one fixed formation", () => {
    const rows = [combined("ally:1", 1), combined("ally:2", 2), combined("enemy:1", 1, "ENEMY")];
    expect(rows.map((_, index) => formationHeadingAt(rows, index))).toEqual([1, 2, undefined]);
  });

  const entries = [totalWar("ally:1", 1), totalWar("ally:2", 1), totalWar("ally:3", 2)];

  it("returns the formation number where the formation changes", () => {
    expect(entries.map((_, index) => formationHeadingAt(entries, index))).toEqual([
      1,
      undefined,
      2,
    ]);
  });

  it("returns nothing for regular entries and out-of-range indices", () => {
    expect(formationHeadingAt([plain], 0)).toBeUndefined();
    expect(formationHeadingAt(entries, 3)).toBeUndefined();
  });

  it("starts a heading after a regular entry", () => {
    expect(formationHeadingAt([plain, totalWar("ally:2", 1)], 1)).toBe(1);
  });
});
