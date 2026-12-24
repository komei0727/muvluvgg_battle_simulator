import { describe, expect, it } from "vitest";
import {
  buildCatalogIndex,
  CatalogIntegrityError,
  type CatalogDefinitions,
  type CatalogIntegrityViolation,
} from "./catalog-integrity.js";
import {
  createEncounterDefinition,
  type EncounterUnitInput,
} from "../definitions/encounter-definition.js";
import { createUnitDefinition, type UnitDefinition } from "../definitions/unit-definition.js";

function unit(
  unitDefinitionId: string,
  category: Record<string, unknown> = { category: "COMBINED_EXERCISE_ENEMY" },
): UnitDefinition {
  return createUnitDefinition({
    unitDefinitionId,
    attribute: "COMICAL",
    unitType: "AGILE",
    role: "CONTROL",
    positionAptitudes: ["FRONT"],
    baseStats: {
      maximumHp: 100,
      attack: 10,
      defense: 10,
      criticalRate: 0,
      actionSpeed: 100,
      maximumAp: 4,
      maximumPp: 4,
    },
    activeSkillDefinitionIds: [],
    passiveSkillDefinitionIds: [],
    metadata: {
      displayName: unitDefinitionId,
      characterName: unitDefinitionId,
      characterId: "CHAR",
    },
    ...category,
  });
}

const BOSS: EncounterUnitInput = {
  unitDefinitionId: "UNIT_BOSS",
  position: { column: 1, row: "FRONT" },
  boss: true,
};
const ESCORT: EncounterUnitInput = {
  unitDefinitionId: "UNIT_ESCORT",
  position: { column: 0, row: "FRONT" },
};

function encounter(units: readonly EncounterUnitInput[], encounterId = "ENC_001") {
  return createEncounterDefinition({
    encounterId,
    displayName: encounterId,
    active: true,
    units,
  });
}

function catalog(overrides: Partial<CatalogDefinitions>): CatalogDefinitions {
  return {
    units: [unit("UNIT_BOSS"), unit("UNIT_ESCORT")],
    skills: [],
    effectActions: [],
    memories: [],
    ...overrides,
  };
}

function violationsOf(
  overrides: Partial<CatalogDefinitions>,
): readonly CatalogIntegrityViolation[] {
  try {
    buildCatalogIndex(catalog(overrides));
  } catch (error) {
    if (error instanceof CatalogIntegrityError) {
      return error.violations;
    }
    throw error;
  }
  return [];
}

describe("encounter integrity (R-CEX-01)", () => {
  it("UT-R-CEX-01-004: indexes a valid encounter whose units have no EX skill", () => {
    const index = buildCatalogIndex(catalog({ encounters: [encounter([BOSS, ESCORT])] }));
    expect([...index.encounters.keys()]).toEqual(["ENC_001"]);
  });

  it("UT-R-CEX-01-005: a catalog without encounters has none", () => {
    expect(buildCatalogIndex(catalog({})).encounters.size).toBe(0);
  });

  it("UT-R-CEX-01-006: accepts the same unit definition in several slots, with one of them the boss", () => {
    const twin = { ...ESCORT, unitDefinitionId: "UNIT_BOSS" };
    expect(violationsOf({ encounters: [encounter([BOSS, twin])] })).toEqual([]);
  });

  it("UT-R-CEX-01-007: rejects two encounters with the same id", () => {
    expect(violationsOf({ encounters: [encounter([BOSS]), encounter([BOSS])] })).toEqual([
      expect.objectContaining({ targetId: "ENC_001", rule: "DUPLICATE_ID" }),
    ]);
  });

  it("UT-R-CEX-01-008: rejects a reference to an undefined unit", () => {
    const missing = { ...ESCORT, unitDefinitionId: "UNIT_MISSING" };
    expect(violationsOf({ encounters: [encounter([BOSS, missing])] })).toEqual([
      expect.objectContaining({ targetId: "ENC_001", rule: "DANGLING_REFERENCE" }),
    ]);
  });

  it.each([{ category: "PLAYABLE" }, { category: "EXERCISE_ENEMY", exerciseActive: true }])(
    "UT-R-CEX-01-009: rejects a unit of another category ($category)",
    (category) => {
      const exSkillFields = { extraSkillDefinitionId: "SKL_EX", extraGaugeMaximum: 7 };
      const violations = violationsOf({
        units: [unit("UNIT_BOSS"), unit("UNIT_ESCORT", { ...category, ...exSkillFields })],
        encounters: [encounter([BOSS, ESCORT])],
      });
      expect(violations).toContainEqual(
        expect.objectContaining({
          targetId: "ENC_001",
          rule: "ENCOUNTER_UNIT_CATEGORY_MISMATCH",
        }),
      );
    },
  );

  it.each([
    ["no boss", [{ ...BOSS, boss: false }, ESCORT]],
    ["two bosses", [BOSS, { ...ESCORT, boss: true }]],
  ])("UT-R-CEX-01-010: rejects an encounter with %s", (_name, units) => {
    expect(violationsOf({ encounters: [encounter(units)] })).toEqual([
      expect.objectContaining({ targetId: "ENC_001", rule: "ENCOUNTER_BOSS_NOT_SINGLE" }),
    ]);
  });

  it("UT-R-CEX-01-011: rejects two units in the same position", () => {
    const overlapping = { ...ESCORT, position: BOSS.position };
    expect(violationsOf({ encounters: [encounter([BOSS, overlapping])] })).toEqual([
      expect.objectContaining({ targetId: "ENC_001", rule: "ENCOUNTER_POSITION_OVERLAP" }),
    ]);
  });
});
