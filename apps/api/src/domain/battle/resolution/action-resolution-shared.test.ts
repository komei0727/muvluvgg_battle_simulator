import { describe, expect, it } from "vitest";
import {
  composeResourceGainRate,
  finalizeAction,
  increaseExGauge,
  payResources,
  recordExtraGaugeOverflowDiscardedIfAny,
  recordResourceChangeIfAny,
  type ResolutionScopeFinalizer,
  type ResourceChangeRecordContext,
} from "./action-resolution-shared.js";
import { EventRecorder } from "../events/event-recorder.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { ResourceGainSource } from "../../catalog/definitions/effect-action-payload.js";
import {
  createEffectActionDefinitionId,
  createEffectKindKey,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import {
  createDomainEventId,
  createEffectInstanceId,
  createResolutionScopeId,
  type DomainEventId,
} from "../../shared/event-ids.js";
import type { FormationPosition } from "../model/formation-input.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";

function unit(id: string, appliedEffects: readonly AppliedEffect[] = []): BattleUnit {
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
  const built = createBattleUnit(member, "ALLY", {
    maximumAp: 3,
    maximumPp: 3,
    maximumExtraGauge: 20,
  });
  return { ...built, appliedEffects };
}

function resourceGainModAction(
  id: string,
  rate: number,
  gainSources?: readonly ResourceGainSource[],
): EffectActionDefinition {
  return {
    effectActionDefinitionId: createEffectActionDefinitionId(id),
    kind: "APPLY_RESOURCE_GAIN_MOD",
    payload: {
      resource: "EX_GAUGE",
      ...(gainSources === undefined ? {} : { gainSources }),
      rateDelta: { kind: "CONSTANT", value: rate },
      stacking: { mode: "STACKABLE" },
      duration: { dispellable: true, linkedEffectGroupId: null },
    },
    metadata: { tags: [] },
  };
}

function resourceGainModEffect(
  id: string,
  targetUnitId: ReturnType<typeof createBattleUnitId>,
  definitionId: ReturnType<typeof createEffectActionDefinitionId>,
  magnitude: number,
): AppliedEffect {
  return {
    effectInstanceId: createEffectInstanceId(id),
    effectActionDefinitionId: definitionId,
    kindKey: effectKindKeyFromDefinitionId(definitionId),
    categories: ["BUFF"],
    duplicate: true,
    sourceUnitId: targetUnitId,
    targetUnitId,
    magnitude,
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    appliedTurnNumber: 1,
  };
}

function contextOf(recorder: EventRecorder): ResourceChangeRecordContext {
  return {
    recorder,
    turnNumber: 1,
    cycleNumber: 0,
    resolutionScopeId: recorder.nextResolutionScopeId(),
    rootEventId: recorder.record({
      eventType: "TurnStarted",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: recorder.nextResolutionScopeId(),
      payload: { turnNumber: 1 },
    }).eventId,
  };
}

describe("recordResourceChangeIfAny (R-ACT-04, M7-002 Issue #185)", () => {
  it("UT-R-ACT-04-015: ResourceChanged carries baseDelta equal to delta when no RESOURCE_GAIN_MOD is involved (plain AP/PP consumption)", () => {
    const recorder = new EventRecorder(createBattleId("B_1"));
    const context = contextOf(recorder);
    const actorUnitId = createBattleUnitId("ACTOR");

    const eventId = recordResourceChangeIfAny(
      context,
      actorUnitId,
      "AP",
      3,
      2,
      -1,
      { reason: "SKILL_COST" },
      context.rootEventId,
      context.rootEventId,
    );

    const event = recorder
      .getEvents()
      .find((e) => e.eventType === "ResourceChanged" && e.eventId === eventId)!;
    expect(event.payload).toMatchObject({ before: 3, after: 2, delta: -1, baseDelta: -1 });
  });

  it("UT-R-ACT-04-005 (M7-002, Issue #185, HP_DIRECT_COST): a resource: HP change carries its StateDelta under the 'hp' key, not 'extraGauge'", () => {
    const recorder = new EventRecorder(createBattleId("B_1"));
    const context = contextOf(recorder);
    const actorUnitId = createBattleUnitId("ACTOR");

    const eventId = recordResourceChangeIfAny(
      context,
      actorUnitId,
      "HP",
      100,
      90,
      -10,
      { reason: "EFFECT_ACTION", effectChangeKind: "DIRECT_MODIFICATION" },
      context.rootEventId,
      context.rootEventId,
      100,
    );

    const event = recorder
      .getEvents()
      .find((e) => e.eventType === "ResourceChanged" && e.eventId === eventId)!;
    expect(event.stateDelta).toEqual({
      units: { [actorUnitId]: { hp: { before: 100, after: 90 } } },
    });
  });

  it("UT-R-ACT-04-003: ResourceChanged's baseDelta can differ from delta (e.g. a RESOURCE_GAIN_MOD-boosted EX gain that still gets capacity-clamped)", () => {
    const recorder = new EventRecorder(createBattleId("B_1"));
    const context = contextOf(recorder);
    const actorUnitId = createBattleUnitId("ACTOR");

    const eventId = recordResourceChangeIfAny(
      context,
      actorUnitId,
      "EX_GAUGE",
      8,
      10,
      15,
      { reason: "EX_GAIN" },
      context.rootEventId,
      context.rootEventId,
    );

    const event = recorder
      .getEvents()
      .find((e) => e.eventType === "ResourceChanged" && e.eventId === eventId)!;
    expect(event.payload).toMatchObject({ before: 8, after: 10, delta: 2, baseDelta: 15 });
  });
});

describe("recordExtraGaugeOverflowDiscardedIfAny (R-ACT-03/04, M7-002 Issue #185)", () => {
  it("UT-R-ACT-04-004: ExtraGaugeOverflowDiscarded carries baseDelta alongside requestedAmount/actualAmount/discardedAmount", () => {
    const recorder = new EventRecorder(createBattleId("B_1"));
    const context = contextOf(recorder);
    const actorUnitId = createBattleUnitId("ACTOR");

    const eventId = recordExtraGaugeOverflowDiscardedIfAny(
      context,
      actorUnitId,
      15,
      10,
      2,
      5,
      context.rootEventId,
    );

    const event = recorder
      .getEvents()
      .find((e) => e.eventType === "ExtraGaugeOverflowDiscarded" && e.eventId === eventId)!;
    expect(event.payload).toMatchObject({
      baseDelta: 15,
      requestedAmount: 10,
      actualAmount: 2,
      discardedAmount: 5,
    });
  });
});

describe("composeResourceGainRate (G-05, M7-002 Issue #185, APPLY_RESOURCE_GAIN_MOD)", () => {
  it("UT-R-ACT-04-006: sums the magnitude of every held APPLY_RESOURCE_GAIN_MOD instance matching the resource (stacking is STACKABLE-only)", () => {
    const buffDef = resourceGainModAction("ACT_EX_BUFF", 0.5);
    const secondBuffDef = resourceGainModAction("ACT_EX_BUFF_2", 0.2);
    const targetUnitId = createBattleUnitId("ACTOR");
    const target = unit("ACTOR", [
      resourceGainModEffect("eff-1", targetUnitId, buffDef.effectActionDefinitionId, 0.5),
      resourceGainModEffect("eff-2", targetUnitId, secondBuffDef.effectActionDefinitionId, 0.2),
    ]);
    const effectActions = new Map([
      [buffDef.effectActionDefinitionId, buffDef],
      [secondBuffDef.effectActionDefinitionId, secondBuffDef],
    ]);

    expect(composeResourceGainRate(target, "EX_GAUGE", "AS", effectActions)).toBeCloseTo(0.7);
  });

  it("UT-R-ACT-04-007: ignores non-APPLY_RESOURCE_GAIN_MOD effects held alongside a real one (e.g. an unrelated APPLY_STAT_MOD)", () => {
    const exBuffDef = resourceGainModAction("ACT_EX_BUFF", 0.5);
    const statModDef: EffectActionDefinition = {
      effectActionDefinitionId: createEffectActionDefinitionId("ACT_ATK_UP"),
      kind: "APPLY_STAT_MOD",
      payload: {
        stat: "ATTACK",
        valueType: "FIXED",
        formula: { kind: "CONSTANT", value: 10 },
        stacking: { mode: "STACKABLE", max: null },
        duration: { dispellable: true, linkedEffectGroupId: null },
      },
      metadata: { tags: [] },
    };
    const targetUnitId = createBattleUnitId("ACTOR");
    const target = unit("ACTOR", [
      resourceGainModEffect("eff-1", targetUnitId, exBuffDef.effectActionDefinitionId, 0.5),
      resourceGainModEffect("eff-2", targetUnitId, statModDef.effectActionDefinitionId, 0.9),
    ]);
    const effectActions = new Map([
      [exBuffDef.effectActionDefinitionId, exBuffDef],
      [statModDef.effectActionDefinitionId, statModDef],
    ]);

    expect(composeResourceGainRate(target, "EX_GAUGE", "AS", effectActions)).toBeCloseTo(0.5);
  });

  it("UT-R-ACT-04-008: returns 0 when the unit holds no matching effect", () => {
    const target = unit("ACTOR");
    expect(composeResourceGainRate(target, "EX_GAUGE", "AS", new Map())).toBe(0);
  });

  it("UT-R-ACT-04-016: a modifier declaring gainSources applies only to the listed gain sources", () => {
    const asOnlyDef = resourceGainModAction("ACT_EX_BUFF_AS_ONLY", 1, ["AS"]);
    const targetUnitId = createBattleUnitId("ACTOR");
    const target = unit("ACTOR", [
      resourceGainModEffect("eff-1", targetUnitId, asOnlyDef.effectActionDefinitionId, 1),
    ]);
    const effectActions = new Map([[asOnlyDef.effectActionDefinitionId, asOnlyDef]]);

    expect(composeResourceGainRate(target, "EX_GAUGE", "AS", effectActions)).toBe(1);
    expect(composeResourceGainRate(target, "EX_GAUGE", "PS", effectActions)).toBe(0);
    expect(composeResourceGainRate(target, "EX_GAUGE", "WAIT", effectActions)).toBe(0);
  });

  it("UT-R-ACT-04-017: a modifier without gainSources applies to every gain source", () => {
    const anySourceDef = resourceGainModAction("ACT_EX_BUFF_ANY", 0.5);
    const targetUnitId = createBattleUnitId("ACTOR");
    const target = unit("ACTOR", [
      resourceGainModEffect("eff-1", targetUnitId, anySourceDef.effectActionDefinitionId, 0.5),
    ]);
    const effectActions = new Map([[anySourceDef.effectActionDefinitionId, anySourceDef]]);

    for (const source of ["AS", "PS", "WAIT"] as const) {
      expect(composeResourceGainRate(target, "EX_GAUGE", source, effectActions)).toBe(0.5);
    }
  });

  it("UT-R-ACT-04-027 [R-ACT-04, R-EFF-05]: of the NON_STACKABLE modifiers of one kind only the strongest counts, next to the STACKABLE ones", () => {
    const strong = resourceGainModAction("ACT_EX_BUFF_STRONG", 1);
    const weak = resourceGainModAction("ACT_EX_BUFF_WEAK", 0.5);
    const stackable = resourceGainModAction("ACT_EX_BUFF_STACKABLE", 0.2);
    const targetUnitId = createBattleUnitId("ACTOR");
    const sameKind = { duplicate: false, kindKey: createEffectKindKey("KIND_EX_GAIN") };
    const target = unit("ACTOR", [
      {
        ...resourceGainModEffect("eff-1", targetUnitId, weak.effectActionDefinitionId, 0.5),
        ...sameKind,
      },
      {
        ...resourceGainModEffect("eff-2", targetUnitId, strong.effectActionDefinitionId, 1),
        ...sameKind,
      },
      resourceGainModEffect("eff-3", targetUnitId, stackable.effectActionDefinitionId, 0.2),
    ]);
    const effectActions = new Map(
      [strong, weak, stackable].map((definition) => [
        definition.effectActionDefinitionId,
        definition,
      ]),
    );

    expect(composeResourceGainRate(target, "EX_GAUGE", "AS", effectActions)).toBeCloseTo(1.2);
  });
});

describe("increaseExGauge with a RESOURCE_GAIN_MOD rate (M7-002, Issue #185)", () => {
  it("UT-R-ACT-04-009: a +50% rate increases the gain proportionally (baseDelta stays the raw amount)", () => {
    const actor: BattleUnit = { ...unit("ACTOR"), currentExtraGauge: 0, maximumExtraGauge: 20 };

    const result = increaseExGauge([actor], actor.battleUnitId, 4, 0.5);

    expect(result.before).toBe(0);
    expect(result.after).toBe(6);
    expect(result.baseDelta).toBe(4);
    expect(result.requestedAmount).toBe(6);
    expect(result.discardedAmount).toBe(0);
  });

  it("UT-R-ACT-04-010: a fractional rate-boosted request truncates exactly once, and requestedAmount === actualAmount + discardedAmount always holds even when clamped by capacity", () => {
    const actor: BattleUnit = { ...unit("ACTOR"), currentExtraGauge: 18, maximumExtraGauge: 20 };

    // baseDelta 3 * (1 + 0.3) = 3.9 raw request, truncated once to requestedAmount 3;
    // capacity only has room for 2 (18 -> 20), so 1 is discarded.
    const result = increaseExGauge([actor], actor.battleUnitId, 3, 0.3);

    expect(result.before).toBe(18);
    expect(result.after).toBe(20);
    expect(result.baseDelta).toBe(3);
    expect(result.requestedAmount).toBe(3);
    expect(result.discardedAmount).toBe(1);
    expect(result.discardedAmount).toBe(result.requestedAmount - (result.after - result.before));
  });

  it("UT-R-ACT-04-011: a negative rate (RESOURCE_GAIN_MOD debuff) reduces the gain", () => {
    const actor: BattleUnit = { ...unit("ACTOR"), currentExtraGauge: 0, maximumExtraGauge: 20 };

    const result = increaseExGauge([actor], actor.battleUnitId, 4, -0.5);

    expect(result.after).toBe(2);
    expect(result.baseDelta).toBe(4);
  });

  it("UT-R-ACT-04-014: a composed rate below -100% (e.g. three stacked -50% RESOURCE_GAIN_MOD debuffs, R-FRM-03 same-UnitDefinition multi-deployment) floors the gain at 0 instead of driving the gauge negative", () => {
    const actor: BattleUnit = { ...unit("ACTOR"), currentExtraGauge: 0, maximumExtraGauge: 20 };

    const result = increaseExGauge([actor], actor.battleUnitId, 4, -1.5);

    expect(result.before).toBe(0);
    expect(result.after).toBe(0);
    expect(result.baseDelta).toBe(4);
    expect(result.requestedAmount).toBe(0);
    expect(result.discardedAmount).toBe(0);
  });
});

describe("payResources for a unit without an EX skill (R-CEX-01 #9)", () => {
  it.each([
    ["AP", "AS"],
    ["PP", "PS"],
  ] as const)(
    "UT-R-ACT-03-009 [R-CEX-01]: spending %s attempts no EX gain, so no overflow is recorded either",
    (resource, gainSource) => {
      const actor: BattleUnit = {
        ...unit("ACTOR"),
        currentAp: 3,
        currentPp: 3,
        maximumExtraGauge: 0,
        baseMaximumExtraGauge: 0,
      };

      const payment = payResources(
        [actor],
        actor.battleUnitId,
        { resource, amount: 2 },
        gainSource,
        new Map(),
      );

      expect(payment.after).toMatchObject({
        [resource === "AP" ? "currentAp" : "currentPp"]: 1,
        currentExtraGauge: 0,
      });
      expect(payment.exGain).toBeUndefined();
    },
  );
});

describe("finalizeAction", () => {
  function finalizerSpy(finalUnits: readonly BattleUnit[]): {
    readonly finalizer: ResolutionScopeFinalizer;
    readonly cursors: DomainEventId[];
  } {
    const cursors: DomainEventId[] = [];
    return {
      finalizer: {
        finalizeResolutionScope(completedEventId) {
          cursors.push(completedEventId);
          return { units: finalUnits };
        },
      },
      cursors,
    };
  }

  it("ends the resolution scope from the completion event and returns the units it produced", () => {
    const finalUnits = [unit("ACTOR")];
    const { finalizer, cursors } = finalizerSpy(finalUnits);

    const result = finalizeAction(
      finalizer,
      { completedEventId: createDomainEventId("B_1:event:9") },
      createResolutionScopeId("B_1:scope:1"),
      createDomainEventId("B_1:event:1"),
    );

    expect(cursors).toEqual([createDomainEventId("B_1:event:9")]);
    expect(result.units).toBe(finalUnits);
  });

  it("reports the action's own scope, root event and completion event unchanged", () => {
    const { finalizer } = finalizerSpy([unit("ACTOR")]);

    const result = finalizeAction(
      finalizer,
      { completedEventId: createDomainEventId("B_1:event:9") },
      createResolutionScopeId("B_1:scope:1"),
      createDomainEventId("B_1:event:1"),
    );

    expect(result.actionScope).toBe(createResolutionScopeId("B_1:scope:1"));
    expect(result.rootEventId).toBe(createDomainEventId("B_1:event:1"));
    expect(result.completedEventId).toBe(createDomainEventId("B_1:event:9"));
  });
});
