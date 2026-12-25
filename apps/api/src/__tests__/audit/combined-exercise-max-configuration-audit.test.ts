import { describe, expect, it } from "vitest";
import { GetBattleSimulationCatalogUseCase } from "../../application/catalog/get-battle-simulation-catalog-use-case.js";
import { DEFAULT_SIMULATION_EXECUTION_LIMITS } from "../../application/simulation/battle-execution.js";
import type { FormationInput } from "../../application/simulation/simulate-battle-command.js";
import { SimulateCombinedExerciseUseCase } from "../../application/simulation/simulate-combined-exercise-use-case.js";
import {
  createMemoryDefinitionId,
  createUnitDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import {
  loadBattleCatalogDirectory,
  loadCatalogFromDirectory,
} from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import { Mulberry32SeededRandomSourceProvider } from "../../infrastructure/random/seeded-random-source.js";
import { SystemClock } from "../../infrastructure/time/system-clock.js";
import { FixedBattleIdGenerator } from "../../testing/id/fixed-battle-id-generator.js";
import { PRODUCTION_CATALOG_DIR } from "../../testing/production-unit/skill-behaviour.js";
import { MEMORY_HEAVY_FORMATION } from "../../testing/scenario/memory-heavy-formation.js";

/**
 * 複合戦術演習の最大構成（味方3編成×5体×6メモリー、固定編成の敵5体、通算15ターン）が、本番と
 * 同じ実行保護と期限のもとで完走することを確かめる。味方のHPだけを大きくして全滅を防ぎ、
 * 最も長い経路（15ターンの時間切れ）を通す。
 */
/** `bootstrap/config.ts`の`SIMULATION_TIMEOUT_MS`既定値。 */
const DEFAULT_SIMULATION_TIMEOUT_MS = 50_000;
/** カバレッジ計測下の完走時間に、Catalog読み込みなどの準備の余裕を足す。 */
const AUDIT_TEST_TIMEOUT_MS = DEFAULT_SIMULATION_TIMEOUT_MS + 10_000;
const FORMATIONS = 3;
const MEMORIES_PER_FORMATION = 6;
const DURABLE_HP_RATIO = 10_000;
const POSITIONS = [
  { column: 0, row: "FRONT" },
  { column: 1, row: "FRONT" },
  { column: 2, row: "FRONT" },
  { column: 0, row: "REAR" },
  { column: 1, row: "REAR" },
] as const;

describe("combined exercise maximum configuration audit", () => {
  const catalog = loadCatalogFromDirectory(PRODUCTION_CATALOG_DIR);
  const listing = new GetBattleSimulationCatalogUseCase({
    battleCatalogDirectory: loadBattleCatalogDirectory(PRODUCTION_CATALOG_DIR),
  }).execute();
  const encounterId = listing.combinedExerciseEncounters[0]!.encounterId;
  const unitIds = listing.units
    .filter((unit) => unit.category === "PLAYABLE")
    .map((unit) => String(unit.unitDefinitionId));
  const memoryIds = listing.memories.map((memory) => String(memory.memoryDefinitionId));

  function formation(units: readonly string[], memories: readonly string[]): FormationInput {
    return {
      slots: POSITIONS.map((position, index) => ({
        unitDefinitionId: createUnitDefinitionId(units[index]!),
        position,
        enhancement: { module: { hp: { ratio: DURABLE_HP_RATIO } } },
      })),
      memoryDefinitionIds: memories.map((id) => createMemoryDefinitionId(id)),
      // R-ENH-01: ユニットの強化指定は、編成が強化指定を持つときだけ受理される。
      enhancement: {},
    };
  }

  /** `offset`から順にユニットとメモリーを取る3編成。Catalogの末尾で先頭へ折り返す。 */
  const formationsFrom = (offset: number): readonly FormationInput[] =>
    Array.from({ length: FORMATIONS }, (_, f) => {
      const take = (ids: readonly string[], size: number) =>
        Array.from({ length: size }, (_unused, i) => ids[(offset + f * size + i) % ids.length]!);
      return formation(take(unitIds, POSITIONS.length), take(memoryIds, MEMORIES_PER_FORMATION));
    });

  it.each([
    ["offset-0", formationsFrom(0)],
    ["offset-19", formationsFrom(19)],
    [
      "memory-heavy",
      Array.from({ length: FORMATIONS }, () =>
        formation(MEMORY_HEAVY_FORMATION.ally, MEMORY_HEAVY_FORMATION.allyMemories),
      ),
    ],
  ])(
    "IT-AUDIT-CEXMAX-001 [R-CEX-01, R-CEX-07] (%s): 3 durable formations x 5 units x 6 memories run the full 15 turns under the default execution limits and timeout",
    (name, allyFormations) => {
      const clock = new SystemClock();
      const startedAt = clock.now();
      const result = new SimulateCombinedExerciseUseCase({
        battleCatalog: catalog,
        battleIdGenerator: new FixedBattleIdGenerator(["B_CEXMAX"]),
        randomSourceFactory: new Mulberry32SeededRandomSourceProvider().forRun(name, 0),
        clock,
        executionLimits: DEFAULT_SIMULATION_EXECUTION_LIMITS,
      }).execute(
        { allyFormations, encounterId, logLevel: "DETAILED" },
        { requestId: name, deadlineEpochMs: startedAt + DEFAULT_SIMULATION_TIMEOUT_MS },
      );
      const durationMs = clock.now() - startedAt;

      expect(result).toMatchObject({ completionReason: "TURN_LIMIT_REACHED", completedTurn: 15 });
      expect(result.unitRoster).toHaveLength(FORMATIONS * POSITIONS.length + 5);
      expect(result.events.length).toBeLessThan(DEFAULT_SIMULATION_EXECUTION_LIMITS.maxTotalEvents);
      expect(durationMs).toBeLessThan(DEFAULT_SIMULATION_TIMEOUT_MS);
      console.info(
        JSON.stringify({
          testId: "IT-AUDIT-CEXMAX-001",
          name,
          events: result.events.length,
          stateTransitions: result.stateTransitions.length,
          breakCount: result.breakCount,
          durationMs: Math.round(durationMs),
        }),
      );
    },
    AUDIT_TEST_TIMEOUT_MS,
  );
});
