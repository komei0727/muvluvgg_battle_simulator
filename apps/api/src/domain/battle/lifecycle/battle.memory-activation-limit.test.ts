import { describe, expect, it } from "vitest";
import {
  advanceBattle,
  createBattle,
  createTotalWarBattle,
  startBattle,
  type Battle,
} from "./battle.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import type { FormationPosition } from "../model/formation-input.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import { createTurnLimit } from "../model/turn-limit.js";
import { EventRecorder } from "../events/event-recorder.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import type { Side } from "../../shared/side.js";
import {
  createEffectActionDefinitionId,
  createSkillDefinitionId,
  createTargetBindingId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import {
  createMemoryDefinition,
  type MemoryActivationLimitInput,
  type MemoryDefinition,
  type TriggeredEffectInput,
} from "../../catalog/definitions/memory-definition.js";
import { createEffectActionDefinition } from "../../catalog/definitions/effect-action-definition-factory.js";
import { createSkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { TargetFilterDefinition } from "../../catalog/definitions/target-selector-definition.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";
import { DefaultUnitDefinitionMap } from "../../../testing/fixtures/default-unit-definition-map.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";

const BATTLE_ID = createBattleId("B_1");
const ATTACKER = createUnitDefinitionId("UNIT_ATTACKER");
const IDLE = createUnitDefinitionId("UNIT_IDLE");
const ATTACK = createEffectActionDefinitionId("ACT_ATTACK");
const MARK = createEffectActionDefinitionId("ACT_MARK");

const FRONT: readonly FormationPosition[] = (["LEFT", "CENTER", "RIGHT"] as const).map(
  (column) => ({ column, row: "FRONT" }),
);

/** 会心なし・防御0なので、1回の攻撃で攻撃力ぶんのHPが減る。 */
function unit(
  id: string,
  side: Side,
  spec: { readonly attack?: number; readonly slot?: number; readonly maximumHp?: number } = {},
): BattleUnit {
  const position = FRONT[spec.slot ?? 1]!;
  return createBattleUnit(
    {
      enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
      battleUnitId: createBattleUnitId(id),
      unitDefinitionId: spec.attack === undefined ? IDLE : ATTACKER,
      attribute: "AGGRESSIVE",
      position,
      globalCoordinate: toGlobalCoordinate(side, position),
      combatStats: {
        maximumHp: spec.maximumHp ?? 1000,
        attack: spec.attack ?? 0,
        defense: 0,
        criticalRate: 0,
        actionSpeed: 10,
        criticalDamageBonus: 0.5,
        affinityBonus: 0.25,
        subAffinityBonus: 0.15,
      },
    },
    side,
    { maximumAp: 1, maximumPp: 1, maximumExtraGauge: 100 },
  );
}

/** 敵全体への1ヒット攻撃。1回のスキル使用で、敵の人数ぶんの`DamageApplied`を発行する。 */
const ATTACK_ALL = createSkillDefinition({
  skillDefinitionId: "SKL_ATTACK_ALL",
  skillType: "AS",
  cost: { resource: "AP", amount: 1 },
  resolution: {
    kind: "IMMEDIATE",
    targetBindings: [
      {
        targetBindingId: createTargetBindingId("TGT_ALL"),
        selector: { kind: "SELECT", side: "ENEMY", count: "ALL" },
      },
    ],
    steps: [
      {
        kind: "ACTION",
        target: { kind: "BINDING", targetBindingId: "TGT_ALL" },
        actions: [{ effectActionDefinitionId: ATTACK }],
      },
    ],
  },
  cooldown: { unit: "ACTION", count: 0 },
  traits: {},
  metadata: { displayName: "Attack all" },
});

const DEFINITIONS: BattleDefinitions = {
  activeSkillsByUnit: new Map([[ATTACKER, [ATTACK_ALL]]]),
  exSkillByUnit: new Map(),
  effectActions: new Map([
    [
      ATTACK,
      createEffectActionDefinition(
        {
          effectActionDefinitionId: ATTACK,
          kind: "DAMAGE",
          payload: {
            damageType: "PHYSICAL",
            formula: { kind: "SKILL_POWER", power: 1 },
            hitCount: 1,
            critical: { mode: "PREVENTED" },
            accuracy: { mode: "NORMAL" },
            piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
          },
        },
        "attack",
      ),
    ],
    [
      MARK,
      createEffectActionDefinition(
        {
          effectActionDefinitionId: MARK,
          kind: "APPLY_STAT_MOD",
          payload: {
            stat: "DEFENSE",
            valueType: "FIXED",
            formula: { kind: "CONSTANT", value: 0 },
            stacking: { mode: "STACKABLE" },
            duration: { dispellable: false, timeLimit: { unit: "BATTLE", count: 1 } },
          },
        },
        "mark",
      ),
    ],
  ]),
  unitDefinitions: new DefaultUnitDefinitionMap(),
  skillDefinitions: new Map([[createSkillDefinitionId("SKL_ATTACK_ALL"), ATTACK_ALL]]),
};

function effect(
  eventType: "TurnStarted" | "TurnCompleted" | "DamageApplied" | "BattleStarted",
  activationLimit: MemoryActivationLimitInput | undefined,
  filters: readonly TargetFilterDefinition[] = [],
): TriggeredEffectInput {
  const selector = eventType === "DamageApplied" ? "ANY" : "SELF";
  return {
    trigger: {
      eventType,
      category: "FACT",
      sourceSelector: selector,
      targetSelector: selector,
    },
    ...(activationLimit !== undefined ? { activationLimit } : {}),
    effectSequence: {
      targetBindings: [
        {
          targetBindingId: "TGT_ENEMIES",
          selector: { kind: "SELECT", side: "ENEMY", count: "ALL", filters: [...filters] },
        },
      ],
      steps: [
        {
          kind: "ACTION",
          target: { kind: "BINDING", targetBindingId: "TGT_ENEMIES" },
          actions: [{ effectActionDefinitionId: MARK }],
        },
      ],
    },
  };
}

function memory(...triggeredEffects: readonly TriggeredEffectInput[]): MemoryDefinition {
  return createMemoryDefinition({
    memoryDefinitionId: "MEM_LIMITED",
    triggeredEffects,
    metadata: { displayName: "Limited" },
  });
}

function advance(battle: Battle, turns: number, recorder = new EventRecorder(BATTLE_ID)) {
  let current = startBattle(battle, new SequenceRandomSource([]), recorder);
  for (let turn = 0; turn < turns; turn += 1) {
    current = advanceBattle(current, new SequenceRandomSource([]), recorder);
  }
  const activations = recorder
    .getEvents()
    .flatMap((event) =>
      event.eventType === "MemoryTriggered"
        ? [{ turn: event.turnNumber, side: event.payload.sourceSide }]
        : [],
    );
  return { activations, turnsOf: activations.map(({ turn }) => turn) };
}

function run(
  memories: readonly MemoryDefinition[],
  turns: number,
  allies: readonly BattleUnit[] = [unit("ally:1", "ALLY")],
) {
  return advance(
    createBattle(
      BATTLE_ID,
      allies,
      FRONT.map((_, slot) => unit(`enemy:${slot}`, "ENEMY", { slot })),
      createTurnLimit(9),
      { ...DEFINITIONS, memoriesBySide: { ALLY: memories, ENEMY: [] } },
    ),
    turns,
  );
}

describe("Memory activation limits (R-MEM-06)", () => {
  it("UT-R-MEM-06-001: a triggeredEffect stops activating once it has activated maxPerBattle times", () => {
    expect(run([memory(effect("TurnStarted", undefined))], 4).turnsOf).toEqual([1, 2, 3, 4]);
    expect(run([memory(effect("TurnStarted", { maxPerBattle: 3 }))], 4).turnsOf).toEqual([1, 2, 3]);
    expect(run([memory(effect("TurnStarted", { maxPerBattle: 1 }))], 4).turnsOf).toEqual([1]);
  });

  it("UT-R-MEM-06-002: triggeredEffects of the same Memory in the same group share one count, while ungrouped ones count separately", () => {
    const limited = (sharedGroupId?: string) => {
      const limit = {
        maxPerBattle: 1,
        ...(sharedGroupId !== undefined ? { sharedGroupId } : {}),
      };
      return run([memory(effect("TurnStarted", limit), effect("TurnCompleted", limit))], 3);
    };
    expect(limited("ONCE").turnsOf).toEqual([1]);
    expect(limited().turnsOf).toEqual([1, 1]);
  });

  it("UT-R-MEM-06-003: the same Memory equipped in two slots counts per slot", () => {
    const limited = memory(effect("TurnStarted", { maxPerBattle: 1 }));
    expect(run([limited, limited], 3).turnsOf).toEqual([1, 1]);
  });

  it("UT-R-MEM-06-004: oncePerTriggerSkillUse activates once for a skill use that hits several units, and again for the next skill use", () => {
    const attackers = [unit("ally:1", "ALLY", { attack: 10 })];
    expect(run([memory(effect("DamageApplied", undefined))], 2, attackers).turnsOf).toEqual([
      1, 1, 1, 2, 2, 2,
    ]);
    const once = memory(effect("DamageApplied", { oncePerTriggerSkillUse: true }));
    expect(run([once], 2, attackers).turnsOf).toEqual([1, 2]);
    const both = memory(effect("DamageApplied", { oncePerTriggerSkillUse: true, maxPerBattle: 2 }));
    expect(run([both], 4, attackers).turnsOf).toEqual([1, 2]);
  });

  it("UT-R-MEM-06-005: a trigger that finds no target does not use up the count", () => {
    const halfHp: TargetFilterDefinition = { kind: "HP_RATIO", op: "LTE", value: 0.5 };
    const limited = memory(effect("TurnStarted", { maxPerBattle: 1 }, [halfHp]));
    // 毎ターン30%ずつ減るため、50%以下の敵が現れるのは3ターン目の開始時。
    const attackers = [unit("ally:1", "ALLY", { attack: 300 })];
    expect(run([limited], 4, attackers).turnsOf).toEqual([3]);
  });

  it("UT-R-MEM-06-006 [R-MEM-06, R-TWR-05]: in a total war the next formation starts its own count, while the surviving side keeps its used count", () => {
    const limited = memory(effect("TurnStarted", { maxPerBattle: 1 }));
    const battle = createTotalWarBattle(
      BATTLE_ID,
      {
        ALLY: [[unit("ally:1", "ALLY", { attack: 5000 })]],
        ENEMY: [[unit("enemy:1", "ENEMY")], [unit("enemy:2", "ENEMY", { maximumHp: 100000 })]],
      },
      createTurnLimit(15),
      DEFINITIONS,
      { ALLY: [[limited]], ENEMY: [[limited], [limited]] },
    );
    expect(advance(battle, 4).activations).toEqual([
      { turn: 1, side: "ALLY" },
      { turn: 1, side: "ENEMY" },
      { turn: 2, side: "ENEMY" },
    ]);
  });
});
