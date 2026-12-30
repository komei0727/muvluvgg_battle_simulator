import { describe, expect, it } from "vitest";
import {
  isActivationConditionMet,
  isCoolingDown,
  isExUsable,
  selectAsCandidate,
} from "./action-selection-policy.js";
// Test-only: exercises the real ActivationConditionEvaluator (domain/battle/resolution) the same
// way action-phase-resolver.ts injects it in production. domain/battle/action itself must not
// depend on domain/battle/resolution (module boundary, eslint.config.mjs); test files are exempt.
import { evaluateActivationCondition } from "../resolution/activation-condition-evaluator.js";
import {
  createBattleUnit,
  type BattleUnit,
  type BattleUnitResourceLimits,
} from "../model/battle-unit.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import { createBattleUnitId } from "../../shared/ids.js";
import {
  createSkillDefinitionId,
  createTargetBindingId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { FormationPosition } from "../model/formation-input.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import type { Side } from "../../shared/side.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { TargetSelectorDefinition } from "../../catalog/definitions/target-selector-definition.js";
import { DomainValidationError } from "../../shared/errors.js";
import { attractionEffect } from "../../../testing/fixtures/attraction.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";

const LIMITS: BattleUnitResourceLimits = { maximumAp: 3, maximumPp: 3, maximumExtraGauge: 100 };

function unit(
  id: string,
  side: Side,
  position: FormationPosition,
  overrides: Partial<BattleUnit> = {},
): BattleUnit {
  const member: BattlePartyMember = {
    enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
    battleUnitId: createBattleUnitId(id),
    unitDefinitionId: createUnitDefinitionId("UNIT_001"),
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
  return { ...createBattleUnit(member, side, LIMITS), ...overrides };
}

const ENEMY_SELECTOR: TargetSelectorDefinition = {
  kind: "SELECT",
  side: "ENEMY",
  count: 1,
  filters: [],
  order: ["DEFAULT"],
  includeDefeated: false,
};

/** production の splash binding と同じ形（R-TGT-04）。基準対象の隣が空なら0件になる。 */
const ADJACENT_TO_BASE_SELECTOR: TargetSelectorDefinition = {
  kind: "BINDING_DERIVED",
  base: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_BASE") },
  area: { kind: "ADJACENT_ORTHOGONAL" },
  side: "ENEMY",
  filters: [],
  order: ["DEFAULT"],
  includeDefeated: false,
};

function asSkill(
  id: string,
  apCost: number,
  overrides: Partial<SkillDefinition> = {},
): SkillDefinition {
  return {
    skillDefinitionId: createSkillDefinitionId(id),
    skillType: "AS",
    cost: { resource: "AP", amount: apCost },
    activationCondition: { kind: "TRUE" },
    triggers: [],
    counterUpdates: [],
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: [
        { targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_SELECTOR },
      ],
      steps: [],
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {
      priorityAttack: false,
      simultaneousActivationLimited: false,
      exclusiveActivationGroupId: null,
      accuracy: { guaranteedHit: false },
      piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
    },
    metadata: { displayName: id, tags: [] },
    ...overrides,
  };
}

describe("selectAsCandidate", () => {
  it("UT-R-ACT-02-001: selects the first AS in definition order that is usable", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }, { currentAp: 3 });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const skillA = asSkill("SKL_A", 1);
    const skillB = asSkill("SKL_B", 1);

    const result = selectAsCandidate([skillA, skillB], actor, [actor, enemy]);

    expect(result).toEqual({ kind: "SKILL", skill: skillA });
  });

  it("UT-R-ACT-02-002: skips a skill whose AP cost exceeds the actor's current AP", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }, { currentAp: 1 });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const tooExpensive = asSkill("SKL_EXPENSIVE", 2);
    const affordable = asSkill("SKL_CHEAP", 1);

    const result = selectAsCandidate([tooExpensive, affordable], actor, [actor, enemy]);

    expect(result).toEqual({ kind: "SKILL", skill: affordable });
  });

  it("UT-R-ACT-02-003 / SCN-BTL-006 [R-ACT-02] partial: skips a skill with no resolvable target and selects the next candidate", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }, { currentAp: 3 });
    // No ENEMY units at all: the enemy-target selector resolves to zero candidates.
    const noTarget = asSkill("SKL_NO_TARGET", 1);
    const usable = asSkill("SKL_USABLE", 1, {
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [],
        steps: [],
      },
    });

    const result = selectAsCandidate([noTarget, usable], actor, [actor]);

    expect(result).toEqual({ kind: "SKILL", skill: usable });
  });

  it("UT-R-TGT-11-008 [R-TGT-11, R-ACT-02]: judges an AS with a RANDOM binding usable from its candidates alone — action selection has no random source and draws nothing", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }, { currentAp: 3 });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const randomBinding = {
      resolution: {
        kind: "IMMEDIATE" as const,
        targetBindings: [
          {
            targetBindingId: createTargetBindingId("TGT_1"),
            selector: { ...ENEMY_SELECTOR, order: ["RANDOM" as const] },
          },
        ],
        steps: [],
      },
    };
    const randomAttack = asSkill("SKL_RANDOM", 1, randomBinding);

    expect(selectAsCandidate([randomAttack], actor, [actor, enemy])).toEqual({
      kind: "SKILL",
      skill: randomAttack,
    });
    // 候補が0体なら、抽選する束縛でも従来どおり発動不能（R-TGT-01 #4）。
    expect(selectAsCandidate([randomAttack], actor, [actor])).toEqual({ kind: "WAIT" });
  });

  it("UT-R-ACT-02-004: waits when no AS candidate is usable", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }, { currentAp: 3 });
    const noTarget = asSkill("SKL_NO_TARGET", 1);

    const result = selectAsCandidate([noTarget], actor, [actor]);

    expect(result).toEqual({ kind: "WAIT" });
  });

  it("UT-R-ACT-02-005: waits when there are no AS candidates at all", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }, { currentAp: 3 });

    const result = selectAsCandidate([], actor, [actor]);

    expect(result).toEqual({ kind: "WAIT" });
  });

  it("UT-ACTION-SELECTION-POLICY-001: throws for an unsupported activationCondition kind (RUNTIME_COUNTER/TURN_NUMBER/etc. are PS trigger/activation scope)", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }, { currentAp: 3 });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const conditional = asSkill("SKL_CONDITIONAL", 1, {
      activationCondition: { kind: "MARKER_PRESENT", markerId: "MARKER_X" } as never,
    });

    expect(() => selectAsCandidate([conditional], actor, [actor, enemy])).toThrow(
      DomainValidationError,
    );
  });

  it("UT-R-ACT-02-009 (CAP_ACTION_ACTIVATION_CONDITION, Issue #180): skips an AS whose SELF TARGET_STATE activationCondition is unmet and selects the next candidate", () => {
    const actor = unit(
      "ACTOR",
      "ALLY",
      { column: "LEFT", row: "FRONT" },
      { currentAp: 3, currentHp: 15 },
    );
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    // Mirrors SKL_LILY_HERO_AS1's production shape: NOT(SELF HP_RATIO < 0.2).
    const requiresHighHp = asSkill("SKL_REQUIRES_HIGH_HP", 1, {
      activationCondition: {
        kind: "NOT",
        condition: {
          kind: "TARGET_STATE",
          target: { kind: "SELF" },
          field: "HP_RATIO",
          op: "LT",
          value: 0.2,
        },
      },
    });
    const fallback = asSkill("SKL_FALLBACK", 1);

    const result = selectAsCandidate(
      [requiresHighHp, fallback],
      actor,
      [actor, enemy],
      undefined,
      evaluateActivationCondition,
    );

    expect(result).toEqual({ kind: "SKILL", skill: fallback });
  });

  it("UT-R-ACT-02-010 (CAP_ACTION_ACTIVATION_CONDITION, Issue #180): selects an AS whose SELF TARGET_STATE activationCondition is met", () => {
    const actor = unit(
      "ACTOR",
      "ALLY",
      { column: "LEFT", row: "FRONT" },
      { currentAp: 3, currentHp: 100 },
    );
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const requiresHighHp = asSkill("SKL_REQUIRES_HIGH_HP", 1, {
      activationCondition: {
        kind: "NOT",
        condition: {
          kind: "TARGET_STATE",
          target: { kind: "SELF" },
          field: "HP_RATIO",
          op: "LT",
          value: 0.2,
        },
      },
    });

    const result = selectAsCandidate(
      [requiresHighHp],
      actor,
      [actor, enemy],
      undefined,
      evaluateActivationCondition,
    );

    expect(result).toEqual({ kind: "SKILL", skill: requiresHighHp });
  });

  it("UT-R-ACT-02-011 (CAP_ACTION_ACTIVATION_CONDITION, Issue #180, TARGET_SET_COUNT): skips an AS whose BINDING TARGET_SET_COUNT activationCondition resolves to 0 living units and selects the next candidate", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }, { currentAp: 3 });
    // No allies below 0.7 HP ratio exist (mirrors SKL_ELENA_MOODMAKER_AS1's gate).
    const healthyAlly = unit(
      "ALLY_1",
      "ALLY",
      { column: "RIGHT", row: "FRONT" },
      { currentHp: 100 },
    );
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const lowHpAllySelector: TargetSelectorDefinition = {
      kind: "SELECT",
      side: "ALLY",
      count: "ALL",
      filters: [{ kind: "HP_RATIO", op: "LT", value: 0.7 }],
      order: ["DEFAULT"],
      includeDefeated: false,
    };
    const gated = asSkill("SKL_GATED", 1, {
      activationCondition: {
        kind: "TARGET_SET_COUNT",
        countOf: "ALIVE",
        target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_LOW_HP") },
        op: "GTE",
        value: 1,
      },
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          { targetBindingId: createTargetBindingId("TGT_LOW_HP"), selector: lowHpAllySelector },
        ],
        steps: [],
      },
    });
    const fallback = asSkill("SKL_FALLBACK", 1);

    const result = selectAsCandidate(
      [gated, fallback],
      actor,
      [actor, healthyAlly, enemy],
      undefined,
      evaluateActivationCondition,
    );

    expect(result).toEqual({ kind: "SKILL", skill: fallback });
  });

  it("UT-R-ACT-02-012 (CAP_ACTION_ACTIVATION_CONDITION, Issue #180, TARGET_SET_COUNT): selects an AS whose BINDING TARGET_SET_COUNT activationCondition resolves to >=1 living units", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }, { currentAp: 3 });
    const woundedAlly = unit(
      "ALLY_1",
      "ALLY",
      { column: "RIGHT", row: "FRONT" },
      { currentHp: 20 },
    );
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const lowHpAllySelector: TargetSelectorDefinition = {
      kind: "SELECT",
      side: "ALLY",
      count: "ALL",
      filters: [{ kind: "HP_RATIO", op: "LT", value: 0.7 }],
      order: ["DEFAULT"],
      includeDefeated: false,
    };
    const gated = asSkill("SKL_GATED", 1, {
      activationCondition: {
        kind: "TARGET_SET_COUNT",
        countOf: "ALIVE",
        target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_LOW_HP") },
        op: "GTE",
        value: 1,
      },
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          { targetBindingId: createTargetBindingId("TGT_LOW_HP"), selector: lowHpAllySelector },
        ],
        steps: [],
      },
    });

    const result = selectAsCandidate(
      [gated],
      actor,
      [actor, woundedAlly, enemy],
      undefined,
      evaluateActivationCondition,
    );

    expect(result).toEqual({ kind: "SKILL", skill: gated });
  });

  it("UT-R-ACT-02-006 [R-ACT-02, R-SKL-09] (Issue #129 R-ACT-02): skips an AS whose cooldown remaining is >= 1 and selects the next usable candidate", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }, { currentAp: 3 });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const cooling = asSkill("SKL_COOLING", 1);
    const ready = asSkill("SKL_READY", 1);
    const actorWithCooldown: BattleUnit = {
      ...actor,
      cooldowns: { [cooling.skillDefinitionId]: { unit: "ACTION", remaining: 1 } },
    };

    const result = selectAsCandidate([cooling, ready], actorWithCooldown, [
      actorWithCooldown,
      enemy,
    ]);

    expect(result).toEqual({ kind: "SKILL", skill: ready });
  });

  it("UT-R-ACT-02-007 [R-ACT-02, R-SKL-09] (Issue #129 R-ACT-02): selects an AS whose cooldown remaining is 0 (READY)", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }, { currentAp: 3 });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const skill = asSkill("SKL_READY", 1);
    const actorWithCooldown: BattleUnit = {
      ...actor,
      cooldowns: { [skill.skillDefinitionId]: { unit: "ACTION", remaining: 0 } },
    };

    const result = selectAsCandidate([skill], actorWithCooldown, [actorWithCooldown, enemy]);

    expect(result).toEqual({ kind: "SKILL", skill });
  });

  it("UT-R-ACT-02-008 [R-ACT-02, R-SKL-09] (Issue #129 R-ACT-02): waits when the only AS candidate is still cooling down", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }, { currentAp: 3 });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const skill = asSkill("SKL_COOLING", 1);
    const actorWithCooldown: BattleUnit = {
      ...actor,
      cooldowns: { [skill.skillDefinitionId]: { unit: "ACTION", remaining: 2 } },
    };

    const result = selectAsCandidate([skill], actorWithCooldown, [actorWithCooldown, enemy]);

    expect(result).toEqual({ kind: "WAIT" });
  });

  it("UT-R-ACT-02-013: selects an AS whose optional binding resolves to zero candidates", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }, { currentAp: 3 });
    // Lone enemy: nothing is orthogonally adjacent to it, so the splash binding is empty.
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const splash = asSkill("SKL_SPLASH", 1, {
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          { targetBindingId: createTargetBindingId("TGT_BASE"), selector: ENEMY_SELECTOR },
          {
            targetBindingId: createTargetBindingId("TGT_ADJACENT"),
            selector: ADJACENT_TO_BASE_SELECTOR,
            optional: true,
          },
        ],
        steps: [],
      },
    });
    const fallback = asSkill("SKL_FALLBACK", 1);

    const result = selectAsCandidate([splash, fallback], actor, [actor, enemy]);

    expect(result).toEqual({ kind: "SKILL", skill: splash });
  });

  it("UT-R-ACT-02-014: skips an AS whose required binding resolves to zero candidates even when an earlier binding resolved", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }, { currentAp: 3 });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const splash = asSkill("SKL_SPLASH", 1, {
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          { targetBindingId: createTargetBindingId("TGT_BASE"), selector: ENEMY_SELECTOR },
          {
            targetBindingId: createTargetBindingId("TGT_ADJACENT"),
            selector: ADJACENT_TO_BASE_SELECTOR,
          },
        ],
        steps: [],
      },
    });
    const fallback = asSkill("SKL_FALLBACK", 1);

    const result = selectAsCandidate([splash, fallback], actor, [actor, enemy]);

    expect(result).toEqual({ kind: "SKILL", skill: fallback });
  });

  it("UT-R-ACT-02-015: an optional binding stays observable as zero units to a TARGET_SET_COUNT activationCondition", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }, { currentAp: 3 });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    // optional keeps the skill in the running; the activationCondition still gets to reject it
    // on the very same empty binding.
    const gated = asSkill("SKL_GATED", 1, {
      activationCondition: {
        kind: "TARGET_SET_COUNT",
        target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_ADJACENT") },
        countOf: "ALIVE",
        op: "GTE",
        value: 1,
      },
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          { targetBindingId: createTargetBindingId("TGT_BASE"), selector: ENEMY_SELECTOR },
          {
            targetBindingId: createTargetBindingId("TGT_ADJACENT"),
            selector: ADJACENT_TO_BASE_SELECTOR,
            optional: true,
          },
        ],
        steps: [],
      },
    });
    const fallback = asSkill("SKL_FALLBACK", 1);

    const result = selectAsCandidate(
      [gated, fallback],
      actor,
      [actor, enemy],
      undefined,
      evaluateActivationCondition,
    );

    expect(result).toEqual({ kind: "SKILL", skill: fallback });
  });
});

describe("isCoolingDown", () => {
  it("UT-COOLDOWN-CHECK-001 [R-SKL-09]: true when the skill's cooldown remaining is >= 1", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const skillId = createSkillDefinitionId("SKL_A");
    const actorWithCooldown: BattleUnit = {
      ...actor,
      cooldowns: { [skillId]: { unit: "ACTION", remaining: 1 } },
    };

    expect(isCoolingDown(actorWithCooldown, skillId)).toBe(true);
  });

  it("UT-COOLDOWN-CHECK-002 [R-SKL-09]: false when the skill's cooldown remaining is 0", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const skillId = createSkillDefinitionId("SKL_A");
    const actorWithCooldown: BattleUnit = {
      ...actor,
      cooldowns: { [skillId]: { unit: "ACTION", remaining: 0 } },
    };

    expect(isCoolingDown(actorWithCooldown, skillId)).toBe(false);
  });

  it("UT-COOLDOWN-CHECK-003 [R-SKL-09]: false when the skill has no cooldown entry at all (READY/never used)", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const skillId = createSkillDefinitionId("SKL_NEVER_USED");

    expect(isCoolingDown(actor, skillId)).toBe(false);
  });
});

describe("isExUsable", () => {
  it("UT-R-ACT-01-EX-001: usable when the EX skill has at least one resolvable target", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const exSkill = asSkill("SKL_EX", 0);

    expect(isExUsable(exSkill, actor, [actor, enemy])).toBe(true);
  });

  it("UT-R-ACT-01-EX-002 (Q-BTL-06): unusable when the EX skill has no resolvable target", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const exSkill = asSkill("SKL_EX", 0);

    expect(isExUsable(exSkill, actor, [actor])).toBe(false);
  });

  it("UT-R-ACT-01-EX-004: usable when only an optional binding resolves to zero candidates (Q-BTL-06: otherwise the full EX gauge is burned on a wait)", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const exSkill = asSkill("SKL_EX", 0, {
      skillType: "EX",
      cost: { resource: "EX_GAUGE", amount: 7 },
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          { targetBindingId: createTargetBindingId("TGT_BASE"), selector: ENEMY_SELECTOR },
          {
            targetBindingId: createTargetBindingId("TGT_ADJACENT"),
            selector: ADJACENT_TO_BASE_SELECTOR,
            optional: true,
          },
        ],
        steps: [],
      },
    });

    expect(isExUsable(exSkill, actor, [actor, enemy])).toBe(true);
  });

  it("UT-R-ACT-01-EX-003: throws for an unsupported activationCondition kind (ConditionEvaluator is M7 scope)", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const exSkill = asSkill("SKL_EX", 0, {
      activationCondition: { kind: "MARKER_PRESENT", markerId: "MARKER_X" } as never,
    });

    expect(() => isExUsable(exSkill, actor, [actor, enemy])).toThrow(DomainValidationError);
  });
});

describe("selectAsCandidate: R-TGT-14 誘引", () => {
  const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }, { currentAp: 3 });
  const wounded = unit("FRONT", "ENEMY", { column: "LEFT", row: "FRONT" }, { currentHp: 10 });
  const holder = unit(
    "HOLDER",
    "ENEMY",
    { column: "LEFT", row: "BACK" },
    { appliedEffects: [attractionEffect("HOLDER")] },
  );
  const onWounded = (ignoresAttraction: boolean) => {
    const target = { kind: "BINDING" as const, targetBindingId: createTargetBindingId("TGT_1") };
    const base = asSkill("SKL_FINISH", 1);
    return asSkill("SKL_FINISH", 1, {
      activationCondition: {
        kind: "TARGET_STATE",
        target,
        field: "HP_RATIO",
        op: "LT",
        value: 0.5,
      },
      resolution: { ...base.resolution, ...(ignoresAttraction ? { ignoresAttraction: true } : {}) },
    });
  };
  const select = (skill: SkillDefinition, units: readonly BattleUnit[]) =>
    selectAsCandidate([skill], actor, units, undefined, evaluateActivationCondition).kind;

  it("UT-R-TGT-14-018 [R-TGT-14, R-ACT-02]: 対象の状態を見る使用条件は、引き付ける所持者で判定し、残り回数を減らさない", () => {
    expect(select(onWounded(false), [actor, wounded])).toBe("SKILL");
    expect(select(onWounded(false), [actor, wounded, holder])).toBe("WAIT");
    expect(holder.appliedEffects).toEqual([attractionEffect("HOLDER")]);
  });

  it("UT-R-TGT-14-019 [R-TGT-14, R-ACT-02]: 引き付けられないと宣言したスキルの使用条件は、本来の対象で判定する", () => {
    expect(select(onWounded(true), [actor, wounded, holder])).toBe("SKILL");
  });

  const PRIMARY = createTargetBindingId("TGT_1");
  const EARLIER = createTargetBindingId("TGT_EARLIER");
  /** 先行する指定（所持者が第一優先）に続けて、負傷した相手だけを狙う攻撃を持つスキル。 */
  const afterEarlier = (evaluation?: "ON_FIRST_REFERENCE") => {
    const step = (targetBindingId: typeof PRIMARY) => ({
      kind: "ACTION" as const,
      stepCondition: { kind: "TRUE" as const },
      targetCondition: { kind: "TRUE" as const },
      target: { kind: "BINDING" as const, targetBindingId },
      actions: [],
    });
    return asSkill("SKL_FINISH", 1, {
      activationCondition: {
        kind: "AND",
        conditions: [
          {
            kind: "TARGET_STATE",
            target: { kind: "BINDING", targetBindingId: PRIMARY },
            field: "HP_RATIO",
            op: "LT",
            value: 0.5,
          },
          ...(evaluation === undefined
            ? [
                {
                  kind: "TARGET_SET_COUNT" as const,
                  target: { kind: "BINDING" as const, targetBindingId: EARLIER },
                  countOf: "ALIVE" as const,
                  op: "GTE" as const,
                  value: 1,
                },
              ]
            : []),
        ],
      },
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          {
            targetBindingId: EARLIER,
            selector: { ...ENEMY_SELECTOR, order: ["FARTHEST"] },
            ...(evaluation === undefined ? {} : { evaluation }),
          },
          { targetBindingId: PRIMARY, selector: ENEMY_SELECTOR },
        ],
        steps: [step(PRIMARY), ...(evaluation === undefined ? [] : [step(EARLIER)])],
      },
    });
  };

  it.each([
    { id: "UT-R-TGT-14-020", name: "条件だけが参照する指定", evaluation: undefined },
    {
      id: "UT-R-TGT-14-021",
      name: "遅れて評価する指定",
      evaluation: "ON_FIRST_REFERENCE" as const,
    },
  ])(
    "$id [R-TGT-14, R-ACT-02]: 先行する$nameで所持者が第一優先でも、後続の指定は所持者で判定する",
    ({ evaluation }) => {
      const skill = afterEarlier(evaluation);
      const met = (units: readonly BattleUnit[]) =>
        isActivationConditionMet(skill, actor, units, undefined, evaluateActivationCondition);
      expect([select(skill, [actor, wounded]), met([actor, wounded])]).toEqual(["SKILL", true]);
      const attracted = [actor, wounded, holder];
      expect([select(skill, attracted), met(attracted)]).toEqual(["WAIT", false]);
    },
  );
});
