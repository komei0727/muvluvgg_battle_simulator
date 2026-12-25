import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildSharedBattleDefinitions,
  DEFAULT_SIMULATION_EXECUTION_LIMITS,
} from "../../application/simulation/battle-execution.js";
import {
  advanceBattle,
  createCombinedExerciseBattle,
  startBattle,
} from "../../domain/battle/lifecycle/battle.js";
import { EventRecorder } from "../../domain/battle/events/event-recorder.js";
import {
  createBattleUnitsFromParty,
  type BattleUnit,
} from "../../domain/battle/model/battle-unit.js";
import { createHitPoint } from "../../domain/battle/model/resource-gauge.js";
import type { FormationPosition } from "../../domain/battle/model/formation-input.js";
import { createUnitDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";
import {
  createEncounterDefinition,
  type EncounterDefinitionInput,
} from "../../domain/catalog/definitions/encounter-definition.js";
import { createBattleParty } from "../../domain/formation/formation-factory.js";
import { createBattleId, createBattleUnitId } from "../../domain/shared/ids.js";
import type { Side } from "../../domain/shared/side.js";
import { Mulberry32RandomSource } from "../../infrastructure/random/seeded-random-source.js";
import { loadProductionSnapshot } from "../../testing/fixtures/index.js";
import { PRODUCTION_CATALOG_DIR } from "../../testing/production-unit/skill-behaviour.js";

/** 複合戦術演習（2026年12月）の固定編成を、実 `catalog/` から戦闘の終了まで通す。 */

const encounters = (
  JSON.parse(
    readFileSync(join(PRODUCTION_CATALOG_DIR, "encounters.json"), "utf8"),
  ) as readonly EncounterDefinitionInput[]
).map((input) => createEncounterDefinition(input));
const encounter = encounters.find(({ encounterId }) => encounterId === "ENC_COMBINED_202612")!;

const ALLY_FORMATIONS = [
  ["UNIT_YURIA_JOKER", "UNIT_KARINA_DOWNER", "UNIT_FEE_ORGANIZER"],
  ["UNIT_INIA_CRYSKA", "UNIT_LUCIE_COMPANION", "UNIT_MIKOTO_SURVIVOR"],
  ["UNIT_NANAE_SOVEREIGN", "UNIT_EVIE_ORGANIZER", "UNIT_DOROTHEA_PIONEER"],
] as const;

const snapshot = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
  ...ALLY_FORMATIONS.flat(),
  ...encounter.units.map((unit) => unit.unitDefinitionId),
]);
const definitions = buildSharedBattleDefinitions(snapshot, DEFAULT_SIMULATION_EXECUTION_LIMITS);

interface Slot {
  readonly battleUnitId: string;
  readonly unitDefinitionId: string;
  readonly position: FormationPosition;
}

function party(side: Side, slots: readonly Slot[]): readonly BattleUnit[] {
  return createBattleUnitsFromParty(
    createBattleParty(
      side,
      {
        slots: slots.map(({ unitDefinitionId, position }) => ({
          unitDefinitionId: createUnitDefinitionId(unitDefinitionId),
          position,
        })),
        memoryDefinitionIds: [],
      },
      slots.map(({ battleUnitId }) => createBattleUnitId(battleUnitId)),
      snapshot.units,
      snapshot.memories,
    ),
    snapshot.units,
  );
}

const COLUMNS = ["LEFT", "CENTER", "RIGHT"] as const;

function enemyParty(): readonly BattleUnit[] {
  return party(
    "ENEMY",
    encounter.units.map(({ unitDefinitionId, position }) => ({
      battleUnitId: unitDefinitionId,
      unitDefinitionId,
      position: {
        column: COLUMNS[position.column],
        row: position.row === "REAR" ? "BACK" : "FRONT",
      },
    })),
  );
}

interface AllyStrength {
  readonly hp: number;
  readonly attack: number;
}

/** 強化も装備も無い味方は数ターンで全滅するため、敵の体力を削る局面まで戦える強さへ引き上げる。 */
function strengthened(units: readonly BattleUnit[], strength: AllyStrength): readonly BattleUnit[] {
  return units.map((unit) => {
    const combatStats = {
      ...unit.combatStats,
      maximumHp: Math.trunc(unit.combatStats.maximumHp * strength.hp),
      attack: unit.combatStats.attack * strength.attack,
    };
    return {
      ...unit,
      combatStats,
      baseCombatStats: combatStats,
      currentHp: createHitPoint(combatStats.maximumHp, combatStats.maximumHp),
    };
  });
}

function runToEnd(strength: AllyStrength) {
  const created = createCombinedExerciseBattle({
    battleId: createBattleId("B_CEX_202612"),
    allyFormations: ALLY_FORMATIONS.map((unitDefinitionIds, formation) =>
      strengthened(
        party(
          "ALLY",
          unitDefinitionIds.map((unitDefinitionId, index) => ({
            battleUnitId: `ally:${(formation + 1).toString()}:${(index + 1).toString()}`,
            unitDefinitionId,
            position: { column: COLUMNS[index]!, row: index === 1 ? "BACK" : "FRONT" },
          })),
        ),
        strength,
      ),
    ),
    enemyUnits: enemyParty(),
    bossUnitId: createBattleUnitId("UNIT_GRAN_GARDON_CEX"),
    definitions,
  });
  const recorder = new EventRecorder(created.battleId);
  const random = new Mulberry32RandomSource(1);
  let battle = startBattle(created, random, recorder);
  while (battle.status === "RUNNING") {
    battle = advanceBattle(battle, random, recorder);
  }
  return { battle, events: recorder.getEvents() };
}

describe("複合戦術演習（2026年12月）の固定編成", () => {
  it("SCN-CEX-202612-001 [R-CEX-01]: 開催中の5体を定めた配置に置き、グランガルドンだけをボスにする", () => {
    expect(encounter).toEqual({
      encounterId: "ENC_COMBINED_202612",
      displayName: "複合戦術演習（2026年12月）",
      active: true,
      units: [
        { unitDefinitionId: "UNIT_GARDO_SHELL_CEX", position: { column: 0, row: "FRONT" } },
        { unitDefinitionId: "UNIT_GRAN_GARDON_CEX", position: { column: 1, row: "FRONT" } },
        { unitDefinitionId: "UNIT_PLANENO_CEX", position: { column: 2, row: "FRONT" } },
        { unitDefinitionId: "UNIT_GARDO_HORN_CEX", position: { column: 0, row: "REAR" } },
        { unitDefinitionId: "UNIT_DOROTHEA_PIONEER_CEX", position: { column: 2, row: "REAR" } },
      ].map((unit) => ({ ...unit, boss: unit.unitDefinitionId === "UNIT_GRAN_GARDON_CEX" })),
    });
  });

  it("SCN-CEX-202612-002 [R-CEX-01, R-BON-01, R-BON-03]: 開始時のステータスは、スリーカード（攻撃力・HP+10%）とクレバー1人（防御力+30%）を基礎値に掛けた値になる", () => {
    const stats = enemyParty().map(({ unitDefinitionId, combatStats }) => ({
      unitDefinitionId,
      maximumHp: Math.trunc(combatStats.maximumHp),
      attack: Number(combatStats.attack.toFixed(4)),
      defense: Number(combatStats.defense.toFixed(4)),
      criticalRate: combatStats.criticalRate,
      actionSpeed: combatStats.actionSpeed,
    }));
    const row = (
      unitDefinitionId: string,
      [maximumHp, attack, defense, criticalRate, actionSpeed]: readonly number[],
    ) => ({ unitDefinitionId, maximumHp, attack, defense, criticalRate, actionSpeed });
    expect(stats).toEqual([
      row("UNIT_GARDO_SHELL_CEX", [395816, 46092.2, 26481, 0.2, 784]),
      row("UNIT_GRAN_GARDON_CEX", [4996200, 33950.4, 39084.5, 0.2, 508]),
      row("UNIT_PLANENO_CEX", [448065, 32703, 18258.5, 0.2, 615]),
      row("UNIT_GARDO_HORN_CEX", [398676, 46092.2, 26481, 0.2, 784]),
      row("UNIT_DOROTHEA_PIONEER_CEX", [404817, 42972.6, 26529.1, 0.15, 679]),
    ]);
  });

  it("SCN-CEX-202612-003 [R-CEX-01]: 3編成との戦闘が最後まで進み、敵5体の全スキルが少なくとも1回使われる", () => {
    const used = new Set<string>();
    // 弱い味方は敵に倒されて後半へ進めず、強い味方は取り巻きを倒し切ってボスだけの局面に入る。
    for (const strength of [
      { hp: 1, attack: 1 },
      { hp: 30, attack: 3 },
    ]) {
      const { battle, events } = runToEnd(strength);
      expect(battle.status).toBe("COMPLETED");
      for (const event of events) {
        if (event.eventType === "SkillUseCompleted" || event.eventType === "PassiveActivated") {
          used.add(event.payload.skillDefinitionId);
        }
      }
    }
    const declared = encounter.units.flatMap(({ unitDefinitionId }) => {
      const unit = snapshot.units.get(unitDefinitionId)!;
      return [
        ...unit.activeSkillDefinitionIds,
        ...unit.passiveSkillDefinitionIds,
        ...(unit.extraSkillDefinitionId === undefined ? [] : [unit.extraSkillDefinitionId]),
      ];
    });
    expect(declared.filter((id) => !used.has(id))).toEqual([]);
  });
});
