import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ApplicationError } from "../../application/contracts/application-error.js";
import { DEFAULT_SIMULATION_EXECUTION_LIMITS } from "../../application/simulation/battle-execution.js";
import { EvaluateTotalWarsUseCase } from "../../application/simulation/evaluate-total-wars-use-case.js";
import { createMemoryDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";
import {
  createMemoryDefinition,
  type MemoryDefinition,
} from "../../domain/catalog/definitions/memory-definition.js";
import {
  loadBattleCatalogDirectory,
  loadCatalogFromDirectory,
} from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import { Mulberry32SeededRandomSourceProvider } from "../../infrastructure/random/seeded-random-source.js";
import { ManualClock } from "../../testing/clock/manual-clock.js";
import { FixedBattleIdGenerator } from "../../testing/id/fixed-battle-id-generator.js";
import { CatalogBuilder } from "../../testing/scenario/catalog-builder.js";
import { DEEP_PASSIVE_CHAIN_MATCHUP } from "../../testing/scenario/deep-passive-chain-matchup.js";
import {
  battleCommand,
  formationSlot,
  statModEffectAction,
  unitDefinition,
} from "../../testing/scenario/definition-builders.js";
import { runScenario } from "../../testing/scenario/run-scenario.js";

/**
 * PS連鎖の深さの上限（`maxPassiveDepth`）の既定値が、正常な戦闘を落とさず、終わらない連鎖は
 * 止めることを確かめる。
 */
const CATALOG_DIR = fileURLToPath(new URL("../../../catalog", import.meta.url));
/** カバレッジ計測下では本番Catalogの戦闘が既定値（5秒）を超えうる。 */
const AUDIT_TEST_TIMEOUT_MS = 60_000;

const SIDES = 2;
const UNITS_PER_FORMATION = 5;
const MEMORIES_PER_FORMATION = 6;
/** 解決スコープの起点にしかならないイベント。連鎖の途中では発行されない。 */
const ROOT_ONLY_EVENT_TYPES: ReadonlySet<string> = new Set(["BattleStarted", "TurnStarted"]);

/**
 * メモリー1枠が、連鎖の途中で発動できる回数（R-MEM-06）。回数の上限が無い効果は連鎖の深さを
 * 有限に抑えないため、`Infinity`として上限の見直しを促す。
 */
function reactiveActivationsOf(memory: MemoryDefinition): number {
  const activationsByGroup = new Map<string, number>();
  memory.triggeredEffects.forEach(({ trigger, activationLimit }, index) => {
    if (ROOT_ONLY_EVENT_TYPES.has(trigger.eventType)) {
      return;
    }
    activationsByGroup.set(
      activationLimit?.sharedGroupId ?? `effect:${index}`,
      activationLimit?.maxPerBattle ?? Number.POSITIVE_INFINITY,
    );
  });
  return [...activationsByGroup.values()].reduce((total, value) => total + value, 0);
}

describe("passive chain depth under the default execution limits", () => {
  it(
    "IT-AUDIT-PSDEPTH-001 [R-PS-06, R-PS-07]: a total-war evaluation whose trial nests eight different PS activations completes every trial instead of failing the whole request with EXECUTION_LIMIT_EXCEEDED",
    () => {
      const { seed, runIndices, ally, enemy } = DEEP_PASSIVE_CHAIN_MATCHUP;
      const useCase = new EvaluateTotalWarsUseCase({
        battleCatalog: loadCatalogFromDirectory(CATALOG_DIR),
        battleIdGenerator: new FixedBattleIdGenerator(runIndices.map((index) => `B_${index}`)),
        clock: new ManualClock(0),
        seededRandomSourceProvider: new Mulberry32SeededRandomSourceProvider(),
        runtimeInfo: { engineRevision: "engine-test" },
        limits: { maxCases: 1, maxTotalRuns: runIndices.length },
      });

      const result = useCase.execute(
        {
          seed,
          cases: [
            { caseId: "deep-chain", allyFormations: [ally], enemyFormations: [enemy], runIndices },
          ],
        },
        { requestId: "psdepth-001", deadlineEpochMs: Number.MAX_SAFE_INTEGER },
      );

      expect(result.partial).toBe(false);
      expect(result.cases[0]?.runs.map((run) => run.runIndex)).toEqual(runIndices);
    },
    AUDIT_TEST_TIMEOUT_MS,
  );

  it("IT-AUDIT-PSDEPTH-002 [R-PS-07, R-MEM-06, R-FRM-03, R-FRM-04]: the default limit is above the deepest chain any formation of the production Catalog can form, even one that repeats a unit or a memory in every slot, so a finite chain never reaches it", () => {
    const { units, memories } = loadBattleCatalogDirectory(CATALOG_DIR).loadSnapshot();
    // 通常戦闘は、1編成の中で同じユニット（R-FRM-03）と同じメモリー（R-FRM-04）を何枠にも
    // 置ける。PSの発動済みの記録は参加枠ごと、メモリーの発動実績は装備枠ごとなので、定義ごとに
    // 1回と数えず、1枠の最大を全枠ぶん数える。固定の敵編成も同じCatalogの5体以下で、
    // メモリーを持たないため、この上界に収まる。
    //
    // R-PS-07: 1本の連鎖に同じ参加枠の同じPSは1回しか入らない。
    const passives =
      SIDES *
      UNITS_PER_FORMATION *
      Math.max(...[...units.values()].map((unit) => unit.passiveSkillDefinitionIds.length));
    const reactiveMemories =
      SIDES *
      MEMORIES_PER_FORMATION *
      Math.max(...[...memories.values()].map(reactiveActivationsOf));
    // 起点のイベントに反応するメモリーの1段と、最後の発動が発行するイベント自身の発動機会の1段。
    const deepestChain = 1 + passives + reactiveMemories + 1;

    expect(deepestChain).toBeLessThan(DEFAULT_SIMULATION_EXECUTION_LIMITS.maxPassiveDepth);
  });

  it("IT-AUDIT-PSDEPTH-003 [R-MEM-02]: a memory that keeps re-triggering itself stops with a structured MAX_PASSIVE_DEPTH_EXCEEDED error before the call stack overflows", () => {
    const grantAttack = {
      targetBindings: [
        {
          targetBindingId: "TGT_ALLY",
          selector: { kind: "SELECT", side: "ALLY", count: 1 },
        },
      ],
      steps: [
        {
          kind: "ACTION",
          target: { kind: "BINDING", targetBindingId: "TGT_ALLY" },
          actions: [{ effectActionDefinitionId: "ACT_ATTACK_UP" }],
        },
      ],
    } as const;
    const endless = createMemoryDefinition(
      {
        memoryDefinitionId: "MEM_ENDLESS",
        triggeredEffects: ["TurnStarted", "EffectApplied"].map((eventType) => ({
          trigger: {
            eventType,
            category: "FACT",
            sourceSelector: "ANY",
            targetSelector: "ANY",
            condition: { kind: "TRUE" },
          },
          effectSequence: grantAttack,
        })),
        metadata: { displayName: "終わらない連鎖", tags: [] },
      },
      "memory",
    );
    const run = () =>
      runScenario({
        catalog: new CatalogBuilder()
          .withUnit(unitDefinition("UNIT_ALLY"), unitDefinition("UNIT_ENEMY"))
          .withEffectAction(statModEffectAction("ACT_ATTACK_UP"))
          .withMemory(endless)
          .build(),
        command: battleCommand({
          allyFormation: {
            slots: [formationSlot("UNIT_ALLY", 0)],
            memoryDefinitionIds: [createMemoryDefinitionId("MEM_ENDLESS")],
          },
          turnLimit: 1,
        }),
      });

    expect(run).toThrow(ApplicationError);
    expect(run).toThrow(/EXECUTION_LIMIT_EXCEEDED.*MAX_PASSIVE_DEPTH_EXCEEDED/);
  });
});
