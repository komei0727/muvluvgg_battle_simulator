import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { buildServer as buildServerFn } from "../../presentation/http/build-server.js";
import type { SimulationWorkerPool as SimulationWorkerPoolClass } from "../../infrastructure/worker/simulation-worker-pool.js";
import type { ErrorResponseBody } from "../../application/contracts/error.js";
import type {
  CombinedExerciseEvaluationResponseBody,
  CombinedExerciseResponseBody,
} from "../../application/contracts/response.js";
import { loadCatalogFromDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";

/**
 * `POST /api/v1/combined-exercise-simulations`と`POST /api/v1/combined-exercise-evaluations`の
 * 縦切りEnd-to-End。結果は
 * 編成別のスコア・全編成のroster・途中で加わるユニットの差分を持ち、Worker Threadとの境界を
 * structured cloneで越えるため、実Workerを通して形が保たれることを確かめる。
 * `battle-simulation-http-worker.e2e.test.ts`と同じ理由で`buildServer`・
 * `SimulationWorkerPool`をコンパイル済み`dist/`から揃えてimportする（src版と
 * dist版の二重ロードで`ApplicationError`のinstanceof判定が壊れるのを避けるため）。
 */
const apiPackageRoot = fileURLToPath(new URL("../../../", import.meta.url));
const tscBin = fileURLToPath(new URL("../../../node_modules/.bin/tsc", import.meta.url));
const distPoolUrl = new URL(
  "../../../dist/infrastructure/worker/simulation-worker-pool.js",
  import.meta.url,
);
const distBuildServerUrl = new URL(
  "../../../dist/presentation/http/build-server.js",
  import.meta.url,
);

function fixturePath(...segments: string[]): string {
  return fileURLToPath(
    new URL(`../../infrastructure/catalog/__fixtures__/${segments.join("/")}`, import.meta.url),
  );
}

const CATALOG_DIR = fixturePath("runtime", "valid", "combined-exercise");
const CATALOG_REVISION = loadCatalogFromDirectory(CATALOG_DIR).catalogRevision;
const COMBINED_EXERCISE_SIMULATIONS_PATH = "/api/v1/combined-exercise-simulations";
const COMBINED_EXERCISE_EVALUATIONS_PATH = "/api/v1/combined-exercise-evaluations";

const ENGINE_REVISION = "e2e-engine";

const FORMATION = {
  units: [{ unitDefinitionId: "UNIT_001", position: { column: 0, row: "FRONT" } }],
  memoryDefinitionIds: [],
};

describe("HTTP -> Worker -> UseCase -> Battle -> Response for a combined exercise", () => {
  let SimulationWorkerPool: typeof SimulationWorkerPoolClass;
  let buildServer: typeof buildServerFn;

  beforeAll(async () => {
    execFileSync(tscBin, ["-p", "tsconfig.json"], { cwd: apiPackageRoot, stdio: "inherit" });
    expect(existsSync(fileURLToPath(distPoolUrl))).toBe(true);
    expect(existsSync(fileURLToPath(distBuildServerUrl))).toBe(true);
    const compiledPool = (await import(distPoolUrl.href)) as {
      SimulationWorkerPool: typeof SimulationWorkerPoolClass;
    };
    const compiledServer = (await import(distBuildServerUrl.href)) as {
      buildServer: typeof buildServerFn;
    };
    SimulationWorkerPool = compiledPool.SimulationWorkerPool;
    buildServer = compiledServer.buildServer;
  }, 120_000);

  let pool: SimulationWorkerPoolClass | undefined;
  let app: FastifyInstance | undefined;

  async function startServer(
    options: { simulationTimeoutMs?: number; maxTotalRuns?: number } = {},
  ): Promise<FastifyInstance> {
    pool = await SimulationWorkerPool.create({
      catalogDir: CATALOG_DIR,
      catalogRevision: CATALOG_REVISION,
      minThreads: 1,
      maxThreads: 1,
      engineRevision: ENGINE_REVISION,
      ...(options.maxTotalRuns !== undefined
        ? {
            combinedExerciseEvaluationLimits: { maxCases: 2, maxTotalRuns: options.maxTotalRuns },
          }
        : {}),
    });
    app = await buildServer(pool, {
      combinedExerciseUseCase: pool,
      combinedExerciseEvaluationUseCase: pool,
      replayEnabled: true,
      ...(options.simulationTimeoutMs !== undefined
        ? { simulationTimeoutMs: options.simulationTimeoutMs }
        : {}),
    });
    return app;
  }

  afterEach(async () => {
    await app?.close();
    await pool?.close();
    pool = undefined;
    app = undefined;
  });

  it("E2E-CEX-001 [R-CEX-04, R-CEX-07]: a real HTTP POST completes through an actual Worker Thread and returns the score by formation, the roster of every formation and the units that joined mid-battle", async () => {
    const server = await startServer();

    const response = await server.inject({
      method: "POST",
      url: COMBINED_EXERCISE_SIMULATIONS_PATH,
      payload: {
        // 同じユニットを別の編成へ置く（R-CEX-01は1編成内の重複だけを禁じる）。
        allyFormations: [FORMATION, FORMATION],
        encounterId: "ENC_001",
        options: { logLevel: "DETAILED" },
      },
    });

    expect(response.statusCode, response.body).toBe(200);
    const body = response.json<CombinedExerciseResponseBody>();
    expect(body.catalogRevision).toBe(CATALOG_REVISION);
    expect(body.result.stages.length).toBeGreaterThan(0);
    expect(body.result.stages.reduce((total, stage) => total + stage.score, 0)).toBe(
      body.result.totalScore,
    );
    expect(
      body.unitRoster.map(({ side, formationNumber, appearanceNumber, boss }) => [
        side,
        formationNumber,
        appearanceNumber,
        boss,
      ]),
    ).toEqual([
      ["ALLY", 1, 1, false],
      ["ALLY", 2, 2, false],
      ["ENEMY", 1, 1, false],
      ["ENEMY", 1, 1, true],
    ]);
    expect(
      body.stateTransitions.flatMap(
        ({ delta }) => delta.addedUnits?.map((unit) => unit.battleUnitId) ?? [],
      ),
    ).toEqual(["ally:2"]);
  });

  it("E2E-CEX-003 [R-CEX-07] (10_API設計.md「SimulationReplay」): the same replay always reproduces the same battle through the real Worker, with the detailed log", async () => {
    const server = await startServer();
    const replayOf = async (runIndex: number) => {
      const response = await server.inject({
        method: "POST",
        url: COMBINED_EXERCISE_SIMULATIONS_PATH,
        payload: {
          allyFormations: [FORMATION, FORMATION],
          encounterId: "ENC_001",
          replay: {
            seed: "combined-exercise",
            runIndex,
            expectedCatalogRevision: CATALOG_REVISION,
            expectedEngineRevision: ENGINE_REVISION,
            expectedSeedDerivationVersion: "MULBERRY32_FNV1A_SPLITMIX32_V1",
          },
        },
      });
      expect(response.statusCode, response.body).toBe(200);
      const body = response.json<CombinedExerciseResponseBody>();
      // 内部IDは戦闘IDを含むため、毎回変わる戦闘IDを固定の文字列へ置き換えて比べる。
      return JSON.stringify(body).replaceAll(body.battleId, "BATTLE");
    };

    const first = await replayOf(3);
    expect(JSON.parse(first)).toMatchObject({
      events: expect.arrayContaining([expect.anything()]) as unknown,
    });
    expect(await replayOf(3)).toBe(first);
    expect(await replayOf(4)).not.toBe(first);
  });

  it("E2E-CEX-002 [R-CEX-01]: rejects an unknown encounter through the real Worker with DEFINITION_NOT_FOUND", async () => {
    const server = await startServer();

    const response = await server.inject({
      method: "POST",
      url: COMBINED_EXERCISE_SIMULATIONS_PATH,
      payload: { allyFormations: [FORMATION], encounterId: "ENC_MISSING" },
    });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ error: { code: "DEFINITION_NOT_FOUND" } });
  });

  it("E2E-CEX-004 [R-CEX-06, R-CEX-07] (10_API設計.md「SimulationReplay」): every completed evaluation run is reproduced by the combined exercise POST through the real Worker", async () => {
    const server = await startServer();
    const exercise = { allyFormations: [FORMATION, FORMATION], encounterId: "ENC_001" };
    const evaluation = await server.inject({
      method: "POST",
      url: COMBINED_EXERCISE_EVALUATIONS_PATH,
      payload: {
        seed: "e2e-cex",
        expectedCatalogRevision: CATALOG_REVISION,
        expectedEngineRevision: ENGINE_REVISION,
        cases: [{ caseId: "c", ...exercise, runIndices: [42, 0, 5] }],
      },
    });
    expect(evaluation.statusCode, evaluation.body).toBe(200);
    const evaluated = evaluation.json<CombinedExerciseEvaluationResponseBody>();
    expect(evaluated).toMatchObject({ requestedRuns: 3, completedRuns: 3, partial: false });
    const { runs } = evaluated.cases[0]!;
    expect(runs.map((run) => run.runIndex)).toEqual([42, 0, 5]);

    for (const run of runs) {
      const response = await server.inject({
        method: "POST",
        url: COMBINED_EXERCISE_SIMULATIONS_PATH,
        payload: {
          ...exercise,
          replay: {
            seed: evaluated.seed,
            runIndex: run.runIndex,
            expectedCatalogRevision: evaluated.catalogRevision,
            expectedEngineRevision: evaluated.engineRevision,
            expectedSeedDerivationVersion: evaluated.seedDerivationVersion,
          },
        },
      });
      expect(response.statusCode, response.body).toBe(200);
      const body = response.json<CombinedExerciseResponseBody>();
      expect(body.result).toMatchObject({
        totalScore: run.totalScore,
        breakCount: run.breakCount,
        completionReason: run.completionReason,
        completedTurn: run.completedTurn,
        stages: run.stages,
      });
      expect(body.events.length).toBeGreaterThan(0);
    }
  });

  it("E2E-CEX-005: the run limit reaches the Worker, and an expired deadline is a 200 partial result listing every unfinished run", async () => {
    const limited = await startServer({ maxTotalRuns: 1 });
    const payload = {
      seed: "e2e-cex",
      cases: [
        { caseId: "c", allyFormations: [FORMATION], encounterId: "ENC_001", runIndices: [3, 1] },
      ],
    };
    const rejected = await limited.inject({
      method: "POST",
      url: COMBINED_EXERCISE_EVALUATIONS_PATH,
      payload,
    });
    expect(rejected.statusCode).toBe(422);
    expect(
      rejected.json<ErrorResponseBody>().error.violations.map((violation) => violation.path),
    ).toEqual(["/cases"]);
    await app?.close();
    await pool?.close();

    const expired = await startServer({ simulationTimeoutMs: 0 });
    const partial = await expired.inject({
      method: "POST",
      url: COMBINED_EXERCISE_EVALUATIONS_PATH,
      payload,
    });
    expect(partial.statusCode, partial.body).toBe(200);
    expect(partial.json()).toMatchObject({
      requestedRuns: 2,
      completedRuns: 0,
      partial: true,
      cases: [{ caseId: "c", runs: [], incompleteRunIndices: [3, 1] }],
    });
  });
});
