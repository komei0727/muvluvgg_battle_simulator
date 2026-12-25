import { describe, expect, it } from "vitest";
import {
  toCombinedExerciseEvaluationResponseBody,
  toEvaluateCombinedExercisesCommand,
} from "./evaluate-combined-exercises-mapper.js";
import type { EvaluateCombinedExercisesResult } from "./evaluate-combined-exercises-use-case.js";
import { createUnitDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";

const FIRST = {
  units: [
    { unitDefinitionId: "UNIT_B", position: { column: 2, row: "REAR" } },
    { unitDefinitionId: "UNIT_A", position: { column: 0, row: "FRONT" } },
  ],
  memoryDefinitionIds: ["MEM_2", "MEM_1"],
};
const SECOND = {
  units: [{ unitDefinitionId: "UNIT_A", position: { column: 1, row: "FRONT" } }],
  memoryDefinitionIds: [],
};

describe("toEvaluateCombinedExercisesCommand", () => {
  it("UT-CEXEVALMAP-001: keeps formation, unit, memory and run index order and passes only the given expected revisions through", () => {
    const command = toEvaluateCombinedExercisesCommand({
      seed: "s",
      expectedEngineRevision: "eng",
      cases: [
        {
          caseId: "c",
          allyFormations: [FIRST, SECOND],
          encounterId: "ENC_001",
          runIndices: [42, 0, 1],
        },
      ],
    });

    expect(command.seed).toBe("s");
    expect(command.expectedEngineRevision).toBe("eng");
    expect("expectedCatalogRevision" in command).toBe(false);
    const caseInput = command.cases[0]!;
    expect(caseInput).toMatchObject({
      caseId: "c",
      encounterId: "ENC_001",
      runIndices: [42, 0, 1],
    });
    expect(
      caseInput.allyFormations.map((formation) =>
        formation.slots.map((slot) => slot.unitDefinitionId),
      ),
    ).toEqual([["UNIT_B", "UNIT_A"], ["UNIT_A"]]);
    expect(caseInput.allyFormations[0]!.memoryDefinitionIds).toEqual(["MEM_2", "MEM_1"]);
  });
});

describe("toCombinedExerciseEvaluationResponseBody", () => {
  it("UT-CEXEVALMAP-002 [R-CEX-06, R-CEX-07]: writes the score, breaks and end reason of every formation, keeps a negative formation score and lists the incomplete indices", () => {
    const unitA = createUnitDefinitionId("UNIT_A");
    const run = {
      totalScore: 900,
      breakCount: 1,
      completionReason: "ALLY_DEFEATED" as const,
      completedTurn: 7,
      stages: [
        {
          formationNumber: 1,
          startTurn: 1,
          endTurn: 5,
          endReason: "TURN_LIMIT_REACHED" as const,
          score: 1000,
          breakCount: 1,
        },
        {
          formationNumber: 2,
          startTurn: 6,
          endTurn: 7,
          endReason: "DEFEATED" as const,
          score: -100,
          breakCount: 0,
        },
      ],
      units: [
        {
          side: "ALLY" as const,
          formationNumber: 2,
          unitIndex: 0,
          unitDefinitionId: unitA,
          damageDealt: 5,
          damageTaken: 0,
          healingDone: 0,
          finalHp: 10,
          maximumHp: 10,
          combatStatus: "WITHDRAWN" as const,
          appearanceNumber: 2,
        },
      ],
      allyUnitBreaks: [
        { formationNumber: 2, unitIndex: 0, unitDefinitionId: unitA, breakCount: 1 },
      ],
    };
    const result: EvaluateCombinedExercisesResult = {
      seed: "s",
      seedDerivationVersion: "V1",
      catalogRevision: "cat",
      engineRevision: "eng",
      requestedRuns: 3,
      completedRuns: 1,
      partial: true,
      cases: [{ caseId: "c", runs: [{ runIndex: 42, result: run }], incompleteRunIndices: [0, 1] }],
    };

    expect(toCombinedExerciseEvaluationResponseBody(result)).toEqual({
      schemaVersion: 1,
      seed: "s",
      seedDerivationVersion: "V1",
      catalogRevision: "cat",
      engineRevision: "eng",
      requestedRuns: 3,
      completedRuns: 1,
      partial: true,
      cases: [{ caseId: "c", runs: [{ runIndex: 42, ...run }], incompleteRunIndices: [0, 1] }],
    });
  });
});
