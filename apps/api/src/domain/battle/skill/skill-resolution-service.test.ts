import { markerHoldingsOf } from "../model/marker-holdings.js";
import { describe, expect, it } from "vitest";
import { containsAttack } from "../../catalog/definitions/attack-sequence.js";
import {
  collectAttackRedirectSteps,
  collectPreAttackObservations,
  resolveActionStepApplications,
  flattenEffectSequencePlan,
  resolveChargeReleaseOrder,
  resolveSkillOrder,
  type ActionStepPlan,
} from "./skill-resolution-service.js";
import {
  createBattleUnit,
  type BattleUnit,
  type BattleUnitResourceLimits,
} from "../model/battle-unit.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import { createBattleUnitId } from "../../shared/ids.js";
import {
  createEffectActionDefinitionId,
  createMarkerId,
  createSkillDefinitionId,
  createTargetBindingId,
  createUnitDefinitionId,
  type EffectActionDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import { createEffectInstanceId, createMarkerInstanceId } from "../../shared/event-ids.js";
import type { MarkerState } from "../model/marker-state.js";
import type { FormationPosition } from "../model/formation-input.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import type { Side } from "../../shared/side.js";
import type {
  SkillDefinition,
  SkillResolutionDefinition,
} from "../../catalog/definitions/skill-definition.js";
import type { TargetSelectorDefinition } from "../../catalog/definitions/target-selector-definition.js";
import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import { DomainValidationError } from "../../shared/errors.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";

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

/** TGT-004フェーズ2（Issue #167）: `statusKind: "STEALTH"`を持つ`AppliedEffect`。 */
function stealthEffect(targetUnitId: string): AppliedEffect {
  const definitionId = createEffectActionDefinitionId("ACT_STEALTH_TEST");
  return {
    effectInstanceId: createEffectInstanceId(`ei-stealth-${targetUnitId}`),
    effectActionDefinitionId: definitionId,
    kindKey: effectKindKeyFromDefinitionId(definitionId),
    duplicate: true,
    sourceUnitId: createBattleUnitId(targetUnitId),
    targetUnitId: createBattleUnitId(targetUnitId),
    magnitude: 0,
    categories: ["BUFF"],
    statusKind: "STEALTH",
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    appliedTurnNumber: 1,
  };
}

function damageAction(id: string, hitCount = 1): EffectActionDefinition {
  return {
    kind: "DAMAGE",
    effectActionDefinitionId: createEffectActionDefinitionId(id),
    metadata: { tags: [] },
    payload: {
      damageType: "PHYSICAL",
      formula: { kind: "CONSTANT", value: 10 },
      hitCount,
      critical: { mode: "NORMAL" },
      accuracy: { mode: "NORMAL" },
      piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
      damageModifiers: [],
      link: { enabled: false },
    },
  };
}

function skillOf(resolution: SkillResolutionDefinition): SkillDefinition {
  return {
    skillDefinitionId: createSkillDefinitionId("SKL_TEST"),
    skillType: "AS",
    cost: { resource: "AP", amount: 1 },
    activationCondition: { kind: "TRUE" },
    triggers: [],
    counterUpdates: [],
    resolution,
    cooldown: { unit: "ACTION", count: 0 },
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

const ENEMY_ALL_SELECTOR: TargetSelectorDefinition = {
  kind: "SELECT",
  side: "ENEMY",
  count: "ALL",
  filters: [],
  order: ["DEFAULT"],
  includeDefeated: false,
};

describe("resolveSkillOrder", () => {
  it("UT-R-SKL-01-001: a single target and single action resolves to one entry", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const attack = damageAction("ACT_ATTACK");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        { targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_ALL_SELECTOR },
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
          actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map<EffectActionDefinitionId, EffectActionDefinition>([
      [attack.effectActionDefinitionId, attack],
    ]);

    const plan = flattenEffectSequencePlan(
      resolveSkillOrder(skill, actor, [actor, enemy], effectActions),
    );

    expect(plan).toEqual([
      {
        targetUnitId: createBattleUnitId("ENEMY_1"),
        effectActionDefinitionId: attack.effectActionDefinitionId,
        hitIndex: 1,
      },
    ]);
  });

  it("UT-R-SKL-02-005: multiple targets resolve target-major, in TargetSelectionPolicy order", () => {
    const actor = unit("ACTOR", "ALLY", { column: "CENTER", row: "FRONT" });
    const near = unit("NEAR", "ENEMY", { column: "CENTER", row: "FRONT" });
    const far = unit("FAR", "ENEMY", { column: "LEFT", row: "BACK" });
    const attack = damageAction("ACT_ATTACK");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        { targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_ALL_SELECTOR },
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
          actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map<EffectActionDefinitionId, EffectActionDefinition>([
      [attack.effectActionDefinitionId, attack],
    ]);

    const plan = flattenEffectSequencePlan(
      resolveSkillOrder(skill, actor, [actor, far, near], effectActions),
    );

    expect(plan.map((entry) => entry.targetUnitId)).toEqual([
      createBattleUnitId("NEAR"),
      createBattleUnitId("FAR"),
    ]);
  });

  it("UT-R-SKL-03-001: a single target with hitCount 3 resolves three independently ordered hits", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const tripleHit = damageAction("ACT_TRIPLE", 3);
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        { targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_ALL_SELECTOR },
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
          actions: [{ effectActionDefinitionId: tripleHit.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map<EffectActionDefinitionId, EffectActionDefinition>([
      [tripleHit.effectActionDefinitionId, tripleHit],
    ]);

    const plan = flattenEffectSequencePlan(
      resolveSkillOrder(skill, actor, [actor, enemy], effectActions),
    );

    expect(plan.map((entry) => entry.hitIndex)).toEqual([1, 2, 3]);
    expect(plan.every((entry) => entry.targetUnitId === createBattleUnitId("ENEMY_1"))).toBe(true);
  });

  it("UT-R-SKL-03-004 [R-SKL-03]: bonusHits adds hits per target from that target's summed marker stacks, capped at max", () => {
    const scar = createMarkerId("MARKER_SCAR");
    const scarTemp = createMarkerId("MARKER_SCAR_TEMP");
    const marker = (
      markerId: typeof scar,
      targetUnitId: string,
      stackCount: number,
    ): MarkerState => ({
      markerInstanceId: createMarkerInstanceId(`mi-${markerId}-${targetUnitId}`),
      markerId,
      sourceUnitId: createBattleUnitId("ACTOR"),
      targetUnitId: createBattleUnitId(targetUnitId),
      stackCount,
      stackMax: null,
      decayingStackCount: 0,
      duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    });
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    // 3 + 2 = 5スタック → 1 + 5 = 6ヒット。
    const scarred = unit(
      "ENEMY_1",
      "ENEMY",
      { column: "LEFT", row: "FRONT" },
      { markers: markerHoldingsOf([marker(scar, "ENEMY_1", 3), marker(scarTemp, "ENEMY_1", 2)]) },
    );
    // 12スタックは上限9で止まる → 10ヒット。
    const saturated = unit(
      "ENEMY_2",
      "ENEMY",
      { column: "CENTER", row: "FRONT" },
      { markers: markerHoldingsOf([marker(scar, "ENEMY_2", 12)]) },
    );
    const bare = unit("ENEMY_3", "ENEMY", { column: "RIGHT", row: "FRONT" });
    const base = damageAction("ACT_SCAR_HITS", 1);
    const scarHits: EffectActionDefinition =
      base.kind === "DAMAGE"
        ? {
            ...base,
            payload: {
              ...base.payload,
              bonusHits: { markerIds: [scar, scarTemp], perStack: 1, max: 9 },
            },
          }
        : base;
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        { targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_ALL_SELECTOR },
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
          actions: [{ effectActionDefinitionId: scarHits.effectActionDefinitionId }],
        },
      ],
    });

    const plan = flattenEffectSequencePlan(
      resolveSkillOrder(
        skill,
        actor,
        [actor, scarred, saturated, bare],
        new Map([[scarHits.effectActionDefinitionId, scarHits]]),
      ),
    );
    const hitsOf = (id: string): number =>
      plan.filter((entry) => entry.targetUnitId === createBattleUnitId(id)).length;

    expect(hitsOf("ENEMY_1")).toBe(6);
    expect(hitsOf("ENEMY_2")).toBe(10);
    expect(hitsOf("ENEMY_3")).toBe(1);
  });

  it("UT-R-SKL-01-002: multiple actions on one target resolve in definition order, hits nested within each action", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const first = damageAction("ACT_FIRST", 2);
    const second = damageAction("ACT_SECOND", 1);
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        { targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_ALL_SELECTOR },
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
          actions: [
            { effectActionDefinitionId: first.effectActionDefinitionId },
            { effectActionDefinitionId: second.effectActionDefinitionId },
          ],
        },
      ],
    });
    const effectActions = new Map<EffectActionDefinitionId, EffectActionDefinition>([
      [first.effectActionDefinitionId, first],
      [second.effectActionDefinitionId, second],
    ]);

    const plan = flattenEffectSequencePlan(
      resolveSkillOrder(skill, actor, [actor, enemy], effectActions),
    );

    expect(plan.map((entry) => [entry.effectActionDefinitionId, entry.hitIndex] as const)).toEqual([
      [first.effectActionDefinitionId, 1],
      [first.effectActionDefinitionId, 2],
      [second.effectActionDefinitionId, 1],
    ]);
  });

  it("UT-R-SKL-01-003: input array order does not affect the resolved order (determinism)", () => {
    const actor = unit("ACTOR", "ALLY", { column: "CENTER", row: "FRONT" });
    const near = unit("NEAR", "ENEMY", { column: "CENTER", row: "FRONT" });
    const far = unit("FAR", "ENEMY", { column: "LEFT", row: "BACK" });
    const attack = damageAction("ACT_ATTACK");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        { targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_ALL_SELECTOR },
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
          actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map<EffectActionDefinitionId, EffectActionDefinition>([
      [attack.effectActionDefinitionId, attack],
    ]);

    const fromOriginal = flattenEffectSequencePlan(
      resolveSkillOrder(skill, actor, [actor, far, near], effectActions),
    );
    const fromShuffled = flattenEffectSequencePlan(
      resolveSkillOrder(skill, actor, [near, far, actor], effectActions),
    );

    expect(fromShuffled).toEqual(fromOriginal);
  });

  it("UT-SKILL-RESOLUTION-SERVICE-001: a BRANCH step becomes a DeferredStepPlan carrying the raw definition (RES-003, Issue #217)", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const branchStep = {
      kind: "BRANCH",
      condition: { kind: "TRUE" },
      thenSteps: [],
      elseSteps: [],
    } as const;
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [],
      steps: [branchStep],
    });

    const plan = resolveSkillOrder(skill, actor, [actor], new Map());

    expect(plan.steps).toEqual([
      { planKind: "DEFERRED", stepIndex: 0, stepKind: "BRANCH", definition: branchStep },
    ]);
  });

  it("UT-R-SKL-07-001: RANDOM_BRANCH and REPEAT steps also become DeferredStepPlan entries", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const randomBranchStep = {
      kind: "RANDOM_BRANCH",
      mode: "WEIGHTED_ONE",
      branches: [{ weight: 1, steps: [] }],
    } as const;
    const repeatStep = { kind: "REPEAT", count: 2, steps: [] } as const;
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [],
      steps: [randomBranchStep, repeatStep],
    });

    const plan = resolveSkillOrder(skill, actor, [actor], new Map());

    expect(plan.steps).toEqual([
      {
        planKind: "DEFERRED",
        stepIndex: 0,
        stepKind: "RANDOM_BRANCH",
        definition: randomBranchStep,
      },
      { planKind: "DEFERRED", stepIndex: 1, stepKind: "REPEAT", definition: repeatStep },
    ]);
  });

  it("UT-R-SKL-08-007: an ACTION step whose condition references LAST_RESULT becomes a DeferredStepPlan", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const attack = damageAction("ACT_ATTACK");
    const actionStep = {
      kind: "ACTION",
      stepCondition: { kind: "LAST_RESULT", field: "resultKind", op: "EQ", value: "APPLIED" },
      targetCondition: { kind: "TRUE" },
      target: { kind: "SELF" },
      actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
    } as const;
    const skill = skillOf({ kind: "IMMEDIATE", targetBindings: [], steps: [actionStep] });

    const plan = resolveSkillOrder(
      skill,
      actor,
      [actor],
      new Map([[attack.effectActionDefinitionId, attack]]),
    );

    expect(plan.steps).toEqual([
      { planKind: "DEFERRED", stepIndex: 0, stepKind: "ACTION", definition: actionStep },
    ]);
  });

  it("UT-R-SKL-08-008: an ACTION step targeting LAST_ACTION_TARGETS/LAST_DAMAGED_TARGETS becomes a DeferredStepPlan", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const attack = damageAction("ACT_ATTACK");
    const effectActions = new Map([[attack.effectActionDefinitionId, attack]]);
    for (const targetKind of ["LAST_ACTION_TARGETS", "LAST_DAMAGED_TARGETS"] as const) {
      const actionStep = {
        kind: "ACTION",
        stepCondition: { kind: "TRUE" },
        targetCondition: { kind: "TRUE" },
        target: { kind: targetKind },
        actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
      } as const;
      const skill = skillOf({ kind: "IMMEDIATE", targetBindings: [], steps: [actionStep] });

      const plan = resolveSkillOrder(skill, actor, [actor], effectActions);

      expect(plan.steps).toEqual([
        { planKind: "DEFERRED", stepIndex: 0, stepKind: "ACTION", definition: actionStep },
      ]);
    }
  });

  it("UT-R-SKL-07-002: targetUnitIds includes structural SELF/BINDING candidates reachable inside deferred BRANCH/RANDOM_BRANCH/REPEAT subtrees, deduped in first-occurrence order", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const near = unit("NEAR", "ENEMY", { column: "CENTER", row: "FRONT" });
    const far = unit("FAR", "ENEMY", { column: "LEFT", row: "BACK" });
    const attack = damageAction("ACT_ATTACK");
    const effectActions = new Map([[attack.effectActionDefinitionId, attack]]);
    const bindingTarget = {
      kind: "BINDING",
      targetBindingId: createTargetBindingId("TGT_1"),
    } as const;
    const actionOn = (target: typeof bindingTarget | { kind: "SELF" }) =>
      ({
        kind: "ACTION",
        stepCondition: { kind: "TRUE" },
        targetCondition: { kind: "TRUE" },
        target,
        actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
      }) as const;
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        { targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_ALL_SELECTOR },
      ],
      steps: [
        {
          kind: "BRANCH",
          condition: { kind: "TRUE" },
          thenSteps: [actionOn(bindingTarget)],
          elseSteps: [actionOn({ kind: "SELF" })],
        },
        {
          kind: "RANDOM_BRANCH",
          mode: "INDEPENDENT",
          branches: [{ probability: 1, steps: [actionOn(bindingTarget)] }],
        },
        { kind: "REPEAT", count: 2, steps: [actionOn({ kind: "SELF" })] },
      ],
    });

    const plan = resolveSkillOrder(skill, actor, [actor, far, near], effectActions);

    expect(plan.targetUnitIds).toEqual([near.battleUnitId, far.battleUnitId, actor.battleUnitId]);
  });

  it("UT-SKILL-RESOLUTION-SERVICE-002: throws for a CHARGE skill (charge behavior is out of scope for this basic SkillResolutionService)", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const skill = skillOf({
      kind: "CHARGE",
      targetBindings: [],
      steps: [],
      chargeRelease: { targetBindings: [], steps: [] },
    });

    expect(() => resolveSkillOrder(skill, actor, [actor], new Map())).toThrow(
      DomainValidationError,
    );
  });

  it("UT-SKILL-RESOLUTION-SERVICE-003: a SELF target reference resolves to the actor without a binding", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const heal = damageAction("ACT_SELF_HEAL");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "SELF" },
          actions: [{ effectActionDefinitionId: heal.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map<EffectActionDefinitionId, EffectActionDefinition>([
      [heal.effectActionDefinitionId, heal],
    ]);

    const plan = flattenEffectSequencePlan(resolveSkillOrder(skill, actor, [actor], effectActions));

    expect(plan).toEqual([
      {
        targetUnitId: createBattleUnitId("ACTOR"),
        effectActionDefinitionId: heal.effectActionDefinitionId,
        hitIndex: 1,
      },
    ]);
  });

  it("UT-SKILL-RESOLUTION-SERVICE-004: throws for an unsupported target reference kind (TRIGGER_SOURCE/TRIGGER_TARGET/etc. are M6/M7 scope)", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const attack = damageAction("ACT_ATTACK");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "TRIGGER_SOURCE" },
          actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map<EffectActionDefinitionId, EffectActionDefinition>([
      [attack.effectActionDefinitionId, attack],
    ]);

    expect(() => resolveSkillOrder(skill, actor, [actor], effectActions)).toThrow(
      DomainValidationError,
    );
  });

  it("UT-SKILL-RESOLUTION-SERVICE-005: throws when a BINDING target reference names an unresolved targetBindingId (defensive)", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const attack = damageAction("ACT_ATTACK");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_MISSING") },
          actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map<EffectActionDefinitionId, EffectActionDefinition>([
      [attack.effectActionDefinitionId, attack],
    ]);

    expect(() => resolveSkillOrder(skill, actor, [actor], effectActions)).toThrow(
      DomainValidationError,
    );
  });

  it("UT-SKILL-RESOLUTION-SERVICE-006: throws for a step with a non-TRUE condition instead of silently ignoring it (ConditionEvaluator is M7 scope)", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const attack = damageAction("ACT_ATTACK");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "MARKER_PRESENT", markerId: "MARKER_X" } as never,
          targetCondition: { kind: "TRUE" },
          target: { kind: "SELF" },
          actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map<EffectActionDefinitionId, EffectActionDefinition>([
      [attack.effectActionDefinitionId, attack],
    ]);

    expect(() => resolveSkillOrder(skill, actor, [actor], effectActions)).toThrow(
      DomainValidationError,
    );
  });

  it("UT-SKILL-RESOLUTION-SERVICE-007: throws when an action references an EffectActionDefinitionId absent from effectActions, instead of treating it as one successful hit (defensive; Catalog preflight should already guarantee this)", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const missingActionId = createEffectActionDefinitionId("ACT_MISSING");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "SELF" },
          actions: [{ effectActionDefinitionId: missingActionId }],
        },
      ],
    });

    expect(() => resolveSkillOrder(skill, actor, [actor], new Map())).toThrow(
      DomainValidationError,
    );
  });

  it("UT-R-SKL-06-006: a step whose condition evaluates to false is skipped (empty applications, satisfied: false), and later steps still resolve", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const skipped = damageAction("ACT_SKIPPED");
    const resolved = damageAction("ACT_RESOLVED");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        { targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_ALL_SELECTOR },
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "NOT", condition: { kind: "TRUE" } },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
          actions: [{ effectActionDefinitionId: skipped.effectActionDefinitionId }],
        },
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
          actions: [{ effectActionDefinitionId: resolved.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map<EffectActionDefinitionId, EffectActionDefinition>([
      [skipped.effectActionDefinitionId, skipped],
      [resolved.effectActionDefinitionId, resolved],
    ]);

    const plan = resolveSkillOrder(skill, actor, [actor, enemy], effectActions);

    expect(plan.steps).toEqual([
      {
        planKind: "ACTION_PLAN",
        stepIndex: 0,
        stepKind: "ACTION",
        conditionKind: "NOT",
        satisfied: false,
        actions: [{ effectActionDefinitionId: skipped.effectActionDefinitionId }],
        applications: [],
      },
      {
        planKind: "ACTION_PLAN",
        stepIndex: 1,
        stepKind: "ACTION",
        conditionKind: "TRUE",
        satisfied: true,
        actions: [{ effectActionDefinitionId: resolved.effectActionDefinitionId }],
        applications: [
          {
            targetUnitId: enemy.battleUnitId,
            effectActionDefinitionId: resolved.effectActionDefinitionId,
            includeDefeated: false,
            hits: [
              {
                targetUnitId: enemy.battleUnitId,
                effectActionDefinitionId: resolved.effectActionDefinitionId,
                hitIndex: 1,
              },
            ],
          },
        ],
      },
    ]);
  });

  it("UT-R-SKL-06-013/UT-R-ACTN-01-008 (R-ACTN-01 #2): EffectActionApplication.includeDefeated carries the resolved TargetBinding's selector.includeDefeated, and a true selector keeps an already-defeated unit in the target pool", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const defeatedEnemy = unit(
      "ENEMY_DEFEATED",
      "ENEMY",
      { column: "LEFT", row: "FRONT" },
      { currentHp: 0 },
    );
    const attack = damageAction("ACT_ATTACK");
    const includeDefeatedSelector: TargetSelectorDefinition = {
      ...ENEMY_ALL_SELECTOR,
      includeDefeated: true,
    };
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        { targetBindingId: createTargetBindingId("TGT_1"), selector: includeDefeatedSelector },
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
          actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map([[attack.effectActionDefinitionId, attack]]);

    const plan = resolveSkillOrder(skill, actor, [actor, defeatedEnemy], effectActions);

    expect((plan.steps[0] as ActionStepPlan).applications).toEqual([
      {
        targetUnitId: defeatedEnemy.battleUnitId,
        effectActionDefinitionId: attack.effectActionDefinitionId,
        includeDefeated: true,
        hits: [
          {
            targetUnitId: defeatedEnemy.battleUnitId,
            effectActionDefinitionId: attack.effectActionDefinitionId,
            hitIndex: 1,
          },
        ],
      },
    ]);
  });

  it("UT-R-SKL-06-007: plan.targetUnitIds dedupes targets across steps in first-occurrence order", () => {
    const actor = unit("ACTOR", "ALLY", { column: "CENTER", row: "FRONT" });
    const near = unit("NEAR", "ENEMY", { column: "CENTER", row: "FRONT" });
    const far = unit("FAR", "ENEMY", { column: "LEFT", row: "BACK" });
    const first = damageAction("ACT_FIRST");
    const second = damageAction("ACT_SECOND");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        { targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_ALL_SELECTOR },
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
          actions: [{ effectActionDefinitionId: first.effectActionDefinitionId }],
        },
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
          actions: [{ effectActionDefinitionId: second.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map<EffectActionDefinitionId, EffectActionDefinition>([
      [first.effectActionDefinitionId, first],
      [second.effectActionDefinitionId, second],
    ]);

    const plan = resolveSkillOrder(skill, actor, [actor, far, near], effectActions);

    expect(plan.targetUnitIds).toEqual([near.battleUnitId, far.battleUnitId]);
  });

  describe("TRIGGER_SOURCE/TRIGGER_TARGET (CAP_TRIGGER_CONTEXT, RES-005, Issue #172)", () => {
    it("UT-CAP-TRIGGER-CONTEXT-001: an ACTION step targeting TRIGGER_TARGET resolves to the triggerContext's target units", () => {
      const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
      const triggerTarget = unit("TRIGGER_TARGET_UNIT", "ENEMY", { column: "LEFT", row: "FRONT" });
      const attack = damageAction("ACT_ATTACK");
      const effectActions = new Map([[attack.effectActionDefinitionId, attack]]);
      const skill = skillOf({
        kind: "IMMEDIATE",
        targetBindings: [],
        steps: [
          {
            kind: "ACTION",
            stepCondition: { kind: "TRUE" },
            targetCondition: { kind: "TRUE" },
            target: { kind: "TRIGGER_TARGET" },
            actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
          },
        ],
      });

      const plan = resolveSkillOrder(skill, actor, [actor, triggerTarget], effectActions, {
        triggerTargetUnitIds: [triggerTarget.battleUnitId],
      });

      expect(flattenEffectSequencePlan(plan)).toEqual([
        {
          targetUnitId: triggerTarget.battleUnitId,
          effectActionDefinitionId: attack.effectActionDefinitionId,
          hitIndex: 1,
        },
      ]);
    });

    it("UT-CAP-TRIGGER-CONTEXT-002: an ACTION step targeting TRIGGER_SOURCE resolves to the triggerContext's source unit", () => {
      const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
      const triggerSource = unit("TRIGGER_SOURCE_UNIT", "ENEMY", { column: "LEFT", row: "FRONT" });
      const attack = damageAction("ACT_ATTACK");
      const effectActions = new Map([[attack.effectActionDefinitionId, attack]]);
      const skill = skillOf({
        kind: "IMMEDIATE",
        targetBindings: [],
        steps: [
          {
            kind: "ACTION",
            stepCondition: { kind: "TRUE" },
            targetCondition: { kind: "TRUE" },
            target: { kind: "TRIGGER_SOURCE" },
            actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
          },
        ],
      });

      const plan = resolveSkillOrder(skill, actor, [actor, triggerSource], effectActions, {
        triggerSourceUnitId: triggerSource.battleUnitId,
      });

      expect(flattenEffectSequencePlan(plan)).toEqual([
        {
          targetUnitId: triggerSource.battleUnitId,
          effectActionDefinitionId: attack.effectActionDefinitionId,
          hitIndex: 1,
        },
      ]);
    });

    it("UT-CAP-TRIGGER-CONTEXT-003: an ACTION step targeting TRIGGER_TARGET/TRIGGER_SOURCE/TRIGGER_TARGET_SINGLE throws without a matching triggerContext", () => {
      const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
      const attack = damageAction("ACT_ATTACK");
      const effectActions = new Map([[attack.effectActionDefinitionId, attack]]);
      for (const targetKind of [
        "TRIGGER_TARGET",
        "TRIGGER_SOURCE",
        "TRIGGER_TARGET_SINGLE",
      ] as const) {
        const skill = skillOf({
          kind: "IMMEDIATE",
          targetBindings: [],
          steps: [
            {
              kind: "ACTION",
              stepCondition: { kind: "TRUE" },
              targetCondition: { kind: "TRUE" },
              target: { kind: targetKind },
              actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
            },
          ],
        });

        expect(() => resolveSkillOrder(skill, actor, [actor], effectActions)).toThrow(
          DomainValidationError,
        );
      }
    });

    it("UT-CAP-TRIGGER-CONTEXT-010 (Issue #661/Q-CAT-EFF-24): an ACTION step targeting TRIGGER_TARGET_SINGLE resolves to the triggerContext's single target unit", () => {
      const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
      const triggerTarget = unit("TRIGGER_TARGET_UNIT", "ENEMY", { column: "LEFT", row: "FRONT" });
      const attack = damageAction("ACT_ATTACK");
      const effectActions = new Map([[attack.effectActionDefinitionId, attack]]);
      const skill = skillOf({
        kind: "IMMEDIATE",
        targetBindings: [],
        steps: [
          {
            kind: "ACTION",
            stepCondition: { kind: "TRUE" },
            targetCondition: { kind: "TRUE" },
            target: { kind: "TRIGGER_TARGET_SINGLE" },
            actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
          },
        ],
      });

      const plan = resolveSkillOrder(skill, actor, [actor, triggerTarget], effectActions, {
        triggerTargetUnitIds: [triggerTarget.battleUnitId],
      });

      expect(flattenEffectSequencePlan(plan)).toEqual([
        {
          targetUnitId: triggerTarget.battleUnitId,
          effectActionDefinitionId: attack.effectActionDefinitionId,
          hitIndex: 1,
        },
      ]);
    });

    it("UT-CAP-TRIGGER-CONTEXT-011 (Issue #661/Q-CAT-EFF-24): an ACTION step targeting TRIGGER_TARGET_SINGLE throws when triggerTargetUnitIds does not have exactly one entry", () => {
      const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
      const first = unit("TRIGGER_TARGET_ONE", "ENEMY", { column: "LEFT", row: "FRONT" });
      const second = unit("TRIGGER_TARGET_TWO", "ENEMY", { column: "RIGHT", row: "FRONT" });
      const attack = damageAction("ACT_ATTACK");
      const effectActions = new Map([[attack.effectActionDefinitionId, attack]]);
      const skill = skillOf({
        kind: "IMMEDIATE",
        targetBindings: [],
        steps: [
          {
            kind: "ACTION",
            stepCondition: { kind: "TRUE" },
            targetCondition: { kind: "TRUE" },
            target: { kind: "TRIGGER_TARGET_SINGLE" },
            actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
          },
        ],
      });

      // 0件（発行元イベントがtargetUnitIdsを持たない契機から`RuntimeCounterChanged`が
      // 発行された場合など）。
      expect(() =>
        resolveSkillOrder(skill, actor, [actor, first, second], effectActions, {
          triggerTargetUnitIds: [],
        }),
      ).toThrow(DomainValidationError);

      // 2件以上（AS/EXの範囲攻撃のように複数対象になりうる契機を誤って使った場合）。
      expect(() =>
        resolveSkillOrder(skill, actor, [actor, first, second], effectActions, {
          triggerTargetUnitIds: [first.battleUnitId, second.battleUnitId],
        }),
      ).toThrow(DomainValidationError);
    });
  });
});

describe("resolveChargeReleaseOrder", () => {
  it("UT-SKILL-RESOLUTION-SERVICE-008 [R-SKL-05] (R-SKL-05): resolves the chargeRelease EffectSequence's targetBindings and steps, independently of the CHARGE resolution's own (unused) steps", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const hit = damageAction("ACT_RELEASE_HIT");
    const effectActions = new Map([[hit.effectActionDefinitionId, hit]]);
    const skill = skillOf({
      kind: "CHARGE",
      targetBindings: [],
      steps: [],
      chargeRelease: {
        targetBindings: [
          { targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_ALL_SELECTOR },
        ],
        steps: [
          {
            kind: "ACTION",
            stepCondition: { kind: "TRUE" },
            targetCondition: { kind: "TRUE" },
            target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
            actions: [{ effectActionDefinitionId: hit.effectActionDefinitionId }],
          },
        ],
      },
    });

    const plan = flattenEffectSequencePlan(
      resolveChargeReleaseOrder(skill, actor, [actor, enemy], effectActions),
    );

    expect(plan).toEqual([
      {
        targetUnitId: enemy.battleUnitId,
        effectActionDefinitionId: hit.effectActionDefinitionId,
        hitIndex: 1,
      },
    ]);
  });

  it("UT-SKILL-RESOLUTION-SERVICE-009: throws for an IMMEDIATE skill (chargeRelease only exists on CHARGE resolution)", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "SELF" },
          actions: [{ effectActionDefinitionId: createEffectActionDefinitionId("ACT_NOOP") }],
        },
      ],
    });

    expect(() => resolveChargeReleaseOrder(skill, actor, [actor], new Map())).toThrow(
      DomainValidationError,
    );
  });
});

describe("resolveSkillOrder: R-TGT-08 Stealth consumption plumbing (TGT-004, Issue #167, Phase 2: AppliedEffect-based)", () => {
  it("UT-SKILL-RESOLUTION-SERVICE-010 [R-TGT-08]: a targetBinding whose first-priority candidate holds Stealth surfaces a stealthConsumption on the plan, and resolves to the redirected candidate", () => {
    const actor = unit("ACTOR", "ALLY", { column: "CENTER", row: "FRONT" });
    const nearestEnemy = unit(
      "NEAREST",
      "ENEMY",
      { column: "CENTER", row: "FRONT" },
      { appliedEffects: [stealthEffect("NEAREST")] },
    );
    const fartherEnemy = unit("FARTHER", "ENEMY", { column: "LEFT", row: "BACK" });
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        {
          targetBindingId: createTargetBindingId("TGT_1"),
          selector: { ...ENEMY_ALL_SELECTOR, count: 1 },
        },
      ],
      steps: [],
    });

    const plan = resolveSkillOrder(skill, actor, [actor, nearestEnemy, fartherEnemy], new Map());

    expect(plan.stealthConsumptions).toEqual([
      {
        battleUnitId: createBattleUnitId("NEAREST"),
        effectInstanceId: createEffectInstanceId("ei-stealth-NEAREST"),
      },
    ]);
    expect(
      plan.resolvedBindings.get(createTargetBindingId("TGT_1"))!.units.map((u) => u.battleUnitId),
    ).toEqual([createBattleUnitId("FARTHER")]);
  });

  it("UT-SKILL-RESOLUTION-SERVICE-011 [R-TGT-08]: no Stealth holder means an empty stealthConsumptions array", () => {
    const actor = unit("ACTOR", "ALLY", { column: "CENTER", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "CENTER", row: "FRONT" });
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        { targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_ALL_SELECTOR },
      ],
      steps: [],
    });

    const plan = resolveSkillOrder(skill, actor, [actor, enemy], new Map());

    expect(plan.stealthConsumptions).toEqual([]);
  });

  it("UT-SKILL-RESOLUTION-SERVICE-012 [R-TGT-08] (R-TGT-10 definition order / R-TGT-08 #2 consume-on-first-priority): two targetBindings that both pick the same Stealth holder as first priority only redirect and consume once — the later binding sees the holder as no longer Stealthed", () => {
    const actor = unit("ACTOR", "ALLY", { column: "CENTER", row: "FRONT" });
    const nearestEnemy = unit(
      "NEAREST",
      "ENEMY",
      { column: "CENTER", row: "FRONT" },
      { appliedEffects: [stealthEffect("NEAREST")] },
    );
    const fartherEnemy = unit("FARTHER", "ENEMY", { column: "LEFT", row: "BACK" });
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        {
          targetBindingId: createTargetBindingId("TGT_1"),
          selector: { ...ENEMY_ALL_SELECTOR, count: 1 },
        },
        {
          targetBindingId: createTargetBindingId("TGT_2"),
          selector: { ...ENEMY_ALL_SELECTOR, count: 1 },
        },
      ],
      steps: [],
    });

    const plan = resolveSkillOrder(skill, actor, [actor, nearestEnemy, fartherEnemy], new Map());

    expect(plan.stealthConsumptions).toEqual([
      {
        battleUnitId: createBattleUnitId("NEAREST"),
        effectInstanceId: createEffectInstanceId("ei-stealth-NEAREST"),
      },
    ]);
    expect(
      plan.resolvedBindings.get(createTargetBindingId("TGT_1"))!.units.map((u) => u.battleUnitId),
    ).toEqual([createBattleUnitId("FARTHER")]);
    expect(
      plan.resolvedBindings.get(createTargetBindingId("TGT_2"))!.units.map((u) => u.battleUnitId),
    ).toEqual([createBattleUnitId("NEAREST")]);
  });
});

describe("resolveSkillOrder: R-TGT-08 条件だけが参照する束縛はステルスを消費しない (Issue #905)", () => {
  const countingSkill = (
    overrides: { readonly activationCondition?: ConditionDefinition } = {},
    steps: SkillResolutionDefinition["steps"] = [],
  ): SkillDefinition => ({
    ...skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        { targetBindingId: createTargetBindingId("TGT_COUNT"), selector: ENEMY_ALL_SELECTOR },
      ],
      steps,
    }),
    ...overrides,
  });
  const countCondition: ConditionDefinition = {
    kind: "TARGET_SET_COUNT",
    target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_COUNT") },
    countOf: "ALIVE",
    op: "GTE",
    value: 1,
  };
  const board = () => {
    const actor = unit("ACTOR", "ALLY", { column: "CENTER", row: "FRONT" });
    const nearestEnemy = unit(
      "NEAREST",
      "ENEMY",
      { column: "CENTER", row: "FRONT" },
      { appliedEffects: [stealthEffect("NEAREST")] },
    );
    const fartherEnemy = unit("FARTHER", "ENEMY", { column: "LEFT", row: "BACK" });
    return { actor, units: [actor, nearestEnemy, fartherEnemy] };
  };

  it("UT-SKILL-RESOLUTION-SERVICE-015 [R-TGT-08]: a binding referenced only by the activationCondition resolves without consuming the first-priority Stealth", () => {
    const { actor, units } = board();
    const plan = resolveSkillOrder(
      countingSkill({ activationCondition: countCondition }),
      actor,
      units,
      new Map(),
    );

    expect(plan.stealthConsumptions).toEqual([]);
    expect(
      plan.resolvedBindings
        .get(createTargetBindingId("TGT_COUNT"))!
        .units.map((u) => u.battleUnitId)
        .sort(),
    ).toEqual([createBattleUnitId("FARTHER"), createBattleUnitId("NEAREST")]);
  });

  it("UT-SKILL-RESOLUTION-SERVICE-016 [R-TGT-08]: a binding referenced only by a step condition resolves without consuming Stealth", () => {
    const { actor, units } = board();
    const hit = damageAction("ACT_HIT");
    const plan = resolveSkillOrder(
      countingSkill({}, [
        {
          kind: "ACTION",
          stepCondition: countCondition,
          targetCondition: { kind: "TRUE" },
          target: { kind: "SELF" },
          actions: [{ effectActionDefinitionId: hit.effectActionDefinitionId }],
        },
      ]),
      actor,
      units,
      new Map([[hit.effectActionDefinitionId, hit]]),
    );

    expect(plan.stealthConsumptions).toEqual([]);
  });

  it("UT-SKILL-RESOLUTION-SERVICE-017 [R-TGT-08]: a binding that is also a step target still consumes Stealth even when a condition references it", () => {
    const { actor, units } = board();
    const hit = damageAction("ACT_HIT");
    const plan = resolveSkillOrder(
      countingSkill({ activationCondition: countCondition }, [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_COUNT") },
          actions: [{ effectActionDefinitionId: hit.effectActionDefinitionId }],
        },
      ]),
      actor,
      units,
      new Map([[hit.effectActionDefinitionId, hit]]),
    );

    expect(plan.stealthConsumptions).toEqual([
      {
        battleUnitId: createBattleUnitId("NEAREST"),
        effectInstanceId: createEffectInstanceId("ei-stealth-NEAREST"),
      },
    ]);
  });

  it.each([
    {
      drawn: "後列中央",
      random: [0.99, 0.99],
      attacked: "BACK_CENTER",
      consumedBy: [],
    },
    {
      drawn: "ステルスを持つ前列中央",
      random: [0, 0],
      attacked: "FRONT_LEFT",
      consumedBy: ["FRONT_CENTER"],
    },
  ])(
    "UT-SKILL-RESOLUTION-SERVICE-020 [R-TGT-08, R-TGT-11]: 発動条件が間接参照する基準の束縛はステルスを消費せず、抽選が$drawn を引いた攻撃の対象を変えない",
    ({ random, attacked, consumedBy }) => {
      const actor = unit("ACTOR", "ALLY", { column: "CENTER", row: "FRONT" });
      const units = [
        actor,
        unit(
          "FRONT_CENTER",
          "ENEMY",
          { column: "CENTER", row: "FRONT" },
          { appliedEffects: [stealthEffect("FRONT_CENTER")] },
        ),
        unit("FRONT_LEFT", "ENEMY", { column: "LEFT", row: "FRONT" }),
        unit("BACK_CENTER", "ENEMY", { column: "CENTER", row: "BACK" }),
      ];
      const hit = damageAction("ACT_HIT");
      const attackBindingId = createTargetBindingId("TGT_ATTACK");
      const baseBindingId = createTargetBindingId("TGT_BASE");
      const skill: SkillDefinition = {
        ...skillOf({
          kind: "IMMEDIATE",
          targetBindings: [
            { targetBindingId: baseBindingId, selector: { ...ENEMY_ALL_SELECTOR, count: 1 } },
            {
              targetBindingId: createTargetBindingId("TGT_COUNT"),
              selector: {
                kind: "BINDING_DERIVED",
                side: "ENEMY",
                base: { kind: "BINDING", targetBindingId: baseBindingId },
                area: { kind: "SAME_ROW_AS_BASE", includeBase: true },
                filters: [],
                order: ["DEFAULT"],
                includeDefeated: false,
              },
            },
            {
              targetBindingId: attackBindingId,
              selector: { ...ENEMY_ALL_SELECTOR, count: 1, order: ["RANDOM"] },
            },
          ],
          steps: [
            {
              kind: "ACTION",
              stepCondition: { kind: "TRUE" },
              targetCondition: { kind: "TRUE" },
              target: { kind: "BINDING", targetBindingId: attackBindingId },
              actions: [{ effectActionDefinitionId: hit.effectActionDefinitionId }],
            },
          ],
        }),
        activationCondition: countCondition,
      };

      const plan = resolveSkillOrder(
        skill,
        actor,
        units,
        new Map([[hit.effectActionDefinitionId, hit]]),
        undefined,
        undefined,
        new SequenceRandomSource(random),
      );

      expect(
        plan.resolvedBindings.get(attackBindingId)!.units.map((target) => target.battleUnitId),
      ).toEqual([createBattleUnitId(attacked)]);
      expect(plan.stealthConsumptions.map(({ battleUnitId }) => battleUnitId)).toEqual(
        consumedBy.map((id) => createBattleUnitId(id)),
      );
    },
  );
});

describe("resolveSkillOrder: R-CFS-01 混乱の対象振り替え (DMG-009, Issue #193)", () => {
  /** 混乱（`APPLY_STATUS` の `CONFUSION`）を保持する`AppliedEffect`。 */
  function confusionEffect(targetUnitId: string): AppliedEffect {
    const definitionId = createEffectActionDefinitionId("ACT_CONFUSION_TEST");
    return {
      effectInstanceId: createEffectInstanceId(`ei-confusion-${targetUnitId}`),
      effectActionDefinitionId: definitionId,
      kindKey: effectKindKeyFromDefinitionId(definitionId),
      duplicate: true,
      sourceUnitId: createBattleUnitId("SOURCE"),
      targetUnitId: createBattleUnitId(targetUnitId),
      magnitude: 0,
      categories: ["DEBUFF"],
      statusKind: "CONFUSION",
      statusDetails: { confusion: { damageReductionRate: 0.3, lowAttackBaseDamageRate: 0.1 } },
      duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
      appliedTurnNumber: 1,
    };
  }

  const confusedActor = (): BattleUnit =>
    unit(
      "ACTOR",
      "ALLY",
      { column: "LEFT", row: "FRONT" },
      {
        appliedEffects: [confusionEffect("ACTOR")],
      },
    );

  const buffAction = (id: string): EffectActionDefinition => ({
    kind: "APPLY_STAT_MOD",
    effectActionDefinitionId: createEffectActionDefinitionId(id),
    metadata: { tags: [] },
    payload: {
      stat: "ATTACK",
      valueType: "RATIO",
      formula: { kind: "CONSTANT", value: 0.1 },
      stacking: { mode: "STACKABLE", max: null },
      duration: { dispellable: true, linkedEffectGroupId: null },
    },
  });

  it("UT-R-CFS-01-001: an AS attack by a confused actor resolves its damage binding against the opposite side", () => {
    const actor = confusedActor();
    const ally = unit("ALLY_1", "ALLY", { column: "CENTER", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const attack = damageAction("ACT_ATTACK");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        { targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_ALL_SELECTOR },
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
          actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map([[attack.effectActionDefinitionId, attack]]);

    const plan = flattenEffectSequencePlan(
      resolveSkillOrder(skill, actor, [actor, ally, enemy], effectActions),
    );

    expect(plan.map((entry) => entry.targetUnitId)).toEqual([
      createBattleUnitId("ACTOR"),
      createBattleUnitId("ALLY_1"),
    ]);
  });

  it("UT-R-CFS-01-002: the same skill used by an unconfused actor keeps its declared side", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const ally = unit("ALLY_1", "ALLY", { column: "CENTER", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const attack = damageAction("ACT_ATTACK");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        { targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_ALL_SELECTOR },
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
          actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map([[attack.effectActionDefinitionId, attack]]);

    const plan = flattenEffectSequencePlan(
      resolveSkillOrder(skill, actor, [actor, ally, enemy], effectActions),
    );

    expect(plan.map((entry) => entry.targetUnitId)).toEqual([createBattleUnitId("ENEMY_1")]);
  });

  it("UT-R-CFS-01-003: an EX skill is never redirected — R-CFS-01 limits the inversion to AS", () => {
    const actor = confusedActor();
    const ally = unit("ALLY_1", "ALLY", { column: "CENTER", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const attack = damageAction("ACT_ATTACK");
    const skill: SkillDefinition = {
      ...skillOf({
        kind: "IMMEDIATE",
        targetBindings: [
          { targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_ALL_SELECTOR },
        ],
        steps: [
          {
            kind: "ACTION",
            stepCondition: { kind: "TRUE" },
            targetCondition: { kind: "TRUE" },
            target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
            actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
          },
        ],
      }),
      skillType: "EX",
    };
    const effectActions = new Map([[attack.effectActionDefinitionId, attack]]);

    const plan = flattenEffectSequencePlan(
      resolveSkillOrder(skill, actor, [actor, ally, enemy], effectActions),
    );

    expect(plan.map((entry) => entry.targetUnitId)).toEqual([createBattleUnitId("ENEMY_1")]);
  });

  it("UT-R-CFS-01-004: a binding that no DAMAGE action targets keeps its declared side", () => {
    const actor = confusedActor();
    const ally = unit("ALLY_1", "ALLY", { column: "CENTER", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const attack = damageAction("ACT_ATTACK");
    const buff = buffAction("ACT_BUFF");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        { targetBindingId: createTargetBindingId("TGT_ATTACK"), selector: ENEMY_ALL_SELECTOR },
        {
          targetBindingId: createTargetBindingId("TGT_BUFF"),
          selector: { ...ENEMY_ALL_SELECTOR, side: "ALLY" },
        },
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_ATTACK") },
          actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
        },
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_BUFF") },
          actions: [{ effectActionDefinitionId: buff.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map([
      [attack.effectActionDefinitionId, attack],
      [buff.effectActionDefinitionId, buff],
    ]);

    const plan = resolveSkillOrder(skill, actor, [actor, ally, enemy], effectActions);

    expect(
      plan.resolvedBindings
        .get(createTargetBindingId("TGT_ATTACK"))!
        .units.map((u) => u.battleUnitId),
    ).toEqual([createBattleUnitId("ACTOR"), createBattleUnitId("ALLY_1")]);
    expect(
      plan.resolvedBindings
        .get(createTargetBindingId("TGT_BUFF"))!
        .units.map((u) => u.battleUnitId),
    ).toEqual([createBattleUnitId("ACTOR"), createBattleUnitId("ALLY_1")]);
  });

  it("UT-R-CFS-01-005: a DAMAGE action nested inside a BRANCH still inverts the binding it targets", () => {
    const actor = confusedActor();
    const ally = unit("ALLY_1", "ALLY", { column: "CENTER", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const attack = damageAction("ACT_ATTACK");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        { targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_ALL_SELECTOR },
      ],
      steps: [
        {
          kind: "BRANCH",
          condition: { kind: "TRUE" },
          thenSteps: [
            {
              kind: "ACTION",
              stepCondition: { kind: "TRUE" },
              targetCondition: { kind: "TRUE" },
              target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
              actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
            },
          ],
          elseSteps: [],
        },
      ],
    });
    const effectActions = new Map([[attack.effectActionDefinitionId, attack]]);

    const plan = resolveSkillOrder(skill, actor, [actor, ally, enemy], effectActions);

    expect(
      plan.resolvedBindings.get(createTargetBindingId("TGT_1"))!.units.map((u) => u.battleUnitId),
    ).toEqual([createBattleUnitId("ACTOR"), createBattleUnitId("ALLY_1")]);
  });

  it("UT-R-CFS-01-006: an AS charge release is inverted too — it is the same AS attack (R-SKL-05)", () => {
    const actor = confusedActor();
    const ally = unit("ALLY_1", "ALLY", { column: "CENTER", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const hit = damageAction("ACT_RELEASE_HIT");
    const skill = skillOf({
      kind: "CHARGE",
      targetBindings: [],
      steps: [],
      chargeRelease: {
        targetBindings: [
          { targetBindingId: createTargetBindingId("TGT_1"), selector: ENEMY_ALL_SELECTOR },
        ],
        steps: [
          {
            kind: "ACTION",
            stepCondition: { kind: "TRUE" },
            targetCondition: { kind: "TRUE" },
            target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
            actions: [{ effectActionDefinitionId: hit.effectActionDefinitionId }],
          },
        ],
      },
    });
    const effectActions = new Map([[hit.effectActionDefinitionId, hit]]);

    const plan = flattenEffectSequencePlan(
      resolveChargeReleaseOrder(skill, actor, [actor, ally, enemy], effectActions),
    );

    expect(plan.map((entry) => entry.targetUnitId)).toEqual([
      createBattleUnitId("ACTOR"),
      createBattleUnitId("ALLY_1"),
    ]);
  });

  it("UT-R-CFS-01-007: a `side: ALL` damage binding is left alone — R-CFS-01 inverts ALLY↔ENEMY only, and ALL already covers both camps", () => {
    const actor = confusedActor();
    const ally = unit("ALLY_1", "ALLY", { column: "CENTER", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const attack = damageAction("ACT_ATTACK");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        {
          targetBindingId: createTargetBindingId("TGT_1"),
          selector: { ...ENEMY_ALL_SELECTOR, side: "ALL" },
        },
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
          actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map([[attack.effectActionDefinitionId, attack]]);

    const plan = resolveSkillOrder(skill, actor, [actor, ally, enemy], effectActions);

    // 反転して`ALLY`へ狭めてしまうと敵が候補から落ちる。両陣営が残ることで確認する
    // （並びはR-TGT-02の使用者からの距離昇順そのまま）。
    expect(
      plan.resolvedBindings.get(createTargetBindingId("TGT_1"))!.units.map((u) => u.battleUnitId),
    ).toEqual([
      createBattleUnitId("ACTOR"),
      createBattleUnitId("ENEMY_1"),
      createBattleUnitId("ALLY_1"),
    ]);
  });

  it("UT-R-CFS-01-008: the recursive fallback inversion follows the same ALLY↔ENEMY-only rule", () => {
    const actor = confusedActor();
    const ally = unit("ALLY_1", "ALLY", { column: "CENTER", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const attack = damageAction("ACT_ATTACK");
    // 第一selectorは候補0件になる絞り込み（後列限定・前列しか居ない）を持たせ、
    // 必ずfallbackまで降りるようにする。
    const emptyThenFallback = (fallbackSide: "ENEMY" | "ALL"): TargetSelectorDefinition => ({
      ...ENEMY_ALL_SELECTOR,
      filters: [{ kind: "POSITION_ROW", row: "BACK" }],
      fallback: { ...ENEMY_ALL_SELECTOR, side: fallbackSide },
    });
    const skillWith = (fallbackSide: "ENEMY" | "ALL"): SkillDefinition =>
      skillOf({
        kind: "IMMEDIATE",
        targetBindings: [
          {
            targetBindingId: createTargetBindingId("TGT_1"),
            selector: emptyThenFallback(fallbackSide),
          },
        ],
        steps: [
          {
            kind: "ACTION",
            stepCondition: { kind: "TRUE" },
            targetCondition: { kind: "TRUE" },
            target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_1") },
            actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
          },
        ],
      });
    const effectActions = new Map([[attack.effectActionDefinitionId, attack]]);
    const units = [actor, ally, enemy];

    // `fallback.side: ENEMY` は反転して自陣営へ向かう。
    expect(
      resolveSkillOrder(skillWith("ENEMY"), actor, units, effectActions)
        .resolvedBindings.get(createTargetBindingId("TGT_1"))!
        .units.map((u) => u.battleUnitId),
    ).toEqual([createBattleUnitId("ACTOR"), createBattleUnitId("ALLY_1")]);

    // `fallback.side: ALL` は反転せず両陣営のまま残る。
    expect(
      resolveSkillOrder(skillWith("ALL"), actor, units, effectActions)
        .resolvedBindings.get(createTargetBindingId("TGT_1"))!
        .units.map((u) => u.battleUnitId),
    ).toEqual([
      createBattleUnitId("ACTOR"),
      createBattleUnitId("ENEMY_1"),
      createBattleUnitId("ALLY_1"),
    ]);
  });

  it("UT-R-CFS-01-009: a BINDING_DERIVED damage binding inverts its base binding too — leaving the base on the original side would make the area select nobody", () => {
    // `area` は基準ユニットと同じ陣営の候補だけを採る（`u.side === base.side`）。
    // base を元の陣営に残すと反転後の候補が常に0件になり、そのASは一切ダメージを
    // 与えなくなる。base binding はどのstepの対象でもないため、`DAMAGE` stepの
    // 対象集合だけを見る収集では拾えない。
    const actor = confusedActor();
    const allySameRow = unit("ALLY_1", "ALLY", { column: "CENTER", row: "FRONT" });
    const allyOtherRow = unit("ALLY_2", "ALLY", { column: "CENTER", row: "BACK" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const enemyOtherRow = unit("ENEMY_2", "ENEMY", { column: "LEFT", row: "BACK" });
    const attack = damageAction("ACT_ATTACK");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        // どのstepの対象でもなく、`TGT_ROW` の基準を供給するためだけに解決される。
        {
          targetBindingId: createTargetBindingId("TGT_BASE"),
          selector: { ...ENEMY_ALL_SELECTOR, count: 1, order: ["DEFAULT"] },
        },
        {
          targetBindingId: createTargetBindingId("TGT_ROW"),
          selector: {
            kind: "BINDING_DERIVED",
            side: "ENEMY",
            base: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_BASE") },
            area: { kind: "SAME_ROW_AS_BASE", includeBase: true },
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
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_ROW") },
          actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map([[attack.effectActionDefinitionId, attack]]);
    const units = [actor, allySameRow, allyOtherRow, enemy, enemyOtherRow];

    // 基準は反転後の陣営から選び直され（距離0の使用者自身）、横一列も自陣営の前列になる。
    expect(
      resolveSkillOrder(skill, actor, units, effectActions)
        .resolvedBindings.get(createTargetBindingId("TGT_ROW"))!
        .units.map((u) => u.battleUnitId),
    ).toEqual([createBattleUnitId("ACTOR"), createBattleUnitId("ALLY_1")]);

    // 混乱していなければ宣言どおり敵前列のまま。
    expect(
      resolveSkillOrder(
        skill,
        unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }),
        units,
        effectActions,
      )
        .resolvedBindings.get(createTargetBindingId("TGT_ROW"))!
        .units.map((u) => u.battleUnitId),
    ).toEqual([createBattleUnitId("ENEMY_1")]);
  });

  it("UT-R-CFS-01-010: a BINDING_DERIVED that only appears inside the fallback tree inverts its base binding too", () => {
    // `invertSelectorSide` は `fallback` を再帰的に反転するため、base の追随も同じ
    // 深さまで及ばないと、fallbackへ降りた瞬間に基準だけが元の陣営に残り、`area` の
    // 同陣営絞り込みで再び候補0件になる。
    const actor = confusedActor();
    const allySameRow = unit("ALLY_1", "ALLY", { column: "CENTER", row: "FRONT" });
    const allyOtherRow = unit("ALLY_2", "ALLY", { column: "CENTER", row: "BACK" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const enemyOtherRow = unit("ENEMY_2", "ENEMY", { column: "LEFT", row: "BACK" });
    const attack = damageAction("ACT_ATTACK");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        {
          targetBindingId: createTargetBindingId("TGT_BASE"),
          selector: { ...ENEMY_ALL_SELECTOR, count: 1, order: ["DEFAULT"] },
        },
        {
          targetBindingId: createTargetBindingId("TGT_ATTACK"),
          // 第一selectorは誰も居ない右列に絞り、必ずfallbackまで降りるようにする。
          selector: {
            ...ENEMY_ALL_SELECTOR,
            filters: [{ kind: "POSITION_COLUMN", column: "RIGHT" }],
            fallback: {
              kind: "BINDING_DERIVED",
              side: "ENEMY",
              base: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_BASE") },
              area: { kind: "SAME_ROW_AS_BASE", includeBase: true },
              filters: [],
              order: ["DEFAULT"],
              includeDefeated: false,
            },
          },
        },
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: createTargetBindingId("TGT_ATTACK") },
          actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map([[attack.effectActionDefinitionId, attack]]);
    const units = [actor, allySameRow, allyOtherRow, enemy, enemyOtherRow];

    expect(
      resolveSkillOrder(skill, actor, units, effectActions)
        .resolvedBindings.get(createTargetBindingId("TGT_ATTACK"))!
        .units.map((u) => u.battleUnitId),
    ).toEqual([createBattleUnitId("ACTOR"), createBattleUnitId("ALLY_1")]);

    // 混乱していなければ宣言どおり敵前列のまま。
    expect(
      resolveSkillOrder(
        skill,
        unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" }),
        units,
        effectActions,
      )
        .resolvedBindings.get(createTargetBindingId("TGT_ATTACK"))!
        .units.map((u) => u.battleUnitId),
    ).toEqual([createBattleUnitId("ENEMY_1")]);
  });
});

describe("collectPreAttackObservations (R-ATM-03)", () => {
  const TGT_1 = createTargetBindingId("TGT_1");
  const TGT_2 = createTargetBindingId("TGT_2");

  function enDamageAction(id: string): EffectActionDefinition {
    const base = damageAction(id);
    if (base.kind !== "DAMAGE") {
      throw new Error("damageAction must build a DAMAGE definition");
    }
    return { ...base, payload: { ...base.payload, damageType: "EN" } };
  }

  function healAction(id: string): EffectActionDefinition {
    return {
      kind: "HEAL",
      effectActionDefinitionId: createEffectActionDefinitionId(id),
      metadata: { tags: [] },
      payload: {
        formula: { kind: "CONSTANT", value: 10 },
        distribution: "NONE",
        overheal: "DISCARD",
      },
    };
  }

  it("UT-R-ATM-03-001: enumerates every unit a DAMAGE step can target, in step-then-binding order, deduped on first occurrence", () => {
    const actor = unit("ACTOR", "ALLY", { column: "CENTER", row: "FRONT" });
    const near = unit("NEAR", "ENEMY", { column: "CENTER", row: "FRONT" });
    const far = unit("FAR", "ENEMY", { column: "LEFT", row: "BACK" });
    const attack = damageAction("ACT_ATTACK");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [{ targetBindingId: TGT_1, selector: ENEMY_ALL_SELECTOR }],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: TGT_1 },
          actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
        },
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: TGT_1 },
          actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map([[attack.effectActionDefinitionId, attack]]);
    const units = [actor, far, near];
    const plan = resolveSkillOrder(skill, actor, units, effectActions);

    expect(
      collectPreAttackObservations(
        skill.resolution.kind === "IMMEDIATE" ? skill.resolution.steps : [],
        plan.resolvedBindings,
        actor,
        units,
        effectActions,
      ),
    ).toEqual([
      { targetUnitId: createBattleUnitId("NEAR"), damageTypes: ["PHYSICAL"] },
      { targetUnitId: createBattleUnitId("FAR"), damageTypes: ["PHYSICAL"] },
    ]);
  });

  it("UT-R-ATM-03-002: a BRANCH that will not be taken still contributes its DAMAGE targets, and damage types accumulate across branches", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const physical = damageAction("ACT_PHYSICAL");
    const en = enDamageAction("ACT_EN");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [{ targetBindingId: TGT_1, selector: ENEMY_ALL_SELECTOR }],
      steps: [
        {
          kind: "BRANCH",
          condition: {
            kind: "TARGET_SET_COUNT",
            target: { kind: "BINDING", targetBindingId: TGT_1 },
            countOf: "ALIVE",
            op: "GTE",
            value: 99,
          },
          thenSteps: [
            {
              kind: "ACTION",
              stepCondition: { kind: "TRUE" },
              targetCondition: { kind: "TRUE" },
              target: { kind: "BINDING", targetBindingId: TGT_1 },
              actions: [{ effectActionDefinitionId: physical.effectActionDefinitionId }],
            },
          ],
          elseSteps: [
            {
              kind: "ACTION",
              stepCondition: { kind: "TRUE" },
              targetCondition: { kind: "TRUE" },
              target: { kind: "BINDING", targetBindingId: TGT_1 },
              actions: [{ effectActionDefinitionId: en.effectActionDefinitionId }],
            },
          ],
        },
      ],
    });
    const effectActions = new Map([
      [physical.effectActionDefinitionId, physical],
      [en.effectActionDefinitionId, en],
    ]);
    const units = [actor, enemy];
    const plan = resolveSkillOrder(skill, actor, units, effectActions);

    expect(
      collectPreAttackObservations(
        skill.resolution.kind === "IMMEDIATE" ? skill.resolution.steps : [],
        plan.resolvedBindings,
        actor,
        units,
        effectActions,
      ),
    ).toEqual([{ targetUnitId: createBattleUnitId("ENEMY_1"), damageTypes: ["PHYSICAL", "EN"] }]);
  });

  it("UT-R-ATM-03-003: non-DAMAGE steps and LAST_ACTION_TARGETS/LAST_DAMAGED_TARGETS references contribute no observation", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const heal = healAction("ACT_HEAL");
    const attack = damageAction("ACT_ATTACK");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [{ targetBindingId: TGT_1, selector: ENEMY_ALL_SELECTOR }],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: TGT_1 },
          actions: [{ effectActionDefinitionId: heal.effectActionDefinitionId }],
        },
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "LAST_DAMAGED_TARGETS" },
          actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map([
      [heal.effectActionDefinitionId, heal],
      [attack.effectActionDefinitionId, attack],
    ]);
    const units = [actor, enemy];
    const plan = resolveSkillOrder(skill, actor, units, effectActions);

    expect(
      collectPreAttackObservations(
        skill.resolution.kind === "IMMEDIATE" ? skill.resolution.steps : [],
        plan.resolvedBindings,
        actor,
        units,
        effectActions,
      ),
    ).toEqual([]);
  });

  it("UT-R-ATM-03-004: a SELF-targeted DAMAGE inside a REPEAT is observed, and a second binding adds its own targets after the first", () => {
    const actor = unit("ACTOR", "ALLY", { column: "LEFT", row: "FRONT" });
    const enemy = unit("ENEMY_1", "ENEMY", { column: "LEFT", row: "FRONT" });
    const attack = damageAction("ACT_ATTACK");
    const skill = skillOf({
      kind: "IMMEDIATE",
      targetBindings: [
        { targetBindingId: TGT_1, selector: ENEMY_ALL_SELECTOR },
        {
          targetBindingId: TGT_2,
          selector: {
            kind: "SELECT",
            side: "ALLY",
            count: "ALL",
            filters: [],
            order: ["DEFAULT"],
            includeDefeated: false,
          },
        },
      ],
      steps: [
        {
          kind: "REPEAT",
          count: 2,
          steps: [
            {
              kind: "ACTION",
              stepCondition: { kind: "TRUE" },
              targetCondition: { kind: "TRUE" },
              target: { kind: "SELF" },
              actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
            },
          ],
        },
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: TGT_1 },
          actions: [{ effectActionDefinitionId: attack.effectActionDefinitionId }],
        },
      ],
    });
    const effectActions = new Map([[attack.effectActionDefinitionId, attack]]);
    const units = [actor, enemy];
    const plan = resolveSkillOrder(skill, actor, units, effectActions);

    expect(
      collectPreAttackObservations(
        skill.resolution.kind === "IMMEDIATE" ? skill.resolution.steps : [],
        plan.resolvedBindings,
        actor,
        units,
        effectActions,
      ),
    ).toEqual([
      { targetUnitId: createBattleUnitId("ACTOR"), damageTypes: ["PHYSICAL"] },
      { targetUnitId: createBattleUnitId("ENEMY_1"), damageTypes: ["PHYSICAL"] },
    ]);
  });
});

describe("containsAttack (R-ATM-02 攻撃を含むスキル)", () => {
  const TGT_ENEMY = createTargetBindingId("TGT_ENEMY");
  const attack = damageAction("ACT_ATTACK");
  const buff: EffectActionDefinition = {
    kind: "HEAL",
    effectActionDefinitionId: createEffectActionDefinitionId("ACT_HEAL"),
    metadata: { tags: [] },
    payload: {
      formula: { kind: "CONSTANT", value: 10 },
      distribution: "NONE",
      overheal: "DISCARD",
    },
  };
  const effectActions = new Map([
    [attack.effectActionDefinitionId, attack],
    [buff.effectActionDefinitionId, buff],
  ]);

  function actionStep(
    target: { kind: "SELF" } | { kind: "BINDING"; targetBindingId: typeof TGT_ENEMY },
    effectActionDefinitionId: EffectActionDefinitionId,
  ) {
    return {
      kind: "ACTION" as const,
      stepCondition: { kind: "TRUE" as const },
      targetCondition: { kind: "TRUE" as const },
      target,
      actions: [{ effectActionDefinitionId }],
    };
  }

  it("UT-R-ATM-02-005: a DAMAGE applied to a bound target makes the skill an attack", () => {
    expect(
      containsAttack(
        [
          actionStep(
            { kind: "BINDING", targetBindingId: TGT_ENEMY },
            attack.effectActionDefinitionId,
          ),
        ],
        effectActions,
      ),
    ).toBe(true);
  });

  it("UT-R-ATM-02-006: a skill without DAMAGE, or whose only DAMAGE hits the user itself (HP cost), is not an attack", () => {
    expect(
      containsAttack(
        [
          actionStep(
            { kind: "BINDING", targetBindingId: TGT_ENEMY },
            buff.effectActionDefinitionId,
          ),
        ],
        effectActions,
      ),
    ).toBe(false);
    expect(
      containsAttack(
        [actionStep({ kind: "SELF" }, attack.effectActionDefinitionId)],
        effectActions,
      ),
    ).toBe(false);
  });

  it("UT-R-ATM-02-007: DAMAGE nested in any BRANCH arm, RANDOM_BRANCH branch, or REPEAT counts structurally without evaluating conditions", () => {
    const damaging = [
      actionStep({ kind: "BINDING", targetBindingId: TGT_ENEMY }, attack.effectActionDefinitionId),
    ];
    expect(
      containsAttack(
        [
          {
            kind: "BRANCH",
            condition: { kind: "NOT", condition: { kind: "TRUE" } },
            thenSteps: [],
            elseSteps: damaging,
          },
        ],
        effectActions,
      ),
    ).toBe(true);
    expect(
      containsAttack(
        [
          {
            kind: "RANDOM_BRANCH",
            mode: "WEIGHTED_ONE",
            branches: [
              { weight: 1, steps: [] },
              { weight: 1, steps: damaging },
            ],
          },
        ],
        effectActions,
      ),
    ).toBe(true);
    expect(containsAttack([{ kind: "REPEAT", count: 2, steps: damaging }], effectActions)).toBe(
      true,
    );
  });

  describe("collectAttackRedirectSteps (R-INT-02 攻撃しない分岐)", () => {
    const enemy = { kind: "BINDING" as const, targetBindingId: TGT_ENEMY };

    it("UT-R-INT-02-030: an attack skill's branch arm without DAMAGE is collected, the damaging arm is not", () => {
      const support = actionStep(enemy, buff.effectActionDefinitionId);
      const strike = actionStep(enemy, attack.effectActionDefinitionId);
      const collected = collectAttackRedirectSteps(
        [
          {
            kind: "BRANCH",
            condition: { kind: "TRUE" },
            thenSteps: [support],
            elseSteps: [strike],
          },
        ],
        effectActions,
      );
      expect([...collected]).toEqual([support]);
    });

    it("UT-R-INT-02-031: nothing is collected for a skill without attack, a step sharing its path with DAMAGE, or a SELF step", () => {
      const support = actionStep(enemy, buff.effectActionDefinitionId);
      expect(collectAttackRedirectSteps([support], effectActions).size).toBe(0);

      // 分岐の外にダメージがあれば、どの腕もダメージと同じ経路に乗る。
      const armSupport = actionStep(enemy, buff.effectActionDefinitionId);
      expect(
        collectAttackRedirectSteps(
          [
            actionStep(enemy, attack.effectActionDefinitionId),
            {
              kind: "BRANCH",
              condition: { kind: "TRUE" },
              thenSteps: [armSupport],
              elseSteps: [],
            },
          ],
          effectActions,
        ).size,
      ).toBe(0);

      const selfSupport = actionStep({ kind: "SELF" }, buff.effectActionDefinitionId);
      expect(
        collectAttackRedirectSteps(
          [
            {
              kind: "BRANCH",
              condition: { kind: "TRUE" },
              thenSteps: [selfSupport],
              elseSteps: [actionStep(enemy, attack.effectActionDefinitionId)],
            },
          ],
          effectActions,
        ).size,
      ).toBe(0);
    });

    it("UT-R-INT-02-032: INDEPENDENT random branches share a path, WEIGHTED_ONE branches do not", () => {
      const randomBranch = (mode: "INDEPENDENT" | "WEIGHTED_ONE") => {
        const support = actionStep(enemy, buff.effectActionDefinitionId);
        const steps = [
          {
            kind: "RANDOM_BRANCH" as const,
            mode,
            branches: [
              { probability: 0.5, weight: 1, steps: [support] },
              {
                probability: 0.5,
                weight: 1,
                steps: [actionStep(enemy, attack.effectActionDefinitionId)],
              },
            ],
          },
        ];
        return { support, collected: collectAttackRedirectSteps(steps, effectActions) };
      };
      expect(randomBranch("INDEPENDENT").collected.size).toBe(0);
      const weighted = randomBranch("WEIGHTED_ONE");
      expect([...weighted.collected]).toEqual([weighted.support]);
    });

    it("UT-R-INT-02-033: a sibling DAMAGE inside the same arm (including inside REPEAT) keeps the arm's steps out", () => {
      const support = actionStep(enemy, buff.effectActionDefinitionId);
      expect(
        collectAttackRedirectSteps(
          [
            {
              kind: "BRANCH",
              condition: { kind: "TRUE" },
              thenSteps: [
                support,
                {
                  kind: "REPEAT",
                  count: 2,
                  steps: [actionStep(enemy, attack.effectActionDefinitionId)],
                },
              ],
              elseSteps: [],
            },
          ],
          effectActions,
        ).size,
      ).toBe(0);
    });

    it("UT-R-INT-02-035: inside a REPEAT of 2 or more, arms drawn in different iterations share a path; a single iteration keeps them apart", () => {
      const repeatedChoice = (count: number) => {
        const support = actionStep(enemy, buff.effectActionDefinitionId);
        const steps = [
          {
            kind: "REPEAT" as const,
            count,
            steps: [
              {
                kind: "RANDOM_BRANCH" as const,
                mode: "WEIGHTED_ONE" as const,
                branches: [
                  { weight: 1, steps: [support] },
                  { weight: 1, steps: [actionStep(enemy, attack.effectActionDefinitionId)] },
                ],
              },
            ],
          },
        ];
        return { support, collected: collectAttackRedirectSteps(steps, effectActions) };
      };
      // 1回目に付与、2回目にダメージを引けば、付与と同じ経路でダメージも起きる。
      expect(repeatedChoice(2).collected.size).toBe(0);
      const once = repeatedChoice(1);
      expect([...once.collected]).toEqual([once.support]);
    });

    it("UT-R-INT-02-037: a hit-conditioned action keeps the original target while its sibling action is redirected", () => {
      const attacker = unit("ally:attacker", "ALLY", { column: "LEFT", row: "FRONT" });
      const original = unit("enemy:original", "ENEMY", { column: "LEFT", row: "FRONT" });
      const destination = unit("enemy:destination", "ENEMY", { column: "CENTER", row: "FRONT" });
      const step = {
        ...actionStep(enemy, buff.effectActionDefinitionId),
        actions: [
          {
            effectActionDefinitionId: buff.effectActionDefinitionId,
            hitCondition: { scope: "TRIGGER_SKILL_USE" as const },
          },
          { effectActionDefinitionId: buff.effectActionDefinitionId },
        ],
      };
      const origin = {
        originalTargetUnitId: original.battleUnitId,
        effectInstanceId: createEffectInstanceId("ei-redirect"),
        causeEffectActionDefinitionId: createEffectActionDefinitionId("ACT_REDIRECT"),
      };
      const applications = resolveActionStepApplications(
        step,
        new Map([[TGT_ENEMY, { units: [original], includeDefeated: false }]]),
        attacker,
        [attacker, original, destination],
        effectActions,
        undefined,
        undefined,
        undefined,
        (target) =>
          target.battleUnitId === original.battleUnitId ? { destination, origin } : undefined,
      );

      // 命中条件付きは元の対象で命中を判定するため置き換えず、命中条件の無い効果だけを向け直す。
      expect(
        applications.map((application) => ({
          target: application.targetUnitId,
          redirected: application.attackRedirectedFrom !== undefined,
        })),
      ).toEqual([
        { target: "enemy:original", redirected: false },
        { target: "enemy:destination", redirected: true },
      ]);
    });
  });
});
