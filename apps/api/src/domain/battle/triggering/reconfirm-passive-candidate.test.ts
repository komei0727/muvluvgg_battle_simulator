import { describe, expect, it } from "vitest";
import { WITHOUT_TRIGGER_SKILL_USE } from "../../../testing/fixtures/passive-trigger-events.js";
import { reconfirmPassiveCandidate } from "./reconfirm-passive-candidate.js";
import { createEmptyPassiveActivationGuard, recordActivation } from "./passive-activation-guard.js";
import type { PassiveCandidate } from "./passive-candidate.js";
import type { TriggerCandidateEvent } from "./trigger-event.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import { createBattleUnitId } from "../../shared/ids.js";
import {
  createRuntimeCounterId,
  createSkillDefinitionId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import type { Side } from "../../shared/side.js";
import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import { startCooldown } from "../model/cooldown-state.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import { createEffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import { createEffectInstanceId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";

const LIMITS = { maximumAp: 3, maximumPp: 3, maximumExtraGauge: 100 };
const POSITION = { column: "LEFT", row: "FRONT" } as const;

function owner(side: Side, overrides: Partial<BattleUnit> = {}): BattleUnit {
  const member: BattlePartyMember = {
    enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
    battleUnitId: createBattleUnitId("OWNER"),
    unitDefinitionId: createUnitDefinitionId("UNIT_A"),
    attribute: "AGGRESSIVE",
    position: POSITION,
    globalCoordinate: toGlobalCoordinate(side, POSITION),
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

/** R-STS-01/02/03: a minimal STUN/FREEZE `AppliedEffect` fixture. */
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

interface SkillOverrides {
  readonly amount?: number;
  readonly activationCondition?: ConditionDefinition;
  readonly triggerCondition?: ConditionDefinition;
}

function skillOf(overrides: SkillOverrides = {}): SkillDefinition {
  return {
    skillDefinitionId: createSkillDefinitionId("SKL_A"),
    skillType: "PS",
    cost: { resource: "PP", amount: overrides.amount ?? 1 },
    activationCondition: overrides.activationCondition ?? { kind: "TRUE" },
    triggers: [
      {
        eventType: "TurnStarted",
        category: "FACT",
        sourceSelector: "ANY",
        targetSelector: "ANY",
        condition: overrides.triggerCondition ?? {
          kind: "EVENT_PAYLOAD",
          field: "ready",
          op: "EQ",
          value: true,
        },
      },
    ],
    counterUpdates: [],
    resolution: { kind: "IMMEDIATE", targetBindings: [], steps: [] },
    cooldown: { unit: "ACTION", count: 2 },
    traits: {
      priorityAttack: false,
      simultaneousActivationLimited: false,
      exclusiveActivationGroupId: null,
      accuracy: { guaranteedHit: false },
      piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
    },
    metadata: { displayName: "Test", tags: [] },
  };
}

function candidateOf(unit: BattleUnit, skill: SkillDefinition): PassiveCandidate {
  const trigger = skill.triggers[0];
  if (trigger === undefined) {
    throw new Error("test skill must declare at least one trigger");
  }
  return {
    unit,
    skillDefinition: skill,
    trigger,
    definitionIndex: 0,
    ...WITHOUT_TRIGGER_SKILL_USE,
  };
}

const READY_EVENT: TriggerCandidateEvent = {
  eventType: "TurnStarted",
  category: "FACT",
  payload: { ready: true },
};

describe("reconfirmPassiveCandidate", () => {
  it("UT-R-PS-04-001: a still-valid candidate is confirmed", () => {
    const unit = owner("ALLY");
    const candidate = candidateOf(unit, skillOf());
    expect(
      reconfirmPassiveCandidate(candidate, unit, READY_EVENT, createEmptyPassiveActivationGuard()),
    ).toEqual({ ok: true });
  });

  it("UT-R-PS-04-002: a defeated owner discards the candidate with reason OWNER_DEFEATED (所有者が戦闘可能でない)", () => {
    const unit = owner("ALLY", { currentHp: 0 });
    const candidate = candidateOf(unit, skillOf());
    expect(
      reconfirmPassiveCandidate(candidate, unit, READY_EVENT, createEmptyPassiveActivationGuard()),
    ).toEqual({ ok: false, reason: "OWNER_DEFEATED" });
  });

  it("UT-R-PS-04-003: a charging owner discards the candidate with reason OWNER_CHARGING (チャージ中)", () => {
    const chargeSkill = skillOf();
    const unit = owner("ALLY", {
      charge: { skill: chargeSkill, startedActionId: "ACTION_1" as never },
    });
    const candidate = candidateOf(unit, skillOf());
    expect(
      reconfirmPassiveCandidate(candidate, unit, READY_EVENT, createEmptyPassiveActivationGuard()),
    ).toEqual({ ok: false, reason: "OWNER_CHARGING" });
  });

  it("UT-R-STS-02-006 (R-STS-02 'AS、PS、EXスキルを新たに使用できない'): a stunned owner discards the candidate with reason OWNER_STUNNED", () => {
    const unit = owner("ALLY", {
      appliedEffects: [statusEffectOf("STUN", createBattleUnitId("OWNER"))],
    });
    const candidate = candidateOf(unit, skillOf());
    expect(
      reconfirmPassiveCandidate(candidate, unit, READY_EVENT, createEmptyPassiveActivationGuard()),
    ).toEqual({ ok: false, reason: "OWNER_STUNNED" });
  });

  it("UT-R-STS-03-017 (R-STS-03 'AS、PS、EXスキルを使用できない'): a frozen owner discards the candidate with reason OWNER_FROZEN", () => {
    const unit = owner("ALLY", {
      appliedEffects: [statusEffectOf("FREEZE", createBattleUnitId("OWNER"))],
    });
    const candidate = candidateOf(unit, skillOf());
    expect(
      reconfirmPassiveCandidate(candidate, unit, READY_EVENT, createEmptyPassiveActivationGuard()),
    ).toEqual({ ok: false, reason: "OWNER_FROZEN" });
  });

  it("UT-R-PS-04-004: insufficient PP discards the candidate with reason INSUFFICIENT_PP", () => {
    const unit = owner("ALLY", { currentPp: 0 });
    const candidate = candidateOf(unit, skillOf({ amount: 1 }));
    expect(
      reconfirmPassiveCandidate(candidate, unit, READY_EVENT, createEmptyPassiveActivationGuard()),
    ).toEqual({ ok: false, reason: "INSUFFICIENT_PP" });
  });

  it("UT-R-PS-04-005: a positive cooldown remaining discards the candidate with reason COOLING_DOWN", () => {
    const skill = skillOf();
    const unit = owner("ALLY");
    const { cooldowns } = startCooldown(unit.cooldowns, skill.skillDefinitionId, skill.cooldown, {
      actionId: "OTHER_ACTION" as never,
    });
    const cooling = { ...unit, cooldowns };
    const candidate = candidateOf(cooling, skill);
    expect(
      reconfirmPassiveCandidate(
        candidate,
        cooling,
        READY_EVENT,
        createEmptyPassiveActivationGuard(),
      ),
    ).toEqual({ ok: false, reason: "COOLING_DOWN" });
  });

  it("UT-R-PS-04-006: a trigger condition that no longer holds discards the candidate with reason CONDITION_NOT_MET (条件変化)", () => {
    const unit = owner("ALLY");
    const candidate = candidateOf(unit, skillOf());
    const staleEvent: TriggerCandidateEvent = {
      eventType: "TurnStarted",
      category: "FACT",
      payload: { ready: false },
    };
    expect(
      reconfirmPassiveCandidate(candidate, unit, staleEvent, createEmptyPassiveActivationGuard()),
    ).toEqual({ ok: false, reason: "CONDITION_NOT_MET" });
  });

  it("UT-R-PS-04-008: a Skill activationCondition that no longer holds discards the candidate with reason CONDITION_NOT_MET, even though the trigger condition still holds", () => {
    const unit = owner("ALLY");
    const skill = skillOf({
      activationCondition: { kind: "EVENT_PAYLOAD", field: "usable", op: "EQ", value: true },
    });
    const candidate = candidateOf(unit, skill);
    const event: TriggerCandidateEvent = {
      eventType: "TurnStarted",
      category: "FACT",
      payload: { ready: true, usable: false },
    };
    expect(
      reconfirmPassiveCandidate(candidate, unit, event, createEmptyPassiveActivationGuard()),
    ).toEqual({ ok: false, reason: "CONDITION_NOT_MET" });
  });

  it("UT-R-PS-04-007 [R-PS-04, R-PS-07] / R-PS-07: already-activated-in-scope discards the candidate with reason ALREADY_ACTIVATED", () => {
    const skill = skillOf();
    const unit = owner("ALLY");
    const candidate = candidateOf(unit, skill);
    const guard = recordActivation(
      createEmptyPassiveActivationGuard(),
      unit.battleUnitId,
      skill.skillDefinitionId,
    );
    expect(reconfirmPassiveCandidate(candidate, unit, READY_EVENT, guard)).toEqual({
      ok: false,
      reason: "ALREADY_ACTIVATED",
    });
  });

  it("UT-R-PS-04-009 (Issue #144, TRIGGER_POSITION_RELATION): reconfirmation re-evaluates POSITION_RELATION with the same getUnit lookup as candidate detection, discarding a target that became defeated in the meantime", () => {
    const unit = owner("ALLY", {
      position: { column: "LEFT", row: "BACK" },
      globalCoordinate: toGlobalCoordinate("ALLY", { column: "LEFT", row: "BACK" }),
    });
    const positionSkill = skillOf({
      activationCondition: { kind: "TRUE" },
    });
    const skill: SkillDefinition = {
      ...positionSkill,
      triggers: [
        {
          eventType: "TurnStarted",
          category: "FACT",
          sourceSelector: "ANY",
          targetSelector: "ANY",
          condition: {
            kind: "POSITION_RELATION",
            target: { kind: "TRIGGER_TARGET" },
            relation: "IN_FRONT_OF",
          },
        },
      ],
    };
    const candidate = candidateOf(unit, skill);
    const targetUnitId = createBattleUnitId("ALLY_IN_FRONT");
    const event: TriggerCandidateEvent = {
      eventType: "TurnStarted",
      category: "FACT",
      targetUnitIds: [targetUnitId],
      payload: {},
    };
    const aliveTarget = {
      ...owner("ALLY", {
        position: { column: "LEFT", row: "FRONT" },
        globalCoordinate: toGlobalCoordinate("ALLY", { column: "LEFT", row: "FRONT" }),
      }),
      battleUnitId: targetUnitId,
    };
    const defeatedTarget = { ...aliveTarget, currentHp: 0 };

    expect(
      reconfirmPassiveCandidate(
        candidate,
        unit,
        event,
        createEmptyPassiveActivationGuard(),
        (id) => (id === targetUnitId ? aliveTarget : undefined),
      ),
    ).toEqual({ ok: true });
    expect(
      reconfirmPassiveCandidate(
        candidate,
        unit,
        event,
        createEmptyPassiveActivationGuard(),
        (id) => (id === targetUnitId ? defeatedTarget : undefined),
      ),
    ).toEqual({ ok: false, reason: "CONDITION_NOT_MET" });
  });

  it("UT-R-PS-04-010 (Issue #144, TRIGGER_EXCLUSION_TIMING): reconfirmation re-evaluates RESOLUTION_PHASE with the same resolutionPhase as candidate detection", () => {
    const unit = owner("ALLY");
    const skill: SkillDefinition = {
      ...skillOf(),
      triggers: [
        {
          eventType: "TurnStarted",
          category: "FACT",
          sourceSelector: "ANY",
          targetSelector: "ANY",
          condition: { kind: "RESOLUTION_PHASE", phase: "TURN_START", negate: true },
        },
      ],
    };
    const candidate = candidateOf(unit, skill);
    const event: TriggerCandidateEvent = {
      eventType: "TurnStarted",
      category: "FACT",
      payload: {},
    };

    expect(
      reconfirmPassiveCandidate(
        candidate,
        unit,
        event,
        createEmptyPassiveActivationGuard(),
        undefined,
        undefined,
      ),
    ).toEqual({ ok: true });
    expect(
      reconfirmPassiveCandidate(
        candidate,
        unit,
        event,
        createEmptyPassiveActivationGuard(),
        undefined,
        "TURN_START",
      ),
    ).toEqual({ ok: false, reason: "CONDITION_NOT_MET" });
  });

  it("UT-R-PS-04-014 (RES-004, Issue #171): reconfirmation re-evaluates a Skill activationCondition using ALIVE_UNIT_COUNT with the caller-supplied units", () => {
    const unit = owner("ALLY");
    const skill = skillOf({
      activationCondition: {
        kind: "ALIVE_UNIT_COUNT",
        side: "ALLY",
        excludeSelf: true,
        op: "GT",
        value: 0,
      },
    });
    const candidate = candidateOf(unit, skill);
    const ally = { ...owner("ALLY"), battleUnitId: createBattleUnitId("ALLY_1") };

    expect(
      reconfirmPassiveCandidate(
        candidate,
        unit,
        READY_EVENT,
        createEmptyPassiveActivationGuard(),
        undefined,
        undefined,
        [unit, ally],
      ),
    ).toEqual({ ok: true });
    expect(
      reconfirmPassiveCandidate(
        candidate,
        unit,
        READY_EVENT,
        createEmptyPassiveActivationGuard(),
        undefined,
        undefined,
        [unit],
      ),
    ).toEqual({ ok: false, reason: "CONDITION_NOT_MET" });
  });

  it("UT-R-PS-04-015 (RES-004, Issue #171): reconfirmation re-evaluates a Skill activationCondition using TURN_NUMBER with the caller-supplied turnNumber", () => {
    const unit = owner("ALLY");
    const skill = skillOf({
      activationCondition: { kind: "TURN_NUMBER", op: "NEQ", value: 1 },
    });
    const candidate = candidateOf(unit, skill);

    expect(
      reconfirmPassiveCandidate(
        candidate,
        unit,
        READY_EVENT,
        createEmptyPassiveActivationGuard(),
        undefined,
        undefined,
        undefined,
        2,
      ),
    ).toEqual({ ok: true });
    expect(
      reconfirmPassiveCandidate(
        candidate,
        unit,
        READY_EVENT,
        createEmptyPassiveActivationGuard(),
        undefined,
        undefined,
        undefined,
        1,
      ),
    ).toEqual({ ok: false, reason: "CONDITION_NOT_MET" });
  });

  /**
   * R-ATM-01「検出は各イベント発行時点の状態で照合する」: `trigger.condition`の
   * `RUNTIME_COUNTER`は「counterがNに到達した」という検出時点の一過性の事実を
   * ゲートにするため、再確認では候補検出時のスナップショット（`candidate.unit`）で
   * 判定する。保留中も状態保守（counter加算）は即時に進むため（R-ATM-01）、
   * 最新値で再評価すると多段ヒットで到達直後にもう1回加算された候補が黙って
   * 破棄される。
   */
  it("UT-R-PS-04-019: a trigger condition RUNTIME_COUNTER is re-evaluated against the candidate-detection snapshot, so a counter that advanced past the gate while pending still confirms", () => {
    const counter = createRuntimeCounterId("CRIT_COUNT");
    const skill = skillOf({
      triggerCondition: { kind: "RUNTIME_COUNTER", counter, op: "EQ", value: 4 },
    });
    const countersAt = (value: number) => ({
      [skill.skillDefinitionId]: { [counter]: { value, carry: 0 } },
    });
    const detected = owner("ALLY", { skillCounters: countersAt(4) });
    const candidate = candidateOf(detected, skill);
    const current = owner("ALLY", { skillCounters: countersAt(5) });

    expect(
      reconfirmPassiveCandidate(
        candidate,
        current,
        READY_EVENT,
        createEmptyPassiveActivationGuard(),
      ),
    ).toEqual({ ok: true });
  });

  /**
   * Q-CAT-EFF-22「`activationCondition`へ置くのはR-PS-04の発動直前再確認を通すため」:
   * 相互排他はここのライブ再評価に依存するため、スナップショット化は
   * `trigger.condition`だけに限る。
   */
  it("UT-R-PS-04-020 (Q-CAT-EFF-22): a Skill activationCondition RUNTIME_COUNTER stays live, discarding a candidate whose counter changed while pending", () => {
    const counter = createRuntimeCounterId("CRIT_COUNT");
    const skill = skillOf({
      activationCondition: { kind: "RUNTIME_COUNTER", counter, op: "EQ", value: 4 },
    });
    const countersAt = (value: number) => ({
      [skill.skillDefinitionId]: { [counter]: { value, carry: 0 } },
    });
    const detected = owner("ALLY", { skillCounters: countersAt(4) });
    const candidate = candidateOf(detected, skill);
    const current = owner("ALLY", { skillCounters: countersAt(5) });

    expect(
      reconfirmPassiveCandidate(
        candidate,
        current,
        READY_EVENT,
        createEmptyPassiveActivationGuard(),
      ),
    ).toEqual({ ok: false, reason: "CONDITION_NOT_MET" });
  });

  /**
   * R-PS-01／R-PS-04: 最大HP比のtrigger条件は、イベント発行時点の最大HPで判定する。
   * 検出から発動までに最大HPが増えても（R-TEX-04のブレイク強化）、成立済みの跨ぎ・
   * 被弾比率は取り消さない。PPや所有者の生存は従来どおり再確認時点の状態で見る。
   */
  describe("maximum-HP denominators stay at the event time", () => {
    const grownMaximumHp = (unit: BattleUnit): BattleUnit => ({
      ...unit,
      combatStats: { ...unit.combatStats, maximumHp: 200 },
    });
    const reconfirmWithGrownMaximumHp = (
      triggerCondition: ConditionDefinition,
      payload: Record<string, unknown>,
      currentOverrides: Partial<BattleUnit> = {},
    ) => {
      const detected = owner("ALLY");
      const current = { ...grownMaximumHp(owner("ALLY")), ...currentOverrides };
      const candidate = candidateOf(detected, skillOf({ triggerCondition }));
      return reconfirmPassiveCandidate(
        candidate,
        current,
        {
          eventType: "HitPointReduced",
          category: "FACT",
          payload,
          targetUnitIds: [detected.battleUnitId],
          targetMaximumHp: { [detected.battleUnitId]: 100 },
        },
        createEmptyPassiveActivationGuard(),
        () => current,
      );
    };
    const crossedHalf: ConditionDefinition = {
      kind: "HP_RATIO_CROSSED",
      threshold: 0.5,
      direction: "DOWN",
    };
    const tookTenPercent: ConditionDefinition = {
      kind: "DAMAGE_MAX_HP_RATIO",
      field: "hitPointDamage",
      op: "GTE",
      value: 0.1,
    };

    it("UT-R-PS-04-026 [R-PS-01, R-TEX-04]: HP_RATIO_CROSSED and DAMAGE_MAX_HP_RATIO keep the event-time maximum HP after it grows while pending", () => {
      // 最大HP 100 で 55 → 0（50%を跨ぐ）。最新の最大HP 200 で割ると被弾前は27.5%に見える。
      expect(reconfirmWithGrownMaximumHp(crossedHalf, { hpBefore: 55, hpAfter: 0 })).toEqual({
        ok: true,
      });
      // 最大HP 100 で 10ダメージ = 10%。最新の最大HP 200 で割ると5%に見える。
      expect(reconfirmWithGrownMaximumHp(tookTenPercent, { hitPointDamage: 10 })).toEqual({
        ok: true,
      });
    });

    it("UT-R-PS-04-027 [R-PS-04]: PP and the owner's survival are still checked against the latest state", () => {
      expect(
        reconfirmWithGrownMaximumHp(crossedHalf, { hpBefore: 55, hpAfter: 0 }, { currentPp: 0 }),
      ).toEqual({ ok: false, reason: "INSUFFICIENT_PP" });
      expect(
        reconfirmWithGrownMaximumHp(crossedHalf, { hpBefore: 55, hpAfter: 0 }, { currentHp: 0 }),
      ).toEqual({ ok: false, reason: "OWNER_DEFEATED" });
    });
  });
});

describe("reconfirmPassiveCandidate: 必須情報 (決定A7-2・B28)", () => {
  const holder = owner("ALLY");
  const attacker = { ...owner("ENEMY"), battleUnitId: createBattleUnitId("ATTACKER") };
  const candidate: PassiveCandidate = {
    ...candidateOf(holder, skillOf({ triggerCondition: { kind: "TRUE" } })),
    requirements: new Set(["SOURCE_UNIT"]),
  };
  const event: TriggerCandidateEvent = {
    eventType: "DamageApplied",
    category: "FACT",
    sourceUnitId: attacker.battleUnitId,
    targetUnitIds: [holder.battleUnitId],
    payload: {},
  };
  const reconfirmOn = (board: readonly BattleUnit[]) =>
    reconfirmPassiveCandidate(candidate, holder, event, createEmptyPassiveActivationGuard(), (id) =>
      board.find((unit) => unit.battleUnitId === id),
    );

  it("UT-R-PS-04-028: 検出後に発生元ユニットが盤面から失われた候補は、発動直前に破棄する", () => {
    expect(reconfirmOn([holder, attacker])).toEqual({ ok: true });
    expect(reconfirmOn([holder])).toEqual({
      ok: false,
      reason: "REQUIRED_CONTEXT_UNAVAILABLE",
      missingContext: "SOURCE_UNIT",
    });
  });

  it("UT-R-PS-04-029: 戦闘不能の発生元は盤面に残るため、必須情報の欠落として扱わない", () => {
    expect(reconfirmOn([holder, { ...attacker, currentHp: 0 }])).toEqual({ ok: true });
  });
});
