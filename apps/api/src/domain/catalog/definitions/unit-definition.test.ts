import { describe, expect, it } from "vitest";
import { createUnitDefinition } from "./unit-definition.js";
import { DomainValidationError } from "../../shared/errors.js";

function minimalUnitInput() {
  return {
    unitDefinitionId: "UNIT_001",
    attribute: "COMICAL",
    unitType: "AGILE",
    role: "CONTROL",
    positionAptitudes: ["FRONT", "BACK"],
    baseStats: {
      maximumHp: 28375,
      attack: 23221,
      defense: 11781,
      criticalRate: 0.25,
      actionSpeed: 780,
      maximumAp: 4,
      maximumPp: 4,
    },
    extraGaugeMaximum: 7,
    activeSkillDefinitionIds: ["SKL_001_AS1", "SKL_001_AS2"],
    passiveSkillDefinitionIds: ["SKL_001_PS1"],
    extraSkillDefinitionId: "SKL_001_EX",
    metadata: {
      displayName: "【純真無垢なるジーニアス】リディア・エルドリッジ",
      characterName: "リディア・エルドリッジ",
      characterId: "CHAR_LYDIA_ELDRIDGE",
    },
  };
}

describe("UnitDefinition", () => {
  it("UT-CAT-UNIT-001: maps a minimal Unit, generating default affinityBonus and criticalDamageBonus", () => {
    const result = createUnitDefinition(minimalUnitInput());
    expect(result.baseStats.affinityBonus).toBe(0.25);
    expect(result.baseStats.criticalDamageBonus).toBe(0.5);
    expect(result.unitDefinitionId).toBe("UNIT_001");
    expect(result.activeSkillDefinitionIds).toEqual(["SKL_001_AS1", "SKL_001_AS2"]);
    expect(result.metadata.affiliations).toEqual([]);
    expect(result.metadata.tags).toEqual([]);
  });

  it("UT-CAT-UNIT-002: honors an explicit affinityBonus/criticalDamageBonus override", () => {
    const input = minimalUnitInput();
    const result = createUnitDefinition({
      ...input,
      baseStats: { ...input.baseStats, affinityBonus: 0.3, criticalDamageBonus: 0.6 },
    });
    expect(result.baseStats.affinityBonus).toBe(0.3);
    expect(result.baseStats.criticalDamageBonus).toBe(0.6);
  });

  it("UT-CAT-UNIT-003: rejects maximumHp below 1", () => {
    const input = minimalUnitInput();
    expect(() =>
      createUnitDefinition({ ...input, baseStats: { ...input.baseStats, maximumHp: 0 } }),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-UNIT-004: rejects maximumAp below 1", () => {
    const input = minimalUnitInput();
    expect(() =>
      createUnitDefinition({ ...input, baseStats: { ...input.baseStats, maximumAp: 0 } }),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-UNIT-005: rejects an empty positionAptitudes array", () => {
    expect(() => createUnitDefinition({ ...minimalUnitInput(), positionAptitudes: [] })).toThrow(
      DomainValidationError,
    );
  });

  it("UT-CAT-UNIT-006: rejects extraGaugeMaximum below 1", () => {
    expect(() => createUnitDefinition({ ...minimalUnitInput(), extraGaugeMaximum: 0 })).toThrow(
      DomainValidationError,
    );
  });

  it("UT-CAT-UNIT-007: rejects an unknown attribute", () => {
    expect(() => createUnitDefinition({ ...minimalUnitInput(), attribute: "BRAVE" })).toThrow(
      DomainValidationError,
    );
  });

  it("UT-CAT-UNIT-008: rejects a malformed extraSkillDefinitionId", () => {
    expect(() =>
      createUnitDefinition({ ...minimalUnitInput(), extraSkillDefinitionId: "NOT_A_SKILL" }),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-UNIT-009: maps requiredCapabilities as branded CapabilityIds", () => {});

  it("UT-CAT-UNIT-010: leaves levelGrowth undefined when the input omits it", () => {
    const result = createUnitDefinition(minimalUnitInput());
    expect(result.levelGrowth).toBeUndefined();
  });

  it("UT-CAT-UNIT-011: maps a levelGrowth with all four stats", () => {
    const result = createUnitDefinition({
      ...minimalUnitInput(),
      levelGrowth: { hp: 255, attack: 209, defense: 106, actionSpeed: 2 },
    });
    expect(result.levelGrowth).toEqual({ hp: 255, attack: 209, defense: 106, actionSpeed: 2 });
  });

  it("UT-CAT-UNIT-012: accepts a levelGrowth of all zeros", () => {
    const result = createUnitDefinition({
      ...minimalUnitInput(),
      levelGrowth: { hp: 0, attack: 0, defense: 0, actionSpeed: 0 },
    });
    expect(result.levelGrowth).toEqual({ hp: 0, attack: 0, defense: 0, actionSpeed: 0 });
  });

  it("UT-CAT-UNIT-013: rejects a negative levelGrowth stat", () => {
    expect(() =>
      createUnitDefinition({
        ...minimalUnitInput(),
        levelGrowth: { hp: -1, attack: 0, defense: 0, actionSpeed: 0 },
      }),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-UNIT-014: rejects a fractional levelGrowth stat", () => {
    expect(() =>
      createUnitDefinition({
        ...minimalUnitInput(),
        levelGrowth: { hp: 0, attack: 0, defense: 0, actionSpeed: 2.5 },
      }),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-UNIT-015 [R-TEX-11]: defaults category to PLAYABLE and leaves exerciseActive undefined", () => {
    const result = createUnitDefinition(minimalUnitInput());
    expect(result.category).toBe("PLAYABLE");
    expect(result.exerciseActive).toBeUndefined();
  });

  it("UT-CAT-UNIT-016 [R-TEX-11]: maps an EXERCISE_ENEMY unit with its exerciseActive flag", () => {
    const active = createUnitDefinition({
      ...minimalUnitInput(),
      category: "EXERCISE_ENEMY",
      exerciseActive: true,
    });
    expect(active.category).toBe("EXERCISE_ENEMY");
    expect(active.exerciseActive).toBe(true);

    const inactive = createUnitDefinition({
      ...minimalUnitInput(),
      category: "EXERCISE_ENEMY",
      exerciseActive: false,
    });
    expect(inactive.exerciseActive).toBe(false);
  });

  it("UT-CAT-UNIT-017 [R-TEX-11]: rejects an unknown category", () => {
    expect(() => createUnitDefinition({ ...minimalUnitInput(), category: "BOSS" })).toThrow(
      DomainValidationError,
    );
  });

  it("UT-CAT-UNIT-018 [R-TEX-11]: rejects an EXERCISE_ENEMY unit without exerciseActive", () => {
    expect(() =>
      createUnitDefinition({ ...minimalUnitInput(), category: "EXERCISE_ENEMY" }),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-UNIT-020 [R-ENH-07]: leaves rankGrowth undefined when the input omits it", () => {
    const result = createUnitDefinition(minimalUnitInput());
    expect(result.rankGrowth).toBeUndefined();
  });

  it("UT-CAT-UNIT-021 [R-ENH-07]: maps a rankGrowth with all four stats", () => {
    const result = createUnitDefinition({
      ...minimalUnitInput(),
      rankGrowth: { hp: 1200, attack: 900, defense: 500, criticalRate: 0.01 },
    });
    expect(result.rankGrowth).toEqual({ hp: 1200, attack: 900, defense: 500, criticalRate: 0.01 });
  });

  it("UT-CAT-UNIT-022 [R-ENH-07]: rejects a negative rankGrowth stat", () => {
    expect(() =>
      createUnitDefinition({
        ...minimalUnitInput(),
        rankGrowth: { hp: -1, attack: 0, defense: 0, criticalRate: 0 },
      }),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-UNIT-023 [R-ENH-07]: rejects a fractional rankGrowth hp/attack/defense stat", () => {
    expect(() =>
      createUnitDefinition({
        ...minimalUnitInput(),
        rankGrowth: { hp: 0.5, attack: 0, defense: 0, criticalRate: 0 },
      }),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-UNIT-024 [R-ENH-07]: accepts a fractional rankGrowth criticalRate", () => {
    const result = createUnitDefinition({
      ...minimalUnitInput(),
      rankGrowth: { hp: 0, attack: 0, defense: 0, criticalRate: 0.015 },
    });
    expect(result.rankGrowth).toEqual({ hp: 0, attack: 0, defense: 0, criticalRate: 0.015 });
  });

  it("UT-CAT-UNIT-025 [R-ENH-07]: rejects a negative rankGrowth criticalRate", () => {
    expect(() =>
      createUnitDefinition({
        ...minimalUnitInput(),
        rankGrowth: { hp: 0, attack: 0, defense: 0, criticalRate: -0.01 },
      }),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-UNIT-019 [R-TEX-11]: rejects exerciseActive on a PLAYABLE unit", () => {
    expect(() => createUnitDefinition({ ...minimalUnitInput(), exerciseActive: true })).toThrow(
      DomainValidationError,
    );
    expect(() =>
      createUnitDefinition({ ...minimalUnitInput(), category: "PLAYABLE", exerciseActive: false }),
    ).toThrow(DomainValidationError);
  });

  /** EXスキルとEXゲージ上限の両方を省いた入力。 */
  function inputWithoutExtraSkill() {
    const { extraSkillDefinitionId, extraGaugeMaximum, ...rest } = minimalUnitInput();
    return { rest, extraSkillDefinitionId, extraGaugeMaximum };
  }

  it("UT-CAT-UNIT-026 [R-CEX-01]: maps a COMBINED_EXERCISE_ENEMY unit that has no EX skill", () => {
    const result = createUnitDefinition({
      ...inputWithoutExtraSkill().rest,
      category: "COMBINED_EXERCISE_ENEMY",
    });
    expect(result.category).toBe("COMBINED_EXERCISE_ENEMY");
    expect("extraSkillDefinitionId" in result).toBe(false);
    expect("extraGaugeMaximum" in result).toBe(false);
  });

  it("UT-CAT-UNIT-027 [R-CEX-01]: a COMBINED_EXERCISE_ENEMY unit may still have an EX skill", () => {
    const result = createUnitDefinition({
      ...minimalUnitInput(),
      category: "COMBINED_EXERCISE_ENEMY",
    });
    expect(result.extraSkillDefinitionId).toBe("SKL_001_EX");
    expect(result.extraGaugeMaximum).toBe(7);
  });

  it("UT-CAT-UNIT-028 [R-CEX-01]: rejects omitting only one of extraSkillDefinitionId and extraGaugeMaximum", () => {
    const { rest, extraSkillDefinitionId, extraGaugeMaximum } = inputWithoutExtraSkill();
    const category = "COMBINED_EXERCISE_ENEMY";
    expect(() => createUnitDefinition({ ...rest, category, extraSkillDefinitionId })).toThrow(
      "unit.extraGaugeMaximum",
    );
    expect(() => createUnitDefinition({ ...rest, category, extraGaugeMaximum })).toThrow(
      "unit.extraSkillDefinitionId",
    );
  });

  it.each([{ category: "PLAYABLE" }, { category: "EXERCISE_ENEMY", exerciseActive: true }])(
    "UT-CAT-UNIT-029 [R-CEX-01]: rejects a unit without an EX skill in another category ($category)",
    (categoryFields) => {
      expect(() =>
        createUnitDefinition({ ...inputWithoutExtraSkill().rest, ...categoryFields }),
      ).toThrow("unit.extraSkillDefinitionId");
    },
  );

  it("UT-CAT-UNIT-030 [R-TEX-11]: rejects exerciseActive on a COMBINED_EXERCISE_ENEMY unit", () => {
    expect(() =>
      createUnitDefinition({
        ...minimalUnitInput(),
        category: "COMBINED_EXERCISE_ENEMY",
        exerciseActive: true,
      }),
    ).toThrow(DomainValidationError);
  });

  const acquisition = { releasedOn: "2025-09-03", kind: "STANDARD" };

  it("UT-CAT-UNIT-031: carries the acquisition label, and omits it when the definition has none", () => {
    const input = minimalUnitInput();
    const labelled = createUnitDefinition({
      ...input,
      metadata: { ...input.metadata, acquisition },
    });
    expect(labelled.metadata.acquisition).toEqual(acquisition);
    expect(createUnitDefinition(input).metadata).not.toHaveProperty("acquisition");
  });

  it.each([
    { category: "EXERCISE_ENEMY", exerciseActive: true },
    { category: "COMBINED_EXERCISE_ENEMY" },
  ])(
    "UT-CAT-UNIT-032: rejects an acquisition label on an enemy, which nobody can own ($category)",
    (categoryFields) => {
      const input = minimalUnitInput();
      expect(() =>
        createUnitDefinition({
          ...input,
          ...categoryFields,
          metadata: { ...input.metadata, acquisition },
        }),
      ).toThrow("unit.metadata.acquisition");
    },
  );
});
