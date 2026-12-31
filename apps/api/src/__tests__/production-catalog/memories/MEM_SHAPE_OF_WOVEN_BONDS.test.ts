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
 * `MEM_SHAPE_OF_WOVEN_BONDS`（紡いだ絆のカタチ）のユニット単位production結合テスト
 * （`12_テスト戦略.md`「ユニット効果軸」）。
 *
 * 敏捷タイプへ防御力+600。味方がPSで攻撃されると、攻撃した敵へ2行動の毒を付ける。毒は戦闘中3回まで、
 * 1回のPSにつき1回だけ発動し、上限は付与時の味方の攻撃力の平均になる（Q-CAT-MEM-06）。
 *
 * 表は全EffectAction IDを文字列リテラルで持つため、production全ID網羅監査
 * （`UT-AUDIT-UNITCOV-001`）の照合対象になる。
 */

const MEMORY_DEFINITION_ID = "MEM_SHAPE_OF_WOVEN_BONDS";
const POISON = "ACT_MEM_SHAPE_OF_WOVEN_BONDS_PS_ATTACKER_POISON";
const SIENA_PS1 = "SKL_SIENA_DIVA_PS1";

/** 戦闘開始時に発現する効果（EffectAction ID順）。盤面は`MEMORY_SLOTS`の6スロット×両陣営。 */
const EXPECTED_GRANTS: readonly MemoryGrant[] = [
  {
    effectActionDefinitionId: "ACT_MEM_SHAPE_OF_WOVEN_BONDS_AGILE_DEF_UP",
    unitIds: ["ally:FRONT_CENTER", "ally:BACK_RIGHT"],
    magnitude: 600,
    statMod: { stat: "DEFENSE", valueType: "FIXED" },
    sourceSide: "ALLY",
  },
];

/** シエナは敵への状態異常の付与に反応するPSを持つ。味方は前衛左から`ally:1`〜`ally:4`。 */
const ALLIES = ["UNIT_SIENA_DIVA", "UNIT_AOI_GUARDIAN", "UNIT_JUNKA_CHILDHOOD", "UNIT_EVIE_ECO"];

interface EventDetails {
  readonly [key: string]: unknown;
  readonly battleUnitId?: string;
  readonly effectActionDefinitionId?: string;
  readonly triggerEventId?: string;
}

function battleAgainst(enemyAttacker: string) {
  const result = runProductionPartyBattle(
    PRODUCTION_CATALOG_DIR,
    {
      ally: ALLIES,
      enemy: [enemyAttacker, "UNIT_EVIE_ECO"],
      allyMemories: [MEMORY_DEFINITION_ID],
    },
    { turnLimit: 4 },
  );
  const events = result.events.map((event) => ({
    ...event,
    details: event.details as EventDetails,
  }));
  const triggerOf = ({ details }: (typeof events)[number]) =>
    events.find(({ sequence }) => String(details.triggerEventId).endsWith(`:${sequence}`));
  const activations = events.filter(
    ({ type, details }) => type === "MEMORY_TRIGGERED" && details["triggeredEffectIndex"] === 0,
  );
  const passiveAttacksOnAllies = events.filter(
    ({ type, details }) =>
      type === "UNIT_ATTACKED" &&
      details["skillType"] === "PS" &&
      String(details["targetUnitId"]).startsWith("ally:"),
  );
  return { result, events, triggerOf, activations, passiveAttacksOnAllies };
}

describe("production Catalog MEM_SHAPE_OF_WOVEN_BONDS (紡いだ絆のカタチ)", () => {
  it("IT-MEM-SHAPE-OF-WOVEN-BONDS-001 [R-MEM-01]: only the AGILE defense buff manifests at BattleStarted, on exactly the declared slots", () => {
    const observed = observeMemory(MEMORY_DEFINITION_ID, "ALLY");
    expect(observed.grants).toEqual(EXPECTED_GRANTS);
    expect(observed.triggeredOrder).toEqual([`${MEMORY_DEFINITION_ID}#1`]);
    expect(observed.markers).toEqual([]);
  });

  it("IT-MEM-SHAPE-OF-WOVEN-BONDS-002 (R-MEM-04): the same Memory declared by the ENEMY side lands on the mirrored slots and records ENEMY as the source side", () => {
    expect(observeMemoryGrants(MEMORY_DEFINITION_ID, "ENEMY")).toEqual(
      mirroredForEnemyDeclaration(EXPECTED_GRANTS),
    );
  });

  it("IT-MEM-SHAPE-OF-WOVEN-BONDS-003 (R-MEM-05): the defense buff is not removed by an unlimited BUFF/DEBUFF REMOVE_EFFECTS", () => {
    const observed = observeMemoryEffectRemoval(MEMORY_DEFINITION_ID, "ALLY");
    expect(observed.heldBefore).toHaveLength(1);
    expect(observed.removed).toEqual([]);
  });

  it("IT-MEM-SHAPE-OF-WOVEN-BONDS-004 [R-MEM-06]: a passive that attacks two allies activates the poison once, on its first attack, and poisons the attacker", () => {
    const { events, triggerOf, activations, passiveAttacksOnAllies } =
      battleAgainst("UNIT_AYA_WARRIOR");
    expect(
      passiveAttacksOnAllies.map(({ sourceUnitId, details, skillUseId }) => [
        sourceUnitId,
        details["targetUnitId"],
        skillUseId === passiveAttacksOnAllies[0]!.skillUseId,
      ]),
    ).toEqual([
      ["enemy:1", "ally:1", true],
      ["enemy:1", "ally:2", true],
    ]);
    expect(activations.map(triggerOf)).toEqual([passiveAttacksOnAllies[0]]);
    expect(
      events
        .filter(
          ({ type, details }) =>
            type === "EFFECT_APPLIED" && details.effectActionDefinitionId === POISON,
        )
        .map(({ details }) => details["targetUnitId"]),
    ).toEqual(["enemy:1"]);
  });

  it("IT-MEM-SHAPE-OF-WOVEN-BONDS-005 [R-MEM-06]: it activates at most three times in the battle, once for each of the first three passive attacks", () => {
    const { triggerOf, activations, passiveAttacksOnAllies } = battleAgainst("UNIT_LILYA_SAINT");
    const firstAttackOfEachUse = passiveAttacksOnAllies.filter(
      ({ skillUseId }, index, attacks) =>
        attacks.findIndex((attack) => attack.skillUseId === skillUseId) === index,
    );
    // 上限より多く攻撃されていなければ、3回で止まったことを示せない。
    expect(firstAttackOfEachUse.length).toBeGreaterThan(3);
    expect(activations.map(triggerOf)).toEqual(firstAttackOfEachUse.slice(0, 3));
  });

  it("IT-MEM-SHAPE-OF-WOVEN-BONDS-006 [R-DOT-04, R-MEM-04]: the poison deals 10% of the current HP, capped by the average attack of the allies when it was granted", () => {
    const { result, events } = battleAgainst("UNIT_AYA_WARRIOR");
    const granted = events.find(
      ({ type, details }) =>
        type === "EFFECT_APPLIED" && details.effectActionDefinitionId === POISON,
    )!;
    const attacks = new Map(
      Object.entries(result.initialState.units)
        .filter(([id]) => id.startsWith("ally:"))
        .map(([id, unit]) => [id, unit.combatStats.attack]),
    );
    for (const { sequence, type, details } of events) {
      if (
        sequence < granted.sequence &&
        type === "COMBAT_STAT_CHANGED" &&
        details["stat"] === "ATTACK" &&
        attacks.has(details.battleUnitId!)
      ) {
        attacks.set(details.battleUnitId!, details["after"] as number);
      }
    }
    const average = [...attacks.values()].reduce((sum, attack) => sum + attack, 0) / attacks.size;
    expect(average).toBeGreaterThan(10000);

    const [tick] = events.filter(
      ({ type, details }) =>
        type === "CONTINUOUS_DAMAGE_APPLIED" && details.effectActionDefinitionId === POISON,
    );
    expect(tick!.details["snapshotAttack"]).toBeCloseTo(average, 6);
    expect(tick!.details["calculatedDamage"]).toBe(
      Math.floor((tick!.details["hpBefore"] as number) * 0.1),
    );
  });

  it("IT-MEM-SHAPE-OF-WOVEN-BONDS-007 [R-PS-01]: this poison never sets off Siena's PS1, which does react to a status an ally inflicts in the same battle", () => {
    const { events, triggerOf, activations } = battleAgainst("UNIT_AYA_WARRIOR");
    expect(activations).toHaveLength(1);
    const causes = events
      .filter(
        ({ type, details }) =>
          type === "PASSIVE_ACTIVATED" && details["skillDefinitionId"] === SIENA_PS1,
      )
      .map((event) => triggerOf(event)?.details.effectActionDefinitionId);
    expect(causes).toEqual(["ACT_AOI_GUARDIAN_PS2_STUN"]);
  });

  it("IT-MEM-SHAPE-OF-WOVEN-BONDS-008: every EffectAction this Memory declares was actually executed", () => {
    const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [], [MEMORY_DEFINITION_ID]);
    const executed = battleAgainst("UNIT_AYA_WARRIOR").events.flatMap(({ type, details }) =>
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
