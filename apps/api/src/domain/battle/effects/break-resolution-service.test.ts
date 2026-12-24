import { markerHoldingsOf } from "../model/marker-holdings.js";
import { describe, expect, it } from "vitest";

import {
  deferOrResolveBreakSteps,
  resolveBreak,
  resolveBreakSteps,
} from "./break-resolution-service.js";
import {
  createBattleUnit,
  isDefeated,
  markBreakPending,
  type BattleUnit,
} from "../model/battle-unit.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import type { MarkerState } from "../model/marker-state.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import type { CombatStats } from "../model/starting-combat-stats.js";
import { ExerciseRuntime } from "../model/exercise-runtime.js";
import { createHitPoint } from "../model/resource-gauge.js";
import { EventRecorder } from "../events/event-recorder.js";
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
import { createEffectInstanceId, createMarkerInstanceId } from "../../shared/event-ids.js";
import type { Side } from "../../shared/side.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";

/** 強化率が単純な整数になる原基準値（1ブレイク目は全ステータス+20%、会心率は+1pp）。 */
const ENEMY_BASE_STATS: CombatStats = {
  maximumHp: 1000,
  attack: 100,
  defense: 50,
  criticalRate: 0.1,
  actionSpeed: 10,
  criticalDamageBonus: 0.5,
  affinityBonus: 0.25,
  subAffinityBonus: 0.15,
};

function unit(id: string, side: Side, overrides: Partial<BattleUnit> = {}): BattleUnit {
  const position: FormationPosition = { column: "LEFT", row: "FRONT" };
  const member: BattlePartyMember = {
    enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
    battleUnitId: createBattleUnitId(id),
    unitDefinitionId: createUnitDefinitionId("UNIT_A"),
    attribute: "AGGRESSIVE",
    position,
    globalCoordinate: toGlobalCoordinate(side, position),
    combatStats: ENEMY_BASE_STATS,
  };
  const base = createBattleUnit(member, side, {
    maximumAp: 3,
    maximumPp: 3,
    maximumExtraGauge: 10,
  });
  return { ...base, ...overrides };
}

function statModDefinition(id: string): EffectActionDefinition {
  return {
    effectActionDefinitionId: createEffectActionDefinitionId(id),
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

function effect(
  id: string,
  holderId: ReturnType<typeof createBattleUnitId>,
  definitionId: EffectActionDefinitionId,
  overrides: Partial<AppliedEffect> = {},
  /** R-MEM-04: メモリー由来の付与は`sourceUnitId`のキー自体を持たない。 */
  memorySourceSide?: Side,
): AppliedEffect {
  return {
    effectInstanceId: createEffectInstanceId(id),
    effectActionDefinitionId: definitionId,
    kindKey: effectKindKeyFromDefinitionId(definitionId),
    duplicate: true,
    ...(memorySourceSide === undefined
      ? { sourceUnitId: holderId }
      : { sourceSide: memorySourceSide }),
    targetUnitId: holderId,
    magnitude: 0.2,
    categories: ["BUFF"],
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    appliedTurnNumber: 1,
    ...overrides,
  };
}

function marker(
  id: string,
  holderId: ReturnType<typeof createBattleUnitId>,
  overrides: Partial<MarkerState> = {},
  /** R-MEM-04: メモリー由来の付与は`sourceUnitId`のキー自体を持たない。 */
  memorySourceSide?: Side,
): MarkerState {
  return {
    markerInstanceId: createMarkerInstanceId(id),
    markerId: createMarkerId("MARKER_X"),
    targetUnitId: holderId,
    ...(memorySourceSide === undefined
      ? { sourceUnitId: holderId }
      : { sourceSide: memorySourceSide }),
    stackCount: 1,
    stackMax: null,
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    decayingStackCount: 0,
    ...overrides,
  };
}

function createRoot(): {
  recorder: EventRecorder;
  rootEventId: ReturnType<EventRecorder["record"]>["eventId"];
} {
  const recorder = new EventRecorder(createBattleId("B_1"));
  const seed = recorder.record({
    eventType: "TurnStarted",
    category: "FACT",
    turnNumber: 2,
    cycleNumber: 0,
    resolutionScopeId: recorder.nextResolutionScopeId(),
    payload: { turnNumber: 2 },
  });
  return { recorder, rootEventId: seed.eventId };
}

function context(exercise: ExerciseRuntime) {
  const { recorder, rootEventId } = createRoot();
  return {
    ctx: {
      recorder,
      turnNumber: 2,
      cycleNumber: 0,
      resolutionScopeId: recorder.nextResolutionScopeId(),
      rootEventId,
      exercise,
    },
    recorder,
    rootEventId,
  };
}

const ATTACK_BUFF = statModDefinition("ACT_ATK_UP");
const EFFECT_ACTIONS = new Map([[ATTACK_BUFF.effectActionDefinitionId, ATTACK_BUFF]]);

describe("resolveBreak (R-TEX-03／05／06)", () => {
  it("UT-R-TEX-03-004: emits UnitBroken owning the exercise.breakCount delta and never emits UnitDefeated", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("enemy-1"), ENEMY_BASE_STATS);
    exercise.accumulateScore(1300);
    const enemy = unit("enemy-1", "ENEMY", { currentHp: createHitPoint(0, 1000) });
    const { ctx, recorder, rootEventId } = context(exercise);

    const result = resolveBreak(ctx, [enemy], enemy.battleUnitId, EFFECT_ACTIONS, rootEventId);

    const broken = recorder.getEvents().find((event) => event.eventType === "UnitBroken")!;
    expect(broken).toBeDefined();
    expect(broken.payload).toMatchObject({
      unitId: enemy.battleUnitId,
      breakNumber: 1,
      turnNumber: 2,
      totalScore: 1300,
      causeEventId: rootEventId,
    });
    expect(broken.stateDelta).toEqual({ exercise: { breakCount: { before: 0, after: 1 } } });
    expect(recorder.getEvents().some((event) => event.eventType === "UnitDefeated")).toBe(false);
    expect(exercise.breakCount).toBe(1);
    expect(result.lastEventId).not.toBe(rootEventId);
  });

  it("UT-R-TEX-03-023: carries the defeat source into the UnitBroken payload, not only the envelope", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("enemy-1"), ENEMY_BASE_STATS);
    const enemy = unit("enemy-1", "ENEMY", { currentHp: createHitPoint(0, 1000) });
    const attacker = unit("ally-1", "ALLY");
    const { ctx, recorder, rootEventId } = context(exercise);

    resolveBreak(ctx, [enemy, attacker], enemy.battleUnitId, EFFECT_ACTIONS, rootEventId, {
      sourceUnitId: attacker.battleUnitId,
      sourceSide: "ALLY",
    });

    const broken = recorder.getEvents().find((event) => event.eventType === "UnitBroken")!;
    expect(broken.payload).toMatchObject({
      sourceUnitId: attacker.battleUnitId,
      sourceSide: "ALLY",
    });
  });

  it("UT-R-TEX-03-024: omits sourceUnitId in the UnitBroken payload for a Memory-derived defeat source (R-MEM-04)", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("enemy-1"), ENEMY_BASE_STATS);
    const enemy = unit("enemy-1", "ENEMY", { currentHp: createHitPoint(0, 1000) });
    const { ctx, recorder, rootEventId } = context(exercise);

    resolveBreak(ctx, [enemy], enemy.battleUnitId, EFFECT_ACTIONS, rootEventId, {
      sourceSide: "ALLY",
    });

    const broken = recorder.getEvents().find((event) => event.eventType === "UnitBroken")!;
    expect(broken.payload).toMatchObject({ sourceSide: "ALLY" });
    expect(broken.payload).not.toHaveProperty("sourceUnitId");
  });

  it("UT-R-TEX-05-001: removes the broken enemy's own effects and markers but keeps Memory-derived grants (R-MEM-04)", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("enemy-1"), ENEMY_BASE_STATS);
    const enemyId = createBattleUnitId("enemy-1");
    const enemy = unit("enemy-1", "ENEMY", {
      currentHp: createHitPoint(0, 1000),
      appliedEffects: [
        effect("eff-unit", enemyId, ATTACK_BUFF.effectActionDefinitionId),
        // R-MEM-04: メモリー由来の付与は`sourceUnitId`を持たず`sourceSide`だけを持つ。
        effect("eff-memory", enemyId, ATTACK_BUFF.effectActionDefinitionId, {}, "ENEMY"),
      ],
      markers: markerHoldingsOf([
        marker("mk-unit", enemyId),
        marker("mk-memory", enemyId, {}, "ENEMY"),
      ]),
    });
    const { ctx, recorder, rootEventId } = context(exercise);

    const result = resolveBreak(ctx, [enemy], enemyId, EFFECT_ACTIONS, rootEventId);

    const revived = result.units.find((candidate) => candidate.battleUnitId === enemyId)!;
    expect(revived.appliedEffects.map((e) => e.effectInstanceId)).toEqual(["eff-memory"]);
    expect(revived.markers.grants.map((m) => m.markerInstanceId)).toEqual(["mk-memory"]);
    const removed = recorder.getEvents().filter((event) => event.eventType === "EffectRemoved");
    expect(removed).toHaveLength(1);
    expect(recorder.getEvents().filter((e) => e.eventType === "MarkerRemoved")).toHaveLength(1);
  });

  it("UT-R-TEX-05-003: keeps the broken enemy's own undispellable effects and markers while removing the dispellable ones", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("enemy-1"), ENEMY_BASE_STATS);
    const enemyId = createBattleUnitId("enemy-1");
    const enemy = unit("enemy-1", "ENEMY", {
      currentHp: createHitPoint(0, 1000),
      appliedEffects: [
        effect("eff-dispellable", enemyId, ATTACK_BUFF.effectActionDefinitionId),
        effect("eff-undispellable", enemyId, ATTACK_BUFF.effectActionDefinitionId, {
          duration: { definition: { dispellable: false, linkedEffectGroupId: null } },
        }),
      ],
      markers: markerHoldingsOf([
        marker("mk-dispellable", enemyId),
        marker("mk-undispellable", enemyId, {
          duration: { definition: { dispellable: false, linkedEffectGroupId: null } },
        }),
      ]),
    });
    const { ctx, recorder, rootEventId } = context(exercise);

    const result = resolveBreak(ctx, [enemy], enemyId, EFFECT_ACTIONS, rootEventId);

    const revived = result.units.find((candidate) => candidate.battleUnitId === enemyId)!;
    expect(revived.appliedEffects.map((e) => e.effectInstanceId)).toEqual(["eff-undispellable"]);
    expect(revived.markers.grants.map((m) => m.markerInstanceId)).toEqual(["mk-undispellable"]);
    expect(
      recorder
        .getEvents()
        .filter((event) => event.eventType === "EffectRemoved")
        .map((event) => event.payload.effectInstanceId),
    ).toEqual(["eff-dispellable"]);
    expect(
      recorder
        .getEvents()
        .filter((event) => event.eventType === "MarkerRemoved")
        .map((event) => event.payload.markerInstanceId),
    ).toEqual(["mk-dispellable"]);
  });

  it("UT-R-TEX-05-005 [R-EFF-09, R-TEX-05]: removes an undispellable child whose linkedEffectGroup parent the break removes (R-EFF-09)", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("enemy-1"), ENEMY_BASE_STATS);
    const enemyId = createBattleUnitId("enemy-1");
    const enemy = unit("enemy-1", "ENEMY", {
      currentHp: createHitPoint(0, 1000),
      appliedEffects: [
        effect("eff-child", enemyId, ATTACK_BUFF.effectActionDefinitionId, {
          duration: {
            definition: {
              dispellable: false,
              linkedEffectGroupId: "GRP",
              linkedEffectGroupRole: "CHILD",
            },
          },
        }),
        effect("eff-lone-child", enemyId, ATTACK_BUFF.effectActionDefinitionId, {
          duration: {
            definition: {
              dispellable: false,
              linkedEffectGroupId: "GRP_LONE",
              linkedEffectGroupRole: "CHILD",
            },
          },
        }),
      ],
      markers: markerHoldingsOf([
        marker("mk-parent", enemyId, {
          duration: {
            definition: {
              dispellable: true,
              linkedEffectGroupId: "GRP",
              linkedEffectGroupRole: "PARENT",
            },
          },
        }),
      ]),
    });
    const { ctx, recorder, rootEventId } = context(exercise);

    const result = resolveBreak(ctx, [enemy], enemyId, EFFECT_ACTIONS, rootEventId);

    // 親がブレイクで解除される`GRP`は解除不可の子ごと消え、親を持たない`GRP_LONE`の
    // 子だけが残る（`CHILD`単独ではカスケードの起点にならない）。
    const revived = result.units.find((candidate) => candidate.battleUnitId === enemyId)!;
    expect(revived.appliedEffects.map((e) => e.effectInstanceId)).toEqual(["eff-lone-child"]);
    expect(revived.markers.grants).toHaveLength(0);
    // 子は自身の資格では解除されず親に巻き込まれただけなので、R-EFF-09どおり
    // 連動として観測できる（親は直接解除のまま）。子を先に、親を最後に発行する。
    expect(
      recorder
        .getEvents()
        .filter((event) => event.eventType === "EffectRemoved")
        .map((event) => ({
          effectInstanceId: event.payload.effectInstanceId,
          reason: event.payload.reason,
          cascaded: event.payload.cascaded,
        })),
    ).toEqual([{ effectInstanceId: "eff-child", reason: "LINKED_GROUP_CASCADE", cascaded: true }]);
    expect(
      recorder
        .getEvents()
        .filter((event) => event.eventType === "MarkerRemoved")
        .map((event) => ({
          markerInstanceId: event.payload.markerInstanceId,
          reason: event.payload.reason,
          cascaded: event.payload.cascaded,
        })),
    ).toEqual([{ markerInstanceId: "mk-parent", reason: "REMOVED", cascaded: false }]);
  });

  it("UT-R-TEX-05-004: keeps undispellable debuffs allies granted to the broken enemy", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("enemy-1"), ENEMY_BASE_STATS);
    const enemyId = createBattleUnitId("enemy-1");
    const allyId = createBattleUnitId("ally-1");
    const ally = unit("ally-1", "ALLY");
    const enemy = unit("enemy-1", "ENEMY", {
      currentHp: createHitPoint(0, 1000),
      appliedEffects: [
        effect("eff-ally-granted", enemyId, ATTACK_BUFF.effectActionDefinitionId, {
          sourceUnitId: allyId,
          categories: ["DEBUFF"],
          duration: { definition: { dispellable: false, linkedEffectGroupId: null } },
        }),
      ],
      markers: markerHoldingsOf([
        marker("mk-ally-granted", enemyId, {
          sourceUnitId: allyId,
          duration: { definition: { dispellable: false, linkedEffectGroupId: null } },
        }),
      ]),
    });
    const { ctx, recorder, rootEventId } = context(exercise);

    const result = resolveBreak(ctx, [enemy, ally], enemyId, EFFECT_ACTIONS, rootEventId);

    const revived = result.units.find((candidate) => candidate.battleUnitId === enemyId)!;
    expect(revived.appliedEffects.map((e) => e.effectInstanceId)).toEqual(["eff-ally-granted"]);
    expect(revived.markers.grants.map((m) => m.markerInstanceId)).toEqual(["mk-ally-granted"]);
    expect(recorder.getEvents().some((e) => e.eventType === "EffectRemoved")).toBe(false);
    expect(recorder.getEvents().some((e) => e.eventType === "MarkerRemoved")).toBe(false);
  });

  it("UT-R-TEX-07-001: leaves effects and markers the broken enemy granted to allies untouched", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("enemy-1"), ENEMY_BASE_STATS);
    const enemyId = createBattleUnitId("enemy-1");
    const allyId = createBattleUnitId("ally-1");
    const enemy = unit("enemy-1", "ENEMY", { currentHp: createHitPoint(0, 1000) });
    const ally = unit("ally-1", "ALLY", {
      appliedEffects: [
        effect("eff-on-ally", allyId, ATTACK_BUFF.effectActionDefinitionId, {
          sourceUnitId: enemyId,
        }),
      ],
      markers: markerHoldingsOf([marker("mk-on-ally", allyId, { sourceUnitId: enemyId })]),
    });
    const { ctx, recorder, rootEventId } = context(exercise);

    const result = resolveBreak(ctx, [enemy, ally], enemyId, EFFECT_ACTIONS, rootEventId);

    const afterAlly = result.units.find((candidate) => candidate.battleUnitId === allyId)!;
    expect(afterAlly.appliedEffects).toHaveLength(1);
    expect(afterAlly.markers.grants).toHaveLength(1);
    expect(recorder.getEvents().some((e) => e.eventType === "EffectRemoved")).toBe(false);
    expect(recorder.getEvents().some((e) => e.eventType === "MarkerRemoved")).toBe(false);
  });

  it("UT-R-TEX-04-019 [R-TEX-04, R-TEX-05]: rewrites baseCombatStats from the original snapshot and fully heals to the enhanced maximum, emitting UnitRevived", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("enemy-1"), ENEMY_BASE_STATS);
    const enemy = unit("enemy-1", "ENEMY", { currentHp: createHitPoint(0, 1000) });
    const { ctx, recorder, rootEventId } = context(exercise);

    const result = resolveBreak(ctx, [enemy], enemy.battleUnitId, EFFECT_ACTIONS, rootEventId);

    const revived = result.units[0]!;
    // 1ブレイク目（R-TEX-04 #2）: HP・攻撃・防御は×1.20、行動速度は×1.05
    // （10 × 1.05 = 10.5 → R-TEX-04 #5の切り捨てで10）、会心率は絶対値+1pp。
    // 会心ダメージボーナスと属性相性ボーナスは強化対象外（同 #3）。
    expect(revived.baseCombatStats).toEqual({
      maximumHp: 1200,
      attack: 120,
      defense: 60,
      criticalRate: 0.11,
      actionSpeed: 10,
      criticalDamageBonus: 0.5,
      affinityBonus: 0.25,
      subAffinityBonus: 0.15,
    });
    expect(revived.currentHp).toBe(1200);

    const unitRevived = recorder.getEvents().find((event) => event.eventType === "UnitRevived")!;
    expect(unitRevived.payload).toMatchObject({
      unitId: enemy.battleUnitId,
      breakNumber: 1,
      hpAfter: 1200,
    });
    expect(unitRevived.stateDelta?.units?.[enemy.battleUnitId]?.hp).toEqual({
      before: 0,
      after: 1200,
    });
    expect(unitRevived.stateDelta?.units?.[enemy.battleUnitId]?.baseCombatStats).toEqual({
      maximumHp: { before: 1000, after: 1200 },
      attack: { before: 100, after: 120 },
      defense: { before: 50, after: 60 },
      criticalRate: { before: 0.1, after: 0.11 },
    });
  });

  it("UT-R-TEX-04-020: recalculates the break enhancement from the original snapshot every time rather than compounding", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("enemy-1"), ENEMY_BASE_STATS);
    let units: readonly BattleUnit[] = [unit("enemy-1", "ENEMY")];
    const enemyId = units[0]!.battleUnitId;

    for (let round = 0; round < 2; round += 1) {
      const { ctx, rootEventId } = context(exercise);
      units = units.map((candidate) =>
        candidate.battleUnitId === enemyId
          ? { ...candidate, currentHp: createHitPoint(0, 1000) }
          : candidate,
      );
      units = resolveBreak(ctx, units, enemyId, EFFECT_ACTIONS, rootEventId).units;
    }

    // 2ブレイク目の累計倍率は1 + (20 + 20)/100 = 1.40（複利の1.44ではない）。
    expect(units[0]!.baseCombatStats.maximumHp).toBe(1400);
    expect(units[0]!.currentHp).toBe(1400);
    expect(exercise.breakCount).toBe(2);
  });

  it("UT-R-TEX-04-021 [R-STA-01, R-STA-04]: a RATIO buff surviving across breaks keeps scaling the original (Break0) base, not the break-enhanced baseCombatStats", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("enemy-1"), ENEMY_BASE_STATS);
    const enemyId = createBattleUnitId("enemy-1");
    // メモリー由来（`sourceSide`のみ）の攻撃力+20%は解除不可（R-MEM-04）なので
    // 2回のブレイクをまたいで残存する。
    const enemy = unit("enemy-1", "ENEMY", {
      appliedEffects: [
        effect("eff-memory", enemyId, ATTACK_BUFF.effectActionDefinitionId, {}, "ENEMY"),
      ],
    });
    let units: readonly BattleUnit[] = [enemy];

    for (let round = 0; round < 2; round += 1) {
      const { ctx, rootEventId } = context(exercise);
      units = units.map((candidate) =>
        candidate.battleUnitId === enemyId
          ? { ...candidate, currentHp: createHitPoint(0, 1000) }
          : candidate,
      );
      units = resolveBreak(ctx, units, enemyId, EFFECT_ACTIONS, rootEventId).units;
    }

    // 2ブレイク後の基礎攻撃力は100×1.40=140（R-TEX-04、複利にしない）。
    // 残存する+20%バフは原基準値(100)の20%=20を足すため 140+20=160。
    // 強化後基礎値(140)に対して掛けた 140×1.2=168 ではない。
    expect(units[0]!.baseCombatStats.attack).toBe(140);
    expect(units[0]!.combatStats.attack).toBeCloseTo(160);
  });

  it("UT-R-TEX-06-018 [R-TEX-06, R-ATM-01]: each enhanced stat is notified before the next one is recorded, even when another stat was stale", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("enemy-1"), ENEMY_BASE_STATS);
    const enemy = unit("enemy-1", "ENEMY", {
      // 防御力の現在値が残存効果と食い違っていても、最大HPの強化とまとめて直さない。
      combatStats: { ...ENEMY_BASE_STATS, defense: 45 },
      currentHp: createHitPoint(500, 1000),
    });
    const { ctx, recorder, rootEventId } = context(exercise);
    const steps = resolveBreakSteps(ctx, [enemy], enemy.battleUnitId, EFFECT_ACTIONS, rootEventId);

    const notified: unknown[][] = [];
    let step = steps.next();
    while (!step.done) {
      const { events, units } = step.value;
      // 通知の時点で、これより後の変化は記録にも盤面にも現れていない。
      expect(events).toEqual(recorder.getEvents().slice(-events.length));
      const { maximumHp, attack, defense, criticalRate } = units[0]!.combatStats;
      notified.push([
        events.map((event) => {
          const { stat, resource } = event.payload as { stat?: string; resource?: string };
          return stat ?? resource ?? event.eventType;
        }),
        maximumHp,
        units[0]!.currentHp,
        attack,
        defense,
        criticalRate,
      ]);
      step = steps.next(units);
    }

    expect(notified).toEqual([
      [["UnitBroken"], 1000, 500, 100, 45, 0.1],
      // 現在HPの調整は最大HPの変化と一体で、割合が崩れた盤面を通知しない。
      [["MAXIMUM_HP", "HP"], 1200, 600, 100, 45, 0.1],
      [["ATTACK"], 1200, 600, 120, 45, 0.1],
      [["DEFENSE"], 1200, 600, 120, 60, 0.1],
      [["CRITICAL_RATE"], 1200, 600, 120, 60, 0.11],
      [["UnitRevived"], 1200, 1200, 120, 60, 0.11],
    ]);
  });

  it("UT-R-TEX-06-019 [R-TEX-06, R-ACTN-03]: the current HP follows the enhanced maximum before anything reacts to it, so an effect expiring on that change cannot cancel the adjustment", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("enemy-1"), ENEMY_BASE_STATS);
    const enemyId = createBattleUnitId("enemy-1");
    const maximumHpBuff: EffectActionDefinition = {
      effectActionDefinitionId: createEffectActionDefinitionId("ACT_MAX_HP_UP"),
      kind: "APPLY_STAT_MOD",
      payload: {
        stat: "MAXIMUM_HP",
        valueType: "FIXED",
        formula: { kind: "CONSTANT", value: 200 },
        stacking: { mode: "STACKABLE", max: null },
        duration: { dispellable: false, linkedEffectGroupId: null },
      },
      metadata: { tags: [] },
    };
    const enemy = unit("enemy-1", "ENEMY", {
      combatStats: { ...ENEMY_BASE_STATS, maximumHp: 1200 },
      currentHp: createHitPoint(600, 1200),
      appliedEffects: [
        effect("eff-max-hp", enemyId, maximumHpBuff.effectActionDefinitionId, {
          magnitude: 200,
          duration: { definition: { dispellable: false, linkedEffectGroupId: null } },
        }),
      ],
    });
    const { ctx, recorder, rootEventId } = context(exercise);
    const steps = resolveBreakSteps(
      ctx,
      [enemy],
      enemyId,
      new Map([[maximumHpBuff.effectActionDefinitionId, maximumHpBuff]]),
      rootEventId,
    );

    let step = steps.next();
    while (!step.done) {
      let { units } = step.value;
      if ((step.value.events[0]!.payload as { stat?: string }).stat === "MAXIMUM_HP") {
        expect(units[0]!.combatStats.maximumHp).toBe(1400);
        expect(units[0]!.currentHp).toBe(700);
        // この変化に反応した失効が、最大HPを1200へ戻す。
        units = units.map((candidate) => ({
          ...candidate,
          appliedEffects: [],
          combatStats: { ...candidate.combatStats, maximumHp: 1200 },
        }));
      }
      step = steps.next(units);
    }

    const events = recorder.getEvents();
    const adjusted = events.filter((event) => event.eventType === "ResourceChanged");
    expect(adjusted.map((event) => event.payload)).toMatchObject([
      { resource: "HP", before: 600, after: 700 },
    ]);
    const revived = events.find((event) => event.eventType === "UnitRevived")!;
    expect(revived.stateDelta?.units?.[enemyId]?.hp).toEqual({ before: 700, after: 1200 });
  });

  it("UT-R-TEX-06-001: keeps AP/PP/EX gauges, cooldowns, charge and runtime counters across the break", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("enemy-1"), ENEMY_BASE_STATS);
    const enemy = unit("enemy-1", "ENEMY", {
      currentHp: createHitPoint(0, 1000),
      currentAp: 2,
      currentPp: 1,
      currentExtraGauge: 7,
    });
    const { ctx, rootEventId } = context(exercise);

    const result = resolveBreak(ctx, [enemy], enemy.battleUnitId, EFFECT_ACTIONS, rootEventId);

    expect(result.units[0]!.currentAp).toBe(2);
    expect(result.units[0]!.currentPp).toBe(1);
    expect(result.units[0]!.currentExtraGauge).toBe(7);
    expect(result.units[0]!.maximumAp).toBe(3);
    expect(result.units[0]!.maximumExtraGauge).toBe(10);
  });
});

/**
 * R-TEX-03 #5: HP0到達を保留するか即時解決するかは「効果処理フェーズの内側か」だけで
 * 決まる。全到達検出経路がこの1つの入口を通ることで、経路ごとの分岐を持たない。
 */
describe("deferOrResolveBreak (R-TEX-03 #5 / R-TEX-06 #5)", () => {
  function drive(
    steps: ReturnType<typeof deferOrResolveBreakSteps>,
  ): ReturnType<typeof resolveBreak> {
    let step = steps.next();
    while (!step.done) {
      step = steps.next(step.value.units);
    }
    return step.value;
  }

  it("UT-R-TEX-03-020: records the pending break and emits nothing while an effect processing is in flight", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("enemy-1"), ENEMY_BASE_STATS);
    const enemy = unit("enemy-1", "ENEMY", { currentHp: createHitPoint(0, 1000) });
    const { ctx, recorder, rootEventId } = context(exercise);
    const eventsBefore = recorder.getEvents().length;
    exercise.deferredBreaks.beginEffectProcessing();

    const result = drive(
      deferOrResolveBreakSteps(ctx, [enemy], enemy.battleUnitId, EFFECT_ACTIONS, rootEventId, {
        sourceUnitId: createBattleUnitId("ally-1"),
      }),
    );

    expect(recorder.getEvents()).toHaveLength(eventsBefore);
    expect(exercise.breakCount).toBe(0);
    expect(result.lastEventId).toBe(rootEventId);
    // R-TEX-06 #4.3: 保留窓の間、HPは0のままで戦闘不能として観測されない。
    const pending = result.units[0]!;
    expect(pending.currentHp).toBe(0);
    expect(isDefeated(pending)).toBe(false);
    expect(exercise.deferredBreaks.endEffectProcessing()).toEqual({
      targetUnitId: enemy.battleUnitId,
      causeEventId: rootEventId,
      defeatSource: { sourceUnitId: createBattleUnitId("ally-1") },
    });
  });

  it("UT-R-TEX-03-021: resolves immediately when no effect processing is in flight", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("enemy-1"), ENEMY_BASE_STATS);
    const enemy = unit("enemy-1", "ENEMY", { currentHp: createHitPoint(0, 1000) });
    const { ctx, recorder, rootEventId } = context(exercise);

    const result = drive(
      deferOrResolveBreakSteps(ctx, [enemy], enemy.battleUnitId, EFFECT_ACTIONS, rootEventId),
    );

    const types = recorder.getEvents().map((event) => event.eventType);
    expect(types).toContain("UnitBroken");
    expect(types).toContain("UnitRevived");
    expect(exercise.breakCount).toBe(1);
    expect(result.units[0]!.currentHp).toBe(1200);
  });

  it("UT-R-TEX-06-008: clears the pending mark when the deferred break is finally resolved", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("enemy-1"), ENEMY_BASE_STATS);
    const enemy = markBreakPending(
      unit("enemy-1", "ENEMY", { currentHp: createHitPoint(0, 1000) }),
    );
    const { ctx, rootEventId } = context(exercise);

    const result = resolveBreak(ctx, [enemy], enemy.battleUnitId, EFFECT_ACTIONS, rootEventId);

    const revived = result.units[0]!;
    expect(revived.breakPending).toBeUndefined();
    expect(isDefeated(revived)).toBe(false);
    expect(revived.currentHp).toBe(1200);
  });
});
