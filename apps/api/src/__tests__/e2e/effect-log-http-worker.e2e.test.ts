import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Ajv } from "ajv";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SimulationWorkerPool as SimulationWorkerPoolClass } from "../../infrastructure/worker/simulation-worker-pool.js";
import { loadCatalogFromDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import type { buildServer as buildServerFn } from "../../presentation/http/build-server.js";
import { battleSimulationResponseDocSchema } from "../../presentation/http/schemas/simulation/simulation-schema.js";
import { tacticalExerciseResponseDocSchema } from "../../presentation/http/schemas/simulation/tactical-exercise-schema.js";
import { totalWarResponseDocSchema } from "../../presentation/http/schemas/simulation/total-war-schema.js";

/**
 * 付与成功・付与拒否・マーカー解除の公開ログ（決定一覧 B177・B181・B182）を、3つのAPIで
 * 戦闘開始からWorkerを越えてHTTP応答まで通す代表例。継続ダメージの種別とスキップ理由の
 * 全組合せは`presentation/http/effect-log-contract.test.ts`が持つ。
 *
 * 専用Catalogのスキルは、炎上の付与→免疫の付与→炎上の付与（拒否）→マーカーの付与→解除→
 * 解除（未所持）を1回の使用で行う。`buildServer`とWorker Poolをコンパイル済み`dist/`から
 * 揃えてimportする理由は`battle-simulation-http-worker.e2e.test.ts`と同じ。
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
const CATALOG_DIR = fileURLToPath(
  new URL("../../infrastructure/catalog/__fixtures__/runtime/valid/effect-log", import.meta.url),
);

function formation(unitDefinitionId: string) {
  return {
    units: [{ unitDefinitionId, position: { column: 0, row: "FRONT" } }],
    memoryDefinitionIds: [],
  };
}

const DETAILED = { options: { logLevel: "DETAILED" } };

describe("HTTP -> Worker -> Battle -> Response for grants, rejections, marker removals and resource changes", () => {
  let pool: SimulationWorkerPoolClass;
  let app: FastifyInstance;

  beforeAll(async () => {
    execFileSync(tscBin, ["-p", "tsconfig.json"], { cwd: apiPackageRoot, stdio: "inherit" });
    const { SimulationWorkerPool } = (await import(distPoolUrl.href)) as {
      SimulationWorkerPool: typeof SimulationWorkerPoolClass;
    };
    const { buildServer } = (await import(distBuildServerUrl.href)) as {
      buildServer: typeof buildServerFn;
    };
    pool = await SimulationWorkerPool.create({
      catalogDir: CATALOG_DIR,
      catalogRevision: loadCatalogFromDirectory(CATALOG_DIR).catalogRevision,
      minThreads: 1,
      maxThreads: 1,
    });
    app = await buildServer(pool, { exerciseUseCase: pool, totalWarUseCase: pool });
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await pool?.close();
  });

  it.each([
    {
      mode: "battle",
      url: "/api/v1/battle-simulations",
      schema: battleSimulationResponseDocSchema,
      payload: {
        allyFormation: formation("UNIT_001"),
        enemyFormation: formation("UNIT_001"),
        turnLimit: 1,
        ...DETAILED,
      },
    },
    {
      mode: "tactical exercise",
      url: "/api/v1/tactical-exercises",
      schema: tacticalExerciseResponseDocSchema,
      payload: {
        allyFormation: formation("UNIT_001"),
        enemyFormation: formation("UNIT_002"),
        ...DETAILED,
      },
    },
    {
      mode: "total war",
      url: "/api/v1/total-war-simulations",
      schema: totalWarResponseDocSchema,
      payload: {
        allyFormations: [formation("UNIT_001")],
        enemyFormations: [formation("UNIT_001")],
        ...DETAILED,
      },
    },
  ])(
    "E2E-HTTP-WORKER-003 [R-EFF-03, R-EFF-10, R-ACT-04]: a $mode publishes an applied burn, a rejected burn, the removal totals and what raised the HP",
    async ({ url, schema, payload }) => {
      const response = await app.inject({ method: "POST", url, payload });
      expect(response.statusCode, response.body.slice(0, 500)).toBe(200);
      const body = response.json<{
        events: { type: string; skillUseId?: string; details: Record<string, unknown> }[];
      }>();
      const validate = new Ajv({ strict: false }).compile(schema);
      expect(validate(body), JSON.stringify(validate.errors?.slice(0, 5))).toBe(true);

      // 最初のスキル使用は、直前の効果が無い状態から始まる。
      const firstUse = body.events.find((event) => event.type === "EFFECT_ACTION_COMPLETED");
      const published = body.events.filter(
        ({ type, skillUseId, details }) =>
          skillUseId === firstUse?.skillUseId &&
          (type === "EFFECT_APPLICATION_REJECTED" ||
            (type === "RESOURCE_CHANGED" && details["reason"] === "EFFECT_ACTION") ||
            (type === "EFFECT_APPLIED" && details["effectActionDefinitionId"] === "ACT_BURN") ||
            (type === "EFFECT_ACTION_COMPLETED" &&
              details["effectActionKind"] === "REMOVE_MARKER")),
      );
      const burn = {
        effectKind: "APPLY_CONTINUOUS_DAMAGE",
        categories: ["DEBUFF", "STATUS"],
        continuousDamageKind: "BURN",
      };
      expect(published).toMatchObject([
        { type: "EFFECT_APPLIED", details: burn },
        { type: "EFFECT_APPLICATION_REJECTED", details: burn },
        {
          type: "EFFECT_ACTION_COMPLETED",
          details: {
            resultKind: "APPLIED",
            markerId: "MARKER_TEST",
            totalStackBefore: 1,
            totalStackAfter: 0,
            stackDelta: -1,
            removedStackCount: 1,
          },
        },
        {
          type: "EFFECT_ACTION_COMPLETED",
          details: {
            resultKind: "SKIPPED",
            markerId: "MARKER_TEST",
            totalStackBefore: 0,
            totalStackAfter: 0,
            stackDelta: 0,
            removedStackCount: 0,
          },
        },
        {
          type: "RESOURCE_CHANGED",
          details: { resource: "HP", effectChangeKind: "HP_RATIO_PRESERVATION" },
        },
      ]);
    },
  );
});
