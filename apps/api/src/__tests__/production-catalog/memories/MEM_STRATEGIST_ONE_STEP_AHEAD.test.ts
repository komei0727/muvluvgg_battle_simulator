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
 * `MEM_STRATEGIST_ONE_STEP_AHEAD`（参謀はいつも一枚上手）のユニット単位production結合テスト
 * （`12_テスト戦略.md`「ユニット効果軸」）。
 *
 * タンクへ最大HP+1500。味方のHPが50%以下になると、累計与ダメージが最も高い敵へ1行動の幻惑を付ける。
 * 契機は被弾・継続ダメージ・HP消費の3つに分かれ、発動は合わせて1戦闘に1回（Q-CAT-MEM-07）。
 *
 * 表は全EffectAction IDを文字列リテラルで持つため、production全ID網羅監査
 * （`UT-AUDIT-UNITCOV-001`）の照合対象になる。
 */

const MEMORY_DEFINITION_ID = "MEM_STRATEGIST_ONE_STEP_AHEAD";
const DAMAGE_TO_HEAL = "ACT_MEM_STRATEGIST_ONE_STEP_AHEAD_TOP_DAMAGE_ENEMY_DAMAGE_TO_HEAL";

/** 戦闘開始時に発現する効果（EffectAction ID順）。盤面は`MEMORY_SLOTS`の6スロット×両陣営。 */
const EXPECTED_GRANTS: readonly MemoryGrant[] = [
  {
    effectActionDefinitionId: "ACT_MEM_STRATEGIST_ONE_STEP_AHEAD_TANK_HP_UP",
    unitIds: ["ally:FRONT_CENTER"],
    magnitude: 1500,
    statMod: { stat: "MAXIMUM_HP", valueType: "FIXED" },
    sourceSide: "ALLY",
  },
];

interface EventDetails {
  readonly [key: string]: unknown;
  readonly effectActionDefinitionId?: string;
  readonly triggerEventId?: string;
}

function battle(ally: readonly string[], enemy: readonly string[]) {
  const events = runProductionPartyBattle(
    PRODUCTION_CATALOG_DIR,
    { ally, enemy, allyMemories: [MEMORY_DEFINITION_ID] },
    { turnLimit: 3 },
  ).events.map((event) => ({ ...event, details: event.details as EventDetails }));
  const activations = events
    .filter(({ type, turnNumber }) => type === "MEMORY_TRIGGERED" && turnNumber > 0)
    .map(({ sequence, details }) => ({
      sequence,
      trigger: events.find((event) =>
        String(details.triggerEventId).endsWith(`:${event.sequence}`),
      )!,
    }));
  const holders = events
    .filter(
      ({ type, details }) =>
        type === "EFFECT_APPLIED" && details.effectActionDefinitionId === DAMAGE_TO_HEAL,
    )
    .map(({ details }) => details["targetUnitId"]);
  return { events, activations, holders };
}

describe("production Catalog MEM_STRATEGIST_ONE_STEP_AHEAD (参謀はいつも一枚上手)", () => {
  it("IT-MEM-STRATEGIST-ONE-STEP-AHEAD-001 [R-MEM-01]: only the TANK HP buff manifests at BattleStarted, on exactly the declared slots", () => {
    const observed = observeMemory(MEMORY_DEFINITION_ID, "ALLY");
    expect(observed.grants).toEqual(EXPECTED_GRANTS);
    expect(observed.triggeredOrder).toEqual([`${MEMORY_DEFINITION_ID}#3`]);
    expect(observed.markers).toEqual([]);
  });

  it("IT-MEM-STRATEGIST-ONE-STEP-AHEAD-002 (R-MEM-04): the same Memory declared by the ENEMY side lands on the mirrored slots and records ENEMY as the source side", () => {
    expect(observeMemoryGrants(MEMORY_DEFINITION_ID, "ENEMY")).toEqual(
      mirroredForEnemyDeclaration(EXPECTED_GRANTS),
    );
  });

  it("IT-MEM-STRATEGIST-ONE-STEP-AHEAD-003 (R-MEM-05): the HP buff is not removed by an unlimited BUFF/DEBUFF REMOVE_EFFECTS", () => {
    const observed = observeMemoryEffectRemoval(MEMORY_DEFINITION_ID, "ALLY");
    expect(observed.heldBefore).toHaveLength(1);
    expect(observed.removed).toEqual([]);
  });

  it("IT-MEM-STRATEGIST-ONE-STEP-AHEAD-004 [R-PS-01, R-TGT-02, R-MEM-04]: Olga spending her own HP at the turn start activates it, and with no damage dealt yet the front-center enemy receives it", () => {
    const { activations, holders } = battle(
      ["UNIT_OLGA_VETERAN"],
      ["UNIT_EVIE_ECO", "UNIT_KEI_JACKKNIFE", "UNIT_AOI_GUARDIAN", "UNIT_EVIE_ECO"],
    );
    const [first] = activations;
    expect(first!.trigger).toMatchObject({
      type: "RESOURCE_CHANGED",
      turnNumber: 1,
      sourceUnitId: "ally:1",
    });
    expect(first!.trigger.details["resource"]).toBe("HP");
    expect(holders[0]).toBe("enemy:2");
  });

  it("IT-MEM-STRATEGIST-ONE-STEP-AHEAD-005 [R-PS-01]: an ally defeated by a single hit from above 50% HP activates it", () => {
    const { activations, holders } = battle(
      ["UNIT_EVIE_ECO", "UNIT_AOI_GUARDIAN"],
      ["UNIT_SAYA_LONGING", "UNIT_SAYA_LONGING", "UNIT_SAYA_LONGING"],
    );
    expect(activations[0]!.trigger.type).toBe("HIT_POINT_REDUCED");
    expect(activations[0]!.trigger.details["hpAfter"]).toBe(0);
    expect(holders).toHaveLength(1);
  });

  it("IT-MEM-STRATEGIST-ONE-STEP-AHEAD-006 [R-MEM-06]: it activates only once in a battle even when several allies fall to 50% HP, and picks the enemy that dealt the most damage so far", () => {
    const { events, activations, holders } = battle(
      ["UNIT_JUNKA_CHILDHOOD", "UNIT_AOI_GUARDIAN"],
      ["UNIT_EVIE_ECO", "UNIT_EVIE_ECO", "UNIT_KEI_JACKKNIFE"],
    );
    const damageBySource = new Map<string, number>();
    for (const { sequence, type, sourceUnitId, details } of events) {
      if (sequence < activations[0]!.sequence && type === "HIT_POINT_REDUCED") {
        damageBySource.set(
          sourceUnitId!,
          (damageBySource.get(sourceUnitId!) ?? 0) + (details["hitPointDamage"] as number),
        );
      }
    }
    const [top] = [...damageBySource]
      .filter(([id]) => id.startsWith("enemy:"))
      .sort(([, a], [, b]) => b - a);
    expect(holders).toEqual([top![0]]);
    const defeatedAllies = events.filter(
      ({ type, targetUnitIds }) =>
        type === "UNIT_DEFEATED" && String(targetUnitIds?.[0]).startsWith("ally:"),
    );
    expect(defeatedAllies.length).toBeGreaterThan(1);
    expect(activations).toHaveLength(1);
  });

  it("IT-MEM-STRATEGIST-ONE-STEP-AHEAD-007: every EffectAction this Memory declares was actually executed", () => {
    const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [], [MEMORY_DEFINITION_ID]);
    const executed = battle(["UNIT_OLGA_VETERAN"], ["UNIT_EVIE_ECO"]).events.flatMap(
      ({ type, details }) =>
        type === "EFFECT_ACTION_COMPLETED" ? [String(details.effectActionDefinitionId)] : [],
    );
    expect(
      unexecutedEffectActionIds(
        memoryEffectActionClosure(snapshot, MEMORY_DEFINITION_ID),
        new Set([...observeMemory(MEMORY_DEFINITION_ID, "ALLY").executedActionIds, ...executed]),
      ),
    ).toEqual([]);
  });
});
