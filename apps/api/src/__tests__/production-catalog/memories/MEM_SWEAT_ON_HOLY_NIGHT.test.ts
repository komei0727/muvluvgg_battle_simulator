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
import { runProductionPartyBattle } from "../../../testing/scenario/run-production-battle.js";

/**
 * `MEM_SWEAT_ON_HOLY_NIGHT`（聖夜にきらめく汗粒）のユニット単位production結合テスト
 * （`12_テスト戦略.md`「ユニット効果軸」）。
 *
 * タンクを優先した前衛1体へ、致死ダメージを一度だけHP1で耐えるバフ。物理タイプへ防御力+600。
 * 固定盤面のタンクは既定順の先頭（前衛中央）に居るため、優先は`005`がタンクを前衛左へ置いて固定する。
 *
 * 表は全EffectAction IDを文字列リテラルで持つため、production全ID網羅監査
 * （`UT-AUDIT-UNITCOV-001`）の照合対象になる。
 */

const MEMORY_DEFINITION_ID = "MEM_SWEAT_ON_HOLY_NIGHT";

/** 戦闘開始時に発現する効果（EffectAction ID順）。盤面は`MEMORY_SLOTS`の6スロット×両陣営。 */
const EXPECTED_GRANTS: readonly MemoryGrant[] = [
  {
    effectActionDefinitionId: "ACT_MEM_SWEAT_ON_HOLY_NIGHT_FRONT_TANK_DEATH_SURVIVAL",
    unitIds: ["ally:FRONT_CENTER"],
    magnitude: 0,
    consumption: { kind: "LETHAL_DAMAGE", maxCount: 1 },
    sourceSide: "ALLY",
  },
  {
    effectActionDefinitionId: "ACT_MEM_SWEAT_ON_HOLY_NIGHT_PHYSICAL_DEF_UP",
    unitIds: ["ally:FRONT_LEFT", "ally:BACK_CENTER"],
    magnitude: 600,
    statMod: { stat: "DEFENSE", valueType: "FIXED" },
    sourceSide: "ALLY",
  },
];

describe("production Catalog MEM_SWEAT_ON_HOLY_NIGHT (聖夜にきらめく汗粒)", () => {
  it("IT-MEM-SWEAT-ON-HOLY-NIGHT-001 [R-MEM-01]: every BattleStarted EffectAction manifests on exactly the declared slots with the declared magnitude when the ALLY side brings the Memory", () => {
    const observed = observeMemory(MEMORY_DEFINITION_ID, "ALLY");
    expect(observed.grants).toEqual(EXPECTED_GRANTS);
    // 当たったスロットが少ない行では`count`や`filters`の退行が`unitIds`に現れないため、宣言も固定する。
    expect(observed.targetSelections).toEqual([
      {
        triggeredEffectIndex: 0,
        kind: "SELECT",
        side: "ALLY",
        count: 1,
        filters: [{ kind: "POSITION_ROW", row: "FRONT" }],
      },
      {
        triggeredEffectIndex: 1,
        kind: "SELECT",
        side: "ALLY",
        count: "ALL",
        filters: [{ kind: "UNIT_TYPE", unitType: "PHYSICAL" }],
      },
    ]);
    expect(observed.actionOrder).toEqual([
      {
        triggeredEffectIndex: 0,
        actionIds: ["ACT_MEM_SWEAT_ON_HOLY_NIGHT_FRONT_TANK_DEATH_SURVIVAL"],
      },
      { triggeredEffectIndex: 1, actionIds: ["ACT_MEM_SWEAT_ON_HOLY_NIGHT_PHYSICAL_DEF_UP"] },
    ]);
    expect(observed.triggeredOrder).toEqual([
      `${MEMORY_DEFINITION_ID}#0`,
      `${MEMORY_DEFINITION_ID}#1`,
    ]);
    expect(observed.markers).toEqual([]);
  });

  it("IT-MEM-SWEAT-ON-HOLY-NIGHT-002 (R-MEM-04): the same Memory declared by the ENEMY side lands on the mirrored slots and records ENEMY as the source side, never a granter unit", () => {
    expect(observeMemoryGrants(MEMORY_DEFINITION_ID, "ENEMY")).toEqual(
      mirroredForEnemyDeclaration(EXPECTED_GRANTS),
    );
  });

  it("IT-MEM-SWEAT-ON-HOLY-NIGHT-003: every EffectAction this Memory declares was actually executed", () => {
    const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [], [MEMORY_DEFINITION_ID]);
    expect(
      unexecutedEffectActionIds(
        memoryEffectActionClosure(snapshot, MEMORY_DEFINITION_ID),
        new Set(observeMemory(MEMORY_DEFINITION_ID, "ALLY").executedActionIds),
      ),
    ).toEqual([]);
  });

  it("IT-MEM-SWEAT-ON-HOLY-NIGHT-004 (R-MEM-05): no memory-granted effect is removed by an unlimited BUFF/DEBUFF REMOVE_EFFECTS", () => {
    const observed = observeMemoryEffectRemoval(MEMORY_DEFINITION_ID, "ALLY");
    expect(observed.heldBefore).toEqual(
      EXPECTED_GRANTS.map((grant) => grant.effectActionDefinitionId),
    );
    expect(observed.removed).toEqual([]);
    expect(observed.heldAfter).toEqual(observed.heldBefore);
  });

  const DEATH_SURVIVAL = "ACT_MEM_SWEAT_ON_HOLY_NIGHT_FRONT_TANK_DEATH_SURVIVAL";

  /** 食いしばりを受け取った味方。編成は前衛左から`ally:1`、`ally:2`。 */
  function deathSurvivalHolders(
    ally: readonly string[],
    allyPositions: Parameters<typeof runProductionPartyBattle>[1]["allyPositions"] = [],
  ): readonly unknown[] {
    return runProductionPartyBattle(
      PRODUCTION_CATALOG_DIR,
      {
        ally,
        enemy: ["UNIT_EVIE_ECO"],
        allyMemories: [MEMORY_DEFINITION_ID],
        allyPositions,
      },
      { turnLimit: 1 },
    )
      .events.filter((event) => event.type === "EFFECT_APPLIED")
      .map(
        (event) =>
          event.details as {
            readonly effectActionDefinitionId: string;
            readonly targetUnitId: string;
          },
      )
      .filter((details) => details.effectActionDefinitionId === DEATH_SURVIVAL)
      .map((details) => details.targetUnitId);
  }

  it("IT-MEM-SWEAT-ON-HOLY-NIGHT-005 (R-TGT-09): prefers a front-row TANK, falls back to another front-row ally without one, and never reaches the back row", () => {
    // UNIT_AOI_GUARDIANはタンク、UNIT_JUNKA_CHILDHOODは物理アタッカー。
    expect(
      deathSurvivalHolders(
        ["UNIT_JUNKA_CHILDHOOD", "UNIT_AOI_GUARDIAN"],
        [
          { column: 1, row: "FRONT" },
          { column: 0, row: "FRONT" },
        ],
      ),
    ).toEqual(["ally:2"]);
    expect(
      deathSurvivalHolders(
        ["UNIT_JUNKA_CHILDHOOD", "UNIT_AOI_GUARDIAN"],
        [
          { column: 0, row: "FRONT" },
          { column: 0, row: "REAR" },
        ],
      ),
    ).toEqual(["ally:1"]);
    expect(deathSurvivalHolders(["UNIT_AOI_GUARDIAN"], [{ column: 0, row: "REAR" }])).toEqual([]);
  });

  it("IT-MEM-SWEAT-ON-HOLY-NIGHT-006 (R-INT-01): the holder survives one lethal attack at 1 HP and is defeated by the next one", () => {
    const run = (allyMemories: readonly string[]) =>
      runProductionPartyBattle(
        PRODUCTION_CATALOG_DIR,
        {
          ally: ["UNIT_JUNKA_CHILDHOOD", "UNIT_AOI_GUARDIAN"],
          enemy: ["UNIT_KEI_JACKKNIFE", "UNIT_EVIE_ECO"],
          allyMemories,
        },
        { turnLimit: 6 },
      )
        .events.filter(
          (event) => event.type === "LETHAL_DAMAGE_SURVIVED" || event.type === "UNIT_DEFEATED",
        )
        .map((event) => {
          const details = event.details as {
            readonly unitId?: string;
            readonly battleUnitId?: string;
            readonly survivalHp?: number;
          };
          return [event.type, details.battleUnitId ?? details.unitId, details.survivalHp];
        })
        .filter(([, unitId]) => unitId === "ally:2");

    expect(run([MEMORY_DEFINITION_ID])).toEqual([
      ["LETHAL_DAMAGE_SURVIVED", "ally:2", 1],
      ["UNIT_DEFEATED", "ally:2", undefined],
    ]);
    expect(run([])).toEqual([["UNIT_DEFEATED", "ally:2", undefined]]);
  });
});
