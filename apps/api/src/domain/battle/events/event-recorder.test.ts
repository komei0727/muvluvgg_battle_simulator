import { describe, expect, it } from "vitest";
import { EventRecorder } from "./event-recorder.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import {
  createEffectActionDefinitionId,
  createMarkerId,
} from "../../catalog/definitions/catalog-ids.js";
import type { DomainEventId } from "../../shared/event-ids.js";
import { DomainValidationError, ExecutionGuardExceededError } from "../../shared/errors.js";

const BATTLE_ID = createBattleId("battle-1");

function recorder(): EventRecorder {
  return new EventRecorder(BATTLE_ID);
}

describe("EventRecorder", () => {
  it("UT-EVENT-RECORDER-009 [R-EFF-10]: マーカー減少の集約は通知列へ起きた順に入り、記録・連番・件数上限には数えない", () => {
    const r = new EventRecorder(BATTLE_ID, 2);
    const turnStarted = () =>
      r.record({
        eventType: "TurnStarted",
        category: "FACT",
        turnNumber: 1,
        cycleNumber: 0,
        resolutionScopeId: r.nextResolutionScopeId(),
        payload: { turnNumber: 1 },
      });
    const holder = createBattleUnitId("U1");
    const first = turnStarted();
    const notice = r.announce({
      eventType: "MarkerReductionSettled",
      category: "FACT",
      eventId: first.eventId,
      sequence: first.sequence,
      resolutionScopeId: first.resolutionScopeId,
      sourceUnitId: holder,
      targetUnitIds: [holder],
      payload: {
        markerId: createMarkerId("MARKER_TEST"),
        targetUnitId: holder,
        cause: "TIME_LIMIT",
        removedStackCount: 2,
      },
    });
    const second = turnStarted();

    expect(second.sequence).toBe(2);
    expect(r.getEvents()).toEqual([first, second]);
    expect(r.getNotifications()).toEqual([first, notice, second]);
  });

  it("UT-EVENT-RECORDER-001: assigns a monotonically increasing sequence and a battleId-scoped eventId", () => {
    const r = recorder();
    const scope = r.nextResolutionScopeId();

    const first = r.record({
      eventType: "TurnStarted",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: scope,
      payload: { turnNumber: 1 },
    });
    const second = r.record({
      eventType: "TurnCompleting",
      category: "TIMING",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: scope,
      parentEventId: first.eventId,
      rootEventId: first.eventId,
      payload: { turnNumber: 1 },
    });

    expect(first.sequence).toBe(1);
    expect(first.eventId).toBe("battle-1:1");
    expect(second.sequence).toBe(2);
    expect(second.eventId).toBe("battle-1:2");
  });

  it("UT-EVENT-RECORDER-002: defaults rootEventId to the event's own eventId when omitted (top-level event)", () => {
    const r = recorder();

    const event = r.record({
      eventType: "TurnStarted",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: r.nextResolutionScopeId(),
      payload: { turnNumber: 1 },
    });

    expect(event.rootEventId).toBe(event.eventId);
    expect(event.parentEventId).toBeUndefined();
  });

  it("UT-EVENT-RECORDER-003: preserves an explicit rootEventId/parentEventId for a child event", () => {
    const r = recorder();
    const scope = r.nextResolutionScopeId();
    const root = r.record({
      eventType: "TurnStarted",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: scope,
      payload: { turnNumber: 1 },
    });

    const child = r.record({
      eventType: "ResourcesRecovered",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: scope,
      parentEventId: root.eventId,
      rootEventId: root.eventId,
      payload: { units: [] },
    });

    expect(child.parentEventId).toBe(root.eventId);
    expect(child.rootEventId).toBe(root.eventId);
  });

  it("UT-EVENT-RECORDER-004: bumps stateVersion only for events that carry a stateDelta; TIMING events without a delta keep before === after", () => {
    const r = recorder();
    const scope = r.nextResolutionScopeId();

    const withoutDelta = r.record({
      eventType: "TurnStarted",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: scope,
      payload: { turnNumber: 1 },
    });
    expect(withoutDelta.stateVersionBefore).toBe(0);
    expect(withoutDelta.stateVersionAfter).toBe(0);

    const withDelta = r.record({
      eventType: "ResourcesRecovered",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: scope,
      payload: { units: [] },
      stateDelta: { turnNumber: { before: 0, after: 1 } },
    });
    expect(withDelta.stateVersionBefore).toBe(0);
    expect(withDelta.stateVersionAfter).toBe(1);

    const next = r.record({
      eventType: "TurnCompleting",
      category: "TIMING",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: scope,
      payload: { turnNumber: 1 },
    });
    expect(next.stateVersionBefore).toBe(1);
    expect(next.stateVersionAfter).toBe(1);
  });

  it("UT-EVENT-RECORDER-005: nextActionId/nextSkillUseId/nextResolutionScopeId are battleId-scoped and monotonic", () => {
    const r = recorder();

    expect(r.nextActionId()).toBe("battle-1:action:1");
    expect(r.nextActionId()).toBe("battle-1:action:2");
    expect(r.nextSkillUseId()).toBe("battle-1:skill-use:1");
    expect(r.nextResolutionScopeId()).toBe("battle-1:scope:1");
  });

  it("UT-R-EFF-01-001: nextEffectInstanceId is battleId-scoped and monotonic", () => {
    const r = recorder();

    expect(r.nextEffectInstanceId()).toBe("battle-1:effect:1");
    expect(r.nextEffectInstanceId()).toBe("battle-1:effect:2");
  });

  it("UT-EVENT-RECORDER-006: getEvents returns all recorded events in recorded order", () => {
    const r = recorder();
    const scope = r.nextResolutionScopeId();
    r.record({
      eventType: "TurnStarted",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: scope,
      payload: { turnNumber: 1 },
    });
    r.record({
      eventType: "TurnCompleting",
      category: "TIMING",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: scope,
      payload: { turnNumber: 1 },
    });

    expect(r.getEvents().map((e) => e.eventType)).toEqual(["TurnStarted", "TurnCompleting"]);
  });

  it("throws a deterministic ExecutionGuardExceededError once the total-event SimulationExecutionGuard limit is reached, instead of accumulating events without bound", () => {
    const r = new EventRecorder(BATTLE_ID, 2);
    const scope = r.nextResolutionScopeId();
    const record = () =>
      r.record({
        eventType: "TurnStarted",
        category: "FACT",
        turnNumber: 1,
        cycleNumber: 0,
        resolutionScopeId: scope,
        payload: { turnNumber: 1 },
      });

    record();
    record();
    expect(() => record()).toThrow(ExecutionGuardExceededError);
    expect(r.getEvents()).toHaveLength(2);
  });

  describe("発生時点の最大HP（R-PS-01）", () => {
    const target = createBattleUnitId("TARGET");
    const reduced = (r: EventRecorder, targetMaximumHp: Record<string, number>) =>
      r.record({
        eventType: "HitPointReduced",
        category: "FACT",
        turnNumber: 1,
        cycleNumber: 0,
        resolutionScopeId: r.nextResolutionScopeId(),
        targetUnitIds: [target],
        targetMaximumHp,
        payload: {
          effectActionDefinitionId: createEffectActionDefinitionId("ACT_HIT"),
          hitIndex: 1,
          targetUnitId: target,
          hitPointDamage: 10,
          hpBefore: 100,
          hpAfter: 90,
        },
      });

    it("UT-EVENT-RECORDER-007: イベントIDに結び付けて保持し、イベント本体へは載せず、解決スコープの終了で破棄する", () => {
      const r = recorder();
      const first = reduced(r, { [target]: 200 });
      const second = reduced(r, { [target]: 300 });
      expect(first).not.toHaveProperty("targetMaximumHp");
      expect(r.targetMaximumHpOf(first)).toEqual({ [target]: 200 });
      expect(r.targetMaximumHpOf(second)).toEqual({ [target]: 300 });
      r.releaseResolutionScope(first.resolutionScopeId);
      expect(r.targetMaximumHpOf(first)).toBeUndefined();
      expect(r.targetMaximumHpOf(second)).toEqual({ [target]: 300 });
      expect(r.getEvents()).toEqual([first, second]);
    });

    it("UT-EVENT-RECORDER-010: HPの`ResourceChanged`は変化したユニットの最大HPを必須とし、ほかのリソースでは求めない", () => {
      const r = recorder();
      const changed = (resource: "HP" | "AP", targetMaximumHp?: Record<string, number>) =>
        r.record({
          eventType: "ResourceChanged",
          category: "FACT",
          turnNumber: 1,
          cycleNumber: 0,
          resolutionScopeId: r.nextResolutionScopeId(),
          sourceUnitId: target,
          ...(targetMaximumHp !== undefined ? { targetMaximumHp } : {}),
          payload: {
            battleUnitId: target,
            resource,
            before: 100,
            after: 40,
            delta: -60,
            baseDelta: -60,
            reason: "EFFECT_ACTION",
            effectChangeKind: "DIRECT_MODIFICATION",
            causeEventId: "battle-1:0" as DomainEventId,
          },
        });
      expect(r.targetMaximumHpOf(changed("HP", { [target]: 100 }))).toEqual({ [target]: 100 });
      expect(r.targetMaximumHpOf(changed("AP"))).toBeUndefined();
      expect(() => changed("HP")).toThrow(DomainValidationError);
      expect(r.getEvents()).toHaveLength(2);
    });

    it("UT-EVENT-RECORDER-008: 対象の値が欠けた記録は拒否し、連番も実績も進めない", () => {
      const r = recorder();
      expect(() => reduced(r, {})).toThrow(DomainValidationError);
      expect(r.lastSequence).toBe(0);
      expect(r.getEvents()).toEqual([]);
    });
  });
});
