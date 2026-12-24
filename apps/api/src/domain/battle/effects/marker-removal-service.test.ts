import type { ChainNotification } from "../events/marker-reduction-notice.js";
import { markerHoldingsOf } from "../model/marker-holdings.js";
import { describe, expect, it } from "vitest";
import { grantMarker, testMarker } from "../../../testing/fixtures/markers.js";
import {
  emitMarkerDurationChangedEvents,
  reduceMarkerStack,
  reduceMarkerStackSteps,
  removeAllMarkerGrantsSteps,
  removeMarkers,
  type MarkerRemovalSeed,
} from "./marker-removal-service.js";
import { decrementActionMarkerDurations } from "../model/marker-duration.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import type { MarkerState } from "../model/marker-state.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import { EventRecorder } from "../events/event-recorder.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import {
  createActionId,
  createEffectInstanceId,
  createSkillUseId,
  type DomainEventId,
} from "../../shared/event-ids.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import {
  createEffectActionDefinitionId,
  createMarkerId,
  createUnitDefinitionId,
  type EffectActionDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { FormationPosition } from "../model/formation-input.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import type { DurationDefinition } from "../../catalog/definitions/duration-definition.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";

const LIMITS = { maximumAp: 3, maximumPp: 3, maximumExtraGauge: 10 };

/** Marker同士のカスケードしか起こさないケース向け（cross-typeの子`AppliedEffect`が存在しない）。 */
const NO_EFFECT_ACTIONS: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition> = new Map();

function statModDefinition(id: string): EffectActionDefinition {
  return {
    effectActionDefinitionId: createEffectActionDefinitionId(id),
    kind: "APPLY_STAT_MOD",
    payload: {
      stat: "ATTACK",
      valueType: "RATIO",
      formula: { kind: "CONSTANT", value: 0 },
      stacking: { mode: "STACKABLE", max: null },
      duration: {
        dispellable: false,
        linkedEffectGroupId: "GROUP_1",
        linkedEffectGroupRole: "CHILD",
      },
    },
    metadata: { tags: [] },
  };
}

/** 既定で`GROUP_1`の`CHILD`ロールを持つ`AppliedEffect`（cross-typeカスケードの被連動側）。 */
function linkedEffect(
  id: string,
  target: BattleUnit,
  definitionId: EffectActionDefinitionId,
  overrides: Partial<AppliedEffect> = {},
): AppliedEffect {
  return {
    effectInstanceId: createEffectInstanceId(id),
    effectActionDefinitionId: definitionId,
    kindKey: effectKindKeyFromDefinitionId(definitionId),
    duplicate: true,
    sourceUnitId: target.battleUnitId,
    targetUnitId: target.battleUnitId,
    magnitude: 0.025,
    categories: ["BUFF"],
    duration: {
      definition: {
        dispellable: false,
        linkedEffectGroupId: "GROUP_1",
        linkedEffectGroupRole: "CHILD",
      },
    },
    appliedTurnNumber: 1,
    ...overrides,
  };
}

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

function seedRecorder(): { recorder: EventRecorder; rootEventId: DomainEventId } {
  const recorder = new EventRecorder(createBattleId("B_1"));
  const seed = recorder.record({
    eventType: "TurnStarted",
    category: "FACT",
    turnNumber: 1,
    cycleNumber: 0,
    resolutionScopeId: recorder.nextResolutionScopeId(),
    payload: { turnNumber: 1 },
  });
  return { recorder, rootEventId: seed.eventId };
}

function baseContext(recorder: EventRecorder, rootEventId: DomainEventId) {
  return {
    recorder,
    turnNumber: 1,
    cycleNumber: 0,
    resolutionScopeId: recorder.nextResolutionScopeId(),
    rootEventId,
    exercise: undefined,
    resolveBreak: undefined,
  };
}

const BATTLE_DURATION: DurationDefinition = {
  dispellable: true,
  linkedEffectGroupId: null,
};

describe("removeMarkers", () => {
  it("UT-R-EFF-10-009: an explicit REMOVED seed removes the MarkerState and emits MarkerRemoved", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const markerId = createMarkerId("MARKER_TEST");

    const granted = grantMarker(
      context,
      [source, target],
      {
        markerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: BATTLE_DURATION,
      },
      rootEventId,
    );

    const seeds: readonly MarkerRemovalSeed[] = [
      {
        battleUnitId: target.battleUnitId,
        markerInstanceId: granted.markerState.markerInstanceId,
        reason: "REMOVED",
      },
    ];
    const result = removeMarkers(
      context,
      granted.units,
      seeds,
      NO_EFFECT_ACTIONS,
      granted.lastEventId,
    );

    const nextTarget = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(nextTarget.markers.grants).toHaveLength(0);
    const events = recorder.getEvents();
    expect(events[events.length - 1]!.eventType).toBe("MarkerRemoved");
    expect(events[events.length - 1]!.payload).toMatchObject({
      reason: "REMOVED",
      cascaded: false,
    });
  });

  it("UT-R-EFF-10-035 [R-EFF-10] (REMOVE_EFFECTS_COUNT_LIMIT, M7-001): reduceMarkerStack removes `count` grants, oldest first, and keeps the newer grants", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const markerId = createMarkerId("MARKER_MAKENKI");

    // Build up 5 stacks via ADD.
    let units: readonly BattleUnit[] = [source, target];
    let lastEventId: DomainEventId = rootEventId;
    for (let i = 0; i < 5; i += 1) {
      const granted = grantMarker(
        context,
        units,
        {
          markerId,
          sourceUnitId: source.battleUnitId,
          targetUnitId: target.battleUnitId,
          stackPolicy: "ADD",
          stackMax: null,
          durationDefinition: BATTLE_DURATION,
        },
        lastEventId,
      );
      units = granted.units;
      lastEventId = granted.lastEventId;
    }

    const before = recorder.getEvents().length;
    const result = reduceMarkerStack(
      context,
      units,
      target.battleUnitId,
      markerId,
      3,
      NO_EFFECT_ACTIONS,
      lastEventId,
    );

    expect(result.changed).toBe(true);
    const grantsBefore = units.find((u) => u.battleUnitId === target.battleUnitId)!.markers.grants;
    const nextTarget = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(nextTarget.markers.grants.map((marker) => marker.markerInstanceId)).toEqual(
      grantsBefore.slice(3).map((marker) => marker.markerInstanceId),
    );
    const emitted = recorder.getEvents().slice(before);
    expect(emitted.map((e) => e.eventType)).toEqual([
      "MarkerRemoved",
      "MarkerRemoved",
      "MarkerRemoved",
    ]);
    expect(
      emitted.map((e) => (e.payload as { markerInstanceId: string }).markerInstanceId),
    ).toEqual(grantsBefore.slice(0, 3).map((marker) => marker.markerInstanceId));
  });

  it("UT-R-EFF-10-036 (REMOVE_EFFECTS_COUNT_LIMIT, M7-001): reduceMarkerStack removes the instance (MarkerRemoved) when count meets or exceeds the stacks", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const markerId = createMarkerId("MARKER_MAKENKI");

    const granted = grantMarker(
      context,
      [source, target],
      {
        markerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: BATTLE_DURATION,
      },
      rootEventId,
    );

    const before = recorder.getEvents().length;
    const result = reduceMarkerStack(
      context,
      granted.units,
      target.battleUnitId,
      markerId,
      3,
      NO_EFFECT_ACTIONS,
      granted.lastEventId,
    );

    expect(result.changed).toBe(true);
    const nextTarget = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(nextTarget.markers.grants).toHaveLength(0);
    expect(
      recorder
        .getEvents()
        .slice(before)
        .map((e) => e.eventType),
    ).toEqual(["MarkerRemoved"]);
  });

  it("UT-R-EFF-10-055 [R-EFF-09, R-EFF-10]: removing one SKILL_USE-linked Marker grant cascades only to the children of that grant", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const other = unit("target-2");
    const { recorder, rootEventId } = seedRecorder();
    const markerId = createMarkerId("MARKER_PARENT");
    const definition = statModDefinition("ACT_CHILD_ATK_UP");
    const parentDuration: DurationDefinition = {
      dispellable: true,
      linkedEffectGroupId: "GROUP_1",
      linkedEffectGroupRole: "PARENT",
      linkedEffectGroupScope: "SKILL_USE",
    };
    const grant = (units: readonly BattleUnit[], holder: BattleUnit, skillUseId: string) =>
      grantMarker(
        {
          ...baseContext(recorder, rootEventId),
          skillUseId: createSkillUseId(skillUseId),
        },
        units,
        {
          markerId,
          sourceUnitId: source.battleUnitId,
          targetUnitId: holder.battleUnitId,
          stackPolicy: "ADD",
          stackMax: null,
          durationDefinition: parentDuration,
        },
        rootEventId,
      );
    const childOf = (id: string, holder: BattleUnit, parent: MarkerState) =>
      linkedEffect(id, holder, definition.effectActionDefinitionId, {
        duration: {
          definition: { ...parentDuration, linkedEffectGroupRole: "CHILD" },
          ...(parent.duration.linkedGroupSkillUseId !== undefined
            ? { linkedGroupSkillUseId: parent.duration.linkedGroupSkillUseId }
            : {}),
          ...(parent.duration.linkedGroupAnchor !== undefined
            ? { linkedGroupAnchor: parent.duration.linkedGroupAnchor }
            : {}),
        },
      });
    const first = grant([source, target, other], target, "SU_1");
    const second = grant(first.units, target, "SU_2");
    const third = grant(second.units, other, "SU_1");
    const units = third.units.map((u) =>
      u.battleUnitId === target.battleUnitId
        ? {
            ...u,
            appliedEffects: [
              childOf("child-1", target, first.markerState),
              childOf("child-2", target, second.markerState),
            ],
          }
        : u.battleUnitId === other.battleUnitId
          ? { ...u, appliedEffects: [childOf("child-3", other, third.markerState)] }
          : u,
    );

    const result = reduceMarkerStack(
      baseContext(recorder, rootEventId),
      units,
      target.battleUnitId,
      markerId,
      1,
      new Map([[definition.effectActionDefinitionId, definition]]),
      rootEventId,
    );

    const nextTarget = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    const nextOther = result.units.find((u) => u.battleUnitId === other.battleUnitId)!;
    expect(nextTarget.markers.grants.map((m) => m.duration.linkedGroupSkillUseId)).toEqual([
      createSkillUseId("SU_2"),
    ]);
    expect(nextTarget.appliedEffects.map((e) => e.effectInstanceId)).toEqual([
      createEffectInstanceId("child-2"),
    ]);
    expect(nextOther.markers.grants).toHaveLength(1);
    expect(nextOther.appliedEffects).toHaveLength(1);
  });

  it("UT-R-EFF-10-056 [R-EFF-10]: removeAllMarkerGrantsSteps removes every grant of the markerId held by the target", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const markerId = createMarkerId("MARKER_OMEN");
    const request = {
      markerId,
      sourceUnitId: source.battleUnitId,
      targetUnitId: target.battleUnitId,
      stackPolicy: "ADD" as const,
      stackMax: null,
      durationDefinition: BATTLE_DURATION,
    };
    const first = grantMarker(context, [source, target], request, rootEventId);
    const second = grantMarker(context, first.units, request, first.lastEventId);

    const steps = removeAllMarkerGrantsSteps(
      context,
      second.units,
      target.battleUnitId,
      markerId,
      NO_EFFECT_ACTIONS,
      second.lastEventId,
    );
    let step = steps.next();
    while (!step.done) {
      step = steps.next(step.value.units);
    }

    expect(step.value.changed).toBe(true);
    expect(
      step.value.units.find((u) => u.battleUnitId === target.battleUnitId)!.markers.grants,
    ).toHaveLength(0);
  });

  it("UT-R-EFF-10-037: reduceMarkerStack is a no-op (changed=false) when the target does not hold the marker", () => {
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);

    const before = recorder.getEvents().length;
    const result = reduceMarkerStack(
      context,
      [target],
      target.battleUnitId,
      createMarkerId("MARKER_ABSENT"),
      2,
      NO_EFFECT_ACTIONS,
      rootEventId,
    );

    expect(result.changed).toBe(false);
    expect(result.units).toEqual([target]);
    expect(recorder.getEvents().slice(before)).toHaveLength(0);
  });

  it("UT-R-EFF-10-010 [R-EFF-09, R-EFF-10]: a linkedEffectGroupId PARENT MarkerState removal cascades to its CHILD MarkerState", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const parentMarkerId = createMarkerId("MARKER_PARENT");
    const childMarkerId = createMarkerId("MARKER_CHILD");
    const groupDuration = (role: "PARENT" | "CHILD"): DurationDefinition => ({
      dispellable: true,
      linkedEffectGroupId: "GROUP_1",
      linkedEffectGroupRole: role,
    });

    const grantedParent = grantMarker(
      context,
      [source, target],
      {
        markerId: parentMarkerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: groupDuration("PARENT"),
      },
      rootEventId,
    );
    const grantedChild = grantMarker(
      context,
      grantedParent.units,
      {
        markerId: childMarkerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: groupDuration("CHILD"),
      },
      grantedParent.lastEventId,
    );

    const seeds: readonly MarkerRemovalSeed[] = [
      {
        battleUnitId: target.battleUnitId,
        markerInstanceId: grantedParent.markerState.markerInstanceId,
        reason: "REMOVED",
      },
    ];
    const result = removeMarkers(
      context,
      grantedChild.units,
      seeds,
      NO_EFFECT_ACTIONS,
      grantedChild.lastEventId,
    );

    const nextTarget = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(nextTarget.markers.grants).toHaveLength(0);
    const events = recorder.getEvents();
    const removedEvents = events.filter((e) => e.eventType === "MarkerRemoved");
    expect(removedEvents).toHaveLength(2);
    expect(removedEvents[0]!.payload).toMatchObject({ markerId: childMarkerId, cascaded: true });
    expect(removedEvents[1]!.payload).toMatchObject({ markerId: parentMarkerId, cascaded: false });
  });

  it("UT-R-EFF-10-011 [R-EFF-09, R-EFF-10]: a linkedEffectGroupId CHILD-only MarkerState removal does not cascade to its PARENT", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const parentMarkerId = createMarkerId("MARKER_PARENT");
    const childMarkerId = createMarkerId("MARKER_CHILD");
    const groupDuration = (role: "PARENT" | "CHILD"): DurationDefinition => ({
      dispellable: true,
      linkedEffectGroupId: "GROUP_1",
      linkedEffectGroupRole: role,
    });

    const grantedParent = grantMarker(
      context,
      [source, target],
      {
        markerId: parentMarkerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: groupDuration("PARENT"),
      },
      rootEventId,
    );
    const grantedChild = grantMarker(
      context,
      grantedParent.units,
      {
        markerId: childMarkerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: groupDuration("CHILD"),
      },
      grantedParent.lastEventId,
    );

    const seeds: readonly MarkerRemovalSeed[] = [
      {
        battleUnitId: target.battleUnitId,
        markerInstanceId: grantedChild.markerState.markerInstanceId,
        reason: "REMOVED",
      },
    ];
    const result = removeMarkers(
      context,
      grantedChild.units,
      seeds,
      NO_EFFECT_ACTIONS,
      grantedChild.lastEventId,
    );

    const nextTarget = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(nextTarget.markers.grants.map((m) => m.markerId)).toEqual([parentMarkerId]);
  });

  it("UT-R-EFF-09-015 (R-EFF-09 cross-type, M7-013): removing a PARENT MarkerState cascades to the CHILD AppliedEffects sharing its linkedEffectGroupId, emitting EffectExpired before MarkerRemoved", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const parentMarkerId = createMarkerId("MARKER_PARENT");
    const definition = statModDefinition("ACT_CHILD_ATK_UP");
    const childEffects = [
      linkedEffect("child-1", target, definition.effectActionDefinitionId),
      linkedEffect("child-2", target, definition.effectActionDefinitionId),
    ];

    const granted = grantMarker(
      context,
      [source, { ...target, appliedEffects: childEffects }],
      {
        markerId: parentMarkerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: {
          dispellable: true,
          linkedEffectGroupId: "GROUP_1",
          linkedEffectGroupRole: "PARENT",
        },
      },
      rootEventId,
    );

    const seeds: readonly MarkerRemovalSeed[] = [
      {
        battleUnitId: target.battleUnitId,
        markerInstanceId: granted.markerState.markerInstanceId,
        reason: "REMOVED",
      },
    ];
    const before = recorder.getEvents().length;
    const result = removeMarkers(
      context,
      granted.units,
      seeds,
      new Map([[definition.effectActionDefinitionId, definition]]),
      granted.lastEventId,
    );

    const nextTarget = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(nextTarget.appliedEffects).toHaveLength(0);
    expect(nextTarget.markers.grants).toHaveLength(0);

    const events = recorder
      .getEvents()
      .slice(before)
      .filter((e) => e.eventType === "EffectExpired" || e.eventType === "MarkerRemoved");
    expect(events.map((e) => e.eventType)).toEqual([
      "EffectExpired",
      "EffectExpired",
      "MarkerRemoved",
    ]);
    expect(events[0]!.payload).toMatchObject({
      effectInstanceId: childEffects[0]!.effectInstanceId,
      reason: "LINKED_GROUP_CASCADE",
      linkedEffectGroupId: "GROUP_1",
      cascaded: true,
    });
    expect(events[1]!.payload).toMatchObject({
      effectInstanceId: childEffects[1]!.effectInstanceId,
      reason: "LINKED_GROUP_CASCADE",
      cascaded: true,
    });
    expect(events[2]!.payload).toMatchObject({ reason: "REMOVED", cascaded: false });
    // R-STA-04: the cascaded APPLY_STAT_MOD removals re-run the CombatStat recalculation.
    expect(
      recorder
        .getEvents()
        .slice(before)
        .filter((e) => e.eventType === "CombatStatChanged").length,
    ).toBeGreaterThan(0);
  });

  it("UT-R-EFF-09-016 (R-EFF-09 cross-type, M7-013): a CHILD MarkerState removed alone does not cascade to the PARENT AppliedEffect of the same group", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const definition = statModDefinition("ACT_PARENT_ATK_UP");
    const parentEffect = linkedEffect("parent", target, definition.effectActionDefinitionId, {
      duration: {
        definition: {
          dispellable: true,
          linkedEffectGroupId: "GROUP_1",
          linkedEffectGroupRole: "PARENT",
        },
      },
    });

    const granted = grantMarker(
      context,
      [source, { ...target, appliedEffects: [parentEffect] }],
      {
        markerId: createMarkerId("MARKER_CHILD"),
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: {
          dispellable: true,
          linkedEffectGroupId: "GROUP_1",
          linkedEffectGroupRole: "CHILD",
        },
      },
      rootEventId,
    );

    const result = removeMarkers(
      context,
      granted.units,
      [
        {
          battleUnitId: target.battleUnitId,
          markerInstanceId: granted.markerState.markerInstanceId,
          reason: "REMOVED",
        },
      ],
      new Map([[definition.effectActionDefinitionId, definition]]),
      granted.lastEventId,
    );

    const nextTarget = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(nextTarget.markers.grants).toHaveLength(0);
    expect(nextTarget.appliedEffects.map((e) => e.effectInstanceId)).toEqual([
      parentEffect.effectInstanceId,
    ]);
    expect(recorder.getEvents().some((e) => e.eventType === "EffectExpired")).toBe(false);
  });

  it("UT-R-EFF-09-019 (R-EFF-09 順序): every CHILD member is expired before every PARENT member, even when a cascaded group holds more than one PARENT", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const definition = statModDefinition("ACT_GROUP_MEMBER");
    // 同じグループに `AppliedEffect` の PARENT と CHILD、`MarkerState` の CHILD が
    // 同居する（スキーマはグループあたりのPARENTを1件に制限していない）。
    // seedはMarkerのPARENTなので、カスケードは残り3件すべてへ及ぶ。
    const parentEffect = linkedEffect(
      "effect-parent",
      target,
      definition.effectActionDefinitionId,
      {
        duration: {
          definition: {
            dispellable: false,
            linkedEffectGroupId: "GROUP_1",
            linkedEffectGroupRole: "PARENT",
          },
        },
      },
    );
    const childEffect = linkedEffect("effect-child", target, definition.effectActionDefinitionId);

    const grantedChildMarker = grantMarker(
      context,
      [source, { ...target, appliedEffects: [parentEffect, childEffect] }],
      {
        markerId: createMarkerId("MARKER_CHILD"),
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: {
          dispellable: true,
          linkedEffectGroupId: "GROUP_1",
          linkedEffectGroupRole: "CHILD",
        },
      },
      rootEventId,
    );
    const grantedParentMarker = grantMarker(
      context,
      grantedChildMarker.units,
      {
        markerId: createMarkerId("MARKER_PARENT"),
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: {
          dispellable: true,
          linkedEffectGroupId: "GROUP_1",
          linkedEffectGroupRole: "PARENT",
        },
      },
      grantedChildMarker.lastEventId,
    );

    const before = recorder.getEvents().length;
    const result = removeMarkers(
      context,
      grantedParentMarker.units,
      [
        {
          battleUnitId: target.battleUnitId,
          markerInstanceId: grantedParentMarker.markerState.markerInstanceId,
          reason: "REMOVED",
        },
      ],
      new Map([[definition.effectActionDefinitionId, definition]]),
      grantedParentMarker.lastEventId,
    );

    const nextTarget = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(nextTarget.appliedEffects).toHaveLength(0);
    expect(nextTarget.markers.grants).toHaveLength(0);

    const removalOrder = recorder
      .getEvents()
      .slice(before)
      .filter((e) => e.eventType === "EffectExpired" || e.eventType === "MarkerRemoved")
      .map((e) => {
        const payload = e.payload as {
          effectInstanceId?: string;
          markerInstanceId?: string;
        };
        return payload.effectInstanceId ?? payload.markerInstanceId;
      });
    // CHILD（`AppliedEffect`→`MarkerState`）→ PARENT（同順）→ seed のPARENT Marker。
    expect(removalOrder).toEqual([
      childEffect.effectInstanceId,
      grantedChildMarker.markerState.markerInstanceId,
      parentEffect.effectInstanceId,
      grantedParentMarker.markerState.markerInstanceId,
    ]);
  });

  it("UT-R-EFF-09-020 (R-EFF-09 通知順序): each cascade step notifies onFactEventForPassiveChain before the next member is removed, so a watcher of a CHILD EffectExpired still observes the PARENT Marker", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const definition = statModDefinition("ACT_CHILD_ATK_UP");
    const childEffect = linkedEffect("child-1", target, definition.effectActionDefinitionId);

    const observations: { eventType: string; parentMarkerPresent: boolean }[] = [];
    const context = {
      ...baseContext(recorder, rootEventId),
      onFactEventForPassiveChain: (
        event: ChainNotification,
        unitsForChain: readonly BattleUnit[],
      ): readonly BattleUnit[] => {
        observations.push({
          eventType: event.eventType,
          parentMarkerPresent: unitsForChain.some((u) =>
            u.markers.grants.some((m) => m.markerId === parentMarkerId),
          ),
        });
        return unitsForChain;
      },
    };
    const parentMarkerId = createMarkerId("MARKER_PARENT");

    const granted = grantMarker(
      context,
      [source, { ...target, appliedEffects: [childEffect] }],
      {
        markerId: parentMarkerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: {
          dispellable: true,
          linkedEffectGroupId: "GROUP_1",
          linkedEffectGroupRole: "PARENT",
        },
      },
      rootEventId,
    );
    observations.length = 0;

    removeMarkers(
      context,
      granted.units,
      [
        {
          battleUnitId: target.battleUnitId,
          markerInstanceId: granted.markerState.markerInstanceId,
          reason: "REMOVED",
        },
      ],
      new Map([[definition.effectActionDefinitionId, definition]]),
      granted.lastEventId,
    );

    const childExpired = observations.find((o) => o.eventType === "EffectExpired");
    expect(childExpired).toBeDefined();
    // `08_ドメインイベント.md`「各イベントに対応するPS/Memory候補を直ちに解決する」:
    // 子の`EffectExpired`を観測する時点で、親Markerはまだ除去されていない。
    expect(childExpired!.parentMarkerPresent).toBe(true);
    const markerRemoved = observations.find((o) => o.eventType === "MarkerRemoved");
    expect(markerRemoved).toBeDefined();
    expect(markerRemoved!.parentMarkerPresent).toBe(false);
    // 子の`EffectExpired`が親の`MarkerRemoved`より前に通知される（`combatStats`は
    // このユニットでは付与時に加算していないため`CombatStatChanged`は発生しない）。
    // マーカー減少の合計は、すべての除去を終えてから渡す。
    expect(observations.map((o) => o.eventType)).toEqual([
      "EffectExpired",
      "MarkerRemoved",
      "MarkerReductionSettled",
    ]);
  });

  it("UT-R-EFF-09-025 (R-EFF-09 通知順序): reduceMarkerStackSteps yields one step per removed member, so a caller without a callback (a PS resolving its own EffectSequence) can drive the same granularity", () => {
    // R-EFF-09「この規約は評価経路を問わない」: 同期callbackを渡せない呼び出し側
    // （進行中の連鎖の内側）は、ステップごとの`yield`から同じ粒度を
    // 得る。`count`指定の部分解除も残スタックが0以下になればカスケードへ入る。
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const definition = statModDefinition("ACT_CHILD_ATK_UP");
    const childEffect = linkedEffect("child-1", target, definition.effectActionDefinitionId);
    const parentMarkerId = createMarkerId("MARKER_PARENT");

    const granted = grantMarker(
      context,
      [source, { ...target, appliedEffects: [childEffect] }],
      {
        markerId: parentMarkerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: {
          dispellable: true,
          linkedEffectGroupId: "GROUP_1",
          linkedEffectGroupRole: "PARENT",
        },
      },
      rootEventId,
    );

    const steps = reduceMarkerStackSteps(
      context,
      granted.units,
      target.battleUnitId,
      parentMarkerId,
      1,
      new Map([[definition.effectActionDefinitionId, definition]]),
      granted.lastEventId,
    );
    const observed: { eventTypes: string[]; parentMarkerPresent: boolean }[] = [];
    let step = steps.next();
    while (!step.done) {
      observed.push({
        eventTypes: step.value.events.map((event) => event.eventType),
        parentMarkerPresent: step.value.units.some((u) =>
          u.markers.grants.some((m) => m.markerId === parentMarkerId),
        ),
      });
      step = steps.next(step.value.units);
    }

    // 子の`EffectExpired`は独立したstepとしてyieldされ、その時点で親Markerは健在。
    expect(observed.map((entry) => entry.eventTypes)).toEqual([
      ["EffectExpired"],
      ["MarkerRemoved"],
    ]);
    expect(observed.map((entry) => entry.parentMarkerPresent)).toEqual([true, false]);
    expect(step.value.changed).toBe(true);
  });

  it("UT-R-EFF-09-026 (R-EFF-09 通知順序): reduceMarkerStackSteps yields the stack-reduction MarkerUpdated too, so no event of that branch is dropped from the chain", () => {
    // 残スタックが正のまま終わる分岐にはカスケードが無いが、この`MarkerUpdated`も
    // 1ステップとしてyieldしないと、除去分だけをyieldする呼び出し側から連鎖が落ちる。
    // 付与分は通常スタック1のため、この分岐は複数スタックを持つ1付与分（初期状態の
    // 入力など）でだけ起こる。
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const markerId = createMarkerId("MARKER_STACKED");
    const granted = grantMarker(
      context,
      [source, target],
      {
        markerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: { dispellable: true, linkedEffectGroupId: null },
      },
      rootEventId,
    );
    const units = granted.units.map((u) =>
      u.battleUnitId === target.battleUnitId
        ? {
            ...u,
            markers: markerHoldingsOf(
              u.markers.grants.map((marker) => ({ ...marker, stackCount: 3 })),
            ),
          }
        : u,
    );
    const lastEventId = granted.lastEventId;

    const steps = reduceMarkerStackSteps(
      context,
      units,
      target.battleUnitId,
      markerId,
      1,
      NO_EFFECT_ACTIONS,
      lastEventId,
    );
    const observed: string[][] = [];
    let step = steps.next();
    while (!step.done) {
      observed.push(step.value.events.map((event) => event.eventType));
      step = steps.next(step.value.units);
    }

    expect(observed).toEqual([["MarkerUpdated"]]);
    expect(step.value.changed).toBe(true);
    expect(
      step.value.units
        .find((u) => u.battleUnitId === target.battleUnitId)!
        .markers.grants.map((m) => m.stackCount),
    ).toEqual([2]);
  });
});

describe("逓減で0になり除去を待つ付与分とREMOVE_MARKER", () => {
  const markerId = createMarkerId("MARKER_TEST");

  function removalOn(stackCounts: readonly number[], count: number | undefined) {
    const base = unit("target-1");
    const target = {
      ...base,
      markers: markerHoldingsOf(
        stackCounts.map((stackCount, index) =>
          testMarker(base, markerId, { stackCount, markerInstanceId: `MI_${index}` }),
        ),
      ),
    };
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const args = [context, [target], target.battleUnitId, markerId] as const;
    let result;
    if (count !== undefined) {
      result = reduceMarkerStack(...args, count, NO_EFFECT_ACTIONS, rootEventId);
    } else {
      const steps = removeAllMarkerGrantsSteps(...args, NO_EFFECT_ACTIONS, rootEventId);
      let step = steps.next();
      while (!step.done) {
        step = steps.next(step.value.units);
      }
      result = step.value;
    }
    return {
      changed: result.changed,
      left: result.units[0]!.markers.grants.map((marker) => [
        marker.markerInstanceId,
        marker.stackCount,
      ]),
      removedIds: recorder
        .getEvents()
        .flatMap((event) =>
          event.eventType === "MarkerRemoved" ? [event.payload.markerInstanceId] : [],
        ),
    };
  }

  it("UT-R-EFF-10-063 [R-EFF-10]: 全解除・個数指定とも1スタック以上の付与分だけを直接解除する", () => {
    expect(removalOn([0, 1, 2], undefined)).toEqual({
      changed: true,
      left: [["MI_0", 0]],
      removedIds: ["MI_1", "MI_2"],
    });
    expect(removalOn([0, 1, 2], 2)).toEqual({
      changed: true,
      left: [
        ["MI_0", 0],
        ["MI_2", 1],
      ],
      removedIds: ["MI_1"],
    });
  });

  it("UT-R-EFF-10-064 [R-EFF-10]: 0スタックの付与分しか無ければ未所持として何も解除しない", () => {
    const untouched = { changed: false, left: [["MI_0", 0]], removedIds: [] };
    expect(removalOn([0], undefined)).toEqual(untouched);
    expect(removalOn([0], 1)).toEqual(untouched);
  });
});

/** `REMOVE_MARKER` 1回ぶんを駆動する。`react`はステップのイベントごとに呼ばれる別PSの代わり。 */
function runRemoval(
  stackCounts: readonly number[],
  count: number | undefined,
  react: (
    event: ChainNotification,
    units: readonly BattleUnit[],
    context: ReturnType<typeof baseContext>,
  ) => readonly BattleUnit[] = (_event, units) => units,
) {
  const markerId = createMarkerId("MARKER_TEST");
  const base = unit("target-1");
  const target = {
    ...base,
    markers: markerHoldingsOf(
      stackCounts.map((stackCount, index) =>
        testMarker(base, markerId, { stackCount, markerInstanceId: `MI_${index}` }),
      ),
    ),
  };
  const { recorder, rootEventId } = seedRecorder();
  const context = baseContext(recorder, rootEventId);
  const args = [context, [target], target.battleUnitId, markerId] as const;
  const steps =
    count === undefined
      ? removeAllMarkerGrantsSteps(...args, NO_EFFECT_ACTIONS, rootEventId)
      : reduceMarkerStackSteps(...args, count, NO_EFFECT_ACTIONS, rootEventId);
  let step = steps.next();
  while (!step.done) {
    let units = step.value.units;
    for (const event of step.value.events) {
      units = react(event, units, context);
    }
    step = steps.next(units);
  }
  return {
    result: step.value,
    left: step.value.units[0]!.markers.grants.map((marker) => [
      marker.markerInstanceId,
      marker.stackCount,
    ]),
    events: recorder.getEvents().slice(1),
    rootEventId,
  };
}

/** 盤面のマーカーをイベントなしで差し替える（別PSの変更結果だけを再現する）。 */
function withGrants(
  units: readonly BattleUnit[],
  change: (grants: readonly MarkerState[]) => readonly MarkerState[],
): readonly BattleUnit[] {
  return units.map((u) => ({ ...u, markers: markerHoldingsOf(change(u.markers.grants)) }));
}

function totalsOf(events: readonly BattleDomainEvent[]) {
  return events.flatMap((event) =>
    event.eventType === "MarkerRemoved" || event.eventType === "MarkerUpdated"
      ? [
          [
            event.eventType,
            event.payload.totalStackBefore,
            event.payload.totalStackAfter,
            event.payload.stackDelta,
          ],
        ]
      : [],
  );
}

describe("REMOVE_MARKERの操作ごとの集計", () => {
  it("UT-R-EFF-10-069 [R-EFF-10]: 6→4→2と2件を解除すると、個別の記録を保ったまま実解除4を返す", () => {
    const { result, events } = runRemoval([2, 2, 2], 4);

    expect(result.summary).toEqual({
      markerId: "MARKER_TEST",
      totalStackBefore: 6,
      totalStackAfter: 2,
      stackDelta: -4,
      removedStackCount: 4,
    });
    expect(totalsOf(events)).toEqual([
      ["MarkerRemoved", 6, 4, -2],
      ["MarkerRemoved", 4, 2, -2],
    ]);
  });

  it("UT-R-EFF-10-070 [R-EFF-10]: 2→1の後に別PSが再付与して2へ戻っても、差分0・実解除1として返す", () => {
    const { result } = runRemoval([1, 1], 1, (event, units) =>
      event.eventType === "MarkerRemoved"
        ? withGrants(units, (grants) => [
            ...grants,
            testMarker(units[0]!, "MARKER_TEST", { markerInstanceId: "MI_NEW" }),
          ])
        : units,
    );

    expect(result.summary).toMatchObject({
      totalStackBefore: 2,
      totalStackAfter: 2,
      stackDelta: 0,
      removedStackCount: 1,
    });
  });

  it("UT-R-EFF-10-071 [R-EFF-10]: 予定した付与分が途中で消えても、その分を新しい付与分から差し引かない", () => {
    const { result, left, events } = runRemoval([1, 1, 1], 2, (event, units) =>
      event.eventType === "MarkerRemoved"
        ? withGrants(units, (grants) => [
            ...grants.filter((marker) => marker.markerInstanceId !== "MI_1"),
            testMarker(units[0]!, "MARKER_TEST", { markerInstanceId: "MI_NEW" }),
          ])
        : units,
    );

    expect(left).toEqual([
      ["MI_2", 1],
      ["MI_NEW", 1],
    ]);
    expect(result.summary).toMatchObject({ stackDelta: -1, removedStackCount: 1 });
    // 個別の記録の減少量の合計と、操作の集計が一致する。
    expect(totalsOf(events)).toEqual([["MarkerRemoved", 3, 2, -1]]);
  });

  it.each([
    { now: 4, left: [["MI_1", 2]], event: "MarkerUpdated", removed: 3 },
    { now: 2, left: [], event: "MarkerRemoved", removed: 3 },
    { now: 0, left: [["MI_1", 0]], event: undefined, removed: 1 },
    { now: undefined, left: [], event: undefined, removed: 1 },
  ])(
    "UT-R-EFF-10-072 [R-EFF-10]: 部分減算は予定数を固定し、処理直前の$nowスタックを上限に減らす",
    ({ now, left, event, removed }) => {
      // 5スタックの2件目から2を減らす予定。1件目の除去に反応した別PSが2件目を`now`へ変える。
      const outcome = runRemoval([1, 5], 3, (recorded, units) =>
        recorded.eventType === "MarkerRemoved" && recorded.payload.markerInstanceId === "MI_0"
          ? withGrants(units, (grants) =>
              now === undefined ? [] : grants.map((marker) => ({ ...marker, stackCount: now })),
            )
          : units,
      );

      expect(outcome.left).toEqual(left);
      expect(outcome.events.slice(1).map((e) => e.eventType)).toEqual(
        event === undefined ? [] : [event],
      );
      expect(outcome.result.summary?.removedStackCount).toBe(removed);
    },
  );

  it("UT-R-EFF-10-073 [R-EFF-10]: 全除去・部分減算とも、開始イベントを直接の親にする", () => {
    const { events, rootEventId } = runRemoval([1, 1, 3], 3);

    expect(events.map((event) => [event.eventType, event.parentEventId])).toEqual([
      ["MarkerRemoved", rootEventId],
      ["MarkerRemoved", rootEventId],
      ["MarkerUpdated", rootEventId],
    ]);
  });

  it("UT-R-EFF-10-074 [R-EFF-10]: 対象を持たなければ前後の合計が等しく実解除0の集計を返す", () => {
    for (const [stackCounts, count] of [
      [[], 1],
      [[], undefined],
      [[0], 1],
    ] as const) {
      expect(runRemoval(stackCounts, count).result.summary).toEqual({
        markerId: "MARKER_TEST",
        totalStackBefore: 0,
        totalStackAfter: 0,
        stackDelta: 0,
        removedStackCount: 0,
      });
    }
  });

  it("UT-R-EFF-09-050 [R-EFF-09, R-EFF-10]: 別の保持者へ連動した除去も開始イベントを親にし、操作の実解除数には含めない", () => {
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const markerId = createMarkerId("MARKER_TEST");
    const linked = (holder: BattleUnit, role: "PARENT" | "CHILD"): BattleUnit => ({
      ...holder,
      markers: markerHoldingsOf([
        {
          ...testMarker(holder, markerId, { markerInstanceId: `MI_${holder.battleUnitId}` }),
          duration: {
            definition: {
              dispellable: true,
              linkedEffectGroupId: "GROUP_1",
              linkedEffectGroupRole: role,
            },
          },
        },
      ]),
    });
    const definition = statModDefinition("ACT_CHILD_ATK_UP");
    const other = unit("other-1");
    const result = reduceMarkerStack(
      context,
      [
        linked(unit("target-1"), "PARENT"),
        {
          ...linked(other, "CHILD"),
          appliedEffects: [
            linkedEffect("child-effect", other, definition.effectActionDefinitionId),
          ],
        },
      ],
      createBattleUnitId("target-1"),
      markerId,
      1,
      new Map([[definition.effectActionDefinitionId, definition]]),
      rootEventId,
    );

    const removals = recorder
      .getEvents()
      .filter((e) => e.eventType === "MarkerRemoved" || e.eventType === "EffectExpired");
    expect(removals.map((e) => [e.eventType, e.targetUnitIds, e.parentEventId])).toEqual([
      ["EffectExpired", ["other-1"], rootEventId],
      ["MarkerRemoved", ["other-1"], rootEventId],
      ["MarkerRemoved", ["target-1"], rootEventId],
    ]);
    expect(result.summary.removedStackCount).toBe(1);
  });
});

describe("action-boundary Marker duration decrement + removal", () => {
  it("UT-R-EFF-10-012: an ACTION-scoped MarkerState reaches 0 remaining and is removed with reason TIME_LIMIT", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const markerId = createMarkerId("MARKER_TEST");
    const actionDuration: DurationDefinition = {
      dispellable: true,
      linkedEffectGroupId: null,
      timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_TARGET" },
    };

    const granted = grantMarker(
      context,
      [source, target],
      {
        markerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: actionDuration,
      },
      rootEventId,
    );

    const nextActionId = createActionId("B_1:action:2");
    const decrement = decrementActionMarkerDurations(
      granted.units,
      target.battleUnitId,
      nextActionId,
    );
    expect(decrement.changes).toHaveLength(1);
    expect(decrement.changes[0]!.after).toBe(0);

    const afterEmit = emitMarkerDurationChangedEvents(
      context,
      decrement.units,
      decrement.changes,
      granted.lastEventId,
    );

    const seeds: readonly MarkerRemovalSeed[] = decrement.changes
      .filter((change) => change.after === 0)
      .map((change) => ({
        battleUnitId: change.battleUnitId,
        markerInstanceId: change.markerInstanceId,
        reason: "TIME_LIMIT",
      }));
    const result = removeMarkers(context, decrement.units, seeds, NO_EFFECT_ACTIONS, afterEmit);

    const nextTarget = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(nextTarget.markers.grants).toHaveLength(0);
    const events = recorder.getEvents();
    expect(events.some((e) => e.eventType === "MarkerUpdated")).toBe(true);
    const removedEvent = events.find((e) => e.eventType === "MarkerRemoved")!;
    expect(removedEvent.payload).toMatchObject({ reason: "TIME_LIMIT" });
  });
});
