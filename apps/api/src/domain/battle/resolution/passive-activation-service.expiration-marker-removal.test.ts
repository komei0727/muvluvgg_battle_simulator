import { markerHoldingsOf } from "../model/marker-holdings.js";
import { describe, expect, it } from "vitest";
import type { BattleUnit } from "../model/battle-unit.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import { EventRecorder } from "../events/event-recorder.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import { createBattleId, type createBattleUnitId } from "../../shared/ids.js";
import {
  createActionId,
  createEffectInstanceId,
  createMarkerInstanceId,
} from "../../shared/event-ids.js";
import {
  createEffectActionDefinitionId,
  createMarkerId,
  createTargetBindingId,
  createUnitDefinitionId,
  type SkillDefinitionId,
  type UnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";
import type { DurationDefinition } from "../../catalog/definitions/duration-definition.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import {
  contextOf,
  damageEffectAction,
  definitionsOf,
  passiveSkillOf,
  recordTurnStarted,
  unit,
  unitDefinitionOf,
} from "../../../testing/fixtures/passive-activation-runtime.js";
import { PassiveActivationRuntime } from "../../../testing/fixtures/indexed-resolution.js";
import { DefaultUnitDefinitionMap } from "../../../testing/fixtures/default-unit-definition-map.js";

/**
 * 失効条件（R-EFF-08）・マーカー除去（R-EFF-10）の観点。通常経路と連鎖経路の両方を通すため、
 * `PassiveActivationRuntime`の公開APIを経由して検証する。
 */
describe("R-EFF-08 (expiration.conditions)", () => {
  const STAT_MOD_ID = createEffectActionDefinitionId("ACT_CURSE_ATK_DOWN");

  function statModDefinition(): EffectActionDefinition {
    return {
      effectActionDefinitionId: STAT_MOD_ID,
      kind: "APPLY_STAT_MOD",
      payload: {
        stat: "ATTACK",
        valueType: "RATIO",
        formula: { kind: "CONSTANT", value: 0 },
        stacking: { mode: "STACKABLE", max: null },
        duration: { dispellable: true, linkedEffectGroupId: null },
      },
      metadata: { tags: [] },
    };
  }

  function conditionalEffect(
    holderId: ReturnType<typeof createBattleUnitId>,
    conditions: readonly ConditionDefinition[],
  ): AppliedEffect {
    return {
      effectInstanceId: createEffectInstanceId("effect-curse"),
      effectActionDefinitionId: STAT_MOD_ID,
      kindKey: effectKindKeyFromDefinitionId(STAT_MOD_ID),
      duplicate: true,
      sourceUnitId: holderId,
      targetUnitId: holderId,
      magnitude: -0.2,
      categories: ["DEBUFF"],
      duration: {
        definition: { expiration: { conditions }, dispellable: true, linkedEffectGroupId: null },
      },
      appliedTurnNumber: 1,
    };
  }

  it("UT-R-EFF-08-008 (任意のFACT/TIMINGイベントに接続): expires a matching effect on a non-ActionCompleted event (TurnStarted), before that event's own PS candidates resolve", () => {
    const unitDefinitionId = createUnitDefinitionId("UNIT_PS_OWNER");
    const owner = unit("OWNER", "ALLY", { attack: 10, unitDefinitionId });
    const ownerWithEffect: BattleUnit = {
      ...owner,
      combatStats: { ...owner.combatStats, attack: 8 },
      appliedEffects: [
        conditionalEffect(owner.battleUnitId, [
          { kind: "EVENT_PAYLOAD", field: "turnNumber", op: "EQ", value: 1 },
        ]),
      ],
    };
    const skill = passiveSkillOf("SKL_ON_TURN_START", { ppCost: 0 });
    const definitions = definitionsOf(
      new Map([[unitDefinitionId, unitDefinitionOf(unitDefinitionId, [skill.skillDefinitionId])]]),
      new Map([[skill.skillDefinitionId, skill]]),
      new Map([[STAT_MOD_ID, statModDefinition()]]),
    );
    const recorder = new EventRecorder(createBattleId("B_1"));
    const turnStarted = recordTurnStarted(recorder);
    const runtime = new PassiveActivationRuntime(contextOf(recorder, definitions, turnStarted), [
      ownerWithEffect,
    ]);

    const updatedUnits = runtime.onFactEvent(turnStarted, [ownerWithEffect]).units;

    const updatedOwner = updatedUnits.find((u) => u.battleUnitId === owner.battleUnitId)!;
    expect(updatedOwner.appliedEffects).toHaveLength(0);
    expect(updatedOwner.combatStats.attack).toBe(10);

    const eventTypes = recorder.getEvents().map((e) => e.eventType);
    const expiredIndex = eventTypes.indexOf("EffectExpired");
    const combatStatChangedIndex = eventTypes.indexOf("CombatStatChanged");
    const passiveActivatedIndex = eventTypes.indexOf("PassiveActivated");
    expect(expiredIndex).toBeGreaterThanOrEqual(0);
    expect(combatStatChangedIndex).toBeGreaterThan(expiredIndex);
    // The TurnStarted-triggered PS's own candidate resolution (PassiveActivated)
    // must come after the expiration-condition cascade for the SAME event.
    expect(passiveActivatedIndex).toBeGreaterThan(combatStatChangedIndex);
  });

  it("UT-R-EFF-08-009 (production Catalog ACT_HARRIET_SAGE_PS1_CONTINUOUS_HEAL相当、TARGET_STATE/SELF/IS_ALIVE): expires an effect whose holder is defeated by the event just recorded", () => {
    const holder = unit("HOLDER", "ALLY", { attack: 10, currentHp: 0 });
    const holderWithEffect: BattleUnit = {
      ...holder,
      combatStats: { ...holder.combatStats, attack: 8 },
      appliedEffects: [
        conditionalEffect(holder.battleUnitId, [
          {
            kind: "TARGET_STATE",
            target: { kind: "SELF" },
            field: "IS_ALIVE",
            op: "EQ",
            value: false,
          },
        ]),
      ],
    };
    const definitions = definitionsOf(
      new DefaultUnitDefinitionMap(),
      new Map(),
      new Map([[STAT_MOD_ID, statModDefinition()]]),
    );
    const recorder = new EventRecorder(createBattleId("B_1"));
    const turnStarted = recordTurnStarted(recorder);
    const unitDefeated = recorder.record({
      eventType: "UnitDefeated",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: turnStarted.resolutionScopeId,
      parentEventId: turnStarted.eventId,
      rootEventId: turnStarted.eventId,
      targetUnitIds: [holder.battleUnitId],
      payload: { unitId: holder.battleUnitId, causeEventId: turnStarted.eventId },
    });
    const runtime = new PassiveActivationRuntime(contextOf(recorder, definitions, turnStarted), [
      holderWithEffect,
    ]);

    const updatedUnits = runtime.onFactEvent(unitDefeated, [holderWithEffect]).units;

    const updatedHolder = updatedUnits.find((u) => u.battleUnitId === holder.battleUnitId)!;
    expect(updatedHolder.appliedEffects).toHaveLength(0);
    expect(updatedHolder.combatStats.attack).toBe(10);
    expect(recorder.getEvents().some((e) => e.eventType === "EffectExpired")).toBe(true);
  });

  it("UT-R-EFF-08-010: does nothing (no EffectExpired) when no expiration.conditions matches the event", () => {
    const unitDefinitionId = createUnitDefinitionId("UNIT_A");
    const owner = unit("OWNER", "ALLY", { attack: 10, unitDefinitionId });
    const ownerWithEffect: BattleUnit = {
      ...owner,
      appliedEffects: [
        conditionalEffect(owner.battleUnitId, [
          { kind: "EVENT_PAYLOAD", field: "turnNumber", op: "EQ", value: 999 },
        ]),
      ],
    };
    const definitions = definitionsOf(
      new Map([[unitDefinitionId, unitDefinitionOf(unitDefinitionId, [])]]),
      new Map(),
      new Map([[STAT_MOD_ID, statModDefinition()]]),
    );
    const recorder = new EventRecorder(createBattleId("B_1"));
    const turnStarted = recordTurnStarted(recorder);
    const runtime = new PassiveActivationRuntime(contextOf(recorder, definitions, turnStarted), [
      ownerWithEffect,
    ]);

    const updatedUnits = runtime.onFactEvent(turnStarted, [ownerWithEffect]).units;

    const updatedOwner = updatedUnits.find((u) => u.battleUnitId === owner.battleUnitId)!;
    expect(updatedOwner.appliedEffects).toHaveLength(1);
    expect(recorder.getEvents().some((e) => e.eventType === "EffectExpired")).toBe(false);
  });

  it("UT-R-EFF-08-011 (PS連鎖内部イベント): expires an effect whose expiration.conditions matches a PassiveActivated event yielded from inside the PS chain itself (not routed through onFactEvent)", () => {
    const unitDefinitionId = createUnitDefinitionId("UNIT_PS_OWNER");
    const skill = passiveSkillOf("SKL_PS", { ppCost: 0 });
    const owner = unit("OWNER", "ALLY", { attack: 10, unitDefinitionId });
    const ownerWithEffect: BattleUnit = {
      ...owner,
      combatStats: { ...owner.combatStats, attack: 8 },
      appliedEffects: [
        conditionalEffect(owner.battleUnitId, [
          {
            kind: "EVENT_PAYLOAD",
            field: "skillDefinitionId",
            op: "EQ",
            value: skill.skillDefinitionId,
          },
        ]),
      ],
    };
    const definitions = definitionsOf(
      new Map([[unitDefinitionId, unitDefinitionOf(unitDefinitionId, [skill.skillDefinitionId])]]),
      new Map([[skill.skillDefinitionId, skill]]),
      new Map([[STAT_MOD_ID, statModDefinition()]]),
    );
    const recorder = new EventRecorder(createBattleId("B_1"));
    const turnStarted = recordTurnStarted(recorder);
    const runtime = new PassiveActivationRuntime(contextOf(recorder, definitions, turnStarted), [
      ownerWithEffect,
    ]);

    const updatedUnits = runtime.onFactEvent(turnStarted, [ownerWithEffect]).units;

    // `PassiveActivated`自体は`activatePassiveCandidate`（PS連鎖の内部）が直接
    // yieldするイベントで、`onFactEvent`を経由しない。この効果はその
    // `PassiveActivated`自身のpayload(`skillDefinitionId`)を条件にしているため、
    // 修正前（トップレベルの`onFactEvent`だけがR-EFF-08を評価していた頃）は
    // 一切失効しなかった。
    const updatedOwner = updatedUnits.find((u) => u.battleUnitId === owner.battleUnitId)!;
    expect(updatedOwner.appliedEffects).toHaveLength(0);
    expect(updatedOwner.combatStats.attack).toBe(10);

    const eventTypes = recorder.getEvents().map((e) => e.eventType);
    const passiveActivatedIndex = eventTypes.indexOf("PassiveActivated");
    const expiredIndex = eventTypes.indexOf("EffectExpired");
    expect(passiveActivatedIndex).toBeGreaterThanOrEqual(0);
    expect(expiredIndex).toBeGreaterThan(passiveActivatedIndex);
  });
});

/**
 * R-PS-01: 最大HP比のtrigger条件は被弾イベント発行時点の最大HPで判定する。同じイベントの
 * 状態保守（R-EFF-08の特殊失効とR-STA-04の再計算）が候補照合より先に走るため、照合時点の
 * 盤面ではなく、イベントを受け取った時点の盤面を保持して使う。
 */
describe("R-PS-01 maximum HP at the time the hit was recorded", () => {
  const MAX_HP_UP = createEffectActionDefinitionId("ACT_TEST_MAX_HP_UP");

  function maxHpUpDefinition(): EffectActionDefinition {
    return {
      effectActionDefinitionId: MAX_HP_UP,
      kind: "APPLY_STAT_MOD",
      payload: {
        stat: "MAXIMUM_HP",
        valueType: "RATIO",
        formula: { kind: "CONSTANT", value: 1 },
        stacking: { mode: "STACKABLE", max: null },
        duration: { dispellable: true, linkedEffectGroupId: null },
      },
      metadata: { tags: [] },
    };
  }

  /** 最大HP 10,000 → バフで 20,000。HP 11,000 → 7,000 のヒットを受けた直後の所有者。 */
  function hitOwner(expiresOnThisHit: boolean) {
    const unitDefinitionId = createUnitDefinitionId("UNIT_HP_RATIO_OWNER");
    const base = unit("OWNER", "ALLY", { maximumHp: 10_000, unitDefinitionId });
    const owner: BattleUnit = {
      ...base,
      combatStats: { ...base.combatStats, maximumHp: 20_000 },
      currentHp: 7_000,
      currentPp: 3,
      appliedEffects: [
        {
          effectInstanceId: createEffectInstanceId("effect-max-hp-up"),
          effectActionDefinitionId: MAX_HP_UP,
          kindKey: effectKindKeyFromDefinitionId(MAX_HP_UP),
          duplicate: true,
          sourceUnitId: base.battleUnitId,
          targetUnitId: base.battleUnitId,
          magnitude: 1,
          categories: ["BUFF"],
          duration: {
            definition: {
              ...(expiresOnThisHit
                ? {
                    expiration: {
                      conditions: [
                        { kind: "EVENT_PAYLOAD", field: "hitPointDamage", op: "EQ", value: 4_000 },
                      ] as readonly ConditionDefinition[],
                    },
                  }
                : {}),
              dispellable: true,
              linkedEffectGroupId: null,
            },
          },
          appliedTurnNumber: 1,
        },
      ],
    };
    const skill = passiveSkillOf("SKL_ON_HALF_HP", {
      ppCost: 1,
      triggers: [
        {
          eventType: "HitPointReduced",
          category: "FACT",
          sourceSelector: "ANY",
          targetSelector: "SELF",
          condition: { kind: "HP_RATIO_CROSSED", threshold: 0.5, direction: "DOWN" },
        },
      ],
    });
    const definitions = definitionsOf(
      new Map([[unitDefinitionId, unitDefinitionOf(unitDefinitionId, [skill.skillDefinitionId])]]),
      new Map([[skill.skillDefinitionId, skill]]),
      new Map([[MAX_HP_UP, maxHpUpDefinition()]]),
    );
    const recorder = new EventRecorder(createBattleId("B_HP_RATIO_AT_HIT"));
    const scope = recorder.nextResolutionScopeId();
    const hit = recorder.record({
      eventType: "HitPointReduced",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: scope,
      targetUnitIds: [owner.battleUnitId],
      targetMaximumHp: { [owner.battleUnitId]: owner.combatStats.maximumHp },
      payload: {
        effectActionDefinitionId: createEffectActionDefinitionId("ACT_TEST_HIT"),
        hitIndex: 1,
        targetUnitId: owner.battleUnitId,
        hitPointDamage: 4_000,
        hpBefore: 11_000,
        hpAfter: 7_000,
      },
    });
    const runtime = new PassiveActivationRuntime(contextOf(recorder, definitions, hit), [owner]);
    const units = runtime.onFactEvent(hit, [owner]).units;
    return {
      recorder,
      buff: owner.appliedEffects,
      owner: units.find((u) => u.battleUnitId === owner.battleUnitId)!,
    };
  }

  /**
   * 1ヒットの `HitPointReduced` と `DamageApplied` は、ともに失効前に記録してから順に通知する。
   * 先の `HitPointReduced` の状態保守でバフが失効しても、`DamageApplied` の照合は記録時点の
   * 最大HP（20,000）で行う。
   */
  function damageAppliedOwner(expiresOnThisHit: boolean) {
    const unitDefinitionId = createUnitDefinitionId("UNIT_DAMAGE_RATIO_OWNER");
    const base = unit("OWNER", "ALLY", { maximumHp: 10_000, unitDefinitionId });
    const owner: BattleUnit = {
      ...base,
      combatStats: { ...base.combatStats, maximumHp: 20_000 },
      currentHp: 16_000,
      currentPp: 3,
      appliedEffects: hitOwner(expiresOnThisHit).buff,
    };
    const skill = passiveSkillOf("SKL_ON_HEAVY_HIT", {
      ppCost: 1,
      triggers: [
        {
          eventType: "DamageApplied",
          category: "FACT",
          sourceSelector: "ANY",
          targetSelector: "SELF",
          condition: {
            kind: "DAMAGE_MAX_HP_RATIO",
            field: "hitPointDamage",
            op: "GTE",
            value: 0.3,
          },
        },
      ],
    });
    const definitions = definitionsOf(
      new Map([[unitDefinitionId, unitDefinitionOf(unitDefinitionId, [skill.skillDefinitionId])]]),
      new Map([[skill.skillDefinitionId, skill]]),
      new Map([[MAX_HP_UP, maxHpUpDefinition()]]),
    );
    const recorder = new EventRecorder(createBattleId("B_DAMAGE_RATIO_AT_HIT"));
    const scope = recorder.nextResolutionScopeId();
    const runtimeRoot = recordTurnStarted(recorder);
    const runtime = new PassiveActivationRuntime(contextOf(recorder, definitions, runtimeRoot), [
      owner,
    ]);
    const hitBase = {
      effectActionDefinitionId: createEffectActionDefinitionId("ACT_TEST_HIT"),
      hitIndex: 1,
      targetUnitId: owner.battleUnitId,
      hitPointDamage: 4_000,
      hpBefore: 20_000,
      hpAfter: 16_000,
    };
    const reduced = recorder.record({
      eventType: "HitPointReduced",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: scope,
      targetUnitIds: [owner.battleUnitId],
      targetMaximumHp: { [owner.battleUnitId]: owner.combatStats.maximumHp },
      payload: hitBase,
    });
    const applied = recorder.record({
      eventType: "DamageApplied",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: scope,
      targetUnitIds: [owner.battleUnitId],
      targetMaximumHp: { [owner.battleUnitId]: owner.combatStats.maximumHp },
      payload: {
        ...hitBase,
        skillType: "AS",
        calculatedDamage: 4_000,
        hpDirectDamage: 4_000,
        typedShieldAbsorbed: 0,
        untypedShieldAbsorbed: 0,
        subUnitAbsorbed: 0,
        discardedDamage: 0,
        defeated: false,
      },
    } as never);
    let units = runtime.onFactEvent(reduced, [owner]).units;
    units = runtime.onFactEvent(applied, units).units;
    return { recorder, owner: units.find((u) => u.battleUnitId === owner.battleUnitId)! };
  }

  it("UT-R-PS-01-160 [R-PS-01, R-EFF-08]: a DamageApplied recorded with its HitPointReduced is matched against the maximum HP at recording, even after the earlier notification expired the buff", () => {
    // 4,000 / 20,000 = 20%（記録時点）。失効後の10,000で割ると40%に見え、30%以上で誤発動する。
    const expired = damageAppliedOwner(true);
    expect(expired.owner.combatStats.maximumHp).toBe(10_000);
    expect(expired.recorder.getEvents().map((e) => e.eventType)).not.toContain("PassiveActivated");

    const kept = damageAppliedOwner(false);
    expect(kept.recorder.getEvents().map((e) => e.eventType)).not.toContain("PassiveActivated");
  });

  it("UT-R-PS-01-159 [R-PS-01, R-EFF-08]: a 55% → 35% hit still crosses 50% when the same hit expires the maximum-HP buff before candidates are matched", () => {
    const expired = hitOwner(true);
    // 失効後の最大HP 10,000 で割ると 110% → 70% に見え、跨ぎが成立しない。
    expect(expired.owner.combatStats.maximumHp).toBe(10_000);
    expect(expired.recorder.getEvents().map((e) => e.eventType)).toContain("PassiveActivated");

    const kept = hitOwner(false);
    expect(kept.recorder.getEvents().map((e) => e.eventType)).toContain("PassiveActivated");
  });
});

describe("R-EFF-10 removeOnSourceDefeated (MARKER_REMOVAL_ON_SOURCE_DEATH, M7-020)", () => {
  const CRIT_DOWN_ID = createEffectActionDefinitionId("ACT_KOUYOU_CRIT_DOWN");
  const KOUYOU_LINK = "KOUYOU_LINK";

  /** `ACT_AOI_ELEGANT_AS1_MARKER_KOUYOU`と同じ形（`PARENT`・付与者戦闘不能で解除）。 */
  const markerDuration: DurationDefinition = {
    dispellable: false,
    linkedEffectGroupId: KOUYOU_LINK,
    linkedEffectGroupRole: "PARENT",
    timeLimit: { unit: "BATTLE", count: 1 },
    removeOnSourceDefeated: true,
  };

  /** `ACT_AOI_ELEGANT_AS1_KOUYOU_CRIT_DOWN`と同じ形（`CHILD`・`dispellable: false`）。 */
  const childDuration: DurationDefinition = {
    dispellable: false,
    linkedEffectGroupId: KOUYOU_LINK,
    linkedEffectGroupRole: "CHILD",
    timeLimit: { unit: "BATTLE", count: 1 },
  };

  function critDownDefinition(): EffectActionDefinition {
    return {
      effectActionDefinitionId: CRIT_DOWN_ID,
      kind: "APPLY_STAT_MOD",
      payload: {
        stat: "CRITICAL_RATE",
        valueType: "RATIO",
        formula: { kind: "CONSTANT", value: -0.25 },
        stacking: { mode: "STACKABLE", max: null },
        duration: childDuration,
      },
      metadata: { tags: [] },
    };
  }

  function kouyouMarker(
    granterId: ReturnType<typeof createBattleUnitId>,
    holderId: ReturnType<typeof createBattleUnitId>,
  ) {
    return {
      markerInstanceId: createMarkerInstanceId("B_1:marker:1"),
      markerId: createMarkerId("MARKER_KOUYOU"),
      sourceUnitId: granterId,
      targetUnitId: holderId,
      stackCount: 1,
      stackMax: null,
      decayingStackCount: 0,
      duration: { definition: markerDuration },
    };
  }

  function critDownEffect(
    granterId: ReturnType<typeof createBattleUnitId>,
    holderId: ReturnType<typeof createBattleUnitId>,
  ): AppliedEffect {
    return {
      effectInstanceId: createEffectInstanceId("effect-crit-down"),
      effectActionDefinitionId: CRIT_DOWN_ID,
      kindKey: effectKindKeyFromDefinitionId(CRIT_DOWN_ID),
      duplicate: true,
      sourceUnitId: granterId,
      targetUnitId: holderId,
      magnitude: -0.25,
      categories: ["DEBUFF"],
      duration: { definition: childDuration },
      appliedTurnNumber: 1,
    };
  }

  const holderUnitDefinitionId = createUnitDefinitionId("UNIT_KOUYOU_HOLDER");

  /** `matchRuntimeCounterUpdates`は生存ユニット全件のUnitDefinitionを要求する。 */
  function definitionsWith(
    ...owners: readonly (readonly [UnitDefinitionId, readonly SkillDefinitionId[]])[]
  ) {
    // PSを持たない盤面上のユニットは、既定の定義で補う。
    return new DefaultUnitDefinitionMap(
      owners.map(([id, passives]) => [id, unitDefinitionOf(id, passives)] as const),
    );
  }

  function recordUnitDefeated(
    recorder: EventRecorder,
    turnStarted: BattleDomainEvent,
    defeatedId: ReturnType<typeof createBattleUnitId>,
  ): BattleDomainEvent {
    return recorder.record({
      eventType: "UnitDefeated",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: turnStarted.resolutionScopeId,
      parentEventId: turnStarted.eventId,
      rootEventId: turnStarted.eventId,
      targetUnitIds: [defeatedId],
      payload: { unitId: defeatedId, causeEventId: turnStarted.eventId },
    });
  }

  it("UT-R-EFF-10-030 [R-EFF-09, R-EFF-10] (R-EFF-10/R-EFF-09 M7-020): a UnitDefeated for the granter removes the declaring Marker (reason SOURCE_DEFEATED) and cascades its CHILD AppliedEffect", () => {
    const granter = unit("GRANTER", "ALLY", { currentHp: 0 });
    const holder = unit("HOLDER", "ENEMY", {
      attack: 10,
      unitDefinitionId: holderUnitDefinitionId,
    });
    const holderWithKouyou: BattleUnit = {
      ...holder,
      combatStats: { ...holder.combatStats, criticalRate: -0.25 },
      markers: markerHoldingsOf([kouyouMarker(granter.battleUnitId, holder.battleUnitId)]),
      appliedEffects: [critDownEffect(granter.battleUnitId, holder.battleUnitId)],
    };
    const definitions = definitionsOf(
      definitionsWith([holderUnitDefinitionId, []]),
      new Map(),
      new Map([[CRIT_DOWN_ID, critDownDefinition()]]),
    );
    const recorder = new EventRecorder(createBattleId("B_1"));
    const turnStarted = recordTurnStarted(recorder);
    const unitDefeated = recordUnitDefeated(recorder, turnStarted, granter.battleUnitId);
    const runtime = new PassiveActivationRuntime(contextOf(recorder, definitions, turnStarted), [
      granter,
      holderWithKouyou,
    ]);

    const updatedUnits = runtime.onFactEvent(unitDefeated, [granter, holderWithKouyou]).units;

    const updatedHolder = updatedUnits.find((u) => u.battleUnitId === holder.battleUnitId)!;
    expect(updatedHolder.markers.grants).toHaveLength(0);
    expect(updatedHolder.appliedEffects).toHaveLength(0);
    expect(updatedHolder.combatStats.criticalRate).toBe(0);

    const events = recorder.getEvents();
    const markerRemoved = events.find((e) => e.eventType === "MarkerRemoved")!;
    expect(markerRemoved.payload).toMatchObject({
      reason: "SOURCE_DEFEATED",
      cascaded: false,
      linkedEffectGroupId: KOUYOU_LINK,
    });
    const effectExpired = events.find((e) => e.eventType === "EffectExpired")!;
    expect(effectExpired.payload).toMatchObject({
      reason: "LINKED_GROUP_CASCADE",
      cascaded: true,
    });
    // R-EFF-09「同時失効では、子効果を先に失効させ、最後に親効果を失効させる」。
    const eventTypes = events.map((e) => e.eventType);
    expect(eventTypes.indexOf("EffectExpired")).toBeLessThan(eventTypes.indexOf("MarkerRemoved"));
  });

  it("UT-R-EFF-10-031 (R-EFF-10 M7-020): the removal resolves before the UnitDefeated event's own PS candidates (R-EFF-08と同じ評価タイミング)", () => {
    // PS所有者はMarker保持者自身（生存）にする — 付与者は戦闘不能になるため
    // 自身のPSは発動しない。
    const skill = passiveSkillOf("SKL_ON_DEFEAT", {
      ppCost: 0,
      triggers: [
        {
          eventType: "UnitDefeated",
          category: "FACT",
          sourceSelector: "ANY",
          targetSelector: "ANY",
          condition: { kind: "TRUE" },
        },
      ],
    });
    const granter = unit("GRANTER", "ALLY", { currentHp: 0 });
    const holder = unit("HOLDER", "ENEMY", {
      attack: 10,
      unitDefinitionId: holderUnitDefinitionId,
    });
    const holderWithKouyou: BattleUnit = {
      ...holder,
      markers: markerHoldingsOf([kouyouMarker(granter.battleUnitId, holder.battleUnitId)]),
    };
    const definitions = definitionsOf(
      definitionsWith([holderUnitDefinitionId, [skill.skillDefinitionId]]),
      new Map([[skill.skillDefinitionId, skill]]),
      new Map([[CRIT_DOWN_ID, critDownDefinition()]]),
    );
    const recorder = new EventRecorder(createBattleId("B_1"));
    const turnStarted = recordTurnStarted(recorder);
    const unitDefeated = recordUnitDefeated(recorder, turnStarted, granter.battleUnitId);
    const runtime = new PassiveActivationRuntime(contextOf(recorder, definitions, turnStarted), [
      granter,
      holderWithKouyou,
    ]);

    runtime.onFactEvent(unitDefeated, [granter, holderWithKouyou]);

    const eventTypes = recorder.getEvents().map((e) => e.eventType);
    const markerRemovedIndex = eventTypes.indexOf("MarkerRemoved");
    const passiveActivatedIndex = eventTypes.indexOf("PassiveActivated");
    expect(markerRemovedIndex).toBeGreaterThanOrEqual(0);
    expect(passiveActivatedIndex).toBeGreaterThan(markerRemovedIndex);
  });

  it("UT-R-EFF-10-032 (R-EFF-10 M7-020): a Marker granted by a still-standing unit survives another unit's defeat", () => {
    const granterUnitDefinitionId = createUnitDefinitionId("UNIT_KOUYOU_GRANTER");
    const granter = unit("GRANTER", "ALLY", { unitDefinitionId: granterUnitDefinitionId });
    const other = unit("OTHER", "ALLY", { currentHp: 0 });
    const holder = unit("HOLDER", "ENEMY", {
      attack: 10,
      unitDefinitionId: holderUnitDefinitionId,
    });
    const holderWithKouyou: BattleUnit = {
      ...holder,
      markers: markerHoldingsOf([kouyouMarker(granter.battleUnitId, holder.battleUnitId)]),
    };
    const definitions = definitionsOf(
      definitionsWith([granterUnitDefinitionId, []], [holderUnitDefinitionId, []]),
      new Map(),
      new Map([[CRIT_DOWN_ID, critDownDefinition()]]),
    );
    const recorder = new EventRecorder(createBattleId("B_1"));
    const turnStarted = recordTurnStarted(recorder);
    const unitDefeated = recordUnitDefeated(recorder, turnStarted, other.battleUnitId);
    const runtime = new PassiveActivationRuntime(contextOf(recorder, definitions, turnStarted), [
      granter,
      other,
      holderWithKouyou,
    ]);

    const updatedUnits = runtime.onFactEvent(unitDefeated, [
      granter,
      other,
      holderWithKouyou,
    ]).units;

    const updatedHolder = updatedUnits.find((u) => u.battleUnitId === holder.battleUnitId)!;
    expect(updatedHolder.markers.grants).toHaveLength(1);
    expect(recorder.getEvents().some((e) => e.eventType === "MarkerRemoved")).toBe(false);
  });

  function recordUnitBroken(
    recorder: EventRecorder,
    turnStarted: BattleDomainEvent,
    brokenId: ReturnType<typeof createBattleUnitId>,
  ): BattleDomainEvent {
    return recorder.record({
      eventType: "UnitBroken",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: turnStarted.resolutionScopeId,
      parentEventId: turnStarted.eventId,
      rootEventId: turnStarted.eventId,
      targetUnitIds: [brokenId],
      payload: {
        unitId: brokenId,
        breakNumber: 1,
        turnNumber: 1,
        totalScore: 0,
        causeEventId: turnStarted.eventId,
      },
    });
  }

  it("UT-R-TEX-07-005 [R-TEX-07 #3, R-EFF-09] (Issue #694, UNIT_LAYLA_NURSE_TEXの「観察」と同型): a UnitBroken for the granter removes the declaring Marker (reason SOURCE_DEFEATED) and cascades its CHILD AppliedEffect, through the same onFactEvent path production break resolution uses", () => {
    // ライラ(TEX敵、granter)が味方(holder)へ「観察」＋連動デバフを付与した状態を模す。
    // ブレイクは戦闘不能にしない（R-TEX-03 #1）ため、granterは生存扱いのまま
    // `matchRuntimeCounterUpdates`がUnitDefinitionを要求する。
    const granterUnitDefinitionId = createUnitDefinitionId("UNIT_KOUYOU_GRANTER_TEX");
    const granter = unit("GRANTER", "ENEMY", { unitDefinitionId: granterUnitDefinitionId });
    const holder = unit("HOLDER", "ALLY", {
      attack: 10,
      unitDefinitionId: holderUnitDefinitionId,
    });
    const holderWithKouyou: BattleUnit = {
      ...holder,
      combatStats: { ...holder.combatStats, criticalRate: -0.25 },
      markers: markerHoldingsOf([kouyouMarker(granter.battleUnitId, holder.battleUnitId)]),
      appliedEffects: [critDownEffect(granter.battleUnitId, holder.battleUnitId)],
    };
    const definitions = definitionsOf(
      definitionsWith([granterUnitDefinitionId, []], [holderUnitDefinitionId, []]),
      new Map(),
      new Map([[CRIT_DOWN_ID, critDownDefinition()]]),
    );
    const recorder = new EventRecorder(createBattleId("B_1"));
    const turnStarted = recordTurnStarted(recorder);
    // 実際の`resolveBreakSteps`が発行する`UnitBroken`と同じ形（`payload.unitId`が
    // 発生源）。ブレイクは`UnitDefeated`にしない（R-TEX-03 #1）が、この`onFactEvent`
    // 経路はproductionの`resolveBreak`が`context.onFactEventForPassiveChain`経由で
    // 実際に呼ぶのと同じものであるため、合成イベントでも実配線の証拠になる。
    const unitBroken = recordUnitBroken(recorder, turnStarted, granter.battleUnitId);
    const runtime = new PassiveActivationRuntime(contextOf(recorder, definitions, turnStarted), [
      granter,
      holderWithKouyou,
    ]);

    const updatedUnits = runtime.onFactEvent(unitBroken, [granter, holderWithKouyou]).units;

    const updatedHolder = updatedUnits.find((u) => u.battleUnitId === holder.battleUnitId)!;
    expect(updatedHolder.markers.grants).toHaveLength(0);
    expect(updatedHolder.appliedEffects).toHaveLength(0);
    expect(updatedHolder.combatStats.criticalRate).toBe(0);

    const events = recorder.getEvents();
    const markerRemoved = events.find((e) => e.eventType === "MarkerRemoved")!;
    expect(markerRemoved.payload).toMatchObject({
      reason: "SOURCE_DEFEATED",
      cascaded: false,
      linkedEffectGroupId: KOUYOU_LINK,
    });
    const effectExpired = events.find((e) => e.eventType === "EffectExpired")!;
    expect(effectExpired.payload).toMatchObject({
      reason: "LINKED_GROUP_CASCADE",
      cascaded: true,
    });
  });

  it("UT-R-EFF-10-033 (R-EFF-10 M7-020 PS連鎖内部イベント): a UnitDefeated caused by a PS's own EffectSequence (chain-internal, never routed through onFactEvent) still removes the Marker the defeated unit had granted", () => {
    const attackerUnitDefinitionId = createUnitDefinitionId("UNIT_KOUYOU_ATTACKER");
    const victimUnitDefinitionId = createUnitDefinitionId("UNIT_KOUYOU_VICTIM");
    const attackDamage = damageEffectAction("ACT_KOUYOU_ATTACK_DAMAGE");
    const enemyBindingId = createTargetBindingId("TGT_KOUYOU_ENEMY");
    const attackSkill = passiveSkillOf("SKL_PS_KOUYOU_ATTACK", {
      ppCost: 1,
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          {
            targetBindingId: enemyBindingId,
            selector: {
              kind: "SELECT",
              side: "ENEMY",
              count: "ALL",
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
            target: { kind: "BINDING", targetBindingId: enemyBindingId },
            actions: [{ effectActionDefinitionId: attackDamage.effectActionDefinitionId }],
          },
        ],
      },
    });
    const attacker = unit("ATTACKER", "ALLY", {
      unitDefinitionId: attackerUnitDefinitionId,
      currentPp: 3,
      attack: 100,
    });
    // 付与者は敵側。PSの一撃で確実に戦闘不能になるHPにする。
    const granter = unit("GRANTER", "ENEMY", {
      unitDefinitionId: victimUnitDefinitionId,
      maximumHp: 1,
      currentHp: 1,
    });
    // Marker保持者は味方側 — PSの`side: ENEMY`選択に巻き込まれないようにする。
    const holder = unit("HOLDER", "ALLY", { unitDefinitionId: holderUnitDefinitionId });
    const holderWithKouyou: BattleUnit = {
      ...holder,
      markers: markerHoldingsOf([kouyouMarker(granter.battleUnitId, holder.battleUnitId)]),
    };
    const definitions = definitionsOf(
      definitionsWith(
        [attackerUnitDefinitionId, [attackSkill.skillDefinitionId]],
        [victimUnitDefinitionId, []],
        [holderUnitDefinitionId, []],
      ),
      new Map([[attackSkill.skillDefinitionId, attackSkill]]),
      new Map([
        [CRIT_DOWN_ID, critDownDefinition()],
        [attackDamage.effectActionDefinitionId, attackDamage],
      ]),
    );
    const recorder = new EventRecorder(createBattleId("B_1"));
    const turnStarted = recordTurnStarted(recorder);
    const runtime = new PassiveActivationRuntime(
      contextOf(recorder, definitions, turnStarted, createActionId("B_1:action:1")),
      [attacker, granter, holderWithKouyou],
    );

    const updatedUnits = runtime.onFactEvent(turnStarted, [
      attacker,
      granter,
      holderWithKouyou,
    ]).units;

    const events = recorder.getEvents();
    // 前提: `UnitDefeated`はPS連鎖の内部で発行され、`onFactEvent`のトップレベル
    // 経路には現れない（この前提が崩れると本テストは配線を検証しなくなる）。
    expect(events.some((e) => e.eventType === "UnitDefeated")).toBe(true);

    const updatedHolder = updatedUnits.find((u) => u.battleUnitId === holder.battleUnitId)!;
    expect(updatedHolder.markers.grants).toHaveLength(0);
    const markerRemoved = events.find((e) => e.eventType === "MarkerRemoved")!;
    expect(markerRemoved.payload).toMatchObject({
      markerId: "MARKER_KOUYOU",
      reason: "SOURCE_DEFEATED",
      cascaded: false,
    });
  });

  it("UT-R-EFF-10-034 [R-ATM-01, R-EFF-09, R-EFF-10] (R-EFF-09 逐次通知 / R-ATM-01 再確認): inside the PS chain too, the cascaded CHILD's EffectExpired is delivered while the parent Marker still exists, but a candidate gated on that Marker is discarded by the R-PS-04 reconfirmation once the pending queue drains", () => {
    const attackerUnitDefinitionId = createUnitDefinitionId("UNIT_KOUYOU_SEQ_ATTACKER");
    const victimUnitDefinitionId = createUnitDefinitionId("UNIT_KOUYOU_SEQ_VICTIM");
    const attackDamage = damageEffectAction("ACT_KOUYOU_SEQ_ATTACK_DAMAGE");
    const enemyBindingId = createTargetBindingId("TGT_KOUYOU_SEQ_ENEMY");
    const attackSkill = passiveSkillOf("SKL_PS_KOUYOU_SEQ_ATTACK", {
      ppCost: 1,
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          {
            targetBindingId: enemyBindingId,
            selector: {
              kind: "SELECT",
              side: "ENEMY",
              count: "ALL",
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
            target: { kind: "BINDING", targetBindingId: enemyBindingId },
            actions: [{ effectActionDefinitionId: attackDamage.effectActionDefinitionId }],
          },
        ],
      },
    });
    // Marker保持者自身が持つPS。子効果の`EffectExpired`をtriggerにし、
    // 「その時点で親Markerをまだ持っていること」をactivationConditionにする。
    // 除去をバッチで行うと、この候補解決時にはMarkerが既に消えていて発動しない。
    const watcherSkill: SkillDefinition = {
      ...passiveSkillOf("SKL_PS_KOUYOU_WATCHER", {
        ppCost: 0,
        triggers: [
          {
            eventType: "EffectExpired",
            category: "FACT",
            sourceSelector: "SELF",
            targetSelector: "SELF",
            condition: { kind: "TRUE" },
          },
        ],
      }),
      activationCondition: {
        kind: "TARGET_HAS_MARKER",
        target: { kind: "SELF" },
        markerId: createMarkerId("MARKER_KOUYOU"),
      },
    };
    const attacker = unit("ATTACKER", "ALLY", {
      unitDefinitionId: attackerUnitDefinitionId,
      currentPp: 3,
      attack: 100,
    });
    const granter = unit("GRANTER", "ENEMY", {
      unitDefinitionId: victimUnitDefinitionId,
      maximumHp: 1,
      currentHp: 1,
    });
    const holder = unit("HOLDER", "ALLY", {
      unitDefinitionId: holderUnitDefinitionId,
      currentPp: 3,
    });
    const holderWithKouyou: BattleUnit = {
      ...holder,
      markers: markerHoldingsOf([kouyouMarker(granter.battleUnitId, holder.battleUnitId)]),
      appliedEffects: [critDownEffect(granter.battleUnitId, holder.battleUnitId)],
    };
    const definitions = definitionsOf(
      definitionsWith(
        [attackerUnitDefinitionId, [attackSkill.skillDefinitionId]],
        [victimUnitDefinitionId, []],
        [holderUnitDefinitionId, [watcherSkill.skillDefinitionId]],
      ),
      new Map([
        [attackSkill.skillDefinitionId, attackSkill],
        [watcherSkill.skillDefinitionId, watcherSkill],
      ]),
      new Map([
        [CRIT_DOWN_ID, critDownDefinition()],
        [attackDamage.effectActionDefinitionId, attackDamage],
      ]),
    );
    const recorder = new EventRecorder(createBattleId("B_1"));
    const turnStarted = recordTurnStarted(recorder);
    const runtime = new PassiveActivationRuntime(
      contextOf(recorder, definitions, turnStarted, createActionId("B_1:action:1")),
      [attacker, granter, holderWithKouyou],
    );

    const updatedUnits = runtime.onFactEvent(turnStarted, [
      attacker,
      granter,
      holderWithKouyou,
    ]).units;

    const events = recorder.getEvents();
    const eventTypes = events.map((e) => e.eventType);
    // 前提: 子効果の`EffectExpired`と親の`MarkerRemoved`がこの順に発行されている。
    const childExpiredIndex = eventTypes.indexOf("EffectExpired");
    const markerRemovedIndex = eventTypes.indexOf("MarkerRemoved");
    expect(childExpiredIndex).toBeGreaterThanOrEqual(0);
    expect(markerRemovedIndex).toBeGreaterThan(childExpiredIndex);

    // 本題: 子の`EffectExpired`は親Marker所持状態でPS/Memoryへ届く（R-EFF-09の
    // 検出粒度）。ただしR-ATM-01により発動は攻撃PSの効果処理完了後まで保留され、
    // その時点では親Markerが既に除去済みのため、`activationCondition`
    // （`TARGET_HAS_MARKER`）を見るR-PS-04の発動直前確認がこの候補を破棄する。
    // 検出粒度の契約（上の`childExpiredIndex < markerRemovedIndex`）は保ったまま、
    // 「保留中に前提が崩れた候補は発動しない」ことをここで固定する。
    const watcherActivated = events.find(
      (e) =>
        e.eventType === "PassiveActivated" &&
        (e.payload as { readonly skillDefinitionId?: string }).skillDefinitionId ===
          watcherSkill.skillDefinitionId,
    );
    expect(watcherActivated).toBeUndefined();
    expect(eventTypes.indexOf("PassiveResolved")).toBeGreaterThan(markerRemovedIndex);

    // 最終状態ではMarkerも子効果も残らない。
    const updatedHolder = updatedUnits.find((u) => u.battleUnitId === holder.battleUnitId)!;
    expect(updatedHolder.markers.grants).toHaveLength(0);
    expect(
      updatedHolder.appliedEffects.filter((e) => e.effectActionDefinitionId === CRIT_DOWN_ID),
    ).toHaveLength(0);
  });
});

describe("R-EFF-10 removeOnSourceDefeated for APPLY_SHIELD AppliedEffect (Issue #660)", () => {
  const SHIELD_ID = createEffectActionDefinitionId("ACT_SHIELD_SOURCE_DEFEAT");
  const CHILD_ID = createEffectActionDefinitionId("ACT_SHIELD_SOURCE_DEFEAT_CHILD");
  const SHIELD_LINK = "SHIELD_LINK";

  /** シールド由来の`AppliedEffect`（`PARENT`・付与者戦闘不能で解除）。 */
  const shieldDuration: DurationDefinition = {
    dispellable: false,
    linkedEffectGroupId: SHIELD_LINK,
    linkedEffectGroupRole: "PARENT",
    timeLimit: { unit: "BATTLE", count: 1 },
    removeOnSourceDefeated: true,
  };

  /** シールドに連動する子効果（`CHILD`・`dispellable: false`）。 */
  const childDuration: DurationDefinition = {
    dispellable: false,
    linkedEffectGroupId: SHIELD_LINK,
    linkedEffectGroupRole: "CHILD",
    timeLimit: { unit: "BATTLE", count: 1 },
  };

  function childDefinition(): EffectActionDefinition {
    return {
      effectActionDefinitionId: CHILD_ID,
      kind: "APPLY_STAT_MOD",
      payload: {
        stat: "CRITICAL_RATE",
        valueType: "RATIO",
        formula: { kind: "CONSTANT", value: -0.25 },
        stacking: { mode: "STACKABLE", max: null },
        duration: childDuration,
      },
      metadata: { tags: [] },
    };
  }

  function shieldEffect(
    granterId: ReturnType<typeof createBattleUnitId>,
    holderId: ReturnType<typeof createBattleUnitId>,
  ): AppliedEffect {
    return {
      effectInstanceId: createEffectInstanceId("effect-shield"),
      effectActionDefinitionId: SHIELD_ID,
      kindKey: effectKindKeyFromDefinitionId(SHIELD_ID),
      duplicate: true,
      sourceUnitId: granterId,
      targetUnitId: holderId,
      magnitude: 100,
      categories: ["SHIELD"],
      duration: { definition: shieldDuration },
      appliedTurnNumber: 1,
    };
  }

  function childEffect(
    granterId: ReturnType<typeof createBattleUnitId>,
    holderId: ReturnType<typeof createBattleUnitId>,
  ): AppliedEffect {
    return {
      effectInstanceId: createEffectInstanceId("effect-shield-child"),
      effectActionDefinitionId: CHILD_ID,
      kindKey: effectKindKeyFromDefinitionId(CHILD_ID),
      duplicate: true,
      sourceUnitId: granterId,
      targetUnitId: holderId,
      magnitude: -0.25,
      categories: ["DEBUFF"],
      duration: { definition: childDuration },
      appliedTurnNumber: 1,
    };
  }

  const holderUnitDefinitionId = createUnitDefinitionId("UNIT_SHIELD_HOLDER");

  function definitionsWith(
    ...owners: readonly (readonly [UnitDefinitionId, readonly SkillDefinitionId[]])[]
  ) {
    // PSを持たない盤面上のユニットは、既定の定義で補う。
    return new DefaultUnitDefinitionMap(
      owners.map(([id, passives]) => [id, unitDefinitionOf(id, passives)] as const),
    );
  }

  function recordUnitDefeated(
    recorder: EventRecorder,
    turnStarted: BattleDomainEvent,
    defeatedId: ReturnType<typeof createBattleUnitId>,
  ): BattleDomainEvent {
    return recorder.record({
      eventType: "UnitDefeated",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId: turnStarted.resolutionScopeId,
      parentEventId: turnStarted.eventId,
      rootEventId: turnStarted.eventId,
      targetUnitIds: [defeatedId],
      payload: { unitId: defeatedId, causeEventId: turnStarted.eventId },
    });
  }

  it("UT-R-EFF-10-047 [R-EFF-09, R-EFF-10] (R-EFF-10/R-EFF-09 APPLY_SHIELD拡張、Issue #660): a UnitDefeated for the granter removes the declaring Shield (reason SOURCE_DEFEATED) and cascades its CHILD AppliedEffect", () => {
    const granter = unit("GRANTER", "ALLY", { currentHp: 0 });
    const holder = unit("HOLDER", "ENEMY", {
      attack: 10,
      unitDefinitionId: holderUnitDefinitionId,
    });
    const holderWithShield: BattleUnit = {
      ...holder,
      combatStats: { ...holder.combatStats, criticalRate: -0.25 },
      appliedEffects: [
        shieldEffect(granter.battleUnitId, holder.battleUnitId),
        childEffect(granter.battleUnitId, holder.battleUnitId),
      ],
    };
    const definitions = definitionsOf(
      definitionsWith([holderUnitDefinitionId, []]),
      new Map(),
      new Map([[CHILD_ID, childDefinition()]]),
    );
    const recorder = new EventRecorder(createBattleId("B_1"));
    const turnStarted = recordTurnStarted(recorder);
    const unitDefeated = recordUnitDefeated(recorder, turnStarted, granter.battleUnitId);
    const runtime = new PassiveActivationRuntime(contextOf(recorder, definitions, turnStarted), [
      granter,
      holderWithShield,
    ]);

    const updatedUnits = runtime.onFactEvent(unitDefeated, [granter, holderWithShield]).units;

    const updatedHolder = updatedUnits.find((u) => u.battleUnitId === holder.battleUnitId)!;
    expect(updatedHolder.appliedEffects).toHaveLength(0);
    expect(updatedHolder.combatStats.criticalRate).toBe(0);

    const events = recorder.getEvents();
    const expiredEvents = events.filter((e) => e.eventType === "EffectExpired");
    expect(expiredEvents).toHaveLength(2);
    expect(expiredEvents[0]!.payload).toMatchObject({
      effectInstanceId: "effect-shield-child",
      reason: "LINKED_GROUP_CASCADE",
      cascaded: true,
    });
    expect(expiredEvents[1]!.payload).toMatchObject({
      effectInstanceId: "effect-shield",
      reason: "SOURCE_DEFEATED",
      cascaded: false,
      linkedEffectGroupId: SHIELD_LINK,
    });
  });

  it("UT-R-EFF-10-048 (R-EFF-10 APPLY_SHIELD拡張 PS連鎖内部イベント、Issue #660): a UnitDefeated caused by a PS's own EffectSequence (chain-internal, never routed through onFactEvent) still removes the Shield the defeated unit had granted", () => {
    const attackerUnitDefinitionId = createUnitDefinitionId("UNIT_SHIELD_ATTACKER");
    const victimUnitDefinitionId = createUnitDefinitionId("UNIT_SHIELD_VICTIM");
    const attackDamage = damageEffectAction("ACT_SHIELD_ATTACK_DAMAGE");
    const enemyBindingId = createTargetBindingId("TGT_SHIELD_ENEMY");
    const attackSkill = passiveSkillOf("SKL_PS_SHIELD_ATTACK", {
      ppCost: 1,
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          {
            targetBindingId: enemyBindingId,
            selector: {
              kind: "SELECT",
              side: "ENEMY",
              count: "ALL",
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
            target: { kind: "BINDING", targetBindingId: enemyBindingId },
            actions: [{ effectActionDefinitionId: attackDamage.effectActionDefinitionId }],
          },
        ],
      },
    });
    const attacker = unit("ATTACKER", "ALLY", {
      unitDefinitionId: attackerUnitDefinitionId,
      currentPp: 3,
      attack: 100,
    });
    // 付与者は敵側。PSの一撃で確実に戦闘不能になるHPにする。
    const granter = unit("GRANTER", "ENEMY", {
      unitDefinitionId: victimUnitDefinitionId,
      maximumHp: 1,
      currentHp: 1,
    });
    // シールド保持者は味方側 — PSの`side: ENEMY`選択に巻き込まれないようにする。
    const holder = unit("HOLDER", "ALLY", { unitDefinitionId: holderUnitDefinitionId });
    const holderWithShield: BattleUnit = {
      ...holder,
      appliedEffects: [shieldEffect(granter.battleUnitId, holder.battleUnitId)],
    };
    const definitions = definitionsOf(
      definitionsWith(
        [attackerUnitDefinitionId, [attackSkill.skillDefinitionId]],
        [victimUnitDefinitionId, []],
        [holderUnitDefinitionId, []],
      ),
      new Map([[attackSkill.skillDefinitionId, attackSkill]]),
      new Map([
        [CHILD_ID, childDefinition()],
        [attackDamage.effectActionDefinitionId, attackDamage],
      ]),
    );
    const recorder = new EventRecorder(createBattleId("B_1"));
    const turnStarted = recordTurnStarted(recorder);
    const runtime = new PassiveActivationRuntime(
      contextOf(recorder, definitions, turnStarted, createActionId("B_1:action:1")),
      [attacker, granter, holderWithShield],
    );

    const updatedUnits = runtime.onFactEvent(turnStarted, [
      attacker,
      granter,
      holderWithShield,
    ]).units;

    const events = recorder.getEvents();
    // 前提: `UnitDefeated`はPS連鎖の内部で発行され、`onFactEvent`のトップレベル
    // 経路には現れない（この前提が崩れると本テストは配線を検証しなくなる）。
    expect(events.some((e) => e.eventType === "UnitDefeated")).toBe(true);

    const updatedHolder = updatedUnits.find((u) => u.battleUnitId === holder.battleUnitId)!;
    expect(updatedHolder.appliedEffects).toHaveLength(0);
    const effectExpired = events.find((e) => e.eventType === "EffectExpired")!;
    expect(effectExpired.payload).toMatchObject({
      effectInstanceId: "effect-shield",
      reason: "SOURCE_DEFEATED",
      cascaded: false,
    });
  });
});
