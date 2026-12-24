import { markerHoldingsOf } from "../model/marker-holdings.js";
import { describe, expect, it } from "vitest";
import {
  damageResultsFor,
  evaluateFormula,
  recordDamageResult,
  recordHitPointConsumed,
  type DamageResultRegistry,
  type FormulaEvaluationContext,
} from "./formula-evaluator.js";
import {
  createFormulaDefinition,
  type FormulaDefinition,
} from "../../catalog/definitions/formula-definition.js";
import { DomainValidationError } from "../../shared/errors.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import { ExerciseRuntime } from "../model/exercise-runtime.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import { createBattleUnitId } from "../../shared/ids.js";
import { createMarkerInstanceId, createSkillUseId } from "../../shared/event-ids.js";
import {
  createMarkerId,
  createTargetBindingId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import { createHitPoint } from "../model/resource-gauge.js";
import type { Side } from "../../shared/side.js";
import type { MarkerState } from "../model/marker-state.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";

function unitAt(id: string, side: Side, overrides: Partial<BattleUnit> = {}): BattleUnit {
  const position = { row: "FRONT" as const, column: "LEFT" as const };
  const member: BattlePartyMember = {
    enhancedBaseStats: UNUSED_ENHANCED_BASE_STATS,
    battleUnitId: createBattleUnitId(id),
    unitDefinitionId: createUnitDefinitionId("UNIT_A"),
    attribute: "AGGRESSIVE",
    position,
    globalCoordinate: toGlobalCoordinate(side, position),
    combatStats: {
      maximumHp: 100,
      attack: 50,
      defense: 20,
      criticalRate: 0.1,
      actionSpeed: 10,
      criticalDamageBonus: 0.5,
      affinityBonus: 0.25,
      subAffinityBonus: 0.15,
    },
  };
  return {
    ...createBattleUnit(member, side, { maximumAp: 3, maximumPp: 3, maximumExtraGauge: 100 }),
    ...overrides,
  };
}

function withCurrentHp(unit: BattleUnit, currentHp: number): BattleUnit {
  return { ...unit, currentHp: createHitPoint(currentHp, unit.combatStats.maximumHp) };
}

function marker(unit: BattleUnit, markerIdValue: string, stackCount: number): MarkerState {
  return {
    markerInstanceId: createMarkerInstanceId("MARKER_INSTANCE_1"),
    markerId: createMarkerId(markerIdValue),
    sourceUnitId: unit.battleUnitId,
    targetUnitId: unit.battleUnitId,
    stackCount,
    stackMax: null,
    decayingStackCount: 0,
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
  };
}

function context(overrides: Partial<FormulaEvaluationContext> = {}): FormulaEvaluationContext {
  const skillSource = unitAt("U_SOURCE", "ALLY");
  const target = unitAt("U_TARGET", "ENEMY");
  return {
    skillSource,
    target,
    allUnits: [skillSource, target],
    ...overrides,
  };
}

describe("evaluateFormula", () => {
  it("UT-R-NUM-04-001: CONSTANT returns its value unchanged", () => {
    const formula: FormulaDefinition = { kind: "CONSTANT", value: 0.42 };
    expect(evaluateFormula(formula, context())).toBe(0.42);
  });

  it("UT-R-NUM-04-002: SKILL_POWER returns its power unchanged", () => {
    const formula: FormulaDefinition = { kind: "SKILL_POWER", power: 1.75 };
    expect(evaluateFormula(formula, context())).toBe(1.75);
  });

  it("UT-R-NUM-04-003: STAT_RATIO resolves SKILL_SOURCE and multiplies the stat by ratio", () => {
    const formula: FormulaDefinition = {
      kind: "STAT_RATIO",
      source: { kind: "SKILL_SOURCE" },
      stat: "ATTACK",
      ratio: 1.5,
    };
    // skillSource.combatStats.attack = 50
    expect(evaluateFormula(formula, context())).toBe(75);
  });

  it("UT-R-NUM-04-004: STAT_RATIO resolves TARGET to the current action target", () => {
    const formula: FormulaDefinition = {
      kind: "STAT_RATIO",
      source: { kind: "TARGET" },
      stat: "DEFENSE",
      ratio: 2,
    };
    // target.combatStats.defense = 20
    expect(evaluateFormula(formula, context())).toBe(40);
  });

  it("UT-R-NUM-04-005: MAX_HP_RATIO multiplies maximum HP by ratio", () => {
    const formula: FormulaDefinition = {
      kind: "MAX_HP_RATIO",
      source: { kind: "TARGET" },
      ratio: 0.3,
    };
    expect(evaluateFormula(formula, context())).toBeCloseTo(30);
  });

  it("UT-R-NUM-04-043 [R-TEX-04]: STAT_RATIO on a break-enhanced exercise enemy scales the Break0 original base, not the current combatStats", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("U_TARGET"), {
      maximumHp: 1000,
      attack: 100,
      defense: 80,
      criticalRate: 0.1,
      actionSpeed: 10,
      criticalDamageBonus: 0.5,
      affinityBonus: 0.25,
      subAffinityBonus: 0.15,
    });
    // ブレイク強化後を模した現在値: 攻撃力100→150。
    const brokenEnemy = unitAt("U_TARGET", "ENEMY", {
      combatStats: { ...unitAt("U_TARGET", "ENEMY").combatStats, attack: 150 },
    });
    const formula: FormulaDefinition = {
      kind: "STAT_RATIO",
      source: { kind: "TARGET" },
      stat: "ATTACK",
      ratio: 0.5,
    };
    const ctx = context({ target: brokenEnemy, exercise });
    // 原基準値(100) × 0.5 = 50。現在値(150)の50%である75ではない。
    expect(evaluateFormula(formula, ctx)).toBe(50);
  });

  it("UT-R-NUM-04-044 [R-TEX-04]: MAX_HP_RATIO on a break-enhanced exercise enemy scales the Break0 original base, not the current combatStats", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("U_TARGET"), {
      maximumHp: 1000,
      attack: 100,
      defense: 80,
      criticalRate: 0.1,
      actionSpeed: 10,
      criticalDamageBonus: 0.5,
      affinityBonus: 0.25,
      subAffinityBonus: 0.15,
    });
    // ブレイク強化後を模した現在値: 最大HP1000→1500。
    const brokenEnemy = unitAt("U_TARGET", "ENEMY", {
      combatStats: { ...unitAt("U_TARGET", "ENEMY").combatStats, maximumHp: 1500 },
    });
    const formula: FormulaDefinition = {
      kind: "MAX_HP_RATIO",
      source: { kind: "TARGET" },
      ratio: 0.025,
    };
    const ctx = context({ target: brokenEnemy, exercise });
    // 原基準値(1000) × 0.025 = 25。現在値(1500)基準の37.5ではない。
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(25);
  });

  it("UT-R-NUM-04-045: without an exercise context an exercise-shaped enemy falls back to the current combatStats (pre-existing NORMAL-mode formula)", () => {
    const brokenEnemy = unitAt("U_TARGET", "ENEMY", {
      combatStats: { ...unitAt("U_TARGET", "ENEMY").combatStats, maximumHp: 1500 },
    });
    const formula: FormulaDefinition = {
      kind: "MAX_HP_RATIO",
      source: { kind: "TARGET" },
      ratio: 0.025,
    };
    // exercise未指定なら従来どおり: 1500 × 0.025 = 37.5。
    expect(evaluateFormula(formula, context({ target: brokenEnemy }))).toBeCloseTo(37.5);
  });

  it("UT-R-NUM-04-046: an ALLY source ignores the exercise's original base even when exercise is passed (R-TEX-04 scales the enemy only)", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("U_TARGET"), {
      maximumHp: 9999,
      attack: 9999,
      defense: 9999,
      criticalRate: 0.1,
      actionSpeed: 10,
      criticalDamageBonus: 0.5,
      affinityBonus: 0.25,
      subAffinityBonus: 0.15,
    });
    const formula: FormulaDefinition = {
      kind: "STAT_RATIO",
      source: { kind: "SKILL_SOURCE" },
      stat: "ATTACK",
      ratio: 1,
    };
    // skillSourceはALLY(combatStats.attack = 50)。exerciseの原基準値(9999)は無視される。
    expect(evaluateFormula(formula, context({ exercise }))).toBe(50);
  });

  it("UT-R-CEX-06-006 [R-NUM-04]: STAT_RATIO and MAX_HP_RATIO on an escort use its current combatStats, not the boss's original base", () => {
    const exercise = new ExerciseRuntime(createBattleUnitId("U_BOSS"), {
      ...unitAt("U_BOSS", "ENEMY").baseCombatStats,
      maximumHp: 9999,
      attack: 9999,
    });
    const source = { kind: "TARGET" } as const;
    const ctx = context({ target: unitAt("U_TARGET", "ENEMY"), exercise });

    // 取り巻き自身の攻撃力50・最大HP100を基準にする。
    expect(evaluateFormula({ kind: "STAT_RATIO", source, stat: "ATTACK", ratio: 0.5 }, ctx)).toBe(
      25,
    );
    expect(evaluateFormula({ kind: "MAX_HP_RATIO", source, ratio: 0.3 }, ctx)).toBeCloseTo(30);
  });

  it("UT-R-NUM-04-047: before any break the exercise's original base equals the current combatStats, so the result is unchanged", () => {
    const target = unitAt("U_TARGET", "ENEMY");
    const exercise = new ExerciseRuntime(target.battleUnitId, target.combatStats);
    const formula: FormulaDefinition = {
      kind: "MAX_HP_RATIO",
      source: { kind: "TARGET" },
      ratio: 0.3,
    };
    expect(evaluateFormula(formula, context({ target, exercise }))).toBeCloseTo(30);
  });

  it("UT-R-NUM-04-006: CURRENT_HP_RATIO multiplies current HP by ratio", () => {
    const ctx = context({ target: withCurrentHp(unitAt("U_TARGET", "ENEMY"), 40) });
    const formula: FormulaDefinition = {
      kind: "CURRENT_HP_RATIO",
      source: { kind: "TARGET" },
      ratio: 0.9,
    };
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(36);
  });

  it("UT-R-NUM-04-007: MISSING_HP_RATIO multiplies (max - current) HP by ratio", () => {
    const ctx = context({ target: withCurrentHp(unitAt("U_TARGET", "ENEMY"), 40) });
    const formula: FormulaDefinition = {
      kind: "MISSING_HP_RATIO",
      source: { kind: "TARGET" },
      ratio: 0.5,
    };
    // missing = 100 - 40 = 60; 60 * 0.5 = 30
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(30);
  });

  it("UT-R-NUM-04-008: LOST_HP_RATIO multiplies (max - current) HP by ratio, same as MISSING_HP_RATIO", () => {
    const ctx = context({ target: withCurrentHp(unitAt("U_TARGET", "ENEMY"), 40) });
    const formula: FormulaDefinition = {
      kind: "LOST_HP_RATIO",
      source: { kind: "TARGET" },
      ratio: 0.5,
    };
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(30);
  });

  it("UT-R-NUM-04-035 (Issue #586, R-NUM-02): MISSING_HP_RATIO is exactly 0 for a full-HP target even when combatStats.maximumHp is fractional", () => {
    const target = {
      ...unitAt("U_TARGET", "ENEMY"),
      combatStats: { ...unitAt("U_TARGET", "ENEMY").combatStats, maximumHp: 100.5 },
      currentHp: 100,
    };
    const ctx = context({ target, allUnits: [target] });
    const formula: FormulaDefinition = {
      kind: "MISSING_HP_RATIO",
      source: { kind: "TARGET" },
      ratio: 0.5,
    };
    expect(evaluateFormula(formula, ctx)).toBe(0);
  });

  it("UT-R-NUM-04-036 (Issue #586, R-NUM-02): LOST_HP_RATIO is exactly 0 for a full-HP target even when combatStats.maximumHp is fractional", () => {
    const target = {
      ...unitAt("U_TARGET", "ENEMY"),
      combatStats: { ...unitAt("U_TARGET", "ENEMY").combatStats, maximumHp: 100.5 },
      currentHp: 100,
    };
    const ctx = context({ target, allUnits: [target] });
    const formula: FormulaDefinition = {
      kind: "LOST_HP_RATIO",
      source: { kind: "TARGET" },
      ratio: 0.5,
    };
    expect(evaluateFormula(formula, ctx)).toBe(0);
  });

  it("UT-R-NUM-04-009: MARKER_COUNT_SCALE reads the target's MarkerState.stackCount at evaluation time", () => {
    const skillSource = unitAt("U_SOURCE", "ALLY", {
      markers: markerHoldingsOf([marker(unitAt("U_SOURCE", "ALLY"), "MARKER_MOCHI", 3)]),
    });
    const ctx = context({ skillSource, allUnits: [skillSource] });
    const formula: FormulaDefinition = {
      kind: "MARKER_COUNT_SCALE",
      target: { kind: "SKILL_SOURCE" },
      markerId: createMarkerId("MARKER_MOCHI"),
      perStack: 0.03,
      max: 0.18,
    };
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(0.09);
  });

  it("UT-R-NUM-04-010: MARKER_COUNT_SCALE treats an absent marker as stackCount 0", () => {
    const formula: FormulaDefinition = {
      kind: "MARKER_COUNT_SCALE",
      target: { kind: "SKILL_SOURCE" },
      markerId: createMarkerId("MARKER_MOCHI"),
      perStack: 0.03,
      max: 0.18,
    };
    expect(evaluateFormula(formula, context())).toBe(0);
  });

  it("UT-R-NUM-04-048: MARKER_COUNT_SCALE with markerIds sums the stacks of every listed marker, counting absent ones as 0", () => {
    const skillSource = unitAt("U_SOURCE", "ALLY");
    const withMarkers = {
      ...skillSource,
      markers: markerHoldingsOf([
        marker(skillSource, "MARKER_SCAR", 3),
        marker(skillSource, "MARKER_SCAR_TEMP", 2),
        marker(skillSource, "MARKER_OTHER", 5),
      ]),
    };
    const ctx = context({ skillSource: withMarkers, allUnits: [withMarkers] });
    const formula = (markerIds: readonly string[]): FormulaDefinition => ({
      kind: "MARKER_COUNT_SCALE",
      target: { kind: "SKILL_SOURCE" },
      markerIds: markerIds.map((id) => createMarkerId(id)),
      perStack: 1,
      max: 9,
    });

    expect(evaluateFormula(formula(["MARKER_SCAR", "MARKER_SCAR_TEMP"]), ctx)).toBe(5);
    expect(evaluateFormula(formula(["MARKER_SCAR", "MARKER_ABSENT"]), ctx)).toBe(3);
  });

  it("UT-R-NUM-04-011: MARKER_COUNT_SCALE caps the result at max even when stackCount*perStack exceeds it", () => {
    const skillSource = unitAt("U_SOURCE", "ALLY");
    const withMarker = {
      ...skillSource,
      markers: markerHoldingsOf([marker(skillSource, "MARKER_MOCHI", 20)]),
    };
    const ctx = context({ skillSource: withMarker, allUnits: [withMarker] });
    const formula: FormulaDefinition = {
      kind: "MARKER_COUNT_SCALE",
      target: { kind: "SKILL_SOURCE" },
      markerId: createMarkerId("MARKER_MOCHI"),
      perStack: 0.03,
      max: 0.18,
    };
    // 20 * 0.03 = 0.6, capped at 0.18
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(0.18);
  });

  it("UT-R-NUM-04-012: ALIVE_UNIT_COUNT_SCALE counts alive allies relative to the skill source's side", () => {
    const skillSource = unitAt("U_SOURCE", "ALLY");
    const ally1 = unitAt("U_ALLY_1", "ALLY");
    const ally2 = unitAt("U_ALLY_2", "ALLY");
    const enemy = unitAt("U_ENEMY", "ENEMY");
    const ctx = context({ skillSource, allUnits: [skillSource, ally1, ally2, enemy] });
    const formula: FormulaDefinition = {
      kind: "ALIVE_UNIT_COUNT_SCALE",
      side: "ALLY",
      perUnit: 0.0175,
      max: 0.07,
    };
    // 3 allies alive (self + ally1 + ally2) * 0.0175 = 0.0525
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(0.0525);
  });

  it("UT-R-NUM-04-013: ALIVE_UNIT_COUNT_SCALE excludes defeated units and caps at max", () => {
    const skillSource = unitAt("U_SOURCE", "ALLY");
    const ally1 = unitAt("U_ALLY_1", "ALLY");
    const defeatedAlly = withCurrentHp(unitAt("U_ALLY_2", "ALLY"), 0);
    const ctx = context({ skillSource, allUnits: [skillSource, ally1, defeatedAlly] });
    const formula: FormulaDefinition = {
      kind: "ALIVE_UNIT_COUNT_SCALE",
      side: "ALLY",
      perUnit: 0.05,
      max: 0.07,
    };
    // 2 alive allies * 0.05 = 0.1, capped at 0.07
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(0.07);
  });

  // `max`は効果量の絶対値の上限であり、符号は効果の向きを表す。減少側の定義
  // （`ACT_LYDIA_GENIUS_PS1_SHIELD_BUFF`）で0に近い側を切ると、常に上限が選ばれ
  // 「数が多いほど高い効果」というスケールそのものが効かなくなる。
  it("UT-R-NUM-04-033: ALIVE_UNIT_COUNT_SCALE scales a negative perUnit by the alive count instead of collapsing to max", () => {
    const skillSource = unitAt("U_SOURCE", "ALLY");
    const ally1 = unitAt("U_ALLY_1", "ALLY");
    const ally2 = unitAt("U_ALLY_2", "ALLY");
    const ctx = context({ skillSource, allUnits: [skillSource, ally1, ally2] });
    const formula: FormulaDefinition = {
      kind: "ALIVE_UNIT_COUNT_SCALE",
      side: "ALLY",
      perUnit: -0.05,
      max: -0.25,
    };
    // 3 alive allies * -0.05 = -0.15, still short of the -0.25 cap
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(-0.15);
  });

  it("UT-R-NUM-04-034: ALIVE_UNIT_COUNT_SCALE still caps a negative perUnit at max once the count would exceed it", () => {
    const allies = ["U_SOURCE", "U_A1", "U_A2", "U_A3", "U_A4", "U_A5"].map((id) =>
      unitAt(id, "ALLY"),
    );
    const ctx = context({ skillSource: allies[0]!, allUnits: allies });
    const formula: FormulaDefinition = {
      kind: "ALIVE_UNIT_COUNT_SCALE",
      side: "ALLY",
      perUnit: -0.05,
      max: -0.25,
    };
    // 6 alive allies * -0.05 = -0.3, capped at -0.25
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(-0.25);
  });

  it("UT-R-NUM-04-014: DAMAGE_DEALT_RATIO/DAMAGE_RECEIVED_RATIO read the provided last-result value", () => {
    const ctx = context({
      lastResults: { LAST_DAMAGE_DEALT: 200, SUM_DAMAGE_RECEIVED: 80 },
    });
    expect(
      evaluateFormula(
        { kind: "DAMAGE_DEALT_RATIO", sourceResult: "LAST_DAMAGE_DEALT", ratio: 0.6 },
        ctx,
      ),
    ).toBeCloseTo(120);
    expect(
      evaluateFormula(
        { kind: "DAMAGE_RECEIVED_RATIO", sourceResult: "SUM_DAMAGE_RECEIVED", ratio: 0.5 },
        ctx,
      ),
    ).toBeCloseTo(40);
  });

  it("UT-R-NUM-04-015: DAMAGE_DEALT_RATIO throws when the evaluation context has no recorded value for that sourceResult", () => {
    const formula: FormulaDefinition = {
      kind: "DAMAGE_DEALT_RATIO",
      sourceResult: "SUM_DAMAGE_DEALT",
      ratio: 0.6,
    };
    expect(() => evaluateFormula(formula, context())).toThrow(DomainValidationError);
  });

  it("UT-R-NUM-04-016: a source referencing TRIGGER_SOURCE throws when the context has no triggerSource", () => {
    const formula: FormulaDefinition = {
      kind: "STAT_RATIO",
      source: { kind: "TRIGGER_SOURCE" },
      stat: "ATTACK",
      ratio: 1,
    };
    expect(() => evaluateFormula(formula, context())).toThrow(DomainValidationError);
  });

  it("UT-R-NUM-04-017: a source referencing TRIGGER_SOURCE resolves when the context provides one", () => {
    const triggerSource = unitAt("U_TRIGGER_SOURCE", "ALLY", {
      combatStats: {
        maximumHp: 100,
        attack: 999,
        defense: 20,
        criticalRate: 0.1,
        actionSpeed: 10,
        criticalDamageBonus: 0.5,
        affinityBonus: 0.25,
        subAffinityBonus: 0.15,
      },
    });
    const ctx = context({ triggerSource });
    const formula: FormulaDefinition = {
      kind: "STAT_RATIO",
      source: { kind: "TRIGGER_SOURCE" },
      stat: "ATTACK",
      ratio: 1,
    };
    expect(evaluateFormula(formula, ctx)).toBe(999);
  });

  it("UT-R-NUM-04-018: a source referencing TRIGGER_TARGET throws when the context has no triggerTarget", () => {
    const formula: FormulaDefinition = {
      kind: "MAX_HP_RATIO",
      source: { kind: "TRIGGER_TARGET" },
      ratio: 1,
    };
    expect(() => evaluateFormula(formula, context())).toThrow(DomainValidationError);
  });

  it("UT-R-NUM-04-019: a source referencing BINDING resolves through the bindings map", () => {
    const bindingId = createTargetBindingId("TGT_PRIMARY");
    const bound = unitAt("U_BOUND", "ENEMY");
    const ctx = context({ bindings: new Map([[bindingId, bound]]) });
    const formula: FormulaDefinition = {
      kind: "MAX_HP_RATIO",
      source: { kind: "BINDING", targetBindingId: bindingId },
      ratio: 0.5,
    };
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(50);
  });

  it("UT-R-NUM-04-020: a source referencing BINDING throws when the binding is not resolved in the context", () => {
    const bindingId = createTargetBindingId("TGT_PRIMARY");
    const formula: FormulaDefinition = {
      kind: "MAX_HP_RATIO",
      source: { kind: "BINDING", targetBindingId: bindingId },
      ratio: 0.5,
    };
    expect(() => evaluateFormula(formula, context())).toThrow(DomainValidationError);
  });

  it("UT-R-NUM-04-021: SUBUNIT_ADDITIONAL_DAMAGE throws without the provider attack snapshot in the context", () => {
    const formula: FormulaDefinition = {
      kind: "SUBUNIT_ADDITIONAL_DAMAGE",
      ownerAttack: "CURRENT_ATTACK",
      providerAttack: "SOURCE_SNAPSHOT_ATTACK",
      skillMultiplier: 1,
      targetDefense: "TARGET_CURRENT_DEFENSE",
    };
    expect(() => evaluateFormula(formula, context())).toThrow(DomainValidationError);
  });

  const SUBUNIT_FORMULA = (skillMultiplier: number): FormulaDefinition => ({
    kind: "SUBUNIT_ADDITIONAL_DAMAGE",
    ownerAttack: "CURRENT_ATTACK",
    providerAttack: "SOURCE_SNAPSHOT_ATTACK",
    skillMultiplier,
    targetDefense: "TARGET_CURRENT_DEFENSE",
  });

  /** 所持者（skillSource）の現在攻撃力50を固定し、対象の現在防御力だけを動かす。 */
  function targetWithDefense(defense: number): BattleUnit {
    const target = unitAt("U_TARGET", "ENEMY");
    return { ...target, combatStats: { ...target.combatStats, defense } };
  }

  it("UT-R-SUB-02-001 (Issue #704): when the holder's attack exceeds the target's defense, SUBUNIT_ADDITIONAL_DAMAGE is providerSnapshotAttack * skillMultiplier, with no defense reduction", () => {
    // 所持者の攻撃力50 > 対象の防御力20 → 付与者の付与時攻撃力200 × 0.5 = 100
    expect(evaluateFormula(SUBUNIT_FORMULA(0.5), context({ subUnitProviderAttack: 200 }))).toBe(
      100,
    );
  });

  it("UT-R-SUB-02-002: SUBUNIT_ADDITIONAL_DAMAGE keeps fractional results (R-NUM-02 rounding belongs to the applier)", () => {
    // 50 > 20 → 101 × 0.312 = 31.512
    expect(
      evaluateFormula(SUBUNIT_FORMULA(0.312), context({ subUnitProviderAttack: 101 })),
    ).toBeCloseTo(31.512, 10);
  });

  it("UT-R-SUB-02-017 (Issue #704): when the holder's attack is below the target's defense, the special reduction ownerAttack + providerSnapshotAttack * skillMultiplier - targetDefense applies", () => {
    // 所持者の攻撃力50 < 対象の防御力80 → 50 + 200 × 0.5 − 80 = 70
    expect(
      evaluateFormula(
        SUBUNIT_FORMULA(0.5),
        context({ subUnitProviderAttack: 200, target: targetWithDefense(80) }),
      ),
    ).toBe(70);
  });

  it("UT-R-SUB-02-018 (Issue #704): the two branches agree when the holder's attack equals the target's defense", () => {
    // 50 = 50 → 200 × 0.5 = 100（特殊減衰式でも 50 + 100 − 50 = 100）
    expect(
      evaluateFormula(
        SUBUNIT_FORMULA(0.5),
        context({ subUnitProviderAttack: 200, target: targetWithDefense(50) }),
      ),
    ).toBe(100);
  });

  it("UT-R-SUB-02-019 (Issue #704): the special reduction may go to zero or below; the minimum of 1 belongs to the applier", () => {
    // 50 + 20 × 0.5 − 100 = −40
    expect(
      evaluateFormula(
        SUBUNIT_FORMULA(0.5),
        context({ subUnitProviderAttack: 20, target: targetWithDefense(100) }),
      ),
    ).toBe(-40);
  });

  it("UT-R-NUM-04-022: SUM composes child Formula results without any intermediate rounding", () => {
    const formula: FormulaDefinition = {
      kind: "SUM",
      formulas: [
        { kind: "CONSTANT", value: 0.1 },
        { kind: "CONSTANT", value: 0.2 },
      ],
    };
    // 0.1 + 0.2 in IEEE754 is 0.30000000000000004, not 0.3 — this would only
    // pass with `toBe` if the evaluator performs plain float addition and
    // never rounds/truncates the child results before combining them.
    expect(evaluateFormula(formula, context())).toBe(0.1 + 0.2);
  });

  it("UT-R-NUM-04-023: MIN picks the smaller of two child Formula results (doc example: HP ratio vs. attack ratio)", () => {
    const ctx = context({ target: withCurrentHp(unitAt("U_TARGET", "ENEMY"), 40) });
    const formula: FormulaDefinition = {
      kind: "MIN",
      formulas: [
        { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.9 },
        { kind: "STAT_RATIO", source: { kind: "SKILL_SOURCE" }, stat: "ATTACK", ratio: 1.5 },
      ],
    };
    // CURRENT_HP_RATIO = 40 * 0.9 = 36; STAT_RATIO = 50 * 1.5 = 75; MIN = 36
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(36);
  });

  it("UT-R-NUM-04-024: MAX picks the larger of two child Formula results", () => {
    const formula: FormulaDefinition = {
      kind: "MAX",
      formulas: [
        { kind: "CONSTANT", value: 10 },
        { kind: "CONSTANT", value: 25 },
      ],
    };
    expect(evaluateFormula(formula, context())).toBe(25);
  });

  it("UT-R-NUM-04-025: CLAMP restricts a child Formula result to [min, max]", () => {
    expect(
      evaluateFormula(
        { kind: "CLAMP", formula: { kind: "CONSTANT", value: 150 }, min: 0, max: 100 },
        context(),
      ),
    ).toBe(100);
    expect(
      evaluateFormula(
        { kind: "CLAMP", formula: { kind: "CONSTANT", value: -10 }, min: 0, max: 100 },
        context(),
      ),
    ).toBe(0);
    expect(
      evaluateFormula(
        { kind: "CLAMP", formula: { kind: "CONSTANT", value: 42 }, min: 0, max: 100 },
        context(),
      ),
    ).toBe(42);
  });

  it("UT-R-NUM-04-026: nested SUM/CLAMP/MARKER_COUNT_SCALE composition never rounds an intermediate value", () => {
    const skillSource = unitAt("U_SOURCE", "ALLY");
    const withMarker = {
      ...skillSource,
      markers: markerHoldingsOf([marker(skillSource, "MARKER_MOCHI", 7)]),
    };
    const ctx = context({ skillSource: withMarker, allUnits: [withMarker] });
    const formula: FormulaDefinition = {
      kind: "SUM",
      formulas: [
        { kind: "CONSTANT", value: 0.001 },
        {
          kind: "CLAMP",
          formula: {
            kind: "MARKER_COUNT_SCALE",
            target: { kind: "SKILL_SOURCE" },
            markerId: createMarkerId("MARKER_MOCHI"),
            perStack: 0.03,
            max: 10,
          },
          min: 0,
          max: 10,
        },
      ],
    };
    // MARKER_COUNT_SCALE = min(7 * 0.03, 10) = 0.21 (7*0.03 is not exactly
    // 0.21 in IEEE754); CLAMP passes it through unchanged; SUM adds 0.001.
    expect(evaluateFormula(formula, ctx)).toBe(0.001 + Math.min(7 * 0.03, 10));
  });

  it("UT-R-NUM-04-031 (DMG-002, Issue #192): PRODUCT multiplies its child Formula results without any intermediate rounding", () => {
    const target = withCurrentHp(unitAt("U_TARGET", "ENEMY"), 20);
    const ctx = context({ target, allUnits: [target] });
    // `SKL_SENKA_CHRISTMAS_AS2`の形: 「威力ベースの回復量 × (1 + HP割合スケール)」。
    const formula: FormulaDefinition = {
      kind: "PRODUCT",
      formulas: [
        { kind: "CONSTANT", value: 35 },
        {
          kind: "SUM",
          formulas: [
            { kind: "CONSTANT", value: 1 },
            {
              kind: "HP_RATIO_SCALE",
              target: { kind: "TARGET" },
              min: 0,
              max: 0.5,
              direction: "LOWER_HP_IS_MAX",
              lowerBoundRatio: 0,
              upperBoundRatio: 1,
            },
          ],
        },
      ],
    };
    // hpRatio 0.2 -> scale = 0.5 * 0.8 = 0.4 -> 35 * 1.4 = 49
    expect(evaluateFormula(formula, ctx)).toBe(35 * (1 + 0.5 * 0.8));
  });

  it("UT-R-NUM-04-028 (DMG-002, Issue #192): HP_RATIO_SCALE with LOWER_HP_IS_MAX interpolates toward max as the target's HP drops", () => {
    const target = withCurrentHp(unitAt("U_TARGET", "ENEMY"), 25);
    const ctx = context({ target, allUnits: [target] });
    const formula: FormulaDefinition = {
      kind: "HP_RATIO_SCALE",
      target: { kind: "TARGET" },
      min: 0,
      max: 2,
      direction: "LOWER_HP_IS_MAX",
      lowerBoundRatio: 0,
      upperBoundRatio: 1,
    };
    // hpRatio = 25/100 = 0.25 -> 0 + (2 - 0) * (1 - 0.25) = 1.5
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(1.5);
  });

  it("UT-R-NUM-04-029 (DMG-002, Issue #192): HP_RATIO_SCALE with HIGHER_HP_IS_MAX interpolates toward max as the source's HP rises", () => {
    const skillSource = withCurrentHp(unitAt("U_SOURCE", "ALLY"), 80);
    const ctx = context({ skillSource, allUnits: [skillSource] });
    const formula: FormulaDefinition = {
      kind: "HP_RATIO_SCALE",
      target: { kind: "SKILL_SOURCE" },
      min: 0,
      max: 0.5,
      direction: "HIGHER_HP_IS_MAX",
      lowerBoundRatio: 0,
      upperBoundRatio: 1,
    };
    // hpRatio = 80/100 = 0.8 -> 0 + (0.5 - 0) * 0.8 = 0.4
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(0.4);
  });

  it("UT-R-NUM-04-030 (DMG-002, Issue #192): HP_RATIO_SCALE returns exactly min at the far end and max at the near end of each direction", () => {
    const full = unitAt("U_TARGET", "ENEMY");
    const empty = withCurrentHp(unitAt("U_TARGET", "ENEMY"), 0);
    const lower = {
      kind: "HP_RATIO_SCALE",
      target: { kind: "TARGET" },
      min: 0.1,
      max: 1.6,
      direction: "LOWER_HP_IS_MAX",
      lowerBoundRatio: 0,
      upperBoundRatio: 1,
    } as const;
    const higher = { ...lower, direction: "HIGHER_HP_IS_MAX" } as const;

    expect(evaluateFormula(lower, context({ target: full, allUnits: [full] }))).toBeCloseTo(0.1);
    expect(evaluateFormula(lower, context({ target: empty, allUnits: [empty] }))).toBeCloseTo(1.6);
    expect(evaluateFormula(higher, context({ target: full, allUnits: [full] }))).toBeCloseTo(1.6);
    expect(evaluateFormula(higher, context({ target: empty, allUnits: [empty] }))).toBeCloseTo(0.1);
  });

  it("UT-R-NUM-04-037 (Issue #586, R-NUM-02): HP_RATIO_SCALE with HIGHER_HP_IS_MAX returns exactly max for a full-HP target even when combatStats.maximumHp is fractional", () => {
    const target = {
      ...unitAt("U_TARGET", "ENEMY"),
      combatStats: { ...unitAt("U_TARGET", "ENEMY").combatStats, maximumHp: 100.5 },
      currentHp: 100,
    };
    const formula: FormulaDefinition = {
      kind: "HP_RATIO_SCALE",
      target: { kind: "TARGET" },
      min: 0.1,
      max: 1.6,
      direction: "HIGHER_HP_IS_MAX",
      lowerBoundRatio: 0,
      upperBoundRatio: 1,
    };
    expect(evaluateFormula(formula, context({ target, allUnits: [target] }))).toBe(1.6);
  });

  it("UT-R-NUM-04-038 (Issue #680): HP_RATIO_SCALE with HIGHER_HP_IS_MAX interpolates only within [lowerBoundRatio, upperBoundRatio]", () => {
    // hpRatio 0.25 is the midpoint of [0.1, 0.4] -> normalized 0.5 -> 0 + (0.2 - 0) * 0.5 = 0.1
    const target = withCurrentHp(unitAt("U_TARGET", "ENEMY"), 25);
    const ctx = context({ target, allUnits: [target] });
    const formula: FormulaDefinition = {
      kind: "HP_RATIO_SCALE",
      target: { kind: "TARGET" },
      min: 0,
      max: 0.2,
      direction: "HIGHER_HP_IS_MAX",
      lowerBoundRatio: 0.1,
      upperBoundRatio: 0.4,
    };
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(0.1);
  });

  it("UT-R-NUM-04-039 (Issue #680): HP_RATIO_SCALE with LOWER_HP_IS_MAX interpolates only within [lowerBoundRatio, upperBoundRatio]", () => {
    // hpRatio 0.25 is the midpoint of [0.1, 0.4] -> normalized 0.5 -> towardMax = 1 - 0.5 = 0.5
    // -> 0 + (0.3 - 0) * 0.5 = 0.15
    const target = withCurrentHp(unitAt("U_TARGET", "ENEMY"), 25);
    const ctx = context({ target, allUnits: [target] });
    const formula: FormulaDefinition = {
      kind: "HP_RATIO_SCALE",
      target: { kind: "TARGET" },
      min: 0,
      max: 0.3,
      direction: "LOWER_HP_IS_MAX",
      lowerBoundRatio: 0.1,
      upperBoundRatio: 0.4,
    };
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(0.15);
  });

  it("UT-R-NUM-04-040 (Issue #680): HP_RATIO_SCALE clamps a target HP ratio below lowerBoundRatio to the lower-bound end", () => {
    // hpRatio 0.05 < lowerBoundRatio 0.1 -> clamped to 0.1 -> normalized 0 -> returns min
    const target = withCurrentHp(unitAt("U_TARGET", "ENEMY"), 5);
    const ctx = context({ target, allUnits: [target] });
    const formula: FormulaDefinition = {
      kind: "HP_RATIO_SCALE",
      target: { kind: "TARGET" },
      min: 0,
      max: 0.2,
      direction: "HIGHER_HP_IS_MAX",
      lowerBoundRatio: 0.1,
      upperBoundRatio: 0.4,
    };
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(0);
  });

  it("UT-R-NUM-04-041 (Issue #680): HP_RATIO_SCALE clamps a target HP ratio above upperBoundRatio to the upper-bound end", () => {
    // hpRatio 0.6 > upperBoundRatio 0.4 -> clamped to 0.4 -> normalized 1 -> returns max
    const target = withCurrentHp(unitAt("U_TARGET", "ENEMY"), 60);
    const ctx = context({ target, allUnits: [target] });
    const formula: FormulaDefinition = {
      kind: "HP_RATIO_SCALE",
      target: { kind: "TARGET" },
      min: 0,
      max: 0.2,
      direction: "HIGHER_HP_IS_MAX",
      lowerBoundRatio: 0.1,
      upperBoundRatio: 0.4,
    };
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(0.2);
  });

  it("UT-R-NUM-04-042 (Issue #680): HP_RATIO_SCALE built via createFormulaDefinition without lowerBoundRatio/upperBoundRatio evaluates identically to the pre-#680 full-range behavior", () => {
    const target = withCurrentHp(unitAt("U_TARGET", "ENEMY"), 25);
    const ctx = context({ target, allUnits: [target] });
    const formula = createFormulaDefinition(
      {
        kind: "HP_RATIO_SCALE",
        target: { kind: "TARGET" },
        min: 0,
        max: 2,
        direction: "LOWER_HP_IS_MAX",
      },
      "formula",
      undefined,
    );
    // Same expectation as UT-R-NUM-04-028: hpRatio 0.25 -> 0 + (2 - 0) * (1 - 0.25) = 1.5
    expect(evaluateFormula(formula, ctx)).toBeCloseTo(1.5);
  });
});

/**
 * G-10（`14_Catalog定義スキーマ.md`）／RES-003A（Issue #257）: `SUM_DAMAGE_DEALT`/
 * `SUM_DAMAGE_RECEIVED`は「同一`EffectSequence`実行中」の累計であり、`LAST_DAMAGE_*`
 * （1解決スコープ＝1行動）とはスコープが異なる。`SkillUseId`が1回のEffectSequence
 * 解決を一意に識別する既存の実行時識別子であるため、累計はそのidごとに分ける。
 */
describe("DamageResultRegistry EffectSequence sums (G-10, RES-003A)", () => {
  const DEALER = createBattleUnitId("U_DEALER");
  const RECEIVER = createBattleUnitId("U_RECEIVER");
  const SEQUENCE_A = createSkillUseId("SKILL_USE_A");
  const SEQUENCE_B = createSkillUseId("SKILL_USE_B");

  it("UT-R-SKL-08-014: accumulates every DAMAGE result recorded under the same EffectSequence id, while LAST_DAMAGE_* keeps only the most recent one", () => {
    const registry: DamageResultRegistry = new Map();
    recordDamageResult(registry, DEALER, RECEIVER, 120, SEQUENCE_A);
    recordDamageResult(registry, DEALER, RECEIVER, 80, SEQUENCE_A);

    expect(damageResultsFor(registry, DEALER, SEQUENCE_A)).toEqual({
      LAST_DAMAGE_DEALT: 80,
      SUM_DAMAGE_DEALT: 200,
      SUM_DAMAGE_RECEIVED: 0,
      SUM_HP_CONSUMED: 0,
    });
    expect(damageResultsFor(registry, RECEIVER, SEQUENCE_A)).toEqual({
      LAST_DAMAGE_RECEIVED: 80,
      SUM_DAMAGE_DEALT: 0,
      SUM_DAMAGE_RECEIVED: 200,
      SUM_HP_CONSUMED: 0,
    });
  });

  it("UT-R-SKL-08-015: keeps sums of different EffectSequence resolutions separate even when they share one resolution-scope registry (a PS chain inside an action must not leak into the acting skill's own sum)", () => {
    const registry: DamageResultRegistry = new Map();
    recordDamageResult(registry, DEALER, RECEIVER, 120, SEQUENCE_A);
    recordDamageResult(registry, DEALER, RECEIVER, 500, SEQUENCE_B);

    expect(damageResultsFor(registry, DEALER, SEQUENCE_A).SUM_DAMAGE_DEALT).toBe(120);
    expect(damageResultsFor(registry, DEALER, SEQUENCE_B).SUM_DAMAGE_DEALT).toBe(500);
    // `LAST_DAMAGE_*`は解決スコープ（1行動）単位のままなので、最後に記録した
    // 別EffectSequenceの結果がそのまま見える（R-SKL-08、既存契約）。
    expect(damageResultsFor(registry, DEALER, SEQUENCE_A).LAST_DAMAGE_DEALT).toBe(500);
  });

  it("UT-R-SKL-08-016: reports a sum of 0 for an EffectSequence that has produced no DAMAGE result yet (an empty sum is well-defined, unlike an absent LAST_DAMAGE_*)", () => {
    const registry: DamageResultRegistry = new Map();

    expect(damageResultsFor(registry, DEALER, SEQUENCE_A)).toEqual({
      SUM_DAMAGE_DEALT: 0,
      SUM_DAMAGE_RECEIVED: 0,
      SUM_HP_CONSUMED: 0,
    });
    expect(
      evaluateFormula(
        { kind: "DAMAGE_DEALT_RATIO", sourceResult: "SUM_DAMAGE_DEALT", ratio: 0.6 },
        context({ lastResults: damageResultsFor(registry, DEALER, SEQUENCE_A) }),
      ),
    ).toBe(0);
  });

  it("UT-R-SKL-08-017 (NEGATIVE): omits the SUM_* keys when no EffectSequence id is in scope, so a resolution outside an EffectSequence fails loudly instead of silently reading 0", () => {
    const registry: DamageResultRegistry = new Map();
    recordDamageResult(registry, DEALER, RECEIVER, 120, SEQUENCE_A);

    expect(damageResultsFor(registry, DEALER)).toEqual({ LAST_DAMAGE_DEALT: 120 });
    expect(() =>
      evaluateFormula(
        { kind: "DAMAGE_DEALT_RATIO", sourceResult: "SUM_DAMAGE_DEALT", ratio: 0.6 },
        context({ lastResults: damageResultsFor(registry, DEALER) }),
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-R-SKL-08-018: accumulates a self-inflicted DAMAGE result into both the dealt and received sums of the same unit", () => {
    const registry: DamageResultRegistry = new Map();
    recordDamageResult(registry, DEALER, DEALER, 30, SEQUENCE_A);
    recordDamageResult(registry, DEALER, DEALER, 10, SEQUENCE_A);

    expect(damageResultsFor(registry, DEALER, SEQUENCE_A)).toEqual({
      LAST_DAMAGE_DEALT: 10,
      LAST_DAMAGE_RECEIVED: 10,
      SUM_DAMAGE_DEALT: 40,
      SUM_DAMAGE_RECEIVED: 40,
      SUM_HP_CONSUMED: 0,
    });
  });

  it("UT-R-SKL-08-019: records a non-applied result (MISS, absent target) as 0 without discarding what the EffectSequence has already accumulated", () => {
    const registry: DamageResultRegistry = new Map();
    recordDamageResult(registry, DEALER, RECEIVER, 120, SEQUENCE_A);
    recordDamageResult(registry, DEALER, RECEIVER, 0, SEQUENCE_A);

    expect(damageResultsFor(registry, DEALER, SEQUENCE_A)).toEqual({
      LAST_DAMAGE_DEALT: 0,
      SUM_DAMAGE_DEALT: 120,
      SUM_DAMAGE_RECEIVED: 0,
      SUM_HP_CONSUMED: 0,
    });
  });

  it("UT-R-SKL-08-026: TRIGGER_SKILL_USE_DAMAGE_* sum what the unit dealt/received in the skill use that triggered the PS, excluding the PS's own EffectSequence", () => {
    const registry: DamageResultRegistry = new Map();
    // 契機の元AS（SEQUENCE_A）でRECEIVERが13ヒット受け、その後PS（SEQUENCE_B）が反撃する。
    for (let hit = 0; hit < 13; hit++) {
      recordDamageResult(registry, DEALER, RECEIVER, 66, SEQUENCE_A);
    }
    recordDamageResult(registry, RECEIVER, DEALER, 1029, SEQUENCE_B);

    const received = damageResultsFor(registry, RECEIVER, SEQUENCE_B, SEQUENCE_A);
    expect(received.TRIGGER_SKILL_USE_DAMAGE_RECEIVED).toBe(858);
    expect(received.TRIGGER_SKILL_USE_DAMAGE_DEALT).toBe(0);
    expect(received.SUM_DAMAGE_DEALT).toBe(1029);
    expect(damageResultsFor(registry, DEALER, SEQUENCE_B, SEQUENCE_A)).toMatchObject({
      TRIGGER_SKILL_USE_DAMAGE_DEALT: 858,
      TRIGGER_SKILL_USE_DAMAGE_RECEIVED: 0,
    });
    expect(
      evaluateFormula(
        {
          kind: "DAMAGE_RECEIVED_RATIO",
          sourceResult: "TRIGGER_SKILL_USE_DAMAGE_RECEIVED",
          ratio: 1.2,
        },
        context({ lastResults: received }),
      ),
    ).toBeCloseTo(1029.6, 10);
  });

  it("UT-R-SKL-08-027 (NEGATIVE): omits the TRIGGER_SKILL_USE_* keys when the resolution has no triggering skill use, so a Formula reading them fails loudly", () => {
    const registry: DamageResultRegistry = new Map();
    recordDamageResult(registry, DEALER, RECEIVER, 120, SEQUENCE_A);

    expect(damageResultsFor(registry, RECEIVER, SEQUENCE_B)).not.toHaveProperty(
      "TRIGGER_SKILL_USE_DAMAGE_RECEIVED",
    );
    expect(() =>
      evaluateFormula(
        {
          kind: "DAMAGE_RECEIVED_RATIO",
          sourceResult: "TRIGGER_SKILL_USE_DAMAGE_RECEIVED",
          ratio: 1,
        },
        context({ lastResults: damageResultsFor(registry, RECEIVER, SEQUENCE_B) }),
      ),
    ).toThrow(DomainValidationError);
  });
});

describe("ALIVE_UNIT_RATIO (SR-056)", () => {
  it("UT-R-NUM-04-049: ALIVE_UNIT_RATIO divides the alive count by the side's battle-start count, defeated units included in the denominator", () => {
    const skillSource = unitAt("U_SOURCE", "ALLY");
    const enemies = [
      unitAt("U_E1", "ENEMY"),
      withCurrentHp(unitAt("U_E2", "ENEMY"), 0),
      unitAt("U_E3", "ENEMY"),
    ];
    const formula: FormulaDefinition = { kind: "ALIVE_UNIT_RATIO", side: "ENEMY", ratio: 1 };
    expect(
      evaluateFormula(formula, context({ skillSource, allUnits: [skillSource, ...enemies] })),
    ).toBeCloseTo(2 / 3);
    // 全滅していれば0（0除算にしない）。
    const wiped = enemies.map((enemy) => withCurrentHp(enemy, 0));
    expect(
      evaluateFormula(formula, context({ skillSource, allUnits: [skillSource, ...wiped] })),
    ).toBe(0);
  });

  it("UT-R-NUM-04-050: ALIVE_UNIT_RATIO counts only the deployed (highest-numbered) total-war formation, so the wiped earlier formation left on the board does not enlarge the denominator", () => {
    const skillSource = unitAt("U_SOURCE", "ALLY", { formationNumber: 1 });
    const wipedFirst = ["U_F1A", "U_F1B", "U_F1C"].map((id) =>
      withCurrentHp(unitAt(id, "ENEMY", { formationNumber: 1 }), 0),
    );
    const deployed = [
      unitAt("U_F2A", "ENEMY", { formationNumber: 2 }),
      withCurrentHp(unitAt("U_F2B", "ENEMY", { formationNumber: 2 }), 0),
    ];
    const formula: FormulaDefinition = { kind: "ALIVE_UNIT_RATIO", side: "ENEMY", ratio: 1 };
    expect(
      evaluateFormula(
        formula,
        context({ skillSource, allUnits: [skillSource, ...wipedFirst, ...deployed] }),
      ),
    ).toBeCloseTo(1 / 2);
  });
});

describe("HP_CONSUMED_RATIO (SR-215)", () => {
  const SOURCE = createBattleUnitId("U_SOURCE");
  const SEQUENCE_A = createSkillUseId("SKILL_USE_A");
  const SEQUENCE_B = createSkillUseId("SKILL_USE_B");

  it("UT-R-SKL-08-028: HP_CONSUMED_RATIO reads the HP the source consumed within the same EffectSequence only", () => {
    const registry: DamageResultRegistry = new Map();
    recordHitPointConsumed(registry, SOURCE, 500, SEQUENCE_A);
    recordHitPointConsumed(registry, SOURCE, 0, SEQUENCE_A);
    recordHitPointConsumed(registry, SOURCE, 200, SEQUENCE_B);
    const formula: FormulaDefinition = { kind: "HP_CONSUMED_RATIO", ratio: 2.35 };
    expect(
      evaluateFormula(
        formula,
        context({ lastResults: damageResultsFor(registry, SOURCE, SEQUENCE_A) }),
      ),
    ).toBeCloseTo(1175);
    // 消費していないEffectSequenceでは0。
    expect(
      evaluateFormula(
        formula,
        context({
          lastResults: damageResultsFor(registry, SOURCE, createSkillUseId("SKILL_USE_C")),
        }),
      ),
    ).toBe(0);
  });

  it("UT-R-SKL-08-029: HP_CONSUMED_RATIO outside an EffectSequence resolution is rejected instead of silently reading 0", () => {
    const formula: FormulaDefinition = { kind: "HP_CONSUMED_RATIO", ratio: 1 };
    expect(() => evaluateFormula(formula, context({ lastResults: {} }))).toThrow(
      DomainValidationError,
    );
  });
});
