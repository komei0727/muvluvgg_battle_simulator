import { describe, expect, it } from "vitest";
import { createMemoryDefinition, type MemoryDefinition } from "../definitions/memory-definition.js";
import { createUnitDefinition, type UnitDefinition } from "../definitions/unit-definition.js";
import {
  buildCatalogIndex,
  CatalogIntegrityError,
  type CatalogIntegrityViolation,
} from "./catalog-integrity.js";

function unit(unitDefinitionId: string, category: Record<string, unknown> = {}): UnitDefinition {
  return createUnitDefinition({
    unitDefinitionId,
    attribute: "SHY",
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
    extraGaugeMaximum: 7,
    activeSkillDefinitionIds: [],
    passiveSkillDefinitionIds: [],
    extraSkillDefinitionId: "SKL_EX",
    metadata: {
      displayName: unitDefinitionId,
      characterName: unitDefinitionId,
      characterId: "CHAR",
      affiliations: [category["category"] === undefined ? "AFF_PLAYABLE" : "AFF_ENEMY"],
    },
    ...category,
  });
}

function memory(requiredAffection?: Record<string, unknown>): MemoryDefinition {
  return createMemoryDefinition({
    memoryDefinitionId: "MEM_A",
    triggeredEffects: [
      {
        trigger: {
          eventType: "BattleStarted",
          category: "FACT",
          sourceSelector: "ANY",
          targetSelector: "ANY",
        },
        effectSequence: {
          targetBindings: [
            {
              targetBindingId: "TGT_ALL",
              selector: { kind: "SELECT", side: "ALLY", count: "ALL" },
            },
          ],
          steps: [
            {
              kind: "ACTION",
              target: { kind: "BINDING", targetBindingId: "TGT_ALL" },
              actions: [{ effectActionDefinitionId: "ACT_A" }],
            },
          ],
        },
      },
    ],
    metadata: {
      displayName: "A",
      acquisition: {
        releasedOn: "2025-09-03",
        kind: "STANDARD",
        paid: false,
        ...(requiredAffection === undefined
          ? {}
          : { requiredAffection: { level: 10, ...requiredAffection } }),
      },
    },
  });
}

function violationsOf(definition: MemoryDefinition): readonly CatalogIntegrityViolation[] {
  const units = [
    unit("UNIT_PLAYABLE"),
    unit("UNIT_ENEMY", { category: "EXERCISE_ENEMY", exerciseActive: false }),
  ];
  try {
    buildCatalogIndex({ units, skills: [], effectActions: [], memories: [definition] });
  } catch (error) {
    if (error instanceof CatalogIntegrityError) {
      // スキルと効果を省いた最小の定義なので、それらの参照切れは対象外にする。
      return error.violations.filter(({ message }) => message.includes("requiredAffection"));
    }
    throw error;
  }
  return [];
}

describe("メモリーの入手区分の整合性", () => {
  it.each([undefined, { unitDefinitionId: "UNIT_PLAYABLE" }, { affiliationId: "AFF_PLAYABLE" }])(
    "UT-CAT-ACQINT-001: accepts a memory whose affection target a player can own (%o)",
    (requiredAffection) => {
      expect(violationsOf(memory(requiredAffection))).toEqual([]);
    },
  );

  it.each([
    { unitDefinitionId: "UNIT_MISSING" },
    { unitDefinitionId: "UNIT_ENEMY" },
    { affiliationId: "AFF_MISSING" },
    { affiliationId: "AFF_ENEMY" },
  ])(
    "UT-CAT-ACQINT-002: rejects an affection target that is missing or only an enemy has (%o)",
    (requiredAffection) => {
      expect(violationsOf(memory(requiredAffection))).toEqual([
        expect.objectContaining({ targetId: "MEM_A", rule: "DANGLING_REFERENCE" }),
      ]);
    },
  );
});
