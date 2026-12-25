import { describe, expect, it } from "vitest";
import { SimulateCombinedExerciseUseCase } from "./simulate-combined-exercise-use-case.js";
import type { SimulateCombinedExerciseCommand } from "./simulate-combined-exercise-command.js";
import type { FormationInput } from "./simulate-battle-command.js";
import { ApplicationError } from "../contracts/application-error.js";
import {
  createEncounterId,
  createMemoryDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import { ManualClock } from "../../testing/clock/manual-clock.js";
import { FixedBattleIdGenerator } from "../../testing/id/fixed-battle-id-generator.js";
import { SequenceRandomSourceFactory } from "../../testing/random/sequence-random-source-factory.js";
import type { TestBattleCatalog } from "../../testing/scenario/catalog-builder.js";
import {
  combinedExerciseCatalog,
  DEPLOY_MEMORY_ID,
  LETHAL_ENCOUNTER,
  PASSIVE_ENCOUNTER,
  STRIKER_ATTACK,
} from "../../testing/scenario/combined-exercise-catalog.js";
import { formationSlot } from "../../testing/scenario/definition-builders.js";

function formation(unitIds: readonly string[], memoryIds: readonly string[] = []): FormationInput {
  return {
    slots: unitIds.map((unitId, index) => formationSlot(unitId, index as 0 | 1 | 2)),
    memoryDefinitionIds: memoryIds.map((memoryId) => createMemoryDefinitionId(memoryId)),
  };
}

function command(
  overrides: Partial<SimulateCombinedExerciseCommand> = {},
): SimulateCombinedExerciseCommand {
  return {
    allyFormations: [
      formation(["UNIT_STRIKER"]),
      formation(["UNIT_STRIKER"], [DEPLOY_MEMORY_ID]),
      formation(["UNIT_ALLY", "UNIT_STRIKER"]),
    ],
    encounterId: createEncounterId(PASSIVE_ENCOUNTER),
    logLevel: "DETAILED",
    ...overrides,
  };
}

const CONTEXT = { requestId: "test", deadlineEpochMs: Number.MAX_SAFE_INTEGER };

function run(
  overrides: Partial<SimulateCombinedExerciseCommand> = {},
  options: { readonly catalog?: TestBattleCatalog; readonly clockStartMs?: number } = {},
) {
  return new SimulateCombinedExerciseUseCase({
    battleCatalog: options.catalog ?? combinedExerciseCatalog(),
    battleIdGenerator: new FixedBattleIdGenerator(["B_CEX"]),
    randomSourceFactory: new SequenceRandomSourceFactory(Array.from({ length: 500 }, () => 0.5)),
    clock: new ManualClock(options.clockStartMs ?? 0),
  }).execute(
    command(overrides),
    options.clockStartMs === undefined ? CONTEXT : { requestId: "test", deadlineEpochMs: 0 },
  );
}

function captureApplicationError(execute: () => unknown): ApplicationError {
  try {
    execute();
  } catch (error) {
    expect(error).toBeInstanceOf(ApplicationError);
    return error as ApplicationError;
  }
  expect.fail("expected execute to throw an ApplicationError");
}

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

describe("SimulateCombinedExerciseUseCase", () => {
  it("UT-CEXUSECASE-001 [R-CEX-03, R-CEX-04, R-CEX-07] (R-CEX-07 #4・#6): fights five turns per formation and returns the score broken down by formation", () => {
    const result = run();

    expect(result).toMatchObject({
      battleId: "B_CEX",
      catalogRevision: "test-rev-1",
      encounterId: PASSIVE_ENCOUNTER,
      bossBattleUnitId: "enemy:2",
      completionReason: "TURN_LIMIT_REACHED",
      completedTurn: 15,
    });
    expect(
      result.stages.map(({ formationNumber, startTurn, endTurn, endReason }) => [
        formationNumber,
        startTurn,
        endTurn,
        endReason,
      ]),
    ).toEqual([
      [1, 1, 5, "TURN_LIMIT_REACHED"],
      [2, 6, 10, "TURN_LIMIT_REACHED"],
      [3, 11, 15, "TURN_LIMIT_REACHED"],
    ]);
    expect(result.stages[0]!.score).toBe(STRIKER_ATTACK * 5);
    expect(sum(result.stages.map((stage) => stage.score))).toBe(result.totalScore);
    expect(sum(result.stages.map((stage) => stage.breakCount))).toBe(result.breakCount);
  });

  it("UT-CEXUSECASE-002 [R-CEX-01, R-CEX-02]: numbers the ally units through every formation and the enemies in the encounter's order, with the appearance number and the boss", () => {
    const result = run();

    expect(
      result.unitRoster.map((entry) => [
        entry.battleUnitId,
        entry.unitDefinitionId,
        entry.formationNumber,
        entry.appearanceNumber,
        entry.boss,
      ]),
    ).toEqual([
      ["ally:1", "UNIT_STRIKER", 1, 1, false],
      ["ally:2", "UNIT_STRIKER", 2, 2, false],
      ["ally:3", "UNIT_ALLY", 3, 1, false],
      ["ally:4", "UNIT_STRIKER", 3, 3, false],
      ["enemy:1", "UNIT_ESCORT", 1, 1, false],
      ["enemy:2", "UNIT_BOSS", 1, 1, true],
    ]);
    expect(Object.keys(result.initialState.units)).toEqual(["ally:1", "enemy:1", "enemy:2"]);
    expect(result.unitRoster.find((entry) => entry.battleUnitId === "enemy:2")!.position).toEqual({
      column: "CENTER",
      row: "BACK",
    });
  });

  it("UT-CEXUSECASE-003 [R-CEX-02] (R-CEX-02 #2): multiplies the base stats by 0.5 on the second appearance and by 0.01 on the third", () => {
    const result = run();
    const attackOf = (battleUnitId: string) =>
      result.unitRoster.find((entry) => entry.battleUnitId === battleUnitId)!.combatStats.attack;

    expect(attackOf("ally:2")).toBeCloseTo(attackOf("ally:1") * 0.5, 9);
    expect(attackOf("ally:4")).toBeCloseTo(attackOf("ally:1") * 0.01, 9);
  });

  it("UT-CEXUSECASE-004 [R-CEX-07] (R-CEX-07 #5): lists every break with the formation that caused it and the overkill damage", () => {
    const { breaks, breakCount } = run();

    expect(breaks).toHaveLength(breakCount);
    expect(breaks[0]).toEqual({
      breakNumber: 1,
      turnNumber: 2,
      cumulativeScoreAtBreak: STRIKER_ATTACK * 2,
      sourceUnitId: "ally:1",
      sourceUnitDefinitionId: "UNIT_STRIKER",
      formationNumber: 1,
      overkillDamage: 500,
    });
  });

  it("UT-CEXUSECASE-005 [R-CEX-07] (R-CEX-07 #7): lists the defeated escorts with the turn and the formation on the field", () => {
    expect(run().escortDefeats).toEqual([
      {
        battleUnitId: "enemy:1",
        unitDefinitionId: "UNIT_ESCORT",
        turnNumber: 1,
        formationNumber: 1,
      },
    ]);
  });

  it("UT-CEXUSECASE-006 [R-CEX-04] (R-CEX-04 #5): summarizes withdrawn survivors as WITHDRAWN, the last formation as ACTIVE, and never carries a deployed flag", () => {
    const result = run();

    expect(
      result.unitSummaries.map((summary) => [
        summary.battleUnitId,
        summary.formationNumber,
        summary.combatStatus,
      ]),
    ).toEqual([
      ["ally:1", 1, "WITHDRAWN"],
      ["ally:2", 2, "WITHDRAWN"],
      ["ally:3", 3, "ACTIVE"],
      ["ally:4", 3, "ACTIVE"],
      ["enemy:1", 1, "DEFEATED"],
      ["enemy:2", 1, "ACTIVE"],
    ]);
    expect(result.unitSummaries.every((summary) => !("deployed" in summary))).toBe(true);
  });

  it("UT-CEXUSECASE-007 [R-CEX-04, R-CEX-07] (R-CEX-07 #1): ends with ALLY_DEFEATED when the last formation is wiped out, and every wiped-out formation is DEFEATED", () => {
    const result = run({
      allyFormations: [formation(["UNIT_ALLY"]), formation(["UNIT_ALLY"])],
      encounterId: createEncounterId(LETHAL_ENCOUNTER),
    });

    expect(result).toMatchObject({ completionReason: "ALLY_DEFEATED", completedTurn: 2 });
    expect(result.stages).toEqual([
      {
        formationNumber: 1,
        startTurn: 1,
        endTurn: 1,
        endReason: "DEFEATED",
        score: 0,
        breakCount: 0,
      },
      {
        formationNumber: 2,
        startTurn: 2,
        endTurn: 2,
        endReason: "DEFEATED",
        score: 0,
        breakCount: 0,
      },
    ]);
  });

  it("UT-CEXUSECASE-008 [R-CEX-04] (R-CEX-04 #6): triggers a reserve formation's memory on its deployment only", () => {
    const memoryTurns = run()
      .events.filter((event) => event.type === "MEMORY_TRIGGERED")
      .map((event) => event.turnNumber);

    expect(memoryTurns).toEqual([6]);
  });

  it("UT-CEXUSECASE-009 [R-CEX-01] (R-CEX-01 #7): rejects an invalid command shape without accessing the Catalog", () => {
    const catalog = combinedExerciseCatalog();
    const error = captureApplicationError(() => run({ allyFormations: [] }, { catalog }));

    expect(error.code).toBe("INVALID_COMMAND");
    expect(error.violations.map((violation) => violation.path)).toEqual(["allyFormations"]);
    expect(catalog.loadSnapshotCallCount).toBe(0);
    expect(catalog.findEncounterCallCount).toBe(0);
  });

  it("UT-CEXUSECASE-010 [R-CEX-01] (R-CEX-01 #7): reports an unknown encounter together with every unknown unit and memory", () => {
    const error = captureApplicationError(() =>
      run({
        allyFormations: [formation(["UNIT_STRIKER"]), formation(["UNIT_MISSING"], ["MEM_MISSING"])],
        encounterId: createEncounterId("ENC_MISSING"),
      }),
    );

    expect(error.code).toBe("DEFINITION_NOT_FOUND");
    expect(error.violations).toEqual([
      expect.objectContaining({ path: "encounterId", definitionId: "ENC_MISSING" }),
      expect.objectContaining({ path: "allyFormations[1].slots[0].unitDefinitionId" }),
      expect.objectContaining({ path: "allyFormations[1].memoryDefinitionIds[0]" }),
    ]);
  });

  it.each(["UNIT_TEX", "UNIT_BOSS"])(
    "UT-CEXUSECASE-011 [R-CEX-01] (R-CEX-01 #5): rejects %s as an ally with INVALID_COMMAND and the rule id",
    (unitId) => {
      const error = captureApplicationError(() =>
        run({ allyFormations: [formation(["UNIT_STRIKER"]), formation([unitId])] }),
      );

      expect(error.code).toBe("INVALID_COMMAND");
      expect(error.violations).toEqual([
        expect.objectContaining({
          path: "allyFormations[1].slots[0].unitDefinitionId",
          definitionId: unitId,
          ruleId: "R-CEX-01",
        }),
      ]);
    },
  );

  it("UT-CEXUSECASE-012 [R-CEX-01] (R-CEX-01 #8): accepts an encounter that is not active, because the flag is display-only", () => {
    expect(run({ encounterId: createEncounterId(LETHAL_ENCOUNTER) }).stages.length).toBeGreaterThan(
      0,
    );
  });

  it("UT-CEXUSECASE-013: returns EXECUTION_TIMEOUT instead of a result once the deadline has passed", () => {
    expect(captureApplicationError(() => run({}, { clockStartMs: 1_000 })).code).toBe(
      "EXECUTION_TIMEOUT",
    );
  });

  it("UT-CEXUSECASE-014 [R-CEX-07]: SUMMARY omits events, transitions and the final state but keeps every result item", () => {
    const detailed = run();
    const summary = run({ logLevel: "SUMMARY" });

    expect(summary.events).toEqual([]);
    expect(summary.stateTransitions).toEqual([]);
    expect(summary.finalState).toBeUndefined();
    expect(summary.stages).toEqual(detailed.stages);
    expect(summary.breaks).toEqual(detailed.breaks);
    expect(summary.escortDefeats).toEqual(detailed.escortDefeats);
    expect(summary.unitSummaries).toEqual(detailed.unitSummaries);
    expect(summary.unitRoster).toEqual(detailed.unitRoster);
  });
});
