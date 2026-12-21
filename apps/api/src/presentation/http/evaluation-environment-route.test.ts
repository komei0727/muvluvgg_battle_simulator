import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  buildServer,
  type GetEvaluationEnvironmentUseCasePort,
  type SimulateBattleUseCasePort,
} from "./build-server.js";
import type { ApiAccessKey } from "./protocol/access-key/access-key.js";

/**
 * 検証対象は`routes/evaluation-environment-route.ts`だが、無効化時の404・アクセスキー・
 * レスポンスschemaの直列化は`buildServer`が組み立てた実サーバーを通さないと観測できないため、
 * 他の評価系エンドポイントと同じくここへ置く。
 */
const PATH = "/api/v1/evaluation-environment";

const UNUSED_BATTLE_USE_CASE: SimulateBattleUseCasePort = {
  execute: () => {
    throw new Error("not used in this test file");
  },
};

const ENVIRONMENT = {
  catalogRevision: "2026-12-14.1",
  engineRevision: "abc123",
  seedDerivationVersion: "MULBERRY32_FNV1A_SPLITMIX32_V1",
};

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function serverWith(
  evaluationEnvironmentUseCase?: GetEvaluationEnvironmentUseCasePort,
  apiAccessKeys: readonly ApiAccessKey[] = [],
): Promise<FastifyInstance> {
  app = await buildServer(UNUSED_BATTLE_USE_CASE, {
    ...(evaluationEnvironmentUseCase !== undefined ? { evaluationEnvironmentUseCase } : {}),
    apiAccessKeys,
  });
  return app;
}

describe("GET /api/v1/evaluation-environment", () => {
  it("API-EVALENV-001: returns the identity a replay must name, without running a battle", async () => {
    const server = await serverWith({ execute: () => ENVIRONMENT });

    const response = await server.inject({ method: "GET", url: PATH });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual(ENVIRONMENT);
  });

  it("API-EVALENV-002: a server without the evaluation endpoints enabled answers 404", async () => {
    const server = await serverWith();

    const response = await server.inject({ method: "GET", url: PATH });

    expect(response.statusCode).toBe(404);
    expect(response.json<{ error: { code: string } }>().error.code).toBe("ENDPOINT_DISABLED");
  });

  it("API-EVALENV-003: a request without an access key is rejected with 401", async () => {
    const server = await serverWith(
      {
        execute: () => {
          throw new Error("must not answer without an access key");
        },
      },
      [{ label: "alice", key: "a".repeat(44) }],
    );

    const response = await server.inject({ method: "GET", url: PATH });

    expect(response.statusCode).toBe(401);
    expect(response.json<{ error: { code: string } }>().error.code).toBe("UNAUTHORIZED");
  });
});
