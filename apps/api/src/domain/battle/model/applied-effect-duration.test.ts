import { describe, expect, it } from "vitest";
import {
  consumeEffectDurations,
  decrementActionEffectDurations,
  decrementGrantingSkillUseDurations,
  decrementOutOfActionGrantDurations,
  decrementSkillUseEffectDurations,
  decrementTurnEffectDurations,
  reapplySkillUseDurationDecrement,
  resolveTimeLimitOwnerUnitId,
} from "./applied-effect-duration.js";
import { createBattleUnit, type BattleUnit } from "./battle-unit.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "./applied-effect.js";
import type { BattlePartyMember } from "./battle-party.js";
import type { FormationPosition } from "./formation-input.js";
import { toGlobalCoordinate } from "./global-coordinate.js";
import {
  createActionId,
  createEffectInstanceId,
  createSkillUseId,
} from "../../shared/event-ids.js";
import { createBattleUnitId } from "../../shared/ids.js";
import {
  createEffectActionDefinitionId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { DurationDefinition } from "../../catalog/definitions/duration-definition.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";

const LIMITS = { maximumAp: 3, maximumPp: 3, maximumExtraGauge: 10 };

function unit(id: string): BattleUnit {
  const position: FormationPosition = { column: "LEFT", row: "FRONT" };
  const member: BattlePartyMember = {
    enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
    battleUnitId: createBattleUnitId(id),
    unitDefinitionId: createUnitDefinitionId("UNIT_A"),
    attribute: "AGGRESSIVE",
    position,
    globalCoordinate: toGlobalCoordinate("ALLY", position),
    combatStats: {
      maximumHp: 100,
      attack: 10,
      defense: 10,
      criticalRate: 0,
      actionSpeed: 10,
      criticalDamageBonus: 0.5,
      affinityBonus: 0,
      subAffinityBonus: 0,
    },
  };
  return createBattleUnit(member, "ALLY", LIMITS);
}

const EFFECT_ACTION_DEFINITION_ID = createEffectActionDefinitionId("ACT_ATK_UP");

function effectOn(
  target: BattleUnit,
  source: BattleUnit,
  durationDefinition: DurationDefinition,
  overrides: Partial<AppliedEffect> = {},
): AppliedEffect {
  const timeLimit = durationDefinition.timeLimit;
  return {
    effectInstanceId: createEffectInstanceId(`effect:${target.battleUnitId}:${Math.random()}`),
    effectActionDefinitionId: EFFECT_ACTION_DEFINITION_ID,
    kindKey: effectKindKeyFromDefinitionId(EFFECT_ACTION_DEFINITION_ID),
    duplicate: true,
    sourceUnitId: source.battleUnitId,
    targetUnitId: target.battleUnitId,
    magnitude: 10,
    categories: ["BUFF"],
    duration: {
      definition: durationDefinition,
      ...(timeLimit !== undefined ? { timeLimitRemaining: timeLimit.count } : {}),
    },
    appliedTurnNumber: 1,
    ...overrides,
  };
}

function withEffects(target: BattleUnit, effects: readonly AppliedEffect[]): BattleUnit {
  return { ...target, appliedEffects: effects };
}

describe("resolveTimeLimitOwnerUnitId", () => {
  it("UT-R-EFF-04-001 (R-EFF-04): resolves EFFECT_TARGET to the effect's targetUnitId", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const effect = effectOn(target, source, {
      timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_TARGET" },
      dispellable: true,
      linkedEffectGroupId: null,
    });

    expect(resolveTimeLimitOwnerUnitId(effect)).toBe(target.battleUnitId);
  });

  it("UT-R-EFF-04-002 (R-EFF-04): resolves EFFECT_SOURCE to the effect's sourceUnitId", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const effect = effectOn(target, source, {
      timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_SOURCE" },
      dispellable: true,
      linkedEffectGroupId: null,
    });

    expect(resolveTimeLimitOwnerUnitId(effect)).toBe(source.battleUnitId);
  });

  it("UT-R-EFF-04-003 (R-EFF-04): resolves BATTLE to the BATTLE sentinel", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const effect = effectOn(target, source, {
      timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE" },
      dispellable: true,
      linkedEffectGroupId: null,
    });

    expect(resolveTimeLimitOwnerUnitId(effect)).toBe("BATTLE");
  });

  it("UT-R-EFF-04-004 (R-EFF-04): defaults to EFFECT_TARGET when owner is omitted", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const effect = effectOn(target, source, {
      timeLimit: { unit: "ACTION", count: 1 },
      dispellable: true,
      linkedEffectGroupId: null,
    });

    expect(resolveTimeLimitOwnerUnitId(effect)).toBe(target.battleUnitId);
  });
});

describe("decrementActionEffectDurations", () => {
  it("UT-R-EFF-04-005 (R-EFF-04 #2/#6 Q-EFF-08): does not decrement on the same action the effect was granted in", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const grantingActionId = createActionId("B_1:action:1");
    const effect = effectOn(
      target,
      source,
      {
        timeLimit: { unit: "ACTION", count: 2, owner: "EFFECT_TARGET" },
        dispellable: true,
        linkedEffectGroupId: null,
      },
      {
        duration: {
          definition: {
            timeLimit: { unit: "ACTION", count: 2, owner: "EFFECT_TARGET" },
            dispellable: true,
            linkedEffectGroupId: null,
          },
          timeLimitRemaining: 2,
          grantedActionId: grantingActionId,
        },
      },
    );
    target = withEffects(target, [effect]);

    const result = decrementActionEffectDurations(
      [source, target],
      target.battleUnitId,
      grantingActionId,
    );

    expect(result.changes).toHaveLength(0);
    const updated = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(updated.appliedEffects[0]!.duration.timeLimitRemaining).toBe(2);
  });

  it("UT-R-EFF-04-022 (R-EFF-04 #2 countGrantAction): decrements on the completion of the granting action whoever acted, and leaves other actions to the owner rule", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const enemy = unit("enemy-1");
    const grantingActionId = createActionId("B_1:action:1");
    const definition: DurationDefinition = {
      timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_TARGET", countGrantAction: true },
      dispellable: true,
      linkedEffectGroupId: null,
    };
    const effect = effectOn(target, source, definition, {
      duration: { definition, timeLimitRemaining: 1, grantedActionId: grantingActionId },
    });
    target = withEffects(target, [effect]);

    // 付与した行動の行動者（敵）は owner（保持者）ではないが、付与した行動の完了で減る。
    const granting = decrementActionEffectDurations(
      [source, target, enemy],
      enemy.battleUnitId,
      grantingActionId,
    );
    expect(granting.changes).toEqual([
      {
        battleUnitId: target.battleUnitId,
        effectInstanceId: effect.effectInstanceId,
        unit: "ACTION",
        before: 1,
        after: 0,
      },
    ]);

    // 別の行動では通常どおり owner の行動だけが減らす。
    const otherAction = decrementActionEffectDurations(
      [source, target, enemy],
      enemy.battleUnitId,
      createActionId("B_1:action:2"),
    );
    expect(otherAction.changes).toHaveLength(0);
  });

  it("UT-R-EFF-04-006 (R-EFF-04 #3/#4): decrements by 1 when the owner (EFFECT_TARGET) completes a later action, not on other units' actions", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const grantingActionId = createActionId("B_1:action:1");
    const nextActionId = createActionId("B_1:action:2");
    const effect = effectOn(
      target,
      source,
      {
        timeLimit: { unit: "ACTION", count: 2, owner: "EFFECT_TARGET" },
        dispellable: true,
        linkedEffectGroupId: null,
      },
      {
        duration: {
          definition: {
            timeLimit: { unit: "ACTION", count: 2, owner: "EFFECT_TARGET" },
            dispellable: true,
            linkedEffectGroupId: null,
          },
          timeLimitRemaining: 2,
          grantedActionId: grantingActionId,
        },
      },
    );
    target = withEffects(target, [effect]);

    // Other unit's action must not decrement it.
    const untouched = decrementActionEffectDurations(
      [source, target],
      source.battleUnitId,
      nextActionId,
    );
    expect(untouched.changes).toHaveLength(0);

    const result = decrementActionEffectDurations(
      [source, target],
      target.battleUnitId,
      nextActionId,
    );
    expect(result.changes).toEqual([
      {
        battleUnitId: target.battleUnitId,
        effectInstanceId: effect.effectInstanceId,
        unit: "ACTION",
        before: 2,
        after: 1,
      },
    ]);
    const updated = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(updated.appliedEffects[0]!.duration.timeLimitRemaining).toBe(1);
  });

  it("UT-R-EFF-04-007 (R-EFF-04 owner=EFFECT_SOURCE): decrements on the SOURCE's action even though the instance is held by the target", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const grantingActionId = createActionId("B_1:action:1");
    const sourceNextActionId = createActionId("B_1:action:3");
    const effect = effectOn(
      target,
      source,
      {
        timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_SOURCE" },
        dispellable: true,
        linkedEffectGroupId: null,
      },
      {
        duration: {
          definition: {
            timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_SOURCE" },
            dispellable: true,
            linkedEffectGroupId: null,
          },
          timeLimitRemaining: 1,
          grantedActionId: grantingActionId,
        },
      },
    );
    target = withEffects(target, [effect]);

    // The target's own action must not decrement a SOURCE-owned duration.
    const untouched = decrementActionEffectDurations(
      [source, target],
      target.battleUnitId,
      createActionId("B_1:action:2"),
    );
    expect(untouched.changes).toHaveLength(0);

    const result = decrementActionEffectDurations(
      [source, target],
      source.battleUnitId,
      sourceNextActionId,
    );
    expect(result.changes).toEqual([
      {
        battleUnitId: target.battleUnitId,
        effectInstanceId: effect.effectInstanceId,
        unit: "ACTION",
        before: 1,
        after: 0,
      },
    ]);
  });

  it("UT-R-EFF-04-008 (R-EFF-04 owner=BATTLE): decrements on ANY unit's action completion", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const other = unit("other-1");
    const grantingActionId = createActionId("B_1:action:1");
    const effect = effectOn(
      target,
      source,
      {
        timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE" },
        dispellable: true,
        linkedEffectGroupId: null,
      },
      {
        duration: {
          definition: {
            timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE" },
            dispellable: true,
            linkedEffectGroupId: null,
          },
          timeLimitRemaining: 1,
          grantedActionId: grantingActionId,
        },
      },
    );
    target = withEffects(target, [effect]);

    const result = decrementActionEffectDurations(
      [source, target, other],
      other.battleUnitId,
      createActionId("B_1:action:2"),
    );

    expect(result.changes).toEqual([
      {
        battleUnitId: target.battleUnitId,
        effectInstanceId: effect.effectInstanceId,
        unit: "ACTION",
        before: 1,
        after: 0,
      },
    ]);
  });

  it("UT-R-EFF-04-009 (R-EFF-04 #5 boundary): expiring instance (after=0) is not removed by the decrement function itself", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const grantingActionId = createActionId("B_1:action:1");
    const effect = effectOn(
      target,
      source,
      {
        timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_TARGET" },
        dispellable: true,
        linkedEffectGroupId: null,
      },
      {
        duration: {
          definition: {
            timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_TARGET" },
            dispellable: true,
            linkedEffectGroupId: null,
          },
          timeLimitRemaining: 1,
          grantedActionId: grantingActionId,
        },
      },
    );
    target = withEffects(target, [effect]);

    const result = decrementActionEffectDurations(
      [source, target],
      target.battleUnitId,
      createActionId("B_1:action:2"),
    );

    const updated = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(updated.appliedEffects).toHaveLength(1);
    expect(updated.appliedEffects[0]!.duration.timeLimitRemaining).toBe(0);
  });

  it("UT-R-EFF-04-010: ignores TURN-unit and battle-persistent effects", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const turnEffect = effectOn(target, source, {
      timeLimit: { unit: "TURN", count: 2 },
      dispellable: true,
      linkedEffectGroupId: null,
    });
    const battleEffect = effectOn(target, source, { dispellable: true, linkedEffectGroupId: null });
    target = withEffects(target, [turnEffect, battleEffect]);

    const result = decrementActionEffectDurations(
      [source, target],
      target.battleUnitId,
      createActionId("B_1:action:9"),
    );

    expect(result.changes).toHaveLength(0);
  });
});

describe("decrementOutOfActionGrantDurations", () => {
  it("UT-R-EFF-04-023 (R-EFF-04 countGrantAction outside an action): decrements only countGrantAction effects granted outside any action", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const scoped: DurationDefinition = {
      timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE", countGrantAction: true },
      dispellable: true,
      linkedEffectGroupId: null,
    };
    const plain: DurationDefinition = {
      timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE" },
      dispellable: true,
      linkedEffectGroupId: null,
    };
    const outside = effectOn(target, source, scoped, {
      duration: { definition: scoped, timeLimitRemaining: 1 },
    });
    const insideAction = effectOn(target, source, scoped, {
      duration: {
        definition: scoped,
        timeLimitRemaining: 1,
        grantedActionId: createActionId("B_1:action:1"),
      },
    });
    const withoutFlag = effectOn(target, source, plain, {
      duration: { definition: plain, timeLimitRemaining: 1 },
    });
    target = withEffects(target, [outside, insideAction, withoutFlag]);

    const result = decrementOutOfActionGrantDurations([source, target]);

    expect(result.changes).toEqual([
      {
        battleUnitId: target.battleUnitId,
        effectInstanceId: outside.effectInstanceId,
        unit: "ACTION",
        before: 1,
        after: 0,
      },
    ]);
  });
});

describe("decrementGrantingSkillUseDurations", () => {
  it("UT-R-EFF-01-070 (countGrantSkillUse): decrements only the countGrantSkillUse effects granted in the ending skill use, regardless of owner", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const endingSkillUseId = createSkillUseId("B_1:skill-use:1");
    const scoped: DurationDefinition = {
      timeLimit: { unit: "SKILL_USE", count: 1, countGrantSkillUse: true },
      dispellable: true,
      linkedEffectGroupId: null,
    };
    const plain: DurationDefinition = {
      timeLimit: { unit: "SKILL_USE", count: 1 },
      dispellable: true,
      linkedEffectGroupId: null,
    };
    // owner は既定の EFFECT_TARGET（保持者）だが、付与したのは別ユニットのスキル使用。
    const grantedHere = effectOn(target, source, scoped, {
      duration: { definition: scoped, timeLimitRemaining: 1, grantedSkillUseId: endingSkillUseId },
    });
    const grantedElsewhere = effectOn(target, source, scoped, {
      duration: {
        definition: scoped,
        timeLimitRemaining: 1,
        grantedSkillUseId: createSkillUseId("B_1:skill-use:0"),
      },
    });
    const withoutFlag = effectOn(target, source, plain, {
      duration: { definition: plain, timeLimitRemaining: 1, grantedSkillUseId: endingSkillUseId },
    });
    target = withEffects(target, [grantedHere, grantedElsewhere, withoutFlag]);

    const result = decrementGrantingSkillUseDurations([source, target], endingSkillUseId);

    expect(result.changes).toEqual([
      {
        battleUnitId: target.battleUnitId,
        effectInstanceId: grantedHere.effectInstanceId,
        unit: "SKILL_USE",
        before: 1,
        after: 0,
      },
    ]);
  });
});

describe("countTriggerSkillUse", () => {
  const bound: DurationDefinition = {
    timeLimit: { unit: "SKILL_USE", count: 1, countTriggerSkillUse: true },
    dispellable: true,
    linkedEffectGroupId: null,
  };
  const attackSkillUseId = createSkillUseId("B_1:skill-use:attack");
  const passiveSkillUseId = createSkillUseId("B_1:skill-use:passive");

  it("UT-R-EFF-01-074 (countTriggerSkillUse): decrements at the end of the triggering skill use, not at the end of the passive that granted it", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const triggered = effectOn(target, source, bound, {
      duration: {
        definition: bound,
        timeLimitRemaining: 1,
        grantedSkillUseId: passiveSkillUseId,
        triggerSkillUseId: attackSkillUseId,
      },
    });
    target = withEffects(target, [triggered]);

    expect(decrementGrantingSkillUseDurations([source, target], passiveSkillUseId).changes).toEqual(
      [],
    );
    expect(decrementGrantingSkillUseDurations([source, target], attackSkillUseId).changes).toEqual([
      {
        battleUnitId: target.battleUnitId,
        effectInstanceId: triggered.effectInstanceId,
        unit: "SKILL_USE",
        before: 1,
        after: 0,
      },
    ]);
  });

  it("UT-R-EFF-01-075 (countTriggerSkillUse): without a triggering skill use, decrements at the end of the skill use that granted it", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const unbound = effectOn(target, source, bound, {
      duration: { definition: bound, timeLimitRemaining: 1, grantedSkillUseId: passiveSkillUseId },
    });
    target = withEffects(target, [unbound]);

    expect(
      decrementGrantingSkillUseDurations([source, target], passiveSkillUseId).changes,
    ).toHaveLength(1);
  });

  it("UT-R-EFF-01-076 (countTriggerSkillUse): other skill uses completing never decrement it, even with owner BATTLE", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const triggered = effectOn(target, source, bound, {
      duration: {
        definition: bound,
        timeLimitRemaining: 1,
        grantedSkillUseId: passiveSkillUseId,
        triggerSkillUseId: attackSkillUseId,
      },
    });
    target = withEffects(target, [triggered]);

    expect(
      decrementSkillUseEffectDurations(
        [source, target],
        source.battleUnitId,
        createSkillUseId("B_1:skill-use:other"),
      ).changes,
    ).toEqual([]);
  });
});

describe("decrementSkillUseEffectDurations (TGT-004 Phase 1, Issue #167)", () => {
  it("UT-R-EFF-01-037: does not decrement on the same skill use the effect was granted in", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const grantingSkillUseId = createSkillUseId("B_1:skill-use:1");
    const effect = effectOn(
      target,
      source,
      {
        timeLimit: { unit: "SKILL_USE", count: 3, owner: "EFFECT_TARGET" },
        dispellable: true,
        linkedEffectGroupId: null,
      },
      {
        duration: {
          definition: {
            timeLimit: { unit: "SKILL_USE", count: 3, owner: "EFFECT_TARGET" },
            dispellable: true,
            linkedEffectGroupId: null,
          },
          timeLimitRemaining: 3,
          grantedSkillUseId: grantingSkillUseId,
        },
      },
    );
    target = withEffects(target, [effect]);

    const result = decrementSkillUseEffectDurations(
      [source, target],
      target.battleUnitId,
      grantingSkillUseId,
    );

    expect(result.changes).toHaveLength(0);
    const updated = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(updated.appliedEffects[0]!.duration.timeLimitRemaining).toBe(3);
  });

  it("UT-R-EFF-01-038: decrements by 1 when the owner (EFFECT_TARGET) completes a later skill use, not on other units' skill uses", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const grantingSkillUseId = createSkillUseId("B_1:skill-use:1");
    const nextSkillUseId = createSkillUseId("B_1:skill-use:2");
    const effect = effectOn(
      target,
      source,
      {
        timeLimit: { unit: "SKILL_USE", count: 3, owner: "EFFECT_TARGET" },
        dispellable: true,
        linkedEffectGroupId: null,
      },
      {
        duration: {
          definition: {
            timeLimit: { unit: "SKILL_USE", count: 3, owner: "EFFECT_TARGET" },
            dispellable: true,
            linkedEffectGroupId: null,
          },
          timeLimitRemaining: 3,
          grantedSkillUseId: grantingSkillUseId,
        },
      },
    );
    target = withEffects(target, [effect]);

    const sourceUsedOwn = decrementSkillUseEffectDurations(
      [source, target],
      source.battleUnitId,
      createSkillUseId("B_1:skill-use:3"),
    );
    expect(sourceUsedOwn.changes).toHaveLength(0);

    const result = decrementSkillUseEffectDurations(
      [source, target],
      target.battleUnitId,
      nextSkillUseId,
    );

    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]).toEqual({
      battleUnitId: target.battleUnitId,
      effectInstanceId: effect.effectInstanceId,
      unit: "SKILL_USE",
      before: 3,
      after: 2,
    });
    const updated = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(updated.appliedEffects[0]!.duration.timeLimitRemaining).toBe(2);
  });

  it("UT-R-EFF-01-040 (owner=EFFECT_SOURCE, mirrors the R-EFF-04 owner=EFFECT_SOURCE case): decrements on the SOURCE's skill use even though the instance is held by the target", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const grantingSkillUseId = createSkillUseId("B_1:skill-use:1");
    const sourceNextSkillUseId = createSkillUseId("B_1:skill-use:3");
    const effect = effectOn(
      target,
      source,
      {
        timeLimit: { unit: "SKILL_USE", count: 1, owner: "EFFECT_SOURCE" },
        dispellable: true,
        linkedEffectGroupId: null,
      },
      {
        duration: {
          definition: {
            timeLimit: { unit: "SKILL_USE", count: 1, owner: "EFFECT_SOURCE" },
            dispellable: true,
            linkedEffectGroupId: null,
          },
          timeLimitRemaining: 1,
          grantedSkillUseId: grantingSkillUseId,
        },
      },
    );
    target = withEffects(target, [effect]);

    // The target's own skill use must not decrement a SOURCE-owned duration.
    const untouched = decrementSkillUseEffectDurations(
      [source, target],
      target.battleUnitId,
      createSkillUseId("B_1:skill-use:2"),
    );
    expect(untouched.changes).toHaveLength(0);

    const result = decrementSkillUseEffectDurations(
      [source, target],
      source.battleUnitId,
      sourceNextSkillUseId,
    );
    expect(result.changes).toEqual([
      {
        battleUnitId: target.battleUnitId,
        effectInstanceId: effect.effectInstanceId,
        unit: "SKILL_USE",
        before: 1,
        after: 0,
      },
    ]);
  });

  it("UT-R-EFF-01-041 (owner=BATTLE, mirrors the R-EFF-04 owner=BATTLE case): decrements on ANY unit's skill use completion", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const other = unit("other-1");
    const grantingSkillUseId = createSkillUseId("B_1:skill-use:1");
    const effect = effectOn(
      target,
      source,
      {
        timeLimit: { unit: "SKILL_USE", count: 1, owner: "BATTLE" },
        dispellable: true,
        linkedEffectGroupId: null,
      },
      {
        duration: {
          definition: {
            timeLimit: { unit: "SKILL_USE", count: 1, owner: "BATTLE" },
            dispellable: true,
            linkedEffectGroupId: null,
          },
          timeLimitRemaining: 1,
          grantedSkillUseId: grantingSkillUseId,
        },
      },
    );
    target = withEffects(target, [effect]);

    const result = decrementSkillUseEffectDurations(
      [source, target, other],
      other.battleUnitId,
      createSkillUseId("B_1:skill-use:2"),
    );

    expect(result.changes).toEqual([
      {
        battleUnitId: target.battleUnitId,
        effectInstanceId: effect.effectInstanceId,
        unit: "SKILL_USE",
        before: 1,
        after: 0,
      },
    ]);
  });

  it("UT-R-EFF-01-039: ignores ACTION/TURN-unit and battle-persistent effects", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const actionEffect = effectOn(target, source, {
      timeLimit: { unit: "ACTION", count: 2 },
      dispellable: true,
      linkedEffectGroupId: null,
    });
    const turnEffect = effectOn(target, source, {
      timeLimit: { unit: "TURN", count: 2 },
      dispellable: true,
      linkedEffectGroupId: null,
    });
    const battleEffect = effectOn(target, source, { dispellable: true, linkedEffectGroupId: null });
    target = withEffects(target, [actionEffect, turnEffect, battleEffect]);

    const result = decrementSkillUseEffectDurations(
      [source, target],
      target.battleUnitId,
      createSkillUseId("B_1:skill-use:9"),
    );

    expect(result.changes).toHaveLength(0);
  });
});

describe("decrementTurnEffectDurations", () => {
  it("UT-R-EFF-06-001 (R-EFF-06 #1/Q-EFF-12): does not decrement on the turn the effect was granted in", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const effect = effectOn(
      target,
      source,
      { timeLimit: { unit: "TURN", count: 2 }, dispellable: true, linkedEffectGroupId: null },
      {
        duration: {
          definition: {
            timeLimit: { unit: "TURN", count: 2 },
            dispellable: true,
            linkedEffectGroupId: null,
          },
          timeLimitRemaining: 2,
          grantedTurnNumber: 3,
        },
      },
    );
    target = withEffects(target, [effect]);

    const result = decrementTurnEffectDurations([source, target], 3);

    expect(result.changes).toHaveLength(0);
  });

  it("UT-R-EFF-06-002 (R-EFF-06 #2/Q-EFF-12): decrements by 1 from the next turn end regardless of which unit is queried", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const effect = effectOn(
      target,
      source,
      { timeLimit: { unit: "TURN", count: 2 }, dispellable: true, linkedEffectGroupId: null },
      {
        duration: {
          definition: {
            timeLimit: { unit: "TURN", count: 2 },
            dispellable: true,
            linkedEffectGroupId: null,
          },
          timeLimitRemaining: 2,
          grantedTurnNumber: 3,
        },
      },
    );
    target = withEffects(target, [effect]);

    const result = decrementTurnEffectDurations([source, target], 4);

    expect(result.changes).toEqual([
      {
        battleUnitId: target.battleUnitId,
        effectInstanceId: effect.effectInstanceId,
        unit: "TURN",
        before: 2,
        after: 1,
      },
    ]);
  });

  it("UT-R-EFF-06-008 (R-EFF-06 #2 exception): an effect declaring timeLimit.countGrantTurn decrements at the end of the turn it was granted in", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const definition = {
      timeLimit: { unit: "TURN", count: 1, countGrantTurn: true },
      dispellable: false,
      linkedEffectGroupId: null,
    } as const;
    const effect = effectOn(target, source, definition, {
      duration: { definition, timeLimitRemaining: 1, grantedTurnNumber: 2 },
    });
    target = withEffects(target, [effect]);

    const result = decrementTurnEffectDurations([source, target], 2);

    expect(result.changes).toEqual([
      {
        battleUnitId: target.battleUnitId,
        effectInstanceId: effect.effectInstanceId,
        unit: "TURN",
        before: 1,
        after: 0,
      },
    ]);
  });

  it("UT-R-EFF-06-003 (R-EFF-06 #2 boundary): reaches 0 and stays in place for the caller to expire", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const effect = effectOn(
      target,
      source,
      { timeLimit: { unit: "TURN", count: 1 }, dispellable: true, linkedEffectGroupId: null },
      {
        duration: {
          definition: {
            timeLimit: { unit: "TURN", count: 1 },
            dispellable: true,
            linkedEffectGroupId: null,
          },
          timeLimitRemaining: 1,
          grantedTurnNumber: 3,
        },
      },
    );
    target = withEffects(target, [effect]);

    const result = decrementTurnEffectDurations([source, target], 4);

    expect(result.changes[0]).toMatchObject({ before: 1, after: 0 });
    const updated = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(updated.appliedEffects[0]!.duration.timeLimitRemaining).toBe(0);
  });

  it("UT-R-EFF-06-004: ignores ACTION-unit and battle-persistent effects", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const actionEffect = effectOn(target, source, {
      timeLimit: { unit: "ACTION", count: 2 },
      dispellable: true,
      linkedEffectGroupId: null,
    });
    const battleEffect = effectOn(target, source, { dispellable: true, linkedEffectGroupId: null });
    target = withEffects(target, [actionEffect, battleEffect]);

    const result = decrementTurnEffectDurations([source, target], 4);

    expect(result.changes).toHaveLength(0);
  });
});

describe("consumeEffectDurations", () => {
  it("UT-R-EFF-07-001 (R-EFF-07): decrements the consumption remaining count of an owned effect matching the given kind", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const e = effectOn(
      target,
      source,
      {
        consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 },
        dispellable: true,
        linkedEffectGroupId: null,
      },
      {
        duration: {
          definition: {
            consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 },
            dispellable: true,
            linkedEffectGroupId: null,
          },
          consumptionRemaining: 1,
        },
      },
    );
    target = withEffects(target, [e]);

    const result = consumeEffectDurations(
      [source, target],
      target.battleUnitId,
      "NEXT_OUTGOING_ATTACK",
    );

    expect(result.changes).toEqual([
      {
        battleUnitId: target.battleUnitId,
        effectInstanceId: e.effectInstanceId,
        kind: "NEXT_OUTGOING_ATTACK",
        before: 1,
        after: 0,
      },
    ]);
    const updated = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(updated.appliedEffects[0]!.duration.consumptionRemaining).toBe(0);
  });

  it("UT-R-EFF-07-016 [R-EFF-07]: a consumption.damageType effect is consumed only by an attack of that damage type", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const enOnly = {
      consumption: { kind: "NEXT_INCOMING_ATTACK", maxCount: 1, damageType: "EN" },
      dispellable: true,
      linkedEffectGroupId: null,
    } as const;
    const anyType = {
      consumption: { kind: "NEXT_INCOMING_ATTACK", maxCount: 1 },
      dispellable: true,
      linkedEffectGroupId: null,
    } as const;
    const enGuard = effectOn(target, source, enOnly, {
      duration: { definition: enOnly, consumptionRemaining: 1 },
    });
    const anyGuard = effectOn(target, source, anyType, {
      duration: { definition: anyType, consumptionRemaining: 1 },
    });
    target = withEffects(target, [enGuard, anyGuard]);

    const consumedBy = (attackDamageType: "PHYSICAL" | "EN") =>
      consumeEffectDurations(
        [source, target],
        target.battleUnitId,
        "NEXT_INCOMING_ATTACK",
        undefined,
        attackDamageType,
      ).changes.map((change) => change.effectInstanceId);

    expect(consumedBy("PHYSICAL")).toEqual([anyGuard.effectInstanceId]);
    expect(consumedBy("EN")).toEqual([enGuard.effectInstanceId, anyGuard.effectInstanceId]);
  });

  it("UT-R-EFF-07-002: ignores effects with a different consumption kind or no consumption clause", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const wrongKind = effectOn(
      target,
      source,
      {
        consumption: { kind: "INCOMING_HIT", maxCount: 2 },
        dispellable: true,
        linkedEffectGroupId: null,
      },
      {
        duration: {
          definition: {
            consumption: { kind: "INCOMING_HIT", maxCount: 2 },
            dispellable: true,
            linkedEffectGroupId: null,
          },
          consumptionRemaining: 2,
        },
      },
    );
    const noConsumption = effectOn(target, source, {
      dispellable: true,
      linkedEffectGroupId: null,
    });
    target = withEffects(target, [wrongKind, noConsumption]);

    const result = consumeEffectDurations(
      [source, target],
      target.battleUnitId,
      "NEXT_OUTGOING_ATTACK",
    );

    expect(result.changes).toHaveLength(0);
  });

  it("UT-R-EFF-07-003: only decrements effects held by the given owner, not other units'", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const other = unit("other-1");
    const e = effectOn(
      target,
      source,
      {
        consumption: { kind: "OUTGOING_HIT", maxCount: 1 },
        dispellable: true,
        linkedEffectGroupId: null,
      },
      {
        duration: {
          definition: {
            consumption: { kind: "OUTGOING_HIT", maxCount: 1 },
            dispellable: true,
            linkedEffectGroupId: null,
          },
          consumptionRemaining: 1,
        },
      },
    );
    target = withEffects(target, [e]);

    const result = consumeEffectDurations(
      [source, target, other],
      other.battleUnitId,
      "OUTGOING_HIT",
    );

    expect(result.changes).toHaveLength(0);
  });

  it("UT-R-EFF-07-004 (boundary): does not decrement below 0 / a already-0 remaining count", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const e = effectOn(
      target,
      source,
      {
        consumption: { kind: "OUTGOING_HIT", maxCount: 1 },
        dispellable: true,
        linkedEffectGroupId: null,
      },
      {
        duration: {
          definition: {
            consumption: { kind: "OUTGOING_HIT", maxCount: 1 },
            dispellable: true,
            linkedEffectGroupId: null,
          },
          consumptionRemaining: 0,
        },
      },
    );
    target = withEffects(target, [e]);

    const result = consumeEffectDurations([source, target], target.battleUnitId, "OUTGOING_HIT");

    expect(result.changes).toHaveLength(0);
  });

  it("UT-R-DMG-07-007: a threshold-gated damage modifier is excluded from the bulk INCOMING_HIT sweep (it consumes only on hits it actually reduced, like R-HIT-04 evasion) but still consumes when instance-targeted", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const durationDefinition = {
      consumption: { kind: "INCOMING_HIT", maxCount: 3 },
      dispellable: true,
      linkedEffectGroupId: null,
    } as const;
    const thresholdGuard = effectOn(target, source, durationDefinition, {
      duration: { definition: durationDefinition, consumptionRemaining: 3 },
      damageModifier: {
        direction: "INCOMING",
        damageType: null,
        damageThreshold: {
          op: "GT",
          formula: { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.2 },
        },
      },
    });
    target = withEffects(target, [thresholdGuard]);

    const bulk = consumeEffectDurations([source, target], target.battleUnitId, "INCOMING_HIT");
    expect(bulk.changes).toHaveLength(0);

    const targeted = consumeEffectDurations(
      [source, target],
      target.battleUnitId,
      "INCOMING_HIT",
      thresholdGuard.effectInstanceId,
    );
    expect(targeted.changes).toEqual([
      {
        battleUnitId: target.battleUnitId,
        effectInstanceId: thresholdGuard.effectInstanceId,
        kind: "INCOMING_HIT",
        before: 3,
        after: 2,
      },
    ]);
  });
});

describe("reapplySkillUseDurationDecrement (TGT-004フェーズ3, Issue #167)", () => {
  it("UT-R-EFF-04-018: decrements by 1 from the CURRENT value on a units array that has since gained an unrelated new AppliedEffect (e.g. from a child PS chain), without touching the new instance", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const existing = effectOn(
      target,
      source,
      { timeLimit: { unit: "SKILL_USE", count: 3 }, dispellable: true, linkedEffectGroupId: null },
      {
        duration: {
          definition: {
            timeLimit: { unit: "SKILL_USE", count: 3 },
            dispellable: true,
            linkedEffectGroupId: null,
          },
          timeLimitRemaining: 3,
        },
      },
    );
    target = withEffects(target, [existing]);
    const targets = decrementSkillUseEffectDurations(
      [source, target],
      target.battleUnitId,
      createSkillUseId("B_1:skill-use:99"),
    ).changes.map((change) => ({
      battleUnitId: change.battleUnitId,
      effectInstanceId: change.effectInstanceId,
    }));
    expect(targets).toHaveLength(1);

    // Simulate a child PS chain granting a brand-new AppliedEffect after the
    // target list above was computed (a different, later units snapshot).
    const freshlyGranted = effectOn(target, source, {
      timeLimit: { unit: "SKILL_USE", count: 1 },
      dispellable: true,
      linkedEffectGroupId: null,
    });
    const postChainTarget = withEffects(target, [existing, freshlyGranted]);

    const result = reapplySkillUseDurationDecrement([source, postChainTarget], targets);

    expect(result.changes).toEqual([
      {
        battleUnitId: target.battleUnitId,
        effectInstanceId: existing.effectInstanceId,
        unit: "SKILL_USE",
        before: 3,
        after: 2,
      },
    ]);
    const updatedTarget = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(updatedTarget.appliedEffects).toHaveLength(2);
    const updatedExisting = updatedTarget.appliedEffects.find(
      (e) => e.effectInstanceId === existing.effectInstanceId,
    )!;
    expect(updatedExisting.duration.timeLimitRemaining).toBe(2);
    const untouchedFresh = updatedTarget.appliedEffects.find(
      (e) => e.effectInstanceId === freshlyGranted.effectInstanceId,
    )!;
    expect(untouchedFresh.duration.timeLimitRemaining).toBe(1);
  });

  it("UT-R-EFF-04-019: silently ignores a target whose effectInstanceId no longer exists (e.g. removed by the chain in the meantime), instead of throwing", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const existing = effectOn(target, source, {
      timeLimit: { unit: "SKILL_USE", count: 3 },
      dispellable: true,
      linkedEffectGroupId: null,
    });
    target = withEffects(target, [existing]);
    const targets = decrementSkillUseEffectDurations(
      [source, target],
      target.battleUnitId,
      createSkillUseId("B_1:skill-use:99"),
    ).changes.map((change) => ({
      battleUnitId: change.battleUnitId,
      effectInstanceId: change.effectInstanceId,
    }));
    expect(targets).toHaveLength(1);

    const postChainTarget = withEffects(target, []);

    const result = reapplySkillUseDurationDecrement([source, postChainTarget], targets);

    expect(result.changes).toHaveLength(0);
    const updatedTarget = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(updatedTarget.appliedEffects).toHaveLength(0);
  });

  it("UT-R-EFF-04-020: an empty targets array returns the units unchanged", () => {
    const source = unit("source-1");
    const target = unit("target-1");

    const result = reapplySkillUseDurationDecrement([source, target], []);

    expect(result.units[0]).toBe(source);
    expect(result.units[1]).toBe(target);
    expect(result.changes).toHaveLength(0);
  });

  it("UT-R-EFF-04-021: recomputes before/after from the CURRENT value rather than reusing a stale snapshot value, so a target already decremented once (2 -> 1) by an independent completion earlier in the chain correctly becomes 1 -> 0 instead of being clobbered back to a stale after:1", () => {
    const source = unit("source-1");
    let target = unit("target-1");
    const existing = effectOn(
      target,
      source,
      { timeLimit: { unit: "SKILL_USE", count: 2 }, dispellable: true, linkedEffectGroupId: null },
      {
        duration: {
          definition: {
            timeLimit: { unit: "SKILL_USE", count: 2 },
            dispellable: true,
            linkedEffectGroupId: null,
          },
          timeLimitRemaining: 2,
        },
      },
    );
    target = withEffects(target, [existing]);
    // Decided from a pre-chain snapshot where the instance was still at 2 —
    // only the identity of the target is kept, not its stale before/after.
    const targets = [
      { battleUnitId: target.battleUnitId, effectInstanceId: existing.effectInstanceId },
    ];

    // Simulate an independent nested completion (e.g. a child PS's own
    // PassiveResolved) having already decremented the SAME instance once
    // during the chain, 2 -> 1, before this outer decrement gets applied.
    const alreadyDecrementedOnceTarget = withEffects(target, [
      { ...existing, duration: { ...existing.duration, timeLimitRemaining: 1 } },
    ]);

    const result = reapplySkillUseDurationDecrement(
      [source, alreadyDecrementedOnceTarget],
      targets,
    );

    expect(result.changes).toEqual([
      {
        battleUnitId: target.battleUnitId,
        effectInstanceId: existing.effectInstanceId,
        unit: "SKILL_USE",
        before: 1,
        after: 0,
      },
    ]);
    const updatedTarget = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(updatedTarget.appliedEffects[0]!.duration.timeLimitRemaining).toBe(0);
  });
});
