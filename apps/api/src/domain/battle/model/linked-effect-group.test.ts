import { markerHoldingsOf } from "./marker-holdings.js";
import { describe, expect, it } from "vitest";
import {
  NO_EFFECT_INSTANCE_IDS,
  NO_MARKER_INSTANCE_IDS,
  collectLinkedGroupCascade,
  linkedGroupKeyOf,
} from "./linked-effect-group.js";
import { createBattleUnit, type BattleUnit } from "./battle-unit.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "./applied-effect.js";
import type { MarkerState } from "./marker-state.js";
import type { BattlePartyMember } from "./battle-party.js";
import type { FormationPosition } from "./formation-input.js";
import { toGlobalCoordinate } from "./global-coordinate.js";
import {
  createEffectInstanceId,
  createMarkerInstanceId,
  createSkillUseId,
} from "../../shared/event-ids.js";
import { createBattleUnitId } from "../../shared/ids.js";
import {
  createEffectActionDefinitionId,
  createMarkerId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type {
  DurationDefinition,
  LinkedEffectGroupRole,
} from "../../catalog/definitions/duration-definition.js";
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

const EFFECT_ACTION_DEFINITION_ID = createEffectActionDefinitionId("ACT_LINK");

function durationDefinition(
  linkedEffectGroupId: string | null,
  linkedEffectGroupRole?: LinkedEffectGroupRole,
): DurationDefinition {
  return {
    dispellable: true,
    linkedEffectGroupId,
    ...(linkedEffectGroupRole !== undefined ? { linkedEffectGroupRole } : {}),
  };
}

function effect(
  id: string,
  target: BattleUnit,
  linkedEffectGroupId: string | null,
  linkedEffectGroupRole?: LinkedEffectGroupRole,
): AppliedEffect {
  return {
    effectInstanceId: createEffectInstanceId(id),
    effectActionDefinitionId: EFFECT_ACTION_DEFINITION_ID,
    kindKey: effectKindKeyFromDefinitionId(EFFECT_ACTION_DEFINITION_ID),
    duplicate: true,
    sourceUnitId: target.battleUnitId,
    targetUnitId: target.battleUnitId,
    magnitude: 10,
    categories: ["BUFF"],
    duration: { definition: durationDefinition(linkedEffectGroupId, linkedEffectGroupRole) },
    appliedTurnNumber: 1,
  };
}

function marker(
  id: string,
  target: BattleUnit,
  linkedEffectGroupId: string | null,
  linkedEffectGroupRole?: LinkedEffectGroupRole,
): MarkerState {
  return {
    markerInstanceId: createMarkerInstanceId(id),
    markerId: createMarkerId("MARKER_LINK"),
    sourceUnitId: target.battleUnitId,
    targetUnitId: target.battleUnitId,
    stackCount: 1,
    stackMax: null,
    decayingStackCount: 0,
    duration: { definition: durationDefinition(linkedEffectGroupId, linkedEffectGroupRole) },
  };
}

function effectSeeds(...effects: readonly AppliedEffect[]) {
  return {
    effectInstanceIds: new Set(effects.map((instance) => instance.effectInstanceId)),
    markerInstanceIds: NO_MARKER_INSTANCE_IDS,
  };
}

function markerSeeds(...markers: readonly MarkerState[]) {
  return {
    effectInstanceIds: NO_EFFECT_INSTANCE_IDS,
    markerInstanceIds: new Set(markers.map((instance) => instance.markerInstanceId)),
  };
}

describe("collectLinkedGroupCascade", () => {
  it("UT-R-EFF-09-001 (R-EFF-09): returns just the initial set when none of its instances share a linkedEffectGroupId", () => {
    const target = unit("target-1");
    const parent = effect("parent", target, null);
    const sibling = effect("sibling", target, null);
    const units = [{ ...target, appliedEffects: [parent, sibling] }];

    const result = collectLinkedGroupCascade(units, effectSeeds(parent));

    expect(result).toEqual({
      effectInstanceIds: new Set([parent.effectInstanceId]),
      markerInstanceIds: new Set(),
    });
  });

  it("UT-R-EFF-09-002 (R-EFF-09): expands to sibling instances sharing the same linkedEffectGroupId on the same unit", () => {
    const target = unit("target-1");
    const parent = effect("parent", target, "GROUP_A");
    const child = effect("child", target, "GROUP_A");
    const unrelated = effect("unrelated", target, "GROUP_B");
    const units = [{ ...target, appliedEffects: [parent, child, unrelated] }];

    const result = collectLinkedGroupCascade(units, effectSeeds(parent));

    expect(result.effectInstanceIds).toEqual(
      new Set([parent.effectInstanceId, child.effectInstanceId]),
    );
  });

  it("UT-R-EFF-09-003 (R-EFF-09): expands across different units holding the same linkedEffectGroupId", () => {
    const targetA = unit("target-a");
    const targetB = unit("target-b");
    const parent = effect("parent", targetA, "GROUP_A");
    const child = effect("child", targetB, "GROUP_A");
    const units = [
      { ...targetA, appliedEffects: [parent] },
      { ...targetB, appliedEffects: [child] },
    ];

    const result = collectLinkedGroupCascade(units, effectSeeds(parent));

    expect(result.effectInstanceIds).toEqual(
      new Set([parent.effectInstanceId, child.effectInstanceId]),
    );
  });

  it("UT-R-EFF-09-031 [R-EFF-09]: a HOLDER-scoped group cascades only within the unit holding the seed, leaving the same group on another unit intact", () => {
    const holderScoped = <T extends AppliedEffect | MarkerState>(instance: T): T => ({
      ...instance,
      duration: {
        ...instance.duration,
        definition: { ...instance.duration.definition, linkedEffectGroupScope: "HOLDER" },
      },
    });
    const targetA = unit("target-a");
    const targetB = unit("target-b");
    const parentA = holderScoped(marker("marker-a", targetA, "GROUP_SCAR_TEMP", "PARENT"));
    const childA = holderScoped(effect("child-a", targetA, "GROUP_SCAR_TEMP", "CHILD"));
    const parentB = holderScoped(marker("marker-b", targetB, "GROUP_SCAR_TEMP", "PARENT"));
    const childB = holderScoped(effect("child-b", targetB, "GROUP_SCAR_TEMP", "CHILD"));
    const units = [
      { ...targetA, appliedEffects: [childA], markers: markerHoldingsOf([parentA]) },
      { ...targetB, appliedEffects: [childB], markers: markerHoldingsOf([parentB]) },
    ];

    const result = collectLinkedGroupCascade(units, markerSeeds(parentA));

    expect(result).toEqual({
      effectInstanceIds: new Set([childA.effectInstanceId]),
      markerInstanceIds: new Set([parentA.markerInstanceId]),
    });
  });

  it("UT-R-EFF-09-032 [R-EFF-09]: a HOLDER-scoped group never collides with a BATTLE-scoped group whose id happens to spell the holder-qualified key", () => {
    const target = unit("ally:1");
    const holderParent: MarkerState = {
      ...marker("marker-holder", target, "GROUP_A", "PARENT"),
    };
    const holderScopedParent: MarkerState = {
      ...holderParent,
      duration: {
        ...holderParent.duration,
        definition: { ...holderParent.duration.definition, linkedEffectGroupScope: "HOLDER" },
      },
    };
    // 別グループ: BATTLE範囲で、IDがたまたま「GROUP_A@ally:1」。
    const unrelatedChild = effect("battle-child", target, "GROUP_A@ally:1", "CHILD");
    const units = [
      {
        ...target,
        appliedEffects: [unrelatedChild],
        markers: markerHoldingsOf([holderScopedParent]),
      },
    ];

    const result = collectLinkedGroupCascade(units, markerSeeds(holderScopedParent));

    expect(result).toEqual({
      effectInstanceIds: new Set(),
      markerInstanceIds: new Set([holderScopedParent.markerInstanceId]),
    });
  });

  it("UT-R-EFF-09-033 [R-EFF-09]: a SKILL_USE-scoped group cascades only within the members granted by the same skill use", () => {
    const skillUseScoped = (instance: AppliedEffect, skillUse: string): AppliedEffect => ({
      ...instance,
      duration: {
        ...instance.duration,
        definition: { ...instance.duration.definition, linkedEffectGroupScope: "SKILL_USE" },
        linkedGroupSkillUseId: createSkillUseId(skillUse),
      },
    });
    const holder = unit("holder");
    const shield1 = skillUseScoped(effect("shield-1", holder, "GROUP_SET", "PARENT"), "use-1");
    const buff1 = skillUseScoped(effect("buff-1", holder, "GROUP_SET", "CHILD"), "use-1");
    const shield2 = skillUseScoped(effect("shield-2", holder, "GROUP_SET", "PARENT"), "use-2");
    const buff2 = skillUseScoped(effect("buff-2", holder, "GROUP_SET", "CHILD"), "use-2");
    const units = [{ ...holder, appliedEffects: [shield1, buff1, shield2, buff2] }];

    const result = collectLinkedGroupCascade(units, effectSeeds(shield1));

    expect(result.effectInstanceIds).toEqual(
      new Set([shield1.effectInstanceId, buff1.effectInstanceId]),
    );
  });

  it("UT-R-EFF-09-034 [R-EFF-09]: a SKILL_USE-scoped group stays within its holder even when the skill use matches", () => {
    const skillUseScoped = (instance: AppliedEffect): AppliedEffect => ({
      ...instance,
      duration: {
        ...instance.duration,
        definition: { ...instance.duration.definition, linkedEffectGroupScope: "SKILL_USE" },
        linkedGroupSkillUseId: createSkillUseId("use-1"),
      },
    });
    const targetA = unit("target-a");
    const targetB = unit("target-b");
    const parentA = skillUseScoped(effect("parent-a", targetA, "GROUP_SET", "PARENT"));
    const childB = skillUseScoped(effect("child-b", targetB, "GROUP_SET", "CHILD"));
    const units = [
      { ...targetA, appliedEffects: [parentA] },
      { ...targetB, appliedEffects: [childB] },
    ];

    const result = collectLinkedGroupCascade(units, effectSeeds(parentA));

    expect(result.effectInstanceIds).toEqual(new Set([parentA.effectInstanceId]));
  });

  it("UT-R-EFF-09-044 [R-EFF-09]: a SKILL_USE_ANY_HOLDER key ignores the holder and separates skill uses", () => {
    const anyHolderScoped = (instance: AppliedEffect, skillUse: string): AppliedEffect => ({
      ...instance,
      duration: {
        ...instance.duration,
        definition: {
          ...instance.duration.definition,
          linkedEffectGroupScope: "SKILL_USE_ANY_HOLDER",
        },
        linkedGroupSkillUseId: createSkillUseId(skillUse),
      },
    });
    const self = unit("self");
    const ally = unit("ally");
    const shield = anyHolderScoped(effect("shield", self, "GROUP_GUARD", "PARENT"), "use-1");
    const link = anyHolderScoped(effect("link", ally, "GROUP_GUARD", "CHILD"), "use-1");
    const nextLink = anyHolderScoped(effect("next-link", ally, "GROUP_GUARD", "CHILD"), "use-2");

    const shieldKey = linkedGroupKeyOf(shield.duration, self.battleUnitId);
    expect(linkedGroupKeyOf(link.duration, ally.battleUnitId)).toBe(shieldKey);
    expect(linkedGroupKeyOf(nextLink.duration, ally.battleUnitId)).not.toBe(shieldKey);
  });

  it("UT-R-EFF-09-045 [R-EFF-09]: a SKILL_USE_ANY_HOLDER PARENT cascades to the CHILD members another unit holds from the same skill use only", () => {
    const anyHolderScoped = <T extends AppliedEffect | MarkerState>(
      instance: T,
      skillUse: string,
    ): T => ({
      ...instance,
      duration: {
        ...instance.duration,
        definition: {
          ...instance.duration.definition,
          linkedEffectGroupScope: "SKILL_USE_ANY_HOLDER",
        },
        linkedGroupSkillUseId: createSkillUseId(skillUse),
      },
    });
    const self = unit("self");
    const ally = unit("ally");
    const shield1 = anyHolderScoped(effect("shield-1", self, "GROUP_GUARD", "PARENT"), "use-1");
    const immunity1 = anyHolderScoped(effect("immunity-1", self, "GROUP_GUARD", "CHILD"), "use-1");
    const link1 = anyHolderScoped(effect("link-1", ally, "GROUP_GUARD", "CHILD"), "use-1");
    const allyImmunity1 = anyHolderScoped(
      marker("ally-immunity-1", ally, "GROUP_GUARD", "CHILD"),
      "use-1",
    );
    const shield2 = anyHolderScoped(effect("shield-2", self, "GROUP_GUARD", "PARENT"), "use-2");
    const link2 = anyHolderScoped(effect("link-2", ally, "GROUP_GUARD", "CHILD"), "use-2");
    const units = [
      { ...self, appliedEffects: [shield1, immunity1, shield2] },
      { ...ally, appliedEffects: [link1, link2], markers: markerHoldingsOf([allyImmunity1]) },
    ];

    expect(collectLinkedGroupCascade(units, effectSeeds(shield1))).toEqual({
      effectInstanceIds: new Set([
        shield1.effectInstanceId,
        immunity1.effectInstanceId,
        link1.effectInstanceId,
      ]),
      markerInstanceIds: new Set([allyImmunity1.markerInstanceId]),
    });
    // CHILD単独の失効は、別ユニットが保持するPARENTへ波及しない。
    expect(collectLinkedGroupCascade(units, effectSeeds(link2))).toEqual({
      effectInstanceIds: new Set([link2.effectInstanceId]),
      markerInstanceIds: new Set(),
    });
  });

  it("UT-R-EFF-09-004 (R-EFF-09): does not expand through an instance with linkedEffectGroupId null", () => {
    const target = unit("target-1");
    const parent = effect("parent", target, null);
    const other = effect("other", target, null);
    const units = [{ ...target, appliedEffects: [parent, other] }];

    const result = collectLinkedGroupCascade(units, effectSeeds(parent));

    expect(result.effectInstanceIds).toEqual(new Set([parent.effectInstanceId]));
  });

  it("UT-R-EFF-09-009 (R-EFF-09 cross-type): a PARENT MarkerState seed expands to the AppliedEffect children sharing its linkedEffectGroupId", () => {
    const target = unit("target-1");
    const parentMarker = marker("marker-parent", target, "GROUP_A", "PARENT");
    const childEffect = effect("child-effect", target, "GROUP_A", "CHILD");
    const otherChild = effect("other-child", target, "GROUP_A", "CHILD");
    const unrelated = effect("unrelated", target, "GROUP_B");
    const units = [
      {
        ...target,
        appliedEffects: [childEffect, otherChild, unrelated],
        markers: markerHoldingsOf([parentMarker]),
      },
    ];

    const result = collectLinkedGroupCascade(units, markerSeeds(parentMarker));

    expect(result).toEqual({
      effectInstanceIds: new Set([childEffect.effectInstanceId, otherChild.effectInstanceId]),
      markerInstanceIds: new Set([parentMarker.markerInstanceId]),
    });
  });

  it("UT-R-EFF-09-010 (R-EFF-09 cross-type): a PARENT AppliedEffect seed expands to the MarkerState children sharing its linkedEffectGroupId", () => {
    const target = unit("target-1");
    const parentEffect = effect("parent-effect", target, "GROUP_A", "PARENT");
    const childMarker = marker("marker-child", target, "GROUP_A", "CHILD");
    const units = [
      { ...target, appliedEffects: [parentEffect], markers: markerHoldingsOf([childMarker]) },
    ];

    const result = collectLinkedGroupCascade(units, effectSeeds(parentEffect));

    expect(result).toEqual({
      effectInstanceIds: new Set([parentEffect.effectInstanceId]),
      markerInstanceIds: new Set([childMarker.markerInstanceId]),
    });
  });

  it("UT-R-EFF-09-011 (R-EFF-09 cross-type): a CHILD AppliedEffect seed does not cascade to the PARENT MarkerState of the same group", () => {
    const target = unit("target-1");
    const parentMarker = marker("marker-parent", target, "GROUP_A", "PARENT");
    const childEffect = effect("child-effect", target, "GROUP_A", "CHILD");
    const siblingEffect = effect("sibling-effect", target, "GROUP_A", "CHILD");
    const units = [
      {
        ...target,
        appliedEffects: [childEffect, siblingEffect],
        markers: markerHoldingsOf([parentMarker]),
      },
    ];

    const result = collectLinkedGroupCascade(units, effectSeeds(childEffect));

    expect(result).toEqual({
      effectInstanceIds: new Set([childEffect.effectInstanceId]),
      markerInstanceIds: new Set(),
    });
  });

  it("UT-R-EFF-09-012 (R-EFF-09 cross-type): a role-less cross-type group cascades symmetrically from either instance type", () => {
    const target = unit("target-1");
    const legacyMarker = marker("marker-legacy", target, "GROUP_A");
    const legacyEffect = effect("effect-legacy", target, "GROUP_A");
    const units = [
      { ...target, appliedEffects: [legacyEffect], markers: markerHoldingsOf([legacyMarker]) },
    ];

    const fromMarker = collectLinkedGroupCascade(units, markerSeeds(legacyMarker));
    const fromEffect = collectLinkedGroupCascade(units, effectSeeds(legacyEffect));

    const whole = {
      effectInstanceIds: new Set([legacyEffect.effectInstanceId]),
      markerInstanceIds: new Set([legacyMarker.markerInstanceId]),
    };
    expect(fromMarker).toEqual(whole);
    expect(fromEffect).toEqual(whole);
  });

  it("UT-R-EFF-09-013 (R-EFF-09 cross-type): a MarkerState-only group still cascades between MarkerStates across units", () => {
    const targetA = unit("target-a");
    const targetB = unit("target-b");
    const parentMarker = marker("marker-parent", targetA, "GROUP_A", "PARENT");
    const childMarker = marker("marker-child", targetB, "GROUP_A", "CHILD");
    const units = [
      { ...targetA, markers: markerHoldingsOf([parentMarker]) },
      { ...targetB, markers: markerHoldingsOf([childMarker]) },
    ];

    const result = collectLinkedGroupCascade(units, markerSeeds(parentMarker));

    expect(result).toEqual({
      effectInstanceIds: new Set(),
      markerInstanceIds: new Set([parentMarker.markerInstanceId, childMarker.markerInstanceId]),
    });
  });
});
