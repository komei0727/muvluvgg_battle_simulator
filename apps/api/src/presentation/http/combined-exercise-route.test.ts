import { Ajv } from "ajv";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  buildServer,
  type SimulateBattleUseCasePort,
  type SimulateCombinedExerciseUseCasePort,
} from "./build-server.js";
import { combinedExerciseResponseDocSchema } from "./schemas/simulation/combined-exercise-schema.js";
import type { CombinedExerciseResponseBody } from "../../application/contracts/response.js";
import { toSimulateCombinedExerciseCommand } from "../../application/simulation/simulate-combined-exercise-request-mapper.js";
import { SimulateCombinedExerciseUseCase } from "../../application/simulation/simulate-combined-exercise-use-case.js";
import { ManualClock } from "../../testing/clock/manual-clock.js";
import { FixedBattleIdGenerator } from "../../testing/id/fixed-battle-id-generator.js";
import { SequenceRandomSourceFactory } from "../../testing/random/sequence-random-source-factory.js";
import {
  combinedExerciseCatalog,
  DEPLOY_MEMORY_ID,
  LETHAL_ENCOUNTER,
  PASSIVE_ENCOUNTER,
} from "../../testing/scenario/combined-exercise-catalog.js";

/**
 * 検証対象は`routes/combined-exercise-route.ts`だが、protocol header・エラー変換・応答の
 * serializeは`buildServer`が組み立てた実サーバーを通さないと観測できないため、
 * `total-war-route.test.ts`と同じくここへ置く。
 */
const COMBINED_EXERCISE_SIMULATIONS_PATH = "/api/v1/combined-exercise-simulations";

const UNUSED_BATTLE_USE_CASE: SimulateBattleUseCasePort = {
  execute: () => {
    throw new Error("not used in this test file");
  },
};

function formationBody(unitIds: readonly string[], memoryIds: readonly string[] = []) {
  return {
    units: unitIds.map((unitDefinitionId, column) => ({
      unitDefinitionId,
      position: { column, row: "FRONT" },
    })),
    memoryDefinitionIds: [...memoryIds],
  };
}

/** 3編成とも5ターン戦って撤退する。3番目の編成だけが最終状態まで盤面に残る。 */
const REQUEST_BODY = {
  allyFormations: [
    formationBody(["UNIT_STRIKER"], [DEPLOY_MEMORY_ID]),
    formationBody(["UNIT_STRIKER"], [DEPLOY_MEMORY_ID]),
    formationBody(["UNIT_ALLY", "UNIT_STRIKER"]),
  ],
  encounterId: PASSIVE_ENCOUNTER,
};

/**
 * 固定結果のstubではなく実ユースケースを通す。複合戦術演習だけが発行するイベント・差分を
 * 公開レスポンスへ載せないと、公開Schemaとの不一致を検出できないためである。
 */
function buildRealUseCase(): SimulateCombinedExerciseUseCasePort {
  const useCase = new SimulateCombinedExerciseUseCase({
    battleCatalog: combinedExerciseCatalog(),
    battleIdGenerator: new FixedBattleIdGenerator(["B_CEX"]),
    randomSourceFactory: new SequenceRandomSourceFactory(Array.from({ length: 500 }, () => 0.5)),
    clock: new ManualClock(0),
  });
  return {
    executeCombinedExercise: (request, context) =>
      Promise.resolve(useCase.execute(toSimulateCombinedExerciseCommand(request), context)),
  };
}

interface ErrorBody {
  readonly error: {
    readonly code: string;
    readonly violations: readonly {
      readonly path?: string;
      readonly ruleId?: string;
      readonly definitionId?: string;
    }[];
  };
}

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

describe("POST /api/v1/combined-exercise-simulations (10_API設計.md「複合戦術演習をシミュレーションする」)", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function post(payload: object, useCase = buildRealUseCase()) {
    await app?.close();
    app = await buildServer(UNUSED_BATTLE_USE_CASE, { combinedExerciseUseCase: useCase });
    return app.inject({ method: "POST", url: COMBINED_EXERCISE_SIMULATIONS_PATH, payload });
  }

  it("API-CEX-001 [R-CEX-03, R-CEX-07] (10_API設計.md「CombinedExerciseResultResponse」): returns 200 with the total score broken down by formation, the breaks and the defeated escorts, and no outcome", async () => {
    const response = await post(REQUEST_BODY);

    expect(response.statusCode).toBe(200);
    const body = response.json<CombinedExerciseResponseBody>();
    expect(body).toMatchObject({
      schemaVersion: 1,
      battleId: "B_CEX",
      catalogRevision: "test-rev-1",
      encounterId: PASSIVE_ENCOUNTER,
    });
    expect(body.result).not.toHaveProperty("outcome");
    expect(body.result).toMatchObject({
      completionReason: "TURN_LIMIT_REACHED",
      completedTurn: 15,
    });
    expect(body.result.stages.map((stage) => [stage.formationNumber, stage.endTurn])).toEqual([
      [1, 5],
      [2, 10],
      [3, 15],
    ]);
    expect(sum(body.result.stages.map((stage) => stage.score))).toBe(body.result.totalScore);
    expect(sum(body.result.stages.map((stage) => stage.breakCount))).toBe(body.result.breakCount);
    expect(body.result.breaks).toHaveLength(body.result.breakCount);
    expect(Object.keys(body.result.breaks[0]!).sort()).toEqual([
      "breakNumber",
      "cumulativeScoreAtBreak",
      "formationNumber",
      "overkillDamage",
      "sourceUnitDefinitionId",
      "turnNumber",
    ]);
    expect(body.result.escortDefeats).toEqual([
      {
        battleUnitId: "enemy:1",
        unitDefinitionId: "UNIT_ESCORT",
        turnNumber: 1,
        formationNumber: 1,
      },
    ]);
  });

  it("API-CEX-002 [R-CEX-02, R-CEX-04] (10_API設計.md「CombinedExerciseUnitRosterResponse」「公開レベル」): SUMMARY still returns every formation's roster with the appearance number and the boss, and WITHDRAWN summaries", async () => {
    const body = (
      await post({ ...REQUEST_BODY, options: { logLevel: "SUMMARY" } })
    ).json<CombinedExerciseResponseBody>();

    expect(body).not.toHaveProperty("finalState");
    expect(body.events).toEqual([]);
    expect(body.stateTransitions).toEqual([]);
    expect(
      body.unitRoster.map((entry) => [
        entry.battleUnitId,
        entry.formationNumber,
        entry.appearanceNumber,
        entry.boss,
      ]),
    ).toEqual([
      ["ally:1", 1, 1, false],
      ["ally:2", 2, 2, false],
      ["ally:3", 3, 1, false],
      ["ally:4", 3, 3, false],
      ["enemy:1", 1, 1, false],
      ["enemy:2", 1, 1, true],
    ]);
    expect(Object.keys(body.unitRoster[0]!).sort()).toEqual([
      "appearanceNumber",
      "battleUnitId",
      "boss",
      "coordinate",
      "formationNumber",
      "formationPosition",
      "side",
      "unitDefinitionId",
    ]);
    expect(body.unitSummaries.map((summary) => summary.combatStatus)).toEqual([
      "WITHDRAWN",
      "WITHDRAWN",
      "ACTIVE",
      "ACTIVE",
      "DEFEATED",
      "ACTIVE",
    ]);
    expect(body.unitSummaries.every((summary) => !("deployed" in summary))).toBe(true);
    expect(body.initialState.formations).toEqual({
      ally: { formationCount: 3, activeFormationNumber: 1, defeatedCount: 0 },
      enemy: { formationCount: 1, activeFormationNumber: 1, defeatedCount: 0 },
    });
  });

  it("API-CEX-003 [R-CEX-04, R-CEX-05, R-CEX-06] (08_ドメインイベント.md「複合戦術演習イベント」): DETAILED publishes the formation end, the withdrawal, the removed effects, the exercise and the deployment deltas", async () => {
    const body = (
      await post({ ...REQUEST_BODY, options: { logLevel: "DETAILED" } })
    ).json<CombinedExerciseResponseBody>();

    const ends = body.events.filter((event) => event.type === "FORMATION_ENDED");
    expect(ends.map((event) => event.details)).toEqual([
      {
        formationNumber: 1,
        endReason: "TURN_LIMIT_REACHED",
        startTurn: 1,
        endTurn: 5,
        score: body.result.stages[0]!.score,
        withdrawnUnitIds: ["ally:1"],
      },
      {
        formationNumber: 2,
        endReason: "TURN_LIMIT_REACHED",
        startTurn: 6,
        endTurn: 10,
        score: body.result.stages[1]!.score,
        withdrawnUnitIds: ["ally:2"],
      },
    ]);
    const withdrawal = body.stateTransitions.find(
      (transition) => transition.causedBySequence === ends[0]!.sequence,
    );
    expect(withdrawal?.delta.units?.["ally:1"]).toEqual({
      combatStatus: { before: "ACTIVE", after: "WITHDRAWN" },
    });
    const deltas = body.stateTransitions.map((transition) => transition.delta);
    expect(
      deltas
        .filter((delta) => delta.addedUnits !== undefined)
        .map((delta) => delta.addedUnits?.map((unit) => [unit.battleUnitId, unit.formationNumber])),
    ).toEqual([
      [["ally:2", 2]],
      [
        ["ally:3", 3],
        ["ally:4", 3],
      ],
    ]);
    expect(deltas.some((delta) => delta.exercise?.totalScore !== undefined)).toBe(true);
    expect(deltas.some((delta) => delta.exercise?.breakCount !== undefined)).toBe(true);
    expect(body.events.find((event) => event.type === "BATTLE_COMPLETED")?.details).toEqual({
      completionReason: body.result.completionReason,
      completedTurn: body.result.completedTurn,
      totalScore: body.result.totalScore,
      breakCount: body.result.breakCount,
      stages: body.result.stages,
    });
    expect(body.events.find((event) => event.type === "UNIT_BROKEN")?.details).toMatchObject({
      formationNumber: 1,
      overkillDamage: body.result.breaks[0]!.overkillDamage,
    });
    expect(body.finalState?.units.map((unit) => [unit.battleUnitId, unit.combatStatus])).toEqual(
      body.unitSummaries.map((summary) => [summary.battleUnitId, summary.combatStatus]),
    );
  });

  // カバレッジ計測下で全スイートと並行すると、公開Schemaのcompileだけで既定値（5秒）を超えうる。
  it("API-CEX-004 (12_テスト戦略.md「実際の代表レスポンスが生成Schemaへ適合する」): withdrawn, wiped-out, DETAILED and SUMMARY 200 bodies all satisfy the doc schema this route publishes", async () => {
    const validate = new Ajv({ strict: false }).compile(combinedExerciseResponseDocSchema);
    for (const encounterId of [PASSIVE_ENCOUNTER, LETHAL_ENCOUNTER]) {
      for (const logLevel of ["DETAILED", "SUMMARY"] as const) {
        const response = await post({ ...REQUEST_BODY, encounterId, options: { logLevel } });

        expect(response.statusCode, `${encounterId} ${logLevel}`).toBe(200);
        const valid = validate(response.json());
        expect(valid, JSON.stringify(validate.errors?.slice(0, 5) ?? [], null, 2)).toBe(true);
      }
    }
  }, 30_000);

  it.each([
    ["turnLimit", { ...REQUEST_BODY, turnLimit: 10 }],
    ["enemyFormation", { ...REQUEST_BODY, enemyFormation: formationBody(["UNIT_BOSS"]) }],
    ["enemyFormations", { ...REQUEST_BODY, enemyFormations: [formationBody(["UNIT_BOSS"])] }],
    ["a missing encounterId", { allyFormations: REQUEST_BODY.allyFormations }],
    ["a missing allyFormations", { encounterId: PASSIVE_ENCOUNTER }],
    ["a non-string encounterId", { ...REQUEST_BODY, encounterId: 1 }],
  ])(
    "API-CEX-005 [R-CEX-01] (R-CEX-01 #4・#6、10_API設計.md「CombinedExerciseRequest」): rejects %s as a structural 400",
    async (_label, payload) => {
      const response = await post(payload);

      expect(response.statusCode).toBe(400);
      expect(response.json<ErrorBody>().error.code).toBe("MALFORMED_REQUEST");
    },
  );

  it("API-CEX-006 [R-CEX-01] (R-CEX-01 #1): zero or four formations are 422 INVALID_COMMAND on /allyFormations", async () => {
    for (const count of [0, 4]) {
      const response = await post({
        ...REQUEST_BODY,
        allyFormations: Array.from({ length: count }, () => formationBody(["UNIT_STRIKER"])),
      });

      expect(response.statusCode, String(count)).toBe(422);
      const { error } = response.json<ErrorBody>();
      expect(error.code).toBe("INVALID_COMMAND");
      expect(error.violations.map((violation) => violation.path)).toEqual(["/allyFormations"]);
    }
  });

  it("API-CEX-007 [R-CEX-01] (R-CEX-01 #3): a unit or memory repeated within one formation is 422 with the formation index, while another formation may reuse it", async () => {
    const response = await post({
      ...REQUEST_BODY,
      allyFormations: [
        formationBody(["UNIT_STRIKER"]),
        formationBody(["UNIT_STRIKER", "UNIT_STRIKER"], [DEPLOY_MEMORY_ID, DEPLOY_MEMORY_ID]),
      ],
    });

    expect(response.statusCode).toBe(422);
    const { error } = response.json<ErrorBody>();
    expect(error.code).toBe("INVALID_COMMAND");
    expect(error.violations).toEqual([
      expect.objectContaining({
        path: "/allyFormations/1/units/1/unitDefinitionId",
        ruleId: "R-CEX-01",
      }),
      expect.objectContaining({
        path: "/allyFormations/1/memoryDefinitionIds/1",
        ruleId: "R-CEX-01",
      }),
    ]);
  });

  it("API-CEX-008 [R-CEX-01] (R-CEX-01 #5): an ally outside the PLAYABLE pool is 422 INVALID_COMMAND with the rule id", async () => {
    const response = await post({
      ...REQUEST_BODY,
      allyFormations: [formationBody(["UNIT_STRIKER"]), formationBody(["UNIT_BOSS"])],
    });

    expect(response.statusCode).toBe(422);
    const { error } = response.json<ErrorBody>();
    expect(error.code).toBe("INVALID_COMMAND");
    expect(error.violations).toEqual([
      expect.objectContaining({
        path: "/allyFormations/1/units/0/unitDefinitionId",
        definitionId: "UNIT_BOSS",
        ruleId: "R-CEX-01",
      }),
    ]);
  });

  it("API-CEX-009 [R-CEX-01] (R-CEX-01 #7): an unknown encounter is 422 DEFINITION_NOT_FOUND on /encounterId", async () => {
    const response = await post({ ...REQUEST_BODY, encounterId: "ENC_MISSING" });

    expect(response.statusCode).toBe(422);
    const { error } = response.json<ErrorBody>();
    expect(error.code).toBe("DEFINITION_NOT_FOUND");
    expect(error.violations).toEqual([
      expect.objectContaining({ path: "/encounterId", definitionId: "ENC_MISSING" }),
    ]);
  });

  it("API-CEX-010 (10_API設計.md「公開レベル」): an unknown log level is 422 INVALID_COMMAND on /options/logLevel", async () => {
    const response = await post({ ...REQUEST_BODY, options: { logLevel: "DIAGNOSTIC" } });

    expect(response.statusCode).toBe(422);
    expect(response.json<ErrorBody>().error).toMatchObject({
      code: "INVALID_COMMAND",
      violations: [expect.objectContaining({ path: "/options/logLevel" })],
    });
  });

  it("API-CEX-011 (11_インフラストラクチャ設計.md「Graceful Shutdown」): answers 503 CAPACITY_EXCEEDED while draining, without reaching the use case", async () => {
    let reached = false;
    app = await buildServer(UNUSED_BATTLE_USE_CASE, {
      shutdownGate: { isShuttingDown: () => true },
      combinedExerciseUseCase: {
        executeCombinedExercise: () => {
          reached = true;
          return Promise.reject(new Error("must not be reached"));
        },
      },
    });

    const response = await app.inject({
      method: "POST",
      url: COMBINED_EXERCISE_SIMULATIONS_PATH,
      payload: REQUEST_BODY,
    });

    expect(response.statusCode).toBe(503);
    expect(response.json<ErrorBody>().error.code).toBe("CAPACITY_EXCEEDED");
    expect(reached).toBe(false);
  });

  it("API-CEX-012 (10_API設計.md「Inbound Adapterでの変換」「Cache-Control」): passes the body through unchanged and answers no-store with the request ID", async () => {
    const received: unknown[] = [];
    const realUseCase = buildRealUseCase();
    app = await buildServer(UNUSED_BATTLE_USE_CASE, {
      combinedExerciseUseCase: {
        executeCombinedExercise: (request, context) => {
          received.push(request);
          return realUseCase.executeCombinedExercise(request, context);
        },
      },
    });

    const payload = { ...REQUEST_BODY, options: { logLevel: "SUMMARY" } };
    const response = await app.inject({
      method: "POST",
      url: COMBINED_EXERCISE_SIMULATIONS_PATH,
      payload,
      headers: { "x-request-id": "ui-cex-1" },
    });

    expect(received).toEqual([payload]);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["x-request-id"]).toBe("ui-cex-1");
  });

  it("API-CEX-013: a server built without a combined exercise use case answers 500 instead of a fabricated result", async () => {
    app = await buildServer(UNUSED_BATTLE_USE_CASE);

    const response = await app.inject({
      method: "POST",
      url: COMBINED_EXERCISE_SIMULATIONS_PATH,
      payload: REQUEST_BODY,
    });

    expect(response.statusCode).toBe(500);
  });
});
