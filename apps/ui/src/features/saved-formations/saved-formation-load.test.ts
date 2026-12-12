import { describe, expect, it } from "vitest";
import { prepareSavedFormationLoad } from "./saved-formation-load.js";
import type { SavedFormation } from "./saved-formation-codec.js";

const CATALOG = {
  units: [{ unitDefinitionId: "UNIT_A" }, { unitDefinitionId: "UNIT_B" }],
  memories: [{ memoryDefinitionId: "MEM_A" }, { memoryDefinitionId: "MEM_B" }],
} as const;

function preset(
  units: Readonly<Record<string, string>>,
  memoryDefinitionIds: readonly (string | null)[],
): SavedFormation {
  return {
    id: "preset-1",
    name: "編成",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    slots: (["FRONT", "REAR"] as const).flatMap((row) =>
      ([0, 1, 2] as const).map((column) => {
        const unitDefinitionId = units[`${row}:${String(column)}`];
        return unitDefinitionId === undefined ? { row, column } : { row, column, unitDefinitionId };
      }),
    ),
    memoryDefinitionIds,
  };
}

describe("prepareSavedFormationLoad (UI-UT-SAV-007)", () => {
  it("keeps every slot and reports zero when all definitions are in the Catalog", () => {
    const saved = preset({ "FRONT:0": "UNIT_A", "REAR:2": "UNIT_B" }, [
      "MEM_A",
      null,
      null,
      "MEM_B",
      null,
      null,
    ]);

    expect(prepareSavedFormationLoad(saved, CATALOG)).toEqual({
      slots: [
        { row: "FRONT", column: 0, unitDefinitionId: "UNIT_A" },
        { row: "FRONT", column: 1 },
        { row: "FRONT", column: 2 },
        { row: "REAR", column: 0 },
        { row: "REAR", column: 1 },
        { row: "REAR", column: 2, unitDefinitionId: "UNIT_B" },
      ],
      memoryDefinitionIds: ["MEM_A", undefined, undefined, "MEM_B", undefined, undefined],
      removedUnitCount: 0,
      removedMemoryCount: 0,
    });
  });

  it("empties only the slots whose definitions left the Catalog and counts them per kind", () => {
    const saved = preset({ "FRONT:0": "UNIT_A", "FRONT:1": "UNIT_GONE", "REAR:0": "UNIT_GONE_2" }, [
      "MEM_GONE",
      "MEM_B",
      null,
      null,
      null,
      null,
    ]);

    const result = prepareSavedFormationLoad(saved, CATALOG);

    expect(result.slots).toEqual([
      { row: "FRONT", column: 0, unitDefinitionId: "UNIT_A" },
      { row: "FRONT", column: 1 },
      { row: "FRONT", column: 2 },
      { row: "REAR", column: 0 },
      { row: "REAR", column: 1 },
      { row: "REAR", column: 2 },
    ]);
    expect(result.memoryDefinitionIds).toEqual([
      undefined,
      "MEM_B",
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(result.removedUnitCount).toBe(2);
    expect(result.removedMemoryCount).toBe(1);
  });

  it("does not rewrite the saved formation it was given", () => {
    const saved = preset({ "FRONT:0": "UNIT_GONE" }, ["MEM_GONE", null, null, null, null, null]);
    const snapshot = structuredClone(saved);

    prepareSavedFormationLoad(saved, CATALOG);

    expect(saved).toEqual(snapshot);
  });

  it("does not look units up among memories or memories among units", () => {
    const saved = preset({ "FRONT:0": "MEM_A" }, ["UNIT_A", null, null, null, null, null]);

    const result = prepareSavedFormationLoad(saved, CATALOG);

    expect(result.removedUnitCount).toBe(1);
    expect(result.removedMemoryCount).toBe(1);
  });
});
