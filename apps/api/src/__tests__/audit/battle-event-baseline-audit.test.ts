import { describe, expect, it } from "vitest";
import type { BattleLogEvent } from "../../application/observation/battle-log-event.js";
import { ApplicationError } from "../../application/contracts/application-error.js";
import type {
  FormationInput,
  FormationSlotInput,
} from "../../application/simulation/simulate-battle-command.js";
import { SimulateTotalWarUseCase } from "../../application/simulation/simulate-total-war-use-case.js";
import type { SimulateTotalWarResult } from "../../application/simulation/simulation-result-assembler.js";
import {
  createMemoryDefinitionId,
  createUnitDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import { loadCatalogFromDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import {
  BATTLE_EVENT_AUDIT_BASELINE,
  auditBattleEventTrial,
  auditCumulativeDamageCounterUpdates,
  battleEventAuditRandomSourceFactory,
  loadBattleEventAuditPool,
  runBattleEventAuditInput,
  type AuditRunOutcome,
  type BattleEventAuditInput,
} from "../../testing/audit/battle-event-audit.js";
import { ManualClock } from "../../testing/clock/manual-clock.js";
import { FixedBattleIdGenerator } from "../../testing/id/fixed-battle-id-generator.js";
import { PRODUCTION_CATALOG_DIR } from "../../testing/production-unit/skill-behaviour.js";

/**
 * 戦闘イベント移行前に実カタログで観測した不具合を、通常戦闘・戦術演習・総力戦の最小例と
 * 横断検証の試行番号で確かめる（`docs/戦闘イベント実装計画.md` 第1節）。`before the migration`の
 * 期待値は移行前の観測であり、各不具合を解消する変更で同じ差分のうちに仕様側の期待値へ置き換える。
 */

const catalog = loadCatalogFromDirectory(PRODUCTION_CATALOG_DIR);
const pool = loadBattleEventAuditPool();
const environment = {
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  engineRevision: "test",
} as const;
/** 本番Catalogで複数の戦闘を走らせるケースは、カバレッジ計測下でVitest既定の5秒を超える。 */
const PRODUCTION_TIMEOUT_MS = 60_000;

const URUU = "UNIT_URUU_TIMID";
const URUU_PS3 = "SKL_URUU_TIMID_PS3";
const CHIZURU = "UNIT_CHIZURU_DOMESTIC";
const SURPRISE = "MEM_SURPRISE_OPERATION";
/** 敵メモリーの付与先と同じ分類（デバフ）を、ユニットのスキルから付与する比較相手。 */
const UNIT_DEBUFFER = "UNIT_AOI_ELEGANT";

function battleInput(
  ally: readonly string[],
  enemy: readonly string[],
  enemyMemories: readonly string[] = [],
): BattleEventAuditInput {
  return {
    mode: "BATTLE",
    trial: 0,
    ally: { unitDefinitionIds: ally, memoryDefinitionIds: [] },
    enemy: { unitDefinitionIds: enemy, memoryDefinitionIds: enemyMemories },
    turnLimit: 1,
  };
}

function completed(outcome: AuditRunOutcome) {
  if (outcome.kind !== "COMPLETED") {
    throw new Error(`expected the battle to complete, but it stopped: ${outcome.message}`);
  }
  return { ...outcome.result, events: outcome.result.events ?? [] };
}

function detailsOf(event: BattleLogEvent): Record<string, unknown> {
  return event.details as Record<string, unknown>;
}

/**
 * うるうPS3の発動ごとの契機イベント。移行前の `PASSIVE_ACTIVATED` は親が契機と一致しない
 * ため、payloadの `triggerEventId`（「戦闘ID:連番」）から引く。
 */
function uruuPs3Triggers(events: readonly BattleLogEvent[]): readonly BattleLogEvent[] {
  const bySequence = new Map(events.map((event) => [event.sequence, event]));
  const prefix = `${BATTLE_EVENT_AUDIT_BASELINE.battleId}:`;
  return events
    .filter(
      (event) =>
        event.type === "PASSIVE_ACTIVATED" && detailsOf(event).skillDefinitionId === URUU_PS3,
    )
    .map((event) => {
      const triggerEventId = String(detailsOf(event).triggerEventId);
      return bySequence.get(Number(triggerEventId.slice(prefix.length)))!;
    });
}

/** うるう（`ally:1`）へ付いたデバフの付与イベント。 */
function debuffsOnUruu(events: readonly BattleLogEvent[]): readonly BattleLogEvent[] {
  return events.filter((event) => {
    const { targetUnitId, categories } = detailsOf(event);
    return (
      event.type === "EFFECT_APPLIED" &&
      targetUnitId === "ally:1" &&
      Array.isArray(categories) &&
      categories.includes("DEBUFF")
    );
  });
}

describe("enemy memory debuff and Uruu PS3 (決定A7)", () => {
  it(
    "IT-AUDIT-EVT-001 [R-PS-01]: the enemy memory debuffs Uruu at battle start without activating PS3, and the battle completes",
    () => {
      const { events } = completed(
        runBattleEventAuditInput(catalog, battleInput([URUU], [CHIZURU], [SURPRISE]), "DETAILED"),
      );
      const debuffs = debuffsOnUruu(events);
      expect(debuffs.length).toBeGreaterThan(0);
      expect(debuffs.every((event) => event.sourceUnitId === undefined)).toBe(true);
      expect(uruuPs3Triggers(events)).toEqual([]);
      // 発動していれば最初に付くはずの自己強化も、消費したPPの記録も残らない。
      const traces = events.filter((event) => {
        const { skillDefinitionId, effectActionDefinitionId } = detailsOf(event);
        return (
          skillDefinitionId === URUU_PS3 ||
          String(effectActionDefinitionId).startsWith("ACT_URUU_TIMID_PS3_")
        );
      });
      expect(traces).toEqual([]);
    },
    PRODUCTION_TIMEOUT_MS,
  );

  it(
    "IT-AUDIT-EVT-002 [R-PS-01]: the same board without the memory completes, and a debuff from an enemy unit activates PS3 against that unit",
    () => {
      const withoutMemory = completed(
        runBattleEventAuditInput(catalog, battleInput([URUU], [CHIZURU]), "DETAILED"),
      );
      expect(uruuPs3Triggers(withoutMemory.events)).toEqual([]);

      const fromUnit = completed(
        runBattleEventAuditInput(catalog, battleInput([URUU], [UNIT_DEBUFFER]), "DETAILED"),
      );
      const triggers = uruuPs3Triggers(fromUnit.events);
      expect(triggers.length).toBeGreaterThan(0);
      for (const trigger of triggers) {
        expect(trigger.type).toBe("EFFECT_APPLIED");
        expect(trigger.sourceUnitId).toBe("enemy:1");
        expect(detailsOf(trigger).targetUnitId).toBe("ally:1");
      }

      // 敵メモリーとユニットの両方がデバフを付ける盤面では、ユニットの付与だけが契機になる。
      const mixed = completed(
        runBattleEventAuditInput(
          catalog,
          battleInput([URUU], [UNIT_DEBUFFER], [SURPRISE]),
          "DETAILED",
        ),
      );
      expect(debuffsOnUruu(mixed.events).some((event) => event.sourceUnitId === undefined)).toBe(
        true,
      );
      const mixedTriggers = uruuPs3Triggers(mixed.events);
      expect(mixedTriggers.length).toBeGreaterThan(0);
      expect(mixedTriggers.every((event) => event.sourceUnitId === "enemy:1")).toBe(true);
    },
    PRODUCTION_TIMEOUT_MS,
  );

  /** 最大HPが1になる強化指定。どの攻撃でも1回で戦闘不能になる。 */
  const ONE_HP = { module: { hp: { fixed: 0, ratio: -1 } } } as const;
  /** 相手の攻撃で倒れず、相手を一撃で倒せる強化指定。 */
  const OVERWHELMING = { module: { hp: { ratio: 100 }, attack: { ratio: 100 } } } as const;

  function formation(
    unitDefinitionId: string,
    enhancement: FormationSlotInput["enhancement"],
    memories: readonly string[] = [],
  ): FormationInput {
    return {
      slots: [
        {
          unitDefinitionId: createUnitDefinitionId(unitDefinitionId),
          position: { column: 0, row: "FRONT" },
          ...(enhancement !== undefined ? { enhancement } : {}),
        },
      ],
      memoryDefinitionIds: memories.map((id) => createMemoryDefinitionId(id)),
      ...(enhancement !== undefined ? { enhancement: {} } : {}),
    };
  }

  function runTotalWar(
    enemyFormations: readonly FormationInput[],
  ): SimulateTotalWarResult | ApplicationError {
    try {
      return new SimulateTotalWarUseCase({
        battleCatalog: catalog,
        battleIdGenerator: new FixedBattleIdGenerator([BATTLE_EVENT_AUDIT_BASELINE.battleId]),
        randomSourceFactory: battleEventAuditRandomSourceFactory(0),
        clock: new ManualClock(BATTLE_EVENT_AUDIT_BASELINE.clockStartMs),
      }).execute(
        {
          allyFormations: [formation(URUU, OVERWHELMING)],
          enemyFormations,
          logLevel: "DETAILED",
        },
        { requestId: "battle-event-audit", deadlineEpochMs: Number.MAX_SAFE_INTEGER },
      );
    } catch (error) {
      if (error instanceof ApplicationError) {
        return error;
      }
      throw error;
    }
  }

  it(
    "IT-AUDIT-EVT-003 [R-PS-01, R-TWR-03]: a total war completes when the enemy's second formation brings the memory in mid-battle",
    () => {
      const result = runTotalWar([
        formation(CHIZURU, ONE_HP),
        formation(CHIZURU, undefined, [SURPRISE]),
      ]);
      if (result instanceof ApplicationError) {
        throw result;
      }
      const events = result.events ?? [];
      expect(debuffsOnUruu(events).some((event) => event.sourceUnitId === undefined)).toBe(true);
      expect(uruuPs3Triggers(events)).toEqual([]);
    },
    PRODUCTION_TIMEOUT_MS,
  );
});

describe("cumulative damage counter in a tactical exercise (before the migration)", () => {
  it(
    "IT-AUDIT-EVT-004 [R-EFF-11]: the audit finds PS hits on the exercise enemy without a counter update, while AS hits have one",
    () => {
      const result = completed(
        runBattleEventAuditInput(
          catalog,
          {
            mode: "TACTICAL_EXERCISE",
            trial: 0,
            ally: { unitDefinitionIds: ["UNIT_MIRIAM_MAGE"], memoryDefinitionIds: [] },
            enemyUnitDefinitionId: "UNIT_ROSIE_CAMPAIGN_TEX",
          },
          "DETAILED",
        ),
      );
      const audit = auditCumulativeDamageCounterUpdates(result.events, result.unitRoster, catalog);
      expect(audit.missing.length).toBeGreaterThan(0);
      expect(audit.checked).toBeGreaterThan(audit.missing.length);
      expect(audit.missing.every((entry) => entry.fromPassive)).toBe(true);
      expect(new Set(audit.missing.map((entry) => entry.skillDefinitionId))).toEqual(
        new Set(["SKL_ROSIE_CAMPAIGN_TEX_PS1"]),
      );
    },
    PRODUCTION_TIMEOUT_MS,
  );
});

describe("cross-mode audit trials that stopped before the migration", () => {
  it(
    "IT-AUDIT-EVT-005: battle trial 50 completes, and its record carries its mode, formations, seeds, catalog revision and environment",
    () => {
      const record = auditBattleEventTrial("BATTLE", 50, { catalog, pool, environment });
      expect(record).toMatchObject({
        mode: "BATTLE",
        trial: 50,
        // 記録するのは実行に使ったカタログの版で、抽選の基準にした版ではない。
        catalogRevision: catalog.loadSnapshot([], []).catalogRevision,
        environment,
        formationSeed: 50 + BATTLE_EVENT_AUDIT_BASELINE.formationSeedOffset,
        battleSeed: BATTLE_EVENT_AUDIT_BASELINE.battleSeed,
        runIndex: 50,
        detailRetried: true,
        detail: { kind: "COMPLETED" },
        input: {
          mode: "BATTLE",
          turnLimit: 10,
          ally: {
            unitDefinitionIds: [
              "UNIT_MERU_SIRIUS",
              "UNIT_YURIA_YUKATA",
              "UNIT_LUCIE_MAID",
              "UNIT_NOEL_RUMBLE",
              URUU,
            ],
          },
        },
      });
      expect(record.input.mode === "BATTLE" && record.input.enemy.memoryDefinitionIds).toContain(
        SURPRISE,
      );
      expect(record.summaryDifference).toBeUndefined();
      expect(record.detailRetryDifference).toBeUndefined();
    },
    PRODUCTION_TIMEOUT_MS,
  );

  function expectTotalWarTrialCompletes(trial: number): void {
    const record = auditBattleEventTrial("TOTAL_WAR", trial, { catalog, pool, environment });
    expect(record.detail).toMatchObject({ kind: "COMPLETED" });
    expect(record.summaryDifference).toBeUndefined();
    expect(record.input.mode === "TOTAL_WAR" && record.input.allies.length).toBe(3);
  }

  it(
    "IT-AUDIT-EVT-006: total war trial 85 completes although an enemy memory debuffs Uruu",
    () => expectTotalWarTrialCompletes(85),
    PRODUCTION_TIMEOUT_MS,
  );

  it(
    "IT-AUDIT-EVT-007: total war trial 103 completes although an enemy memory debuffs Uruu",
    () => expectTotalWarTrialCompletes(103),
    PRODUCTION_TIMEOUT_MS,
  );
});
