import { markerHoldingsOf } from "../model/marker-holdings.js";
import { describe, expect, it } from "vitest";
import { composeDamageModifiers } from "./damage-modifier-policy.js";
import type { AppliedEffect, DamageModifierState } from "../model/applied-effect.js";
import { effectKindKeyFromDefinitionId } from "../model/applied-effect.js";
import { createBattleUnit, type BattleUnit } from "../model/battle-unit.js";
import type { BattlePartyMember } from "../model/battle-party.js";
import { createBattleUnitId } from "../../shared/ids.js";
import { DomainValidationError } from "../../shared/errors.js";
import { OUTSIDE_ATTACK, type AttackStartHitPoints } from "./damage-execution-record.js";
import {
  createEffectInstanceId,
  createMarkerInstanceId,
  createSkillUseId,
} from "../../shared/event-ids.js";
import {
  createEffectActionDefinitionId,
  createEffectKindKey,
  createMarkerId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import { createHitPoint } from "../model/resource-gauge.js";
import type { Side } from "../../shared/side.js";
import type { MarkerState } from "../model/marker-state.js";
import { UNUSED_ENHANCED_BASE_STATS } from "../../../testing/fixtures/battle-actors.js";

function unitAt(id: string, side: Side): BattleUnit {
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
  return createBattleUnit(member, side, { maximumAp: 3, maximumPp: 3, maximumExtraGauge: 100 });
}

function withCurrentHp(unit: BattleUnit, currentHp: number): BattleUnit {
  return { ...unit, currentHp: createHitPoint(currentHp, unit.combatStats.maximumHp) };
}

const DAMAGE_REFERENCE = {
  skillUseId: createSkillUseId("skill-use-origin"),
  effectActionDefinitionId: createEffectActionDefinitionId("ACT_ORIGIN"),
};

let instanceCounter = 0;

function damageMod(
  unit: BattleUnit,
  magnitude: number,
  damageModifier: DamageModifierState,
): AppliedEffect {
  instanceCounter += 1;
  const definitionId = createEffectActionDefinitionId(`ACT_DAMAGE_MOD_${instanceCounter}`);
  return {
    effectInstanceId: createEffectInstanceId(`EFFECT_INSTANCE_${instanceCounter}`),
    effectActionDefinitionId: definitionId,
    kindKey: effectKindKeyFromDefinitionId(definitionId),
    categories: ["BUFF"],
    duplicate: true,
    targetUnitId: unit.battleUnitId,
    magnitude,
    damageModifier,
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    appliedTurnNumber: 1,
  };
}

function holding(unit: BattleUnit, ...effects: readonly AppliedEffect[]): BattleUnit {
  return { ...unit, appliedEffects: effects };
}

function markerOn(unit: BattleUnit, markerIdValue: string, stackCount = 1): MarkerState {
  return {
    markerInstanceId: createMarkerInstanceId(`MARKER_INSTANCE_${markerIdValue}`),
    markerId: createMarkerId(markerIdValue),
    sourceUnitId: unit.battleUnitId,
    targetUnitId: unit.battleUnitId,
    stackCount,
    stackMax: null,
    decayingStackCount: 0,
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
  };
}

function compose(
  attacker: BattleUnit,
  defender: BattleUnit,
  overrides: {
    readonly damageType?: "PHYSICAL" | "EN";
    readonly damageReductionIgnoreRate?: number;
    readonly skillUseId?: string;
    readonly attackStartHitPoints?: AttackStartHitPoints;
  } = {},
) {
  return composeDamageModifiers({
    attacker,
    defender,
    damageType: overrides.damageType ?? "PHYSICAL",
    damageReductionIgnoreRate: overrides.damageReductionIgnoreRate ?? 0,
    attackStartHitPoints: overrides.attackStartHitPoints ?? OUTSIDE_ATTACK,
    ...(overrides.skillUseId !== undefined
      ? { skillUseId: createSkillUseId(overrides.skillUseId) }
      : {}),
  });
}

describe("composeDamageModifiers (R-DMG-04, R-DMG-03)", () => {
  it("UT-R-DMG-04-001: multiplies to 1 in both directions when neither side holds an APPLY_DAMAGE_MOD", () => {
    const result = compose(unitAt("U_ATK", "ALLY"), unitAt("U_DEF", "ENEMY"));
    expect(result.outgoingMultiplier).toBe(1);
    expect(result.incomingMultiplier).toBe(1);
  });

  it("UT-R-DMG-04-002: sums the attacker's OUTGOING modifiers as signed ratios into 1 + total", () => {
    const attacker = unitAt("U_ATK", "ALLY");
    const withMods = holding(
      attacker,
      damageMod(attacker, 0.1, { direction: "OUTGOING", damageType: null }),
      damageMod(attacker, 0.25, { direction: "OUTGOING", damageType: null }),
    );
    expect(compose(withMods, unitAt("U_DEF", "ENEMY")).outgoingMultiplier).toBeCloseTo(1.35);
  });

  it("UT-R-DMG-04-003: sums the defender's INCOMING modifiers and ignores the attacker's INCOMING ones", () => {
    const attacker = unitAt("U_ATK", "ALLY");
    const defender = unitAt("U_DEF", "ENEMY");
    const result = compose(
      holding(attacker, damageMod(attacker, -0.9, { direction: "INCOMING", damageType: null })),
      holding(defender, damageMod(defender, -0.3, { direction: "INCOMING", damageType: null })),
    );
    expect(result.outgoingMultiplier).toBe(1);
    expect(result.incomingMultiplier).toBeCloseTo(0.7);
  });

  it("UT-R-DMG-04-004: applies a typed modifier only when the hit's damageType matches", () => {
    const defender = unitAt("U_DEF", "ENEMY");
    const withEnOnly = holding(
      defender,
      damageMod(defender, -0.5, { direction: "INCOMING", damageType: "EN" }),
    );
    const attacker = unitAt("U_ATK", "ALLY");
    expect(compose(attacker, withEnOnly, { damageType: "EN" }).incomingMultiplier).toBeCloseTo(0.5);
    expect(compose(attacker, withEnOnly, { damageType: "PHYSICAL" }).incomingMultiplier).toBe(1);
  });

  it("UT-R-DMG-04-005: clamps a multiplier that would fall below 0 to exactly 0", () => {
    const defender = unitAt("U_DEF", "ENEMY");
    const withMods = holding(
      defender,
      damageMod(defender, -0.8, { direction: "INCOMING", damageType: null }),
      damageMod(defender, -0.7, { direction: "INCOMING", damageType: null }),
    );
    expect(compose(unitAt("U_ATK", "ALLY"), withMods).incomingMultiplier).toBe(0);
  });

  it("UT-R-DMG-03-001: damageReductionIgnoreRate scales down only the negative INCOMING modifiers", () => {
    const defender = unitAt("U_DEF", "ENEMY");
    const withMods = holding(
      defender,
      damageMod(defender, -0.4, { direction: "INCOMING", damageType: null }),
      damageMod(defender, 0.2, { direction: "INCOMING", damageType: null }),
    );
    // -0.4 * (1 - 0.5) + 0.2 = 0.0 -> multiplier 1.0 (the +0.2 increase is untouched)
    expect(
      compose(unitAt("U_ATK", "ALLY"), withMods, { damageReductionIgnoreRate: 0.5 })
        .incomingMultiplier,
    ).toBeCloseTo(1);
  });

  it("UT-R-DMG-03-002: damageReductionIgnoreRate of 1 removes the reduction entirely, and 0 leaves it intact", () => {
    const defender = unitAt("U_DEF", "ENEMY");
    const withMods = holding(
      defender,
      damageMod(defender, -0.35, { direction: "INCOMING", damageType: null }),
    );
    const attacker = unitAt("U_ATK", "ALLY");
    expect(
      compose(attacker, withMods, { damageReductionIgnoreRate: 1 }).incomingMultiplier,
    ).toBeCloseTo(1);
    expect(
      compose(attacker, withMods, { damageReductionIgnoreRate: 0 }).incomingMultiplier,
    ).toBeCloseTo(0.65);
  });

  it("UT-R-DMG-03-003: damageReductionIgnoreRate never touches negative OUTGOING modifiers on the attacker", () => {
    const attacker = unitAt("U_ATK", "ALLY");
    const withMods = holding(
      attacker,
      damageMod(attacker, -1, { direction: "OUTGOING", damageType: null }),
    );
    expect(
      compose(withMods, unitAt("U_DEF", "ENEMY"), { damageReductionIgnoreRate: 1 })
        .outgoingMultiplier,
    ).toBe(0);
  });

  it("UT-R-DMG-04-006: a UNIT_STATE condition on the effect owner gates the modifier by the owner's own HP ratio", () => {
    const defender = unitAt("U_DEF", "ENEMY");
    const modifier: DamageModifierState = {
      direction: "INCOMING",
      damageType: null,
      condition: {
        kind: "UNIT_STATE",
        unit: "EFFECT_OWNER",
        field: "HP_RATIO",
        op: "GTE",
        value: 0.65,
      },
    };
    const healthy = holding(withCurrentHp(defender, 70), damageMod(defender, -0.3, modifier));
    const wounded = holding(withCurrentHp(defender, 64), damageMod(defender, -0.3, modifier));
    const attacker = unitAt("U_ATK", "ALLY");
    expect(compose(attacker, healthy).incomingMultiplier).toBeCloseTo(0.7);
    expect(compose(attacker, wounded).incomingMultiplier).toBe(1);
  });

  it("UT-R-DMG-04-017 [R-DMG-04, R-ATR-04] (Issue #687): a UNIT_STATE ATTRIBUTE condition is existentially quantified over the referenced unit's main attribute and subAttribute", () => {
    const defender = unitAt("U_DEF", "ENEMY");
    const modifier: DamageModifierState = {
      direction: "INCOMING",
      damageType: null,
      condition: {
        kind: "UNIT_STATE",
        unit: "OPPONENT",
        field: "ATTRIBUTE",
        op: "EQ",
        value: "AGGRESSIVE",
      },
    };
    const withMod = holding(defender, damageMod(defender, -0.3, modifier));
    const subAttributeAttacker = {
      ...unitAt("U_ATK", "ALLY"),
      attribute: "SHY",
      subAttribute: "AGGRESSIVE",
    } as const;
    const nonMatchingAttacker = { ...unitAt("U_ATK", "ALLY"), attribute: "SHY" } as const;
    expect(compose(subAttributeAttacker, withMod).incomingMultiplier).toBeCloseTo(0.7);
    expect(compose(nonMatchingAttacker, withMod).incomingMultiplier).toBe(1);
  });

  it("UT-R-DMG-04-007: a UNIT_HAS_MARKER condition on OPPONENT gates the modifier by the attacker's markers", () => {
    const defender = unitAt("U_DEF", "ENEMY");
    const modifier: DamageModifierState = {
      direction: "INCOMING",
      damageType: null,
      condition: {
        kind: "UNIT_HAS_MARKER",
        unit: "OPPONENT",
        markerId: createMarkerId("MARKER_UKIASHI"),
      },
    };
    const guarded = holding(defender, damageMod(defender, -0.4, modifier));
    const plainAttacker = unitAt("U_ATK", "ALLY");
    const markedAttacker = {
      ...plainAttacker,
      markers: markerHoldingsOf([markerOn(plainAttacker, "MARKER_UKIASHI")]),
    };
    expect(compose(markedAttacker, guarded).incomingMultiplier).toBeCloseTo(0.6);
    expect(compose(plainAttacker, guarded).incomingMultiplier).toBe(1);
  });

  it("UT-R-DMG-04-018 [R-EFF-10]: a UNIT_HAS_MARKER countCondition totals every grant instance of the same markerId", () => {
    const defender = unitAt("U_DEF", "ENEMY");
    const modifier: DamageModifierState = {
      direction: "INCOMING",
      damageType: null,
      condition: {
        kind: "UNIT_HAS_MARKER",
        unit: "OPPONENT",
        markerId: createMarkerId("MARKER_UKIASHI"),
        countCondition: { op: "GTE", value: 2 },
      },
    };
    const guarded = holding(defender, damageMod(defender, -0.4, modifier));
    const attacker = unitAt("U_ATK", "ALLY");
    const twoGrants = {
      ...attacker,
      markers: markerHoldingsOf([
        markerOn(attacker, "MARKER_UKIASHI"),
        {
          ...markerOn(attacker, "MARKER_UKIASHI"),
          markerInstanceId: createMarkerInstanceId("MI_2"),
        },
      ]),
    };
    expect(compose(twoGrants, guarded).incomingMultiplier).toBeCloseTo(0.6);
  });

  it("UT-R-DMG-04-021 [R-DMG-04, R-EFF-10]: UNIT_HAS_MARKERは所持を前提とし、未所持なら「2未満」のような比較でも成立しない", () => {
    const markerId = createMarkerId("MARKER_UKIASHI");
    const defender = unitAt("U_DEF", "ENEMY");
    const attacker = unitAt("U_ATK", "ALLY");
    const guarded = holding(
      defender,
      damageMod(defender, -0.4, {
        direction: "INCOMING",
        damageType: null,
        condition: {
          kind: "UNIT_HAS_MARKER",
          unit: "OPPONENT",
          markerId,
          countCondition: { op: "LT", value: 2 },
        },
      }),
    );
    const multiplierAt = (stackCount: number) =>
      compose(
        {
          ...attacker,
          markers: markerHoldingsOf([{ ...markerOn(attacker, "MARKER_UKIASHI"), stackCount }]),
        },
        guarded,
      ).incomingMultiplier;
    expect(compose(attacker, guarded).incomingMultiplier).toBe(1);
    expect(multiplierAt(0)).toBe(1);
    expect(multiplierAt(1)).toBeCloseTo(0.6);
    expect(multiplierAt(2)).toBe(1);
  });

  it("UT-R-DMG-04-008: an HP_RATIO_COMPARISON condition compares the two units in this hit", () => {
    const defender = unitAt("U_DEF", "ENEMY");
    const modifier: DamageModifierState = {
      direction: "INCOMING",
      damageType: null,
      // 「自分よりもHP割合が高い相手から攻撃された場合にのみ」
      condition: { kind: "HP_RATIO_COMPARISON", left: "OPPONENT", op: "GT", right: "EFFECT_OWNER" },
    };
    const wounded = holding(withCurrentHp(defender, 40), damageMod(defender, -0.1, modifier));
    const attacker = unitAt("U_ATK", "ALLY");
    expect(compose(attacker, wounded).incomingMultiplier).toBeCloseTo(0.9);
    expect(compose(withCurrentHp(attacker, 10), wounded).incomingMultiplier).toBe(1);
  });

  it("UT-R-DMG-04-019 (SR-318): an HP_RATIO_COMPARISON with evaluation ATTACK_START compares the attack-start ratios, not the current ones, while the default keeps comparing the current ratios", () => {
    const defender = unitAt("U_DEF", "ENEMY");
    const attacker = unitAt("U_ATK", "ALLY");
    const atStart = (condition: NonNullable<DamageModifierState["condition"]>) =>
      holding(
        withCurrentHp(defender, 40),
        damageMod(defender, -0.1, { direction: "INCOMING", damageType: null, condition }),
      );
    // 開始時は攻撃者の方が低い（攻撃者50%・本人80%）が、現在は攻撃者の方が高い。
    const startRatios = new Map([
      [attacker.battleUnitId, 0.5],
      [defender.battleUnitId, 0.8],
    ]);
    const fixed = atStart({
      kind: "HP_RATIO_COMPARISON",
      left: "OPPONENT",
      op: "GT",
      right: "EFFECT_OWNER",
      evaluation: "ATTACK_START",
    });
    const perHit = atStart({
      kind: "HP_RATIO_COMPARISON",
      left: "OPPONENT",
      op: "GT",
      right: "EFFECT_OWNER",
    });
    const withStart = (guarded: BattleUnit) =>
      composeDamageModifiers({
        attacker,
        defender: guarded,
        damageType: "PHYSICAL",
        damageReductionIgnoreRate: 0,
        attackStartHitPoints: { kind: "RECORDED", origin: DAMAGE_REFERENCE, ratios: startRatios },
      }).incomingMultiplier;
    expect(withStart(fixed)).toBe(1);
    expect(withStart(perHit)).toBeCloseTo(0.9);
    // 攻撃に属さないヒットは現在のHP割合で比べる。
    expect(compose(attacker, fixed).incomingMultiplier).toBeCloseTo(0.9);
  });

  describe("ATTACK_START without a usable record", () => {
    const attacker = unitAt("U_ATK", "ALLY");
    const defender = unitAt("U_DEF", "ENEMY");
    const guarded = (evaluation?: "ATTACK_START") =>
      holding(
        withCurrentHp(defender, 40),
        damageMod(defender, -0.1, {
          direction: "INCOMING",
          damageType: null,
          condition: {
            kind: "HP_RATIO_COMPARISON",
            left: "OPPONENT",
            op: "GT",
            right: "EFFECT_OWNER",
            ...(evaluation !== undefined ? { evaluation } : {}),
          },
        }),
      );
    const recorded = (
      ...ratios: readonly (readonly [BattleUnit, number])[]
    ): AttackStartHitPoints => ({
      kind: "RECORDED",
      origin: DAMAGE_REFERENCE,
      ratios: new Map(ratios.map(([unit, ratio]) => [unit.battleUnitId, ratio])),
    });

    it("UT-R-DMG-04-022: a hit whose record was omitted stops the battle when ATTACK_START is evaluated, naming the unit and the DAMAGE reference", () => {
      const omitted: AttackStartHitPoints = { kind: "NOT_REQUIRED", origin: DAMAGE_REFERENCE };
      const evaluate = () =>
        compose(attacker, guarded("ATTACK_START"), { attackStartHitPoints: omitted });
      expect(evaluate).toThrow(DomainValidationError);
      expect(evaluate).toThrow(/U_ATK.*skill-use-origin.*ACT_ORIGIN/);
      // 参照しない限り、省略そのものは正常。
      expect(
        compose(attacker, guarded(), { attackStartHitPoints: omitted }).incomingMultiplier,
      ).toBeCloseTo(0.9);
    });

    it("UT-R-DMG-04-023: a record that lacks one compared unit is an integrity error, while a recorded 0% is an ordinary value", () => {
      expect(() =>
        compose(attacker, guarded("ATTACK_START"), {
          attackStartHitPoints: recorded([attacker, 1]),
        }),
      ).toThrow(/U_DEF/);
      expect(
        compose(attacker, guarded("ATTACK_START"), {
          attackStartHitPoints: recorded([attacker, 0], [defender, 0.5]),
        }).incomingMultiplier,
      ).toBe(1);
    });
  });

  it("UT-R-DMG-04-016 (Issue #585, R-NUM-02): HP_RATIO_COMPARISON is a draw (GT is false) between two full-HP units even when one has a fractional combatStats.maximumHp", () => {
    const fractionalDefender = {
      ...unitAt("U_DEF", "ENEMY"),
      combatStats: { ...unitAt("U_DEF", "ENEMY").combatStats, maximumHp: 100.5 },
      currentHp: 100,
    };
    const modifier: DamageModifierState = {
      direction: "INCOMING",
      damageType: null,
      condition: { kind: "HP_RATIO_COMPARISON", left: "OPPONENT", op: "GT", right: "EFFECT_OWNER" },
    };
    const guarded = holding(fractionalDefender, damageMod(fractionalDefender, -0.1, modifier));
    const fullAttacker = unitAt("U_ATK", "ALLY");
    expect(compose(fullAttacker, guarded).incomingMultiplier).toBe(1);
  });

  it("UT-R-DMG-04-009: NOT/AND/OR compose the leaf conditions", () => {
    const defender = unitAt("U_DEF", "ENEMY");
    const modifier: DamageModifierState = {
      direction: "INCOMING",
      damageType: null,
      condition: {
        kind: "AND",
        conditions: [
          { kind: "TRUE" },
          {
            kind: "NOT",
            condition: {
              kind: "UNIT_STATE",
              unit: "OPPONENT",
              field: "HP_RATIO",
              op: "LT",
              value: 0.5,
            },
          },
        ],
      },
    };
    const guarded = holding(defender, damageMod(defender, -0.2, modifier));
    const attacker = unitAt("U_ATK", "ALLY");
    expect(compose(attacker, guarded).incomingMultiplier).toBeCloseTo(0.8);
    expect(compose(withCurrentHp(attacker, 10), guarded).incomingMultiplier).toBe(1);
  });

  it("UT-R-DMG-04-020 (R-EFF-05): NON_STACKABLE modifiers of one kind apply only the strongest, and only the applied one is reported for condition-gated consumption", () => {
    const attacker = unitAt("U_ATK", "ALLY");
    const condition = {
      kind: "UNIT_HAS_MARKER" as const,
      unit: "OPPONENT" as const,
      markerId: createMarkerId("MARKER_YUZAME"),
    };
    const gated = (magnitude: number): AppliedEffect => ({
      ...damageMod(unitAt("U_DEF", "ENEMY"), magnitude, {
        direction: "INCOMING",
        damageType: null,
        condition,
      }),
      kindKey: createEffectKindKey("KIND_GUARD"),
      duplicate: false,
      duration: {
        definition: {
          dispellable: true,
          linkedEffectGroupId: null,
          consumption: { kind: "INCOMING_HIT", maxCount: 1, onlyWhenConditionMet: true },
        },
        consumptionRemaining: 1,
      },
    });
    const first = gated(-0.25);
    const second = gated(-0.25);
    const stronger = gated(-0.4);
    const withAttackerMarker = {
      ...attacker,
      markers: markerHoldingsOf([markerOn(attacker, "MARKER_YUZAME")]),
    };

    const tied = compose(withAttackerMarker, holding(unitAt("U_DEF", "ENEMY"), first, second));
    // 同じ強さなら先に付与した1件だけが効き、消費もその1件だけ。
    expect(tied.incomingMultiplier).toBe(0.75);
    expect(tied.conditionMetIncomingEffectInstanceIds).toEqual([first.effectInstanceId]);

    const mixed = compose(withAttackerMarker, holding(unitAt("U_DEF", "ENEMY"), first, stronger));
    expect(mixed.incomingMultiplier).toBeCloseTo(0.6, 10);
    expect(mixed.conditionMetIncomingEffectInstanceIds).toEqual([stronger.effectInstanceId]);
  });

  it("UT-R-DMG-07-002: a damageThreshold modifier is excluded from the R-DMG-04 composition (it applies as a separate post-calculation multiplier)", () => {
    const defender = unitAt("U_DEF", "ENEMY");
    const guarded = holding(
      defender,
      damageMod(defender, -0.5, {
        direction: "INCOMING",
        damageType: null,
        damageThreshold: {
          op: "GT",
          formula: { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.2 },
        },
      }),
      damageMod(defender, -0.1, { direction: "INCOMING", damageType: null }),
    );
    const result = compose(unitAt("U_ATK", "ALLY"), guarded);
    expect(result.incomingMultiplier).toBeCloseTo(0.9);
  });
});

describe("composeDamageModifiers — guard (R-DMG-09)", () => {
  const guard = (
    unit: BattleUnit,
    magnitude: number,
    damageType: "PHYSICAL" | "EN" | null = null,
  ) => damageMod(unit, magnitude, { direction: "INCOMING", damageType, guard: true });

  it("UT-R-DMG-09-002: a guard is excluded from the additive INCOMING sum and becomes its own multiplier, 1 without any guard", () => {
    const defender = unitAt("U_DEF", "ENEMY");
    const none = compose(unitAt("U_ATK", "ALLY"), defender);
    expect(none.guardMultiplier).toBe(1);

    const result = compose(
      unitAt("U_ATK", "ALLY"),
      holding(
        defender,
        guard(defender, -0.2),
        damageMod(defender, -0.25, { direction: "INCOMING", damageType: null }),
      ),
    );
    expect(result.incomingMultiplier).toBe(0.75);
    expect(result.guardMultiplier).toBe(0.8);
  });

  it("UT-R-DMG-09-003: several guards multiply together (two 50% guards leave a quarter), and a 100% guard yields 0", () => {
    const defender = unitAt("U_DEF", "ENEMY");
    const two = compose(
      unitAt("U_ATK", "ALLY"),
      holding(defender, guard(defender, -0.5), guard(defender, -0.5)),
    );
    expect(two.guardMultiplier).toBe(0.25);
    expect(two.incomingMultiplier).toBe(1);

    const full = compose(unitAt("U_ATK", "ALLY"), holding(defender, guard(defender, -1)));
    expect(full.guardMultiplier).toBe(0);
  });

  it("UT-R-DMG-09-004: damageReductionIgnoreRate weakens only the additive reductions, never the guard", () => {
    const defender = unitAt("U_DEF", "ENEMY");
    const result = compose(
      unitAt("U_ATK", "ALLY"),
      holding(
        defender,
        guard(defender, -0.2),
        damageMod(defender, -0.25, { direction: "INCOMING", damageType: null }),
      ),
      { damageReductionIgnoreRate: 0.5 },
    );
    expect(result.incomingMultiplier).toBe(0.875);
    expect(result.guardMultiplier).toBe(0.8);
  });

  it("UT-R-DMG-09-005: a guard follows the same damageType, condition and NON_STACKABLE rules as other modifiers, including condition-gated consumption", () => {
    const attacker = unitAt("U_ATK", "ALLY");
    const defender = unitAt("U_DEF", "ENEMY");
    const physicalOnly = compose(attacker, holding(defender, guard(defender, -0.75, "PHYSICAL")), {
      damageType: "EN",
    });
    expect(physicalOnly.guardMultiplier).toBe(1);

    const condition = {
      kind: "UNIT_HAS_MARKER" as const,
      unit: "OPPONENT" as const,
      markerId: createMarkerId("MARKER_YUZAME"),
    };
    const gated = (magnitude: number): AppliedEffect => ({
      ...damageMod(defender, magnitude, {
        direction: "INCOMING",
        damageType: null,
        condition,
        guard: true,
      }),
      kindKey: createEffectKindKey("KIND_SELF_GUARD"),
      duplicate: false,
      duration: {
        definition: {
          dispellable: true,
          linkedEffectGroupId: null,
          consumption: { kind: "INCOMING_HIT", maxCount: 1, onlyWhenConditionMet: true },
        },
        consumptionRemaining: 1,
      },
    });
    const weaker = gated(-0.2);
    const stronger = gated(-0.3);
    const holder = holding(defender, weaker, stronger);

    const unmet = compose(attacker, holder);
    expect(unmet.guardMultiplier).toBe(1);
    expect(unmet.conditionMetIncomingEffectInstanceIds).toEqual([]);

    const met = compose(
      { ...attacker, markers: markerHoldingsOf([markerOn(attacker, "MARKER_YUZAME")]) },
      holder,
    );
    expect(met.guardMultiplier).toBe(0.7);
    expect(met.conditionMetIncomingEffectInstanceIds).toEqual([stronger.effectInstanceId]);
  });

  it("UT-R-DMG-09-019 [R-EFF-04, R-EFF-05]: a guard bound to its triggering skill use (countTriggerSkillUse) works only on hits of that skill use, and one bound elsewhere never shadows it in the NON_STACKABLE selection", () => {
    const attacker = unitAt("U_ATK", "ALLY");
    const defender = unitAt("U_DEF", "ENEMY");
    const boundTo = (triggerSkillUseId: string | undefined): AppliedEffect => ({
      ...guard(defender, -0.2),
      kindKey: createEffectKindKey("KIND_TRIGGER_ATTACK_GUARD"),
      duplicate: false,
      duration: {
        definition: {
          dispellable: true,
          linkedEffectGroupId: null,
          timeLimit: { unit: "SKILL_USE", count: 1, countTriggerSkillUse: true },
        },
        timeLimitRemaining: 1,
        ...(triggerSkillUseId !== undefined
          ? { triggerSkillUseId: createSkillUseId(triggerSkillUseId) }
          : {}),
      },
    });
    // 付与順で先の方が採用される同値の2件。先に付いた方は別のスキル使用に結びついている。
    const elsewhere = boundTo("B_1:skill-use:first");
    const here = boundTo("B_1:skill-use:second");
    const holder = holding(defender, elsewhere, here);

    expect(compose(attacker, holder, { skillUseId: "B_1:skill-use:second" }).guardMultiplier).toBe(
      0.8,
    );
    expect(compose(attacker, holder, { skillUseId: "B_1:skill-use:other" }).guardMultiplier).toBe(
      1,
    );
    // スキル使用の外のヒット（継続ダメージ等の経路）と、結びつく先の無い付与には効かない。
    expect(compose(attacker, holder).guardMultiplier).toBe(1);
    expect(
      compose(attacker, holding(defender, boundTo(undefined)), {
        skillUseId: "B_1:skill-use:second",
      }).guardMultiplier,
    ).toBe(1);
  });
});
