import { describe, expect, it } from "vitest";
import { applyMarker } from "./marker-apply-service.js";
import { grantMarker, testMarker } from "../../../testing/fixtures/markers.js";
import { markerHoldingsOf, markerStackTotal } from "../model/marker-holdings.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import { EventRecorder } from "../events/event-recorder.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import { createActionId, createSkillUseId, type DomainEventId } from "../../shared/event-ids.js";
import { createMarkerId, createUnitDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { FormationPosition } from "../model/formation-input.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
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

const markerId = createMarkerId("MARKER_TEST");

const BATTLE_DURATION: DurationDefinition = {
  dispellable: true,
  linkedEffectGroupId: null,
};

function baseContext(recorder: EventRecorder, rootEventId: DomainEventId) {
  return {
    recorder,
    turnNumber: 1,
    cycleNumber: 0,
    resolutionScopeId: recorder.nextResolutionScopeId(),
    rootEventId,
  };
}

describe("applyMarker", () => {
  it("UT-R-EFF-10-001: ADD creates a new MarkerState with stack 1 when none exists", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);

    const result = grantMarker(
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

    expect(result.markerState.stackCount).toBe(1);
    expect(result.markerState.markerId).toBe(markerId);
    const nextTarget = result.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(nextTarget.markers.grants).toHaveLength(1);
    const events = recorder.getEvents();
    expect(events).toHaveLength(2);
    expect(events[1]!.eventType).toBe("MarkerApplied");
  });

  it("UT-R-EFF-10-002 [R-EFF-10]: ADD onto an existing Marker creates a separate instance that keeps its own source and duration", () => {
    const source = unit("source-1");
    const otherSource = unit("source-2");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const permanent = {
      markerId,
      sourceUnitId: source.battleUnitId,
      targetUnitId: target.battleUnitId,
      stackPolicy: "ADD" as const,
      stackMax: null,
      durationDefinition: BATTLE_DURATION,
    };
    const timed = {
      ...permanent,
      sourceUnitId: otherSource.battleUnitId,
      durationDefinition: {
        dispellable: true,
        linkedEffectGroupId: null,
        timeLimit: { unit: "ACTION", count: 2, owner: "EFFECT_SOURCE" },
      } satisfies DurationDefinition,
    };

    const first = grantMarker(context, [source, otherSource, target], permanent, rootEventId);
    const second = grantMarker(context, first.units, timed, first.lastEventId);

    const nextTarget = second.units.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(nextTarget.markers.grants).toHaveLength(2);
    const [older, newer] = nextTarget.markers.grants;
    expect(older!.markerInstanceId).not.toBe(newer!.markerInstanceId);
    expect(older!.stackCount).toBe(1);
    expect(older!.sourceUnitId).toBe(source.battleUnitId);
    expect(older!.duration.timeLimitRemaining).toBeUndefined();
    expect(older!.duration.definition.timeLimit).toBeUndefined();
    expect(newer!.stackCount).toBe(1);
    expect(newer!.sourceUnitId).toBe(otherSource.battleUnitId);
    expect(newer!.duration.timeLimitRemaining).toBe(2);
    expect(second.markerState).toBe(newer);
    const events = recorder.getEvents();
    expect(events[events.length - 1]!.eventType).toBe("MarkerApplied");
  });

  // MARKER_STACK_DECAY_OVER_TIME（Issue #674）: `decay`宣言付きのADDだけが
  // `decayingStackCount`を積み増す。非逓減のADDが同じMarkerへ積み増しても
  // `decayingStackCount`は変化しない（逓減しないスタックを巻き込まない）。
  it("UT-R-EFF-10-038: ADD with decay initializes decayingStackCount on a new MarkerState", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);

    const result = grantMarker(
      context,
      [source, target],
      {
        markerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: BATTLE_DURATION,
        decay: { unit: "ACTION", amount: 1 },
      },
      rootEventId,
    );

    expect(result.markerState.stackCount).toBe(1);
    expect(result.markerState.decayingStackCount).toBe(1);
    expect(result.markerState.decay).toEqual({ unit: "ACTION", amount: 1 });
  });

  it("UT-R-EFF-10-039: a non-decaying ADD onto an existing decaying MarkerState leaves decayingStackCount unchanged", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);

    const decaying = grantMarker(
      context,
      [source, target],
      {
        markerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: BATTLE_DURATION,
        decay: { unit: "ACTION", amount: 1 },
      },
      rootEventId,
    );

    const nonDecaying = grantMarker(
      context,
      decaying.units,
      {
        markerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: BATTLE_DURATION,
      },
      decaying.lastEventId,
    );

    const markers = nonDecaying.units.find((u) => u.battleUnitId === target.battleUnitId)!.markers
      .grants;
    expect(markers.map((marker) => marker.decayingStackCount)).toEqual([1, 0]);
    expect(nonDecaying.markerState.decay).toBeUndefined();
  });

  // レビュー指摘（PR #675, P1）: stackMaxで頭打ちのADDは`stackCount`が実際には
  // 増えないため、`decayingStackCount`も増やしてはならない。増やすと、次の
  // 逓減で本来残るべき非逓減スタックまで消えてしまう。
  it("UT-R-EFF-10-042: a decaying ADD at stack.max creates no instance, so the decaying count does not grow", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const decayingRequest = {
      markerId,
      sourceUnitId: source.battleUnitId,
      targetUnitId: target.battleUnitId,
      stackPolicy: "ADD" as const,
      stackMax: 2,
      durationDefinition: BATTLE_DURATION,
      decay: { unit: "ACTION" as const, amount: 1 },
    };
    const nonDecayingRequest = {
      markerId,
      sourceUnitId: source.battleUnitId,
      targetUnitId: target.battleUnitId,
      stackPolicy: "ADD" as const,
      stackMax: 2,
      durationDefinition: BATTLE_DURATION,
    };

    // 非逓減1 + 逓減1 = 上限2まで積む。
    const nonDecaying = grantMarker(context, [source, target], nonDecayingRequest, rootEventId);
    const decaying = grantMarker(
      context,
      nonDecaying.units,
      decayingRequest,
      nonDecaying.lastEventId,
    );
    const decayingOf = (units: readonly BattleUnit[]) =>
      units
        .find((u) => u.battleUnitId === target.battleUnitId)!
        .markers.grants.map((marker) => marker.decayingStackCount);
    expect(decayingOf(decaying.units)).toEqual([0, 1]);

    // 合計が上限に達した状態の逓減ADDは付与分を作らないため、逓減対象も増えない。
    const eventsBefore = recorder.getEvents().length;
    const clamped = applyMarker(context, decaying.units, decayingRequest, decaying.lastEventId);
    expect(decayingOf(clamped.units)).toEqual([0, 1]);
    expect(recorder.getEvents()).toHaveLength(eventsBefore);
  });

  it("UT-R-EFF-10-003 [R-EFF-10]: ADD stops creating instances once the total of the same markerId reaches stack.max", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const request = {
      markerId,
      sourceUnitId: source.battleUnitId,
      targetUnitId: target.battleUnitId,
      stackPolicy: "ADD" as const,
      stackMax: 3,
      durationDefinition: BATTLE_DURATION,
    };

    let current: readonly BattleUnit[] = [source, target];
    let lastEventId = rootEventId;
    for (let i = 0; i < 5; i += 1) {
      const result = applyMarker(context, current, request, lastEventId);
      current = result.units;
      lastEventId = result.lastEventId;
    }

    const nextTarget = current.find((u) => u.battleUnitId === target.battleUnitId)!;
    expect(nextTarget.markers.grants).toHaveLength(3);
    expect(nextTarget.markers.grants.every((marker) => marker.stackCount === 1)).toBe(true);
  });

  it("UT-R-EFF-10-004: KEEP_EXISTING does not change an existing MarkerState and emits no event", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);

    const first = grantMarker(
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
    const eventsAfterFirst = recorder.getEvents().length;

    const second = applyMarker(
      context,
      first.units,
      {
        markerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "KEEP_EXISTING",
        stackMax: null,
        durationDefinition: BATTLE_DURATION,
      },
      first.lastEventId,
    );

    expect(second.resultKind).toBe("SKIPPED");
    expect(second.units).toBe(first.units);
    expect(recorder.getEvents()).toHaveLength(eventsAfterFirst);
    expect(second.lastEventId).toBe(first.lastEventId);
  });

  it("UT-R-EFF-10-005: KEEP_EXISTING creates a new MarkerState when none exists", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);

    const result = grantMarker(
      context,
      [source, target],
      {
        markerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "KEEP_EXISTING",
        stackMax: null,
        durationDefinition: BATTLE_DURATION,
      },
      rootEventId,
    );

    expect(result.markerState.stackCount).toBe(1);
    expect(recorder.getEvents()[recorder.getEvents().length - 1]!.eventType).toBe("MarkerApplied");
  });

  it("UT-R-EFF-10-006: REFRESH keeps the stack count and resets the duration", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const actionDuration: DurationDefinition = {
      dispellable: true,
      linkedEffectGroupId: null,
      timeLimit: { unit: "ACTION", count: 3 },
    };
    const request = {
      markerId,
      sourceUnitId: source.battleUnitId,
      targetUnitId: target.battleUnitId,
      stackPolicy: "REFRESH" as const,
      stackMax: 1,
      durationDefinition: actionDuration,
    };

    const first = grantMarker(
      { ...baseContext(recorder, rootEventId), actionId: createActionId("A_1") },
      [source, target],
      request,
      rootEventId,
    );
    const worn = first.units.map((u) =>
      u.battleUnitId === target.battleUnitId
        ? {
            ...u,
            markers: markerHoldingsOf(
              u.markers.grants.map((marker) => ({
                ...marker,
                duration: { ...marker.duration, timeLimitRemaining: 1 },
              })),
            ),
          }
        : u,
    );
    const refreshed = grantMarker(
      { ...baseContext(recorder, rootEventId), actionId: createActionId("A_2") },
      worn,
      request,
      first.lastEventId,
    );

    const markers = refreshed.units.find((u) => u.battleUnitId === target.battleUnitId)!.markers
      .grants;
    expect(markers).toHaveLength(1);
    expect(markers[0]!.markerInstanceId).toBe(first.markerState.markerInstanceId);
    expect(refreshed.markerState.stackCount).toBe(1);
    expect(refreshed.markerState.duration.timeLimitRemaining).toBe(3);
    expect(refreshed.markerState.duration.grantedActionId).toBe(createActionId("A_2"));
    const events = recorder.getEvents();
    expect(events[events.length - 1]!.eventType).toBe("MarkerUpdated");
  });

  it("UT-R-EFF-10-007: REPLACE resets stack to 1 and applies the new duration definition", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const actionDuration: DurationDefinition = {
      dispellable: true,
      linkedEffectGroupId: null,
      timeLimit: { unit: "ACTION", count: 3 },
    };
    const first = grantMarker(
      context,
      [source, target],
      {
        markerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "REPLACE",
        stackMax: 1,
        durationDefinition: actionDuration,
      },
      rootEventId,
    );
    const grown = first;

    const replacedDuration: DurationDefinition = {
      dispellable: true,
      linkedEffectGroupId: null,
      timeLimit: { unit: "TURN", count: 1 },
    };
    const replaced = grantMarker(
      context,
      grown.units,
      {
        markerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "REPLACE",
        stackMax: 5,
        durationDefinition: replacedDuration,
      },
      grown.lastEventId,
    );

    expect(
      replaced.units.find((u) => u.battleUnitId === target.battleUnitId)!.markers.grants,
    ).toHaveLength(1);
    expect(replaced.markerState.markerInstanceId).toBe(first.markerState.markerInstanceId);
    expect(replaced.markerState.stackCount).toBe(1);
    expect(replaced.markerState.stackMax).toBe(5);
    expect(replaced.markerState.duration.definition.timeLimit?.unit).toBe("TURN");
  });

  it("UT-R-EFF-10-008: ADD respects a stack.max of 1 (single-stack marker)", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);
    const request = {
      markerId,
      sourceUnitId: source.battleUnitId,
      targetUnitId: target.battleUnitId,
      stackPolicy: "ADD" as const,
      stackMax: 1,
      durationDefinition: BATTLE_DURATION,
    };

    const first = grantMarker(context, [source, target], request, rootEventId);
    const second = applyMarker(context, first.units, request, first.lastEventId);

    expect(second.resultKind).toBe("SKIPPED");
    expect(
      second.units.find((u) => u.battleUnitId === target.battleUnitId)!.markers.grants,
    ).toHaveLength(1);
  });

  it("UT-R-EFF-10-054 [R-EFF-09, R-EFF-10]: a SKILL_USE-scoped Marker records the granting SkillUseId for each grant", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const request = {
      markerId,
      sourceUnitId: source.battleUnitId,
      targetUnitId: target.battleUnitId,
      stackPolicy: "ADD" as const,
      stackMax: null,
      durationDefinition: {
        dispellable: true,
        linkedEffectGroupId: "GROUP_A",
        linkedEffectGroupRole: "PARENT",
        linkedEffectGroupScope: "SKILL_USE",
      } satisfies DurationDefinition,
    };

    const first = grantMarker(
      { ...baseContext(recorder, rootEventId), skillUseId: createSkillUseId("SU_1") },
      [source, target],
      request,
      rootEventId,
    );
    const second = grantMarker(
      { ...baseContext(recorder, rootEventId), skillUseId: createSkillUseId("SU_2") },
      first.units,
      request,
      first.lastEventId,
    );

    const markers = second.units.find((u) => u.battleUnitId === target.battleUnitId)!.markers
      .grants;
    expect(markers.map((marker) => marker.duration.linkedGroupSkillUseId)).toEqual([
      createSkillUseId("SU_1"),
      createSkillUseId("SU_2"),
    ]);
  });

  it("UT-R-EFF-10-019 [R-EFF-10, R-MEM-04]: a Memory-granted Marker (R-MEM-04) carries sourceSide instead of a granter unit, in the MarkerState, the MarkerApplied envelope and its payload", () => {
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);

    const result = grantMarker(
      context,
      [target],
      {
        markerId,
        sourceSide: "ALLY",
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: BATTLE_DURATION,
      },
      rootEventId,
    );

    expect(result.markerState.sourceUnitId).toBeUndefined();
    expect(result.markerState.sourceSide).toBe("ALLY");
    const applied = recorder.getEvents()[1]!;
    expect(applied.eventType).toBe("MarkerApplied");
    expect(applied.sourceUnitId).toBeUndefined();
    expect(applied.sourceSide).toBe("ALLY");
    expect(applied.payload).toMatchObject({ sourceSide: "ALLY" });
    expect(applied.payload).not.toHaveProperty("sourceUnitId");
    // StateDeltaの外部公開形も同じ規約（`EffectSnapshot`と揃える）。
    const snapshot =
      applied.stateDelta?.units?.[target.battleUnitId]?.markers?.[
        result.markerState.markerInstanceId
      ]?.after;
    expect(snapshot?.sourceUnitId).toBeUndefined();
    expect(snapshot?.sourceSide).toBe("ALLY");
  });

  it("UT-R-EFF-10-020 [R-EFF-10, R-MEM-04]: a Memory grant and a unit grant of the same Marker keep their own source", () => {
    const source = unit("source-1");
    const target = unit("target-1");
    const { recorder, rootEventId } = seedRecorder();
    const context = baseContext(recorder, rootEventId);

    const fromMemory = grantMarker(
      context,
      [source, target],
      {
        markerId,
        sourceSide: "ALLY",
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: BATTLE_DURATION,
      },
      rootEventId,
    );
    const fromUnit = grantMarker(
      context,
      fromMemory.units,
      {
        markerId,
        sourceUnitId: source.battleUnitId,
        targetUnitId: target.battleUnitId,
        stackPolicy: "ADD",
        stackMax: null,
        durationDefinition: BATTLE_DURATION,
      },
      fromMemory.lastEventId,
    );

    // 付与元は付与分ごとに持ち、後の付与で前の付与分の付与元を上書きしない。
    const [memoryGrant, unitGrant] = fromUnit.units.find(
      (u) => u.battleUnitId === target.battleUnitId,
    )!.markers.grants;
    expect(memoryGrant!.sourceSide).toBe("ALLY");
    expect(memoryGrant!.sourceUnitId).toBeUndefined();
    expect(unitGrant!.sourceUnitId).toBe(source.battleUnitId);
    expect(unitGrant!.sourceSide).toBeUndefined();
  });

  it("UT-R-EFF-10-061 [R-EFF-10]: 逓減で0になり除去を待つ付与分は既存に数えず、どの付与方法でも新しいIDの付与分を作る", () => {
    const source = unit("source-1");
    const waiting = {
      ...testMarker(source, markerId, { markerInstanceId: "MI_WAITING" }),
      stackCount: 0,
    };
    for (const stackPolicy of ["ADD", "KEEP_EXISTING", "REFRESH", "REPLACE"] as const) {
      const target = { ...unit("target-1"), markers: markerHoldingsOf([waiting]) };
      const { recorder, rootEventId } = seedRecorder();
      const granted = grantMarker(
        baseContext(recorder, rootEventId),
        [source, target],
        {
          markerId,
          sourceUnitId: source.battleUnitId,
          targetUnitId: target.battleUnitId,
          stackPolicy,
          stackMax: 1,
          durationDefinition: BATTLE_DURATION,
        },
        rootEventId,
      );
      expect(recorder.getEvents().at(-1)!.eventType, stackPolicy).toBe("MarkerApplied");
      expect(granted.markerState.markerInstanceId).not.toBe("MI_WAITING");
      const { markers } = granted.units[1]!;
      expect(markers.grants).toEqual([waiting, granted.markerState]);
      expect(markerStackTotal(markers, markerId)).toBe(1);
    }
  });

  it("UT-R-EFF-10-068 [R-EFF-10]: 除去を待つ付与分のほうが新しくても、REFRESH・REPLACEは1スタック以上ある付与分を更新する", () => {
    const source = unit("source-1");
    const active = testMarker(source, markerId, { markerInstanceId: "MI_ACTIVE" });
    const waiting = testMarker(source, markerId, { markerInstanceId: "MI_WAITING", stackCount: 0 });
    for (const stackPolicy of ["REFRESH", "REPLACE"] as const) {
      const target = { ...unit("target-1"), markers: markerHoldingsOf([active, waiting]) };
      const { recorder, rootEventId } = seedRecorder();
      const granted = grantMarker(
        baseContext(recorder, rootEventId),
        [source, target],
        {
          markerId,
          sourceUnitId: source.battleUnitId,
          targetUnitId: target.battleUnitId,
          stackPolicy,
          stackMax: null,
          durationDefinition: BATTLE_DURATION,
        },
        rootEventId,
      );
      expect(granted.markerState.markerInstanceId, stackPolicy).toBe("MI_ACTIVE");
      expect(granted.units[1]!.markers.grants[1]).toEqual(waiting);
    }
  });

  it("UT-R-EFF-10-062 [R-EFF-10]: ADDの上限は今回の付与定義のものを使い、上限の異なる付与は順番で最終値が変わる", () => {
    const source = unit("source-1");
    const other = {
      ...unit("other-1"),
      markers: markerHoldingsOf([testMarker(source, markerId, { stackCount: 9 })]),
    };
    const finalTotal = (held: number, limits: readonly (number | null)[]): number | undefined => {
      const { recorder, rootEventId } = seedRecorder();
      let units: readonly BattleUnit[] = [
        source,
        other,
        {
          ...unit("target-1"),
          markers: markerHoldingsOf([testMarker(source, markerId, { stackCount: held })]),
        },
      ];
      for (const stackMax of limits) {
        units = applyMarker(
          baseContext(recorder, rootEventId),
          units,
          {
            markerId,
            sourceUnitId: source.battleUnitId,
            targetUnitId: units[2]!.battleUnitId,
            stackPolicy: "ADD",
            stackMax,
            durationDefinition: BATTLE_DURATION,
          },
          rootEventId,
        ).units;
      }
      // 別の保持者が同じマーカーを上限以上持っていても、判定にも合計にも混ざらない。
      expect(units[1]).toBe(other);
      return markerStackTotal(units[2]!.markers, markerId);
    };
    expect(finalTotal(2, [2, 4])).toBe(3);
    expect(finalTotal(2, [4, 2])).toBe(3);
    expect(finalTotal(1, [2, 4])).toBe(3);
    expect(finalTotal(1, [4, 2])).toBe(2);
    expect(finalTotal(5, [null, null])).toBe(7);
  });
});
