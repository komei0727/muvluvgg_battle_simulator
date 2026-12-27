import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  buildServer,
  type BuildServerOptions,
  type GetBattleSimulationCatalogUseCasePort,
  type SimulateBattleUseCasePort,
} from "./build-server.js";
import { COMPRESSION_THRESHOLD_BYTES } from "./protocol/compression/compression.js";
import type { BattleSimulationCatalogResult } from "../../application/catalog/get-battle-simulation-catalog-use-case.js";
import { ApplicationError } from "../../application/contracts/application-error.js";
import { SimulationCapacityExceededError } from "../../application/simulation/simulation-capacity-exceeded-error.js";
import { buildOpenApiTestUseCase } from "../../testing/http/openapi-test-use-case.js";

/**
 * 応答の圧縮（`11_インフラストラクチャ設計.md`「圧縮」）。本文の大きさを自由に決められる
 * Catalog一覧GETを主な題材にする。圧縮は全ルートへ同じ設定で掛かる。
 *
 * `app.inject()`は`Accept-Encoding`を自動では付けず、応答も自動では展開しないため、
 * 送受信されるヘッダーと本文をそのまま検証できる。
 */
const CATALOG_PATH = "/api/v1/battle-simulation-catalog";
const SIMULATION_PATH = "/api/v1/battle-simulations";
const ALLOWED_ORIGIN = "https://komei0727.github.io";

const UNUSED_BATTLE_USE_CASE: SimulateBattleUseCasePort = {
  execute: () => {
    throw new Error("not used in this test");
  },
};

const MINIMAL_BATTLE_REQUEST = {
  allyFormation: {
    units: [{ unitDefinitionId: "UNIT_001", position: { column: 0, row: "FRONT" } }],
    memoryDefinitionIds: [],
  },
  enemyFormation: {
    units: [{ unitDefinitionId: "UNIT_001", position: { column: 0, row: "FRONT" } }],
    memoryDefinitionIds: [],
  },
  turnLimit: 1,
};

function catalogWithUnits(unitCount: number): BattleSimulationCatalogResult {
  return {
    catalogRevision: "rev-1",
    representationRevision: "rev-1",
    units: Array.from({ length: unitCount }, (_unused, index) => ({
      unitDefinitionId: `UNIT_${index}`,
      // UTF-8で複数バイトになる文字を含め、文字数とbyte数の取り違えを検出できるようにする。
      displayName: `【天命を受けし剣術乙女】御剣冥夜${index}`,
      characterName: "御剣冥夜",
      category: "PLAYABLE",
      attribute: "SHY",
      unitType: "PHYSICAL",
      role: "PHYSICAL_ATTACKER",
      positionAptitudes: ["FRONT"],
    })),
    memories: [],
    gearEffects: [],
    skills: [],
    effects: [],
    combinedExerciseEncounters: [],
  } as unknown as BattleSimulationCatalogResult;
}

function catalogUseCase(unitCount: number): GetBattleSimulationCatalogUseCasePort {
  const result = catalogWithUnits(unitCount);
  return { execute: () => result };
}

/** 閾値は超えるが、メインスレッドで一度に圧縮される大きさ。 */
const SMALL_COMPRESSIBLE_UNITS = 5;
/** ストリームで圧縮される大きさ（数百KB）。 */
const LARGE_UNITS = 2_000;

/** `Vary`は大文字小文字を区別しないfield名のリスト。 */
function varyFields(headers: Record<string, unknown>): readonly string[] {
  const value = headers["vary"];
  return (typeof value === "string" ? value : "")
    .split(",")
    .map((field) => field.trim().toLowerCase())
    .filter((field) => field.length > 0);
}

describe("buildServer response compression", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function serve(
    options: BuildServerOptions,
    useCase: SimulateBattleUseCasePort = UNUSED_BATTLE_USE_CASE,
  ): Promise<FastifyInstance> {
    app = await buildServer(useCase, { corsAllowedOrigins: [ALLOWED_ORIGIN], ...options });
    return app;
  }

  it.each([
    { label: "small", unitCount: SMALL_COMPRESSIBLE_UNITS },
    { label: "large", unitCount: LARGE_UNITS },
  ])(
    "API-COMPRESS-001 (11_インフラストラクチャ設計.md「圧縮担当と閾値」): a $label response is returned as gzip or br according to Accept-Encoding, and decompresses to exactly the uncompressed body",
    async ({ unitCount }) => {
      const server = await serve({ catalogUseCase: catalogUseCase(unitCount) });
      const plain = await server.inject({ method: "GET", url: CATALOG_PATH });
      expect(plain.rawPayload.byteLength).toBeGreaterThan(COMPRESSION_THRESHOLD_BYTES);

      for (const [encoding, decompress] of [
        ["gzip", gunzipSync],
        ["br", brotliDecompressSync],
      ] as const) {
        const response = await server.inject({
          method: "GET",
          url: CATALOG_PATH,
          headers: { "accept-encoding": encoding },
        });

        expect(response.statusCode).toBe(200);
        expect(response.headers["content-encoding"]).toBe(encoding);
        expect(response.headers["content-type"]).toBe("application/json; charset=utf-8");
        expect(response.rawPayload.byteLength).toBeLessThan(plain.rawPayload.byteLength);
        expect(decompress(response.rawPayload).equals(plain.rawPayload)).toBe(true);
      }
    },
  );

  it.each([
    { acceptEncoding: undefined },
    { acceptEncoding: "identity" },
    { acceptEncoding: "identity, gzip;q=0, br;q=0" },
    { acceptEncoding: "deflate" },
    { acceptEncoding: "zstd" },
  ])(
    "API-COMPRESS-002 (10_API設計.md「Accept-Encoding」): Accept-Encoding $acceptEncoding keeps the response uncompressed with its Content-Length",
    async ({ acceptEncoding }) => {
      const server = await serve({ catalogUseCase: catalogUseCase(LARGE_UNITS) });

      const response = await server.inject({
        method: "GET",
        url: CATALOG_PATH,
        headers: acceptEncoding === undefined ? {} : { "accept-encoding": acceptEncoding },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers["content-encoding"]).toBeUndefined();
      expect(response.headers["content-length"]).toBe(String(response.rawPayload.byteLength));
      expect(response.json<{ units: unknown[] }>().units).toHaveLength(LARGE_UNITS);
    },
  );

  it.each([
    // 主要なbrowserが送る形。同じ優先度なら、小さく速いbrを選ぶ。
    { acceptEncoding: "gzip, deflate, br, zstd", expected: "br" },
    { acceptEncoding: "gzip, deflate", expected: "gzip" },
    { acceptEncoding: "gzip;q=1.0, br;q=0.5", expected: "gzip" },
    { acceptEncoding: "br;q=0, gzip", expected: "gzip" },
    { acceptEncoding: "identity;q=1.0, gzip;q=0.5", expected: undefined },
  ])(
    "API-COMPRESS-003 (10_API設計.md「Accept-Encoding」): Accept-Encoding $acceptEncoding is answered with $expected",
    async ({ acceptEncoding, expected }) => {
      const server = await serve({ catalogUseCase: catalogUseCase(LARGE_UNITS) });

      const response = await server.inject({
        method: "GET",
        url: CATALOG_PATH,
        headers: { "accept-encoding": acceptEncoding },
      });

      expect(response.headers["content-encoding"]).toBe(expected);
    },
  );

  it("API-COMPRESS-004 (11_インフラストラクチャ設計.md「圧縮担当と閾値」): the threshold is 1 KiB measured in bytes — one byte below stays uncompressed, exactly 1 KiB is compressed", async () => {
    const server = await serve({});
    const respondWith = (path: string, byteLength: number): void => {
      // 3 byteの文字を混ぜ、文字数で比べていれば閾値未満と誤る本文にする。
      const body = `"${"あ".repeat(100)}${"x".repeat(byteLength - 302)}"`;
      expect(Buffer.byteLength(body)).toBe(byteLength);
      server.get(path, (_request, reply) => {
        void reply.type("application/json; charset=utf-8").send(body);
      });
    };
    respondWith("/below", 1_023);
    respondWith("/at", 1_024);

    const headers = { "accept-encoding": "gzip" };
    const below = await server.inject({ method: "GET", url: "/below", headers });
    const at = await server.inject({ method: "GET", url: "/at", headers });

    expect(below.headers["content-encoding"]).toBeUndefined();
    expect(below.rawPayload.byteLength).toBe(1_023);
    expect(at.headers["content-encoding"]).toBe("gzip");
    expect(gunzipSync(at.rawPayload).byteLength).toBe(1_024);
  });

  it("API-COMPRESS-005 (11_インフラストラクチャ設計.md「圧縮」): health checks stay uncompressed", async () => {
    const server = await serve({});

    for (const url of ["/health/live", "/health/ready"]) {
      const response = await server.inject({
        method: "GET",
        url,
        headers: { "accept-encoding": "gzip, br" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-encoding"]).toBeUndefined();
    }
  });

  it("API-COMPRESS-006 (RFC 9110 §12.5.5): Vary names Accept-Encoding once whether or not the response ended up compressed, and keeps the Origin that CORS adds", async () => {
    const server = await serve({ catalogUseCase: catalogUseCase(LARGE_UNITS) });
    const etag = (await server.inject({ method: "GET", url: CATALOG_PATH })).headers["etag"];

    const requests: readonly Record<string, string>[] = [
      {},
      { "accept-encoding": "identity" },
      { "accept-encoding": "gzip" },
      { "accept-encoding": "br" },
      // 304は、同じ要求へ200を返すときと同じ`Vary`を返す（RFC 9110 §15.4.5）。
      { "accept-encoding": "gzip", "if-none-match": String(etag) },
    ];
    for (const headers of requests) {
      const response = await server.inject({
        method: "GET",
        url: CATALOG_PATH,
        headers: { ...headers, origin: ALLOWED_ORIGIN },
      });
      expect([...varyFields(response.headers)].sort(), JSON.stringify(headers)).toEqual([
        "accept-encoding",
        "origin",
      ]);
      expect(response.headers["access-control-allow-origin"]).toBe(ALLOWED_ORIGIN);
      expect(response.headers["access-control-expose-headers"]).toBe(
        "X-Request-Id, Retry-After, ETag",
      );
    }
  });

  it("API-COMPRESS-007 (10_API設計.md「ETag」「If-None-Match」): every encoding of the catalog carries the same weak ETag and cache header, and that ETag is answered with an empty 304 regardless of Accept-Encoding", async () => {
    const server = await serve({ catalogUseCase: catalogUseCase(LARGE_UNITS) });

    for (const acceptEncoding of ["identity", "gzip", "br"]) {
      const headers = { "accept-encoding": acceptEncoding };
      const full = await server.inject({ method: "GET", url: CATALOG_PATH, headers });
      // 符号化が違う本文はbyte単位では一致しないため、強いETagを共有できない
      // （RFC 9110 §8.8.1）。
      expect(full.headers["etag"]).toBe('W/"rev-1"');
      expect(full.headers["cache-control"]).toBe("private, max-age=300");

      const conditional = await server.inject({
        method: "GET",
        url: CATALOG_PATH,
        headers: { ...headers, "if-none-match": 'W/"rev-1"' },
      });
      expect(conditional.statusCode).toBe(304);
      expect(conditional.rawPayload.byteLength).toBe(0);
      expect(conditional.headers["etag"]).toBe('W/"rev-1"');
      expect(conditional.headers["cache-control"]).toBe("private, max-age=300");
      expect(conditional.headers["content-encoding"]).toBeUndefined();
      expect(conditional.headers["content-type"]).toBeUndefined();
    }
  });

  it("API-COMPRESS-008 (10_API設計.md「エラーレスポンス」): a large error body is compressed without changing its status, headers, or content", async () => {
    const violations = Array.from({ length: 100 }, (_unused, index) => ({
      path: `allyFormation.units[${index}]`,
      reason: "unknown unit definition",
    }));
    const server = await serve(
      {},
      { execute: () => Promise.reject(new ApplicationError("INVALID_COMMAND", violations)) },
    );
    const send = (headers: Record<string, string>) =>
      server.inject({
        method: "POST",
        url: SIMULATION_PATH,
        headers: { ...headers, "x-request-id": "req-1" },
        payload: MINIMAL_BATTLE_REQUEST,
      });

    const plain = await send({});
    const compressed = await send({ "accept-encoding": "gzip" });

    expect(plain.statusCode).toBe(422);
    expect(plain.rawPayload.byteLength).toBeGreaterThan(COMPRESSION_THRESHOLD_BYTES);
    expect(compressed.statusCode).toBe(422);
    expect(compressed.headers["content-encoding"]).toBe("gzip");
    expect(compressed.headers["cache-control"]).toBe("no-store");
    expect(compressed.headers["x-request-id"]).toBe("req-1");
    expect(gunzipSync(compressed.rawPayload).equals(plain.rawPayload)).toBe(true);
  });

  it("API-COMPRESS-009 (10_API設計.md「Retry-After」): a capacity rejection keeps its 503 status, Retry-After, and JSON body for a client that accepts compression", async () => {
    const server = await serve(
      {},
      { execute: () => Promise.reject(new SimulationCapacityExceededError()) },
    );

    const response = await server.inject({
      method: "POST",
      url: SIMULATION_PATH,
      headers: { "accept-encoding": "gzip, br" },
      payload: MINIMAL_BATTLE_REQUEST,
    });

    expect(response.statusCode).toBe(503);
    expect(response.headers["retry-after"]).toBe("1");
    expect(response.headers["content-encoding"]).toBeUndefined();
    expect(response.json<{ error: { code: string } }>().error.code).toBe("CAPACITY_EXCEEDED");
  });

  it("API-COMPRESS-010: a compressed request body is not decompressed, so bodyLimit keeps bounding what the server parses", async () => {
    const server = await serve({});

    const response = await server.inject({
      method: "POST",
      url: SIMULATION_PATH,
      headers: { "content-type": "application/json", "content-encoding": "unknown-encoding" },
      payload: "{",
    });

    // 展開を有効にすると、未対応の`Content-Encoding`は本文を読む前に415になる。
    expect(response.statusCode).toBe(400);
    expect(response.json<{ error: { code: string } }>().error.code).toBe("MALFORMED_REQUEST");
  });

  it("API-COMPRESS-011 (RFC 9110 §9.3.2): HEAD on the catalog answers with the same validators as GET and no body for a client that accepts compression", async () => {
    const server = await serve({ catalogUseCase: catalogUseCase(LARGE_UNITS) });

    const response = await server.inject({
      method: "HEAD",
      url: CATALOG_PATH,
      headers: { "accept-encoding": "gzip" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.rawPayload.byteLength).toBe(0);
    expect(response.headers["etag"]).toBe('W/"rev-1"');
    expect(varyFields(response.headers)).toContain("accept-encoding");
  });

  it("API-COMPRESS-012 (10_API設計.md「HTTPヘッダー」): a battle response large enough to be compressed as a stream arrives complete, although its handler is async and finishes before the response does", async () => {
    // 圧縮がストリームになると、handlerが終わった時点では応答がまだ始まっていない。
    // handlerが`reply`を返さないと、Fastifyは応答が無いとみなして空の本文をもう一度送る。
    const send = async (headers: Record<string, string>) => {
      const server = await buildServer(buildOpenApiTestUseCase());
      try {
        return await server.inject({
          method: "POST",
          url: SIMULATION_PATH,
          headers,
          payload: {
            ...MINIMAL_BATTLE_REQUEST,
            turnLimit: 99,
            options: { logLevel: "DETAILED" },
          },
        });
      } finally {
        await server.close();
      }
    };

    const plain = await send({});
    expect(plain.statusCode).toBe(200);
    // プラグインがメインスレッドで一度に圧縮する上限（最大64 KiB）を超えていること。
    expect(plain.rawPayload.byteLength).toBeGreaterThan(64 * 1024);

    for (const [encoding, decompress] of [
      ["gzip", gunzipSync],
      ["br", brotliDecompressSync],
    ] as const) {
      const response = await send({ "accept-encoding": encoding });
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-encoding"]).toBe(encoding);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(decompress(response.rawPayload).equals(plain.rawPayload)).toBe(true);
    }
  });
});
