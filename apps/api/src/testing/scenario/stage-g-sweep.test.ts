import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { loadCatalogFromDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import { allExerciseEnemyProductionUnitIds } from "./run-production-battle.js";
import { runStageGScenario, stageGScenarios } from "./stage-g-sweep.js";

vi.mock(
  import("../../infrastructure/catalog/runtime/catalog-file-loader.js"),
  async (importOriginal) => {
    const original = await importOriginal();
    return {
      ...original,
      loadCatalogFromDirectory: vi.fn(original.loadCatalogFromDirectory),
    };
  },
);

const CATALOG_DIR = fileURLToPath(new URL("../../../catalog", import.meta.url));
const SCENARIOS = stageGScenarios(allExerciseEnemyProductionUnitIds(CATALOG_DIR));

/** 同じ編成の戦術演習と通常戦闘。同じユニットの定義を続けて使うため、書き換えの影響が出やすい。 */
const SAMPLE = SCENARIOS.filter(({ scenarioId }) => /^(EX|PV)-S1-P0$/.test(scenarioId));

const outcomeOf = ({
  events,
  stateTransitions,
  finalState,
}: ReturnType<typeof runStageGScenario>) => JSON.stringify([events, stateTransitions, finalState]);

describe("段階Gの戦闘が共有するCatalog", () => {
  it("UT-STAGEG-001: both battle kinds run on the given catalog without loading it again", () => {
    expect(SAMPLE.map(({ kind }) => kind)).toEqual(["EXERCISE", "PARTY"]);
    const catalog = loadCatalogFromDirectory(CATALOG_DIR);
    vi.mocked(loadCatalogFromDirectory).mockClear();
    for (const scenario of SAMPLE) {
      expect(runStageGScenario(catalog, scenario).completedTurn).toBeGreaterThanOrEqual(1);
    }
    expect(loadCatalogFromDirectory).not.toHaveBeenCalled();
  }, 60_000);

  // 決定性の再実行（E2E-STAGEG-002）も同じCatalogを使うため、戦闘が定義を書き換えて
  // 両方の結果が同じようにずれると、あちらでは検出できない。
  it("UT-STAGEG-002: a shared catalog gives the same battles as a freshly loaded one, in either order", () => {
    const fresh = new Map(
      SAMPLE.map((scenario) => [
        scenario.scenarioId,
        outcomeOf(runStageGScenario(loadCatalogFromDirectory(CATALOG_DIR), scenario)),
      ]),
    );
    const shared = loadCatalogFromDirectory(CATALOG_DIR);
    for (const scenario of [...SAMPLE, ...SAMPLE.toReversed()]) {
      expect(
        outcomeOf(runStageGScenario(shared, scenario)) === fresh.get(scenario.scenarioId),
      ).toBe(true);
    }
  }, 60_000);
});
