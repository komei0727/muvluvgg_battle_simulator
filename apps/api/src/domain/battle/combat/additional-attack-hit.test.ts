import { describe, expect, it } from "vitest";
import { applyDamageAction } from "./damage-application-service.js";
import { emptyFollowUpAttackCapture } from "./damage-event-context.js";
import { applyFollowUpAttacksSteps } from "./follow-up-attack.js";
import type { BattleUnit } from "../model/battle-unit.js";
import {
  effectKindKeyFromDefinitionId,
  SUBUNIT_PROVIDER_ATTACK_KEY,
  type AppliedEffect,
} from "../model/applied-effect.js";
import { createEffectInstanceId } from "../../shared/event-ids.js";
import { createBattleUnitId } from "../../shared/ids.js";
import { createEffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { DamageType } from "../../catalog/definitions/catalog-enums.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";
import { reproduceDamageCalculated } from "../../../testing/audit/damage-calculated-identity.js";
import {
  attackDamageBonusEffect,
  criticalStatusEffect,
  damageAction,
  damageEventContext,
  hit,
  incomingDamageModEffect,
  skillPowerBonusEffect,
  skillPowerModifierEffect,
  unit,
} from "../../../testing/fixtures/damage-application.js";

/**
 * 「ダメージを追加する」3種（サブユニット R-SUB-02・追撃 R-FUP-01・攻撃時追加攻撃 R-DMG-06）が
 * 同じ計算（R-DMG-10）になることを、3種を同じ条件で並べて固定する。
 *
 * 付与者の付与時の攻撃力 × 倍率（＝減衰前の基本ダメージ）は、どの種類も付与時に確定した値
 * として保持者の効果が持つ。ここではその値を`granted`で直接渡す。
 */
type Kind = "SUBUNIT" | "FOLLOW_UP" | "ATTACK_BONUS";

const KINDS: readonly Kind[] = ["SUBUNIT", "FOLLOW_UP", "ATTACK_BONUS"];
const SUBUNIT_MULTIPLIER = 0.1;

function additionalDamageEffect(
  kind: Kind,
  granted: number,
  damageType?: DamageType,
): AppliedEffect {
  if (kind === "ATTACK_BONUS") {
    return attackDamageBonusEffect("ADDITIONAL", "ATTACKER", granted);
  }
  const definitionId = createEffectActionDefinitionId(`ACT_${kind}`);
  const common = {
    effectInstanceId: createEffectInstanceId("ADDITIONAL"),
    effectActionDefinitionId: definitionId,
    kindKey: effectKindKeyFromDefinitionId(definitionId),
    duplicate: true,
    sourceUnitId: createBattleUnitId("GRANTOR"),
    targetUnitId: createBattleUnitId("ATTACKER"),
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    appliedTurnNumber: 1,
  } as const;
  if (kind === "FOLLOW_UP") {
    return { ...common, magnitude: granted, categories: ["BUFF"], isFollowUpAttack: true };
  }
  return {
    ...common,
    magnitude: 1,
    categories: ["SUBUNIT"],
    subUnit: {
      durability: 1,
      additionalDamage: {
        formula: {
          kind: "SUBUNIT_ADDITIONAL_DAMAGE",
          ownerAttack: "CURRENT_ATTACK",
          providerAttack: "SOURCE_SNAPSHOT_ATTACK",
          skillMultiplier: SUBUNIT_MULTIPLIER,
          targetDefense: "TARGET_CURRENT_DEFENSE",
        },
        ...(damageType !== undefined ? { damageType } : {}),
      },
    },
    snapshot: { [SUBUNIT_PROVIDER_ATTACK_KEY]: granted / SUBUNIT_MULTIPLIER },
  };
}

function outgoing(magnitude: number, damageType: DamageType | null = null): AppliedEffect {
  const definitionId = createEffectActionDefinitionId(`ACT_OUTGOING_${damageType ?? "ANY"}`);
  return {
    effectInstanceId: createEffectInstanceId(`OUTGOING_${damageType ?? "ANY"}`),
    effectActionDefinitionId: definitionId,
    kindKey: effectKindKeyFromDefinitionId(definitionId),
    duplicate: true,
    targetUnitId: createBattleUnitId("ATTACKER"),
    magnitude,
    categories: ["DAMAGE_MOD"],
    damageModifier: { direction: "OUTGOING", damageType },
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    appliedTurnNumber: 1,
  };
}

interface Scenario {
  readonly granted: number;
  readonly damageType?: DamageType;
  readonly attacker?: Parameters<typeof unit>[2];
  readonly attackerEffects?: readonly AppliedEffect[];
  readonly target?: Parameters<typeof unit>[2];
  readonly targetEffects?: readonly AppliedEffect[];
  /** `rolls`省略時は全ヒットを会心／非会心に固定する。 */
  readonly critical?: boolean;
  /** 会心率50%のヒット列と、その乱数列（0は会心、0.9は非会心）。 */
  readonly hits?: readonly string[];
  readonly rolls?: readonly number[];
}

type Calculation = Readonly<Record<string, unknown>>;

/** 元の攻撃と追加ダメージを解決し、追加ダメージの`DamageCalculated`を対象IDごとに返す。 */
function additionalDamage(kind: Kind, scenario: Scenario): ReadonlyMap<string, Calculation> {
  const effect = additionalDamageEffect(kind, scenario.granted, scenario.damageType);
  const attacker: BattleUnit = {
    ...unit("ATTACKER", "ALLY", {
      attack: 100_000,
      ...(scenario.rolls !== undefined ? { criticalRate: 0.5 } : {}),
      ...scenario.attacker,
    }),
    appliedEffects: [effect, ...(scenario.attackerEffects ?? [])],
  };
  const hits = scenario.hits ?? ["TARGET"];
  const targets = [...new Set(hits)].map((id) => ({
    ...unit(id, "ENEMY", { defense: 50_000, maximumHp: 100_000_000, ...scenario.target }),
    appliedEffects: scenario.targetEffects ?? [],
  }));
  const capture = emptyFollowUpAttackCapture();
  const context = { ...damageEventContext(), followUpAttackCapture: capture };
  const mode =
    scenario.rolls !== undefined
      ? "NORMAL"
      : scenario.critical === true
        ? "GUARANTEED"
        : "PREVENTED";
  const original = applyDamageAction(
    attacker,
    hits.map((id, index) => hit(id, index)),
    damageAction(mode),
    [attacker, ...targets],
    // 追加ダメージは乱数を消費しない。余分に引けば列が尽きて失敗する。
    new SequenceRandomSource(scenario.rolls ?? []),
    context,
  );
  if (kind === "FOLLOW_UP") {
    const gen = applyFollowUpAttacksSteps(
      context,
      new Map(original.units.map((each) => [each.battleUnitId, each])),
      new SequenceRandomSource([]),
      attacker.battleUnitId,
      [...capture.riders.values()].map((rider) => ({ ...rider, damageType: "EN" as const })),
      capture.attackedTargetUnitIds,
      capture.criticalTargetUnitIds,
      original.lastEventId,
    );
    let step = gen.next();
    while (!step.done) {
      step = gen.next(step.value.units);
    }
  }
  return new Map(
    context.recorder
      .getEvents()
      .filter((event) => event.eventType === "DamageCalculated")
      .map((event) => event.payload as unknown as Calculation)
      .filter((payload) => payload["effectActionDefinitionId"] === effect.effectActionDefinitionId)
      .map((payload) => [String(payload["targetUnitId"]), payload]),
  );
}

function single(kind: Kind, scenario: Scenario): Calculation {
  const calculation = additionalDamage(kind, scenario).get("TARGET");
  if (calculation === undefined) {
    throw new Error(`${kind} did not add a hit`);
  }
  return calculation;
}

describe("additional damage shared by sub-units, follow-ups and attack bonuses (R-DMG-10)", () => {
  it.each(KINDS)(
    "UT-R-DMG-10-001 [R-DMG-10, R-SUB-02, R-FUP-01, R-DMG-06]: %s multiplies the granted base by the holder's affinity, the holder's outgoing and the target's incoming modifiers, and a fixed 1.5 critical",
    (kind) => {
      const calculation = single(kind, {
        granted: 10_000,
        // R-ATR-01: アグレッシブはシャイに有利。
        attacker: { attribute: "AGGRESSIVE", affinityBonus: 0.25 },
        attackerEffects: [outgoing(0.2)],
        target: { attribute: "SHY" },
        targetEffects: [incomingDamageModEffect("INCOMING", "TARGET", 0.1)],
        critical: true,
      });

      expect(calculation).toMatchObject({
        baseDamage: 10_000,
        skillPower: 1,
        attributeMultiplier: 1.25,
        isFavorableAttribute: true,
        outgoingDamageMultiplier: 1.2,
        incomingDamageMultiplier: 1.1,
        criticalMultiplier: 1.5,
        finalDamage: 24_750,
      });
      // ログの内訳を掛け合わせると最終ダメージになる。
      expect(reproduceDamageCalculated(calculation).finalDamage).toBe(24_750);
    },
  );

  it.each(KINDS)(
    "UT-R-DMG-10-002 [R-DMG-10, R-CRT-02]: %s keeps the critical multiplier at 1.5 whatever the holder's critical damage is",
    (kind) => {
      for (const criticalDamageBonus of [0, 0.5, 1.2]) {
        expect(
          single(kind, { granted: 10_000, attacker: { criticalDamageBonus }, critical: true }),
        ).toMatchObject({ criticalMultiplier: 1.5, finalDamage: 15_000 });
      }
    },
  );

  it.each(KINDS)(
    "UT-R-DMG-10-003 [R-DMG-10, R-CRT-03]: %s follows the original attack per target — critical when any hit on that target was critical, otherwise not",
    (kind) => {
      const calculations = additionalDamage(kind, {
        granted: 10_000,
        hits: ["MIXED", "MIXED", "NONE", "NONE"],
        rolls: [0.9, 0, 0.9, 0.9],
      });

      expect(calculations.get("MIXED")).toMatchObject({
        criticalMultiplier: 1.5,
        finalDamage: 15_000,
      });
      expect(calculations.get("NONE")).toMatchObject({
        criticalMultiplier: 1,
        finalDamage: 10_000,
      });
    },
  );

  it.each(KINDS)(
    "UT-R-DMG-10-004 [R-DMG-10, R-CRT-03]: %s never becomes critical by the holder's guarantee alone, nor against a prevention",
    (kind) => {
      expect(
        single(kind, {
          granted: 10_000,
          attackerEffects: [criticalStatusEffect("GUARANTEE", "ATTACKER", "CRITICAL_GUARANTEE")],
          critical: false,
        }),
      ).toMatchObject({ criticalMultiplier: 1 });
      expect(
        single(kind, {
          granted: 10_000,
          attackerEffects: [criticalStatusEffect("PREVENTION", "ATTACKER", "CRITICAL_PREVENTION")],
          critical: true,
        }),
      ).toMatchObject({ criticalMultiplier: 1 });
    },
  );

  it.each(KINDS)(
    "UT-R-DMG-10-005 [R-DMG-10, Q-EFF-04]: %s subtracts the shortfall only while the holder's attack is below the target's defense",
    (kind) => {
      const damageAt = (attack: number, defense: number) =>
        single(kind, { granted: 15_000, attacker: { attack }, target: { defense } })["finalDamage"];

      expect(damageAt(100_000, 110_000)).toBe(5_000);
      expect(damageAt(100_000, 100_001)).toBe(14_999);
      expect(damageAt(100_000, 100_000)).toBe(15_000);
      // 上回っている間は、どちらを変えても基本ダメージは変わらない。
      expect(damageAt(200_000, 100_000)).toBe(15_000);
      expect(damageAt(100_000, 1)).toBe(15_000);
    },
  );

  it.each(KINDS)(
    "UT-R-DMG-10-006 [R-DMG-10, Q-EFF-04, R-DMG-02]: %s attenuates before multiplying, and never falls below 1",
    (kind) => {
      expect(
        single(kind, {
          granted: 15_000,
          attacker: { attack: 100_000, attribute: "AGGRESSIVE", affinityBonus: 0.25 },
          attackerEffects: [outgoing(0.2)],
          target: { defense: 110_000, attribute: "SHY" },
          critical: true,
        }),
      ).toMatchObject({ baseDamage: 5_000, finalDamage: 11_250 });
      expect(
        single(kind, {
          granted: 15_000,
          attacker: { attack: 100_000 },
          target: { defense: 115_000 },
        }),
      ).toMatchObject({ baseDamage: 0, finalDamage: 1 });
      expect(
        single(kind, {
          granted: 15_000,
          attacker: { attack: 100_000 },
          target: { defense: 200_000 },
        }),
      ).toMatchObject({ baseDamage: -85_000, finalDamage: 1 });
    },
  );

  it.each(KINDS)(
    "UT-R-DMG-10-009 [R-DMG-10, R-DMG-09, R-DMG-02]: %s with a negative attenuated base still deals 1 to a target holding a guard",
    (kind) => {
      const calculation = single(kind, {
        granted: 15_000,
        attacker: { attack: 100_000 },
        target: { defense: 120_000 },
        targetEffects: [incomingDamageModEffect("GUARD", "TARGET", -0.5, { guard: true })],
      });
      expect(calculation).toMatchObject({
        baseDamage: -5_000,
        guardMultiplier: 0.5,
        preTruncationDamage: -2_500,
        finalDamage: 1,
      });
      expect(reproduceDamageCalculated(calculation).finalDamage).toBe(1);
    },
  );

  it.each(KINDS)(
    "UT-R-DMG-10-007 [R-DMG-10, R-DMG-08]: %s ignores the holder's skill power modifiers",
    (kind) => {
      expect(
        single(kind, {
          granted: 10_000,
          attackerEffects: [
            skillPowerModifierEffect("POWER_MOD", "ATTACKER", -0.75),
            skillPowerBonusEffect("POWER_BONUS", "ATTACKER", 0.5),
          ],
        }),
      ).toMatchObject({
        skillPowerBonus: 0,
        skillPowerAfterBonus: 1,
        skillPowerMultiplier: 1,
        finalDamage: 10_000,
      });
    },
  );

  it("UT-R-SUB-02-025 [R-SUB-02, R-DMG-04, R-DMG-10]: a sub-unit declaring EN on a physical attack takes the holder's EN modifier and not the physical one", () => {
    expect(
      single("SUBUNIT", {
        granted: 10_000,
        damageType: "EN",
        attackerEffects: [outgoing(0.5, "PHYSICAL"), outgoing(0.2, "EN")],
      }),
    ).toMatchObject({ damageType: "EN", outgoingDamageMultiplier: 1.2, finalDamage: 12_000 });
  });
});

/**
 * 複合戦術演習の実機動画から、同じ場面のほかの数値で入力を特定できたもの。実機は整数にする
 * 位置がこの計算と違うため、期待値はこの計算の結果とし、実機の値とは数点の差がある。
 */
describe("additional damage measured on the real game (R-DMG-10)", () => {
  const MERU_ATTACK = 58_339.75;
  const wishStar = (buffRatio: number, turn: number) =>
    (MERU_ATTACK * buffRatio + 1_500 * turn) * 0.1;
  const breakIncoming = incomingDamageModEffect("BREAK", "TARGET", 0.075);
  const favorable = (affinityBonus: number) =>
    ({ attribute: "AGGRESSIVE", affinityBonus }) as const;

  it.each([
    {
      label: "wish star held by Ratorowa, critical — 14,729 on the real game",
      kind: "SUBUNIT",
      scenario: {
        granted: 6_946.58,
        attacker: favorable(0.315),
        target: { attribute: "SHY" },
        targetEffects: [breakIncoming],
        critical: true,
      },
      expected: 14_729,
    },
    ...(
      [
        [1.265, 2, 10_319, "10,320"],
        [1.165, 3, 9_737, "9,737"],
        [1.265, 4, 10_723, "10,723"],
      ] as const
    ).map(([buffRatio, turn, expected, real]) => ({
      label: `wish star held by Shirana — ${real} on the real game`,
      kind: "SUBUNIT" as const,
      scenario: {
        granted: wishStar(buffRatio, turn),
        attacker: favorable(0.25),
        target: { attribute: "SHY" as const },
        targetEffects: [breakIncoming],
      },
      expected,
    })),
    ...(
      [
        [1.265, 2, 11_516, "11,519"],
        [1.165, 3, 10_642, "10,645"],
        [1.265, 4, 12_121, "12,123"],
      ] as const
    ).map(([buffRatio, turn, expected, real]) => ({
      label: `wish star held by Shirana below the defense, critical — ${real} on the real game`,
      kind: "SUBUNIT" as const,
      scenario: {
        granted: wishStar(buffRatio, turn),
        attacker: { ...favorable(0.25), attack: 153_198.75 },
        target: { attribute: "SHY" as const, defense: 155_165.14 },
        targetEffects: [breakIncoming],
        critical: true,
      },
      expected,
    })),
    {
      label: "Suiran's follow-up, critical — 99,245 on the real game",
      kind: "FOLLOW_UP",
      scenario: {
        granted: 94_045.5365 * 1.14 * 0.3588,
        attackerEffects: [outgoing(0.6)],
        targetEffects: [breakIncoming],
        critical: true,
      },
      expected: 99_246,
    },
    ...([false, true] as const).map((critical) => ({
      label: `Elena's bonus held by Kotoha, ${critical ? "critical — 60,647" : "not critical — 40,431"} on the real game`,
      kind: "ATTACK_BONUS" as const,
      scenario: {
        granted: 86_015.392575 * 1.1 * 0.15,
        attackerEffects: [outgoing(0.605)],
        targetEffects: [incomingDamageModEffect("INCOMING", "TARGET", 0.775)],
        critical,
      },
      expected: critical ? 60_649 : 40_432,
    })),
  ] satisfies readonly {
    label: string;
    kind: Kind;
    scenario: Scenario;
    expected: number;
  }[])("UT-R-DMG-10-008 [R-DMG-10]: $label", ({ kind, scenario, expected }) => {
    expect(single(kind, { target: { defense: 100_000 }, ...scenario })["finalDamage"]).toBe(
      expected,
    );
  });
});
