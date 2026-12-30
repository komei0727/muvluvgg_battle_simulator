import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BattleSimulationCatalogResponseBody } from "../../application/contracts/catalog.js";
import type {
  FormationStatPreviewResponseBody,
  BattleSimulationResponseBody,
} from "../../application/contracts/response.js";
import { GetBattleSimulationCatalogUseCase } from "../../application/catalog/get-battle-simulation-catalog-use-case.js";
import { PreviewFormationStatsUseCase } from "../../application/simulation/preview-formation-stats-use-case.js";
import { toSimulateBattleCommand } from "../../application/simulation/simulate-battle-request-mapper.js";
import { SimulateBattleUseCase } from "../../application/simulation/simulate-battle-use-case.js";
import {
  loadBattleCatalogDirectory,
  loadCatalogFromDirectory,
} from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import { ManualClock } from "../../testing/clock/manual-clock.js";
import { FixedBattleIdGenerator } from "../../testing/id/fixed-battle-id-generator.js";
import { PRODUCTION_CATALOG_DIR } from "../../testing/production-unit/skill-behaviour.js";
import { SequenceRandomSourceFactory } from "../../testing/random/sequence-random-source-factory.js";
import { buildServer } from "./build-server.js";

/**
 * R-ATR-03: サブ属性の項目を、実Catalogと公開schemaを通した応答で確かめる。fastifyは
 * schemaに無い項目を黙って落とすため、mapperのテストでは追加漏れを捕まえられない。
 */

/** キュート（アグレッシブ）。サブ属性はシャイに対して有利になる。 */
const WITH_SUB = "UNIT_OLGA_NADYA_BOND";
/** シャイ。サブ属性を持たない。 */
const WITHOUT_SUB = "UNIT_MEIYA_FATED";

const formationOf = (unitDefinitionId: string) => ({
  units: [{ unitDefinitionId, position: { column: 0, row: "FRONT" } }],
  memoryDefinitionIds: [],
});
const PAYLOAD = {
  allyFormation: formationOf(WITH_SUB),
  enemyFormation: formationOf(WITHOUT_SUB),
};

describe("サブ属性の公開（R-ATR-03）", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const catalog = loadCatalogFromDirectory(PRODUCTION_CATALOG_DIR);
    const directory = loadBattleCatalogDirectory(PRODUCTION_CATALOG_DIR);
    const battle = new SimulateBattleUseCase({
      battleCatalog: catalog,
      battleIdGenerator: new FixedBattleIdGenerator(["B_SUB_ATTRIBUTE"]),
      randomSourceFactory: new SequenceRandomSourceFactory(Array.from({ length: 5000 }, () => 0.5)),
      clock: new ManualClock(0),
    });
    app = await buildServer(
      {
        execute: (request, context) =>
          Promise.resolve(battle.execute(toSimulateBattleCommand(request), context)),
      },
      {
        catalogUseCase: new GetBattleSimulationCatalogUseCase({
          battleCatalogDirectory: directory,
        }),
        previewUseCase: new PreviewFormationStatsUseCase({ battleCatalogDirectory: directory }),
      },
    );
  });

  afterAll(async () => {
    await app.close();
  });

  it("API-SUBATTR-001 [R-ATR-03]: Catalog一覧は、サブ属性を持つユニットだけsubAttributeを返す", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/battle-simulation-catalog",
    });
    expect(response.statusCode).toBe(200);
    const { units } = response.json<BattleSimulationCatalogResponseBody>();
    const find = (id: string) => units.find(({ unitDefinitionId }) => unitDefinitionId === id)!;
    expect(find(WITH_SUB)).toMatchObject({ attribute: "CUTE", subAttribute: "AGGRESSIVE" });
    expect(find(WITHOUT_SUB)).not.toHaveProperty("subAttribute");
  });

  it("API-SUBATTR-002 [R-ATR-03]: 編成ステータスは、サブ属性を持つユニットだけsubAffinityBonusを返す", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/formation-stat-previews",
      payload: PAYLOAD,
    });
    expect(response.statusCode).toBe(200);
    const [withSub, withoutSub] = response.json<FormationStatPreviewResponseBody>().units;
    expect(withSub!.combatStats.subAffinityBonus).toBe(15);
    expect(withSub!.enhancedBaseStats.subAffinityBonus).toBe(15);
    expect(withoutSub!.combatStats).not.toHaveProperty("subAffinityBonus");
    expect(withoutSub!.enhancedBaseStats).not.toHaveProperty("subAffinityBonus");
  });

  it("API-SUBATTR-003 [R-ATR-03]: 戦闘ログのダメージ計算は、サブ属性を持つ攻撃側だけサブ属性と補正値を返す", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/battle-simulations",
      payload: { ...PAYLOAD, turnLimit: 3, options: { logLevel: "DETAILED" } },
    });
    expect(response.statusCode).toBe(200);
    const calculations = response
      .json<BattleSimulationResponseBody>()
      .events.filter(({ type }) => type === "DAMAGE_CALCULATED");
    const bySide = (side: string) =>
      calculations
        .filter(({ sourceUnitId }) => sourceUnitId?.startsWith(side))
        .map(({ details }) => details);

    expect(bySide("ally")).toContainEqual(
      expect.objectContaining({
        attackerAttribute: "CUTE",
        attackerSubAttribute: "AGGRESSIVE",
        defenderAttribute: "SHY",
        isFavorableAttribute: false,
        isSubAttributeFavorable: true,
        attackerSubAffinityBonus: 0.15,
        attributeMultiplier: 1.15,
      }),
    );
    expect(bySide("enemy").length).toBeGreaterThan(0);
    for (const details of bySide("enemy")) {
      expect(details).not.toHaveProperty("attackerSubAttribute");
      expect(details).not.toHaveProperty("attackerSubAffinityBonus");
    }
  });
});
