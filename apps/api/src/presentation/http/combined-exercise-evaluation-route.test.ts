import { Ajv } from "ajv";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  buildServer,
  type EvaluateCombinedExercisesUseCasePort,
  type SimulateBattleUseCasePort,
} from "./build-server.js";
import { combinedExerciseEvaluationResponseDocSchema } from "./schemas/simulation/combined-exercise-evaluation-schema.js";
import { ApplicationError } from "../../application/contracts/application-error.js";
import type { CombinedExerciseEvaluationResponseBody } from "../../application/contracts/response.js";
import { toEvaluateCombinedExercisesCommand } from "../../application/simulation/evaluate-combined-exercises-mapper.js";
import { EvaluateCombinedExercisesUseCase } from "../../application/simulation/evaluate-combined-exercises-use-case.js";
import { Mulberry32SeededRandomSourceProvider } from "../../infrastructure/random/seeded-random-source.js";
import { ManualClock } from "../../testing/clock/manual-clock.js";
import { FixedBattleIdGenerator } from "../../testing/id/fixed-battle-id-generator.js";
import {
  combinedExerciseCatalog,
  LETHAL_ENCOUNTER,
  PASSIVE_ENCOUNTER,
} from "../../testing/scenario/combined-exercise-catalog.js";

/**
 * 検証対象は`routes/combined-exercise-evaluation-route.ts`だが、protocol header・エラー変換・
 * 応答のserializeは`buildServer`が組み立てた実サーバーを通さないと観測できないため、他の
 * 大量試行と同じくここへ置く。
 */
const PATH = "/api/v1/combined-exercise-evaluations";

const UNUSED_BATTLE_USE_CASE: SimulateBattleUseCasePort = {
  execute: () => {
    throw new Error("not used in this test file");
  },
};

function realPort(): EvaluateCombinedExercisesUseCasePort {
  const useCase = new EvaluateCombinedExercisesUseCase({
    battleCatalog: combinedExerciseCatalog(),
    battleIdGenerator: new FixedBattleIdGenerator(
      Array.from({ length: 100 }, (_, index) => `B_API_${index}`),
    ),
    clock: new ManualClock(0),
    seededRandomSourceProvider: new Mulberry32SeededRandomSourceProvider(),
    runtimeInfo: { engineRevision: "engine-api" },
    limits: { maxCases: 4, maxTotalRuns: 6 },
  });
  return {
    executeCombinedExerciseEvaluation: (request, context) =>
      Promise.resolve(useCase.execute(toEvaluateCombinedExercisesCommand(request), context)),
  };
}

function formationBody(...unitIds: string[]) {
  return {
    units: unitIds.map((unitDefinitionId, column) => ({
      unitDefinitionId,
      position: { column, row: "FRONT" },
    })),
    memoryDefinitionIds: [],
  };
}

function caseBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    caseId: "c1",
    allyFormations: [formationBody("UNIT_STRIKER"), formationBody("UNIT_ALLY", "UNIT_STRIKER")],
    encounterId: PASSIVE_ENCOUNTER,
    runIndices: [0, 42],
    ...overrides,
  };
}

function requestBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { seed: "api-test", cases: [caseBody()], ...overrides };
}

function errorOf(response: { json: <T>() => T }) {
  return response.json<{ error: { code: string; violations: { path?: string }[] } }>().error;
}

describe("POST /api/v1/combined-exercise-evaluations (10_API設計.md「複合戦術演習を大量試行する」)", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function post(
    payload: Record<string, unknown>,
    useCase: EvaluateCombinedExercisesUseCasePort | undefined = realPort(),
  ) {
    await app?.close();
    app = await buildServer(UNUSED_BATTLE_USE_CASE, { combinedExerciseEvaluationUseCase: useCase });
    return app.inject({ method: "POST", url: PATH, payload });
  }

  it("API-CEXEVAL-001 [R-CEX-06, R-CEX-07] (10_API設計.md「CombinedExerciseEvaluationRunResponse」): returns the score, breaks and end reason by formation for every run, with the reproduction conditions", async () => {
    const response = await post(
      requestBody({
        cases: [caseBody(), caseBody({ caseId: "lethal", encounterId: LETHAL_ENCOUNTER })],
      }),
    );

    expect(response.statusCode, response.body).toBe(200);
    const body = response.json<CombinedExerciseEvaluationResponseBody>();
    expect(body).toMatchObject({
      schemaVersion: 1,
      seed: "api-test",
      seedDerivationVersion: "MULBERRY32_FNV1A_SPLITMIX32_V1",
      catalogRevision: "test-rev-1",
      engineRevision: "engine-api",
      requestedRuns: 4,
      completedRuns: 4,
      partial: false,
    });
    const run = body.cases[0]!.runs[1]!;
    expect(run).not.toHaveProperty("outcome");
    expect(run).toMatchObject({
      runIndex: 42,
      completionReason: "TURN_LIMIT_REACHED",
      completedTurn: 10,
    });
    expect(run.stages.reduce((total, stage) => total + stage.score, 0)).toBe(run.totalScore);
    expect(run.stages.reduce((total, stage) => total + stage.breakCount, 0)).toBe(run.breakCount);
    expect(body.cases[1]!.runs[0]!.stages.map((stage) => stage.endReason)).toEqual([
      "DEFEATED",
      "DEFEATED",
    ]);
  });

  it("API-CEXEVAL-002 [R-CEX-02, R-CEX-04]: identifies every slot by formation and index with its appearance number, marks withdrawn units, and the response satisfies the published schema", async () => {
    const response = await post(requestBody());

    const body = response.json<CombinedExerciseEvaluationResponseBody>();
    const run = body.cases[0]!.runs[0]!;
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
      ["ALLY", 1, 0, "UNIT_STRIKER", 1, "WITHDRAWN"],
      ["ALLY", 2, 0, "UNIT_ALLY", 1, "ACTIVE"],
      ["ALLY", 2, 1, "UNIT_STRIKER", 2, "ACTIVE"],
      ["ENEMY", 1, 0, "UNIT_ESCORT", 1, "DEFEATED"],
      ["ENEMY", 1, 1, "UNIT_BOSS", 1, "ACTIVE"],
    ]);
    expect(run.units[0]).not.toHaveProperty("deployed");
    expect(run.units[0]).not.toHaveProperty("reappearance");
    expect(run.allyUnitBreaks.map((entry) => [entry.formationNumber, entry.unitIndex])).toEqual([
      [1, 0],
      [2, 0],
      [2, 1],
    ]);

    const validate = new Ajv({ strict: false }).compile(
      combinedExerciseEvaluationResponseDocSchema,
    );
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
  });

  it("API-CEXEVAL-003 [R-CEX-01, R-CEX-03]: a missing seed, an enemy formation, a turn limit or an options object is a malformed request", async () => {
    const { seed: _omitted, ...withoutSeed } = requestBody();

    for (const payload of [
      withoutSeed,
      requestBody({ options: { logLevel: "DETAILED" } }),
      requestBody({ cases: [caseBody({ turnLimit: 15 })] }),
      requestBody({ cases: [caseBody({ enemyFormations: [formationBody("UNIT_ALLY")] })] }),
    ]) {
      expect((await post(payload)).statusCode, JSON.stringify(payload)).toBe(400);
    }
  });

  it("API-CEXEVAL-004 [R-CEX-01]: a fourth formation, a duplicate case id and an exceeded run budget are 422 with their case paths", async () => {
    const response = await post(
      requestBody({
        cases: [
          caseBody({ runIndices: [0, 1, 2, 3, 4] }),
          caseBody({ allyFormations: [1, 2, 3, 4].map(() => formationBody("UNIT_ALLY")) }),
        ],
      }),
    );

    expect(response.statusCode).toBe(422);
    expect(errorOf(response).code).toBe("INVALID_COMMAND");
    expect(errorOf(response).violations.map((violation) => violation.path)).toEqual([
      "/cases/1/caseId",
      "/cases",
      "/cases/1/allyFormations",
    ]);
  });

  it("API-CEXEVAL-005 [R-CEX-01] (R-CEX-01 #7): an unknown encounter is a DEFINITION_NOT_FOUND on the encounterId of its case", async () => {
    const response = await post(
      requestBody({ cases: [caseBody(), caseBody({ caseId: "c2", encounterId: "ENC_UNKNOWN" })] }),
    );

    expect(response.statusCode).toBe(422);
    expect(errorOf(response).code).toBe("DEFINITION_NOT_FOUND");
    expect(errorOf(response).violations.map((violation) => violation.path)).toEqual([
      "/cases/1/encounterId",
    ]);
  });

  it("API-CEXEVAL-006: mismatched expected revisions are a 422 on their own paths", async () => {
    const response = await post(
      requestBody({ expectedCatalogRevision: "older", expectedEngineRevision: "older" }),
    );

    expect(response.statusCode).toBe(422);
    expect(errorOf(response).violations.map((violation) => violation.path)).toEqual([
      "/expectedCatalogRevision",
      "/expectedEngineRevision",
    ]);
  });

  it("API-CEXEVAL-007: a server without the evaluation endpoints enabled answers 404", async () => {
    app = await buildServer(UNUSED_BATTLE_USE_CASE, {});
    const response = await app.inject({ method: "POST", url: PATH, payload: requestBody() });

    expect(response.statusCode).toBe(404);
    expect(errorOf(response).code).toBe("ENDPOINT_DISABLED");
  });

  it("API-CEXEVAL-008: execution errors keep their documented status instead of becoming results", async () => {
    const response = await post(requestBody(), {
      executeCombinedExerciseEvaluation: () =>
        Promise.reject(new ApplicationError("EXECUTION_LIMIT_EXCEEDED", [{ reason: "guard" }])),
    });

    expect(response.statusCode).toBe(503);
    expect(errorOf(response).code).toBe("EXECUTION_LIMIT_EXCEEDED");
  });
});
