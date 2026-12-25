import { describe, expect, it } from "vitest";
import {
  findEncounter,
  selectDefaultEncounterId,
  selectEncounterOptions,
} from "./encounter-options.js";
import type {
  BattleSimulationCatalogResponse,
  CatalogEncounter,
} from "../../shared/api/api-contract.js";

function encounter(encounterId: string, active: boolean): CatalogEncounter {
  return {
    encounterId,
    displayName: encounterId,
    active,
    units: [{ unitDefinitionId: "UNIT_BOSS", position: { column: 1, row: "FRONT" }, boss: true }],
  };
}

function catalog(
  combinedExerciseEncounters?: readonly CatalogEncounter[],
): BattleSimulationCatalogResponse {
  return {
    schemaVersion: 1,
    catalogRevision: "rev-1",
    units: [],
    memories: [],
    ...(combinedExerciseEncounters === undefined ? {} : { combinedExerciseEncounters }),
  };
}

describe("encounter options (UI-UT-CEX-003)", () => {
  it("lists active encounters first, keeping the catalog order within each group", () => {
    const options = selectEncounterOptions(
      catalog([
        encounter("ENDED_1", false),
        encounter("ACTIVE_1", true),
        encounter("ENDED_2", false),
        encounter("ACTIVE_2", true),
      ]),
    );

    expect(options.map((option) => option.encounterId)).toEqual([
      "ACTIVE_1",
      "ACTIVE_2",
      "ENDED_1",
      "ENDED_2",
    ]);
  });

  it("defaults to the first active encounter, or the first of the list when none is active", () => {
    expect(
      selectDefaultEncounterId(catalog([encounter("ENDED", false), encounter("ACTIVE", true)])),
    ).toBe("ACTIVE");
    expect(
      selectDefaultEncounterId(catalog([encounter("ENDED_1", false), encounter("ENDED_2", false)])),
    ).toBe("ENDED_1");
  });

  // UI-API-060: 固定編成を返さない一覧は0件として扱う。
  it.each([[catalog([])], [catalog()]])("has no default without any encounter", (response) => {
    expect(selectEncounterOptions(response)).toEqual([]);
    expect(selectDefaultEncounterId(response)).toBeUndefined();
    expect(findEncounter(response, undefined)).toBeUndefined();
  });
});
