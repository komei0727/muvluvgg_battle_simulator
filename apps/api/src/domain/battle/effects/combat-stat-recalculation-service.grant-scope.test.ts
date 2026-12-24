import { describe, expect, it } from "vitest";
import {
  computeCombatStats,
  evaluateCombatStats,
  recalculateCombatStats,
  type RecalculateContext,
} from "./combat-stat-recalculation-service.js";
import { grantEffect, type GrantEffectContext } from "./effect-grant-service.js";
import type { AppliedEffect } from "../model/applied-effect.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import { ExerciseRuntime } from "../model/exercise-runtime.js";
import type { FormationPosition } from "../model/formation-input.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import type { CombatStats } from "../model/starting-combat-stats.js";
import { EventRecorder } from "../events/event-recorder.js";
import {
  createEffectActionDefinitionId,
  createEffectKindKey,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { StatKind } from "../../catalog/definitions/catalog-enums.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import { createEffectInstanceId } from "../../shared/event-ids.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import type { Side } from "../../shared/side.js";
import { Mulberry32RandomSource } from "../../../infrastructure/random/seeded-random-source.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";

const BASE: CombatStats = {
  maximumHp: 1000.6,
  attack: 100.3,
  defense: 50.7,
  criticalRate: 0.1,
  actionSpeed: 10.9,
  criticalDamageBonus: 0.5,
  affinityBonus: 0.25,
  subAffinityBonus: 0.15,
};

const DURATION = { dispellable: true, linkedEffectGroupId: null } as const;
const FORMULA = { kind: "CONSTANT", value: 0 } as const;

type Stacking = "STACKABLE" | "NON_STACKABLE";

function definition(
  id: string,
  body: Pick<EffectActionDefinition, "kind" | "payload">,
  kindKey?: string,
): EffectActionDefinition {
  return {
    effectActionDefinitionId: createEffectActionDefinitionId(`ACT_${id}`),
    metadata: { tags: [] },
    ...(kindKey !== undefined ? { kindKey: createEffectKindKey(`KIND_${kindKey}`) } : {}),
    ...body,
  } as EffectActionDefinition;
}

function statMod(
  id: string,
  stat: StatKind,
  valueType: "RATIO" | "FIXED",
  mode: Stacking,
  kindKey?: string,
): EffectActionDefinition {
  return definition(
    id,
    {
      kind: "APPLY_STAT_MOD",
      payload: {
        stat,
        valueType,
        formula: FORMULA,
        stacking: { mode, max: null },
        duration: DURATION,
      },
    },
    kindKey,
  );
}

function capacityMod(
  id: string,
  resource: "HP" | "AP" | "PP" | "EX_GAUGE",
  operation: "ADD" | "SET",
): EffectActionDefinition {
  return definition(id, {
    kind: "MODIFY_RESOURCE_CAPACITY",
    payload: { resource, operation, formula: FORMULA, duration: DURATION },
  });
}

function damageMod(id: string, mode: Stacking): EffectActionDefinition {
  return definition(id, {
    kind: "APPLY_DAMAGE_MOD",
    payload: {
      direction: "OUTGOING",
      formula: FORMULA,
      stacking: { mode, max: null },
      duration: DURATION,
    },
  } as never);
}

const ATTACK_RATIO = statMod("ATTACK_RATIO", "ATTACK", "RATIO", "STACKABLE");
const ATTACK_FIXED = statMod("ATTACK_FIXED", "ATTACK", "FIXED", "STACKABLE");
const ATTACK_UNIQUE_A = statMod(
  "ATTACK_UNIQUE_A",
  "ATTACK",
  "RATIO",
  "NON_STACKABLE",
  "ATTACK_UNIQUE",
);
const ATTACK_UNIQUE_B = statMod(
  "ATTACK_UNIQUE_B",
  "ATTACK",
  "RATIO",
  "NON_STACKABLE",
  "ATTACK_UNIQUE",
);
const DEFENSE_UNIQUE = statMod("DEFENSE_UNIQUE", "DEFENSE", "RATIO", "NON_STACKABLE");
const MAX_HP_RATIO = statMod("MAX_HP_RATIO", "MAXIMUM_HP", "RATIO", "STACKABLE");
const SPEED_FIXED = statMod("SPEED_FIXED", "ACTION_SPEED", "FIXED", "NON_STACKABLE");
const MAX_AP_ADD = capacityMod("MAX_AP_ADD", "AP", "ADD");
const MAX_HP_ADD = capacityMod("MAX_HP_ADD", "HP", "ADD");
const DAMAGE_UNIQUE = damageMod("DAMAGE_UNIQUE", "NON_STACKABLE");

const DEFINITIONS: readonly EffectActionDefinition[] = [
  ATTACK_RATIO,
  ATTACK_FIXED,
  ATTACK_UNIQUE_A,
  ATTACK_UNIQUE_B,
  DEFENSE_UNIQUE,
  MAX_HP_RATIO,
  SPEED_FIXED,
  MAX_AP_ADD,
  MAX_HP_ADD,
  DAMAGE_UNIQUE,
  statMod("DEFENSE_FIXED", "DEFENSE", "FIXED", "STACKABLE"),
  statMod("MAX_HP_UNIQUE", "MAXIMUM_HP", "RATIO", "NON_STACKABLE"),
  statMod("SPEED_RATIO", "ACTION_SPEED", "RATIO", "STACKABLE"),
  statMod("CRITICAL_RATE", "CRITICAL_RATE", "FIXED", "STACKABLE"),
  statMod("CRITICAL_DAMAGE", "CRITICAL_DAMAGE_BONUS", "FIXED", "NON_STACKABLE"),
  statMod("AFFINITY", "AFFINITY_BONUS", "FIXED", "STACKABLE"),
  capacityMod("MAX_AP_SET", "AP", "SET"),
  capacityMod("MAX_PP_ADD", "PP", "ADD"),
  capacityMod("MAX_EX_ADD", "EX_GAUGE", "ADD"),
  damageMod("DAMAGE_STACK", "STACKABLE"),
];
const EFFECT_ACTIONS = new Map(DEFINITIONS.map((one) => [one.effectActionDefinitionId, one]));

const TARGET_ID = createBattleUnitId("BU_1");

function unit(overrides: Partial<BattleUnit> = {}, side: Side = "ALLY"): BattleUnit {
  const position: FormationPosition = { column: "LEFT", row: "FRONT" };
  const member: BattlePartyMember = {
    enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
    battleUnitId: TARGET_ID,
    unitDefinitionId: createUnitDefinitionId("UNIT_A"),
    attribute: "AGGRESSIVE",
    position,
    globalCoordinate: toGlobalCoordinate(side, position),
    combatStats: BASE,
  };
  const base = createBattleUnit(member, side, {
    maximumAp: 3,
    maximumPp: 3,
    maximumExtraGauge: 10,
  });
  return { ...base, ...overrides };
}

/** 同じ操作を、付与1件の変更情報を渡す経路と渡さない経路（全計算）で並べて進める。 */
class Board {
  readonly recorder = new EventRecorder(createBattleId("B_1"));
  units: readonly BattleUnit[];
  readonly context: RecalculateContext & GrantEffectContext;
  private readonly narrowed: boolean;

  constructor(initial: BattleUnit, narrowed: boolean, exercise?: ExerciseRuntime) {
    this.narrowed = narrowed;
    this.units = [initial];
    const resolutionScopeId = this.recorder.nextResolutionScopeId();
    const root = this.recorder.record({
      eventType: "TurnStarted",
      category: "FACT",
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId,
      payload: { turnNumber: 1 },
    });
    this.context = {
      recorder: this.recorder,
      turnNumber: 1,
      cycleNumber: 0,
      resolutionScopeId,
      rootEventId: root.eventId,
      exercise,
      resolveBreak: undefined,
    };
  }

  get target(): BattleUnit {
    return this.units[0]!;
  }

  grant(granted: EffectActionDefinition, magnitude: number): AppliedEffect {
    const payload = granted.payload as { readonly stacking?: { readonly mode: Stacking } };
    const before = this.units;
    const result = grantEffect(
      this.context,
      before,
      {
        definition: granted,
        sourceUnitId: TARGET_ID,
        targetUnitId: TARGET_ID,
        duplicate: payload.stacking?.mode !== "NON_STACKABLE",
        magnitude,
        durationDefinition: DURATION,
      },
      this.context.rootEventId,
    );
    this.units = recalculateCombatStats(
      this.context,
      before,
      result.units,
      TARGET_ID,
      EFFECT_ACTIONS,
      result.lastEventId,
      "EFFECT_APPLIED",
      this.narrowed ? result.grant : undefined,
    ).units;
    return result.appliedEffect;
  }

  remove(index: number): void {
    const before = this.units;
    const units = before.map((one) => ({
      ...one,
      appliedEffects: one.appliedEffects.filter((_, position) => position !== index),
    }));
    this.units = recalculateCombatStats(
      this.context,
      before,
      units,
      TARGET_ID,
      EFFECT_ACTIONS,
      this.context.rootEventId,
      "EFFECT_REMOVED",
    ).units;
  }

  events(eventType: string) {
    return this.recorder.getEvents().filter((event) => event.eventType === eventType);
  }
}

function magnitudeFor(granted: EffectActionDefinition, roll: number): number {
  if (granted.kind === "MODIFY_RESOURCE_CAPACITY") {
    if (granted.payload.resource === "HP") {
      return Math.trunc(roll * 300) - 50;
    }
    return granted.payload.operation === "SET" ? Math.trunc(roll * 5) : Math.trunc(roll * 5) - 2;
  }
  if (granted.kind === "APPLY_STAT_MOD") {
    // 同じ強さの候補（符号違いを含む）が出やすいよう、段階を粗く区切る。
    const step = Math.trunc(roll * 7) - 3;
    if (granted.payload.stat === "MAXIMUM_HP") {
      return step * 0.03;
    }
    return granted.payload.valueType === "RATIO" ? step * 0.1 : step * 0.7;
  }
  return Math.trunc(roll * 7) * 0.1 - 0.3;
}

/**
 * R-EFF-07: 失効を待つ効果を一時的に除いた能力値は、実際に除去した後の再計算と一致し、
 * 元のユニットを変えない。
 */
function expectSameWithoutEachEffect(
  holder: BattleUnit,
  exercise: ExerciseRuntime | undefined,
): void {
  const snapshot = structuredClone(holder.combatStats);
  for (const suspended of holder.appliedEffects) {
    const view = {
      ...holder,
      appliedEffects: holder.appliedEffects.filter((effect) => effect !== suspended),
    };
    expect(evaluateCombatStats(view, EFFECT_ACTIONS, exercise)).toEqual(
      computeCombatStats(view, EFFECT_ACTIONS, exercise).combatStats,
    );
  }
  expect(holder.combatStats).toEqual(snapshot);
}

describe("付与1件の再計算と全計算の照合", () => {
  it.each(["ALLY", "ENEMY"] as const)(
    "UT-R-STA-04-026: random grants and removals on an %s produce the same units, adopted ids, deltas and event order as recomputing everything",
    (side) => {
      const random = new Mulberry32RandomSource(side === "ALLY" ? 1041 : 2041);
      const seen = new Set<string>();
      for (let round = 0; round < 60; round++) {
        // 敵はブレイク強化後の基準値を持つ演習の敵とし、割合補正の基準が基準値と違う状態にする。
        const enhanced = { ...BASE, attack: BASE.attack * 1.3, maximumHp: BASE.maximumHp * 1.3 };
        const initial =
          side === "ALLY"
            ? unit({ currentAp: 3, currentPp: 2 })
            : unit({ baseCombatStats: enhanced, combatStats: enhanced }, side);
        const exercise =
          side === "ENEMY" ? new ExerciseRuntime(initial.battleUnitId, BASE) : undefined;
        const narrowed = new Board(initial, true, exercise);
        const full = new Board(initial, false, exercise);
        for (let step = 0; step < 12; step++) {
          const held = full.target.appliedEffects.length;
          if (held > 2 && random.next() < 0.25) {
            const index = Math.trunc(random.next() * held);
            narrowed.remove(index);
            full.remove(index);
          } else {
            const granted = DEFINITIONS[Math.trunc(random.next() * DEFINITIONS.length)]!;
            const magnitude = magnitudeFor(granted, random.next());
            narrowed.grant(granted, magnitude);
            full.grant(granted, magnitude);
          }
          expect(narrowed.units).toEqual(full.units);
          expect(narrowed.recorder.getEvents()).toEqual(full.recorder.getEvents());
          expectSameWithoutEachEffect(full.target, exercise);
        }
        for (const event of full.recorder.getEvents()) {
          seen.add(event.eventType);
        }
      }
      expect([...seen]).toEqual(
        expect.arrayContaining([
          "EffectiveEffectChanged",
          "CombatStatChanged",
          "ResourceCapacityChanged",
          "ResourceChanged",
        ]),
      );
    },
  );

  it("UT-R-EFF-05-028: a stronger, a weaker and an equal non-stackable grant record the adoption once, and the next one is promoted when the adopted one is removed", () => {
    const board = new Board(unit(), true);

    const first = board.grant(ATTACK_UNIQUE_A, 0.1);
    const strong = board.grant(ATTACK_UNIQUE_B, 0.3);
    board.grant(ATTACK_UNIQUE_A, 0.2);
    const equal = board.grant(ATTACK_UNIQUE_A, 0.3);

    expect(board.events("EffectiveEffectChanged").map(({ payload }) => payload)).toEqual([
      expect.objectContaining({ after: first.effectInstanceId }),
      expect.objectContaining({ before: first.effectInstanceId, after: strong.effectInstanceId }),
    ]);
    expect(
      board
        .events("EffectApplied")
        .map(({ stateDelta }) => Object.values(stateDelta!.units![TARGET_ID]!.effects!)[0]!.after),
    ).toEqual([
      expect.objectContaining({ isEffective: true }),
      expect.objectContaining({ isEffective: true }),
      expect.objectContaining({ isEffective: false }),
      expect.objectContaining({ isEffective: false }),
    ]);
    expect(board.events("CombatStatChanged")).toHaveLength(2);

    // 同じ強さの補正が繰り上がると、能力値は変わらず採用IDだけが変わる。
    board.remove(1);
    expect(board.events("CombatStatChanged")).toHaveLength(2);
    expect(board.events("EffectiveEffectChanged").at(-1)!.payload).toMatchObject({
      before: strong.effectInstanceId,
      after: equal.effectInstanceId,
    });
  });

  it("UT-R-EFF-05-029: a stackable grant is effective without changing the adopted non-stackable effect", () => {
    const board = new Board(unit(), true);
    board.grant(ATTACK_UNIQUE_A, 0.3);
    board.grant(ATTACK_RATIO, 0.2);

    expect(board.events("EffectiveEffectChanged")).toHaveLength(1);
    expect(board.events("EffectApplied").at(-1)!.stateDelta!.units![TARGET_ID]!.effects).toEqual({
      [board.target.appliedEffects[1]!.effectInstanceId]: {
        before: undefined,
        after: expect.objectContaining({ isEffective: true }) as unknown,
      },
    });
    expect(board.target.combatStats.attack).toBeCloseTo(BASE.attack * 1.5);
  });

  it("UT-R-STA-04-027: a grant whose units are no longer the ones being recalculated falls back to comparing and recomputing everything", () => {
    const board = new Board(unit(), true);
    const before = board.units;
    const context = board.context;
    const { grant, units, lastEventId } = grantEffect(
      context,
      before,
      {
        definition: ATTACK_RATIO,
        sourceUnitId: TARGET_ID,
        targetUnitId: TARGET_ID,
        duplicate: true,
        magnitude: 0.2,
        durationDefinition: DURATION,
      },
      context.rootEventId,
    );
    // 付与の後に別の処理が防御力の補正を足した盤面。付与1件としては扱えない。
    const other: AppliedEffect = {
      ...units[0]!.appliedEffects[0]!,
      effectInstanceId: createEffectInstanceId("OTHER"),
      effectActionDefinitionId: DEFENSE_UNIQUE.effectActionDefinitionId,
      kindKey: createEffectKindKey("KIND_DEFENSE_UNIQUE"),
      duplicate: false,
    };
    const changed = units.map((one) => ({
      ...one,
      appliedEffects: [...one.appliedEffects, other],
    }));

    const result = recalculateCombatStats(
      context,
      before,
      changed,
      TARGET_ID,
      EFFECT_ACTIONS,
      lastEventId,
      "EFFECT_APPLIED",
      grant,
    );

    expect(result.units[0]!.combatStats).toEqual(
      computeCombatStats(changed[0]!, EFFECT_ACTIONS, undefined).combatStats,
    );
    expect(result.units[0]!.combatStats.defense).toBeCloseTo(BASE.defense * 1.2);
    expect(board.events("EffectiveEffectChanged")).toHaveLength(1);
  });

  describe("計算する範囲", () => {
    const STALE_STATS = Object.fromEntries(
      Object.entries(BASE).map(([field, value]) => [field, value - 0.05]),
    ) as unknown as CombatStats;

    /**
     * 全項目を基準値とずらした盤面で付与し、基準値から計算し直された項目を返す。実際の
     * 戦闘では起きない状態だが、どの項目を計算したかを結果だけから見分けられる。
     */
    function recomputedFields(granted: EffectActionDefinition | undefined, held = 0.3): string[] {
      const seed = new Board(unit(), false);
      seed.grant(ATTACK_UNIQUE_A, held);
      const stale: BattleUnit = {
        ...seed.target,
        // 新しい盤面では採番が最初に戻るため、保持中の効果のIDを付与分と重ならないようにする。
        appliedEffects: seed.target.appliedEffects.map((effect) => ({
          ...effect,
          effectInstanceId: createEffectInstanceId("HELD"),
        })),
        combatStats: STALE_STATS,
        currentHp: 500,
        maximumAp: 2,
        maximumPp: 2,
        maximumExtraGauge: 9,
      };
      const board = new Board(stale, true);
      if (granted === undefined) {
        // 強い補正の除去。範囲の分からない変更として全てを計算する。
        board.remove(0);
      } else {
        board.grant(granted, 0.1);
      }
      const after = board.target;
      return [
        ...Object.keys(BASE).filter(
          (field) =>
            after.combatStats[field as keyof CombatStats] !==
            STALE_STATS[field as keyof CombatStats],
        ),
        ...(["maximumAp", "maximumPp", "maximumExtraGauge"] as const).filter(
          (field) => after[field] !== stale[field],
        ),
      ];
    }
    const ALL_STATS = Object.keys(BASE);
    const ALL_CAPACITIES = ["maximumAp", "maximumPp", "maximumExtraGauge"];

    it.each([
      { label: "a stackable attack modifier", granted: ATTACK_RATIO, stats: ["attack"] },
      { label: "a fixed attack modifier", granted: ATTACK_FIXED, stats: ["attack"] },
      { label: "a maximum HP modifier", granted: MAX_HP_RATIO, stats: ["maximumHp"] },
      { label: "an action speed modifier", granted: SPEED_FIXED, stats: ["actionSpeed"] },
      {
        label: "an adopted non-stackable modifier",
        granted: ATTACK_UNIQUE_B,
        held: 0,
        stats: ["attack"],
      },
      {
        label: "a non-stackable modifier that is not adopted",
        granted: ATTACK_UNIQUE_B,
        stats: [],
      },
      { label: "a damage modifier", granted: DAMAGE_UNIQUE, stats: [] },
      { label: "a gauge capacity modifier", granted: MAX_AP_ADD, stats: [] },
      { label: "an HP capacity modifier", granted: MAX_HP_ADD, stats: ALL_STATS },
      { label: "a removal", granted: undefined, stats: ALL_STATS },
    ])("UT-R-STA-04-028: $label recomputes the combat stats $stats", ({ granted, held, stats }) => {
      expect(recomputedFields(granted, held).filter((field) => ALL_STATS.includes(field))).toEqual(
        stats,
      );
    });

    it.each([
      { label: "an attack modifier", granted: ATTACK_RATIO, capacities: [] },
      { label: "a maximum HP modifier", granted: MAX_HP_RATIO, capacities: [] },
      {
        label: "a non-stackable modifier that is not adopted",
        granted: ATTACK_UNIQUE_B,
        capacities: [],
      },
      { label: "a damage modifier", granted: DAMAGE_UNIQUE, capacities: [] },
      { label: "an AP capacity modifier", granted: MAX_AP_ADD, capacities: ["maximumAp"] },
      { label: "an HP capacity modifier", granted: MAX_HP_ADD, capacities: ALL_CAPACITIES },
      { label: "a removal", granted: undefined, capacities: ALL_CAPACITIES },
    ])(
      "UT-R-ACTN-03-026: $label recomputes the gauge capacities $capacities",
      ({ granted, capacities }) => {
        expect(recomputedFields(granted).filter((field) => ALL_CAPACITIES.includes(field))).toEqual(
          capacities,
        );
      },
    );
  });
});
