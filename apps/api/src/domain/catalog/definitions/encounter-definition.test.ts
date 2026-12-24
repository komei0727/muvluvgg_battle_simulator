import { describe, expect, it } from "vitest";
import { DomainValidationError } from "../../shared/errors.js";
import {
  createEncounterDefinition,
  type EncounterDefinitionInput,
} from "./encounter-definition.js";

function encounterInput(
  overrides: Partial<EncounterDefinitionInput> = {},
): EncounterDefinitionInput {
  return {
    encounterId: "ENC_001",
    displayName: "テスト用の固定編成",
    active: true,
    units: [
      { unitDefinitionId: "UNIT_BOSS", position: { column: 1, row: "FRONT" }, boss: true },
      { unitDefinitionId: "UNIT_ESCORT", position: { column: 2, row: "REAR" } },
    ],
    ...overrides,
  };
}

describe("createEncounterDefinition", () => {
  it("UT-CAT-ENCOUNTER-001 [R-CEX-01]: maps the units in order and defaults boss to false", () => {
    expect(createEncounterDefinition(encounterInput())).toEqual({
      encounterId: "ENC_001",
      displayName: "テスト用の固定編成",
      active: true,
      units: [
        { unitDefinitionId: "UNIT_BOSS", position: { column: 1, row: "FRONT" }, boss: true },
        { unitDefinitionId: "UNIT_ESCORT", position: { column: 2, row: "REAR" }, boss: false },
      ],
    });
  });

  it("UT-CAT-ENCOUNTER-002 [R-CEX-01]: accepts 5 units and rejects 0 and 6", () => {
    const [boss] = encounterInput().units;
    const five = Array.from({ length: 5 }, () => boss!);
    expect(createEncounterDefinition(encounterInput({ units: five })).units).toHaveLength(5);
    expect(() => createEncounterDefinition(encounterInput({ units: [] }))).toThrow(
      "encounter.units",
    );
    expect(() =>
      createEncounterDefinition(encounterInput({ units: Array.from({ length: 6 }, () => boss!) })),
    ).toThrow("encounter.units");
  });

  it.each([
    ["encounterId", { encounterId: "UNIT_001" }],
    ["displayName", { displayName: "" }],
    [
      "units[0].unitDefinitionId",
      { units: [{ unitDefinitionId: "SKL_1", position: { column: 0, row: "FRONT" } }] },
    ],
    [
      "units[0].position.column",
      { units: [{ unitDefinitionId: "UNIT_BOSS", position: { column: 3, row: "FRONT" } }] },
    ],
    [
      "units[0].position.row",
      { units: [{ unitDefinitionId: "UNIT_BOSS", position: { column: 0, row: "BACK" } }] },
    ],
  ])("UT-CAT-ENCOUNTER-003 [R-CEX-01]: rejects an invalid %s", (path, overrides) => {
    const create = () => createEncounterDefinition(encounterInput(overrides));
    expect(create).toThrow(DomainValidationError);
    expect(create).toThrow(`encounter.${path}`);
  });
});
