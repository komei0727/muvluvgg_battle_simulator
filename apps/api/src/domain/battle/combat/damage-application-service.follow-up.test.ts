import { describe, expect, it } from "vitest";
import {
  applyDamageAction,
  type DamageEventContext,
  type FollowUpAttackCapture,
} from "./damage-application-service.js";
import { emptyFollowUpAttackCapture } from "./damage-event-context.js";
import {
  applyFollowUpAttacksSteps,
  type FollowUpAttackResult,
  type FollowUpAttackRider,
} from "./follow-up-attack.js";
import type { BattleUnit } from "../model/battle-unit.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import { createEffectInstanceId, type DomainEventId } from "../../shared/event-ids.js";
import { createBattleUnitId, type BattleUnitId } from "../../shared/ids.js";
import {
  createEffectActionDefinitionId,
  type EffectActionDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";
import { createHitPoint } from "../model/resource-gauge.js";
import {
  unit,
  damageAction,
  hit,
  hitCountEvasionEffect,
  damageEventContext,
  defeated,
  testConsumeEffectDuration,
} from "../../../testing/fixtures/damage-application.js";

/** R-INT-01 #5: `LETHAL_DAMAGE`で`remaining`回まで耐えるHP1の致死耐え。 */
function deathSurvivalEffect(id: string, holderId: string, remaining: number): AppliedEffect {
  const definitionId = createEffectActionDefinitionId("ACT_DEATH_SURVIVAL");
  return {
    effectInstanceId: createEffectInstanceId(id),
    effectActionDefinitionId: definitionId,
    kindKey: effectKindKeyFromDefinitionId(definitionId),
    duplicate: true,
    sourceUnitId: createBattleUnitId(holderId),
    targetUnitId: createBattleUnitId(holderId),
    magnitude: 0,
    categories: ["BUFF"],
    deathSurvival: {
      survivalHp: { kind: "CONSTANT", value: 1 },
      healAfterSurvival: null,
      healTiming: "ON_SURVIVAL",
    },
    duration: {
      definition: {
        consumption: { kind: "LETHAL_DAMAGE", maxCount: 5 },
        dispellable: true,
        linkedEffectGroupId: null,
      },
      consumptionRemaining: remaining,
    },
    appliedTurnNumber: 1,
  };
}

/**
 * R-FUP-01（Issue #474）: 追撃バフ（`isFollowUpAttack`）のライダー捕捉。
 * `applyDamageAction`は、AS/EXスキル使用側が`followUpAttackCapture`を渡した場合に
 * 限り、「命中判定へ到達したヒット」を基準にライダー・攻撃対象・命中/会心の集計を
 * 記録する。追撃自身の解決はDAMAGE区間の終わり（`follow-up-attack-service.ts`）。
 */
describe("applyDamageAction follow-up capture (R-FUP-01)", () => {
  const RIDER_DEFINITION_ID = createEffectActionDefinitionId("ACT_FOLLOW_UP_RIDER");

  function followUpRiderEffect(id: string, holderId: string, grantorId: string): AppliedEffect {
    return {
      effectInstanceId: createEffectInstanceId(id),
      effectActionDefinitionId: RIDER_DEFINITION_ID,
      kindKey: effectKindKeyFromDefinitionId(RIDER_DEFINITION_ID),
      duplicate: true,
      sourceUnitId: createBattleUnitId(grantorId),
      targetUnitId: createBattleUnitId(holderId),
      magnitude: 45,
      categories: ["BUFF"],
      isFollowUpAttack: true,
      duration: {
        definition: {
          consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 },
          dispellable: true,
          linkedEffectGroupId: null,
        },
        consumptionRemaining: 1,
      },
      appliedTurnNumber: 1,
    };
  }

  function contextWithCapture(): {
    context: DamageEventContext;
    capture: FollowUpAttackCapture;
  } {
    const capture = emptyFollowUpAttackCapture();
    const context = { ...damageEventContext(), followUpAttackCapture: capture };
    return { context, capture };
  }

  it("UT-R-FUP-01-001: records the holder's riders, attacked targets and applied/critical aggregation for hits that reach observation", () => {
    const { context, capture } = contextWithCapture();
    const attackerBase = unit("ATTACKER", "ALLY", { attack: 60 });
    const attacker: BattleUnit = {
      ...attackerBase,
      appliedEffects: [followUpRiderEffect("RIDER_1", "ATTACKER", "GRANTOR")],
    };
    const target = unit("TARGET", "ENEMY", { defense: 10, maximumHp: 500 });

    const result = applyDamageAction(
      attacker,
      [hit("TARGET", 0), hit("TARGET", 1)],
      damageAction("GUARANTEED"),
      [attacker, target],
      new SequenceRandomSource([]),
      context,
    );

    expect(result.hits.filter((h) => h.applied)).toHaveLength(2);
    expect([...capture.riders.keys()]).toEqual([createEffectInstanceId("RIDER_1")]);
    expect(capture.riders.get(createEffectInstanceId("RIDER_1"))).toMatchObject({
      effectActionDefinitionId: RIDER_DEFINITION_ID,
      sourceUnitId: createBattleUnitId("GRANTOR"),
      magnitude: 45,
    });
    // 同一対象への2ヒットは対象1件にまとまる。
    expect(capture.attackedTargetUnitIds).toEqual([createBattleUnitId("TARGET")]);
    expect(capture.anyApplied).toBe(true);
    expect([...capture.criticalTargetUnitIds]).toEqual([createBattleUnitId("TARGET")]);
  });

  it("UT-R-FUP-01-002: an all-evaded attack still captures the rider (NEXT_OUTGOING_ATTACK reached) but reports no applied hit and no critical", () => {
    const { context, capture } = contextWithCapture();
    const attackerBase = unit("ATTACKER", "ALLY", { attack: 60 });
    const attacker: BattleUnit = {
      ...attackerBase,
      appliedEffects: [followUpRiderEffect("RIDER_1", "ATTACKER", "GRANTOR")],
    };
    const targetBase = unit("TARGET", "ENEMY", { defense: 10 });
    const target: BattleUnit = {
      ...targetBase,
      appliedEffects: [hitCountEvasionEffect("EVADE", "TARGET", "EVASION", 2)],
    };

    const result = applyDamageAction(
      attacker,
      [hit("TARGET", 0)],
      damageAction("GUARANTEED"),
      [attacker, target],
      new SequenceRandomSource([0]),
      context,
    );

    expect(result.hits.some((h) => h.applied)).toBe(false);
    expect([...capture.riders.keys()]).toEqual([createEffectInstanceId("RIDER_1")]);
    expect(capture.attackedTargetUnitIds).toEqual([createBattleUnitId("TARGET")]);
    expect(capture.anyApplied).toBe(false);
    expect([...capture.criticalTargetUnitIds]).toEqual([]);
  });

  it("UT-R-FUP-01-003: a hit skipped for an already defeated target neither captures riders nor counts the target", () => {
    const { context, capture } = contextWithCapture();
    const attackerBase = unit("ATTACKER", "ALLY", { attack: 60 });
    const attacker: BattleUnit = {
      ...attackerBase,
      appliedEffects: [followUpRiderEffect("RIDER_1", "ATTACKER", "GRANTOR")],
    };
    const target = defeated(unit("TARGET", "ENEMY", { defense: 10 }));

    applyDamageAction(
      attacker,
      [hit("TARGET", 0)],
      damageAction(),
      [attacker, target],
      new SequenceRandomSource([]),
      context,
    );

    expect(capture.riders.size).toBe(0);
    expect(capture.attackedTargetUnitIds).toEqual([]);
    expect(capture.anyApplied).toBe(false);
  });
});

/**
 * R-FUP-01（Issue #474）: 追撃ヒットそのものの解決。命中・会心を独自判定せず
 * （乱数非消費）、付与時に確定したダメージを追加ダメージの式（R-DMG-10）で加え、onHitEffectを
 * ヒット適用対象へ付与する。
 */
describe("applyFollowUpAttacksSteps (R-FUP-01)", () => {
  const RIDER_DEFINITION_ID = createEffectActionDefinitionId("ACT_FOLLOW_UP_RIDER");

  function rider(overrides: Partial<FollowUpAttackRider> = {}): FollowUpAttackRider {
    return {
      effectActionDefinitionId: RIDER_DEFINITION_ID,
      sourceUnitId: createBattleUnitId("GRANTOR"),
      damageType: "EN",
      magnitude: 45,
      ...overrides,
    };
  }

  function drive(
    context: DamageEventContext,
    working: Map<BattleUnitId, BattleUnit>,
    attackerId: string,
    riders: readonly FollowUpAttackRider[],
    targetUnitIdSeeds: readonly string[],
    criticalTargetIds: readonly string[],
  ): FollowUpAttackResult {
    const gen = applyFollowUpAttacksSteps(
      context,
      working,
      new SequenceRandomSource([]),
      createBattleUnitId(attackerId),
      riders,
      targetUnitIdSeeds.map((id) => createBattleUnitId(id)),
      new Set(criticalTargetIds.map((id) => createBattleUnitId(id))),
      context.parentEventId,
    );
    let step = gen.next();
    while (!step.done) {
      step = gen.next(step.value.units);
    }
    return step.value;
  }

  it("UT-R-FUP-01-004: resolves one guaranteed non-critical hit per rider x target from the damage fixed at the grant (no random consumption)", () => {
    const context = damageEventContext();
    const attacker = unit("ATTACKER", "ALLY", { attack: 60 });
    const target = unit("TARGET", "ENEMY", { defense: 10, maximumHp: 500 });
    const working = new Map<BattleUnitId, BattleUnit>([
      [attacker.battleUnitId, attacker],
      [target.battleUnitId, target],
    ]);

    const result = drive(context, working, "ATTACKER", [rider()], ["TARGET"], []);

    expect(result.interrupted).toBe(false);
    const after = working.get(target.battleUnitId)!;
    // 付与時に確定した45。所持者の攻撃力60は防御力10を上回るため減衰しない。
    expect(after.currentHp).toBe(500 - 45);
    const damageCalculated = context.recorder
      .getEvents()
      .filter((event) => event.eventType === "DamageCalculated");
    expect(damageCalculated).toHaveLength(1);
    expect(damageCalculated[0]?.payload).toMatchObject({
      effectActionDefinitionId: RIDER_DEFINITION_ID,
      attackerAttack: 60,
      baseDamage: 45,
      skillPower: 1,
      criticalMultiplier: 1,
      finalDamage: 45,
      damageType: "EN",
    });
  });

  it("UT-R-FUP-01-005: an inherited critical multiplies by a fixed 1.5, not the holder's critical damage bonus, without consuming randomness", () => {
    const context = damageEventContext();
    const attacker = unit("ATTACKER", "ALLY", { attack: 60, criticalDamageBonus: 1 });
    const target = unit("TARGET", "ENEMY", { defense: 10, maximumHp: 500 });
    const working = new Map<BattleUnitId, BattleUnit>([
      [attacker.battleUnitId, attacker],
      [target.battleUnitId, target],
    ]);

    drive(context, working, "ATTACKER", [rider()], ["TARGET"], ["TARGET"]);

    const after = working.get(target.battleUnitId)!;
    // 45 × 1.5 = 67.5 → 67。
    expect(after.currentHp).toBe(500 - 67);
    const criticalChecks = context.recorder
      .getEvents()
      .filter((event) => event.eventType === "CriticalCheckResolved");
    expect(criticalChecks).toHaveLength(1);
    expect(criticalChecks[0]?.payload).toMatchObject({ mode: "GUARANTEED", result: true });
  });

  it("UT-R-FUP-01-018 (R-INT-01): settles the lethal survival used by a follow-up even when the chain defeats the attacker before the next target", () => {
    const context = damageEventContext();
    const attacker = unit("ATTACKER", "ALLY", { attack: 60 });
    const survivorBase = unit("TARGET_A", "ENEMY", { defense: 10, maximumHp: 500 });
    const survivor: BattleUnit = {
      ...survivorBase,
      currentHp: createHitPoint(10, 500),
      appliedEffects: [deathSurvivalEffect("SURVIVAL", "TARGET_A", 5)],
    };
    const other = unit("TARGET_B", "ENEMY", { defense: 10, maximumHp: 500 });
    const working = new Map<BattleUnitId, BattleUnit>([
      [attacker.battleUnitId, attacker],
      [survivor.battleUnitId, survivor],
      [other.battleUnitId, other],
    ]);
    const contextWithHooks: DamageEventContext = {
      ...context,
      consumeEffectDuration: testConsumeEffectDuration(context.recorder, new Map()),
      attackDeathSurvivals: new Map(),
      // 追撃の連鎖（反射など）が使用者を倒した状態を作る。
      grantFollowUpOnHitEffect: function* (_targetUnitId, _id, attackerUnitId, _source, units) {
        const knockedOut = units.map((candidate) =>
          candidate.battleUnitId === attackerUnitId
            ? { ...candidate, currentHp: createHitPoint(0, 500) }
            : candidate,
        );
        const injected = yield { events: [], units: knockedOut };
        return { units: injected ?? knockedOut, lastEventId: context.parentEventId };
      },
    };

    const result = drive(
      contextWithHooks,
      working,
      "ATTACKER",
      [rider({ onHitEffectActionDefinitionIds: [createEffectActionDefinitionId("ACT_KO")] })],
      ["TARGET_A", "TARGET_B"],
      [],
    );

    expect(result.interrupted).toBe(true);
    expect(working.get(createBattleUnitId("TARGET_A"))?.currentHp).toBe(1);
    expect(
      working
        .get(createBattleUnitId("TARGET_A"))
        ?.appliedEffects.find((effect) => effect.deathSurvival !== undefined)?.duration
        .consumptionRemaining,
    ).toBe(4);
  });

  it("UT-R-FUP-01-006: grants every onHitEffect, in declaration order, to targets the follow-up hit applied to, and skips already defeated targets entirely", () => {
    const context = damageEventContext();
    const attacker = unit("ATTACKER", "ALLY", { attack: 60 });
    const alive = unit("TARGET_A", "ENEMY", { defense: 10, maximumHp: 500 });
    const dead = defeated(unit("TARGET_B", "ENEMY", { defense: 10 }));
    const working = new Map<BattleUnitId, BattleUnit>([
      [attacker.battleUnitId, attacker],
      [alive.battleUnitId, alive],
      [dead.battleUnitId, dead],
    ]);
    const grantedCalls: {
      targetUnitId: BattleUnitId;
      onHitEffectActionDefinitionId: EffectActionDefinitionId;
      attackerUnitId: BattleUnitId;
      sourceUnitId: BattleUnitId | undefined;
    }[] = [];
    const contextWithHook: DamageEventContext = {
      ...context,
      grantFollowUpOnHitEffect: function* (
        targetUnitId,
        onHitEffectActionDefinitionId,
        attackerUnitId,
        sourceUnitId,
        units,
        parentEventId: DomainEventId,
      ) {
        grantedCalls.push({
          targetUnitId,
          onHitEffectActionDefinitionId,
          attackerUnitId,
          sourceUnitId,
        });
        // 実装hookと同じ「1件ごとにyieldする」規約に合わせた空step。
        const injected = yield { events: [], units };
        return { units: injected ?? units, lastEventId: parentEventId };
      },
    };

    drive(
      contextWithHook,
      working,
      "ATTACKER",
      [
        rider({
          onHitEffectActionDefinitionIds: [
            createEffectActionDefinitionId("ACT_SPEED_DOWN"),
            createEffectActionDefinitionId("ACT_SCAR_MARKER"),
          ],
        }),
      ],
      ["TARGET_A", "TARGET_B"],
      [],
    );

    expect(grantedCalls).toEqual([
      {
        targetUnitId: createBattleUnitId("TARGET_A"),
        onHitEffectActionDefinitionId: createEffectActionDefinitionId("ACT_SPEED_DOWN"),
        attackerUnitId: createBattleUnitId("ATTACKER"),
        sourceUnitId: createBattleUnitId("GRANTOR"),
      },
      {
        targetUnitId: createBattleUnitId("TARGET_A"),
        onHitEffectActionDefinitionId: createEffectActionDefinitionId("ACT_SCAR_MARKER"),
        attackerUnitId: createBattleUnitId("ATTACKER"),
        sourceUnitId: createBattleUnitId("GRANTOR"),
      },
    ]);
    // 戦闘不能対象にはヒットイベント自体を発行しない（`UnitBeingAttacked`は
    // R-ATM-03で効果処理の前段へ移ったため、ヒットの起点は`HitConfirmed`になる）。
    const attackedTargets = context.recorder
      .getEvents()
      .filter((event) => event.eventType === "HitConfirmed")
      .map((event) => event.targetUnitIds?.[0]);
    expect(attackedTargets).toEqual([createBattleUnitId("TARGET_A")]);
  });
});
