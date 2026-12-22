import { describe, expect, it } from "vitest";
import {
  allExerciseEnemyProductionUnitIds,
  allProductionMemoryIds,
  allProductionUnitIds,
} from "../scenario/run-production-battle.js";
import { PRODUCTION_CATALOG_DIR } from "../production-unit/skill-behaviour.js";
import {
  BATTLE_EVENT_AUDIT_BASELINE,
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
