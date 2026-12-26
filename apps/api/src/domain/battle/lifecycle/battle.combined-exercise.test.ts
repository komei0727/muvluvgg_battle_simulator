import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  advanceBattle,
  createBattle,
  createCombinedExerciseBattle,
  startBattle,
  type Battle,
  type CombinedExerciseBattleInput,
} from "./battle.js";
import { captureBattleState, type BattleStateSnapshot } from "./battle-state-snapshot.js";
import type { BattleDomainEvent, BattleDomainEventType } from "../events/domain-event.js";
import { EventRecorder } from "../events/event-recorder.js";
import { reduceStateDeltas } from "../events/state-delta-reducer.js";
import { isCombinedExerciseBattleResult } from "../events/state-delta.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import { isWithdrawn, type BattleUnit } from "../model/battle-unit.js";
import type { FormationPosition } from "../model/formation-input.js";
import { markerHoldingsOf } from "../model/marker-holdings.js";
import type { MarkerState } from "../model/marker-state.js";
import { createTurnLimit } from "../model/turn-limit.js";
import { DomainValidationError } from "../../shared/errors.js";
import { createEffectInstanceId } from "../../shared/event-ids.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import type { Side } from "../../shared/side.js";
import {
  createEffectActionDefinitionId,
  createRuntimeCounterId,
  createSkillDefinitionId,
  createTargetBindingId,
  createUnitDefinitionId,
  type EffectActionDefinitionId,
  type SkillDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";
import type { DurationDefinition } from "../../catalog/definitions/duration-definition.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import {
  createMemoryDefinition,
  type MemoryDefinition,
} from "../../catalog/definitions/memory-definition.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { UnitDefinition } from "../../catalog/definitions/unit-definition.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";
import { testBattleUnit } from "../../../testing/fixtures/battle-actors.js";
import { DefaultUnitDefinitionMap } from "../../../testing/fixtures/default-unit-definition-map.js";
import { testMarker } from "../../../testing/fixtures/markers.js";
import { PROPERTY_ASSERT_CONFIG, positionArb } from "../../../testing/property/index.js";

const WAITER = "UNIT_WAITER";
const ATTACKER = "UNIT_ATTACKER";
const TURN_END_STRIKER = "UNIT_TURN_END_STRIKER";
const FIRST_TURN_REACTOR = "UNIT_FIRST_TURN_REACTOR";
const REMOVAL_REACTOR = "UNIT_REMOVAL_REACTOR";
const OPENING_REACTOR = "UNIT_OPENING_REACTOR";
const TURN_END_HEALER = "UNIT_TURN_END_HEALER";
const GRANT_REACTOR = "UNIT_GRANT_REACTOR";
const ONCE_PER_BATTLE = "UNIT_ONCE_PER_BATTLE";
const DOUBLE_ATTACKER = "UNIT_DOUBLE_ATTACKER";
const HEALING_ATTACKER = "UNIT_HEALING_ATTACKER";

const BOSS_ID = createBattleUnitId("enemy:boss");
const ACT_ATTACK = createEffectActionDefinitionId("ACT_ATTACK");
const ACT_ATTACK_DOWN = createEffectActionDefinitionId("ACT_ATTACK_DOWN");
const ACT_ATTACK_UP = createEffectActionDefinitionId("ACT_ATTACK_UP");
const ACT_MAX_HP_DOWN = createEffectActionDefinitionId("ACT_MAX_HP_DOWN");
const ACT_HEAL = createEffectActionDefinitionId("ACT_HEAL");

interface UnitSpec {
  readonly kind?: string;
  readonly position?: FormationPosition;
  readonly stats?: Partial<BattleUnit["combatStats"]>;
  readonly overrides?: Partial<BattleUnit>;
}

function unit(id: string, side: Side, spec: UnitSpec = {}): BattleUnit {
  return testBattleUnit({
    battleUnitId: id,
    unitDefinitionId: spec.kind ?? WAITER,
    side,
    position: spec.position ?? { column: "CENTER", row: "FRONT" },
    limits: { maximumAp: 1, maximumPp: 4, maximumExtraGauge: 1000 },
    ...(spec.stats !== undefined ? { combatStats: spec.stats } : {}),
    ...(spec.overrides !== undefined ? { overrides: spec.overrides } : {}),
  });
}

function boss(spec: UnitSpec = {}): BattleUnit {
  return unit(BOSS_ID, "ENEMY", {
    ...spec,
    stats: { maximumHp: 100_000, attack: 0, defense: 0, ...spec.stats },
  });
}

function damageAction(): EffectActionDefinition {
  return {
    kind: "DAMAGE",
    effectActionDefinitionId: ACT_ATTACK,
    metadata: { tags: [] },
    payload: {
      damageType: "PHYSICAL",
      formula: { kind: "SKILL_POWER", power: 1 },
      hitCount: 1,
      critical: { mode: "PREVENTED" },
      accuracy: { mode: "NORMAL" },
      piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
      damageModifiers: [],
      link: { enabled: false },
    },
  };
}

function statModAction(
  effectActionDefinitionId: EffectActionDefinitionId,
  stat: "ATTACK" | "MAXIMUM_HP",
  value: number,
): EffectActionDefinition {
  return {
    effectActionDefinitionId,
    kind: "APPLY_STAT_MOD",
    payload: {
      stat,
      valueType: "RATIO",
      formula: { kind: "CONSTANT", value },
      stacking: { mode: "STACKABLE" },
      duration: { dispellable: false, linkedEffectGroupId: null },
    },
    metadata: { tags: [] },
  } as unknown as EffectActionDefinition;
}

const HEAL_ACTION = {
  effectActionDefinitionId: ACT_HEAL,
  kind: "HEAL",
  payload: { formula: { kind: "CONSTANT", value: 30 } },
  metadata: { tags: [] },
} as unknown as EffectActionDefinition;

const EFFECT_ACTIONS: readonly EffectActionDefinition[] = [
  damageAction(),
  statModAction(ACT_ATTACK_DOWN, "ATTACK", -0.5),
  statModAction(ACT_ATTACK_UP, "ATTACK", 0.1),
  statModAction(ACT_MAX_HP_DOWN, "MAXIMUM_HP", -0.5),
  HEAL_ACTION,
];

const TRAITS: SkillDefinition["traits"] = {
  priorityAttack: false,
  simultaneousActivationLimited: false,
  exclusiveActivationGroupId: null,
  accuracy: { guaranteedHit: false },
  piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
};

function resolutionOf(
  effectActionDefinitionId: EffectActionDefinitionId,
  target: "ENEMY_ALL" | "SELF",
): SkillDefinition["resolution"] {
  return {
    kind: "IMMEDIATE",
    targetBindings: [
      {
        targetBindingId: createTargetBindingId("TGT_ENEMY"),
        selector: {
          kind: "SELECT",
          side: "ENEMY",
          count: "ALL",
          filters: [],
          order: ["DEFAULT"],
          includeDefeated: false,
        },
      },
    ],
    steps: [
      {
        kind: "ACTION",
        stepCondition: { kind: "TRUE" },
        targetCondition: { kind: "TRUE" },
        target:
          target === "SELF"
            ? { kind: "SELF" }
            : { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_ENEMY") },
        actions: [{ effectActionDefinitionId }],
      },
    ],
  };
}

const ATTACK_SKILL: SkillDefinition = {
  skillDefinitionId: createSkillDefinitionId("SKL_ATTACK"),
  skillType: "AS",
  cost: { resource: "AP", amount: 1 },
  activationCondition: { kind: "TRUE" },
  triggers: [],
  counterUpdates: [],
  resolution: resolutionOf(ACT_ATTACK, "ENEMY_ALL"),
  cooldown: { unit: "ACTION", count: 0 },
  traits: TRAITS,
  metadata: { displayName: "Attack", tags: [] },
};

/** 同じスキル効果処理の中で3回攻撃し、敵を回復してから、もう1回攻撃するAS。 */
const HEALING_ATTACK_SKILL: SkillDefinition = {
  ...ATTACK_SKILL,
  skillDefinitionId: createSkillDefinitionId("SKL_HEALING_ATTACK"),
  resolution: {
    ...resolutionOf(ACT_ATTACK, "ENEMY_ALL"),
    steps: [ACT_ATTACK, ACT_ATTACK, ACT_ATTACK, ACT_HEAL, ACT_ATTACK].flatMap(
      (action) => resolutionOf(action, "ENEMY_ALL").steps,
    ),
  },
};

/** 同じスキル効果処理の中で2回続けて攻撃するAS。1回目のブレイクは処理の終わりまで保留される。 */
const DOUBLE_ATTACK_SKILL: SkillDefinition = {
  ...ATTACK_SKILL,
  skillDefinitionId: createSkillDefinitionId("SKL_DOUBLE_ATTACK"),
  resolution: {
    ...resolutionOf(ACT_ATTACK, "ENEMY_ALL"),
    steps: [
      ...resolutionOf(ACT_ATTACK, "ENEMY_ALL").steps,
      ...resolutionOf(ACT_ATTACK, "ENEMY_ALL").steps,
    ],
  },
};

function passiveSkill(
  id: string,
  eventTypes: readonly BattleDomainEventType[],
  resolution: SkillDefinition["resolution"],
  condition: ConditionDefinition = { kind: "TRUE" },
): SkillDefinition {
  return {
    skillDefinitionId: createSkillDefinitionId(id),
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    activationCondition: { kind: "TRUE" },
    triggers: eventTypes.map((eventType) => ({
      eventType,
      category: "FACT" as const,
      sourceSelector: "ANY" as const,
      targetSelector: "ANY" as const,
      condition,
    })),
    counterUpdates: [],
    resolution,
    cooldown: { unit: "TURN", count: 0 },
    traits: TRAITS,
    metadata: { displayName: id, tags: [] },
  };
}

const STRIKE_AT_TURN_END = passiveSkill(
  "SKL_PS_TURN_END_STRIKE",
  ["TurnCompleted"],
  resolutionOf(ACT_ATTACK, "ENEMY_ALL"),
);
const HEAL_ON_FIRST_TURN = passiveSkill(
  "SKL_PS_FIRST_TURN",
  ["TurnStarted"],
  resolutionOf(ACT_HEAL, "SELF"),
  { kind: "TURN_NUMBER", op: "EQ", value: 1 },
);
const HEAL_ON_REMOVAL: SkillDefinition = {
  ...passiveSkill(
    "SKL_PS_ON_REMOVAL",
    ["EffectExpired", "MarkerRemoved", "CombatStatChanged"],
    resolutionOf(ACT_HEAL, "SELF"),
  ),
  counterUpdates: [
    {
      kind: "INCREMENT",
      counter: createRuntimeCounterId("CNT_REMOVED"),
      scope: "SKILL_RUNTIME",
      trigger: {
        eventType: "EffectExpired",
        category: "FACT",
        sourceSelector: "ANY",
        targetSelector: "ANY",
        condition: { kind: "TRUE" },
      },
      amount: 1,
    },
  ],
};
const HEAL_ON_BATTLE_START = passiveSkill(
  "SKL_PS_OPENING",
  ["BattleStarted"],
  resolutionOf(ACT_HEAL, "SELF"),
);

const HEAL_AT_TURN_END = passiveSkill(
  "SKL_PS_TURN_END_HEAL",
  ["TurnCompleted"],
  resolutionOf(ACT_HEAL, "SELF"),
);
const STRIKE_ON_GRANT = passiveSkill(
  "SKL_PS_ON_GRANT",
  ["EffectApplied"],
  resolutionOf(ACT_ATTACK, "ENEMY_ALL"),
);
const CNT_USED = createRuntimeCounterId("CNT_USED");
/** 「戦闘中1回」のPS。発動した回数を自分のカウンターで数える。 */
const HEAL_ONCE_PER_BATTLE: SkillDefinition = {
  ...passiveSkill("SKL_PS_ONCE", ["TurnStarted"], resolutionOf(ACT_HEAL, "SELF"), {
    kind: "NOT",
    condition: {
      kind: "RUNTIME_COUNTER",
      counter: CNT_USED,
      op: "GTE",
      value: 1,
    },
  }),
  counterUpdates: [
    {
      kind: "INCREMENT",
      counter: CNT_USED,
      scope: "SKILL_RUNTIME",
      trigger: {
        eventType: "PassiveActivated",
        category: "FACT",
        sourceSelector: "SELF",
        targetSelector: "ANY",
        condition: { kind: "TRUE" },
      },
      amount: 1,
    },
  ],
};

function unitDefinition(kind: string, passives: readonly SkillDefinitionId[]): UnitDefinition {
  return {
    unitDefinitionId: createUnitDefinitionId(kind),
    category: "PLAYABLE",
    attribute: "AGGRESSIVE",
    unitType: "PHYSICAL",
    role: "PHYSICAL_ATTACKER",
    positionAptitudes: ["FRONT", "BACK"],
    baseStats: {
      maximumHp: 100,
      attack: 10,
      defense: 10,
      criticalRate: 0,
      criticalDamageBonus: 0.5,
      affinityBonus: 0,
      subAffinityBonus: 0,
      actionSpeed: 10,
      maximumAp: 1,
      maximumPp: 4,
    },
    extraGaugeMaximum: 1000,
    activeSkillDefinitionIds: [],
    passiveSkillDefinitionIds: passives,
    extraSkillDefinitionId: createSkillDefinitionId("SKL_EX_DEFAULT"),
    metadata: {
      displayName: kind,
      characterName: kind,
      characterId: `CHAR_${kind}`,
      affiliations: [],
      tags: [],
    },
  };
}

const PASSIVES: readonly (readonly [string, SkillDefinition])[] = [
  [TURN_END_STRIKER, STRIKE_AT_TURN_END],
  [FIRST_TURN_REACTOR, HEAL_ON_FIRST_TURN],
  [REMOVAL_REACTOR, HEAL_ON_REMOVAL],
  [OPENING_REACTOR, HEAL_ON_BATTLE_START],
  [TURN_END_HEALER, HEAL_AT_TURN_END],
  [GRANT_REACTOR, STRIKE_ON_GRANT],
  [ONCE_PER_BATTLE, HEAL_ONCE_PER_BATTLE],
];

const DEFINITIONS: BattleDefinitions = {
  activeSkillsByUnit: new Map([
    [createUnitDefinitionId(ATTACKER), [ATTACK_SKILL]],
    [createUnitDefinitionId(DOUBLE_ATTACKER), [DOUBLE_ATTACK_SKILL]],
    [createUnitDefinitionId(HEALING_ATTACKER), [HEALING_ATTACK_SKILL]],
  ]),
  exSkillByUnit: new Map(),
  effectActions: new Map(
    EFFECT_ACTIONS.map((action) => [action.effectActionDefinitionId, action] as const),
  ),
  unitDefinitions: new DefaultUnitDefinitionMap(
    PASSIVES.map(
      ([kind, skill]) =>
        [createUnitDefinitionId(kind), unitDefinition(kind, [skill.skillDefinitionId])] as const,
    ),
  ),
  skillDefinitions: new Map(PASSIVES.map(([, skill]) => [skill.skillDefinitionId, skill] as const)),
};

function combined(
  allyFormations: readonly (readonly BattleUnit[])[],
  enemyUnits: readonly BattleUnit[] = [boss()],
  overrides: Partial<CombinedExerciseBattleInput> = {},
): Battle {
  return createCombinedExerciseBattle({
    battleId: createBattleId("B_1"),
    allyFormations,
    enemyUnits,
    bossUnitId: BOSS_ID,
    definitions: DEFINITIONS,
    ...overrides,
  });
}

interface Run {
  /** 演習状態は可変オブジェクトなので、開始前に写しを取っておく。 */
  readonly initial: BattleStateSnapshot;
  readonly recorder: EventRecorder;
  battle: Battle;
}

function start(battle: Battle): Run {
  const recorder = new EventRecorder(battle.battleId);
  return {
    initial: captureBattleState(battle),
    recorder,
    battle: startBattle(battle, new SequenceRandomSource([]), recorder),
  };
}

/** `turnNumber`ターン目の終了まで（途中で戦闘が終わればそこまで）進める。 */
function advanceThrough(run: Run, turnNumber: number): Run {
  while (run.battle.status === "RUNNING" && run.battle.turnState.currentTurn < turnNumber) {
    run.battle = advanceBattle(run.battle, new SequenceRandomSource([]), run.recorder);
  }
  return run;
}

function eventsOf<T extends BattleDomainEventType>(
  run: Run,
  eventType: T,
): readonly Extract<BattleDomainEvent, { eventType: T }>[] {
  return run.recorder
    .getEvents()
    .filter((event): event is Extract<BattleDomainEvent, { eventType: T }> => {
      return event.eventType === eventType;
    });
}

function typesOf(run: Run): readonly BattleDomainEventType[] {
  return run.recorder.getEvents().map((event) => event.eventType);
}

function find(run: Run, id: string): BattleUnit {
  return [...run.battle.allyUnits, ...run.battle.enemyUnits].find(
    (candidate) => candidate.battleUnitId === createBattleUnitId(id),
  )!;
}

function stagesOf(run: Run) {
  const result = run.battle.result;
  if (result === undefined || !isCombinedExerciseBattleResult(result)) {
    throw new Error("the battle did not complete as a combined exercise");
  }
  return result.stages;
}

/** 初期状態へ全差分を適用した結果が、集約の状態と一致する。 */
function expectRestorable(run: Run): void {
  const deltas = run.recorder
    .getEvents()
    .flatMap((event) => (event.stateDelta === undefined ? [] : [event.stateDelta]));
  expect(reduceStateDeltas(run.initial, deltas)).toEqual(captureBattleState(run.battle));
}

function effect(
  id: string,
  sourceUnitId: string | undefined,
  holderUnitId: string,
  definition: Partial<DurationDefinition>,
  action: EffectActionDefinitionId = ACT_ATTACK_DOWN,
): AppliedEffect {
  const full: DurationDefinition = { dispellable: true, linkedEffectGroupId: null, ...definition };
  return {
    effectInstanceId: createEffectInstanceId(id),
    effectActionDefinitionId: action,
    ...(sourceUnitId !== undefined
      ? { sourceUnitId: createBattleUnitId(sourceUnitId) }
      : { sourceSide: "ALLY" as const }),
    targetUnitId: createBattleUnitId(holderUnitId),
    kindKey: effectKindKeyFromDefinitionId(action),
    duplicate: true,
    magnitude: action === ACT_ATTACK_UP ? 0.1 : -0.5,
    categories: [],
    statModStat: action === ACT_MAX_HP_DOWN ? "MAXIMUM_HP" : "ATTACK",
    duration: {
      definition: full,
      ...(full.timeLimit !== undefined ? { timeLimitRemaining: full.timeLimit.count } : {}),
    },
    appliedTurnNumber: 0,
  };
}

function marker(
  id: string,
  sourceUnitId: string | undefined,
  definition: Partial<DurationDefinition>,
): MarkerState {
  const full: DurationDefinition = { dispellable: true, linkedEffectGroupId: null, ...definition };
  const { sourceUnitId: _source, ...base } = testMarker(boss(), `MARKER_${id}`, {
    markerInstanceId: id,
  });
  return {
    ...base,
    ...(sourceUnitId !== undefined
      ? { sourceUnitId: createBattleUnitId(sourceUnitId) }
      : { sourceSide: "ALLY" as const }),
    duration: {
      definition: full,
      ...(full.timeLimit !== undefined ? { timeLimitRemaining: full.timeLimit.count } : {}),
    },
  };
}

const BY_SOURCE_ACTIONS = {
  timeLimit: { unit: "ACTION", count: 99, owner: "EFFECT_SOURCE" },
} as const;
const BY_HOLDER_ACTIONS = {
  timeLimit: { unit: "ACTION", count: 99, owner: "EFFECT_TARGET" },
} as const;
const BY_TURNS = { timeLimit: { unit: "TURN", count: 99, owner: "EFFECT_SOURCE" } } as const;
const UNTIL_SOURCE_FALLS = { removeOnSourceDefeated: true } as const;

/** `BattleStarted`で、味方全体の攻撃力を上げるか、敵全体の攻撃力を下げるメモリー。 */
function openingMemory(id: string, side: "ALLY" | "ENEMY" = "ALLY"): MemoryDefinition {
  return createMemoryDefinition({
    memoryDefinitionId: id,
    triggeredEffects: [
      {
        trigger: {
          eventType: "BattleStarted",
          category: "FACT",
          sourceSelector: "SELF",
          targetSelector: "SELF",
        },
        effectSequence: {
          targetBindings: [
            {
              targetBindingId: "TGT_ALL",
              selector: { kind: "SELECT", side, count: "ALL" },
            },
          ],
          steps: [
            {
              kind: "ACTION",
              target: { kind: "BINDING", targetBindingId: "TGT_ALL" },
              actions: [
                { effectActionDefinitionId: side === "ALLY" ? ACT_ATTACK_UP : ACT_ATTACK_DOWN },
              ],
            },
          ],
        },
      },
    ],
    metadata: { displayName: id },
  });
}

/** 敵1体の攻撃で必ず倒れる味方。 */
function fragile(id: string, spec: UnitSpec = {}): BattleUnit {
  return unit(id, "ALLY", { ...spec, stats: { maximumHp: 1, defense: 0, ...spec.stats } });
}

const strikingBoss = (spec: UnitSpec = {}): BattleUnit =>
  boss({ kind: ATTACKER, ...spec, stats: { attack: 50, actionSpeed: 1, ...spec.stats } });

describe("createCombinedExerciseBattle (R-CEX-01)", () => {
  it("UT-R-CEX-01-001: deploys only the first ally formation and derives the turn limit from the formation count", () => {
    const battle = combined(
      [[unit("ally:1", "ALLY")], [unit("ally:2", "ALLY")]],
      [boss(), unit("enemy:2", "ENEMY")],
    );

    expect(battle.mode).toBe("COMBINED_EXERCISE");
    expect(battle.turnState.turnLimit).toBe(10);
    expect(battle.allyUnits.map((u) => [u.battleUnitId, u.formationNumber])).toEqual([
      ["ally:1", 1],
    ]);
    expect(battle.enemyUnits.map((u) => u.formationNumber)).toEqual([1, 1]);
    expect(battle.formations?.ALLY.reserves.map((reserve) => reserve.formationNumber)).toEqual([2]);
    expect(battle.formations?.ENEMY).toMatchObject({ formationCount: 1, reserves: [] });
    expect(battle.exercise?.isBoss(battle.enemyUnits[0]!)).toBe(true);
    expect(battle.exercise?.isBoss(battle.enemyUnits[1]!)).toBe(false);
  });

  it.each(["TOTAL_WAR", "COMBINED_EXERCISE"])(
    "UT-R-CEX-01-003: the single-formation factory rejects %s, whose invariants only its own factory checks",
    (mode) => {
      expect(() =>
        createBattle(
          createBattleId("battle:1"),
          [unit("ally:1", "ALLY")],
          [boss()],
          createTurnLimit(5),
          DEFINITIONS,
          mode as "NORMAL",
        ),
      ).toThrow(DomainValidationError);
    },
  );

  it("UT-R-CEX-01-002: rejects a battle that breaks the mode's composition rules", () => {
    const ally = (n: number) => [unit(`ally:${n}`, "ALLY")];
    const invalid: readonly (() => Battle)[] = [
      () => combined([]),
      () => combined([ally(1), ally(2), ally(3), ally(4)]),
      () => combined([ally(1)], []),
      () =>
        combined([ally(1)], [boss(), ...[2, 3, 4, 5, 6].map((n) => unit(`enemy:${n}`, "ENEMY"))]),
      () => combined([ally(1)], [boss()], { bossUnitId: createBattleUnitId("ally:1") }),
      () => combined([ally(1), ally(1)]),
      () =>
        combined([ally(1)], [boss()], {
          definitions: {
            ...DEFINITIONS,
            memoriesBySide: { ALLY: [], ENEMY: [openingMemory("MEM_ENEMY")] },
          },
        }),
      () => combined([ally(1)], [boss()], { allyMemories: [[], [openingMemory("MEM_A")]] }),
    ];
    for (const create of invalid) {
      expect(create).toThrow(DomainValidationError);
    }
  });
});

describe("advanceBattle (COMBINED_EXERCISE)", () => {
  it("UT-R-CEX-04-007: a formation withdraws after its fifth turn and the next one deploys before turn 6 starts", () => {
    const run = start(combined([[unit("ally:1", "ALLY")], [unit("ally:2", "ALLY")]]));

    advanceThrough(run, 5);
    expect(run.battle.status).toBe("RUNNING");
    expect(run.battle.allyUnits.map((u) => u.battleUnitId)).toEqual(["ally:1"]);
    expect(isWithdrawn(find(run, "ally:1"))).toBe(true);
    expect(captureBattleState(run.battle).units[createBattleUnitId("ally:1")]).toMatchObject({
      hp: 100,
      combatStatus: "WITHDRAWN",
    });
    expect(eventsOf(run, "FormationEnded").map((event) => event.payload)).toEqual([
      {
        formationNumber: 1,
        endReason: "TURN_LIMIT_REACHED",
        startTurn: 1,
        endTurn: 5,
        score: 0,
        withdrawnUnitIds: ["ally:1"],
      },
    ]);

    advanceThrough(run, 6);
    const order = run.recorder
      .getEvents()
      .filter((event) =>
        ["TurnCompleted", "FormationEnded", "FormationDeployed", "TurnStarted"].includes(
          event.eventType,
        ),
      )
      .slice(-5, -1)
      .map((event) => [event.eventType, event.turnNumber]);
    expect(order).toEqual([
      ["TurnCompleted", 5],
      ["FormationEnded", 5],
      ["FormationDeployed", 6],
      ["TurnStarted", 6],
    ]);
    expect(run.battle.allyUnits.map((u) => u.battleUnitId)).toEqual(["ally:1", "ally:2"]);
    // 撤退は戦闘不能ではなく、撃破された編成にも数えない。
    expect(typesOf(run)).not.toContain("UnitDefeated");
    expect(typesOf(run)).not.toContain("FormationDefeated");
    expect(run.battle.formations?.ALLY.defeatedCount).toBe(0);
    expectRestorable(run);
  });

  it("UT-R-CEX-04-008: a wipe on turn 3 cuts the action phase, still runs TURN_ENDING, and deploys the next formation on turn 4", () => {
    const run = start(
      combined(
        [[fragile("ally:1", { overrides: { currentPp: 0 } })], [unit("ally:2", "ALLY")]],
        [
          // CTが明ける3ターン目に初めて攻撃する。
          strikingBoss({
            overrides: {
              cooldowns: {
                [ATTACK_SKILL.skillDefinitionId]: { unit: "TURN", remaining: 2 },
              },
            },
          }),
          // ボスより遅く、全滅後には行動できない取り巻き。
          unit("enemy:slow", "ENEMY", { stats: { actionSpeed: 0.5 } }),
        ],
      ),
    );

    advanceThrough(run, 3);
    const turn3 = run.recorder.getEvents().filter((event) => event.turnNumber === 3);
    expect(turn3.map((event) => event.eventType)).toEqual(
      expect.arrayContaining(["FormationDefeated", "TurnCompleting", "TurnCompleted"]),
    );
    expect(
      turn3.filter(
        (event) => event.eventType === "ActionStarted" && event.sourceUnitId === "enemy:slow",
      ),
    ).toEqual([]);
    expect(eventsOf(run, "FormationEnded").map((event) => event.payload)).toEqual([
      {
        formationNumber: 1,
        endReason: "DEFEATED",
        startTurn: 1,
        endTurn: 3,
        score: 0,
        withdrawnUnitIds: [],
      },
    ]);
    expect(isWithdrawn(find(run, "ally:1"))).toBe(false);

    advanceThrough(run, 4);
    expect(eventsOf(run, "FormationDeployed").map((event) => event.payload.turnNumber)).toEqual([
      4,
    ]);
    expect(run.battle.formations?.ALLY).toMatchObject({
      activeFormationNumber: 2,
      defeatedCount: 1,
    });
    expectRestorable(run);
  });

  it("UT-R-CEX-04-009: a formation wiped on its fifth turn ends as DEFEATED, even by a TurnCompleted reaction", () => {
    const run = start(
      combined(
        [
          [unit("ally:1", "ALLY", { stats: { maximumHp: 45, defense: 0 } })],
          [unit("ally:2", "ALLY")],
        ],
        // ターン終了のPSで毎ターン10ずつ減らし、ちょうど5ターン目の終了で倒す。
        [boss({ kind: TURN_END_STRIKER, stats: { attack: 10 } })],
      ),
    );

    advanceThrough(run, 5);
    expect(eventsOf(run, "FormationDefeated").map((event) => event.turnNumber)).toEqual([5]);
    expect(eventsOf(run, "FormationEnded")[0]!.payload).toMatchObject({
      endReason: "DEFEATED",
      endTurn: 5,
      withdrawnUnitIds: [],
    });
    advanceThrough(run, 6);
    expect(eventsOf(run, "FormationDeployed")).toHaveLength(1);
    expectRestorable(run);
  });

  it("UT-R-CEX-04-010: the enemy side keeps its state across the change of formation, and escorts stay defeated", () => {
    const counters = {
      [HEAL_ON_FIRST_TURN.skillDefinitionId]: {
        [createRuntimeCounterId("CNT_ONCE")]: { value: 1, carry: 0 },
      },
    };
    const carried = marker("M_OWN", BOSS_ID, {});
    const run = start(
      combined(
        [[unit("ally:1", "ALLY")], [unit("ally:2", "ALLY")]],
        [
          boss({
            overrides: {
              currentHp: 500,
              currentExtraGauge: 7,
              markers: markerHoldingsOf([carried]),
              skillCounters: counters,
              cooldowns: {
                [ATTACK_SKILL.skillDefinitionId]: { unit: "ACTION", remaining: 99 },
              },
            },
          }),
          unit("enemy:dead", "ENEMY", {
            overrides: { currentHp: 0 },
          }),
        ],
      ),
    );

    advanceThrough(run, 5);
    const beforeDeployment = run.battle.enemyUnits;
    expect(find(run, BOSS_ID)).toMatchObject({ currentHp: 500, skillCounters: counters });
    expect(find(run, BOSS_ID).markers.grants).toEqual([carried]);

    const deployment = advanceThrough(run, 6);
    const carriedOver = (units: readonly BattleUnit[]) =>
      units.map((u) => [u.currentHp, u.skillCounters, u.markers.grants, u.combatStats]);
    expect(carriedOver(deployment.battle.enemyUnits)).toEqual(carriedOver(beforeDeployment));
    expect(find(run, "enemy:dead").currentHp).toBe(0);
    expect(typesOf(run)).not.toContain("UnitRevived");
  });

  it("UT-R-CEX-04-011: enemies ignore a withdrawn unit standing on the same cell as the new formation", () => {
    const run = start(
      combined(
        [[unit("ally:1", "ALLY", { stats: { maximumHp: 1000 } })], [fragile("ally:2")]],
        [strikingBoss()],
      ),
    );
    advanceThrough(run, 5);
    const hpAtWithdrawal = find(run, "ally:1").currentHp;
    expect(hpAtWithdrawal).toBeLessThan(1000);

    advanceThrough(run, 6);
    const hits = eventsOf(run, "DamageApplied").filter((event) => event.turnNumber === 6);
    expect(hits.map((event) => event.payload.targetUnitId)).toEqual(["ally:2"]);
    expect(find(run, "ally:1").currentHp).toBe(hpAtWithdrawal);
    // 撤退したユニットが残っていても、出撃中の編成の全滅で戦闘が終わる。
    expect(run.battle.result).toMatchObject({
      completionReason: "ALLY_DEFEATED",
      completedTurn: 6,
    });
    expectRestorable(run);
  });

  it("UT-R-CEX-04-012: a withdrawn unit keeps the state it had when its formation ended", () => {
    const run = start(
      combined([
        [
          unit("ally:1", "ALLY", {
            overrides: {
              appliedEffects: [
                effect("E_TURN", "ally:1", "ally:1", { timeLimit: { unit: "TURN", count: 9 } }),
              ],
              cooldowns: {
                [ATTACK_SKILL.skillDefinitionId]: { unit: "TURN", remaining: 9 },
              },
            },
          }),
        ],
        [unit("ally:2", "ALLY")],
      ]),
    );
    advanceThrough(run, 5);
    const atWithdrawal = find(run, "ally:1");
    expect(atWithdrawal.appliedEffects[0]!.duration.timeLimitRemaining).toBe(4);

    advanceThrough(run, 8);
    expect(find(run, "ally:1")).toEqual(atWithdrawal);
    expectRestorable(run);
  });

  it("UT-R-CEX-04-013: deploying a formation does not replay the enemy's battle-start passive", () => {
    const run = start(
      combined(
        [[unit("ally:1", "ALLY")], [unit("ally:2", "ALLY")]],
        [boss({ kind: OPENING_REACTOR })],
      ),
    );
    // 戦闘開始時はPPが0のため、開始前に1だけ持たせて発動の有無を観測する。
    expect(eventsOf(advanceThrough(run, 7), "PassiveActivated")).toEqual([]);

    const primed = start(
      combined(
        [[unit("ally:1", "ALLY")], [unit("ally:2", "ALLY")]],
        [boss({ kind: OPENING_REACTOR, overrides: { currentPp: 4 } })],
      ),
    );
    advanceThrough(primed, 7);
    expect(eventsOf(primed, "PassiveActivated").map((event) => event.turnNumber)).toEqual([0]);
  });

  it("UT-R-CEX-04-014 [R-TWR-05]: each formation's opening memory resolves once, when that formation enters the battle", () => {
    const run = start(
      combined([[unit("ally:1", "ALLY")], [unit("ally:2", "ALLY")]], [boss()], {
        allyMemories: [[openingMemory("MEM_FIRST")], [openingMemory("MEM_SECOND")]],
      }),
    );
    advanceThrough(run, 10);
    expect(
      eventsOf(run, "MemoryTriggered").map((event) => [
        event.payload.memoryDefinitionId,
        event.turnNumber,
      ]),
    ).toEqual([
      ["MEM_FIRST", 0],
      ["MEM_SECOND", 6],
    ]);
    expect(find(run, "ally:1").appliedEffects).toHaveLength(1);
    expect(find(run, "ally:2").appliedEffects).toHaveLength(1);
    expectRestorable(run);
  });

  it("UT-R-CEX-04-015: a formation wiped inside its own deployment scope still goes through TURN_STARTING, but takes no action", () => {
    const run = start(
      combined(
        [[unit("ally:1", "ALLY")], [fragile("ally:2")]],
        [boss({ kind: GRANT_REACTOR, stats: { attack: 50 } })],
        { allyMemories: [[], [openingMemory("MEM_SECOND")]] },
      ),
    );
    advanceThrough(run, 6);

    const turn6 = run.recorder.getEvents().filter((event) => event.turnNumber === 6);
    const order = turn6
      .map((event) => event.eventType)
      .filter((type) =>
        [
          "FormationDeployed",
          "FormationDefeated",
          "TurnStarted",
          "ActionQueueCreated",
          "TurnCompleted",
          "BattleCompleted",
        ].includes(type),
      );
    expect(order).toEqual([
      "FormationDeployed",
      "FormationDefeated",
      "TurnStarted",
      "TurnCompleted",
      "BattleCompleted",
    ]);
    expect(stagesOf(run).at(-1)).toMatchObject({ startTurn: 6, endTurn: 6, endReason: "DEFEATED" });
    expectRestorable(run);
  });

  it("UT-R-CEX-04-016: a once-per-battle enemy passive stays used after the change of formation", () => {
    const run = start(
      combined(
        [[unit("ally:1", "ALLY")], [unit("ally:2", "ALLY")]],
        [boss({ kind: ONCE_PER_BATTLE })],
      ),
    );
    advanceThrough(run, 10);
    expect(eventsOf(run, "PassiveActivated").map((event) => event.turnNumber)).toEqual([1]);
  });

  it("UT-R-CEX-03-002: a 'turn 1' condition of an enemy skill holds on the first turn of every formation", () => {
    const run = start(
      combined(
        [[unit("ally:1", "ALLY")], [unit("ally:2", "ALLY")]],
        [boss({ kind: FIRST_TURN_REACTOR })],
      ),
    );
    advanceThrough(run, 10);
    expect(eventsOf(run, "PassiveActivated").map((event) => event.turnNumber)).toEqual([1, 6]);
  });
});

describe("effects removed when a formation ends (R-CEX-05)", () => {
  /** 味方が付けた効果・Markerと、それ以外が付けたものを一通り持つボス。攻撃力は−50%が重なっている。 */
  function burdenedBoss(spec: UnitSpec = {}): BattleUnit {
    const group = (role: "PARENT" | "CHILD") => ({
      linkedEffectGroupId: "GROUP_1",
      linkedEffectGroupRole: role,
    });
    return boss({
      ...spec,
      stats: { attack: 1000 },
      overrides: {
        appliedEffects: [
          effect("E_SOURCE_ACTIONS", "ally:1", BOSS_ID, {
            ...BY_SOURCE_ACTIONS,
            dispellable: false,
          }),
          effect("E_CHILD", BOSS_ID, BOSS_ID, group("CHILD")),
          effect("E_TURNS", "ally:1", BOSS_ID, BY_TURNS),
          effect("E_HOLDER_ACTIONS", "ally:1", BOSS_ID, BY_HOLDER_ACTIONS),
          effect("E_UNLIMITED", "ally:1", BOSS_ID, {}),
          effect("E_MEMORY", undefined, BOSS_ID, { dispellable: false }),
          effect("E_ENEMY", BOSS_ID, BOSS_ID, BY_SOURCE_ACTIONS),
        ],
        markers: markerHoldingsOf([
          marker("M_PARENT", "ally:dead", {
            ...UNTIL_SOURCE_FALLS,
            dispellable: false,
            ...group("PARENT"),
          }),
          marker("M_TURNS", "ally:1", BY_TURNS),
          marker("M_MEMORY", undefined, { dispellable: false }),
        ]),
      },
    });
  }

  const DEAD: UnitSpec = {
    position: { column: "LEFT", row: "BACK" },
    overrides: { currentHp: 0 },
  };
  const REMAINING = ["E_TURNS", "E_HOLDER_ACTIONS", "E_UNLIMITED", "E_ENEMY"];

  function expectRemovals(run: Run): void {
    const [ended] = eventsOf(run, "FormationEnded");
    const expired = eventsOf(run, "EffectExpired");
    expect(expired.map((event) => [event.payload.effectInstanceId, event.payload.reason])).toEqual([
      ["E_CHILD", "LINKED_GROUP_CASCADE"],
      ["E_SOURCE_ACTIONS", "SOURCE_FORMATION_ENDED"],
      ["E_MEMORY", "SOURCE_FORMATION_ENDED"],
    ]);
    const removed = eventsOf(run, "MarkerRemoved");
    expect(removed.map((event) => [event.payload.markerInstanceId, event.payload.reason])).toEqual([
      ["M_MEMORY", "SOURCE_FORMATION_ENDED"],
      ["M_PARENT", "SOURCE_FORMATION_ENDED"],
    ]);
    for (const event of [...expired, ...removed]) {
      expect(event.rootEventId).toBe(ended!.eventId);
      expect(event.resolutionScopeId).toBe(ended!.resolutionScopeId);
    }
    const holder = find(run, BOSS_ID);
    expect(holder.appliedEffects.map((held) => held.effectInstanceId)).toEqual(REMAINING);
    expect(holder.markers.grants.map((held) => held.markerInstanceId)).toEqual(["M_TURNS"]);
  }

  it("UT-R-CEX-05-001: withdrawing removes only what counts on the source's actions, falls with the source or came from the formation's memories, dispellable or not", () => {
    const run = start(
      combined(
        [[unit("ally:1", "ALLY"), unit("ally:dead", "ALLY", DEAD)], [unit("ally:2", "ALLY")]],
        [burdenedBoss()],
      ),
    );
    advanceThrough(run, 5);

    expectRemovals(run);
    // 解除で変わった能力値は、同じ終了処理の中で再計算される。
    const changed = eventsOf(run, "CombatStatChanged");
    expect(changed.length).toBeGreaterThan(0);
    expect(new Set(changed.map((event) => event.rootEventId))).toEqual(
      new Set([eventsOf(run, "FormationEnded")[0]!.eventId]),
    );
  });

  it("UT-R-CEX-05-002: a wipe removes the same effects as a withdrawal", () => {
    const run = start(
      combined(
        [[fragile("ally:1"), unit("ally:dead", "ALLY", DEAD)], [unit("ally:2", "ALLY")]],
        [burdenedBoss(), unit("enemy:2", "ENEMY", { kind: ATTACKER, stats: { attack: 50 } })],
      ),
    );
    advanceThrough(run, 1);

    // `ally:1`が倒れても、付与者の行動で数える効果は編成が終わるまで残る。
    expect(eventsOf(run, "FormationEnded")[0]!.payload.endReason).toBe("DEFEATED");
    expectRemovals(run);
  });

  it("UT-R-CEX-05-003: neither enemy passives nor counters react to the removals", () => {
    const run = start(
      combined(
        [[unit("ally:1", "ALLY"), unit("ally:dead", "ALLY", DEAD)], [unit("ally:2", "ALLY")]],
        [burdenedBoss({ kind: REMOVAL_REACTOR })],
      ),
    );
    advanceThrough(run, 6);

    expectRemovals(run);
    expect(typesOf(run)).not.toContain("PassiveActivated");
    expect(typesOf(run)).not.toContain("RuntimeCounterChanged");
  });

  it("UT-R-CEX-05-004: the HP kept in proportion when a maximum-HP debuff is lifted does not lower the score", () => {
    const debuffed = boss({ stats: { maximumHp: 1000 } });
    const run = start(
      combined(
        [[unit("ally:1", "ALLY", { kind: ATTACKER })], [unit("ally:2", "ALLY")]],
        [
          {
            ...debuffed,
            combatStats: { ...debuffed.combatStats, maximumHp: 500 },
            currentHp: 500,
            appliedEffects: [
              effect("E_MAX_HP", "ally:1", BOSS_ID, BY_SOURCE_ACTIONS, ACT_MAX_HP_DOWN),
            ],
          },
        ],
      ),
    );
    advanceThrough(run, 5);

    // 攻撃力20で5回。HPは400/500から、割合を保って800/1000になる。
    expect(run.battle.exercise?.totalScore).toBe(100);
    expect(find(run, BOSS_ID).currentHp).toBe(800);
    expect(typesOf(run)).not.toContain("ExerciseScoreDeducted");
    expectRestorable(run);
  });
});

describe("memory debuffs across formations (R-CEX-05)", () => {
  const debuffing = (id: string) => [openingMemory(id, "ENEMY")];
  /** 各ターンの終わりの、敵の攻撃力とメモリーのデバフの件数。 */
  function observe(run: Run, turns: readonly number[]) {
    return turns.map((turn) => {
      advanceThrough(run, turn);
      return run.battle.enemyUnits.map((enemy) => [
        enemy.combatStats.attack,
        enemy.appliedEffects.length,
      ]);
    });
  }

  it("UT-R-CEX-05-005: three formations with the same debuffing memory never stack it on the enemies", () => {
    const run = start(
      combined(
        [[unit("ally:1", "ALLY")], [unit("ally:2", "ALLY")], [unit("ally:3", "ALLY")]],
        [boss({ stats: { attack: 1000 } })],
        { allyMemories: [debuffing("MEM_1"), debuffing("MEM_2"), debuffing("MEM_3")] },
      ),
    );
    expect(observe(run, [1, 6, 11])).toEqual([[[500, 1]], [[500, 1]], [[500, 1]]]);
    expectRestorable(run);
  });

  it("UT-R-CEX-05-006: the next formation fights without the debuff of the previous formation's memory, whether that one withdrew or was wiped", () => {
    const withdrawn = start(
      combined(
        [[unit("ally:1", "ALLY")], [unit("ally:2", "ALLY")]],
        [boss({ stats: { attack: 1000 } })],
        { allyMemories: [debuffing("MEM_1"), []] },
      ),
    );
    expect(observe(withdrawn, [4, 6])).toEqual([[[500, 1]], [[1000, 0]]]);
    expectRestorable(withdrawn);

    const wiped = start(
      combined(
        [[fragile("ally:1")], [unit("ally:2", "ALLY", { stats: { defense: 9999 } })]],
        [strikingBoss({ stats: { attack: 1000 } })],
        { allyMemories: [debuffing("MEM_1"), []] },
      ),
    );
    expect(observe(wiped, [2])).toEqual([[[1000, 0]]]);
    expect(eventsOf(wiped, "FormationEnded")[0]!.payload.endReason).toBe("DEFEATED");
    expectRestorable(wiped);
  });

  it("UT-R-CEX-05-007: the last formation's memory debuffs stay, since no end-of-formation processing runs for it", () => {
    const run = start(
      combined([[unit("ally:1", "ALLY")]], [boss({ stats: { attack: 1000 } })], {
        allyMemories: [debuffing("MEM_1")],
      }),
    );
    expect(observe(run, [99])).toEqual([[[500, 1]]]);
    expect(eventsOf(run, "EffectExpired")).toEqual([]);
  });
});

describe("completion of a combined exercise (R-CEX-07)", () => {
  it("UT-R-CEX-07-001: a single formation runs five turns and ends without FormationEnded", () => {
    const run = start(combined([[unit("ally:1", "ALLY", { kind: ATTACKER })]]));
    advanceThrough(run, 99);

    expect(typesOf(run)).not.toContain("FormationEnded");
    expect(isWithdrawn(find(run, "ally:1"))).toBe(false);
    expect(run.battle.result).toEqual({
      completionReason: "TURN_LIMIT_REACHED",
      completedTurn: 5,
      totalScore: 100,
      breakCount: 0,
      stages: [
        {
          formationNumber: 1,
          startTurn: 1,
          endTurn: 5,
          endReason: "TURN_LIMIT_REACHED",
          score: 100,
          breakCount: 0,
        },
      ],
    });
    expectRestorable(run);
  });

  it("UT-R-CEX-07-002: a mid-turn wipe of the last formation still runs TURN_ENDING before the battle completes", () => {
    const run = start(combined([[fragile("ally:1")]], [strikingBoss()]));
    advanceThrough(run, 99);

    const turn1 = typesOf(run);
    const positions = (
      ["FormationDefeated", "TurnCompleting", "TurnCompleted", "BattleCompleted"] as const
    ).map((type) => turn1.indexOf(type));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(run.battle.result).toMatchObject({
      completionReason: "ALLY_DEFEATED",
      completedTurn: 1,
      stages: [{ formationNumber: 1, endReason: "DEFEATED", startTurn: 1, endTurn: 1 }],
    });
    expectRestorable(run);
  });

  it("UT-R-CEX-07-003: three formations fight fifteen turns, and the stage totals add up to the battle's", () => {
    const formation = (n: number, attack: number) => [
      unit(`ally:${n}`, "ALLY", { kind: ATTACKER, stats: { attack } }),
    ];
    const run = start(
      combined(
        [formation(1, 60), formation(2, 100), formation(3, 10)],
        [boss({ stats: { maximumHp: 250 } })],
      ),
    );
    advanceThrough(run, 99);

    const stages = stagesOf(run);
    expect(stages.map((stage) => [stage.startTurn, stage.endTurn, stage.score])).toEqual([
      [1, 5, 300],
      [6, 10, 500],
      [11, 15, 50],
    ]);
    const result = run.battle.result;
    expect(result).toMatchObject({
      completionReason: "TURN_LIMIT_REACHED",
      completedTurn: 15,
      totalScore: 850,
    });
    expect(stages.reduce((sum, stage) => sum + stage.breakCount, 0)).toBe(
      run.battle.exercise?.breakCount,
    );
    expect(run.battle.exercise?.breakCount).toBeGreaterThan(0);
    expectRestorable(run);
  });

  it("UT-R-CEX-07-004: the battle continues after every escort is defeated", () => {
    const run = start(
      combined(
        [[unit("ally:1", "ALLY", { kind: ATTACKER })]],
        [boss(), unit("enemy:2", "ENEMY", { stats: { maximumHp: 1, defense: 0 } })],
      ),
    );
    advanceThrough(run, 1);

    expect(eventsOf(run, "UnitDefeated").map((event) => event.payload.unitId)).toEqual(["enemy:2"]);
    expect(run.battle.status).toBe("RUNNING");
  });

  it("UT-R-CEX-07-005: a break records the deployed formation and the damage beyond the boss's remaining HP", () => {
    const run = start(
      combined(
        [
          [unit("ally:1", "ALLY")],
          [unit("ally:2", "ALLY", { kind: ATTACKER, stats: { attack: 90 } })],
        ],
        [boss({ stats: { maximumHp: 50 } })],
      ),
    );
    advanceThrough(run, 6);

    expect(eventsOf(run, "UnitBroken").map((event) => event.payload)).toEqual([
      expect.objectContaining({ breakNumber: 1, formationNumber: 2, overkillDamage: 40 }),
    ]);
  });

  it("UT-R-CEX-07-006: damage added while the break is on hold counts as overkill", () => {
    const run = start(
      combined(
        [[unit("ally:1", "ALLY", { kind: DOUBLE_ATTACKER, stats: { attack: 40 } })]],
        [boss({ stats: { maximumHp: 50 } })],
      ),
    );
    advanceThrough(run, 1);
    // 40でHP10、続く40で0になり30超過する。
    expect(eventsOf(run, "UnitBroken").map((event) => event.payload.overkillDamage)).toEqual([30]);

    const held = start(
      combined(
        [[unit("ally:1", "ALLY", { kind: DOUBLE_ATTACKER, stats: { attack: 60 } })]],
        [boss({ stats: { maximumHp: 50 } })],
      ),
    );
    advanceThrough(held, 1);
    // 1撃目で10超過し、保留中の2撃目は60すべてが加わる。
    expect(eventsOf(held, "UnitBroken").map((event) => event.payload.overkillDamage)).toEqual([70]);
  });

  it.each([
    // 3撃目で10超過 → 30回復 → 20（HPは10残る）
    { attack: 20, expected: 10 + 20 },
    // 1撃目で10超過 → 60・60 → 30回復 → 60（HPは再び0になる）
    { attack: 60, expected: 10 + 60 + 60 + 60 },
  ])(
    "UT-R-CEX-07-010: all damage on hold counts as overkill even after the boss is healed (attack $attack)",
    ({ attack, expected }) => {
      const run = start(
        combined(
          [[unit("ally:1", "ALLY", { kind: HEALING_ATTACKER, stats: { attack } })]],
          [boss({ stats: { maximumHp: 50 } })],
        ),
      );
      advanceThrough(run, 1);
      expect(eventsOf(run, "UnitBroken").map((event) => event.payload.overkillDamage)).toEqual([
        expected,
      ]);
    },
  );

  it("UT-R-CEX-07-007: the score changed by turn-end passives after the last wipe still belongs to that formation", () => {
    const run = start(
      combined(
        [[unit("ally:1", "ALLY", { kind: ATTACKER, stats: { maximumHp: 1, defense: 0 } })]],
        [
          boss({ kind: TURN_END_HEALER }),
          unit("enemy:2", "ENEMY", { kind: ATTACKER, stats: { attack: 50, actionSpeed: 1 } }),
        ],
      ),
    );
    advanceThrough(run, 99);

    // 20与えてから全滅し、ターン終了時の回復で20すべてを失う。
    const deducted = eventsOf(run, "ExerciseScoreDeducted");
    expect(deducted.map((event) => event.payload.amount)).toEqual([20]);
    expect(deducted[0]!.sequence).toBeGreaterThan(eventsOf(run, "FormationDefeated")[0]!.sequence);
    expect(run.battle.result).toMatchObject({ totalScore: 0, stages: [{ score: 0 }] });
  });

  it("UT-R-CEX-07-008: a break by a turn-end passive on the fifth turn is counted for the formation that is about to withdraw", () => {
    const run = start(
      combined(
        [
          [unit("ally:1", "ALLY", { kind: TURN_END_STRIKER, stats: { attack: 21 } })],
          [unit("ally:2", "ALLY")],
        ],
        [boss({ stats: { maximumHp: 100 } })],
      ),
    );
    advanceThrough(run, 99);

    expect(
      eventsOf(run, "UnitBroken").map((event) => [event.turnNumber, event.payload.formationNumber]),
    ).toEqual([[5, 1]]);
    expect(stagesOf(run).map((stage) => [stage.score, stage.breakCount])).toEqual([
      [105, 1],
      [0, 0],
    ]);
    expectRestorable(run);
  });

  it("UT-R-CEX-06-011: a formation the boss out-heals ends with a negative score, and the totals still agree", () => {
    const run = start(
      combined(
        [[unit("ally:1", "ALLY", { kind: ATTACKER })], [unit("ally:2", "ALLY")]],
        [boss({ kind: FIRST_TURN_REACTOR })],
      ),
    );
    advanceThrough(run, 99);

    // 1編成目は満タンのボスへ100。2編成目の1ターン目にボスが30回復する。
    expect(stagesOf(run).map((stage) => stage.score)).toEqual([100, -30]);
    expect(run.battle.exercise?.totalScore).toBe(70);
    expectRestorable(run);
  });
});

const participantArb = (kinds: readonly string[], maximumHp: fc.Arbitrary<number>) =>
  fc.record({
    kind: fc.constantFrom(...kinds),
    maximumHp,
    attack: fc.integer({ min: 1, max: 300 }),
    defense: fc.integer({ min: 0, max: 100 }),
    actionSpeed: fc.integer({ min: 1, max: 20 }),
  });

/** 配置が重複しない1～5体の編成。 */
const formationArb = <T>(participant: fc.Arbitrary<T>) =>
  fc.uniqueArray(fc.tuple(positionArb, participant), {
    minLength: 1,
    maxLength: 5,
    selector: ([position]) => `${position.column}:${position.row}`,
  });

const allyFormationArb = formationArb(
  participantArb(
    [WAITER, ATTACKER, DOUBLE_ATTACKER, HEALING_ATTACKER, TURN_END_STRIKER],
    fc.integer({ min: 1, max: 1_000 }),
  ),
);
const enemyFormationArb = formationArb(
  participantArb(
    [WAITER, ATTACKER, FIRST_TURN_REACTOR, REMOVAL_REACTOR, TURN_END_HEALER],
    fc.integer({ min: 1, max: 500 }),
  ),
);
/**
 * 1編成目の先頭のユニットかメモリー（付与者なし）が敵へ付けたデバフ。編成の終了で解除されるものと
 * 残るものを混ぜる。
 */
const debuffArb = fc.record({
  sourceUnitId: fc.constantFrom("ally:1", undefined),
  duration: fc.constantFrom(BY_SOURCE_ACTIONS, BY_HOLDER_ACTIONS, BY_TURNS, UNTIL_SOURCE_FALLS),
});

describe("combined exercise state restoration properties (R-CEX-04～07)", () => {
  it("PROP-CEX-07-001 [R-CEX-04, R-CEX-05, R-CEX-06, R-CEX-07]: for any combined exercise, initialState + every recorded delta restores the final state, the enemies stay the same units, and the stage scores and breaks add up to the totals", () => {
    const seen = { withdrawn: 0, defeated: 0, removed: 0, broken: 0, deployed: 0 };
    fc.assert(
      fc.property(
        fc.array(allyFormationArb, { minLength: 1, maxLength: 3 }),
        enemyFormationArb,
        fc.array(debuffArb, { maxLength: 4 }),
        (allySpecs, enemySpecs, debuffs) => {
          let serial = 0;
          const allies = allySpecs.map((formation) =>
            formation.map(([position, { kind, ...stats }]) =>
              unit(`ally:${(serial += 1).toString()}`, "ALLY", {
                kind,
                position,
                // 会心率0で会心判定の乱数を消費させない（乱数列を与えずに完走させるため）。
                stats: { ...stats, criticalRate: 0 },
              }),
            ),
          );
          const enemies = enemySpecs.map(([position, { kind, ...stats }], index) => {
            const id = index === 0 ? BOSS_ID : createBattleUnitId(`enemy:${index.toString()}`);
            return unit(id, "ENEMY", {
              kind,
              position,
              stats: { ...stats, criticalRate: 0 },
              overrides: {
                appliedEffects: debuffs.map(({ sourceUnitId, duration }, n) =>
                  effect(`E_${index.toString()}_${n.toString()}`, sourceUnitId, id, duration),
                ),
              },
            });
          });
          const run = advanceThrough(start(combined(allies, enemies)), 99);

          expect(run.battle.status).toBe("COMPLETED");
          expectRestorable(run);
          expect(run.battle.enemyUnits.map((enemy) => enemy.battleUnitId)).toEqual(
            enemies.map((enemy) => enemy.battleUnitId),
          );
          const stages = stagesOf(run);
          const total = (pick: (stage: (typeof stages)[number]) => number): number =>
            stages.reduce((sum, stage) => sum + pick(stage), 0);
          expect(total((stage) => stage.score)).toBe(run.battle.exercise?.totalScore);
          expect(total((stage) => stage.breakCount)).toBe(run.battle.exercise?.breakCount);

          for (const { payload } of eventsOf(run, "FormationEnded")) {
            seen[payload.endReason === "TURN_LIMIT_REACHED" ? "withdrawn" : "defeated"] += 1;
          }
          seen.removed += eventsOf(run, "EffectExpired").filter(
            ({ payload }) => payload.reason === "SOURCE_FORMATION_ENDED",
          ).length;
          seen.broken += eventsOf(run, "UnitBroken").length;
          seen.deployed += eventsOf(run, "FormationDeployed").length;
        },
      ),
      { ...PROPERTY_ASSERT_CONFIG, numRuns: 100 },
    );
    // 生成した戦闘が、復元で確かめたい経路をすべて通っていること。
    for (const [path, count] of Object.entries(seen)) {
      expect(count, path).toBeGreaterThan(0);
    }
    // 100通りの戦闘を最後まで進めるため、カバレッジ計測中の遅いCIでは既定の5秒を超える。
  }, 30_000);
});
