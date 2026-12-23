import { describe, expect, it } from "vitest";
import type { BattleLogEvent } from "../../application/observation/battle-log-event.js";
import type { BattleUnitRosterEntry } from "../../domain/battle/lifecycle/battle-state-snapshot.js";
import { createSkillDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";
import {
  createSkillDefinition,
  type SkillDefinition,
} from "../../domain/catalog/definitions/skill-definition.js";
import type { BattleCatalog } from "../../domain/ports/battle-catalog.js";
import { createBattleUnitId } from "../../domain/shared/ids.js";
import { loadCatalogFromDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import { CatalogBuilder } from "../scenario/catalog-builder.js";
import { unitDefinition } from "../scenario/definition-builders.js";
import {
  allExerciseEnemyProductionUnitIds,
  allProductionMemoryIds,
  allProductionUnitIds,
} from "../scenario/run-production-battle.js";
import { PRODUCTION_CATALOG_DIR } from "../production-unit/skill-behaviour.js";
import {
  BATTLE_EVENT_AUDIT_BASELINE,
  auditBattleEventTrial,
  auditCumulativeDamageCounterUpdates,
  drawBattleEventAuditInput,
  findFirstDifference,
  loadBattleEventAuditPool,
  toFormationInput,
  withoutDetailOnlyKeys,
  type AuditFormation,
  type AuditedResult,
} from "./battle-event-audit.js";

const pool = loadBattleEventAuditPool();

function sizes(formation: AuditFormation): readonly [number, number] {
  return [formation.unitDefinitionIds.length, formation.memoryDefinitionIds.length];
}

describe("battle event audit inputs", () => {
  it("UT-TESTING-EVTAUDIT-001: the frozen pool is the baseline catalog's lists and still resolves in the current catalog", () => {
    expect(pool.catalogRevision).toBe(BATTLE_EVENT_AUDIT_BASELINE.catalogRevision);
    // 追加のユニット・メモリーで抽選がずれないよう、母集団は現行一覧から作り直さない。
    // 移行中に定義が削除・改名された場合だけ、ここで検出する。
    expect(allProductionUnitIds(PRODUCTION_CATALOG_DIR)).toEqual(
      expect.arrayContaining([...pool.unitDefinitionIds]),
    );
    expect(allProductionMemoryIds(PRODUCTION_CATALOG_DIR)).toEqual(
      expect.arrayContaining([...pool.memoryDefinitionIds]),
    );
    expect(allExerciseEnemyProductionUnitIds(PRODUCTION_CATALOG_DIR)).toEqual(
      expect.arrayContaining([...pool.exerciseEnemyUnitDefinitionIds]),
    );
  });

  it("UT-TESTING-EVTAUDIT-002: the trial number decides unit and memory counts and the battle turn limit", () => {
    const battle = (trial: number) => {
      const input = drawBattleEventAuditInput("BATTLE", trial, pool);
      if (input.mode !== "BATTLE") {
        throw new Error("unexpected mode");
      }
      return input;
    };
    // ユニット数は4の倍数なら 1 + i % 5、他は5体。メモリーは3の倍数なら0、他は6件。
    expect(sizes(battle(0).ally)).toEqual([1, 0]);
    expect(sizes(battle(1).ally)).toEqual([5, 6]);
    expect(sizes(battle(3).enemy)).toEqual([5, 0]);
    expect(sizes(battle(4).ally)).toEqual([5, 6]);
    expect(sizes(battle(8).enemy)).toEqual([4, 6]);
    expect([0, 1, 2, 3, 4].map((trial) => battle(trial).turnLimit)).toEqual([1, 5, 10, 99, 1]);
  });

  it("UT-TESTING-EVTAUDIT-003: draws are deterministic, without duplicates inside a formation, and differ between trials", () => {
    const first = drawBattleEventAuditInput("TOTAL_WAR", 7, pool);
    expect(drawBattleEventAuditInput("TOTAL_WAR", 7, pool)).toEqual(first);
    expect(drawBattleEventAuditInput("TOTAL_WAR", 11, pool)).not.toEqual(first);
    if (first.mode !== "TOTAL_WAR") {
      throw new Error("unexpected mode");
    }
    expect(first.allies).toHaveLength(3);
    expect(first.enemies).toHaveLength(3);
    for (const formation of [...first.allies, ...first.enemies]) {
      expect(new Set(formation.unitDefinitionIds).size).toBe(formation.unitDefinitionIds.length);
      expect(new Set(formation.memoryDefinitionIds).size).toBe(
        formation.memoryDefinitionIds.length,
      );
    }
  });

  it("UT-TESTING-EVTAUDIT-004: the exercise enemy is the (trial mod count)-th exercise unit, with no memory", () => {
    const count = pool.exerciseEnemyUnitDefinitionIds.length;
    const input = drawBattleEventAuditInput("TACTICAL_EXERCISE", count + 2, pool);
    expect(input).toMatchObject({
      mode: "TACTICAL_EXERCISE",
      enemyUnitDefinitionId: pool.exerciseEnemyUnitDefinitionIds[2],
    });
  });

  it("UT-TESTING-EVTAUDIT-005: slots fill the front row left to right, then the rear row", () => {
    const formation = toFormationInput({
      unitDefinitionIds: ["UNIT_A", "UNIT_B", "UNIT_C", "UNIT_D"],
      memoryDefinitionIds: ["MEM_A"],
    });
    expect(formation.slots.map((slot) => [slot.position.row, slot.position.column])).toEqual([
      ["FRONT", 0],
      ["FRONT", 1],
      ["FRONT", 2],
      ["REAR", 0],
    ]);
    expect(formation.memoryDefinitionIds).toEqual(["MEM_A"]);
  });

  it("UT-TESTING-EVTAUDIT-006: a negative or fractional trial number is rejected", () => {
    expect(() => drawBattleEventAuditInput("BATTLE", -1, pool)).toThrow(RangeError);
    expect(() => drawBattleEventAuditInput("BATTLE", 0.5, pool)).toThrow(RangeError);
  });
});

describe("battle event audit comparison", () => {
  it("UT-TESTING-EVTAUDIT-007: the first difference is reported depth-first with its path", () => {
    expect(findFirstDifference({ a: [1, 2] }, { a: [1, 2] })).toBeUndefined();
    expect(findFirstDifference({ a: [1, { b: 2 }], c: 1 }, { a: [1, { b: 3 }], c: 2 })).toEqual({
      path: "$.a[1].b",
      left: 2,
      right: 3,
    });
    expect(findFirstDifference({ a: [1] }, { a: [1, 2] })).toEqual({
      path: "$.a[1]",
      left: undefined,
      right: 2,
    });
    expect(findFirstDifference({ a: 1 }, { b: 1 })).toEqual({
      path: "$.a",
      left: 1,
      right: undefined,
    });
    expect(findFirstDifference([1], { 0: 1 })).toEqual({ path: "$", left: [1], right: { 0: 1 } });
  });

  it("UT-TESTING-EVTAUDIT-008: the summary comparison drops only the detail-only fields", () => {
    const result = {
      catalogRevision: "r",
      completionReason: "TURN_LIMIT",
      completedTurn: 1,
      unitRoster: [],
      events: [],
      stateTransitions: [],
      finalState: {},
      unitSummaries: [],
    } as unknown as AuditedResult;
    expect(Object.keys(withoutDetailOnlyKeys(result))).toEqual([
      "catalogRevision",
      "completionReason",
      "completedTurn",
      "unitRoster",
      "unitSummaries",
    ]);
  });
});

describe("battle event audit records", () => {
  /** 実カタログの定義はそのままに、版だけを差し替えたカタログ。 */
  function withRevision(catalog: BattleCatalog, catalogRevision: string): BattleCatalog {
    return {
      loadSnapshot: (unitIds, memoryIds) => ({
        ...catalog.loadSnapshot(unitIds, memoryIds),
        catalogRevision,
      }),
    };
  }

  it("UT-TESTING-EVTAUDIT-009: a stopped trial records the revision of the catalog it ran on, not the pool's", () => {
    const revised = withRevision(loadCatalogFromDirectory(PRODUCTION_CATALOG_DIR), "next-rev");
    // 効果定義を欠いたスナップショットは、どの編成でも最初の効果処理で停止する。
    const catalog: BattleCatalog = {
      loadSnapshot: (unitIds, memoryIds) => ({
        ...revised.loadSnapshot(unitIds, memoryIds),
        effectActions: new Map(),
      }),
    };
    const record = auditBattleEventTrial("BATTLE", 50, {
      catalog,
      pool,
      environment: { node: "v", platform: "p", arch: "a", engineRevision: "e" },
    });
    expect(record.detail.kind).toBe("STOPPED");
    expect(record.catalogRevision).toBe("next-rev");
  });
});

describe("cumulative damage counter matching", () => {
  const COUNTER = "CNT_SHARED";

  function counterSkill(id: string): SkillDefinition {
    return createSkillDefinition({
      skillDefinitionId: id,
      skillType: "PS",
      cost: { resource: "PP", amount: 1 },
      triggers: [
        {
          eventType: "RuntimeCounterChanged",
          category: "FACT",
          sourceSelector: "SELF",
          targetSelector: "ANY",
          condition: { kind: "EVENT_PAYLOAD", field: "counter", op: "EQ", value: "CNT_UNUSED" },
        },
      ],
      counterUpdates: [
        {
          kind: "CUMULATIVE_DAMAGE_THRESHOLD",
          counter: COUNTER,
          scope: "SKILL_RUNTIME",
          trigger: {
            eventType: "DamageApplied",
            category: "FACT",
            sourceSelector: "ENEMY",
            targetSelector: "SELF",
          },
          maxHpRatio: 0.1,
        },
      ],
      resolution: {
        kind: "IMMEDIATE",
        steps: [
          {
            kind: "ACTION",
            target: { kind: "SELF" },
            actions: [{ effectActionDefinitionId: "ACT_UNUSED" }],
          },
        ],
      },
      cooldown: { unit: "ACTION", count: 0 },
      traits: {},
      metadata: { displayName: id },
    });
  }

  const catalog = new CatalogBuilder()
    .withUnit(
      unitDefinition("UNIT_WATCHED", {
        passiveSkillDefinitionIds: [createSkillDefinitionId("SKL_WATCHED")],
      }),
      unitDefinition("UNIT_ATTACKER"),
    )
    .withSkill(counterSkill("SKL_WATCHED"), counterSkill("SKL_OTHER"))
    .build();

  const roster = [
    { battleUnitId: "ally:1", unitDefinitionId: "UNIT_WATCHED", side: "ALLY" },
    { battleUnitId: "enemy:1", unitDefinitionId: "UNIT_ATTACKER", side: "ENEMY" },
  ] as unknown as readonly BattleUnitRosterEntry[];

  function logEvent(
    sequence: number,
    type: string,
    details: Record<string, unknown>,
    extra: Partial<BattleLogEvent> = {},
  ): BattleLogEvent {
    return {
      sequence,
      type,
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 1,
      rootSequence: sequence,
      targetUnitIds: [],
      details,
      stateVersionBefore: 0,
      stateVersionAfter: 0,
      ...extra,
    };
  }

  const hit = logEvent(
    1,
    "DAMAGE_APPLIED",
    { targetUnitId: "ally:1", hpBefore: 100, hpAfter: 90, defeated: false },
    { sourceUnitId: createBattleUnitId("enemy:1") },
  );

  function update(
    sequence: number,
    ownerUnitId: string,
    skillDefinitionId: string,
    scope = "SKILL_RUNTIME",
  ): BattleLogEvent {
    return logEvent(
      sequence,
      "RUNTIME_COUNTER_CHANGED",
      { ownerUnitId, scope, counter: COUNTER, skillDefinitionId },
      { parentSequence: 1 },
    );
  }

  it("UT-TESTING-EVTAUDIT-010: an update of the same counter name by another skill, owner or scope does not count", () => {
    const audit = (events: readonly BattleLogEvent[]) =>
      auditCumulativeDamageCounterUpdates([hit, ...events], roster, catalog);

    expect(audit([update(2, "ally:1", "SKL_WATCHED")]).missing).toEqual([]);
    for (const other of [
      update(2, "ally:1", "SKL_OTHER"),
      update(2, "enemy:1", "SKL_WATCHED"),
      update(2, "ally:1", "SKL_WATCHED", "APPLIED_EFFECT"),
    ]) {
      expect(audit([other])).toEqual({
        checked: 1,
        missing: [
          {
            damageSequence: 1,
            targetUnitId: "ally:1",
            counter: COUNTER,
            skillDefinitionId: "SKL_WATCHED",
            fromPassive: false,
          },
        ],
        duplicated: [],
      });
    }
  });

  it("UT-TESTING-EVTAUDIT-011: more updates for one cause than the matching definitions are reported as duplicated", () => {
    const audit = auditCumulativeDamageCounterUpdates(
      [hit, update(2, "ally:1", "SKL_WATCHED"), update(3, "ally:1", "SKL_WATCHED")],
      roster,
      catalog,
    );
    expect(audit.missing).toEqual([]);
    expect(audit.duplicated).toEqual([
      {
        causeSequence: 1,
        ownerUnitId: "ally:1",
        counter: COUNTER,
        skillDefinitionId: "SKL_WATCHED",
        recorded: 2,
        defined: 1,
      },
    ]);
  });
});
