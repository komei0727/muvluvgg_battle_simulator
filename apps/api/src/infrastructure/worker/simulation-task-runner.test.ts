import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { createSimulationTaskRunner } from "./simulation-task-runner.js";
import { DEFAULT_SIMULATION_EXECUTION_LIMITS } from "../../application/simulation/battle-execution.js";
import type { WorkerSimulationTask } from "./worker-contract.js";
import { loadCatalogFromDirectory } from "../catalog/runtime/catalog-file-loader.js";
import { FixedBattleIdGenerator } from "../../testing/id/fixed-battle-id-generator.js";
import { ManualClock } from "../../testing/clock/manual-clock.js";
import { SequenceRandomSourceFactory } from "../../testing/random/sequence-random-source-factory.js";

function fixturePath(...segments: string[]): string {
  return fileURLToPath(new URL(`../catalog/__fixtures__/${segments.join("/")}`, import.meta.url));
}

const CATALOG_DIR = fixturePath("runtime", "valid", "minimal");
// R-TEX-11: 演習を完走させるタスクはEXERCISE_ENEMYユニット（UNIT_002）入りのfixtureを使う。
const EXERCISE_CATALOG_DIR = fixturePath("runtime", "valid", "exercise");
// R-CEX-01: 複合戦術演習は固定編成（ENC_001）を持つfixtureを使う。
const COMBINED_EXERCISE_CATALOG_DIR = fixturePath("runtime", "valid", "combined-exercise");

function minimalRequest(overrides: Record<string, unknown> = {}) {
  return {
    allyFormation: {
      units: [{ unitDefinitionId: "UNIT_001", position: { column: 0, row: "FRONT" } }],
      memoryDefinitionIds: [],
    },
    enemyFormation: {
      units: [{ unitDefinitionId: "UNIT_001", position: { column: 0, row: "FRONT" } }],
      memoryDefinitionIds: [],
    },
    turnLimit: 3,
    ...overrides,
  };
}

function buildTask(
  overrides: Partial<Extract<WorkerSimulationTask, { mode: "BATTLE_SIMULATION" }>> = {},
): WorkerSimulationTask {
  const catalog = loadCatalogFromDirectory(CATALOG_DIR);
  return {
    mode: "BATTLE_SIMULATION",
    requestId: "req-1",
    request: minimalRequest(),
    deadlineEpochMs: Date.now() + 30_000,
    expectedCatalogRevision: catalog.catalogRevision,
    ...overrides,
  };
}

/** 敵ちょうど1体・メモリーなし・`turnLimit`を持たない演習タスク（R-TEX-01）。 */
function buildExerciseTask(
  overrides: Partial<Extract<WorkerSimulationTask, { mode: "TACTICAL_EXERCISE" }>> = {},
  catalogDir: string = CATALOG_DIR,
): WorkerSimulationTask {
  const catalog = loadCatalogFromDirectory(catalogDir);
  const { turnLimit: _turnLimit, ...request } = minimalRequest();
  return {
    mode: "TACTICAL_EXERCISE",
    requestId: "req-exercise-1",
    request,
    deadlineEpochMs: Date.now() + 30_000,
    expectedCatalogRevision: catalog.catalogRevision,
    ...overrides,
  };
}

function combinedExerciseRequest() {
  const { allyFormation } = minimalRequest();
  return { allyFormations: [allyFormation, allyFormation], encounterId: "ENC_001" };
}

function combinedExerciseTask(
  overrides: Pick<Extract<WorkerSimulationTask, { mode: "COMBINED_EXERCISE" }>, "request">,
): WorkerSimulationTask {
  return {
    mode: "COMBINED_EXERCISE",
    requestId: "req-combined-exercise-1",
    deadlineEpochMs: Date.now() + 30_000,
    expectedCatalogRevision: loadCatalogFromDirectory(COMBINED_EXERCISE_CATALOG_DIR)
      .catalogRevision,
    ...overrides,
  };
}

function combinedExerciseRunner() {
  return createSimulationTaskRunner(loadCatalogFromDirectory(COMBINED_EXERCISE_CATALOG_DIR), {
    battleIdGenerator: new FixedBattleIdGenerator(["B_CEX"]),
    randomSourceFactory: new SequenceRandomSourceFactory(Array(2000).fill(0.5) as number[]),
    clock: new ManualClock(Date.now()),
  });
}

describe("createSimulationTaskRunner", () => {
  it("UT-TASKRUNNER-001: runs a minimal battle end-to-end and returns ok:true with the assembled result", () => {
    const catalog = loadCatalogFromDirectory(CATALOG_DIR);
    const runner = createSimulationTaskRunner(catalog, {
      battleIdGenerator: new FixedBattleIdGenerator(["B_1"]),
      randomSourceFactory: new SequenceRandomSourceFactory(Array(50).fill(0.5) as number[]),
      clock: new ManualClock(Date.now()),
    });

    const outcome = runner(buildTask({ expectedCatalogRevision: catalog.catalogRevision }));

    expect(outcome.ok).toBe(true);
    if (outcome.ok && outcome.mode === "BATTLE_SIMULATION") {
      expect(outcome.result.battleId).toBe("B_1");
      expect(outcome.result.catalogRevision).toBe(catalog.catalogRevision);
      expect(outcome.result.outcome).toEqual(expect.any(String));
    }
  });

  it("UT-TASKRUNNER-002: returns ok:false INVALID_DEFINITION when expectedCatalogRevision does not match the worker's loaded Catalog (11_インフラストラクチャ設計.md「Catalogリビジョンの一致」)", () => {
    const catalog = loadCatalogFromDirectory(CATALOG_DIR);
    const runner = createSimulationTaskRunner(catalog, {
      battleIdGenerator: new FixedBattleIdGenerator(["B_1"]),
      randomSourceFactory: new SequenceRandomSourceFactory(Array(50).fill(0.5) as number[]),
      clock: new ManualClock(Date.now()),
    });

    const outcome = runner(buildTask({ expectedCatalogRevision: "some-other-revision" }));

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe("INVALID_DEFINITION");
      expect(outcome.error.violations.length).toBeGreaterThan(0);
    }
  });

  it("UT-TASKRUNNER-003: converts an ApplicationError thrown by the UseCase into a serialized ok:false result", () => {
    const catalog = loadCatalogFromDirectory(CATALOG_DIR);
    const runner = createSimulationTaskRunner(catalog, {
      battleIdGenerator: new FixedBattleIdGenerator(["B_1"]),
      randomSourceFactory: new SequenceRandomSourceFactory(Array(50).fill(0.5) as number[]),
      clock: new ManualClock(Date.now()),
    });

    const outcome = runner(
      buildTask({
        expectedCatalogRevision: catalog.catalogRevision,
        request: minimalRequest({ turnLimit: 0 }),
      }),
    );

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe("INVALID_COMMAND");
    }
  });

  it("UT-TASKRUNNER-005 (11_インフラストラクチャ設計.md「キャンセルと期限」段階1): returns ok:false EXECUTION_TIMEOUT when the injected Clock has already passed task.deadlineEpochMs, without completing the Battle", () => {
    const catalog = loadCatalogFromDirectory(CATALOG_DIR);
    const clock = new ManualClock(1_000);
    const runner = createSimulationTaskRunner(catalog, {
      battleIdGenerator: new FixedBattleIdGenerator(["B_1"]),
      randomSourceFactory: new SequenceRandomSourceFactory(Array(50).fill(0.5) as number[]),
      clock,
    });

    const outcome = runner(
      buildTask({ expectedCatalogRevision: catalog.catalogRevision, deadlineEpochMs: 999 }),
    );

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe("EXECUTION_TIMEOUT");
    }
  });

  it("UT-TASKRUNNER-004 (11_インフラストラクチャ設計.md「ワーカー障害」): converts an unexpected non-ApplicationError into a safe INTERNAL_INVARIANT_VIOLATION with a diagnosticId, without leaking the original message", () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const catalog = loadCatalogFromDirectory(CATALOG_DIR);
      const runner = createSimulationTaskRunner(catalog, {
        battleIdGenerator: {
          next: () => {
            throw new Error("sensitive internal detail");
          },
        },
        randomSourceFactory: new SequenceRandomSourceFactory(Array(50).fill(0.5) as number[]),
        clock: new ManualClock(Date.now()),
      });

      const outcome = runner(buildTask({ expectedCatalogRevision: catalog.catalogRevision }));

      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.error.code).toBe("INTERNAL_INVARIANT_VIOLATION");
        expect(outcome.error.diagnosticId).toEqual(expect.any(String));
        expect(JSON.stringify(outcome.error)).not.toContain("sensitive internal detail");
      }
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
  it("UT-TASKRUNNER-006 (R-TEX-01 #4): dispatches a TACTICAL_EXERCISE task to the exercise use case and returns an exercise result tagged with the same mode", () => {
    const catalog = loadCatalogFromDirectory(EXERCISE_CATALOG_DIR);
    const runner = createSimulationTaskRunner(catalog, {
      battleIdGenerator: new FixedBattleIdGenerator(["B_EXERCISE"]),
      randomSourceFactory: new SequenceRandomSourceFactory(Array(500).fill(0.5) as number[]),
      clock: new ManualClock(Date.now()),
    });

    const outcome = runner(
      buildExerciseTask(
        {
          request: {
            allyFormation: minimalRequest().allyFormation,
            enemyFormation: {
              units: [{ unitDefinitionId: "UNIT_002", position: { column: 0, row: "FRONT" } }],
              memoryDefinitionIds: [],
            },
          },
        },
        EXERCISE_CATALOG_DIR,
      ),
    );

    expect(outcome.ok).toBe(true);
    if (outcome.ok && outcome.mode === "TACTICAL_EXERCISE") {
      expect(outcome.result.battleId).toBe("B_EXERCISE");
      // R-TEX-09 #1: 演習の終了理由は2つだけをとり、規定ターン数5を超えない。
      expect(outcome.result.completedTurn).toBeLessThanOrEqual(5);
      expect(["TURN_LIMIT_REACHED", "ALLY_DEFEATED"]).toContain(outcome.result.completionReason);
      expect(outcome.result.totalScore).toEqual(expect.any(Number));
      expect(outcome.result.breaks).toHaveLength(outcome.result.breakCount);
      expect(outcome.result).not.toHaveProperty("outcome");
    } else {
      expect.fail("expected an ok TACTICAL_EXERCISE outcome");
    }
  });

  it("UT-TASKRUNNER-007: keeps routing BATTLE_SIMULATION tasks to the battle use case, so the exercise mode does not change the existing task's result", () => {
    const catalog = loadCatalogFromDirectory(CATALOG_DIR);
    const runner = createSimulationTaskRunner(catalog, {
      battleIdGenerator: new FixedBattleIdGenerator(["B_1"]),
      randomSourceFactory: new SequenceRandomSourceFactory(Array(50).fill(0.5) as number[]),
      clock: new ManualClock(Date.now()),
    });

    const outcome = runner(buildTask());

    expect(outcome.ok).toBe(true);
    if (outcome.ok && outcome.mode === "BATTLE_SIMULATION") {
      expect(outcome.result.outcome).toEqual(expect.any(String));
      expect(outcome.result).not.toHaveProperty("totalScore");
    } else {
      expect.fail("expected an ok BATTLE_SIMULATION outcome");
    }
  });

  it("UT-TASKRUNNER-008 (R-TEX-01 #3): rejects an exercise task whose enemy formation is not exactly one memory-less unit with INVALID_COMMAND", () => {
    const catalog = loadCatalogFromDirectory(CATALOG_DIR);
    const runner = createSimulationTaskRunner(catalog, {
      battleIdGenerator: new FixedBattleIdGenerator(["B_EXERCISE"]),
      randomSourceFactory: new SequenceRandomSourceFactory(Array(50).fill(0.5) as number[]),
      clock: new ManualClock(Date.now()),
    });

    const outcome = runner(
      buildExerciseTask({
        request: {
          allyFormation: minimalRequest().allyFormation,
          enemyFormation: {
            units: [
              { unitDefinitionId: "UNIT_001", position: { column: 0, row: "FRONT" } },
              { unitDefinitionId: "UNIT_001", position: { column: 1, row: "FRONT" } },
            ],
            memoryDefinitionIds: [],
          },
        },
      }),
    );

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe("INVALID_COMMAND");
      expect(outcome.error.violations).toContainEqual(
        expect.objectContaining({ path: "enemyFormation.slots" }),
      );
    }
  });
  it("UT-TASKRUNNER-009 (11_インフラストラクチャ設計.md「SimulationExecutionGuard」「上限値は設定から受け取る」): passes the configured execution limits into the Battle it runs, so SIMULATION_MAX_* bounds Worker-side execution", () => {
    const catalog = loadCatalogFromDirectory(CATALOG_DIR);
    const runner = createSimulationTaskRunner(catalog, {
      battleIdGenerator: new FixedBattleIdGenerator(["B_LIMITED"]),
      randomSourceFactory: new SequenceRandomSourceFactory(Array(50).fill(0.5) as number[]),
      clock: new ManualClock(Date.now()),
      executionLimits: { ...DEFAULT_SIMULATION_EXECUTION_LIMITS, maxTotalEvents: 1 },
    });

    const outcome = runner(buildTask());

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe("EXECUTION_LIMIT_EXCEEDED");
    }
  });

  it("UT-TASKRUNNER-010 (Q-TEX-16): dispatches a TACTICAL_EXERCISE_EVALUATION task with the injected engine revision and returns run records tagged with the same mode", () => {
    const catalog = loadCatalogFromDirectory(EXERCISE_CATALOG_DIR);
    const runner = createSimulationTaskRunner(catalog, {
      battleIdGenerator: new FixedBattleIdGenerator(
        Array.from({ length: 20 }, (_, index) => `B_EVAL_${index}`),
      ),
      randomSourceFactory: new SequenceRandomSourceFactory([]),
      clock: new ManualClock(Date.now()),
      engineRevision: "engine-fixed",
    });
    const enemyFormation = {
      units: [{ unitDefinitionId: "UNIT_002", position: { column: 0, row: "FRONT" } }],
      memoryDefinitionIds: [],
    };
    const { allyFormation } = minimalRequest();

    const outcome = runner({
      mode: "TACTICAL_EXERCISE_EVALUATION",
      requestId: "req-evaluation-1",
      deadlineEpochMs: Date.now() + 30_000,
      expectedCatalogRevision: catalog.catalogRevision,
      request: {
        seed: "task-runner",
        cases: [
          { caseId: "a", allyFormation, enemyFormation, runIndices: [4, 9] },
          { caseId: "b", allyFormation, enemyFormation, runIndices: [9] },
        ],
      },
    });

    if (!outcome.ok || outcome.mode !== "TACTICAL_EXERCISE_EVALUATION") {
      expect.fail(
        `expected an ok TACTICAL_EXERCISE_EVALUATION outcome, got ${JSON.stringify(outcome)}`,
      );
    }
    expect(outcome.result).toMatchObject({
      seed: "task-runner",
      engineRevision: "engine-fixed",
      seedDerivationVersion: "MULBERRY32_FNV1A_SPLITMIX32_V1",
      catalogRevision: catalog.catalogRevision,
      completedRuns: 3,
    });
    const [caseA, caseB] = outcome.result.cases;
    expect(caseA!.runs.map((run) => run.runIndex)).toEqual([4, 9]);
    // 共通乱数法: 同一編成の別ケースは同じrunIndexで同じ乱数列を引くため一致する。
    expect(caseB!.runs[0]!.result).toEqual(caseA!.runs[1]!.result);
  });

  it("UT-TASKRUNNER-011 (Q-TEX-17): applies the tactical exercise limits, and a worker without an engine revision refuses the task", () => {
    const catalog = loadCatalogFromDirectory(EXERCISE_CATALOG_DIR);
    const dependencies = {
      battleIdGenerator: new FixedBattleIdGenerator([]),
      randomSourceFactory: new SequenceRandomSourceFactory([]),
      clock: new ManualClock(Date.now()),
    };
    const task: WorkerSimulationTask = {
      mode: "TACTICAL_EXERCISE_EVALUATION",
      requestId: "req-evaluation-2",
      deadlineEpochMs: Date.now() + 30_000,
      expectedCatalogRevision: catalog.catalogRevision,
      request: {
        seed: "task-runner",
        cases: [
          {
            caseId: "a",
            allyFormation: minimalRequest().allyFormation,
            enemyFormation: {
              units: [{ unitDefinitionId: "UNIT_002", position: { column: 0, row: "FRONT" } }],
              memoryDefinitionIds: [],
            },
            runIndices: [0, 1],
          },
        ],
      },
    };

    const limited = createSimulationTaskRunner(catalog, {
      ...dependencies,
      engineRevision: "engine-fixed",
      tacticalExerciseEvaluationLimits: { maxCases: 1, maxTotalRuns: 1 },
    });
    expect(limited(task)).toMatchObject({
      ok: false,
      error: { code: "INVALID_COMMAND", violations: [expect.objectContaining({ path: "cases" })] },
    });
    expect(createSimulationTaskRunner(catalog, dependencies)(task)).toMatchObject({
      ok: false,
      error: { code: "INTERNAL_INVARIANT_VIOLATION" },
    });
  });

  it("UT-TASKRUNNER-012 (09_アプリケーション設計.md「実行境界」): dispatches a TOTAL_WAR task to the total war use case and returns the total war result tagged with the same mode", () => {
    const catalog = loadCatalogFromDirectory(CATALOG_DIR);
    const runner = createSimulationTaskRunner(catalog, {
      battleIdGenerator: new FixedBattleIdGenerator(["B_TOTAL_WAR"]),
      randomSourceFactory: new SequenceRandomSourceFactory(Array(2000).fill(0.5) as number[]),
      clock: new ManualClock(Date.now()),
    });
    const { allyFormation, enemyFormation } = minimalRequest();

    const outcome = runner({
      mode: "TOTAL_WAR",
      requestId: "req-total-war-1",
      deadlineEpochMs: Date.now() + 30_000,
      expectedCatalogRevision: catalog.catalogRevision,
      request: {
        allyFormations: [allyFormation, allyFormation],
        enemyFormations: [enemyFormation],
      },
    });

    if (!outcome.ok || outcome.mode !== "TOTAL_WAR") {
      expect.fail(`expected an ok TOTAL_WAR outcome, got ${JSON.stringify(outcome)}`);
    }
    expect(outcome.result.battleId).toBe("B_TOTAL_WAR");
    expect(["ALLY_WIN", "ALLY_LOSE", "DRAW"]).toContain(outcome.result.outcome);
    expect(outcome.result.completedTurn).toBeLessThanOrEqual(15);
    expect(outcome.result.stages.length).toBeGreaterThan(0);
    // R-TWR-02: 同じユニットを2番目の編成へ置いたため、そちらだけが再登場になる。
    expect(
      outcome.result.unitRoster.map((entry) => [entry.battleUnitId, entry.reappearance]),
    ).toEqual([
      ["ally:1", false],
      ["ally:2", true],
      ["enemy:1", false],
    ]);
    // `options.logLevel`の省略は`SUMMARY`。
    expect(outcome.result.events).toEqual([]);
  });

  it("UT-TASKRUNNER-013 (R-TWR-01 #3): rejects a TOTAL_WAR task that repeats a unit within one formation with INVALID_COMMAND and the formation index in the path", () => {
    const catalog = loadCatalogFromDirectory(CATALOG_DIR);
    const runner = createSimulationTaskRunner(catalog, {
      battleIdGenerator: new FixedBattleIdGenerator(["B_1"]),
      randomSourceFactory: new SequenceRandomSourceFactory([]),
      clock: new ManualClock(Date.now()),
    });
    const { enemyFormation } = minimalRequest();

    const outcome = runner({
      mode: "TOTAL_WAR",
      requestId: "req-total-war-2",
      deadlineEpochMs: Date.now() + 30_000,
      expectedCatalogRevision: catalog.catalogRevision,
      request: {
        allyFormations: [
          {
            units: [
              { unitDefinitionId: "UNIT_001", position: { column: 0, row: "FRONT" } },
              { unitDefinitionId: "UNIT_001", position: { column: 1, row: "FRONT" } },
            ],
            memoryDefinitionIds: [],
          },
        ],
        enemyFormations: [enemyFormation],
      },
    });

    expect(outcome).toMatchObject({
      ok: false,
      error: {
        code: "INVALID_COMMAND",
        violations: [
          expect.objectContaining({ path: "allyFormations[0].slots[1].unitDefinitionId" }),
        ],
      },
    });
  });

  it("UT-TASKRUNNER-023 [R-CEX-01, R-CEX-02] (09_アプリケーション設計.md「実行境界」): dispatches a COMBINED_EXERCISE task to the combined exercise use case and returns its result tagged with the same mode", () => {
    const outcome = combinedExerciseRunner()(
      combinedExerciseTask({ request: combinedExerciseRequest() }),
    );

    if (!outcome.ok || outcome.mode !== "COMBINED_EXERCISE") {
      expect.fail(`expected an ok COMBINED_EXERCISE outcome, got ${JSON.stringify(outcome)}`);
    }
    expect(outcome.result).toMatchObject({ battleId: "B_CEX", encounterId: "ENC_001" });
    expect(
      outcome.result.unitRoster.map((entry) => [
        entry.battleUnitId,
        entry.appearanceNumber,
        entry.boss,
      ]),
    ).toEqual([
      ["ally:1", 1, false],
      ["ally:2", 2, false],
      ["enemy:1", 1, false],
      ["enemy:2", 1, true],
    ]);
    // `options.logLevel`の省略は`SUMMARY`。
    expect(outcome.result.events).toEqual([]);
  });

  it("UT-TASKRUNNER-024 [R-CEX-01] (R-CEX-01 #7): returns DEFINITION_NOT_FOUND for a COMBINED_EXERCISE task naming an unknown encounter", () => {
    expect(
      combinedExerciseRunner()(
        combinedExerciseTask({
          request: { ...combinedExerciseRequest(), encounterId: "ENC_MISSING" },
        }),
      ),
    ).toMatchObject({
      ok: false,
      error: {
        code: "DEFINITION_NOT_FOUND",
        violations: [expect.objectContaining({ path: "encounterId" })],
      },
    });
  });

  it("UT-TASKRUNNER-014: dispatches a BATTLE_EVALUATION task with the injected engine revision and the seeded provider", () => {
    const catalog = loadCatalogFromDirectory(CATALOG_DIR);
    const runner = createSimulationTaskRunner(catalog, {
      battleIdGenerator: new FixedBattleIdGenerator(["B_1", "B_2"]),
      randomSourceFactory: new SequenceRandomSourceFactory([]),
      clock: new ManualClock(Date.now()),
      engineRevision: "engine-fixed",
    });
    const { allyFormation, enemyFormation } = minimalRequest();

    const outcome = runner({
      mode: "BATTLE_EVALUATION",
      requestId: "req-battle-evaluation-1",
      deadlineEpochMs: Date.now() + 30_000,
      expectedCatalogRevision: catalog.catalogRevision,
      request: {
        seed: "runner",
        cases: [{ caseId: "c", allyFormation, enemyFormation, turnLimit: 3, runIndices: [4, 9] }],
      },
    });

    if (!outcome.ok || outcome.mode !== "BATTLE_EVALUATION") {
      expect.fail(`expected an ok BATTLE_EVALUATION outcome, got ${JSON.stringify(outcome)}`);
    }
    expect(outcome.result).toMatchObject({
      engineRevision: "engine-fixed",
      seedDerivationVersion: "MULBERRY32_FNV1A_SPLITMIX32_V1",
      catalogRevision: catalog.catalogRevision,
      completedRuns: 2,
    });
    expect(outcome.result.cases[0]!.runs.map((run) => run.runIndex)).toEqual([4, 9]);
  });

  it("UT-TASKRUNNER-015: dispatches a TOTAL_WAR_EVALUATION task and applies the total war limits", () => {
    const catalog = loadCatalogFromDirectory(CATALOG_DIR);
    const runner = createSimulationTaskRunner(catalog, {
      battleIdGenerator: new FixedBattleIdGenerator(["B_1"]),
      randomSourceFactory: new SequenceRandomSourceFactory([]),
      clock: new ManualClock(Date.now()),
      engineRevision: "engine-fixed",
      totalWarEvaluationLimits: { maxCases: 1, maxTotalRuns: 1 },
    });
    const { allyFormation, enemyFormation } = minimalRequest();
    const task = (runIndices: number[]): WorkerSimulationTask => ({
      mode: "TOTAL_WAR_EVALUATION",
      requestId: "req-total-war-evaluation-1",
      deadlineEpochMs: Date.now() + 30_000,
      expectedCatalogRevision: catalog.catalogRevision,
      request: {
        seed: "runner",
        cases: [
          {
            caseId: "c",
            allyFormations: [allyFormation],
            enemyFormations: [enemyFormation],
            runIndices,
          },
        ],
      },
    });

    const ok = runner(task([3]));
    if (!ok.ok || ok.mode !== "TOTAL_WAR_EVALUATION") {
      expect.fail(`expected an ok TOTAL_WAR_EVALUATION outcome, got ${JSON.stringify(ok)}`);
    }
    expect(ok.result.cases[0]!.runs.map((run) => run.runIndex)).toEqual([3]);

    expect(runner(task([0, 1]))).toMatchObject({
      ok: false,
      error: { code: "INVALID_COMMAND", violations: [expect.objectContaining({ path: "cases" })] },
    });
  });

  it("UT-TASKRUNNER-025 [R-CEX-01]: dispatches a COMBINED_EXERCISE_EVALUATION task and applies the combined exercise limits", () => {
    const catalog = loadCatalogFromDirectory(COMBINED_EXERCISE_CATALOG_DIR);
    const runner = createSimulationTaskRunner(catalog, {
      battleIdGenerator: new FixedBattleIdGenerator(["B_1"]),
      randomSourceFactory: new SequenceRandomSourceFactory([]),
      clock: new ManualClock(Date.now()),
      engineRevision: "engine-fixed",
      combinedExerciseEvaluationLimits: { maxCases: 1, maxTotalRuns: 1 },
    });
    const task = (runIndices: number[]): WorkerSimulationTask => ({
      mode: "COMBINED_EXERCISE_EVALUATION",
      requestId: "req-combined-exercise-evaluation-1",
      deadlineEpochMs: Date.now() + 30_000,
      expectedCatalogRevision: catalog.catalogRevision,
      request: {
        seed: "runner",
        cases: [{ caseId: "c", ...combinedExerciseRequest(), runIndices }],
      },
    });

    const ok = runner(task([3]));
    if (!ok.ok || ok.mode !== "COMBINED_EXERCISE_EVALUATION") {
      expect.fail(`expected an ok COMBINED_EXERCISE_EVALUATION outcome, got ${JSON.stringify(ok)}`);
    }
    expect(ok.result.engineRevision).toBe("engine-fixed");
    expect(ok.result.cases[0]!.runs.map((run) => run.runIndex)).toEqual([3]);

    expect(runner(task([0, 1]))).toMatchObject({
      ok: false,
      error: { code: "INVALID_COMMAND", violations: [expect.objectContaining({ path: "cases" })] },
    });
  });

  it("UT-TASKRUNNER-016: an evaluation task on a worker without an engine revision fails instead of answering with an unknown revision", () => {
    const catalog = loadCatalogFromDirectory(CATALOG_DIR);
    const runner = createSimulationTaskRunner(catalog, {
      battleIdGenerator: new FixedBattleIdGenerator([]),
      randomSourceFactory: new SequenceRandomSourceFactory([]),
      clock: new ManualClock(Date.now()),
    });
    const { allyFormation, enemyFormation } = minimalRequest();

    expect(
      runner({
        mode: "BATTLE_EVALUATION",
        requestId: "req-battle-evaluation-2",
        deadlineEpochMs: Date.now() + 30_000,
        expectedCatalogRevision: catalog.catalogRevision,
        request: {
          seed: "runner",
          cases: [{ caseId: "c", allyFormation, enemyFormation, turnLimit: 3, runIndices: [0] }],
        },
      }),
    ).toMatchObject({ ok: false, error: { code: "INTERNAL_INVARIANT_VIOLATION" } });
  });
  describe("replay of a seeded run (10_API設計.md「SimulationReplay」)", () => {
    const SEED = "replay-runner";
    const RUN_INDEX = 5;

    function seededRunner(catalogDir: string = CATALOG_DIR) {
      const catalog = loadCatalogFromDirectory(catalogDir);
      // 乱数列は(seed, runIndex)で決まる。既定の乱数源へ空列を渡し、再生がそれを使わないことも確かめる。
      const runner = createSimulationTaskRunner(catalog, {
        battleIdGenerator: new FixedBattleIdGenerator(["B_EVAL", "B_REPLAY"]),
        randomSourceFactory: new SequenceRandomSourceFactory([]),
        clock: new ManualClock(Date.now()),
        engineRevision: "engine-fixed",
      });
      const replay = {
        seed: SEED,
        runIndex: RUN_INDEX,
        expectedCatalogRevision: catalog.catalogRevision,
        expectedEngineRevision: "engine-fixed",
        expectedSeedDerivationVersion: "MULBERRY32_FNV1A_SPLITMIX32_V1",
      };
      const base = {
        requestId: "req-replay",
        deadlineEpochMs: Date.now() + 30_000,
        expectedCatalogRevision: catalog.catalogRevision,
      };
      return { runner, replay, base };
    }

    it("UT-TASKRUNNER-017: a BATTLE_SIMULATION task with replay reproduces the evaluated run and returns the detailed log", () => {
      const { runner, replay, base } = seededRunner();
      const { allyFormation, enemyFormation } = minimalRequest();

      const evaluated = runner({
        ...base,
        mode: "BATTLE_EVALUATION",
        request: {
          seed: SEED,
          cases: [
            { caseId: "c", allyFormation, enemyFormation, turnLimit: 3, runIndices: [RUN_INDEX] },
          ],
        },
      });
      const replayed = runner({
        ...base,
        mode: "BATTLE_SIMULATION",
        request: { allyFormation, enemyFormation, turnLimit: 3, replay },
      });

      if (!evaluated.ok || evaluated.mode !== "BATTLE_EVALUATION") {
        expect.fail(`expected an ok BATTLE_EVALUATION outcome, got ${JSON.stringify(evaluated)}`);
      }
      if (!replayed.ok || replayed.mode !== "BATTLE_SIMULATION") {
        expect.fail(`expected an ok BATTLE_SIMULATION outcome, got ${JSON.stringify(replayed)}`);
      }
      const run = evaluated.result.cases[0]!.runs[0]!.result;
      expect({
        outcome: replayed.result.outcome,
        completionReason: replayed.result.completionReason,
        completedTurn: replayed.result.completedTurn,
      }).toEqual({
        outcome: run.outcome,
        completionReason: run.completionReason,
        completedTurn: run.completedTurn,
      });
      expect(replayed.result.events.length).toBeGreaterThan(0);
    });

    it("UT-TASKRUNNER-018: a TACTICAL_EXERCISE task with replay reproduces the evaluated score, breaks, reason and turn", () => {
      const { runner, replay, base } = seededRunner(EXERCISE_CATALOG_DIR);
      const allyFormation = minimalRequest().allyFormation;
      const enemyFormation = {
        units: [{ unitDefinitionId: "UNIT_002", position: { column: 0, row: "FRONT" } }],
        memoryDefinitionIds: [],
      };

      const evaluated = runner({
        ...base,
        mode: "TACTICAL_EXERCISE_EVALUATION",
        request: {
          seed: SEED,
          cases: [{ caseId: "c", allyFormation, enemyFormation, runIndices: [RUN_INDEX] }],
        },
      });
      const replayed = runner({
        ...base,
        mode: "TACTICAL_EXERCISE",
        request: { allyFormation, enemyFormation, options: { logLevel: "DETAILED" }, replay },
      });

      if (!evaluated.ok || evaluated.mode !== "TACTICAL_EXERCISE_EVALUATION") {
        expect.fail(`expected an ok evaluation outcome, got ${JSON.stringify(evaluated)}`);
      }
      if (!replayed.ok || replayed.mode !== "TACTICAL_EXERCISE") {
        expect.fail(`expected an ok TACTICAL_EXERCISE outcome, got ${JSON.stringify(replayed)}`);
      }
      const run = evaluated.result.cases[0]!.runs[0]!.result;
      expect({
        totalScore: replayed.result.totalScore,
        breakCount: replayed.result.breakCount,
        completionReason: replayed.result.completionReason,
        completedTurn: replayed.result.completedTurn,
      }).toEqual({
        totalScore: run.totalScore,
        breakCount: run.breakCount,
        completionReason: run.completionReason,
        completedTurn: run.completedTurn,
      });
      expect(replayed.result.events.length).toBeGreaterThan(0);
    });

    it("UT-TEXPREVIEW-008: a TACTICAL_EXERCISE_PREVIEW task with replay returns the first action queue of the replayed run", () => {
      const { runner, replay, base } = seededRunner(EXERCISE_CATALOG_DIR);
      const allyFormation = minimalRequest().allyFormation;
      const enemyFormation = {
        units: [{ unitDefinitionId: "UNIT_002", position: { column: 0, row: "FRONT" } }],
        memoryDefinitionIds: [],
      };

      const replayed = runner({
        ...base,
        mode: "TACTICAL_EXERCISE",
        request: { allyFormation, enemyFormation, options: { logLevel: "DETAILED" }, replay },
      });
      const previewed = runner({
        ...base,
        mode: "TACTICAL_EXERCISE_PREVIEW",
        request: { allyFormation, enemyFormation, replay },
      });

      if (!replayed.ok || replayed.mode !== "TACTICAL_EXERCISE") {
        expect.fail(`expected an ok TACTICAL_EXERCISE outcome, got ${JSON.stringify(replayed)}`);
      }
      if (!previewed.ok || previewed.mode !== "TACTICAL_EXERCISE_PREVIEW") {
        expect.fail(`expected an ok preview outcome, got ${JSON.stringify(previewed)}`);
      }
      const firstQueue = replayed.result.events.find(
        (event) => event.type === "ACTION_QUEUE_CREATED",
      );
      expect(firstQueue).toBeDefined();
      expect(previewed.result.actionQueue).toEqual(
        (firstQueue!.details as { readonly reservations: unknown }).reservations,
      );
      expect(previewed.result.catalogRevision).toBe(replay.expectedCatalogRevision);
    });

    it("UT-TASKRUNNER-019: a TOTAL_WAR task with replay reproduces the evaluated outcome, stages and defeated formation counts", () => {
      const { runner, replay, base } = seededRunner();
      const { allyFormation, enemyFormation } = minimalRequest();
      const formations = {
        allyFormations: [allyFormation, allyFormation],
        enemyFormations: [enemyFormation],
      };

      const evaluated = runner({
        ...base,
        mode: "TOTAL_WAR_EVALUATION",
        request: { seed: SEED, cases: [{ caseId: "c", ...formations, runIndices: [RUN_INDEX] }] },
      });
      const replayed = runner({ ...base, mode: "TOTAL_WAR", request: { ...formations, replay } });

      if (!evaluated.ok || evaluated.mode !== "TOTAL_WAR_EVALUATION") {
        expect.fail(`expected an ok evaluation outcome, got ${JSON.stringify(evaluated)}`);
      }
      if (!replayed.ok || replayed.mode !== "TOTAL_WAR") {
        expect.fail(`expected an ok TOTAL_WAR outcome, got ${JSON.stringify(replayed)}`);
      }
      const run = evaluated.result.cases[0]!.runs[0]!.result;
      expect({
        outcome: replayed.result.outcome,
        completionReason: replayed.result.completionReason,
        completedTurn: replayed.result.completedTurn,
        stages: replayed.result.stages,
        defeatedFormationCounts: replayed.result.defeatedFormationCounts,
      }).toEqual({
        outcome: run.outcome,
        completionReason: run.completionReason,
        completedTurn: run.completedTurn,
        stages: run.stages,
        defeatedFormationCounts: run.defeatedFormationCounts,
      });
      expect(replayed.result.events.length).toBeGreaterThan(0);
    });

    it("UT-TASKRUNNER-026 [R-CEX-06, R-CEX-07]: a COMBINED_EXERCISE task with replay reproduces the evaluated score, breaks, stages, reason and turn", () => {
      const { runner, replay, base } = seededRunner(COMBINED_EXERCISE_CATALOG_DIR);
      const exercise = combinedExerciseRequest();

      const evaluated = runner({
        ...base,
        mode: "COMBINED_EXERCISE_EVALUATION",
        request: { seed: SEED, cases: [{ caseId: "c", ...exercise, runIndices: [RUN_INDEX] }] },
      });
      const replayed = runner({
        ...base,
        mode: "COMBINED_EXERCISE",
        request: { ...exercise, replay },
      });

      if (!evaluated.ok || evaluated.mode !== "COMBINED_EXERCISE_EVALUATION") {
        expect.fail(`expected an ok evaluation outcome, got ${JSON.stringify(evaluated)}`);
      }
      if (!replayed.ok || replayed.mode !== "COMBINED_EXERCISE") {
        expect.fail(`expected an ok COMBINED_EXERCISE outcome, got ${JSON.stringify(replayed)}`);
      }
      const run = evaluated.result.cases[0]!.runs[0]!.result;
      expect({
        totalScore: replayed.result.totalScore,
        breakCount: replayed.result.breakCount,
        completionReason: replayed.result.completionReason,
        completedTurn: replayed.result.completedTurn,
        stages: replayed.result.stages,
      }).toEqual({
        totalScore: run.totalScore,
        breakCount: run.breakCount,
        completionReason: run.completionReason,
        completedTurn: run.completedTurn,
        stages: run.stages,
      });
      expect(replayed.result.events.length).toBeGreaterThan(0);
    });

    it("UT-TASKRUNNER-020: a replay whose identity or log level does not match is rejected with INVALID_COMMAND before any battle starts", () => {
      const { runner, replay, base } = seededRunner();
      const { allyFormation, enemyFormation } = minimalRequest();

      const outcome = runner({
        ...base,
        mode: "BATTLE_SIMULATION",
        request: {
          allyFormation,
          enemyFormation,
          turnLimit: 3,
          options: { logLevel: "SUMMARY" },
          replay: {
            ...replay,
            expectedCatalogRevision: "other-catalog",
            expectedEngineRevision: "other-engine",
            expectedSeedDerivationVersion: "OTHER_DERIVATION",
          },
        },
      });

      expect(outcome).toMatchObject({ ok: false, error: { code: "INVALID_COMMAND" } });
      if (!outcome.ok) {
        expect(outcome.error.violations.map((violation) => violation.path)).toEqual([
          "replay.expectedCatalogRevision",
          "replay.expectedEngineRevision",
          "replay.expectedSeedDerivationVersion",
          "options.logLevel",
        ]);
      }
    });

    it("UT-TASKRUNNER-021: a replay on a worker without an engine revision fails instead of replaying an unidentified implementation", () => {
      const catalog = loadCatalogFromDirectory(CATALOG_DIR);
      const runner = createSimulationTaskRunner(catalog, {
        battleIdGenerator: new FixedBattleIdGenerator([]),
        randomSourceFactory: new SequenceRandomSourceFactory([]),
        clock: new ManualClock(Date.now()),
      });
      const { allyFormation, enemyFormation } = minimalRequest();

      expect(
        runner({
          mode: "TOTAL_WAR",
          requestId: "req-replay-no-engine",
          deadlineEpochMs: Date.now() + 30_000,
          expectedCatalogRevision: catalog.catalogRevision,
          request: {
            allyFormations: [allyFormation],
            enemyFormations: [enemyFormation],
            replay: {
              seed: "s",
              runIndex: 0,
              expectedCatalogRevision: catalog.catalogRevision,
              expectedEngineRevision: "engine-fixed",
              expectedSeedDerivationVersion: "MULBERRY32_FNV1A_SPLITMIX32_V1",
            },
          },
        }),
      ).toMatchObject({ ok: false, error: { code: "INTERNAL_INVARIANT_VIOLATION" } });
    });

    it("UT-TASKRUNNER-022 [R-CEX-07] (10_API設計.md「SimulationReplay」): a COMBINED_EXERCISE task with replay always returns the same detailed result for the same run, and another run index draws other random numbers", () => {
      // イベントが戦闘IDを含むため、毎回同じIDを払い出す新しいrunnerで比べる。
      const replayOf = (runIndex: number) => {
        const { runner, replay, base } = seededRunner(COMBINED_EXERCISE_CATALOG_DIR);
        const outcome = runner({
          ...base,
          mode: "COMBINED_EXERCISE",
          request: { ...combinedExerciseRequest(), replay: { ...replay, runIndex } },
        });
        if (!outcome.ok || outcome.mode !== "COMBINED_EXERCISE") {
          expect.fail(`expected an ok COMBINED_EXERCISE outcome, got ${JSON.stringify(outcome)}`);
        }
        return outcome.result;
      };

      const first = replayOf(RUN_INDEX);
      expect(first.events.length).toBeGreaterThan(0);
      expect(first.stateTransitions.length).toBeGreaterThan(0);
      expect(replayOf(RUN_INDEX)).toEqual(first);
      expect(replayOf(RUN_INDEX + 1).events).not.toEqual(first.events);
    });
  });
});
