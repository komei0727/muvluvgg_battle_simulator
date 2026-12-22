import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  buildServer,
  type PreviewTacticalExerciseUseCasePort,
  type SimulateBattleUseCasePort,
} from "./build-server.js";
import type { TacticalExercisePreviewResponseBody } from "../../application/contracts/response.js";
import { PreviewTacticalExerciseUseCase } from "../../application/simulation/preview-tactical-exercise-use-case.js";
import { toSimulateTacticalExerciseCommand } from "../../application/simulation/simulate-tactical-exercise-request-mapper.js";
import { ManualClock } from "../../testing/clock/manual-clock.js";
import { FixedBattleIdGenerator } from "../../testing/id/fixed-battle-id-generator.js";
import { SequenceRandomSourceFactory } from "../../testing/random/sequence-random-source-factory.js";
import type { TestBattleCatalog } from "../../testing/scenario/catalog-builder.js";
import {
  BUFF_BINDING,
  BUFF_SKILL_ID,
  SPEED_MEMORY_ID,
  SPEED_UP_ID,
  TRIGGER_PS_ID,
  previewCatalog,
} from "../../testing/scenario/tactical-exercise-preview-fixture.js";
import type { ApiAccessKey } from "./protocol/access-key/access-key.js";

/**
 * 検証対象は`routes/tactical-exercise-preview-route.ts`だが、無効化時の404・アクセスキー・
 * レスポンスschemaの直列化は`buildServer`が組み立てた実サーバーを通さないと観測できないため、
 * 他の評価系エンドポイントと同じくここへ置く。
 */
const PATH = "/api/v1/tactical-exercise-previews";

const UNUSED_BATTLE_USE_CASE: SimulateBattleUseCasePort = {
  execute: () => {
    throw new Error("not used in this test file");
  },
};

const REQUEST_BODY = {
  allyFormation: {
    units: [
      { unitDefinitionId: "UNIT_LEADER", position: { column: 0, row: "FRONT" } },
      { unitDefinitionId: "UNIT_STRONG", position: { column: 1, row: "FRONT" } },
      { unitDefinitionId: "UNIT_SLOW", position: { column: 2, row: "FRONT" } },
    ],
    memoryDefinitionIds: [SPEED_MEMORY_ID],
  },
  enemyFormation: {
    units: [{ unitDefinitionId: "UNIT_TARGET", position: { column: 1, row: "FRONT" } }],
    memoryDefinitionIds: [],
  },
};

/** 実ユースケースを合成Catalogの上で動かすport（HTTP契約を実結果で検証するため）。 */
function realUseCase(
  testCatalog: TestBattleCatalog = previewCatalog(),
): PreviewTacticalExerciseUseCasePort {
  const useCase = new PreviewTacticalExerciseUseCase({
    battleCatalog: testCatalog,
    battleIdGenerator: new FixedBattleIdGenerator(["B_API_PREVIEW"]),
    randomSourceFactory: new SequenceRandomSourceFactory(Array.from({ length: 200 }, () => 0.5)),
    clock: new ManualClock(0),
  });
  return {
    executeTacticalExercisePreview: (request, context) =>
      Promise.resolve(useCase.execute(toSimulateTacticalExerciseCommand(request), context)),
  };
}

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function serverWith(
  exercisePreviewUseCase?: PreviewTacticalExerciseUseCasePort,
  apiAccessKeys: readonly ApiAccessKey[] = [],
): Promise<FastifyInstance> {
  app = await buildServer(UNUSED_BATTLE_USE_CASE, {
    ...(exercisePreviewUseCase !== undefined ? { exercisePreviewUseCase } : {}),
    apiAccessKeys,
  });
  return app;
}

describe("POST /api/v1/tactical-exercise-previews", () => {
  it("API-TEXPREVIEW-001: returns the units, the first action queue and the stat-ordered target resolutions right before the first action", async () => {
    const testCatalog = previewCatalog();
    const server = await serverWith(realUseCase(testCatalog));

    const response = await server.inject({ method: "POST", url: PATH, payload: REQUEST_BODY });

    expect(response.statusCode).toBe(200);
    const body = response.json<TacticalExercisePreviewResponseBody>();
    expect(body).toMatchObject({
      schemaVersion: 1,
      catalogRevision: testCatalog.catalogRevision,
      turnNumber: 1,
    });
    expect(body.units.map((unit) => unit.battleUnitId)).toEqual([
      "ally:1",
      "ally:2",
      "ally:3",
      "enemy:1",
    ]);
    const slow = body.units.find((unit) => unit.battleUnitId === "ally:3")!;
    expect(slow.effects.map((effect) => effect.effectDefinitionId)).toEqual([SPEED_UP_ID]);
    expect(body.actionQueue[0]).toEqual({
      battleUnitId: "ally:3",
      reservedActionKind: "AS",
      actionSpeed: 115,
    });
    expect(body.targetResolutions).toContainEqual({
      ownerKind: "UNIT",
      side: "ALLY",
      battleUnitId: "ally:1",
      unitDefinitionId: "UNIT_LEADER",
      skillDefinitionId: BUFF_SKILL_ID,
      skillType: "AS",
      sequence: "RESOLUTION",
      targetBindingId: BUFF_BINDING,
      orderKeys: ["HIGHEST_ATTACK"],
      contextDependent: false,
      candidateUnitIds: ["ally:2", "ally:3", "ally:1"],
      selectedUnitIds: ["ally:2"],
      fallbackDepth: 0,
      candidateValues: [50, 40, 10],
      candidateValueKey: "HIGHEST_ATTACK",
      precedingOrderKeys: [],
      effectActionDefinitionIds: ["ACT_DEFENSE_UP"],
      openingSelections: [],
    });
    const contextDependent = body.targetResolutions.find(
      (entry) => entry.skillDefinitionId === TRIGGER_PS_ID,
    )!;
    expect(contextDependent.contextDependent).toBe(true);
    expect(contextDependent).not.toHaveProperty("selectedUnitIds");
    expect(body.targetResolutions).toContainEqual(
      expect.objectContaining({
        ownerKind: "MEMORY",
        memoryDefinitionId: SPEED_MEMORY_ID,
        memoryIndex: 0,
        triggeredEffectIndex: 0,
        sequence: "TRIGGERED_EFFECT",
        // 開始時に実際に速度を上げた相手（付与前の最遅）。
        openingSelections: [
          expect.objectContaining({ turnNumber: 0, selectedUnitIds: ["ally:3"] }),
        ],
      }),
    );
  });

  it("API-TEXPREVIEW-002: an enemy formation that is not exactly one unit is rejected with 422 INVALID_COMMAND", async () => {
    const server = await serverWith(realUseCase());

    const response = await server.inject({
      method: "POST",
      url: PATH,
      payload: {
        ...REQUEST_BODY,
        enemyFormation: {
          units: [
            { unitDefinitionId: "UNIT_TARGET", position: { column: 0, row: "FRONT" } },
            { unitDefinitionId: "UNIT_TARGET", position: { column: 1, row: "FRONT" } },
          ],
          memoryDefinitionIds: [],
        },
      },
    });

    expect(response.statusCode).toBe(422);
    expect(response.json<{ error: { code: string } }>().error.code).toBe("INVALID_COMMAND");
  });

  it("API-TEXPREVIEW-003: a server without the evaluation endpoints enabled answers 404 instead of running it", async () => {
    const server = await serverWith();

    const response = await server.inject({ method: "POST", url: PATH, payload: REQUEST_BODY });

    expect(response.statusCode).toBe(404);
    expect(response.json<{ error: { code: string } }>().error.code).toBe("ENDPOINT_DISABLED");
  });

  it("API-TEXPREVIEW-004: a request without an access key is rejected with 401 before the preview runs", async () => {
    const server = await serverWith(
      {
        executeTacticalExercisePreview: () => {
          throw new Error("must not run without an access key");
        },
      },
      [{ label: "alice", key: "a".repeat(44) }],
    );

    const response = await server.inject({ method: "POST", url: PATH, payload: REQUEST_BODY });

    expect(response.statusCode).toBe(401);
    expect(response.json<{ error: { code: string } }>().error.code).toBe("UNAUTHORIZED");
  });
});
