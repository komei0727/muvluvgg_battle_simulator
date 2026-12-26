import { describe, expect, it } from "vitest";
import { advanceBattle, createTotalWarBattle, startBattle, type Battle } from "./battle.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import type { FormationPosition } from "../model/formation-input.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import { EventRecorder } from "../events/event-recorder.js";
import type { BattleDomainEvent, BattleDomainEventType } from "../events/domain-event.js";
import { reduceStateDeltas } from "../events/state-delta-reducer.js";
import { captureBattleState } from "./battle-state-snapshot.js";
import { createTurnLimit } from "../model/turn-limit.js";
import { DomainValidationError } from "../../shared/errors.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import {
  createEffectActionDefinitionId,
  createRuntimeCounterId,
  createSkillDefinitionId,
  createTargetBindingId,
  createUnitDefinitionId,
  type EffectActionDefinitionId,
  type UnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import {
  createMemoryDefinition,
  type MemoryDefinition,
} from "../../catalog/definitions/memory-definition.js";
import type { Side } from "../../shared/side.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { TargetReference } from "../../catalog/definitions/references.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";
import { DefaultUnitDefinitionMap } from "../../../testing/fixtures/default-unit-definition-map.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";
import {
  createTriggerIndex,
  EMPTY_TRIGGER_INDEX,
  type TriggerIndexBuilder,
  type TriggerIndexSource,
} from "../triggering/trigger-index.js";

/** ASを持つユニット定義。持たない定義のユニットは行動フェーズで待機する。 */
const ATTACKER_UNIT = createUnitDefinitionId("UNIT_001");
const PASSIVE_UNIT = createUnitDefinitionId("UNIT_PASSIVE");

const LIMITS = { maximumAp: 3, maximumPp: 3, maximumExtraGauge: 100 };
const NO_RANDOM = () => new SequenceRandomSource([]);

interface UnitSpec {
  readonly unitDefinitionId?: UnitDefinitionId;
  readonly position?: FormationPosition;
  readonly stats?: Partial<BattlePartyMember["combatStats"]>;
}

function unit(id: string, side: Side, spec: UnitSpec = {}): BattleUnit {
  const position = spec.position ?? { column: "CENTER", row: "FRONT" };
  const member: BattlePartyMember = {
    enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
    battleUnitId: createBattleUnitId(id),
    unitDefinitionId: spec.unitDefinitionId ?? PASSIVE_UNIT,
    attribute: "AGGRESSIVE",
    position,
    globalCoordinate: toGlobalCoordinate(side, position),
    combatStats: {
      maximumHp: 100,
      attack: 10,
      defense: 10,
      criticalRate: 0.1,
      actionSpeed: 10,
      criticalDamageBonus: 0.5,
      affinityBonus: 0.25,
      subAffinityBonus: 0.15,
      ...spec.stats,
    },
  };
  return createBattleUnit(member, side, LIMITS);
}

/** 1手で敵の出撃中の編成（HP10・防御0の1体）を倒す味方。 */
function striker(id: string, side: Side = "ALLY"): BattleUnit {
  return unit(id, side, { unitDefinitionId: ATTACKER_UNIT, stats: { attack: 999 } });
}

function fragile(id: string, side: Side): BattleUnit {
  return unit(id, side, { stats: { maximumHp: 10, defense: 0 } });
}

const TGT_ENEMY = createTargetBindingId("TGT_ENEMY");
const ATTACK_ACTION = createEffectActionDefinitionId("ACT_ATTACK");
const ATTACK_UP = createEffectActionDefinitionId("ACT_MEM_ATTACK_UP");
const ATTACK_DOWN = createEffectActionDefinitionId("ACT_MEM_ATTACK_DOWN");
const ENEMY_MARKER = createEffectActionDefinitionId("ACT_MEM_MARKER");

function attackSkill(hitSelf: boolean): SkillDefinition {
  const step = (target: TargetReference) => ({
    kind: "ACTION" as const,
    stepCondition: { kind: "TRUE" as const },
    targetCondition: { kind: "TRUE" as const },
    target,
    actions: [{ effectActionDefinitionId: ATTACK_ACTION }],
  });
  return {
    skillDefinitionId: createSkillDefinitionId(hitSelf ? "SKL_MUTUALLY_LETHAL" : "SKL_ATTACK"),
    skillType: "AS",
    cost: { resource: "AP", amount: 1 },
    activationCondition: { kind: "TRUE" },
    triggers: [],
    counterUpdates: [],
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: [
        {
          targetBindingId: TGT_ENEMY,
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
        step({ kind: "BINDING", targetBindingId: TGT_ENEMY }),
        ...(hitSelf ? [step({ kind: "SELF" })] : []),
      ],
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {
      priorityAttack: false,
      simultaneousActivationLimited: false,
      exclusiveActivationGroupId: null,
      accuracy: { guaranteedHit: false },
      piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
    },
    metadata: { displayName: "Attack", tags: [] },
  };
}

const DAMAGE_ACTION: EffectActionDefinition = {
  kind: "DAMAGE",
  effectActionDefinitionId: ATTACK_ACTION,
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

const ATTACK_UP_ACTION = {
  effectActionDefinitionId: ATTACK_UP,
  kind: "APPLY_STAT_MOD",
  payload: {
    stat: "ATTACK",
    valueType: "RATIO",
    formula: { kind: "CONSTANT", value: 0.1 },
    stacking: { mode: "STACKABLE" },
    duration: {
      dispellable: false,
      linkedEffectGroupId: null,
      timeLimit: { unit: "BATTLE", count: 1 },
    },
  },
  metadata: { tags: [] },
} as unknown as EffectActionDefinition;

const ATTACK_DOWN_ACTION = {
  ...ATTACK_UP_ACTION,
  effectActionDefinitionId: ATTACK_DOWN,
  payload: {
    ...(ATTACK_UP_ACTION.payload as object),
    formula: { kind: "CONSTANT", value: -0.1 },
  },
} as unknown as EffectActionDefinition;

const MARKER_ACTION = {
  effectActionDefinitionId: ENEMY_MARKER,
  kind: "APPLY_MARKER",
  payload: {
    markerId: "MARKER_MEM",
    stack: { policy: "ADD", max: 1 },
    duration: { dispellable: false, linkedEffectGroupId: null },
  },
  metadata: { tags: [] },
} as unknown as EffectActionDefinition;

/**
 * `eventType` を契機に、`selectorSide`（Memoryの陣営から見た相対陣営）の全員へ
 * `effectActionIds`（既定は攻撃力+10%）を付与する。
 */
function memory(
  memoryDefinitionId: string,
  eventType: "BattleStarted" | "TurnStarted" | "TurnCompleted" | "EffectExpired",
  selectorSide: "ALLY" | "ENEMY" = "ALLY",
  effectActionIds: readonly EffectActionDefinitionId[] = [ATTACK_UP],
): MemoryDefinition {
  return createMemoryDefinition({
    memoryDefinitionId,
    triggeredEffects: [
      {
        trigger: {
          eventType,
          category: "FACT",
          sourceSelector: eventType === "EffectExpired" ? "ANY" : "SELF",
          targetSelector: eventType === "EffectExpired" ? "ANY" : "SELF",
        },
        effectSequence: {
          targetBindings: [
            {
              targetBindingId: "TGT_ALL",
              selector: { kind: "SELECT", side: selectorSide, count: "ALL" },
            },
          ],
          steps: [
            {
              kind: "ACTION",
              target: { kind: "BINDING", targetBindingId: "TGT_ALL" },
              actions: effectActionIds.map((id) => ({ effectActionDefinitionId: id })),
            },
          ],
        },
      },
    ],
    metadata: { displayName: memoryDefinitionId },
  });
}

const REACTOR_UNIT = createUnitDefinitionId("UNIT_REACTOR");
const REACTION_PS_ID = createSkillDefinitionId("SKL_PS_REACTION_STRIKE");

const REMOVAL_REACTOR_UNIT = createUnitDefinitionId("UNIT_REMOVAL_REACTOR");
const REMOVAL_PS_ID = createSkillDefinitionId("SKL_PS_REMOVAL_STRIKE");

/** 効果の付与（`EffectApplied`）に反応して敵全体へダメージを与えるPS。出撃Memoryの付与に反応する。 */
const REACTION_STRIKE_PS: SkillDefinition = {
  ...attackSkill(false),
  skillDefinitionId: REACTION_PS_ID,
  skillType: "PS",
  cost: { resource: "PP", amount: 1 },
  triggers: [
    {
      eventType: "EffectApplied",
      category: "FACT",
      sourceSelector: "ANY",
      targetSelector: "ANY",
      condition: { kind: "TRUE" },
    },
  ],
  cooldown: { unit: "TURN", count: 0 },
  metadata: { displayName: "ReactionStrike", tags: [] },
};

/** 失効・Markerの解除・能力値の変化に反応して攻撃し、失効の回数を自分のカウンターで数えるPS。 */
const REMOVAL_STRIKE_PS: SkillDefinition = {
  ...REACTION_STRIKE_PS,
  skillDefinitionId: REMOVAL_PS_ID,
  triggers: (["EffectExpired", "MarkerRemoved", "CombatStatChanged"] as const).map((eventType) => ({
    eventType,
    category: "FACT" as const,
    sourceSelector: "ANY" as const,
    targetSelector: "ANY" as const,
    condition: { kind: "TRUE" as const },
  })),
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
  metadata: { displayName: "RemovalStrike", tags: [] },
};

function definitions(hitSelf = false): BattleDefinitions {
  const unitDefinitions = new DefaultUnitDefinitionMap();
  unitDefinitions.set(REMOVAL_REACTOR_UNIT, {
    ...unitDefinitions.get(REMOVAL_REACTOR_UNIT)!,
    passiveSkillDefinitionIds: [REMOVAL_PS_ID],
  });
  unitDefinitions.set(REACTOR_UNIT, {
    ...unitDefinitions.get(REACTOR_UNIT)!,
    passiveSkillDefinitionIds: [REACTION_PS_ID],
  });
  return {
    activeSkillsByUnit: new Map([
      [ATTACKER_UNIT, [attackSkill(hitSelf)]],
      [REACTOR_UNIT, [attackSkill(hitSelf)]],
      [REMOVAL_REACTOR_UNIT, [attackSkill(hitSelf)]],
    ]),
    exSkillByUnit: new Map(),
    effectActions: new Map<EffectActionDefinitionId, EffectActionDefinition>([
      [ATTACK_ACTION, DAMAGE_ACTION],
      [ATTACK_UP, ATTACK_UP_ACTION],
      [ATTACK_DOWN, ATTACK_DOWN_ACTION],
      [ENEMY_MARKER, MARKER_ACTION],
    ]),
    unitDefinitions,
    skillDefinitions: new Map([
      [REACTION_PS_ID, REACTION_STRIKE_PS],
      [REMOVAL_PS_ID, REMOVAL_STRIKE_PS],
    ]),
  };
}

interface FormationSpec {
  readonly units: readonly BattleUnit[];
  readonly memories?: readonly MemoryDefinition[];
}

function totalWar(
  ally: readonly FormationSpec[],
  enemy: readonly FormationSpec[],
  battleDefinitions: BattleDefinitions = definitions(),
  buildTriggerIndex?: TriggerIndexBuilder,
): Battle {
  return createTotalWarBattle(
    createBattleId("B_1"),
    { ALLY: ally.map((f) => f.units), ENEMY: enemy.map((f) => f.units) },
    createTurnLimit(15),
    battleDefinitions,
    {
      ALLY: ally.map((f) => f.memories ?? []),
      ENEMY: enemy.map((f) => f.memories ?? []),
    },
    buildTriggerIndex,
  );
}

/** 味方は1手で敵の1番目の編成を倒す。敵は控えに2番目の編成を持つ。 */
function enemyRelayBattle(
  allyMemories: readonly MemoryDefinition[],
  enemyMemories: readonly (readonly MemoryDefinition[])[],
): Battle {
  return totalWar(
    [{ units: [striker("ally:1")], memories: allyMemories }],
    [
      { units: [fragile("enemy:1", "ENEMY")], memories: enemyMemories[0] ?? [] },
      {
        units: [unit("enemy:2", "ENEMY", { stats: { defense: 5000 } })],
        memories: enemyMemories[1] ?? [],
      },
    ],
  );
}

function memoryTriggers(events: readonly BattleDomainEvent[]): readonly string[] {
  return events
    .filter((event) => event.eventType === "MemoryTriggered")
    .map((event) => (event.payload as { memoryDefinitionId: string }).memoryDefinitionId);
}

function eventsOfTurn(recorder: EventRecorder, turnNumber: number): readonly BattleDomainEvent[] {
  return recorder.getEvents().filter((event) => event.turnNumber === turnNumber);
}

function findUnit(battle: Battle, id: string): BattleUnit {
  const found = [...battle.allyUnits, ...battle.enemyUnits].find(
    (candidate) => candidate.battleUnitId === createBattleUnitId(id),
  );
  if (found === undefined) {
    throw new Error(`unit ${id} is not on the board`);
  }
  return found;
}

/** 戦闘開始から `turns` ターン進める。 */
function run(battle: Battle, turns: number, recorder: EventRecorder): Battle {
  let current = startBattle(battle, NO_RANDOM(), recorder);
  for (let i = 0; i < turns; i++) {
    current = advanceBattle(current, NO_RANDOM(), recorder);
  }
  return current;
}

describe("createTotalWarBattle (memories)", () => {
  it("UT-R-TWR-05-001: rejects memories given per side through BattleDefinitions, since a total war owns them per formation", () => {
    const withSideMemories: BattleDefinitions = {
      ...definitions(),
      memoriesBySide: { ALLY: [memory("MEM_A", "BattleStarted")], ENEMY: [] },
    };

    expect(() =>
      totalWar(
        [{ units: [unit("ally:1", "ALLY")] }],
        [{ units: [unit("enemy:1", "ENEMY")] }],
        withSideMemories,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-R-TWR-05-002: rejects memories for a formation that does not exist", () => {
    expect(() =>
      createTotalWarBattle(
        createBattleId("B_1"),
        { ALLY: [[unit("ally:1", "ALLY")]], ENEMY: [[unit("enemy:1", "ENEMY")]] },
        createTurnLimit(15),
        definitions(),
        { ALLY: [[], [memory("MEM_A", "BattleStarted")]], ENEMY: [] },
      ),
    ).toThrow(DomainValidationError);
  });
});

describe("Memory scope in TOTAL_WAR (R-TWR-05)", () => {
  it("UT-R-TWR-05-003: at BattleStarted only the first formations' battle-start memories activate, not the reserves'", () => {
    const recorder = new EventRecorder(createBattleId("B_1"));

    startBattle(
      enemyRelayBattle(
        [memory("MEM_A1", "BattleStarted")],
        [[memory("MEM_E1", "BattleStarted")], [memory("MEM_E2", "BattleStarted")]],
      ),
      NO_RANDOM(),
      recorder,
    );

    expect(memoryTriggers(recorder.getEvents())).toEqual(["MEM_A1", "MEM_E1"]);
  });

  it("UT-R-TWR-05-004: a later formation's battle-start memory activates once on its own FormationDeployed, before TurnStarted, and the surviving formation's does not activate again", () => {
    const recorder = new EventRecorder(createBattleId("B_1"));

    const afterTurn3 = run(
      enemyRelayBattle(
        [memory("MEM_A1", "BattleStarted")],
        [[], [memory("MEM_E2", "BattleStarted")]],
      ),
      3,
      recorder,
    );

    const turn2 = eventsOfTurn(recorder, 2);
    const types = turn2.map((event) => event.eventType);
    expect(memoryTriggers(turn2)).toEqual(["MEM_E2"]);
    const deployed = turn2.find((event) => event.eventType === "FormationDeployed")!;
    const triggered = turn2.find((event) => event.eventType === "MemoryTriggered")!;
    // R-TWR-05 #4: 出撃スコープ（行動順キュー生成前、`TurnStarted` の発行前）で解決する。
    expect(types.indexOf("MemoryTriggered")).toBeLessThan(types.indexOf("TurnStarted"));
    expect(triggered.resolutionScopeId).toBe(deployed.resolutionScopeId);
    expect(triggered.rootEventId).toBe(deployed.eventId);
    expect(triggered.parentEventId).toBe(deployed.eventId);
    expect(findUnit(afterTurn3, "enemy:2").appliedEffects).toHaveLength(1);
    // 出撃し直していない味方の編成の戦闘開始時Memoryは、戦闘開始時の1回だけ。
    expect(memoryTriggers(recorder.getEvents())).toEqual(["MEM_A1", "MEM_E2"]);
  });

  it("UT-R-TWR-05-005: memory effects granted to the surviving formation carry over into the next fight", () => {
    const recorder = new EventRecorder(createBattleId("B_1"));

    const afterTurn2 = run(
      enemyRelayBattle(
        [memory("MEM_A1", "BattleStarted")],
        [[], [memory("MEM_E2", "BattleStarted")]],
      ),
      2,
      recorder,
    );

    const ally = findUnit(afterTurn2, "ally:1");
    expect(ally.appliedEffects).toHaveLength(1);
    expect(ally.combatStats.attack).toBeCloseTo(999 * 1.1, 6);
  });

  it("UT-R-TWR-05-006: turn-start memories activate only for the formation in play — not for a reserve, nor for a wiped formation", () => {
    const recorder = new EventRecorder(createBattleId("B_1"));

    run(
      enemyRelayBattle(
        [memory("MEM_A1_TURN", "TurnStarted")],
        [[memory("MEM_E1_TURN", "TurnStarted")], [memory("MEM_E2_TURN", "TurnStarted")]],
      ),
      3,
      recorder,
    );

    expect(memoryTriggers(eventsOfTurn(recorder, 1))).toEqual(["MEM_A1_TURN", "MEM_E1_TURN"]);
    expect(memoryTriggers(eventsOfTurn(recorder, 2))).toEqual(["MEM_A1_TURN", "MEM_E2_TURN"]);
    expect(memoryTriggers(eventsOfTurn(recorder, 3))).toEqual(["MEM_A1_TURN", "MEM_E2_TURN"]);
  });

  it("UT-R-TWR-05-007: a wiped formation's memories stop at once, so its turn-end memory does not activate in the turn of the wipe", () => {
    const recorder = new EventRecorder(createBattleId("B_1"));

    run(
      enemyRelayBattle(
        [memory("MEM_A1_END", "TurnCompleted")],
        [[memory("MEM_E1_END", "TurnCompleted")], []],
      ),
      1,
      recorder,
    );

    expect(memoryTriggers(eventsOfTurn(recorder, 1))).toEqual(["MEM_A1_END"]);
  });

  it("UT-R-TWR-05-008: when both sides deploy together, battle-start memories resolve after both FormationDeployed, ally first, and can target the opponent's new formation", () => {
    const recorder = new EventRecorder(createBattleId("B_1"));
    const battle = totalWar(
      [
        {
          units: [
            unit("ally:1", "ALLY", {
              unitDefinitionId: ATTACKER_UNIT,
              stats: { attack: 999, defense: 0, maximumHp: 10 },
            }),
          ],
        },
        { units: [unit("ally:2", "ALLY")], memories: [memory("MEM_A2", "BattleStarted", "ENEMY")] },
      ],
      [
        { units: [fragile("enemy:1", "ENEMY")] },
        { units: [unit("enemy:2", "ENEMY")], memories: [memory("MEM_E2", "BattleStarted")] },
      ],
      definitions(true),
    );

    const afterTurn2 = run(battle, 2, recorder);

    const turn2 = eventsOfTurn(recorder, 2);
    const types = turn2.map((event) => event.eventType);
    expect(types.slice(0, 2)).toEqual(["FormationDeployed", "FormationDeployed"]);
    expect(memoryTriggers(turn2)).toEqual(["MEM_A2", "MEM_E2"]);
    expect(types.lastIndexOf("MemoryResolved")).toBeLessThan(types.indexOf("TurnStarted"));
    // 味方のMemory（敵全体が対象）は、同じスコープで出撃した敵の新しい編成へ届く。
    expect(findUnit(afterTurn2, "enemy:2").appliedEffects).toHaveLength(2);
    expect(findUnit(afterTurn2, "ally:2").appliedEffects).toHaveLength(0);
    const [allyDeployed, enemyDeployed] = turn2;
    const triggered = turn2.filter((event) => event.eventType === "MemoryTriggered");
    expect(triggered[0]!.parentEventId).toBe(allyDeployed!.eventId);
    expect(triggered[1]!.parentEventId).toBe(enemyDeployed!.eventId);
  });

  it("UT-R-TWR-05-011 [R-TWR-05, R-PS-01]: a deployment never activates a BattleStarted PS, neither of the formation that deploys nor of the survivor", () => {
    const base = definitions();
    const battleStartPs: SkillDefinition = {
      ...REACTION_STRIKE_PS,
      // 戦闘開始時はまだPPが回復していない。
      cost: { resource: "PP", amount: 0 },
      triggers: [{ ...REACTION_STRIKE_PS.triggers[0]!, eventType: "BattleStarted" }],
    };
    const recorder = new EventRecorder(createBattleId("B_1"));
    run(
      totalWar(
        [
          {
            units: [
              unit("ally:1", "ALLY", { unitDefinitionId: REACTOR_UNIT, stats: { attack: 999 } }),
            ],
          },
        ],
        [
          { units: [fragile("enemy:1", "ENEMY")] },
          {
            units: [
              unit("enemy:2", "ENEMY", {
                unitDefinitionId: REACTOR_UNIT,
                stats: { defense: 5000 },
              }),
            ],
            memories: [memory("MEM_E2", "BattleStarted")],
          },
        ],
        { ...base, skillDefinitions: new Map([[REACTION_PS_ID, battleStartPs]]) },
      ),
      2,
      recorder,
    );

    const events = recorder.getEvents();
    const activatedTurns = events
      .filter(({ eventType }) => eventType === "PassiveActivated")
      .map(({ turnNumber }) => turnNumber);
    const deployed = events.find(({ eventType }) => eventType === "FormationDeployed");
    expect(deployed?.turnNumber).toBeGreaterThan(Math.max(...activatedTurns));
    expect(activatedTurns).toHaveLength(1);
    expect(memoryTriggers(events)).toEqual(["MEM_E2"]);
  });

  it("UT-R-TWR-05-009: a formation wiped inside the deployment scope is detected before TurnStarted, so a last formation's loss ends the battle there and its turn-start memory never activates", () => {
    const recorder = new EventRecorder(createBattleId("B_1"));
    const battle = totalWar(
      [
        {
          units: [
            unit("ally:1", "ALLY", { unitDefinitionId: REACTOR_UNIT, stats: { attack: 999 } }),
          ],
        },
      ],
      [
        { units: [fragile("enemy:1", "ENEMY")] },
        {
          units: [fragile("enemy:2", "ENEMY")],
          memories: [memory("MEM_E2", "BattleStarted"), memory("MEM_E2_TURN", "TurnStarted")],
        },
      ],
    );

    const completed = run(battle, 2, recorder);

    const turn2 = eventsOfTurn(recorder, 2);
    const types = turn2.map((event) => event.eventType);
    expect(completed.status).toBe("COMPLETED");
    expect(completed.result).toMatchObject({
      outcome: "ALLY_WIN",
      completionReason: "ENEMY_DEFEATED",
      completedTurn: 2,
    });
    expect(turn2.at(-1)).toMatchObject({ eventType: "BattleCompleted", turnNumber: 2 });
    expect(types).toEqual(expect.arrayContaining(["MemoryTriggered", "UnitDefeated"]));
    expect(types).not.toContain("TurnStarted");
    expect(memoryTriggers(recorder.getEvents())).toEqual(["MEM_E2"]);
    const deployed = turn2.find((event) => event.eventType === "FormationDeployed")!;
    const defeated = turn2.filter((event) => event.eventType === "FormationDefeated");
    expect(defeated.map((event) => event.payload)).toEqual([
      { side: "ENEMY", formationNumber: 2, turnNumber: 2, remainingReserveCount: 0 },
    ]);
    expect(defeated[0]!.resolutionScopeId).toBe(deployed.resolutionScopeId);
    expect(types.indexOf("UnitDefeated")).toBeLessThan(types.indexOf("FormationDefeated"));
    expect(types.indexOf("FormationDefeated")).toBeLessThan(types.indexOf("BattleCompleted"));
  });

  it("UT-R-TWR-05-010: when the formation wiped inside the deployment scope still has a reserve, the turn skips its action phase, the wiped formation's turn-start memory stays silent, and the next formation deploys on the following turn", () => {
    const recorder = new EventRecorder(createBattleId("B_1"));
    const battle = totalWar(
      [
        {
          units: [
            unit("ally:1", "ALLY", { unitDefinitionId: REACTOR_UNIT, stats: { attack: 999 } }),
          ],
        },
      ],
      [
        { units: [fragile("enemy:1", "ENEMY")] },
        {
          units: [fragile("enemy:2", "ENEMY")],
          memories: [memory("MEM_E2", "BattleStarted"), memory("MEM_E2_TURN", "TurnStarted")],
        },
        { units: [unit("enemy:3", "ENEMY", { stats: { defense: 5000 } })] },
      ],
    );

    const afterTurn3 = run(battle, 3, recorder);

    const turn2 = eventsOfTurn(recorder, 2);
    const types = turn2.map((event) => event.eventType);
    expect(types.indexOf("FormationDefeated")).toBeLessThan(types.indexOf("TurnStarted"));
    expect(memoryTriggers(turn2)).toEqual(["MEM_E2"]);
    expect(types).not.toContain("ActionQueueCreated");
    expect(types).toContain("TurnCompleted");
    expect(afterTurn3.status).toBe("RUNNING");
    expect(afterTurn3.formations?.ENEMY).toMatchObject({
      activeFormationNumber: 3,
      defeatedCount: 2,
    });
    expect(eventsOfTurn(recorder, 3)[0]).toMatchObject({
      eventType: "FormationDeployed",
      payload: { side: "ENEMY", formationNumber: 3 },
    });
  });
});

describe("debuffs of a wiped formation's memories (R-TWR-05 #5)", () => {
  function eventsOf<T extends BattleDomainEventType>(
    recorder: EventRecorder,
    eventType: T,
  ): readonly Extract<BattleDomainEvent, { eventType: T }>[] {
    return recorder
      .getEvents()
      .filter(
        (event): event is Extract<BattleDomainEvent, { eventType: T }> =>
          event.eventType === eventType,
      );
  }

  function expectRestorable(initial: Battle, final: Battle, recorder: EventRecorder): void {
    const deltas = recorder
      .getEvents()
      .flatMap((event) => (event.stateDelta === undefined ? [] : [event.stateDelta]));
    expect(reduceStateDeltas(captureBattleState(initial), deltas)).toEqual(
      captureBattleState(final),
    );
  }

  /** 保持中の効果を「定義ID/付与した陣営」で並べる。 */
  const held = (battle: Battle, id: string) =>
    findUnit(battle, id).appliedEffects.map(
      (effect) => `${effect.effectActionDefinitionId}/${effect.sourceSide ?? "UNIT"}`,
    );
  const debuff = (id: string) => memory(id, "BattleStarted", "ENEMY", [ATTACK_DOWN, ENEMY_MARKER]);

  it("UT-R-TWR-05-017: at the end of the turn of the wipe, everything the wiped formation's memories put on the opponent is removed and the stats are recalculated, before the next formation deploys", () => {
    const recorder = new EventRecorder(createBattleId("B_1"));
    const battle = enemyRelayBattle([memory("MEM_A1", "BattleStarted")], [[debuff("MEM_E1")], []]);

    const opened = startBattle(battle, NO_RANDOM(), recorder);
    expect(findUnit(opened, "ally:1").combatStats.attack).toBeCloseTo(999, 6);
    const afterTurn1 = advanceBattle(opened, NO_RANDOM(), recorder);

    // 自陣営のバフは残り、相手のメモリーのデバフとMarkerだけが消える。
    expect(held(afterTurn1, "ally:1")).toEqual(["ACT_MEM_ATTACK_UP/ALLY"]);
    expect(findUnit(afterTurn1, "ally:1").markers.grants).toEqual([]);
    expect(findUnit(afterTurn1, "ally:1").combatStats.attack).toBeCloseTo(999 * 1.1, 6);

    const [completed] = eventsOf(recorder, "TurnCompleted");
    const [expired] = eventsOf(recorder, "EffectExpired");
    const [removed] = eventsOf(recorder, "MarkerRemoved");
    for (const event of [expired!, removed!]) {
      expect(event.payload).toMatchObject({ reason: "SOURCE_FORMATION_ENDED", cascaded: false });
      expect(event.turnNumber).toBe(1);
      expect(event.sequence).toBeGreaterThan(completed!.sequence);
      expect(event.resolutionScopeId).toBe(completed!.resolutionScopeId);
      expect(event.rootEventId).toBe(completed!.rootEventId);
    }
    expect(expired!.parentEventId).toBe(completed!.eventId);

    const afterTurn2 = advanceBattle(afterTurn1, NO_RANDOM(), recorder);
    expect(eventsOf(recorder, "FormationDeployed")).toHaveLength(1);
    expectRestorable(battle, afterTurn2, recorder);
  });

  it("UT-R-TWR-05-018: when both sides granted the same definition in the same turn, only the wiped formation's instances disappear", () => {
    const recorder = new EventRecorder(createBattleId("B_1"));
    const battle = enemyRelayBattle(
      [
        memory("MEM_A1_SELF", "TurnStarted", "ALLY", [ATTACK_DOWN]),
        memory("MEM_A1_ENEMY", "TurnStarted", "ENEMY", [ATTACK_DOWN]),
      ],
      [[memory("MEM_E1", "TurnStarted", "ENEMY", [ATTACK_DOWN])], []],
    );

    const afterTurn1 = run(battle, 1, recorder);

    expect(eventsOf(recorder, "EffectApplied").map((event) => event.sourceSide)).toEqual([
      "ALLY",
      "ALLY",
      "ENEMY",
    ]);
    expect(held(afterTurn1, "ally:1")).toEqual(["ACT_MEM_ATTACK_DOWN/ALLY"]);
    // 勝ち残った編成のメモリーが相手へ付けたデバフは、相手が全滅しても解除しない。
    expect(held(afterTurn1, "enemy:1")).toEqual(["ACT_MEM_ATTACK_DOWN/ALLY"]);
  });

  it("UT-R-TWR-05-019: a simultaneous wipe removes both formations' memory debuffs, and the next pair starts without them", () => {
    const recorder = new EventRecorder(createBattleId("B_1"));
    const battle = totalWar(
      [
        { units: [striker("ally:1")], memories: [debuff("MEM_A1")] },
        { units: [unit("ally:2", "ALLY")] },
      ],
      [
        { units: [fragile("enemy:1", "ENEMY")], memories: [debuff("MEM_E1")] },
        { units: [unit("enemy:2", "ENEMY")] },
      ],
      definitions(true),
    );

    const afterTurn2 = run(battle, 2, recorder);

    expect(eventsOf(recorder, "FormationDefeated").map((event) => event.payload.side)).toEqual([
      "ALLY",
      "ENEMY",
    ]);
    expect(eventsOf(recorder, "EffectExpired").map((event) => event.payload.battleUnitId)).toEqual([
      "ally:1",
      "enemy:1",
    ]);
    for (const id of ["ally:1", "ally:2", "enemy:1", "enemy:2"]) {
      expect(held(afterTurn2, id), id).toEqual([]);
      expect(findUnit(afterTurn2, id).markers.grants, id).toEqual([]);
    }
    expectRestorable(battle, afterTurn2, recorder);
  });

  it("UT-R-TWR-05-020: neither passives, counters nor memories react to the removals", () => {
    const recorder = new EventRecorder(createBattleId("B_1"));
    const battle = totalWar(
      [
        {
          units: [
            unit("ally:1", "ALLY", {
              unitDefinitionId: REMOVAL_REACTOR_UNIT,
              stats: { attack: 999 },
            }),
          ],
          memories: [memory("MEM_A1_ON_REMOVAL", "EffectExpired")],
        },
      ],
      [
        { units: [fragile("enemy:1", "ENEMY")], memories: [debuff("MEM_E1")] },
        { units: [unit("enemy:2", "ENEMY", { stats: { defense: 5000 } })] },
      ],
    );

    run(battle, 2, recorder);

    const [expired] = eventsOf(recorder, "EffectExpired");
    expect(expired?.payload.reason).toBe("SOURCE_FORMATION_ENDED");
    const later = recorder.getEvents().filter((event) => event.sequence > expired!.sequence);
    expect(later.map((event) => event.eventType)).not.toContain("PassiveActivated");
    expect(later.map((event) => event.eventType)).not.toContain("RuntimeCounterChanged");
    expect(memoryTriggers(later)).toEqual([]);
  });

  it("UT-R-TWR-05-021: a wipe that ends the battle removes nothing", () => {
    const recorder = new EventRecorder(createBattleId("B_1"));
    const battle = totalWar(
      [{ units: [striker("ally:1")] }],
      [{ units: [fragile("enemy:1", "ENEMY")], memories: [debuff("MEM_E1")] }],
    );

    const completed = run(battle, 1, recorder);

    expect(completed.status).toBe("COMPLETED");
    expect(held(completed, "ally:1")).toEqual(["ACT_MEM_ATTACK_DOWN/ENEMY"]);
    expect(eventsOf(recorder, "EffectExpired")).toEqual([]);
  });
});

describe("BattleResolutionInputs in TOTAL_WAR (決定B66〜B72)", () => {
  /** 作った索引の材料を、作った順に「陣営:ユニット/メモリー」で残す。 */
  function recordBuilds(): { readonly builds: string[]; readonly build: TriggerIndexBuilder } {
    const builds: string[] = [];
    const describeSource = ({ side, units, memories }: TriggerIndexSource) =>
      `${side}:${units.map((u) => u.battleUnitId).join()}/${memories.map((m) => m.memoryDefinitionId).join()}`;
    return {
      builds,
      build: (source) => {
        builds.push(describeSource(source));
        return createTriggerIndex(source);
      },
    };
  }

  it("UT-R-TWR-05-014 [R-TWR-05]: 出撃中の編成が変わらない間は、ターン・行動をまたいで同じ入力と索引を使い続ける", () => {
    const { builds, build } = recordBuilds();
    const battle = totalWar(
      [{ units: [unit("ally:1", "ALLY")], memories: [memory("MEM_A1", "TurnStarted")] }],
      [
        { units: [unit("enemy:1", "ENEMY")] },
        { units: [unit("enemy:2", "ENEMY")], memories: [memory("MEM_E2", "TurnStarted")] },
      ],
      definitions(),
      build,
    );

    const afterTurn3 = run(battle, 3, new EventRecorder(createBattleId("B_1")));

    expect(afterTurn3.status).toBe("RUNNING");
    expect(afterTurn3.resolutionInputs).toBe(battle.resolutionInputs);
    // 控えの編成は、出撃するまで索引を作らない。
    expect(builds).toEqual(["ALLY:ally:1/MEM_A1", "ENEMY:enemy:1/"]);
  });

  it("UT-R-TWR-05-015 [R-TWR-04, R-TWR-05]: 全滅が確定した陣営だけを空にし、出撃で作り直す。勝ち残った陣営の索引とメモリーは同じものを使う", () => {
    const { builds, build } = recordBuilds();
    const battle = totalWar(
      [{ units: [striker("ally:1")], memories: [memory("MEM_A1", "TurnStarted")] }],
      [
        { units: [fragile("enemy:1", "ENEMY")], memories: [memory("MEM_E1", "TurnStarted")] },
        {
          units: [unit("enemy:2", "ENEMY", { stats: { defense: 5000 } })],
          memories: [memory("MEM_E2", "TurnStarted")],
        },
      ],
      definitions(),
      build,
    );
    const recorder = new EventRecorder(createBattleId("B_1"));

    const wiped = run(battle, 1, recorder);

    const before = battle.resolutionInputs;
    expect(wiped.resolutionInputs.triggerIndexes.ENEMY).toBe(EMPTY_TRIGGER_INDEX);
    expect(wiped.resolutionInputs.memoriesBySide.ENEMY).toEqual([]);
    expect(wiped.resolutionInputs.triggerIndexes.ALLY).toBe(before.triggerIndexes.ALLY);
    // 旧状態の`Battle`が持つ索引は書き換わらない。
    expect(before.triggerIndexes.ENEMY.memoryEffects("TurnStarted")).toHaveLength(1);

    const deployed = advanceBattle(wiped, NO_RANDOM(), recorder).resolutionInputs;

    expect(deployed.triggerIndexes.ALLY).toBe(before.triggerIndexes.ALLY);
    expect(deployed.memoriesBySide.ALLY).toBe(before.memoriesBySide.ALLY);
    expect(
      deployed.triggerIndexes.ENEMY.memoryEffects("TurnStarted").map((e) => e.memoryDefinitionId),
    ).toEqual(["MEM_E2"]);
    expect(builds).toEqual(["ALLY:ally:1/MEM_A1", "ENEMY:enemy:1/MEM_E1", "ENEMY:enemy:2/MEM_E2"]);
  });

  it("UT-R-TWR-05-016 [R-TWR-04, R-TWR-05]: 両陣営が同時に交代するときは、出撃時メモリーの照合前に両方の索引を切り替える", () => {
    const { builds, build } = recordBuilds();
    const recorder = new EventRecorder(createBattleId("B_1"));
    let deployedWhenFirstMemory: number | undefined;
    const battle = totalWar(
      [
        {
          units: [
            unit("ally:1", "ALLY", {
              unitDefinitionId: ATTACKER_UNIT,
              stats: { attack: 999, defense: 0, maximumHp: 10 },
            }),
          ],
        },
        { units: [unit("ally:2", "ALLY")], memories: [memory("MEM_A2", "BattleStarted")] },
      ],
      [
        { units: [fragile("enemy:1", "ENEMY")] },
        // 装備の末尾だけが戦闘開始時に発動する。
        {
          units: [unit("enemy:2", "ENEMY")],
          memories: [memory("MEM_E2_TURN", "TurnStarted"), memory("MEM_E2", "BattleStarted")],
        },
      ],
      definitions(true),
      (source) => {
        const index = build(source);
        return {
          ...index,
          memoryEffects: (eventType) => {
            if (eventType === "FormationDeployed") {
              deployedWhenFirstMemory ??= builds.length;
            }
            return index.memoryEffects(eventType);
          },
        };
      },
    );

    const wiped = run(battle, 1, recorder);
    expect(wiped.resolutionInputs.triggerIndexes).toEqual({
      ALLY: EMPTY_TRIGGER_INDEX,
      ENEMY: EMPTY_TRIGGER_INDEX,
    });
    advanceBattle(wiped, NO_RANDOM(), recorder);

    expect(builds).toEqual([
      "ALLY:ally:1/",
      "ENEMY:enemy:1/",
      "ALLY:ally:2/MEM_A2",
      "ENEMY:enemy:2/MEM_E2_TURN,MEM_E2",
    ]);
    expect(deployedWhenFirstMemory).toBe(4);
    expect(memoryTriggers(eventsOfTurn(recorder, 2))).toEqual(["MEM_A2", "MEM_E2", "MEM_E2_TURN"]);
  });
});
