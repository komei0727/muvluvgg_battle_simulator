import { describe, expect, it } from "vitest";
import {
  memoryEffectActionClosure,
  unexecutedEffectActionIds,
} from "../../../testing/production-unit/definition-closure.js";
import {
  type MemoryGrant,
  mirroredForEnemyDeclaration,
  observeMemory,
  observeMemoryEffectRemoval,
  observeMemoryGrants,
} from "../../../testing/production-unit/memory-manifestation.js";
import { PRODUCTION_CATALOG_DIR } from "../../../testing/production-unit/skill-behaviour.js";
import { loadProductionSnapshot } from "../../../testing/fixtures/index.js";

/**
 * `MEM_BLESSING_ON_JOURNEY`（足跡に感謝を、旅路に祝福を）のユニット単位production結合テスト
 * （`12_テスト戦略.md`「ユニット効果軸」）。
 *
 * 物理アタッカーとENアタッカーへ与ダメージ+2%、味方全体へ会心率+1%（パーセントポイント加算）。
 * 与ダメージは攻撃の種別を問わない（`damageType: null`）。
 *
 * 表は全EffectAction IDを文字列リテラルで持つため、production全ID網羅監査
 * （`UT-AUDIT-UNITCOV-001`）の照合対象になる。
 */

const MEMORY_DEFINITION_ID = "MEM_BLESSING_ON_JOURNEY";

/** 戦闘開始時に発現する効果（EffectAction ID順）。盤面は`MEMORY_SLOTS`の6スロット×両陣営。 */
const EXPECTED_GRANTS: readonly MemoryGrant[] = [
  {
    effectActionDefinitionId: "ACT_MEM_BLESSING_ON_JOURNEY_ALL_CRIT_UP",
    unitIds: [
      "ally:FRONT_LEFT",
      "ally:FRONT_CENTER",
      "ally:FRONT_RIGHT",
      "ally:BACK_LEFT",
      "ally:BACK_CENTER",
      "ally:BACK_RIGHT",
    ],
    magnitude: 0.01,
    statMod: { stat: "CRITICAL_RATE", valueType: "FIXED" },
    sourceSide: "ALLY",
  },
  {
    effectActionDefinitionId: "ACT_MEM_BLESSING_ON_JOURNEY_ATTACKER_DMG_UP",
    unitIds: ["ally:FRONT_LEFT", "ally:BACK_LEFT"],
    magnitude: 0.02,
    damageMod: { direction: "OUTGOING", damageType: null },
    sourceSide: "ALLY",
  },
];

describe("production Catalog MEM_BLESSING_ON_JOURNEY (足跡に感謝を、旅路に祝福を)", () => {
  it("IT-MEM-BLESSING-ON-JOURNEY-001 [R-MEM-01]: every BattleStarted EffectAction manifests on exactly the declared slots with the declared magnitude when the ALLY side brings the Memory", () => {
    const observed = observeMemory(MEMORY_DEFINITION_ID, "ALLY");
    expect(observed.grants).toEqual(EXPECTED_GRANTS);
    // 当たったスロットが少ない行では`count`や`filters`の退行が`unitIds`に現れないため、宣言も固定する。
    expect(observed.targetSelections).toEqual([
      {
        triggeredEffectIndex: 0,
        kind: "SELECT",
        side: "ALLY",
        count: "ALL",
        filters: [
          {
            kind: "OR",
            conditions: [
              { kind: "ROLE", role: "PHYSICAL_ATTACKER" },
              { kind: "ROLE", role: "EN_ATTACKER" },
            ],
          },
        ],
      },
      { triggeredEffectIndex: 1, kind: "SELECT", side: "ALLY", count: "ALL", filters: [] },
    ]);
    expect(observed.actionOrder).toEqual([
      { triggeredEffectIndex: 0, actionIds: ["ACT_MEM_BLESSING_ON_JOURNEY_ATTACKER_DMG_UP"] },
      { triggeredEffectIndex: 1, actionIds: ["ACT_MEM_BLESSING_ON_JOURNEY_ALL_CRIT_UP"] },
    ]);
    expect(observed.triggeredOrder).toEqual([
      `${MEMORY_DEFINITION_ID}#0`,
      `${MEMORY_DEFINITION_ID}#1`,
    ]);
    expect(observed.markers).toEqual([]);
  });

  it("IT-MEM-BLESSING-ON-JOURNEY-002 (R-MEM-04): the same Memory declared by the ENEMY side lands on the mirrored slots and records ENEMY as the source side, never a granter unit", () => {
    expect(observeMemoryGrants(MEMORY_DEFINITION_ID, "ENEMY")).toEqual(
      mirroredForEnemyDeclaration(EXPECTED_GRANTS),
    );
  });

  it("IT-MEM-BLESSING-ON-JOURNEY-003: every EffectAction this Memory declares was actually executed", () => {
    const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [], [MEMORY_DEFINITION_ID]);
    expect(
      unexecutedEffectActionIds(
        memoryEffectActionClosure(snapshot, MEMORY_DEFINITION_ID),
        new Set(observeMemory(MEMORY_DEFINITION_ID, "ALLY").executedActionIds),
      ),
    ).toEqual([]);
  });

  it("IT-MEM-BLESSING-ON-JOURNEY-004 (R-MEM-05): no memory-granted effect is removed by an unlimited BUFF/DEBUFF REMOVE_EFFECTS", () => {
    const observed = observeMemoryEffectRemoval(MEMORY_DEFINITION_ID, "ALLY");
    expect(observed.heldBefore).toEqual(
      EXPECTED_GRANTS.map((grant) => grant.effectActionDefinitionId),
    );
    expect(observed.removed).toEqual([]);
    expect(observed.heldAfter).toEqual(observed.heldBefore);
  });
});
