import { describe, expect, it } from "vitest";
import { applyDamageAction } from "./damage-application-service.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import type { BattleUnit } from "../model/battle-unit.js";
import { createEffectInstanceId } from "../../shared/event-ids.js";
import { createBattleUnitId } from "../../shared/ids.js";
import { createEffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";
import {
  unit,
  damageAction,
  hit,
  damageEventContext,
  incomingDamageModEffect,
} from "../../../testing/fixtures/damage-application.js";
import { reproduceDamageCalculated } from "../../../testing/audit/damage-calculated-identity.js";

/**
 * R-DMG-09: 自身へのガード（`APPLY_DAMAGE_MOD guard: true`）は被ダメージ補正の加算から外れ、
 * 肩代わり軽減と並ぶ独立倍率として丸め前のダメージへ掛かる。基礎ダメージは
 * 攻撃10010−防御10＝10000（威力1・相性なし・会心なし）。
 */
const ATTACKER = (): BattleUnit => unit("ATTACKER", "ALLY", { attack: 10010 });

function target(...effects: readonly AppliedEffect[]): BattleUnit {
  return {
    ...unit("TARGET", "ENEMY", { defense: 10, maximumHp: 100000 }),
    appliedEffects: effects,
  };
}

function attack(attacker: BattleUnit, defender: BattleUnit, piercingIgnore = 0) {
  const context = damageEventContext();
  const action = damageAction("PREVENTED");
  const result = applyDamageAction(
    attacker,
    [hit("TARGET", 0)],
    {
      ...action,
      payload: {
        ...action.payload,
        piercing: { ...action.payload.piercing, damageReductionIgnoreRate: piercingIgnore },
      },
    },
    [attacker, defender],
    new SequenceRandomSource([]),
    context,
  );
  const events = context.recorder.getEvents();
  const calculated = events.find((e) => e.eventType === "DamageCalculated")!.payload as Record<
    string,
    unknown
  >;
  const willBeApplied = events.find((e) => e.eventType === "DamageWillBeApplied")!
    .payload as Record<string, unknown>;
  return { damage: result.hits[0]!.damage, calculated, willBeApplied };
}

describe("self guard in the damage pipeline (R-DMG-09)", () => {
  it("UT-R-DMG-09-006: a 20% guard and a −25% reduction multiply (10000 → 6000, not the additive 5500) and DamageCalculated alone reproduces it", () => {
    const { damage, calculated, willBeApplied } = attack(
      ATTACKER(),
      target(
        incomingDamageModEffect("GUARD", "TARGET", -0.2, { guard: true }),
        incomingDamageModEffect("REDUCTION", "TARGET", -0.25),
      ),
    );
    expect(damage).toBe(6000);
    expect(calculated).toMatchObject({
      incomingDamageMultiplier: 0.75,
      guardMultiplier: 0.8,
      guardRate: 0,
      preTruncationDamage: 6000,
      finalDamage: 6000,
    });
    expect(willBeApplied).toMatchObject({ incomingDamageMultiplier: 0.75, guardMultiplier: 0.8 });
    expect(reproduceDamageCalculated(calculated).finalDamage).toBe(6000);
  });

  it("UT-R-DMG-09-007: an incoming +16.5% debuff and a 20% guard multiply (10000 × 1.165 × 0.8 = 9320)", () => {
    const { damage } = attack(
      ATTACKER(),
      target(
        incomingDamageModEffect("GUARD", "TARGET", -0.2, { guard: true }),
        incomingDamageModEffect("VULN", "TARGET", 0.165),
      ),
    );
    expect(damage).toBe(9320);
  });

  it("UT-R-DMG-09-008: damageReductionIgnoreRate halves only the reduction, not the guard (10000 × 0.875 × 0.8 = 7000)", () => {
    const { damage, calculated } = attack(
      ATTACKER(),
      target(
        incomingDamageModEffect("GUARD", "TARGET", -0.2, { guard: true }),
        incomingDamageModEffect("REDUCTION", "TARGET", -0.25),
      ),
      0.5,
    );
    expect(damage).toBe(7000);
    expect(calculated).toMatchObject({ incomingDamageMultiplier: 0.875, guardMultiplier: 0.8 });
  });

  it("UT-R-DMG-09-009: a cover guardRate and the coverer's own guard multiply (10000 × 0.5 × 0.8 = 4000)", () => {
    const coverId = createEffectActionDefinitionId("ACT_COVER");
    const cover: AppliedEffect = {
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
        guardRate: 0.5,
        actionKinds: ["DAMAGE"],
      },
      duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
      appliedTurnNumber: 1,
    };
    const { damage, calculated } = attack(
      { ...ATTACKER(), appliedEffects: [cover] },
      target(incomingDamageModEffect("GUARD", "TARGET", -0.2, { guard: true })),
    );
    expect(damage).toBe(4000);
    expect(calculated).toMatchObject({ guardRate: 0.5, guardMultiplier: 0.8 });
    expect(reproduceDamageCalculated(calculated).finalDamage).toBe(4000);
  });

  it("UT-R-DMG-09-010: without a guard the multiplier is 1, and a guard restricted to EN does not touch a PHYSICAL hit", () => {
    const none = attack(ATTACKER(), target());
    expect(none.calculated).toMatchObject({ guardMultiplier: 1 });
    const enOnly = attack(
      ATTACKER(),
      target(incomingDamageModEffect("GUARD", "TARGET", -0.75, { guard: true, damageType: "EN" })),
    );
    expect(enOnly.damage).toBe(10000);
  });

  it("UT-R-DMG-09-016: the final truncation and an R-DMG-07 threshold do not depend on the grant order of the guards (10% → 10% → 30% and 30% → 10% → 10% both give 5670)", () => {
    const guards = (rates: readonly number[]) =>
      rates.map((rate, index) =>
        incomingDamageModEffect(`GUARD_${index}`, "TARGET", -rate, { guard: true }),
      );
    for (const order of [
      [0.1, 0.1, 0.3],
      [0.3, 0.1, 0.1],
    ]) {
      const { damage, calculated } = attack(ATTACKER(), target(...guards(order)));
      expect(damage, order.join(",")).toBe(5670);
      expect(calculated["guardMultiplier"]).toBe(0.567);
      expect(reproduceDamageCalculated(calculated).finalDamage).toBe(5670);
    }

    // 入射ダメージ5670以上（最大HP100000×5.67%）で50%軽減する閾値付き補正は、
    // どちらの付与順でも成立する。
    const thresholdHalf: AppliedEffect = {
      ...incomingDamageModEffect("THRESHOLD", "TARGET", -0.5),
      damageModifier: {
        direction: "INCOMING",
        damageType: null,
        damageThreshold: {
          op: "GTE",
          formula: { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.0567 },
        },
      },
    };
    for (const order of [
      [0.1, 0.1, 0.3],
      [0.3, 0.1, 0.1],
    ]) {
      const { damage } = attack(ATTACKER(), target(...guards(order), thresholdHalf));
      expect(damage, order.join(",")).toBe(2835);
    }
  });

  it("UT-R-DMG-09-017: DamageCalculated keeps the exact guard ratio so the final damage is reproduced from the JSON log at an integer boundary (10000 × 0.799999999999999992 = 7999)", () => {
    const { damage, calculated } = attack(
      ATTACKER(),
      target(
        incomingDamageModEffect("GUARD_A", "TARGET", -0.2, { guard: true }),
        incomingDamageModEffect("GUARD_B", "TARGET", -1e-17, { guard: true }),
      ),
    );
    expect(damage).toBe(7999);
    // 記録用の`number`は丸められるが、計算に使った正確な倍率を10進の文字列で併せて持つ。
    expect(calculated["guardMultiplier"]).toBe(0.8);
    expect(calculated["guardMultiplierDecimal"]).toBe("0.799999999999999992");
    const fromJson = JSON.parse(JSON.stringify(calculated)) as Record<string, unknown>;
    expect(reproduceDamageCalculated(fromJson).finalDamage).toBe(7999);
  });
});
