import { markerHoldingsOf } from "../model/marker-holdings.js";
import { describe, expect, it } from "vitest";

import { removeEffects, removeEffectsSteps } from "./effect-removal-service.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import type { MarkerState } from "../model/marker-state.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import type { CombatStats } from "../model/starting-combat-stats.js";
import { EventRecorder } from "../events/event-recorder.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import {
  createEffectActionDefinitionId,
  createEffectKindKey,
  createMarkerId,
  createUnitDefinitionId,
  type EffectActionDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import { createEffectActionDefinition } from "../../catalog/definitions/effect-action-definition-factory.js";
import type { FormationPosition } from "../model/formation-input.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import { createEffectInstanceId, createMarkerInstanceId } from "../../shared/event-ids.js";
import type { DurationDefinition } from "../../catalog/definitions/duration-definition.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";

const BASE_COMBAT_STATS: CombatStats = {
  maximumHp: 1000,
  attack: 100,
  defense: 50,
  criticalRate: 0.1,
  actionSpeed: 10,
  criticalDamageBonus: 0.5,
  affinityBonus: 0.25,
  subAffinityBonus: 0.15,
};

function unit(id: string, appliedEffects: readonly AppliedEffect[] = []): BattleUnit {
  const position: FormationPosition = { column: "LEFT", row: "FRONT" };
  const member: BattlePartyMember = {
    enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
    battleUnitId: createBattleUnitId(id),
    unitDefinitionId: createUnitDefinitionId("UNIT_A"),
    attribute: "AGGRESSIVE",
    position,
    globalCoordinate: toGlobalCoordinate("ALLY", position),
    combatStats: BASE_COMBAT_STATS,
  };
  const base = createBattleUnit(member, "ALLY", {
    maximumAp: 3,
    maximumPp: 3,
    maximumExtraGauge: 10,
  });
  return { ...base, appliedEffects };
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

function statusDefinition(id: string): EffectActionDefinition {
  return {
    effectActionDefinitionId: createEffectActionDefinitionId(id),
    kind: "APPLY_STATUS",
    payload: { status: "STUN", duration: { dispellable: true, linkedEffectGroupId: null } },
    metadata: { tags: [] },
  };
}

function effect(
  id: string,
  targetUnitId: ReturnType<typeof createBattleUnitId>,
  definitionId: EffectActionDefinitionId,
  overrides: Partial<AppliedEffect> = {},
): AppliedEffect {
  const definition: DurationDefinition = { dispellable: true, linkedEffectGroupId: null };
  return {
    effectInstanceId: createEffectInstanceId(id),
    effectActionDefinitionId: definitionId,
    kindKey: effectKindKeyFromDefinitionId(definitionId),
    duplicate: true,
    sourceUnitId: targetUnitId,
    targetUnitId,
    magnitude: 0.2,
    categories: ["BUFF"],
    duration: { definition },
    appliedTurnNumber: 1,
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
    turnNumber: 1,
    cycleNumber: 0,
    resolutionScopeId: recorder.nextResolutionScopeId(),
    payload: { turnNumber: 1 },
  });
  return { recorder, rootEventId: seed.eventId };
}

const context = (
  recorder: EventRecorder,
  rootEventId: ReturnType<EventRecorder["record"]>["eventId"],
) => ({
  recorder,
  turnNumber: 1,
  cycleNumber: 0,
  resolutionScopeId: recorder.nextResolutionScopeId(),
  rootEventId,
  exercise: undefined,
  resolveBreak: undefined,
});

describe("removeEffects (R-EFF-02)", () => {
  it("UT-R-EFF-02-010 (no-op): returns the same units and parentEventId when nothing matches", () => {
    const buffDef = statModDefinition("ACT_ATK_UP");
    const target = unit("target-1");
    const buff = effect("effect-1", target.battleUnitId, buffDef.effectActionDefinitionId, {
      magnitude: 0.2,
    });
    const withEffect = { ...target, appliedEffects: [buff] };
    const { recorder, rootEventId } = createRoot();

    const result = removeEffects(
      context(recorder, rootEventId),
      [withEffect],
      target.battleUnitId,
      { categories: ["DEBUFF"] },
      new Map([[buffDef.effectActionDefinitionId, buffDef]]),
      rootEventId,
    );

    expect(result.removedCount).toBe(0);
    expect(result.units).toEqual([withEffect]);
    expect(result.lastEventId).toBe(rootEventId);
    expect(recorder.getEvents().filter((ev) => ev.eventType === "EffectRemoved")).toHaveLength(0);
  });

  it("UT-R-EFF-02-011 [R-ACTN-02, R-EFF-02] (REMOVE_BUFF_CATEGORY): removes every BUFF, emits EffectRemoved (reason REMOVED) + CombatStatChanged, and reverts the stat", () => {
    const buffDef = statModDefinition("ACT_ATK_UP");
    const target = unit("target-1");
    const buff = effect("effect-1", target.battleUnitId, buffDef.effectActionDefinitionId, {
      magnitude: 0.2,
    });
    const withEffect = {
      ...target,
      appliedEffects: [buff],
      combatStats: { ...target.combatStats, attack: 120 },
    };
    const { recorder, rootEventId } = createRoot();

    const result = removeEffects(
      context(recorder, rootEventId),
      [withEffect],
      target.battleUnitId,
      { categories: ["BUFF"] },
      new Map([[buffDef.effectActionDefinitionId, buffDef]]),
      rootEventId,
    );

    expect(result.removedCount).toBe(1);
    expect(result.units[0]!.appliedEffects).toHaveLength(0);
    expect(result.units[0]!.combatStats.attack).toBe(100);
    const removedEvents = recorder.getEvents().filter((ev) => ev.eventType === "EffectRemoved");
    expect(removedEvents).toHaveLength(1);
    expect(removedEvents[0]!.payload).toMatchObject({ reason: "REMOVED", cascaded: false });
    const statChanges = recorder.getEvents().filter((ev) => ev.eventType === "CombatStatChanged");
    expect(statChanges[0]!.payload).toMatchObject({ reason: "EFFECT_REMOVED" });
  });

  it("UT-R-EFF-02-012 [R-ACTN-02, R-EFF-02] (REMOVE_EFFECTS_COUNT_LIMIT): removes only maxRemovals debuffs in grant order (oldest first)", () => {
    const debuffDef = statModDefinition("ACT_ATK_DOWN");
    const target = unit("target-1");
    const debuffs = [1, 2, 3, 4].map((n) =>
      effect(`effect-${n}`, target.battleUnitId, debuffDef.effectActionDefinitionId, {
        magnitude: -0.1,
        categories: ["DEBUFF"],
      }),
    );
    const withEffects = { ...target, appliedEffects: debuffs };
    const { recorder, rootEventId } = createRoot();

    const result = removeEffects(
      context(recorder, rootEventId),
      [withEffects],
      target.battleUnitId,
      { categories: ["DEBUFF"], maxRemovals: 2 },
      new Map([[debuffDef.effectActionDefinitionId, debuffDef]]),
      rootEventId,
    );

    expect(result.removedCount).toBe(2);
    const remaining = result.units[0]!.appliedEffects.map((e) => e.effectInstanceId);
    expect(remaining).toEqual([
      createEffectInstanceId("effect-3"),
      createEffectInstanceId("effect-4"),
    ]);
  });

  // Issue #673レビュー対応: SPECIFIC_EFFECTが名指ししたIDと同じkindKeyを共有する
  // 「別の」EffectActionDefinition由来のインスタンスも解除対象に含める
  // （`UNIT_HIIRO_FREEWOLF`の「闘志」— ユニット自身のスキル付与分とMemory付与分を
  // catalog-src生成の自己完結制約で別定義に分けざるを得ない場合に使う）。
  it("UT-R-EFF-02-017 (Issue #673レビュー対応): SPECIFIC_EFFECT naming one ID also matches instances of a different definition that shares its kindKey", () => {
    const sharedKindKey = createEffectKindKey("KIND_SHARED_ATK_UP");
    const definitionA: EffectActionDefinition = {
      ...statModDefinition("ACT_UNIT_ATK_UP"),
      kindKey: sharedKindKey,
    };
    const definitionB: EffectActionDefinition = {
      ...statModDefinition("ACT_MEM_ATK_UP"),
      kindKey: sharedKindKey,
    };
    const target = unit("target-1");
    const fromUnit = effect(
      "effect-unit",
      target.battleUnitId,
      definitionA.effectActionDefinitionId,
      {
        magnitude: 0.04,
      },
    );
    const fromMemory = effect(
      "effect-memory",
      target.battleUnitId,
      definitionB.effectActionDefinitionId,
      { magnitude: 0.04 },
    );
    const withEffects = { ...target, appliedEffects: [fromUnit, fromMemory] };
    const { recorder, rootEventId } = createRoot();

    // 除去側は`definitionA`のIDだけを名指しするが、`definitionB`由来のインスタンスも
    // 同じkindKeyを共有するため一致し、先頭（付与順の古い方=fromUnit）から1件解除する。
    const result = removeEffects(
      context(recorder, rootEventId),
      [withEffects],
      target.battleUnitId,
      {
        categories: ["SPECIFIC_EFFECT"],
        effectActionDefinitionIds: [definitionA.effectActionDefinitionId],
        maxRemovals: 1,
      },
      new Map([
        [definitionA.effectActionDefinitionId, definitionA],
        [definitionB.effectActionDefinitionId, definitionB],
      ]),
      rootEventId,
    );

    expect(result.removedCount).toBe(1);
    const remaining = result.units[0]!.appliedEffects.map((e) => e.effectInstanceId);
    expect(remaining).toEqual([createEffectInstanceId("effect-memory")]);
  });

  it("UT-R-EFF-02-018 (Issue #673レビュー対応): SPECIFIC_EFFECT does not match a definition with no explicit kindKey unless the ID itself matches (kindKey defaults to the definition's own ID)", () => {
    const definitionA = statModDefinition("ACT_UNIT_ATK_UP");
    const definitionUnrelated = statModDefinition("ACT_UNRELATED_ATK_UP");
    const target = unit("target-1");
    const unrelated = effect(
      "effect-unrelated",
      target.battleUnitId,
      definitionUnrelated.effectActionDefinitionId,
      { magnitude: 0.04 },
    );
    const withEffects = { ...target, appliedEffects: [unrelated] };
    const { recorder, rootEventId } = createRoot();

    const result = removeEffects(
      context(recorder, rootEventId),
      [withEffects],
      target.battleUnitId,
      {
        categories: ["SPECIFIC_EFFECT"],
        effectActionDefinitionIds: [definitionA.effectActionDefinitionId],
        maxRemovals: 1,
      },
      new Map([
        [definitionA.effectActionDefinitionId, definitionA],
        [definitionUnrelated.effectActionDefinitionId, definitionUnrelated],
      ]),
      rootEventId,
    );

    expect(result.removedCount).toBe(0);
    expect(result.units[0]!.appliedEffects).toHaveLength(1);
  });

  it("UT-R-EFF-02-042 [R-EFF-02, R-STA-03]: SPECIFIC_EFFECT does not reach another unit's NON_STACKABLE buff that merely shares the derived kind key", () => {
    const own = statModDefinition("ACT_OWN_ATK_UP");
    const others = statModDefinition("ACT_OTHERS_ATK_UP");
    const target = unit("target-1");
    // 最強の1件を選ぶための鍵は能力の種類だけで決まり、付与元の違うバフも同じ値になる。
    const kindKey = createEffectKindKey("KIND_STRONGEST_SELECTION");
    const holder = {
      ...target,
      appliedEffects: [own, others].map((definition) =>
        effect(
          `effect-${definition.effectActionDefinitionId}`,
          target.battleUnitId,
          definition.effectActionDefinitionId,
          { duplicate: false, kindKey },
        ),
      ),
    };
    const { recorder, rootEventId } = createRoot();

    const result = removeEffects(
      context(recorder, rootEventId),
      [holder],
      target.battleUnitId,
      {
        categories: ["SPECIFIC_EFFECT"],
        effectActionDefinitionIds: [own.effectActionDefinitionId],
      },
      new Map([own, others].map((definition) => [definition.effectActionDefinitionId, definition])),
      rootEventId,
    );

    expect(result.removedCount).toBe(1);
    expect(result.units[0]!.appliedEffects.map((e) => e.effectActionDefinitionId)).toEqual([
      others.effectActionDefinitionId,
    ]);
  });

  it("UT-R-EFF-02-013 [R-EFF-02, R-STS-01] (R-STS-01): DEBUFF removal also clears 状態異常 statuses (STUN)", () => {
    const statusDef = statusDefinition("ACT_STUN");
    const target = unit("target-1");
    const stun = effect("effect-1", target.battleUnitId, statusDef.effectActionDefinitionId, {
      magnitude: 0,
      statusKind: "STUN",
      categories: ["STATUS", "DEBUFF"],
    });
    const withEffect = { ...target, appliedEffects: [stun] };
    const { recorder, rootEventId } = createRoot();

    const result = removeEffects(
      context(recorder, rootEventId),
      [withEffect],
      target.battleUnitId,
      { categories: ["DEBUFF"] },
      new Map([[statusDef.effectActionDefinitionId, statusDef]]),
      rootEventId,
    );

    expect(result.removedCount).toBe(1);
    expect(result.units[0]!.appliedEffects).toHaveLength(0);
  });

  it("UT-R-EFF-02-014 (BUFF removal leaves 状態異常 debuffs untouched)", () => {
    const statusDef = statusDefinition("ACT_STUN");
    const target = unit("target-1");
    const stun = effect("effect-1", target.battleUnitId, statusDef.effectActionDefinitionId, {
      magnitude: 0,
      statusKind: "STUN",
      categories: ["STATUS", "DEBUFF"],
    });
    const withEffect = { ...target, appliedEffects: [stun] };
    const { recorder, rootEventId } = createRoot();

    const result = removeEffects(
      context(recorder, rootEventId),
      [withEffect],
      target.battleUnitId,
      { categories: ["BUFF"] },
      new Map([[statusDef.effectActionDefinitionId, statusDef]]),
      rootEventId,
    );

    expect(result.removedCount).toBe(0);
    expect(result.units[0]!.appliedEffects).toHaveLength(1);
  });

  it("UT-R-MEM-05-003 [R-MEM-05, R-EFF-02]: a Memory-granted (sourceSide only, dispellable:false) effect is skipped without using up maxRemovals, for both DEBUFF and BUFF removal", () => {
    const def = statModDefinition("ACT_STAT_MOD");
    const target = unit("target-1");
    const { sourceUnitId: _unused, ...unitGranted } = effect(
      "unused",
      target.battleUnitId,
      def.effectActionDefinitionId,
    );
    void _unused;
    for (const [category, magnitude] of [
      ["DEBUFF", -0.1],
      ["BUFF", 0.1],
    ] as const) {
      // メモリー由来の付与は戦闘開始時に付くため常に最も古い（付与順の先頭）。
      const memoryGranted: AppliedEffect = {
        ...unitGranted,
        effectInstanceId: createEffectInstanceId("memory"),
        sourceSide: "ENEMY",
        magnitude,
        categories: [category],
        appliedTurnNumber: 0,
        duration: { definition: { dispellable: false, linkedEffectGroupId: null } },
      };
      const skillGranted = [1, 2].map((n) =>
        effect(`skill-${n}`, target.battleUnitId, def.effectActionDefinitionId, {
          magnitude,
          categories: [category],
        }),
      );
      const { recorder, rootEventId } = createRoot();

      const result = removeEffects(
        context(recorder, rootEventId),
        [{ ...target, appliedEffects: [memoryGranted, ...skillGranted] }],
        target.battleUnitId,
        { categories: [category], maxRemovals: 1 },
        new Map([[def.effectActionDefinitionId, def]]),
        rootEventId,
      );

      expect(result.removedCount).toBe(1);
      expect(result.units[0]!.appliedEffects.map((e) => e.effectInstanceId)).toEqual([
        createEffectInstanceId("memory"),
        createEffectInstanceId("skill-2"),
      ]);
    }
  });

  it("UT-R-EFF-02-015 (R-EFF-01): a dispellable:false BUFF is not directly removed", () => {
    const buffDef = statModDefinition("ACT_ATK_UP");
    const target = unit("target-1");
    const permanent = effect("effect-1", target.battleUnitId, buffDef.effectActionDefinitionId, {
      magnitude: 0.2,
      duration: { definition: { dispellable: false, linkedEffectGroupId: null } },
    });
    const withEffect = { ...target, appliedEffects: [permanent] };
    const { recorder, rootEventId } = createRoot();

    const result = removeEffects(
      context(recorder, rootEventId),
      [withEffect],
      target.battleUnitId,
      { categories: ["BUFF"] },
      new Map([[buffDef.effectActionDefinitionId, buffDef]]),
      rootEventId,
    );

    expect(result.removedCount).toBe(0);
    expect(result.units[0]!.appliedEffects).toHaveLength(1);
    expect(recorder.getEvents().filter((ev) => ev.eventType === "EffectRemoved")).toHaveLength(0);
  });

  it("UT-R-EFF-02-016 [R-ACTN-02, R-EFF-02] (R-EFF-09): when a linked parent and child both match, the child is removed first (LINKED_GROUP_CASCADE) and the parent last (REMOVED)", () => {
    const buffDef = statModDefinition("ACT_ATK_UP");
    const target = unit("target-1");
    // Granted parent-first (appliedEffects order [parent, child]); both are BUFFs
    // and both match, but R-EFF-09 requires child-first cascade order.
    const parent = effect("parent", target.battleUnitId, buffDef.effectActionDefinitionId, {
      magnitude: 0.2,
      duration: {
        definition: {
          dispellable: true,
          linkedEffectGroupId: "G1",
          linkedEffectGroupRole: "PARENT",
        },
      },
    });
    const child = effect("child", target.battleUnitId, buffDef.effectActionDefinitionId, {
      magnitude: 0.3,
      duration: {
        definition: {
          dispellable: true,
          linkedEffectGroupId: "G1",
          linkedEffectGroupRole: "CHILD",
        },
      },
    });
    const withEffects = { ...target, appliedEffects: [parent, child] };
    const { recorder, rootEventId } = createRoot();

    const result = removeEffects(
      context(recorder, rootEventId),
      [withEffects],
      target.battleUnitId,
      { categories: ["BUFF"] },
      new Map([[buffDef.effectActionDefinitionId, buffDef]]),
      rootEventId,
    );

    expect(result.units[0]!.appliedEffects).toHaveLength(0);
    const removed = recorder
      .getEvents()
      .filter((ev) => ev.eventType === "EffectRemoved")
      .map((ev) => ev.payload as { effectInstanceId: string; reason: string; cascaded: boolean });
    expect(removed).toHaveLength(2);
    expect(removed[0]).toMatchObject({
      effectInstanceId: createEffectInstanceId("child"),
      reason: "LINKED_GROUP_CASCADE",
      cascaded: true,
    });
    expect(removed[1]).toMatchObject({
      effectInstanceId: createEffectInstanceId("parent"),
      reason: "REMOVED",
      cascaded: false,
    });
  });
  it("UT-R-EFF-09-017 (R-EFF-09 cross-type, M7-013): removing a PARENT AppliedEffect cascades to the MarkerState sharing its linkedEffectGroupId (MarkerRemoved / LINKED_GROUP_CASCADE)", () => {
    const buffDef = statModDefinition("ACT_ATK_UP");
    const target = unit("target-1");
    const parent = effect("parent", target.battleUnitId, buffDef.effectActionDefinitionId, {
      duration: {
        definition: {
          dispellable: true,
          linkedEffectGroupId: "G1",
          linkedEffectGroupRole: "PARENT",
        },
      },
    });
    const childMarker: MarkerState = {
      markerInstanceId: createMarkerInstanceId("marker-child"),
      markerId: createMarkerId("MARKER_CHILD"),
      sourceUnitId: target.battleUnitId,
      targetUnitId: target.battleUnitId,
      stackCount: 1,
      stackMax: null,
      decayingStackCount: 0,
      duration: {
        definition: {
          dispellable: true,
          linkedEffectGroupId: "G1",
          linkedEffectGroupRole: "CHILD",
        },
      },
    };
    const withBoth = {
      ...target,
      appliedEffects: [parent],
      markers: markerHoldingsOf([childMarker]),
    };
    const { recorder, rootEventId } = createRoot();

    const result = removeEffects(
      context(recorder, rootEventId),
      [withBoth],
      target.battleUnitId,
      { categories: ["BUFF"] },
      new Map([[buffDef.effectActionDefinitionId, buffDef]]),
      rootEventId,
    );

    expect(result.units[0]!.appliedEffects).toHaveLength(0);
    expect(result.units[0]!.markers.grants).toHaveLength(0);
    // R-EFF-02 #3「解除数」はcascade分を含めない — Markerも同様。
    expect(result.removedCount).toBe(1);
    const cascadeEvents = recorder
      .getEvents()
      .filter((ev) => ev.eventType === "MarkerRemoved" || ev.eventType === "EffectRemoved");
    expect(cascadeEvents.map((ev) => ev.eventType)).toEqual(["MarkerRemoved", "EffectRemoved"]);
    expect(cascadeEvents[0]!.payload).toMatchObject({
      markerInstanceId: childMarker.markerInstanceId,
      reason: "LINKED_GROUP_CASCADE",
      linkedEffectGroupId: "G1",
      cascaded: true,
    });
    expect(cascadeEvents[1]!.payload).toMatchObject({
      effectInstanceId: parent.effectInstanceId,
      reason: "REMOVED",
      cascaded: false,
    });
  });

  it("UT-R-EFF-09-027 (R-EFF-09 通知順序): removeEffectsSteps yields one step per removed member, so a caller without a callback (a PS resolving its own EffectSequence) can drive the same granularity", () => {
    // R-EFF-09「この規約は評価経路を問わない」: 同期callbackを渡せない呼び出し側
    // （進行中の連鎖の内側）は、ステップごとの`yield`から同じ粒度を
    // 得る。子を観測する時点で親がまだ残っていることが規約の要点。
    const buffDef = statModDefinition("ACT_ATK_UP");
    const target = unit("target-1");
    const parent = effect("parent", target.battleUnitId, buffDef.effectActionDefinitionId, {
      duration: {
        definition: {
          dispellable: true,
          linkedEffectGroupId: "G1",
          linkedEffectGroupRole: "PARENT",
        },
      },
    });
    const childMarker: MarkerState = {
      markerInstanceId: createMarkerInstanceId("marker-child"),
      markerId: createMarkerId("MARKER_CHILD"),
      sourceUnitId: target.battleUnitId,
      targetUnitId: target.battleUnitId,
      stackCount: 1,
      stackMax: null,
      decayingStackCount: 0,
      duration: {
        definition: {
          dispellable: true,
          linkedEffectGroupId: "G1",
          linkedEffectGroupRole: "CHILD",
        },
      },
    };
    const withBoth = {
      ...target,
      appliedEffects: [parent],
      markers: markerHoldingsOf([childMarker]),
    };
    const { recorder, rootEventId } = createRoot();

    const steps = removeEffectsSteps(
      context(recorder, rootEventId),
      [withBoth],
      target.battleUnitId,
      { categories: ["BUFF"] },
      new Map([[buffDef.effectActionDefinitionId, buffDef]]),
      rootEventId,
    );
    const observed: { eventTypes: string[]; parentPresent: boolean }[] = [];
    let step = steps.next();
    while (!step.done) {
      observed.push({
        eventTypes: step.value.events.map((event) => event.eventType),
        parentPresent: step.value.units.some((u) =>
          u.appliedEffects.some((e) => e.effectInstanceId === parent.effectInstanceId),
        ),
      });
      step = steps.next(step.value.units);
    }

    expect(observed.map((entry) => entry.eventTypes)).toEqual([
      ["MarkerRemoved"],
      ["EffectRemoved"],
      // 連動で消えたマーカーの合計は、すべての除去を終えてから渡す。
      ["MarkerReductionSettled"],
    ]);
    expect(observed.map((entry) => entry.parentPresent)).toEqual([true, false, false]);
    expect(step.value.removedCount).toBe(1);
  });

  it("UT-R-EFF-02-041 [R-EFF-02]: 解除待ちの間に同じインスタンスが選択条件から外れる別定義へ変わっても解除し、解除直前の定義を記録する", () => {
    // 毒の統合は、インスタンスIDを保ったまま定義と分類を差し替える。
    const buff = statModDefinition("ACT_ATK_UP");
    const replacement = statModDefinition("ACT_REPLACED");
    const owner = createBattleUnitId("target-1");
    const target = unit("target-1", [
      effect("first", owner, buff.effectActionDefinitionId),
      effect("second", owner, buff.effectActionDefinitionId),
    ]);
    const { recorder, rootEventId } = createRoot();
    const steps = removeEffectsSteps(
      context(recorder, rootEventId),
      [target],
      owner,
      { categories: ["BUFF"] },
      new Map([buff, replacement].map((action) => [action.effectActionDefinitionId, action])),
      rootEventId,
    );

    let step = steps.next();
    while (!step.done) {
      step = steps.next(
        step.value.units.map((holder) => ({
          ...holder,
          appliedEffects: holder.appliedEffects.map((held) => ({
            ...held,
            effectActionDefinitionId: replacement.effectActionDefinitionId,
            kindKey: effectKindKeyFromDefinitionId(replacement.effectActionDefinitionId),
            categories: ["DEBUFF"],
          })),
        })),
      );
    }

    expect(step.value.removedCount).toBe(2);
    expect(step.value.units[0]!.appliedEffects).toEqual([]);
    expect(
      recorder
        .getEvents()
        .flatMap((event) =>
          event.eventType === "EffectRemoved"
            ? [[event.payload.effectInstanceId, event.payload.effectActionDefinitionId]]
            : [],
        ),
    ).toEqual([
      ["first", "ACT_ATK_UP"],
      ["second", "ACT_REPLACED"],
    ]);
  });
});

describe("REMOVE_EFFECTSの記録の親と起点の選び方", () => {
  const definition = statModDefinition("ACT_ATK_UP");

  function linked(id: string, role: "PARENT" | "CHILD", dispellable = true) {
    return effect(id, createBattleUnitId("target-1"), definition.effectActionDefinitionId, {
      duration: {
        definition: { dispellable, linkedEffectGroupId: "G1", linkedEffectGroupRole: role },
      },
    });
  }

  function run(appliedEffects: readonly AppliedEffect[], maxRemovals?: number) {
    const { recorder, rootEventId } = createRoot();
    const steps = removeEffectsSteps(
      context(recorder, rootEventId),
      [unit("target-1", appliedEffects)],
      createBattleUnitId("target-1"),
      { categories: ["BUFF"], ...(maxRemovals !== undefined ? { maxRemovals } : {}) },
      new Map([[definition.effectActionDefinitionId, definition]]),
      rootEventId,
    );
    let step = steps.next();
    while (!step.done) {
      step = steps.next(step.value.units);
    }
    const removed = recorder
      .getEvents()
      .flatMap((event) => (event.eventType === "EffectRemoved" ? [event] : []));
    return {
      removedCount: step.value.removedCount,
      order: removed.map(({ payload }) => [payload.effectInstanceId, payload.reason]),
      parents: new Set(removed.map(({ parentEventId }) => parentEventId)),
      rootEventId,
    };
  }

  it("UT-R-EFF-02-038 [R-EFF-02, R-EFF-09]: 直接解除も連動解除も、直前の記録ではなく解除操作を親にする", () => {
    const result = run([
      linked("child", "CHILD", false),
      linked("parent", "PARENT"),
      effect("other", createBattleUnitId("target-1"), definition.effectActionDefinitionId),
    ]);

    expect(result.order).toEqual([
      ["child", "LINKED_GROUP_CASCADE"],
      ["other", "REMOVED"],
      ["parent", "REMOVED"],
    ]);
    expect(result.parents).toEqual(new Set([result.rootEventId]));
  });

  it("UT-R-EFF-02-039 [R-EFF-02, R-EFF-09]: 親も選ばれた子は解除数に数えたうえで連動として扱い、親が上限で外れた子は直接解除する", () => {
    const both = run([linked("child", "CHILD"), linked("parent", "PARENT")]);
    expect(both.removedCount).toBe(2);
    expect(both.order).toEqual([
      ["child", "LINKED_GROUP_CASCADE"],
      ["parent", "REMOVED"],
    ]);

    const childOnly = run([linked("child", "CHILD"), linked("parent", "PARENT")], 1);
    expect(childOnly.removedCount).toBe(1);
    expect(childOnly.order).toEqual([["child", "REMOVED"]]);
  });
});

describe("removeEffects damageModDirections (R-EFF-02, Issue #975)", () => {
  function damageModDefinition(
    id: string,
    direction: "OUTGOING" | "INCOMING",
    value: number,
    consumption?: { kind: string; maxCount: number },
  ): EffectActionDefinition {
    return createEffectActionDefinition(
      {
        effectActionDefinitionId: id,
        kind: "APPLY_DAMAGE_MOD",
        payload: {
          direction,
          formula: { kind: "CONSTANT", value },
          stacking: { mode: "STACKABLE" },
          duration: {
            timeLimit: { unit: "BATTLE", count: 1 },
            ...(consumption !== undefined ? { consumption } : {}),
          },
        },
      },
      "effectAction",
    );
  }

  const outgoingUp = damageModDefinition("ACT_OUT_UP", "OUTGOING", 0.2);
  const outgoingNext = damageModDefinition("ACT_OUT_NEXT", "OUTGOING", 0.3, {
    kind: "NEXT_OUTGOING_ATTACK",
    maxCount: 1,
  });
  const incomingDown = damageModDefinition("ACT_IN_DOWN", "INCOMING", -0.2);
  const incomingUp = damageModDefinition("ACT_IN_UP", "INCOMING", 0.15);
  const outgoingDown = damageModDefinition("ACT_OUT_DOWN", "OUTGOING", -0.1);
  const atkUp = statModDefinition("ACT_ATK_UP");
  const definitions = new Map(
    [outgoingUp, outgoingNext, incomingDown, incomingUp, outgoingDown, atkUp].map(
      (definition) => [definition.effectActionDefinitionId, definition] as const,
    ),
  );

  function damageMod(
    direction: "OUTGOING" | "INCOMING",
    polarity: "BUFF" | "DEBUFF",
    magnitude: number,
  ): Partial<AppliedEffect> {
    return {
      magnitude,
      categories: ["DAMAGE_MOD", polarity],
      damageModifier: { direction, damageType: null },
    };
  }

  it("UT-R-EFF-02-032: BUFF narrowed to OUTGOING removes only damage-dealt buffs and keeps incoming-damage buffs, stat buffs, damage-dealt debuffs and non-dispellable buffs", () => {
    const target = unit("target-1");
    const id = target.battleUnitId;
    const withEffects = {
      ...target,
      appliedEffects: [
        effect(
          "out-up",
          id,
          outgoingUp.effectActionDefinitionId,
          damageMod("OUTGOING", "BUFF", 0.2),
        ),
        effect(
          "in-down",
          id,
          incomingDown.effectActionDefinitionId,
          damageMod("INCOMING", "BUFF", -0.2),
        ),
        effect("atk-up", id, atkUp.effectActionDefinitionId, { magnitude: 0.1 }),
        effect(
          "out-down",
          id,
          outgoingDown.effectActionDefinitionId,
          damageMod("OUTGOING", "DEBUFF", -0.1),
        ),
        effect("out-locked", id, outgoingUp.effectActionDefinitionId, {
          ...damageMod("OUTGOING", "BUFF", 0.15),
          duration: { definition: { dispellable: false, linkedEffectGroupId: null } },
        }),
      ],
    };
    const { recorder, rootEventId } = createRoot();

    const result = removeEffects(
      context(recorder, rootEventId),
      [withEffects],
      id,
      { categories: ["BUFF"], damageModDirections: ["OUTGOING"] },
      definitions,
      rootEventId,
    );

    expect(result.removedCount).toBe(1);
    expect(result.units[0]!.appliedEffects.map((e) => e.effectInstanceId)).toEqual([
      createEffectInstanceId("in-down"),
      createEffectInstanceId("atk-up"),
      createEffectInstanceId("out-down"),
      createEffectInstanceId("out-locked"),
    ]);
  });

  it("UT-R-EFF-02-033: a consumable (NEXT_OUTGOING_ATTACK) damage-dealt buff is also removed", () => {
    const target = unit("target-1");
    const withEffects = {
      ...target,
      appliedEffects: [
        effect(
          "out-next",
          target.battleUnitId,
          outgoingNext.effectActionDefinitionId,
          damageMod("OUTGOING", "BUFF", 0.3),
        ),
      ],
    };
    const { recorder, rootEventId } = createRoot();

    const result = removeEffects(
      context(recorder, rootEventId),
      [withEffects],
      target.battleUnitId,
      { categories: ["BUFF"], damageModDirections: ["OUTGOING"] },
      definitions,
      rootEventId,
    );

    expect(result.removedCount).toBe(1);
    expect(result.units[0]!.appliedEffects).toHaveLength(0);
  });

  it("UT-R-EFF-02-034: maxRemovals counts only the narrowed matches (an older stat buff does not use up the limit)", () => {
    const target = unit("target-1");
    const id = target.battleUnitId;
    const withEffects = {
      ...target,
      appliedEffects: [
        effect("atk-up", id, atkUp.effectActionDefinitionId, { magnitude: 0.1 }),
        effect(
          "out-up-1",
          id,
          outgoingUp.effectActionDefinitionId,
          damageMod("OUTGOING", "BUFF", 0.2),
        ),
        effect(
          "out-up-2",
          id,
          outgoingUp.effectActionDefinitionId,
          damageMod("OUTGOING", "BUFF", 0.2),
        ),
      ],
    };
    const { recorder, rootEventId } = createRoot();

    const result = removeEffects(
      context(recorder, rootEventId),
      [withEffects],
      id,
      { categories: ["BUFF"], damageModDirections: ["OUTGOING"], maxRemovals: 1 },
      definitions,
      rootEventId,
    );

    expect(result.removedCount).toBe(1);
    expect(result.units[0]!.appliedEffects.map((e) => e.effectInstanceId)).toEqual([
      createEffectInstanceId("atk-up"),
      createEffectInstanceId("out-up-2"),
    ]);
  });

  it("UT-R-EFF-02-035: DEBUFF narrowed to INCOMING removes only incoming-damage debuffs", () => {
    const target = unit("target-1");
    const id = target.battleUnitId;
    const withEffects = {
      ...target,
      appliedEffects: [
        effect(
          "in-up",
          id,
          incomingUp.effectActionDefinitionId,
          damageMod("INCOMING", "DEBUFF", 0.15),
        ),
        effect(
          "out-down",
          id,
          outgoingDown.effectActionDefinitionId,
          damageMod("OUTGOING", "DEBUFF", -0.1),
        ),
        effect("atk-down", id, atkUp.effectActionDefinitionId, {
          magnitude: -0.1,
          categories: ["DEBUFF"],
        }),
      ],
    };
    const { recorder, rootEventId } = createRoot();

    const result = removeEffects(
      context(recorder, rootEventId),
      [withEffects],
      id,
      { categories: ["DEBUFF"], damageModDirections: ["INCOMING"] },
      definitions,
      rootEventId,
    );

    expect(result.removedCount).toBe(1);
    expect(result.units[0]!.appliedEffects.map((e) => e.effectInstanceId)).toEqual([
      createEffectInstanceId("out-down"),
      createEffectInstanceId("atk-down"),
    ]);
  });
});
