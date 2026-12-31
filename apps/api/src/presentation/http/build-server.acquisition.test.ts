import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BattleSimulationCatalogResponseBody } from "../../application/contracts/catalog.js";
import { GetBattleSimulationCatalogUseCase } from "../../application/catalog/get-battle-simulation-catalog-use-case.js";
import { loadBattleCatalogDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import { PRODUCTION_CATALOG_DIR } from "../../testing/production-unit/skill-behaviour.js";
import { buildServer } from "./build-server.js";

/**
 * 入手区分の項目を、実Catalogと公開schemaを通した応答で確かめる。fastifyはschemaに無い
 * 項目を黙って落とすため、mapperのテストでは追加漏れを捕まえられない。
 */
describe("入手区分の公開", () => {
  let app: FastifyInstance;
  let body: BattleSimulationCatalogResponseBody;

  beforeAll(async () => {
    app = await buildServer(
      { execute: () => Promise.reject(new Error("not used")) },
      {
        catalogUseCase: new GetBattleSimulationCatalogUseCase({
          battleCatalogDirectory: loadBattleCatalogDirectory(PRODUCTION_CATALOG_DIR),
        }),
      },
    );
    const response = await app.inject({ method: "GET", url: "/api/v1/battle-simulation-catalog" });
    expect(response.statusCode).toBe(200);
    body = response.json<BattleSimulationCatalogResponseBody>();
  });

  afterAll(async () => {
    await app.close();
  });

  const unit = (id: string) => body.units.find(({ unitDefinitionId }) => unitDefinitionId === id)!;
  const memory = (id: string) =>
    body.memories.find(({ memoryDefinitionId }) => memoryDefinitionId === id)!;

  it("API-ACQ-001: ユニットの実装日・入手区分・所属を返し、敵には入手区分を付けない", () => {
    expect(unit("UNIT_MEIYA_FATED").acquisition).toEqual({
      releasedOn: "2025-11-04",
      kind: "LIMITED",
    });
    expect(unit("UNIT_CHIYURU_SKYWING")).toMatchObject({
      affiliations: ["AFF_SIRIUS_SUGAR"],
      acquisition: { releasedOn: "2026-09-01", kind: "DISTRIBUTED" },
    });
    expect(unit("UNIT_KOTOHA_DAILY")).not.toHaveProperty("affiliations");
    expect(unit("UNIT_CHIYURU_SKYWING_TEX")).not.toHaveProperty("acquisition");
  });

  it("API-ACQ-002: メモリーの実装日・入手区分・有償か・必要な親愛度を返す", () => {
    expect(memory("MEM_HARD_WARMUP").acquisition).toEqual({
      releasedOn: "2025-10-09",
      kind: "LIMITED",
      paid: true,
    });
    expect(memory("MEM_KOI").acquisition).toMatchObject({
      paid: false,
      requiredAffection: { level: 10 },
    });
    expect(memory("MEM_SIRIUS_SUGAR").acquisition).toEqual({
      releasedOn: "2025-09-03",
      kind: "STANDARD",
      paid: false,
      requiredAffection: { affiliationId: "AFF_SIRIUS_SUGAR", level: 45 },
    });
  });
});
