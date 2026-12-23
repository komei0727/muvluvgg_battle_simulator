import { markerHoldingsOf } from "../model/marker-holdings.js";
import { describe, expect, it } from "vitest";
import { advanceBattle, createBattle, startBattle, type Battle } from "./battle.js";
import { captureBattleState } from "./battle-state-snapshot.js";
import { reduceStateDeltas } from "../events/state-delta-reducer.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import {
  CONTINUOUS_DAMAGE_SOURCE_ATTACK_KEY,
  effectKindKeyFromDefinitionId,
  type AppliedEffect,
  type EffectDurationState,
} from "../model/applied-effect.js";
import type { MarkerState } from "../model/marker-state.js";
import { createTurnLimit } from "../model/turn-limit.js";
import { createHitPoint } from "../model/resource-gauge.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import type { CombatStats } from "../model/starting-combat-stats.js";
import { EventRecorder } from "../events/event-recorder.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import { createEffectInstanceId, createMarkerInstanceId } from "../../shared/event-ids.js";
import {
  createEffectActionDefinitionId,
  createMarkerId,
  createSkillDefinitionId,
  createTargetBindingId,
  createUnitDefinitionId,
  type EffectActionDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";
import type { DurationDefinition } from "../../catalog/definitions/duration-definition.js";
import type {
  SkillDefinition,
  SkillResolutionDefinition,
} from "../../catalog/definitions/skill-definition.js";
import type { StatKind } from "../../catalog/definitions/catalog-enums.js";
import type { Side } from "../../shared/side.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";
import { DefaultUnitDefinitionMap } from "../../../testing/fixtures/default-unit-definition-map.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";

const ENEMY = createBattleUnitId("enemy:1");
const ALLY = createBattleUnitId("ally:1");
const GROUP = "GROUP_CARRIER";

const DURABLE = createEffectActionDefinitionId("ACT_DURABLE");
const EXPIRING = createEffectActionDefinitionId("ACT_EXPIRING");
const CARRIER = createEffectActionDefinitionId("ACT_CARRIER");
const CONTINUOUS_DAMAGE = createEffectActionDefinitionId("ACT_CONTINUOUS_DAMAGE");
const DAMAGE = createEffectActionDefinitionId("ACT_DAMAGE");
const REACTION = createEffectActionDefinitionId("ACT_REACTION");
const REMOVE = createEffectActionDefinitionId("ACT_REMOVE");

/** 原基準値。1回目のブレイクで攻撃力は120、最大HPは1200になる。 */
const ORIGINAL: CombatStats = {
  maximumHp: 1000,
  attack: 100,
  defense: 100,
  criticalRate: 0,
  actionSpeed: 10,
  criticalDamageBonus: 0.5,
  affinityBonus: 0,
  subAffinityBonus: 0,
};
const ENHANCED: CombatStats = { ...ORIGINAL, maximumHp: 1200, attack: 120, defense: 120 };

const PERMANENT: DurationDefinition = { dispellable: true, linkedEffectGroupId: null };

function unit(id: string, side: Side, unitDefinitionId: string): BattleUnit {
  const member: BattlePartyMember = {
    enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
    battleUnitId: createBattleUnitId(id),
    unitDefinitionId: createUnitDefinitionId(unitDefinitionId),
    attribute: "AGGRESSIVE",
    position: { column: "LEFT", row: "FRONT" },
    globalCoordinate: { x: 0, y: 2 },
    combatStats: ORIGINAL,
  };
  return createBattleUnit(member, side, {
    maximumAp: 3,
    maximumPp: 3,
    maximumExtraGauge: 100,
  });
}

function statMod(
  effectActionDefinitionId: EffectActionDefinitionId,
  stat: StatKind,
  value: number,
  duration: DurationDefinition = PERMANENT,
  valueType: "RATIO" | "FIXED" = "RATIO",
): EffectActionDefinition {
  return {
    effectActionDefinitionId,
    kind: "APPLY_STAT_MOD",
    payload: {
      stat,
      valueType,
      formula: { kind: "CONSTANT", value },
      stacking: { mode: "STACKABLE", max: null },
      duration,
    },
    metadata: { tags: [] },
  };
}

function held(
  effectActionDefinitionId: EffectActionDefinitionId,
  magnitude: number,
  duration: Partial<EffectDurationState> = {},
  overrides: Partial<AppliedEffect> = {},
): AppliedEffect {
  return {
    effectInstanceId: createEffectInstanceId(`HELD_${effectActionDefinitionId}`),
    effectActionDefinitionId,
    kindKey: effectKindKeyFromDefinitionId(effectActionDefinitionId),
    categories: ["BUFF"],
    duplicate: true,
    sourceUnitId: ENEMY,
    targetUnitId: ENEMY,
    magnitude,
    duration: { definition: PERMANENT, counters: {}, ...duration },
    appliedTurnNumber: 0,
    ...overrides,
  };
}

function marker(
  duration: Partial<EffectDurationState>,
  overrides: Partial<MarkerState> = {},
): MarkerState {
  return {
    markerInstanceId: createMarkerInstanceId("HELD_MARKER"),
    markerId: createMarkerId("MARKER_CARRIER"),
    sourceUnitId: ENEMY,
    targetUnitId: ENEMY,
    stackCount: 1,
    stackMax: null,
    duration: { definition: linked({}), counters: {}, ...duration },
    decayingStackCount: 0,
    ...overrides,
  };
}

/** 失効・解除で`EXPIRING`を道連れにする寿命。 */
function linked(duration: Partial<DurationDefinition>): DurationDefinition {
  return { ...PERMANENT, linkedEffectGroupId: GROUP, ...duration };
}

const LINKED_CHILD: Partial<EffectDurationState> = { definition: linked({}) };

function shieldCarrier(remaining: number, decaying = false): AppliedEffect {
  return held(CARRIER, 100, LINKED_CHILD, {
    categories: ["SHIELD"],
    shield: {
      shieldType: null,
      remaining,
      ...(decaying ? { decay: { unit: "ACTION", ratio: 1 } } : {}),
    },
  });
}

/** 保持者の行動開始ごとに10ダメージ。タイプなしシールドの残量を先に削る。 */
function continuousDamage(): AppliedEffect {
  return held(
    CONTINUOUS_DAMAGE,
    10,
    {},
    {
      categories: ["DEBUFF"],
      sourceUnitId: ALLY,
      continuousDamage: { continuousDamageKind: "FIXED", damageType: "PHYSICAL" },
      snapshot: { [CONTINUOUS_DAMAGE_SOURCE_ATTACK_KEY]: 1000 },
    },
  );
}

const TRAITS: SkillDefinition["traits"] = {
  priorityAttack: false,
  simultaneousActivationLimited: false,
  exclusiveActivationGroupId: null,
  accuracy: { guaranteedHit: false },
  piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
};

type ImmediateResolution = Extract<SkillResolutionDefinition, { kind: "IMMEDIATE" }>;

function applying(
  side: Side,
  actions: readonly EffectActionDefinitionId[],
): Pick<ImmediateResolution, "targetBindings" | "steps"> {
  const targetBindingId = createTargetBindingId("TGT_1");
  return {
    targetBindings: [
      {
        targetBindingId,
        selector: {
          kind: "SELECT",
          side,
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
        target: { kind: "BINDING", targetBindingId },
        actions: actions.map((effectActionDefinitionId) => ({ effectActionDefinitionId })),
      },
    ],
  };
}

function activeSkill(
  resolution: SkillResolutionDefinition,
  overrides: Partial<SkillDefinition> = {},
): SkillDefinition {
  return {
    skillDefinitionId: createSkillDefinitionId("SKL_ACTIVE"),
    skillType: "AS",
    cost: { resource: "AP", amount: 1 },
    activationCondition: { kind: "TRUE" },
    triggers: [],
    counterUpdates: [],
    resolution,
    cooldown: { unit: "TURN", count: 5 },
    traits: TRAITS,
    metadata: { displayName: "Active", tags: [] },
    ...overrides,
  };
}

function passiveOn(
  id: string,
  eventType: string,
  resolution: Pick<ImmediateResolution, "targetBindings" | "steps">,
  condition: ConditionDefinition = { kind: "TRUE" },
): SkillDefinition {
  return activeSkill(
    { kind: "IMMEDIATE", ...resolution },
    {
      skillDefinitionId: createSkillDefinitionId(id),
      skillType: "PS",
      cost: { resource: "PP", amount: 0 },
      triggers: [
        { eventType, category: "FACT", sourceSelector: "ANY", targetSelector: "ANY", condition },
      ],
    },
  );
}

interface Situation {
  readonly effects?: readonly AppliedEffect[];
  readonly markers?: readonly MarkerState[];
  readonly enemyActive?: SkillDefinition;
  readonly enemyPassive?: SkillDefinition;
  readonly allyActive?: SkillDefinition;
  readonly allyPassive?: SkillDefinition;
  readonly allyHp?: number;
  /** `EXPIRING`をスキルが付与する場合の寿命。 */
  readonly granted?: DurationDefinition;
  readonly definitions?: readonly EffectActionDefinition[];
}

function definitionsFor(situation: Situation): BattleDefinitions {
  const unitDefinitions = new DefaultUnitDefinitionMap();
  const allyDefinitionId = createUnitDefinitionId("UNIT_ALLY");
  const enemyDefinitionId = createUnitDefinitionId("UNIT_ENEMY");
  for (const [id, passive] of [
    [allyDefinitionId, situation.allyPassive],
    [enemyDefinitionId, situation.enemyPassive],
  ] as const) {
    if (passive !== undefined) {
      unitDefinitions.set(id, {
        ...unitDefinitions.get(id)!,
        passiveSkillDefinitionIds: [passive.skillDefinitionId],
      });
    }
  }
  const effectActions: readonly EffectActionDefinition[] = [
    statMod(DURABLE, "ATTACK", 0.1),
    statMod(EXPIRING, "ATTACK", 0.2, situation.granted),
    statMod(REACTION, "DEFENSE", 1, PERMANENT, "FIXED"),
    {
      effectActionDefinitionId: DAMAGE,
      kind: "DAMAGE",
      payload: {
        damageType: "PHYSICAL",
        formula: { kind: "CONSTANT", value: 10 },
        hitCount: 1,
        critical: { mode: "PREVENTED" },
        accuracy: { mode: "NORMAL" },
        piercing: { defenseIgnoreRate: 1, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
        damageModifiers: [],
        link: { enabled: false },
      },
      metadata: { tags: [] },
    },
    {
      effectActionDefinitionId: CONTINUOUS_DAMAGE,
      kind: "APPLY_CONTINUOUS_DAMAGE",
      payload: {
        continuousDamageKind: "FIXED",
        damageType: "PHYSICAL",
        formula: { kind: "CONSTANT", value: 10 },
        timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
        duration: PERMANENT,
      },
      metadata: { tags: [] },
    },
    {
      effectActionDefinitionId: REMOVE,
      kind: "REMOVE_EFFECTS",
      payload: { categories: ["SPECIFIC_EFFECT"], effectActionDefinitionIds: [EXPIRING] },
      metadata: { tags: [] },
    },
    ...(situation.definitions ?? []),
  ];
  const actives = [
    [allyDefinitionId, situation.allyActive],
    [enemyDefinitionId, situation.enemyActive],
  ] as const;
  const skills = [
    situation.allyActive,
    situation.enemyActive,
    situation.allyPassive,
    situation.enemyPassive,
  ].filter((skill) => skill !== undefined);
  return {
    activeSkillsByUnit: new Map(
      actives.flatMap(([id, skill]) => (skill === undefined ? [] : [[id, [skill]] as const])),
    ),
    exSkillByUnit: new Map(),
    effectActions: new Map(
      effectActions.map((definition) => [definition.effectActionDefinitionId, definition]),
    ),
    unitDefinitions,
    skillDefinitions: new Map(skills.map((skill) => [skill.skillDefinitionId, skill])),
  };
}

/**
 * 1回ブレイクした後の敵から1ターン進める。原基準値は戦闘の生成時に記録されるため、
 * 生成してから敵の基礎値だけを強化後へ差し替える。
 */
function advanceBrokenEnemy(situation: Situation, overrides: Partial<CombatStats>) {
  const combatStats: CombatStats = { ...ENHANCED, ...overrides };
  const enemy = unit("enemy:1", "ENEMY", "UNIT_ENEMY");
  const ally = unit("ally:1", "ALLY", "UNIT_ALLY");
  const created = createBattle(
    createBattleId("B_1"),
    [{ ...ally, currentHp: createHitPoint(situation.allyHp ?? 1000, 1000) }],
    [enemy],
    createTurnLimit(5),
    definitionsFor(situation),
    "TACTICAL_EXERCISE",
  );
  const battle: Battle = {
    ...created,
    enemyUnits: [
      {
        ...enemy,
        baseCombatStats: ENHANCED,
        combatStats,
        currentHp: createHitPoint(combatStats.maximumHp, combatStats.maximumHp),
        appliedEffects: situation.effects ?? [],
        markers: markerHoldingsOf(situation.markers ?? []),
      },
    ],
  };
  const recorder = new EventRecorder(createBattleId("B_1"));
  const random = new SequenceRandomSource([]);
  const initialState = captureBattleState(battle);
  const afterTurn = advanceBattle(startBattle(battle, random, recorder), random, recorder);
  const events = recorder.getEvents();
  const deltas = events.flatMap(({ stateDelta }) => (stateDelta === undefined ? [] : [stateDelta]));
  expect(reduceStateDeltas(initialState, deltas)).toEqual(captureBattleState(afterTurn));
  return { events, enemy: afterTurn.enemyUnits[0]! };
}

const selfApplying = (...actions: readonly EffectActionDefinitionId[]): SkillDefinition =>
  activeSkill({ kind: "IMMEDIATE", ...applying("ALLY", actions) });
const attacking = (...actions: readonly EffectActionDefinitionId[]): SkillDefinition =>
  activeSkill(
    { kind: "IMMEDIATE", ...applying("ENEMY", actions) },
    { skillDefinitionId: createSkillDefinitionId("SKL_ATTACK") },
  );
const chargingFor = (...actions: readonly EffectActionDefinitionId[]): SkillDefinition =>
  activeSkill({
    kind: "CHARGE",
    targetBindings: [],
    steps: [],
    chargeRelease: applying("ALLY", actions),
  });
const charging = chargingFor(REACTION);
const timeLimited = (
  timeLimit: NonNullable<DurationDefinition["timeLimit"]>,
): Partial<EffectDurationState> => ({
  definition: { ...PERMANENT, timeLimit },
  timeLimitRemaining: 1,
});

const REMOVALS: readonly (readonly [string, Situation])[] = [
  [
    "a turn-limited effect at the turn end",
    { effects: [held(EXPIRING, 0.2, timeLimited({ unit: "TURN", count: 1 }))] },
  ],
  [
    "a turn-limited marker at the turn end",
    {
      effects: [held(EXPIRING, 0.2, LINKED_CHILD)],
      markers: [
        marker({
          definition: linked({ timeLimit: { unit: "TURN", count: 1 } }),
          timeLimitRemaining: 1,
        }),
      ],
    },
  ],
  [
    "an action-limited effect at the action completion",
    { effects: [held(EXPIRING, 0.2, timeLimited({ unit: "ACTION", count: 1 }))] },
  ],
  [
    "a used-up ACTION-scoped consumption at the action completion",
    {
      effects: [
        held(EXPIRING, 0.2, {
          definition: {
            ...PERMANENT,
            consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1, scope: "ACTION" },
          },
          consumptionRemaining: 0,
        }),
      ],
    },
  ],
  [
    "a shield decaying to zero at the action completion",
    { effects: [shieldCarrier(1, true), held(EXPIRING, 0.2, LINKED_CHILD)] },
  ],
  [
    "an action-limited marker at the action completion",
    {
      effects: [held(EXPIRING, 0.2, LINKED_CHILD)],
      markers: [
        marker({
          definition: linked({ timeLimit: { unit: "ACTION", count: 1 } }),
          timeLimitRemaining: 1,
        }),
      ],
    },
  ],
  [
    "a marker whose stacks decay to zero at the action completion",
    {
      effects: [held(EXPIRING, 0.2, LINKED_CHILD)],
      markers: [marker({}, { decayingStackCount: 1, decay: { unit: "ACTION", amount: 1 } })],
    },
  ],
  [
    "an effect removed along with a decayed marker stack",
    {
      effects: [held(EXPIRING, 0.2)],
      markers: [
        marker(
          { definition: PERMANENT },
          {
            decayingStackCount: 1,
            decay: { unit: "ACTION", amount: 1, linkedEffects: [EXPIRING] },
          },
        ),
      ],
    },
  ],
  [
    "a shield depleted by continuous damage when a waiting action starts",
    { effects: [continuousDamage(), shieldCarrier(1), held(EXPIRING, 0.2, LINKED_CHILD)] },
  ],
  [
    "a shield depleted by continuous damage when a skill action starts",
    {
      effects: [continuousDamage(), shieldCarrier(1), held(EXPIRING, 0.2, LINKED_CHILD)],
      enemyActive: selfApplying(REACTION),
    },
  ],
  [
    "a shield depleted by continuous damage when a charge starts",
    {
      effects: [continuousDamage(), shieldCarrier(1), held(EXPIRING, 0.2, LINKED_CHILD)],
      enemyActive: charging,
    },
  ],
  [
    "a shield depleted by continuous damage when a charge is released",
    {
      effects: [continuousDamage(), shieldCarrier(11), held(EXPIRING, 0.2, LINKED_CHILD)],
      enemyActive: charging,
    },
  ],
  [
    "an effect lasting only for the skill that granted it",
    {
      enemyActive: selfApplying(EXPIRING),
      granted: {
        ...PERMANENT,
        timeLimit: { unit: "SKILL_USE", count: 1, countGrantSkillUse: true },
      },
    },
  ],
  [
    "an effect lasting only for the charge release that granted it",
    {
      enemyActive: chargingFor(EXPIRING),
      granted: {
        ...PERMANENT,
        timeLimit: { unit: "SKILL_USE", count: 1, countGrantSkillUse: true },
      },
    },
  ],
  [
    "an effect lasting only for the passive that granted it",
    {
      enemyPassive: passiveOn("SKL_PASSIVE", "TurnStarted", applying("ALLY", [EXPIRING])),
      granted: {
        ...PERMANENT,
        timeLimit: { unit: "SKILL_USE", count: 1, countGrantSkillUse: true },
      },
    },
  ],
  [
    "an effect granted outside of an action and ending with that scope",
    {
      enemyPassive: passiveOn("SKL_PASSIVE", "TurnStarted", applying("ALLY", [EXPIRING])),
      granted: { ...PERMANENT, timeLimit: { unit: "ACTION", count: 1, countGrantAction: true } },
    },
  ],
  [
    "a skill-use-limited effect after an active skill",
    {
      effects: [held(EXPIRING, 0.2, timeLimited({ unit: "SKILL_USE", count: 1 }))],
      enemyActive: selfApplying(REACTION),
    },
  ],
  [
    "a skill-use-limited effect after a passive skill",
    {
      effects: [held(EXPIRING, 0.2, timeLimited({ unit: "SKILL_USE", count: 1 }))],
      enemyPassive: passiveOn("SKL_PASSIVE", "TurnStarted", applying("ALLY", [REACTION])),
    },
  ],
  [
    "a depleted shield swept at the end of the effect sequence",
    {
      effects: [shieldCarrier(0), held(EXPIRING, 0.2, LINKED_CHILD)],
      enemyActive: selfApplying(REACTION),
    },
  ],
  [
    "a stealth consumed by the target selection",
    {
      effects: [
        held(CARRIER, 0, LINKED_CHILD, { statusKind: "STEALTH" }),
        held(EXPIRING, 0.2, LINKED_CHILD),
      ],
      allyActive: attacking(DAMAGE),
    },
  ],
  [
    "a shield depleted by an attack",
    {
      effects: [shieldCarrier(1), held(EXPIRING, 0.2, LINKED_CHILD)],
      allyActive: attacking(DAMAGE),
    },
  ],
  [
    "a freeze removed by an attack",
    {
      effects: [
        held(CARRIER, 0, LINKED_CHILD, { statusKind: "FREEZE", categories: ["STATUS"] }),
        held(EXPIRING, 0.2, LINKED_CHILD),
      ],
      allyActive: attacking(DAMAGE),
    },
  ],
  [
    "an effect consumed by an incoming attack",
    {
      effects: [
        held(EXPIRING, 0.2, {
          definition: { ...PERMANENT, consumption: { kind: "NEXT_INCOMING_ATTACK", maxCount: 1 } },
          consumptionRemaining: 1,
        }),
      ],
      allyActive: attacking(DAMAGE),
    },
  ],
  [
    "an effect removed by REMOVE_EFFECTS",
    { effects: [held(EXPIRING, 0.2)], allyActive: attacking(REMOVE) },
  ],
  [
    "a matched expiration condition",
    {
      effects: [
        held(EXPIRING, 0.2, {
          definition: {
            ...PERMANENT,
            expiration: {
              conditions: [
                { kind: "EVENT_PAYLOAD", field: "effectiveActionType", op: "EQ", value: "WAIT" },
              ],
            },
          },
        }),
      ],
    },
  ],
  [
    "an effect removed when its source is defeated",
    {
      effects: [
        held(
          EXPIRING,
          0.2,
          { definition: { ...PERMANENT, removeOnSourceDefeated: true } },
          { sourceUnitId: ALLY },
        ),
      ],
      allyHp: 1,
      enemyActive: attacking(DAMAGE),
    },
  ],
  [
    "a marker removed when its source is defeated",
    {
      effects: [held(EXPIRING, 0.2, LINKED_CHILD)],
      markers: [
        marker({ definition: linked({ removeOnSourceDefeated: true }) }, { sourceUnitId: ALLY }),
      ],
      allyHp: 1,
      enemyActive: attacking(DAMAGE),
    },
  ],
];

/** `id`が消えた後、最初に記録された攻撃力の変化。後続の再計算が値を直しても失効直後の誤りを見逃さない。 */
function attackAfterRemovalOf(
  events: readonly BattleDomainEvent[],
  id: EffectActionDefinitionId,
): number | undefined {
  const removed = events.findIndex(
    ({ eventType, payload }) =>
      (eventType === "EffectExpired" || eventType === "EffectRemoved") &&
      (payload as { effectActionDefinitionId: string }).effectActionDefinitionId === id,
  );
  const changed = events
    .slice(removed === -1 ? events.length : removed)
    .find(
      ({ eventType, payload }) =>
        eventType === "CombatStatChanged" && (payload as { stat: string }).stat === "ATTACK",
    );
  return (changed?.payload as { after: number } | undefined)?.after;
}

describe("recalculation after a removal keeps the original baseline of a broken enemy (R-TEX-04 #4)", () => {
  it.each(REMOVALS)(
    "UT-R-TEX-04-030 [R-TEX-04, R-STA-01, R-STA-04]: the surviving ratio keeps scaling the original baseline after %s",
    (_name, situation) => {
      const granted = situation.granted !== undefined;
      const { events, enemy } = advanceBrokenEnemy(
        { ...situation, effects: [held(DURABLE, 0.1), ...(situation.effects ?? [])] },
        { attack: granted ? 130 : 150 },
      );

      // 強化後の基礎値120 + 原基準値100 × 10%。強化後を基準にすると132になる。
      expect(attackAfterRemovalOf(events, EXPIRING)).toBe(130);
      expect(enemy.combatStats.attack).toBe(130);
    },
  );

  it("UT-R-TEX-04-031 [R-TEX-04, R-STA-04]: the enhanced base value comes back once every ratio has expired", () => {
    const { enemy } = advanceBrokenEnemy(
      {
        effects: [
          held(DURABLE, 0.1, timeLimited({ unit: "ACTION", count: 1 })),
          held(EXPIRING, 0.2, timeLimited({ unit: "TURN", count: 1 })),
        ],
      },
      { attack: 150 },
    );

    expect(enemy.appliedEffects).toEqual([]);
    expect(enemy.combatStats).toEqual(ENHANCED);
  });
});

const eventTypes = (events: readonly BattleDomainEvent[]): readonly string[] =>
  events.map(({ eventType }) => eventType);

describe("maximum HP changes outside an effect processing (R-ATM-01, R-TEX-03 #5, R-TEX-06 #1)", () => {
  /** 最大HP −120%（原基準値比）を残し、+20%が消えると 1200 + 200 − 1200 = 200 から 0 になる。 */
  const DRAINED: readonly EffectActionDefinition[] = [
    statMod(DURABLE, "MAXIMUM_HP", -1.2),
    statMod(EXPIRING, "MAXIMUM_HP", 0.2),
  ];

  it.each([
    ["the turn end", timeLimited({ unit: "TURN", count: 1 })],
    ["the action completion", timeLimited({ unit: "ACTION", count: 1 })],
  ])(
    "UT-R-TEX-03-029 [R-TEX-03, R-TEX-06, R-ATM-01]: an expiration at %s that cuts HP to 0 breaks the enemy, and reactions wait for the revival",
    (_name, duration) => {
      const { events, enemy } = advanceBrokenEnemy(
        {
          effects: [held(DURABLE, -1.2), held(EXPIRING, 0.2, duration)],
          definitions: DRAINED,
          enemyPassive: passiveOn("SKL_REACT", "EffectExpired", applying("ALLY", [REACTION])),
        },
        { maximumHp: 200 },
      );
      const types = eventTypes(events);
      const expired = types.indexOf("EffectExpired");

      expect(types.slice(expired, expired + 4)).toEqual([
        "EffectExpired",
        "CombatStatChanged",
        "ResourceChanged",
        "UnitBroken",
      ]);
      expect(types.filter((type) => type === "UnitBroken")).toHaveLength(1);
      expect(types).not.toContain("UnitDefeated");
      expect(types.filter((type) => type === "PassiveActivated")).toHaveLength(1);
      expect(types.indexOf("PassiveActivated")).toBeGreaterThan(types.indexOf("UnitRevived"));
      // 復活前に発動すると、付与した効果がブレイクの解除（R-TEX-05）で失われる。
      expect(enemy.appliedEffects.map((e) => e.effectActionDefinitionId)).toEqual([REACTION]);
      expect(enemy.currentHp).toBe(1200);
    },
  );

  const RAISED: readonly EffectActionDefinition[] = [statMod(EXPIRING, "MAXIMUM_HP", 0.2)];
  const reactingToMaximumHp = passiveOn(
    "SKL_REACT",
    "CombatStatChanged",
    applying("ALLY", [REACTION]),
    { kind: "EVENT_PAYLOAD", field: "stat", op: "EQ", value: "MAXIMUM_HP" },
  );

  it.each<readonly [string, Situation, number, number]>([
    [
      "an expiration at the turn end",
      { effects: [held(EXPIRING, 0.2, timeLimited({ unit: "TURN", count: 1 }))] },
      1400,
      1200,
    ],
    [
      "an expiration at the action completion",
      { effects: [held(EXPIRING, 0.2, timeLimited({ unit: "ACTION", count: 1 }))] },
      1400,
      1200,
    ],
    ["a removal", { effects: [held(EXPIRING, 0.2)], allyActive: attacking(REMOVE) }, 1400, 1200],
    ["a grant", { enemyActive: selfApplying(EXPIRING) }, 1200, 1400],
  ])(
    "UT-R-ATM-01-015 [R-ATM-01, R-ACTN-03]: %s records the HP adjustment right after the maximum HP change, before any reaction",
    (_name, situation, before, after) => {
      const { events, enemy } = advanceBrokenEnemy(
        { ...situation, definitions: RAISED, enemyPassive: reactingToMaximumHp },
        { maximumHp: before },
      );
      const changed = events.findIndex(
        ({ eventType, payload }) =>
          eventType === "CombatStatChanged" && (payload as { stat: string }).stat === "MAXIMUM_HP",
      );

      expect(events[changed]!.payload).toMatchObject({ before, after });
      expect(events[changed + 1]).toMatchObject({
        eventType: "ResourceChanged",
        payload: { resource: "HP", before, after },
      });
      const types = eventTypes(events);
      expect(types.filter((type) => type === "PassiveActivated")).toHaveLength(1);
      expect(types.indexOf("PassiveActivated")).toBeGreaterThan(changed + 1);
      expect(enemy.currentHp).toBe(after);
    },
  );
});
