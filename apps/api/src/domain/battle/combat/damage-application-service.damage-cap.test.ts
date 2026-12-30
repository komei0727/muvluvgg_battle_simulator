import { describe, expect, it } from "vitest";
import { applyDamageAction } from "./damage-application-service.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import type { BattleUnit } from "../model/battle-unit.js";
import { createHitPoint } from "../model/resource-gauge.js";
import { createEffectInstanceId } from "../../shared/event-ids.js";
import { createBattleUnitId } from "../../shared/ids.js";
import { createEffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { FormulaDefinition } from "../../catalog/definitions/formula-definition.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";
import {
  unit,
  damageAction,
  hit,
  damageEventContext,
  freezeEffect,
  immunityEffect,
  incomingDamageModEffect,
} from "../../../testing/fixtures/damage-application.js";
import { reproduceDamageCalculated } from "../../../testing/audit/damage-calculated-identity.js";

/**
 * R-DMG-02: 「対象のHP×N%のダメージ。攻撃力×M%を上限とする」攻撃の上限は、すべての増減を
 * 掛け終えた最終ダメージへ掛ける。攻撃力10000・対象の最大HP100000で、30%なら30000、
 * 上限80%なら8000になる。
 */
const CAP: FormulaDefinition = {
  kind: "STAT_RATIO",
  source: { kind: "SKILL_SOURCE" },
  stat: "ATTACK",
  ratio: 0.8,
};

function attacker(overrides: Partial<BattleUnit> = {}, attack = 10000): BattleUnit {
  return { ...unit("ATTACKER", "ALLY", { attack, affinityBonus: 0.25 }), ...overrides };
}

function target(currentHp: number, ...effects: readonly AppliedEffect[]): BattleUnit {
  return {
    ...unit("TARGET", "ENEMY", { defense: 500, maximumHp: 100000 }),
    currentHp: createHitPoint(currentHp, 100000),
    appliedEffects: effects,
  };
}

function attackWith(
  source: BattleUnit,
  defender: BattleUnit,
  options: { readonly mode?: "PREVENTED" | "NORMAL"; readonly cap?: FormulaDefinition | null } = {},
) {
  const context = damageEventContext();
  const action = damageAction(options.mode ?? "PREVENTED");
  const cap = options.cap === undefined ? CAP : options.cap;
  const result = applyDamageAction(
    source,
    [hit("TARGET", 0)],
    {
      ...action,
      payload: {
        ...action.payload,
        formula: { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.3 },
        ...(cap === null ? {} : { damageCap: cap }),
      },
    },
    [source, defender],
    new SequenceRandomSource([0.99]),
    context,
  );
  const calculated = context.recorder.getEvents().find((e) => e.eventType === "DamageCalculated")!
    .payload as Record<string, unknown>;
  return { damage: result.hits[0]!.damage, calculated };
}

/** 被ダメージの閾値付き軽減（R-DMG-07）。どの入射ダメージでも成立する。 */
function thresholdReduction(magnitude: number): AppliedEffect {
  return {
    ...incomingDamageModEffect("THRESHOLD", "TARGET", magnitude),
    damageModifier: {
      direction: "INCOMING",
      damageType: null,
      damageThreshold: { op: "GTE", formula: { kind: "CONSTANT", value: 1 } },
    },
  };
}

function coverOnAttacker(guardRate: number): AppliedEffect {
  const coverId = createEffectActionDefinitionId("ACT_COVER");
  return {
    effectInstanceId: createEffectInstanceId("COVER"),
    effectActionDefinitionId: coverId,
    kindKey: effectKindKeyFromDefinitionId(coverId),
    duplicate: true,
    sourceUnitId: createBattleUnitId("ATTACKER"),
    targetUnitId: createBattleUnitId("ATTACKER"),
    magnitude: 0,
    categories: ["DEBUFF"],
    cover: {
      covererUnitId: createBattleUnitId("TARGET"),
      damageShareRate: 1,
      guardRate,
      actionKinds: ["DAMAGE"],
    },
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    appliedTurnNumber: 1,
  };
}

describe("damage cap on the final damage (R-DMG-02)", () => {
  it("UT-R-DMG-02-011: an amount above the cap stops at the cap, and a damage increase cannot push it past the cap", () => {
    expect(attackWith(attacker(), target(100000)).damage).toBe(8000);
    const boosted = attackWith(
      attacker(),
      target(100000, incomingDamageModEffect("VULN", "TARGET", 1)),
    );
    expect(boosted.damage).toBe(8000);
    expect(boosted.calculated).toMatchObject({
      incomingDamageMultiplier: 2,
      preTruncationDamage: 60000,
      damageCap: 8000,
      damageCapApplied: true,
      finalDamage: 8000,
    });
    expect(reproduceDamageCalculated(boosted.calculated).finalDamage).toBe(8000);
  });

  it("UT-R-DMG-02-012: every reduction is taken before the cap — the damage stays at the cap while the reduced amount is still above it", () => {
    const cases: readonly [string, BattleUnit, BattleUnit][] = [
      // 30000 × 0.5 = 15000 → 8000（上限へ先に掛けてから半減すると4000になる）。
      [
        "被ダメージ軽減",
        attacker(),
        target(100000, incomingDamageModEffect("REDUCTION", "TARGET", -0.5)),
      ],
      [
        "ガード",
        attacker(),
        target(100000, incomingDamageModEffect("GUARD", "TARGET", -0.5, { guard: true })),
      ],
      ["肩代わりの軽減", attacker({ appliedEffects: [coverOnAttacker(0.5)] }), target(100000)],
      ["閾値付き軽減", attacker(), target(100000, thresholdReduction(-0.5))],
    ];
    for (const [label, source, defender] of cases) {
      const { damage, calculated } = attackWith(source, defender);
      expect(damage, label).toBe(8000);
      expect(calculated["damageCapApplied"], label).toBe(true);
      expect(reproduceDamageCalculated(calculated).finalDamage, label).toBe(8000);
    }
  });

  it("UT-R-DMG-02-013: below the cap every modifier is reflected as is, including the amplification on breaking a freeze", () => {
    // 10000 × 0.3 = 3000。
    const plain = attackWith(attacker(), target(10000));
    expect(plain.damage).toBe(3000);
    expect(plain.calculated).toMatchObject({ damageCap: 8000, damageCapApplied: false });
    expect(
      attackWith(attacker(), target(10000, incomingDamageModEffect("UP", "TARGET", 0.5))).damage,
    ).toBe(4500);
    expect(
      attackWith(attacker(), target(10000, incomingDamageModEffect("DOWN", "TARGET", -0.5))).damage,
    ).toBe(1500);
    expect(attackWith(attacker(), target(10000, freezeEffect("FREEZE", "TARGET"))).damage).toBe(
      4500,
    );
    expect(attackWith(attacker(), target(100000, freezeEffect("FREEZE", "TARGET"))).damage).toBe(
      8000,
    );
  });

  it("UT-R-DMG-02-014 (boundary): the cap is truncated to an integer, never falls below the minimum 1 damage, and equality does not count as capped", () => {
    // 攻撃力10001 × 0.8 = 8000.8 → 8000。
    expect(attackWith(attacker({}, 10001), target(100000)).damage).toBe(8000);
    expect(
      attackWith(attacker(), target(100000), { cap: { kind: "CONSTANT", value: 0 } }).damage,
    ).toBe(1);
    const equal = attackWith(attacker(), target(10000), { cap: { kind: "CONSTANT", value: 3000 } });
    expect(equal.damage).toBe(3000);
    expect(equal.calculated["damageCapApplied"]).toBe(false);
  });

  it("UT-R-DMG-02-015: a damage immunity still makes the hit 0, and its threshold is compared with the capped damage", () => {
    const nullified = attackWith(attacker(), target(100000, immunityEffect("IMMUNITY", "TARGET")));
    expect(nullified.damage).toBe(0);
    expect(nullified.calculated).toMatchObject({ damageImmunityNullified: true, finalDamage: 0 });
    expect(reproduceDamageCalculated(nullified.calculated).finalDamage).toBe(0);

    // 上限前は30000、上限後は8000。「8000を超える一撃だけを防ぐ」結界は反応しない。
    const threshold = attackWith(
      attacker(),
      target(
        100000,
        immunityEffect("IMMUNITY", "TARGET", {
          damageThreshold: { op: "GT", formula: { kind: "CONSTANT", value: 8000 } },
        }),
      ),
    );
    expect(threshold.damage).toBe(8000);
  });

  it("UT-R-DMG-02-016 (negative): a DAMAGE without damageCap is not capped and does not carry the cap fields", () => {
    const { damage, calculated } = attackWith(attacker(), target(100000), { cap: null });
    expect(damage).toBe(30000);
    expect(calculated).not.toHaveProperty("damageCap");
    expect(calculated).not.toHaveProperty("damageCapApplied");
  });
});

describe("attribute affinity of hit point share damage (R-ATR-02, R-CRT-04)", () => {
  const favorable = (mode: "PREVENTED" | "NORMAL") =>
    attackWith(attacker(), { ...target(10000), attribute: "SHY" }, { mode, cap: null });

  it("UT-R-ATR-02-010 [R-CRT-04]: 「HP×N%分のダメージ」 ignores a favorable matchup and says so in the log", () => {
    const { damage, calculated } = favorable("PREVENTED");
    expect(damage).toBe(3000);
    expect(calculated).toMatchObject({
      attributeMultiplier: 1,
      isFavorableAttribute: true,
      attributeAffinityExcluded: true,
    });
  });

  it("UT-R-ATR-02-011 [R-CRT-04] (negative): 「消費分HP×N%のダメージ」 keeps the favorable multiplier", () => {
    const { damage, calculated } = favorable("NORMAL");
    expect(damage).toBe(3750);
    expect(calculated["attributeMultiplier"]).toBe(1.25);
    expect(calculated).not.toHaveProperty("attributeAffinityExcluded");
  });

  it("UT-R-ATR-02-012 [R-CRT-04] (negative): a SKILL_POWER attack that never crits keeps the favorable multiplier", () => {
    const context = damageEventContext();
    const source = attacker({}, 1500);
    const defender: BattleUnit = { ...target(100000), attribute: "SHY" };
    const result = applyDamageAction(
      source,
      [hit("TARGET", 0)],
      damageAction("PREVENTED"),
      [source, defender],
      new SequenceRandomSource([]),
      context,
    );
    expect(result.hits[0]!.damage).toBe(1250);
  });
});
