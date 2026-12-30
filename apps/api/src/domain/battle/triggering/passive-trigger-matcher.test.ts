import { describe, expect, it } from "vitest";
import { NO_TRIGGER_SKILL_USE } from "../targeting/trigger-primary-target.js";
import { createEmptyPassiveActivationGuard, recordActivation } from "./passive-activation-guard.js";
import type { TriggerCandidateEvent } from "./trigger-event.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import { createBattleUnitId, type BattleUnitId } from "../../shared/ids.js";
import { startCooldown } from "../model/cooldown-state.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import { createEffectInstanceId } from "../../shared/event-ids.js";
import {
  createEffectActionDefinitionId,
  createSkillDefinitionId,
  createUnitDefinitionId,
  type SkillDefinitionId,
  type UnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { FormationPosition } from "../model/formation-input.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import type { Side } from "../../shared/side.js";
import { createEffectSequence } from "../../catalog/definitions/effect-sequence.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { UnitDefinition } from "../../catalog/definitions/unit-definition.js";
import type { EventSelector } from "./trigger-selector-evaluator.js";
import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";
import { DomainValidationError } from "../../shared/errors.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";
import {
  detectPassiveCandidates as detect,
  type PassiveTriggerMatchInput,
} from "../../../testing/fixtures/indexed-resolution.js";

/** 契機のスキル使用を参照しないPSだけを扱う既定値で検出する。 */
const detectPassiveCandidates = (
  input: Omit<PassiveTriggerMatchInput, "effectActions" | "triggerSkillUse" | "dispatch">,
) =>
  detect({
    ...input,
    effectActions: new Map(),
    triggerSkillUse: NO_TRIGGER_SKILL_USE,
    dispatch: "DEFERRED",
  });

interface TriggerSpec {
  readonly eventType: string;
  readonly category: "FACT" | "TIMING";
  readonly sourceSelector: EventSelector;
  readonly targetSelector: EventSelector;
  readonly condition?: ConditionDefinition;
}

const LIMITS = { maximumAp: 3, maximumPp: 3, maximumExtraGauge: 100 };

function unit(
  id: string,
  side: Side,
  position: FormationPosition,
  unitDefinitionId: UnitDefinitionId,
  overrides: Partial<BattleUnit> = {},
): BattleUnit {
  const member: BattlePartyMember = {
    enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
    battleUnitId: createBattleUnitId(id),
    unitDefinitionId,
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
    },
  };
  return { ...createBattleUnit(member, side, LIMITS), currentPp: 3, ...overrides };
}

/** R-STS-02/03: 最小限のSTUN/FREEZE付与。 */
function statusEffectOf(statusKind: "STUN" | "FREEZE", holderId: BattleUnitId): AppliedEffect {
  const definitionId = createEffectActionDefinitionId(`ACT_${statusKind}`);
  return {
    effectInstanceId: createEffectInstanceId(`${statusKind}-1`),
    effectActionDefinitionId: definitionId,
    kindKey: effectKindKeyFromDefinitionId(definitionId),
    duplicate: true,
    sourceUnitId: holderId,
    targetUnitId: holderId,
    magnitude: 0,
    categories: ["BUFF"],
    statusKind,
    duration: {
      definition: {
        timeLimit: { unit: "ACTION", count: 1 },
        dispellable: true,
        linkedEffectGroupId: null,
      },
      timeLimitRemaining: 1,
    },
    appliedTurnNumber: 1,
  };
}

function unitDefinitionOf(
  id: UnitDefinitionId,
  passiveSkillDefinitionIds: readonly SkillDefinitionId[],
): UnitDefinition {
  return {
    unitDefinitionId: id,
    category: "PLAYABLE",
    attribute: "AGGRESSIVE",
    unitType: "PHYSICAL",
    role: "PHYSICAL_ATTACKER",
    positionAptitudes: ["FRONT", "BACK"],
    baseStats: {
      maximumHp: 100,
      attack: 10,
      defense: 10,
      criticalRate: 0.1,
      criticalDamageBonus: 0.5,
      affinityBonus: 0.25,
      subAffinityBonus: 0.15,
      actionSpeed: 10,
      maximumAp: 3,
      maximumPp: 3,
    },
    extraGaugeMaximum: 100,
    activeSkillDefinitionIds: [],
    passiveSkillDefinitionIds,
    extraSkillDefinitionId: createSkillDefinitionId("SKL_EX"),
    metadata: {
      displayName: "Test Unit",
      characterName: "Test Character",
      characterId: "CHAR_TEST",
      affiliations: [],
      tags: [],
    },
  };
}

function passiveSkillOf(
  id: string,
  trigger: TriggerSpec,
  activationCondition: ConditionDefinition = { kind: "TRUE" },
  steps: SkillDefinition["resolution"]["steps"] = [],
): SkillDefinition {
  return {
    skillDefinitionId: createSkillDefinitionId(id),
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    activationCondition,
    triggers: [
      {
        eventType: trigger.eventType,
        category: trigger.category,
        sourceSelector: trigger.sourceSelector,
        targetSelector: trigger.targetSelector,
        condition: trigger.condition ?? { kind: "TRUE" },
      },
    ],
    counterUpdates: [],
    resolution: { kind: "IMMEDIATE", targetBindings: [], steps },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {
      priorityAttack: false,
      simultaneousActivationLimited: false,
      exclusiveActivationGroupId: null,
      accuracy: { guaranteedHit: false },
      piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
    },
    metadata: { displayName: id, tags: [] },
  };
}

const UNIT_DEF_A = createUnitDefinitionId("UNIT_A");
const UNIT_DEF_B = createUnitDefinitionId("UNIT_B");

describe("detectPassiveCandidates", () => {
  it("UT-R-TEX-03-010: an existing eventType: UnitDefeated trigger also matches UnitBroken, so break counts as a defeat without changing any Catalog definition", () => {
    const skill = passiveSkillOf("SKL_ON_DEFEAT", {
      eventType: "UnitDefeated",
      category: "FACT",
      sourceSelector: "ANY",
      targetSelector: "ANY",
    });
    const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A);
    const unitDefinitions = new Map([
      [UNIT_DEF_A, unitDefinitionOf(UNIT_DEF_A, [skill.skillDefinitionId])],
    ]);
    const skillDefinitions = new Map([[skill.skillDefinitionId, skill]]);

    const candidates = detectPassiveCandidates({
      event: {
        eventType: "UnitBroken",
        category: "FACT",
        payload: { unitId: createBattleUnitId("ENEMY"), breakNumber: 1 },
      },
      units: [owner],
      unitDefinitions,
      skillDefinitions,
      activationGuard: createEmptyPassiveActivationGuard(),
    });

    expect(candidates.map((c) => c.skillDefinition.skillDefinitionId)).toEqual([
      skill.skillDefinitionId,
    ]);
  });

  it("UT-R-TEX-03-011: the reverse does not hold — an eventType: UnitBroken trigger is not matched by UnitDefeated", () => {
    const skill = passiveSkillOf("SKL_ON_BREAK", {
      eventType: "UnitBroken",
      category: "FACT",
      sourceSelector: "ANY",
      targetSelector: "ANY",
    });
    const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A);

    const candidates = detectPassiveCandidates({
      event: {
        eventType: "UnitDefeated",
        category: "FACT",
        payload: { unitId: createBattleUnitId("ENEMY") },
      },
      units: [owner],
      unitDefinitions: new Map([
        [UNIT_DEF_A, unitDefinitionOf(UNIT_DEF_A, [skill.skillDefinitionId])],
      ]),
      skillDefinitions: new Map([[skill.skillDefinitionId, skill]]),
      activationGuard: createEmptyPassiveActivationGuard(),
    });

    expect(candidates).toEqual([]);
  });

  it("UT-R-PS-01-120: matches candidates by eventType/category/selectors/condition without any per-eventType branching", () => {
    const skillTurn = passiveSkillOf("SKL_TURN", {
      eventType: "TurnStarted",
      category: "FACT",
      sourceSelector: "ANY",
      targetSelector: "ANY",
    });
    const skillEffect = passiveSkillOf("SKL_EFFECT", {
      eventType: "EffectApplied",
      category: "FACT",
      sourceSelector: "ANY",
      targetSelector: "ANY",
    });
    const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A);
    const unitDefinitions = new Map([
      [
        UNIT_DEF_A,
        unitDefinitionOf(UNIT_DEF_A, [skillTurn.skillDefinitionId, skillEffect.skillDefinitionId]),
      ],
    ]);
    const skillDefinitions = new Map([
      [skillTurn.skillDefinitionId, skillTurn],
      [skillEffect.skillDefinitionId, skillEffect],
    ]);

    const turnEvent: TriggerCandidateEvent = {
      eventType: "TurnStarted",
      category: "FACT",
      payload: {},
    };
    const effectEvent: TriggerCandidateEvent = {
      eventType: "EffectApplied",
      category: "FACT",
      payload: { effectActionKind: "APPLY_STATUS", status: "FREEZE" },
    };

    const guard = createEmptyPassiveActivationGuard();
    const turnCandidates = detectPassiveCandidates({
      event: turnEvent,
      units: [owner],
      unitDefinitions,
      skillDefinitions,
      activationGuard: guard,
    });
    const effectCandidates = detectPassiveCandidates({
      event: effectEvent,
      units: [owner],
      unitDefinitions,
      skillDefinitions,
      activationGuard: guard,
    });

    expect(turnCandidates.map((c) => c.skillDefinition.skillDefinitionId)).toEqual([
      skillTurn.skillDefinitionId,
    ]);
    expect(effectCandidates.map((c) => c.skillDefinition.skillDefinitionId)).toEqual([
      skillEffect.skillDefinitionId,
    ]);
  });

  it("UT-R-PS-01-121: EVENT_PAYLOAD condition lets a PS react specifically to a freeze status granted via EffectApplied", () => {
    const freezeReactor = passiveSkillOf("SKL_FREEZE_REACT", {
      eventType: "EffectApplied",
      category: "FACT",
      sourceSelector: "ANY",
      targetSelector: "SELF",
      condition: { kind: "EVENT_PAYLOAD", field: "status", op: "EQ", value: "FREEZE" },
    });
    const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A);
    const unitDefinitions = new Map([
      [UNIT_DEF_A, unitDefinitionOf(UNIT_DEF_A, [freezeReactor.skillDefinitionId])],
    ]);
    const skillDefinitions = new Map([[freezeReactor.skillDefinitionId, freezeReactor]]);

    const freezeEvent: TriggerCandidateEvent = {
      eventType: "EffectApplied",
      category: "FACT",
      targetUnitIds: [owner.battleUnitId],
      payload: { effectActionKind: "APPLY_STATUS", status: "FREEZE" },
    };
    const stunEvent: TriggerCandidateEvent = {
      eventType: "EffectApplied",
      category: "FACT",
      targetUnitIds: [owner.battleUnitId],
      payload: { effectActionKind: "APPLY_STATUS", status: "STUN" },
    };

    const guard = createEmptyPassiveActivationGuard();
    expect(
      detectPassiveCandidates({
        event: freezeEvent,
        units: [owner],
        unitDefinitions,
        skillDefinitions,
        activationGuard: guard,
      }),
    ).toHaveLength(1);
    expect(
      detectPassiveCandidates({
        event: stunEvent,
        units: [owner],
        unitDefinitions,
        skillDefinitions,
        activationGuard: guard,
      }),
    ).toHaveLength(0);
  });

  it("UT-R-PS-01-122: multiple PS on the same unit are ordered by Catalog definition order", () => {
    const skillFirst = passiveSkillOf("SKL_FIRST", {
      eventType: "TurnStarted",
      category: "FACT",
      sourceSelector: "ANY",
      targetSelector: "ANY",
    });
    const skillSecond = passiveSkillOf("SKL_SECOND", {
      eventType: "TurnStarted",
      category: "FACT",
      sourceSelector: "ANY",
      targetSelector: "ANY",
    });
    const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A);
    const unitDefinitions = new Map([
      [
        UNIT_DEF_A,
        unitDefinitionOf(UNIT_DEF_A, [skillFirst.skillDefinitionId, skillSecond.skillDefinitionId]),
      ],
    ]);
    const skillDefinitions = new Map([
      [skillFirst.skillDefinitionId, skillFirst],
      [skillSecond.skillDefinitionId, skillSecond],
    ]);

    const event: TriggerCandidateEvent = {
      eventType: "TurnStarted",
      category: "FACT",
      payload: {},
    };
    const candidates = detectPassiveCandidates({
      event,
      units: [owner],
      unitDefinitions,
      skillDefinitions,
      activationGuard: createEmptyPassiveActivationGuard(),
    });

    expect(candidates.map((c) => c.skillDefinition.skillDefinitionId)).toEqual([
      skillFirst.skillDefinitionId,
      skillSecond.skillDefinitionId,
    ]);
  });

  it("UT-R-PS-01-123: a defeated owner's PS is never a candidate", () => {
    const skill = passiveSkillOf("SKL_A", {
      eventType: "TurnStarted",
      category: "FACT",
      sourceSelector: "ANY",
      targetSelector: "ANY",
    });
    const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A, {
      currentHp: 0,
    });
    const unitDefinitions = new Map([
      [UNIT_DEF_A, unitDefinitionOf(UNIT_DEF_A, [skill.skillDefinitionId])],
    ]);
    const skillDefinitions = new Map([[skill.skillDefinitionId, skill]]);
    const event: TriggerCandidateEvent = {
      eventType: "TurnStarted",
      category: "FACT",
      payload: {},
    };

    expect(
      detectPassiveCandidates({
        event,
        units: [owner],
        unitDefinitions,
        skillDefinitions,
        activationGuard: createEmptyPassiveActivationGuard(),
      }),
    ).toHaveLength(0);
  });

  it("UT-R-PS-01-124: a charging owner's PS is excluded (チャージ中所有者のPS除外)", () => {
    const skill = passiveSkillOf("SKL_A", {
      eventType: "TurnStarted",
      category: "FACT",
      sourceSelector: "ANY",
      targetSelector: "ANY",
    });
    const chargeSkill = passiveSkillOf("SKL_CHARGE_HOLDER", {
      eventType: "TurnStarted",
      category: "FACT",
      sourceSelector: "ANY",
      targetSelector: "ANY",
    });
    const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A, {
      charge: { skill: chargeSkill, startedActionId: "ACTION_1" as never },
    });
    const unitDefinitions = new Map([
      [UNIT_DEF_A, unitDefinitionOf(UNIT_DEF_A, [skill.skillDefinitionId])],
    ]);
    const skillDefinitions = new Map([[skill.skillDefinitionId, skill]]);
    const event: TriggerCandidateEvent = {
      eventType: "TurnStarted",
      category: "FACT",
      payload: {},
    };

    expect(
      detectPassiveCandidates({
        event,
        units: [owner],
        unitDefinitions,
        skillDefinitions,
        activationGuard: createEmptyPassiveActivationGuard(),
      }),
    ).toHaveLength(0);
  });

  it("UT-R-PS-01-125 / R-PS-07: a PS already recorded as activated in the current scope is excluded (発動済みPS集合)", () => {
    const skill = passiveSkillOf("SKL_A", {
      eventType: "TurnStarted",
      category: "FACT",
      sourceSelector: "ANY",
      targetSelector: "ANY",
    });
    const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A);
    const unitDefinitions = new Map([
      [UNIT_DEF_A, unitDefinitionOf(UNIT_DEF_A, [skill.skillDefinitionId])],
    ]);
    const skillDefinitions = new Map([[skill.skillDefinitionId, skill]]);
    const event: TriggerCandidateEvent = {
      eventType: "TurnStarted",
      category: "FACT",
      payload: {},
    };
    const guard = recordActivation(
      createEmptyPassiveActivationGuard(),
      owner.battleUnitId,
      skill.skillDefinitionId,
    );

    expect(
      detectPassiveCandidates({
        event,
        units: [owner],
        unitDefinitions,
        skillDefinitions,
        activationGuard: guard,
      }),
    ).toHaveLength(0);
  });

  describe("R-PS-03 (Issue #946): a PS that cannot activate now is not a candidate, so it never takes a simultaneous activation slot", () => {
    const skill = passiveSkillOf("SKL_A", {
      eventType: "TurnStarted",
      category: "FACT",
      sourceSelector: "ANY",
      targetSelector: "ANY",
    });
    const unitDefinitions = new Map([
      [UNIT_DEF_A, unitDefinitionOf(UNIT_DEF_A, [skill.skillDefinitionId])],
    ]);
    const skillDefinitions = new Map([[skill.skillDefinitionId, skill]]);
    const event: TriggerCandidateEvent = {
      eventType: "TurnStarted",
      category: "FACT",
      payload: {},
    };
    const detect = (owner: BattleUnit) =>
      detectPassiveCandidates({
        event,
        units: [owner],
        unitDefinitions,
        skillDefinitions,
        activationGuard: createEmptyPassiveActivationGuard(),
      });
    const ownerId = createBattleUnitId("OWNER");

    it("UT-R-PS-01-161: a PS whose cooldown is still running is excluded", () => {
      const ready = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A);
      const { cooldowns } = startCooldown(
        ready.cooldowns,
        skill.skillDefinitionId,
        { unit: "TURN", count: 2 },
        { turnNumber: 1 },
      );
      expect(detect(ready)).toHaveLength(1);
      expect(detect({ ...ready, cooldowns })).toHaveLength(0);
    });

    it("UT-R-PS-01-162: a PS whose owner lacks the PP cost is excluded", () => {
      const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A, {
        currentPp: 0,
      });
      expect(detect(owner)).toHaveLength(0);
    });

    it("UT-R-PS-01-163: a stunned owner's PS is excluded", () => {
      const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A, {
        appliedEffects: [statusEffectOf("STUN", ownerId)],
      });
      expect(detect(owner)).toHaveLength(0);
    });

    it("UT-R-PS-01-164: a frozen owner's PS is excluded", () => {
      const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A, {
        appliedEffects: [statusEffectOf("FREEZE", ownerId)],
      });
      expect(detect(owner)).toHaveLength(0);
    });

    it("UT-R-PS-01-165 [R-PS-07]: a firstTriggerOnly PS that cannot activate stays as an ineligible candidate so its first trigger is still consumed", () => {
      const firstOnly: SkillDefinition = {
        ...skill,
        traits: { ...skill.traits, firstTriggerOnly: true },
      };
      const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A, {
        currentPp: 0,
      });
      const candidates = detectPassiveCandidates({
        event,
        units: [owner],
        unitDefinitions,
        skillDefinitions: new Map([[firstOnly.skillDefinitionId, firstOnly]]),
        activationGuard: createEmptyPassiveActivationGuard(),
      });
      expect(candidates).toHaveLength(1);
      expect(candidates[0]?.ineligible).toBe("INSUFFICIENT_PP");
      expect(
        detectPassiveCandidates({
          event,
          units: [{ ...owner, currentPp: 3 }],
          unitDefinitions,
          skillDefinitions: new Map([[firstOnly.skillDefinitionId, firstOnly]]),
          activationGuard: createEmptyPassiveActivationGuard(),
        })[0]?.ineligible,
      ).toBeUndefined();
    });
  });

  it("UT-R-PS-01-126 (regression): sourceSelector/targetSelector filter candidates across two units using only sourceUnitId, matching the shape production event-recorder.ts actually emits (sourceSide is never set)", () => {
    const allySourceSkill = passiveSkillOf("SKL_ALLY_SOURCE", {
      eventType: "DamageApplied",
      category: "FACT",
      sourceSelector: "ALLY",
      targetSelector: "ANY",
    });
    const allyOwner = unit("ALLY_OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A);
    const enemyOwner = unit("ENEMY_OWNER", "ENEMY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_B);
    const unitDefinitions = new Map([
      [UNIT_DEF_A, unitDefinitionOf(UNIT_DEF_A, [allySourceSkill.skillDefinitionId])],
      [UNIT_DEF_B, unitDefinitionOf(UNIT_DEF_B, [allySourceSkill.skillDefinitionId])],
    ]);
    const skillDefinitions = new Map([[allySourceSkill.skillDefinitionId, allySourceSkill]]);
    const event: TriggerCandidateEvent = {
      eventType: "DamageApplied",
      category: "FACT",
      sourceUnitId: allyOwner.battleUnitId,
      payload: {},
    };

    const candidates = detectPassiveCandidates({
      event,
      units: [allyOwner, enemyOwner],
      unitDefinitions,
      skillDefinitions,
      activationGuard: createEmptyPassiveActivationGuard(),
    });

    expect(candidates.map((c) => c.unit.battleUnitId)).toEqual([allyOwner.battleUnitId]);
  });

  it("UT-R-PS-01-130: a PS whose Skill activationCondition is not met is excluded even though its trigger matches", () => {
    const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A);
    const gatedSkill = passiveSkillOf(
      "SKL_GATED",
      { eventType: "TurnStarted", category: "FACT", sourceSelector: "ANY", targetSelector: "ANY" },
      { kind: "EVENT_PAYLOAD", field: "usable", op: "EQ", value: true },
    );
    const unitDefinitions = new Map([
      [UNIT_DEF_A, unitDefinitionOf(UNIT_DEF_A, [gatedSkill.skillDefinitionId])],
    ]);
    const skillDefinitions = new Map([[gatedSkill.skillDefinitionId, gatedSkill]]);

    const blockedEvent: TriggerCandidateEvent = {
      eventType: "TurnStarted",
      category: "FACT",
      payload: { usable: false },
    };
    const allowedEvent: TriggerCandidateEvent = {
      eventType: "TurnStarted",
      category: "FACT",
      payload: { usable: true },
    };
    const guard = createEmptyPassiveActivationGuard();

    expect(
      detectPassiveCandidates({
        event: blockedEvent,
        units: [owner],
        unitDefinitions,
        skillDefinitions,
        activationGuard: guard,
      }),
    ).toHaveLength(0);
    expect(
      detectPassiveCandidates({
        event: allowedEvent,
        units: [owner],
        unitDefinitions,
        skillDefinitions,
        activationGuard: guard,
      }),
    ).toHaveLength(1);
  });

  it("UT-R-PS-01-127: a reference to a missing UnitDefinition or SkillDefinition throws a clear DomainValidationError", () => {
    const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A);
    const event: TriggerCandidateEvent = {
      eventType: "TurnStarted",
      category: "FACT",
      payload: {},
    };
    expect(() =>
      detectPassiveCandidates({
        event,
        units: [owner],
        unitDefinitions: new Map(),
        skillDefinitions: new Map(),
        activationGuard: createEmptyPassiveActivationGuard(),
      }),
    ).toThrow(DomainValidationError);
  });

  it("UT-R-PS-01-131 (Issue #144, TRIGGER_POSITION_RELATION): a POSITION_RELATION trigger condition only candidates when the target is directly in front of the owner", () => {
    const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "BACK" }, UNIT_DEF_A);
    const allyInFront = unit("IN_FRONT", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_B);
    const allyElsewhere = unit("ELSEWHERE", "ALLY", { column: "CENTER", row: "FRONT" }, UNIT_DEF_B);
    const skill = passiveSkillOf("SKL_GUARD", {
      eventType: "UnitBeingAttacked",
      category: "TIMING",
      sourceSelector: "ENEMY",
      targetSelector: "ALLY",
      condition: {
        kind: "POSITION_RELATION",
        target: { kind: "TRIGGER_TARGET" },
        relation: "IN_FRONT_OF",
      },
    });
    const unitDefinitions = new Map([
      [UNIT_DEF_A, unitDefinitionOf(UNIT_DEF_A, [skill.skillDefinitionId])],
      [UNIT_DEF_B, unitDefinitionOf(UNIT_DEF_B, [])],
    ]);
    const skillDefinitions = new Map([[skill.skillDefinitionId, skill]]);
    const guard = createEmptyPassiveActivationGuard();

    const eventTargetingInFront: TriggerCandidateEvent = {
      eventType: "UnitBeingAttacked",
      category: "TIMING",
      sourceSide: "ENEMY",
      targetUnitIds: [allyInFront.battleUnitId],
      payload: {},
    };
    const eventTargetingElsewhere: TriggerCandidateEvent = {
      eventType: "UnitBeingAttacked",
      category: "TIMING",
      sourceSide: "ENEMY",
      targetUnitIds: [allyElsewhere.battleUnitId],
      payload: {},
    };

    expect(
      detectPassiveCandidates({
        event: eventTargetingInFront,
        units: [owner, allyInFront, allyElsewhere],
        unitDefinitions,
        skillDefinitions,
        activationGuard: guard,
      }),
    ).toHaveLength(1);
    expect(
      detectPassiveCandidates({
        event: eventTargetingElsewhere,
        units: [owner, allyInFront, allyElsewhere],
        unitDefinitions,
        skillDefinitions,
        activationGuard: guard,
      }),
    ).toHaveLength(0);
  });

  it("UT-R-PS-01-132 (Issue #144, TRIGGER_EXCLUSION_TIMING): a RESOLUTION_PHASE(negate: true) trigger condition excludes candidates only when the caller supplies the matching resolutionPhase", () => {
    const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A);
    const skill = passiveSkillOf("SKL_EXCLUDED_AT_TURN_START", {
      eventType: "EffectApplied",
      category: "FACT",
      sourceSelector: "ANY",
      targetSelector: "ENEMY",
      condition: { kind: "RESOLUTION_PHASE", phase: "TURN_START", negate: true },
    });
    const unitDefinitions = new Map([
      [UNIT_DEF_A, unitDefinitionOf(UNIT_DEF_A, [skill.skillDefinitionId])],
      [UNIT_DEF_B, unitDefinitionOf(UNIT_DEF_B, [])],
    ]);
    const skillDefinitions = new Map([[skill.skillDefinitionId, skill]]);
    const target = unit("TARGET", "ENEMY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_B);
    const event: TriggerCandidateEvent = {
      eventType: "EffectApplied",
      category: "FACT",
      targetUnitIds: [target.battleUnitId],
      payload: { category: "DEBUFF" },
    };
    const guard = createEmptyPassiveActivationGuard();

    expect(
      detectPassiveCandidates({
        event,
        units: [owner, target],
        unitDefinitions,
        skillDefinitions,
        activationGuard: guard,
      }),
    ).toHaveLength(1);
    expect(
      detectPassiveCandidates({
        event,
        units: [owner, target],
        unitDefinitions,
        skillDefinitions,
        activationGuard: guard,
        resolutionPhase: "TURN_START",
      }),
    ).toHaveLength(0);
  });

  it("UT-R-PS-01-037 (RES-004, Issue #171): a Skill activationCondition using ALIVE_UNIT_COUNT is evaluated against the caller-supplied units", () => {
    const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A);
    const ally = unit("ALLY_1", "ALLY", { column: "CENTER", row: "FRONT" }, UNIT_DEF_B);
    const skill = passiveSkillOf(
      "SKL_NEEDS_ALLY",
      { eventType: "TurnStarted", category: "FACT", sourceSelector: "ANY", targetSelector: "ANY" },
      { kind: "ALIVE_UNIT_COUNT", side: "ALLY", excludeSelf: true, op: "GT", value: 0 },
    );
    const unitDefinitions = new Map([
      [UNIT_DEF_A, unitDefinitionOf(UNIT_DEF_A, [skill.skillDefinitionId])],
      [UNIT_DEF_B, unitDefinitionOf(UNIT_DEF_B, [])],
    ]);
    const skillDefinitions = new Map([[skill.skillDefinitionId, skill]]);
    const event: TriggerCandidateEvent = {
      eventType: "TurnStarted",
      category: "FACT",
      payload: {},
    };
    const guard = createEmptyPassiveActivationGuard();

    expect(
      detectPassiveCandidates({
        event,
        units: [owner, ally],
        unitDefinitions,
        skillDefinitions,
        activationGuard: guard,
      }),
    ).toHaveLength(1);
    expect(
      detectPassiveCandidates({
        event,
        units: [owner],
        unitDefinitions,
        skillDefinitions,
        activationGuard: guard,
      }),
    ).toHaveLength(0);
  });

  it("UT-R-PS-01-038 (RES-004, Issue #171): a Skill activationCondition using TURN_NUMBER is evaluated against the caller-supplied turnNumber", () => {
    const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A);
    const skill = passiveSkillOf(
      "SKL_SKIPS_FIRST_TURN",
      { eventType: "TurnStarted", category: "FACT", sourceSelector: "ANY", targetSelector: "ANY" },
      { kind: "TURN_NUMBER", op: "NEQ", value: 1 },
    );
    const unitDefinitions = new Map([
      [UNIT_DEF_A, unitDefinitionOf(UNIT_DEF_A, [skill.skillDefinitionId])],
    ]);
    const skillDefinitions = new Map([[skill.skillDefinitionId, skill]]);
    const event: TriggerCandidateEvent = {
      eventType: "TurnStarted",
      category: "FACT",
      payload: {},
    };
    const guard = createEmptyPassiveActivationGuard();

    expect(
      detectPassiveCandidates({
        event,
        units: [owner],
        unitDefinitions,
        skillDefinitions,
        activationGuard: guard,
        turnNumber: 1,
      }),
    ).toHaveLength(0);
    expect(
      detectPassiveCandidates({
        event,
        units: [owner],
        unitDefinitions,
        skillDefinitions,
        activationGuard: guard,
        turnNumber: 2,
      }),
    ).toHaveLength(1);
  });
});

describe("detectPassiveCandidates: 発生元と必須情報 (決定A7)", () => {
  const owner = unit("OWNER", "ALLY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_A);
  const enemy = unit("ENEMY", "ENEMY", { column: "LEFT", row: "FRONT" }, UNIT_DEF_B);
  const onSource: SkillDefinition["resolution"]["steps"] = [
    { kind: "ACTION", target: { kind: "TRIGGER_SOURCE" }, actions: [] } as never,
  ];

  function detect(
    skill: SkillDefinition,
    event: Omit<TriggerCandidateEvent, "category">,
    units: readonly BattleUnit[] = [owner, enemy],
  ): readonly string[] {
    return detectPassiveCandidates({
      event: { ...event, category: "FACT" },
      units,
      unitDefinitions: new Map([
        [UNIT_DEF_A, unitDefinitionOf(UNIT_DEF_A, [skill.skillDefinitionId])],
        [UNIT_DEF_B, unitDefinitionOf(UNIT_DEF_B, [])],
      ]),
      skillDefinitions: new Map([[skill.skillDefinitionId, skill]]),
      activationGuard: createEmptyPassiveActivationGuard(),
    }).map((candidate) => candidate.skillDefinition.skillDefinitionId as string);
  }

  function fromEnemy(eventType: string): TriggerSpec {
    return { eventType, category: "FACT", sourceSelector: "ENEMY", targetSelector: "SELF" };
  }

  const applied = (categories: readonly string[]) => ({
    eventType: "EffectApplied",
    targetUnitIds: [owner.battleUnitId],
    payload: { categories },
  });

  it("UT-R-PS-01-168: メモリーによるデバフ・状態異常の付与は、陣営だけで成立する条件でも契機にならない", () => {
    const skill = passiveSkillOf("SKL_ON_EFFECT", fromEnemy("EffectApplied"));
    for (const categories of [["DEBUFF"], ["DEBUFF", "STATUS"]]) {
      expect(detect(skill, { ...applied(categories), sourceSide: "ENEMY" })).toEqual([]);
      expect(detect(skill, { ...applied(categories), sourceUnitId: enemy.battleUnitId })).toEqual([
        "SKL_ON_EFFECT",
      ]);
    }
    // 発生元を問わない条件でも、付与そのものへの反応は起こさない。
    const any = passiveSkillOf("SKL_ANY", {
      eventType: "EffectApplied",
      category: "FACT",
      sourceSelector: "ANY",
      targetSelector: "ANY",
    });
    expect(detect(any, { ...applied(["DEBUFF"]), sourceSide: "ENEMY" })).toEqual([]);
  });

  it("UT-R-PS-01-169: 既存の毒への統合と気絶の延長も、メモリーによる付与なら契機にならない", () => {
    for (const eventType of ["EffectMerged", "StunDurationChanged"]) {
      const skill = passiveSkillOf("SKL_ON_REGRANT", fromEnemy(eventType));
      const event = { eventType, targetUnitIds: [owner.battleUnitId], payload: {} };
      expect(detect(skill, { ...event, sourceSide: "ENEMY" }), eventType).toEqual([]);
      expect(detect(skill, { ...event, sourceUnitId: enemy.battleUnitId }), eventType).toEqual([
        "SKL_ON_REGRANT",
      ]);
    }
  });

  it("UT-R-PS-01-170: 陣営だけで成立する他の契機と、付与から派生した変化への反応は残す", () => {
    const onBuff = passiveSkillOf("SKL_ON_BUFF", fromEnemy("EffectApplied"));
    expect(detect(onBuff, { ...applied(["BUFF"]), sourceSide: "ENEMY" })).toEqual(["SKL_ON_BUFF"]);
    for (const eventType of ["CombatStatChanged", "EffectRemoved", "MarkerApplied"]) {
      const skill = passiveSkillOf("SKL_ON_CHANGE", fromEnemy(eventType));
      const event = { eventType, targetUnitIds: [owner.battleUnitId], payload: {} };
      expect(detect(skill, { ...event, sourceSide: "ENEMY" }), eventType).toEqual([
        "SKL_ON_CHANGE",
      ]);
    }
  });

  it("UT-R-PS-01-171: 解決に発生元ユニットが要るPSは、発生元が陣営だけなら候補にしない", () => {
    const needsSource = passiveSkillOf(
      "SKL_COUNTER",
      { ...fromEnemy("UnitDefeated"), targetSelector: "ANY" },
      { kind: "TRUE" },
      onSource,
    );
    const sideOnly = passiveSkillOf("SKL_SIDE_ONLY", {
      ...fromEnemy("UnitDefeated"),
      targetSelector: "ANY",
    });
    const defeat = { eventType: "UnitDefeated", targetUnitIds: [owner.battleUnitId], payload: {} };
    expect(detect(needsSource, { ...defeat, sourceSide: "ENEMY" })).toEqual([]);
    expect(detect(sideOnly, { ...defeat, sourceSide: "ENEMY" })).toEqual(["SKL_SIDE_ONLY"]);
    expect(detect(needsSource, { ...defeat, sourceUnitId: enemy.battleUnitId })).toEqual([
      "SKL_COUNTER",
    ]);
    // 発生元のユニットが既に盤面に居なければ、特定できないものとして扱う。
    expect(
      detect(needsSource, { ...defeat, sourceUnitId: enemy.battleUnitId, sourceSide: "ENEMY" }, [
        owner,
      ]),
    ).toEqual([]);
  });

  it("UT-R-PS-01-172: 必須情報の無い契機は、firstTriggerOnlyの最初の契機としても使い切らない", () => {
    const base = passiveSkillOf(
      "SKL_FIRST",
      { ...fromEnemy("UnitDefeated"), targetSelector: "ANY" },
      { kind: "TRUE" },
      onSource,
    );
    const skill = { ...base, traits: { ...base.traits, firstTriggerOnly: true as const } };
    expect(
      detect(skill, {
        eventType: "UnitDefeated",
        sourceSide: "ENEMY",
        targetUnitIds: [owner.battleUnitId],
        payload: {},
      }),
    ).toEqual([]);
  });

  it("UT-R-TGT-13-005: a PS that puts the trigger target first does not activate from a trigger without targets, and activates from one with targets", () => {
    const base = passiveSkillOf("SKL_INCLUDING", {
      eventType: "TurnStarted",
      category: "FACT",
      sourceSelector: "ANY",
      targetSelector: "ANY",
    });
    const resolution = createEffectSequence(
      {
        targetBindings: [
          {
            targetBindingId: "TGT_INCLUDING",
            selector: {
              kind: "SELECT",
              side: "ENEMY",
              count: 3,
              order: ["TRIGGER_TARGET_FIRST", "DEFAULT"],
            },
          },
        ],
        steps: [
          {
            kind: "ACTION",
            target: { kind: "BINDING", targetBindingId: "TGT_INCLUDING" },
            actions: [{ effectActionDefinitionId: "ACT_TEST" }],
          },
        ],
      },
      "resolution",
    );
    const skill: SkillDefinition = {
      ...base,
      triggers: [...base.triggers, { ...base.triggers[0]!, eventType: "DamageApplied" }],
      resolution: { kind: "IMMEDIATE", ...resolution },
    };

    expect(detect(skill, { eventType: "TurnStarted", payload: {} })).toEqual([]);
    expect(
      detect(skill, {
        eventType: "DamageApplied",
        sourceUnitId: owner.battleUnitId,
        targetUnitIds: [enemy.battleUnitId],
        payload: {},
      }),
    ).toEqual(["SKL_INCLUDING"]);
  });
});
