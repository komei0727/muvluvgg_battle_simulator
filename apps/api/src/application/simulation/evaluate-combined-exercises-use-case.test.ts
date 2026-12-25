import { describe, expect, it } from "vitest";
import { ApplicationError } from "../contracts/application-error.js";
import type {
  CombinedExerciseEvaluationCaseInput,
  EvaluateCombinedExercisesCommand,
} from "./evaluate-combined-exercises-command.js";
import {
  EvaluateCombinedExercisesUseCase,
  type EvaluateCombinedExercisesUseCaseDependencies,
} from "./evaluate-combined-exercises-use-case.js";
import type { FormationInput } from "./simulate-battle-command.js";
import { SimulateCombinedExerciseUseCase } from "./simulate-combined-exercise-use-case.js";
import {
  createEncounterId,
  createMemoryDefinitionId,
  createSkillDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import { createEncounterDefinition } from "../../domain/catalog/definitions/encounter-definition.js";
import type { Clock } from "../../domain/ports/clock.js";
import { Mulberry32SeededRandomSourceProvider } from "../../infrastructure/random/seeded-random-source.js";
import { ManualClock } from "../../testing/clock/manual-clock.js";
import { FixedBattleIdGenerator } from "../../testing/id/fixed-battle-id-generator.js";
import { CatalogBuilder, type TestBattleCatalog } from "../../testing/scenario/catalog-builder.js";
import {
  attackSkill,
  damageEffectAction,
  formationSlot,
  unitDefinition,
} from "../../testing/scenario/definition-builders.js";

const SEED = "issue-1076";
const ENGINE_REVISION = "engine-test";
const CONTEXT = { requestId: "test", deadlineEpochMs: Number.MAX_SAFE_INTEGER };
const ENCOUNTER = "ENC_CRITICAL";

/**
 * 会心率50%の味方が、攻撃しないボスと取り巻きに挑む。スコアが試行ごとに揺れるため、乱数源の
 * 取り違えを値の一致で検出できる。
 */
function combinedExerciseCatalog(): TestBattleCatalog {
  return new CatalogBuilder()
    .withUnit(
      unitDefinition("UNIT_CRITICAL", {
        baseStats: {
          maximumHp: 500,
          attack: 200,
          defense: 0,
          criticalRate: 0.5,
          criticalDamageBonus: 0.5,
          maximumAp: 1,
        },
        activeSkillDefinitionIds: [createSkillDefinitionId("SKL_ATTACK")],
      }),
      unitDefinition("UNIT_IDLE", { baseStats: { maximumHp: 500 } }),
      unitDefinition("UNIT_TEX", { category: "EXERCISE_ENEMY", exerciseActive: true }),
      unitDefinition("UNIT_ESCORT", {
        category: "COMBINED_EXERCISE_ENEMY",
        baseStats: { maximumHp: 100_000, defense: 0 },
      }),
      unitDefinition("UNIT_BOSS", {
        category: "COMBINED_EXERCISE_ENEMY",
        baseStats: { maximumHp: 700, defense: 0 },
      }),
    )
    .withSkill(attackSkill("SKL_ATTACK", "ACT_ATTACK", { guaranteedHit: true }))
    .withEffectAction(damageEffectAction("ACT_ATTACK"))
    .withEncounter(
      createEncounterDefinition({
        encounterId: ENCOUNTER,
        displayName: "攻撃しないボス",
        active: true,
        units: [
          { unitDefinitionId: "UNIT_ESCORT", position: { column: 0, row: "FRONT" } },
          { unitDefinitionId: "UNIT_BOSS", position: { column: 1, row: "FRONT" }, boss: true },
        ],
      }),
    )
    .build();
}

function formation(...unitIds: string[]): FormationInput {
  return {
    slots: unitIds.map((unitId, index) => formationSlot(unitId, index as 0 | 1 | 2)),
    memoryDefinitionIds: [],
  };
}

function exerciseCase(
  overrides: Partial<CombinedExerciseEvaluationCaseInput> = {},
): CombinedExerciseEvaluationCaseInput {
  return {
    caseId: "cex-a",
    allyFormations: [
      formation("UNIT_CRITICAL"),
      formation("UNIT_IDLE", "UNIT_CRITICAL"),
      formation("UNIT_CRITICAL"),
    ],
    encounterId: createEncounterId(ENCOUNTER),
    runIndices: [0, 1, 2, 3],
    ...overrides,
  };
}

function command(
  overrides: Partial<EvaluateCombinedExercisesCommand> = {},
): EvaluateCombinedExercisesCommand {
  return { seed: SEED, cases: [exerciseCase()], ...overrides };
}

function dependencies(clock: Clock = new ManualClock(0)) {
  return {
    battleCatalog: combinedExerciseCatalog(),
    battleIdGenerator: new FixedBattleIdGenerator(
      Array.from({ length: 200 }, (_, index) => `B_CEXEVAL_${index}`),
    ),
    clock,
    seededRandomSourceProvider: new Mulberry32SeededRandomSourceProvider(),
    runtimeInfo: { engineRevision: ENGINE_REVISION },
    limits: { maxCases: 8, maxTotalRuns: 32 },
  } satisfies EvaluateCombinedExercisesUseCaseDependencies;
}

function evaluate(
  input: EvaluateCombinedExercisesCommand,
  deps: EvaluateCombinedExercisesUseCaseDependencies = dependencies(),
  context = CONTEXT,
) {
  return new EvaluateCombinedExercisesUseCase(deps).execute(input, context);
}

/** 1試行も実行しないことを、BattleIdを1件も配らないことで固定する依存。 */
const noRunDependencies = () => ({
  ...dependencies(),
  battleIdGenerator: new FixedBattleIdGenerator([]),
});

function runsByKey(result: ReturnType<typeof evaluate>): Map<string, unknown> {
  return new Map(
    result.cases.flatMap((caseOutcome) =>
      caseOutcome.runs.map((run) => [`${caseOutcome.caseId}#${run.runIndex}`, run.result]),
    ),
  );
}

function captureApplicationError(execute: () => unknown): ApplicationError {
  try {
    execute();
  } catch (error) {
    if (error instanceof ApplicationError) {
      return error;
    }
    throw error;
  }
  throw new Error("expected an ApplicationError");
}

describe("EvaluateCombinedExercisesUseCase", () => {
  it("UT-CEXEVAL-001 [R-CEX-07]: each run is one whole combined exercise matching the single use case given the same seeded random source", () => {
    const caseInput = exerciseCase({ runIndices: [0, 7, 42] });
    const result = evaluate(command({ cases: [caseInput] }));

    expect(result).toMatchObject({
      seed: SEED,
      seedDerivationVersion: "MULBERRY32_FNV1A_SPLITMIX32_V1",
      catalogRevision: "test-rev-1",
      engineRevision: ENGINE_REVISION,
      requestedRuns: 3,
      completedRuns: 3,
      partial: false,
    });
    const runs = result.cases[0]!.runs;
    expect(new Set(runs.map((run) => run.result.totalScore)).size).toBeGreaterThan(1);
    for (const run of runs) {
      const single = new SimulateCombinedExerciseUseCase({
        battleCatalog: combinedExerciseCatalog(),
        battleIdGenerator: new FixedBattleIdGenerator(["B_SINGLE"]),
        clock: new ManualClock(0),
        randomSourceFactory: new Mulberry32SeededRandomSourceProvider().forRun(SEED, run.runIndex),
      }).execute(
        {
          allyFormations: caseInput.allyFormations,
          encounterId: caseInput.encounterId,
          logLevel: "DETAILED",
        },
        CONTEXT,
      );

      expect(run.result.totalScore).toBe(single.totalScore);
      expect(run.result.breakCount).toBe(single.breakCount);
      expect(run.result.completionReason).toBe(single.completionReason);
      expect(run.result.completedTurn).toBe(single.completedTurn);
      expect(run.result.stages).toEqual(single.stages);
      expect(run.result.units.map((unit) => unit.damageDealt)).toEqual(
        single.unitSummaries.map((summary) => summary.damageDealt),
      );
    }
  });

  it("UT-CEXEVAL-002: the same seed reproduces identical runs, and case order or splitting does not change them", () => {
    const caseA = exerciseCase();
    const caseB = exerciseCase({
      caseId: "cex-b",
      allyFormations: [formation("UNIT_CRITICAL", "UNIT_IDLE")],
      runIndices: [2, 5],
    });

    const together = runsByKey(evaluate(command({ cases: [caseA, caseB] })));
    expect(together.size).toBe(6);
    expect(runsByKey(evaluate(command({ cases: [caseB, caseA] })))).toEqual(together);
    const split = new Map([
      ...runsByKey(evaluate(command({ cases: [{ ...caseA, runIndices: [3, 0] }] }))),
      ...runsByKey(evaluate(command({ cases: [{ ...caseA, runIndices: [1, 2] }, caseB] }))),
    ]);
    expect(split).toEqual(together);
  });

  it("UT-CEXEVAL-003 [R-CEX-02, R-CEX-04]: reports every slot by formation and index with its appearance number, and the enemies by the encounter's order", () => {
    const run = evaluate(command({ cases: [exerciseCase({ runIndices: [0] })] })).cases[0]!.runs[0]!
      .result;

    expect(
      run.units.map((unit) => [
        unit.side,
        unit.formationNumber,
        unit.unitIndex,
        unit.unitDefinitionId,
        unit.appearanceNumber,
        unit.combatStatus,
      ]),
    ).toEqual([
      ["ALLY", 1, 0, "UNIT_CRITICAL", 1, "WITHDRAWN"],
      ["ALLY", 2, 0, "UNIT_IDLE", 1, "WITHDRAWN"],
      ["ALLY", 2, 1, "UNIT_CRITICAL", 2, "WITHDRAWN"],
      ["ALLY", 3, 0, "UNIT_CRITICAL", 3, "ACTIVE"],
      ["ENEMY", 1, 0, "UNIT_ESCORT", 1, "ACTIVE"],
      ["ENEMY", 1, 1, "UNIT_BOSS", 1, "ACTIVE"],
    ]);
  });

  it("UT-CEXEVAL-004 [R-CEX-06]: attributes every break to the ally slot of the formation that caused it", () => {
    const run = evaluate(
      command({
        cases: [
          exerciseCase({
            // ボスの正面に置き、取り巻きではなくボスを狙わせる。
            allyFormations: [
              formation("UNIT_IDLE", "UNIT_CRITICAL"),
              formation("UNIT_IDLE", "UNIT_CRITICAL"),
            ],
            runIndices: [0],
          }),
        ],
      }),
    ).cases[0]!.runs[0]!.result;

    expect(run.breakCount).toBeGreaterThan(0);
    expect(run.allyUnitBreaks.map((entry) => [entry.formationNumber, entry.unitIndex])).toEqual([
      [1, 0],
      [1, 1],
      [2, 0],
      [2, 1],
    ]);
    for (const stage of run.stages) {
      expect(
        run.allyUnitBreaks.find(
          (entry) => entry.formationNumber === stage.formationNumber && entry.unitIndex === 1,
        )!.breakCount,
      ).toBe(stage.breakCount);
    }
  });

  it("UT-CEXEVAL-005 [R-CEX-01]: shape violations of every case are rejected before any run with the case and formation in the path", () => {
    const error = captureApplicationError(() =>
      evaluate(
        command({
          cases: [
            exerciseCase(),
            exerciseCase({
              caseId: "cex-b",
              allyFormations: [1, 2, 3, 4].map(() => formation("UNIT_IDLE")),
            }),
            exerciseCase({
              caseId: "cex-c",
              allyFormations: [formation("UNIT_IDLE"), formation("UNIT_IDLE", "UNIT_IDLE")],
            }),
          ],
        }),
        noRunDependencies(),
      ),
    );

    expect(error.code).toBe("INVALID_COMMAND");
    expect(error.violations.map((violation) => violation.path)).toEqual([
      "cases[1].allyFormations",
      "cases[2].allyFormations[1].slots[1].unitDefinitionId",
    ]);
  });

  it("UT-CEXEVAL-006 [R-CEX-01]: unknown encounters, units and memories of every case are reported together before any run", () => {
    const error = captureApplicationError(() =>
      evaluate(
        command({
          cases: [
            exerciseCase({ encounterId: createEncounterId("ENC_UNKNOWN") }),
            exerciseCase({
              caseId: "cex-b",
              allyFormations: [
                {
                  ...formation("UNIT_UNKNOWN"),
                  memoryDefinitionIds: [createMemoryDefinitionId("MEM_UNKNOWN")],
                },
              ],
            }),
          ],
        }),
        noRunDependencies(),
      ),
    );

    expect(error.code).toBe("DEFINITION_NOT_FOUND");
    expect(error.violations.map((violation) => violation.path)).toEqual([
      "cases[0].encounterId",
      "cases[1].allyFormations[0].slots[0].unitDefinitionId",
      "cases[1].allyFormations[0].memoryDefinitionIds[0]",
    ]);
  });

  it("UT-CEXEVAL-007 [R-CEX-01] (R-CEX-01 #5): an ally outside the PLAYABLE pool is rejected before any run", () => {
    const error = captureApplicationError(() =>
      evaluate(
        command({ cases: [exerciseCase({ allyFormations: [formation("UNIT_TEX")] })] }),
        noRunDependencies(),
      ),
    );

    expect(error.code).toBe("INVALID_COMMAND");
    expect(error.violations).toEqual([
      expect.objectContaining({
        path: "cases[0].allyFormations[0].slots[0].unitDefinitionId",
        ruleId: "R-CEX-01",
      }),
    ]);
  });

  it("UT-CEXEVAL-008: expected revisions that do not match reject the request before a single run", () => {
    const error = captureApplicationError(() =>
      evaluate(
        command({ expectedCatalogRevision: "older", expectedEngineRevision: "older" }),
        noRunDependencies(),
      ),
    );

    expect(error.code).toBe("INVALID_COMMAND");
    expect(error.violations.map((violation) => violation.path)).toEqual([
      "expectedCatalogRevision",
      "expectedEngineRevision",
    ]);
  });

  it("UT-CEXEVAL-009: a deadline that lands inside a combined exercise leaves that whole run incomplete instead of scoring it", () => {
    const clock = new ManualClock(0);
    const advancingClock: Clock = {
      now: () => {
        clock.advance(1);
        return clock.now();
      },
    };

    const partial = evaluate(command(), dependencies(advancingClock), {
      requestId: "test",
      deadlineEpochMs: 25,
    });
    const full = runsByKey(evaluate(command()));

    expect(partial.partial).toBe(true);
    expect(partial.completedRuns).toBeGreaterThan(0);
    expect(partial.completedRuns).toBeLessThan(4);
    const caseOutcome = partial.cases[0]!;
    expect([
      ...caseOutcome.runs.map((run) => run.runIndex),
      ...caseOutcome.incompleteRunIndices,
    ]).toEqual([0, 1, 2, 3]);
    for (const [key, value] of runsByKey(partial)) {
      expect(value).toEqual(full.get(key));
    }
  });
});
