import { describe, expect, it } from "vitest";
import {
  attackDamageBonusEffect,
  evasionEffect,
} from "../../../testing/fixtures/damage-application.js";
import { testBattleUnit } from "../../../testing/fixtures/battle-actors.js";
import { resolveSkillUse } from "../../../testing/fixtures/indexed-resolution.js";
import { testMarker } from "../../../testing/fixtures/markers.js";
import { testUnitDefinition } from "../../../testing/fixtures/unit-definitions.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";
import { createEffectActionDefinition } from "../../catalog/definitions/effect-action-definition-factory.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import {
  createEffectActionDefinitionId,
  createMarkerId,
} from "../../catalog/definitions/catalog-ids.js";
import { createSkillDefinition } from "../../catalog/definitions/skill-definition.js";
import { createActionId, createEffectInstanceId } from "../../shared/event-ids.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import { EventRecorder } from "../events/event-recorder.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import type { BattleUnit } from "../model/battle-unit.js";
import { markerHoldingsOf, markerStackTotal } from "../model/marker-holdings.js";

/**
 * R-SKL-03: `DAMAGE.selfMarkerHits`は、使用者が持つマーカーを1つ消費するごとに、本体と違う
 * 威力のヒットを同じDAMAGEの末尾へ足す。攻撃力100・防御力0・本体2ヒット（威力1）・
 * 追加ヒット（威力0.5、2つまで）で、1ヒットのダメージは本体100・追加50になる。
 */
describe("DAMAGE selfMarkerHits via resolveSkillUse (R-SKL-03)", () => {
  const DAMAGE_ID = "ACT_TEST_GIFT_DAMAGE";
  const DEFENSE_DOWN_ID = "ACT_TEST_GIFT_DEFENSE_DOWN";
  const MARKER = "MARKER_TEST_GIFT";
  const EVADE = 0.1;
  const HIT = 0.9;

  interface RunOptions {
    readonly stacks: number;
    readonly enemyHp?: number;
    readonly enemyDefense?: number;
    readonly precedingEffects?: boolean;
    readonly includeDefeated?: boolean;
    /** 同じACTIONに並べる同じDAMAGEの数。 */
    readonly damageCount?: number;
    readonly attackerEffects?: readonly AppliedEffect[];
    readonly enemyEffects?: readonly AppliedEffect[];
    readonly rolls?: readonly number[];
  }

  function effect(
    id: string,
    holderId: string,
    sourceUnitId: string,
    fields: Partial<AppliedEffect>,
  ): AppliedEffect {
    const definitionId = createEffectActionDefinitionId(`ACT_${id}`);
    return {
      effectInstanceId: createEffectInstanceId(id),
      effectActionDefinitionId: definitionId,
      kindKey: effectKindKeyFromDefinitionId(definitionId),
      duplicate: true,
      sourceUnitId: createBattleUnitId(sourceUnitId),
      targetUnitId: createBattleUnitId(holderId),
      magnitude: 0,
      categories: ["BUFF"],
      duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
      appliedTurnNumber: 1,
      ...fields,
    };
  }

  function run(options: RunOptions): {
    readonly events: readonly BattleDomainEvent[];
    readonly unit: (id: string) => BattleUnit;
    readonly stacksLeft: number;
  } {
    const damage = createEffectActionDefinition(
      {
        effectActionDefinitionId: DAMAGE_ID,
        kind: "DAMAGE",
        payload: {
          damageType: "PHYSICAL",
          formula: { kind: "SKILL_POWER", power: 1 },
          hitCount: 2,
          critical: { mode: "PREVENTED" },
          selfMarkerHits: {
            markerId: MARKER,
            formula: { kind: "SKILL_POWER", power: 0.5 },
            max: 2,
            ...(options.precedingEffects === true
              ? { precedingEffects: [{ effectActionDefinitionId: DEFENSE_DOWN_ID }] }
              : {}),
          },
        },
      },
      "effectAction",
    );
    const defenseDown = createEffectActionDefinition(
      {
        effectActionDefinitionId: DEFENSE_DOWN_ID,
        kind: "APPLY_STAT_MOD",
        payload: {
          stat: "DEFENSE",
          valueType: "FIXED",
          formula: { kind: "CONSTANT", value: -20 },
          stacking: { mode: "STACKABLE" },
          duration: { timeLimit: { unit: "TURN", count: 2 }, dispellable: true },
        },
      },
      "effectAction",
    );
    const outgoingBuff = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_NEXT_ATTACK",
        kind: "APPLY_DAMAGE_MOD",
        payload: {
          direction: "OUTGOING",
          damageType: null,
          formula: { kind: "CONSTANT", value: 1 },
          stacking: { mode: "STACKABLE" },
          duration: {
            consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 2 },
            dispellable: true,
          },
        },
      },
      "effectAction",
    );
    const skill = createSkillDefinition({
      skillDefinitionId: "SKL_TEST_GIFT_AS",
      skillType: "AS",
      cost: { resource: "AP", amount: 1 },
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          {
            targetBindingId: "TGT_ENEMY",
            selector: {
              kind: "SELECT",
              side: "ENEMY",
              count: 1,
              order: ["DEFAULT"],
              ...(options.includeDefeated === true ? { includeDefeated: true } : {}),
            },
          },
        ],
        steps: [
          {
            kind: "ACTION",
            target: { kind: "BINDING", targetBindingId: "TGT_ENEMY" },
            actions: Array.from({ length: options.damageCount ?? 1 }, () => ({
              effectActionDefinitionId: DAMAGE_ID,
            })),
          },
        ],
      },
      cooldown: { unit: "ACTION", count: 0 },
      traits: {},
      metadata: { displayName: "selfMarkerHits AS" },
    });
    const attackerBase = testBattleUnit({
      battleUnitId: "ally:attacker",
      unitDefinitionId: "UNIT_TEST_ATTACKER",
      combatStats: { attack: 100, defense: 10, maximumHp: 1000, criticalRate: 0 },
    });
    const attacker: BattleUnit = {
      ...attackerBase,
      currentAp: 2,
      appliedEffects: options.attackerEffects ?? [],
      markers: markerHoldingsOf(
        options.stacks === 0
          ? []
          : [testMarker(attackerBase, MARKER, { stackCount: options.stacks })],
      ),
    };
    const enemies = (["LEFT", "CENTER"] as const).map((column, index) => {
      const id = `enemy:${index + 1}`;
      return {
        ...testBattleUnit({
          battleUnitId: id,
          unitDefinitionId: "UNIT_TEST_ENEMY",
          side: "ENEMY",
          position: { column, row: "FRONT" },
          combatStats: {
            attack: 50,
            defense: options.enemyDefense ?? 0,
            maximumHp: options.enemyHp ?? 1000,
          },
        }),
        appliedEffects: index === 0 ? (options.enemyEffects ?? []) : [],
      };
    });
    const actions: readonly EffectActionDefinition[] = [damage, defenseDown, outgoingBuff];
    const unitDefinitions = ["UNIT_TEST_ATTACKER", "UNIT_TEST_ENEMY"].map((id) =>
      testUnitDefinition(id),
    );
    const definitions: BattleDefinitions = {
      activeSkillsByUnit: new Map(),
      exSkillByUnit: new Map(),
      effectActions: new Map(actions.map((a) => [a.effectActionDefinitionId, a])),
      unitDefinitions: new Map(unitDefinitions.map((d) => [d.unitDefinitionId, d])),
      skillDefinitions: new Map([[skill.skillDefinitionId, skill]]),
    };
    const recorder = new EventRecorder(createBattleId("B_SELF_MARKER_HITS"));
    const result = resolveSkillUse(
      attacker,
      skill,
      "AS",
      "AS",
      [attacker, ...enemies],
      definitions,
      new SequenceRandomSource([...(options.rolls ?? [])]),
      recorder,
      1,
      0,
      createActionId("B_SELF_MARKER_HITS:action:1"),
      recorder.nextResolutionScopeId(),
    );
    const unit = (id: string): BattleUnit =>
      result.units.find((candidate) => candidate.battleUnitId === id)!;
    return {
      events: recorder.getEvents(),
      unit,
      stacksLeft: markerStackTotal(unit("ally:attacker").markers, createMarkerId(MARKER)) ?? 0,
    };
  }

  const hitsOf = (events: readonly BattleDomainEvent[]) =>
    events.flatMap((event) =>
      event.eventType === "DamageCalculated" &&
      event.payload.effectActionDefinitionId === createEffectActionDefinitionId(DAMAGE_ID)
        ? [event.payload]
        : [],
    );

  it.each([
    { stacks: 0, powers: [1, 1], left: 0 },
    { stacks: 1, powers: [1, 1, 0.5], left: 0 },
    { stacks: 2, powers: [1, 1, 0.5, 0.5], left: 0 },
    { stacks: 3, powers: [1, 1, 0.5, 0.5], left: 1 },
  ])(
    "UT-R-SKL-03-006 [R-SKL-03]: $stacks held stacks add hits of their own power up to max and spend one stack per added hit",
    ({ stacks, powers, left }) => {
      const { events, unit, stacksLeft } = run({ stacks });

      const hits = hitsOf(events);
      expect(hits.map((hit) => hit.skillPower)).toEqual(powers);
      expect(hits.map((hit) => hit.hitIndex)).toEqual(powers.map((_, index) => index + 1));
      expect(unit("enemy:1").currentHp).toBe(
        1000 - powers.reduce((sum, power) => sum + power * 100, 0),
      );
      expect(stacksLeft).toBe(left);
    },
  );

  it("UT-R-SKL-03-007 [R-SKL-03, R-EFF-10]: each stack is spent through the regular marker reduction right before its own hit", () => {
    const { events } = run({ stacks: 3 });

    const order = events.flatMap((event) =>
      event.eventType === "HitConfirmed"
        ? [`hit${event.payload.hitIndex}`]
        : event.eventType === "MarkerUpdated" || event.eventType === "MarkerRemoved"
          ? [`${event.eventType}:${event.targetUnitIds?.join(",")}`]
          : [],
    );
    expect(order).toEqual([
      "hit1",
      "hit2",
      "MarkerUpdated:ally:attacker",
      "hit3",
      "MarkerUpdated:ally:attacker",
      "hit4",
    ]);
  });

  it("UT-R-SKL-03-008 [R-SKL-03, R-HIT-02]: an evaded added hit still spends its stack", () => {
    const { events, unit, stacksLeft } = run({
      stacks: 2,
      enemyEffects: [evasionEffect("EVADE", "enemy:1", { probability: 0.5 })],
      rolls: [HIT, HIT, EVADE, HIT],
    });

    expect(hitsOf(events).map((hit) => hit.hitIndex)).toEqual([1, 2, 4]);
    expect(unit("enemy:1").currentHp).toBe(1000 - 250);
    expect(stacksLeft).toBe(0);
  });

  it.each([
    { label: "the main hits", enemyHp: 200, left: 2, includeDefeated: false },
    { label: "the first added hit", enemyHp: 250, left: 1, includeDefeated: false },
    { label: "the main hits", enemyHp: 200, left: 2, includeDefeated: true },
    { label: "the first added hit", enemyHp: 250, left: 1, includeDefeated: true },
  ])(
    "UT-R-SKL-03-009 [R-SKL-03]: hits left after $label defeat the target are not performed and spend nothing (includeDefeated: $includeDefeated)",
    ({ enemyHp, left, includeDefeated }) => {
      const { events, unit, stacksLeft } = run({ stacks: 2, enemyHp, includeDefeated });

      expect(unit("enemy:1").currentHp).toBe(0);
      expect(unit("enemy:2").currentHp).toBe(enemyHp);
      expect(hitsOf(events)).toHaveLength(2 + 2 - left);
      expect(stacksLeft).toBe(left);
    },
  );

  it.each([
    { stacks: 1, powers: [1, 1, 0.5, 1, 1] },
    { stacks: 3, powers: [1, 1, 0.5, 0.5, 1, 1, 0.5] },
  ])(
    "UT-R-SKL-03-017 [R-SKL-03]: of $stacks stacks, a later DAMAGE in the same ACTION counts only what the earlier one left",
    ({ stacks, powers }) => {
      const { events, stacksLeft } = run({ stacks, damageCount: 2 });

      expect(hitsOf(events).map((hit) => hit.skillPower)).toEqual(powers);
      expect(stacksLeft).toBe(0);
    },
  );

  it("UT-R-SKL-03-010 [R-SKL-03, R-SUB-02, R-DMG-06, R-FUP-01]: sub-unit, bonus attack and follow-up damage occur once however many hits are added", () => {
    const attackerEffects = [
      effect("SUBUNIT", "ally:attacker", "ally:attacker", {
        subUnit: { durability: 200, additionalDamage: { formula: { kind: "CONSTANT", value: 7 } } },
      }),
      attackDamageBonusEffect("BONUS", "ally:attacker", 0.11),
      effect("RIDER", "ally:attacker", "ally:attacker", { magnitude: 13, isFollowUpAttack: true }),
    ];
    const ridersOf = (stacks: number) =>
      run({ stacks, attackerEffects }).events.flatMap((event) =>
        event.eventType === "DamageCalculated" &&
        event.payload.effectActionDefinitionId !== createEffectActionDefinitionId(DAMAGE_ID)
          ? [event.payload.effectActionDefinitionId]
          : [],
      );
    const withoutMarkers = ridersOf(0);

    expect(new Set(withoutMarkers).size).toBe(withoutMarkers.length);
    expect(withoutMarkers.length).toBeGreaterThanOrEqual(2);
    expect(ridersOf(2)).toEqual(withoutMarkers);
  });

  it("UT-R-SKL-03-011 [R-SKL-03, R-EFF-07]: the added hits belong to the same attack, so a next-attack effect covers them and is consumed once", () => {
    const { events, unit } = run({
      stacks: 2,
      attackerEffects: [
        effect("NEXT_ATTACK", "ally:attacker", "ally:attacker", {
          magnitude: 1,
          damageModifier: { direction: "OUTGOING", damageType: null },
          duration: {
            definition: {
              consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 2 },
              dispellable: true,
              linkedEffectGroupId: null,
            },
            consumptionRemaining: 2,
          },
        }),
      ],
    });

    expect(hitsOf(events).map((hit) => hit.finalDamage)).toEqual([200, 200, 100, 100]);
    expect(
      unit("ally:attacker").appliedEffects.map((e) => e.duration.consumptionRemaining),
    ).toEqual([1]);
  });

  describe("precedingEffects", () => {
    const defenseDownsOn = (unit: BattleUnit): number =>
      unit.appliedEffects.filter(
        (e) => e.effectActionDefinitionId === createEffectActionDefinitionId(DEFENSE_DOWN_ID),
      ).length;

    it("UT-R-SKL-03-012 [R-SKL-03]: are granted once after the main hits, so only the added hits use the lowered defense", () => {
      const { events, unit } = run({ stacks: 2, enemyDefense: 40, precedingEffects: true });

      expect(hitsOf(events).map((hit) => hit.finalDamage)).toEqual([60, 60, 40, 40]);
      expect(defenseDownsOn(unit("enemy:1"))).toBe(1);
    });

    it("UT-R-SKL-03-013 [R-SKL-03]: are granted even without any stack to spend", () => {
      const { unit } = run({ stacks: 0, precedingEffects: true });

      expect(defenseDownsOn(unit("enemy:1"))).toBe(1);
    });

    it("UT-R-SKL-03-014 [R-SKL-03, R-SKL-06]: are not granted when every main hit was evaded, even if an added hit lands", () => {
      const { events, unit } = run({
        stacks: 1,
        precedingEffects: true,
        enemyEffects: [evasionEffect("EVADE", "enemy:1", { probability: 0.5 })],
        rolls: [EVADE, EVADE, HIT],
      });

      expect(hitsOf(events).map((hit) => hit.hitIndex)).toEqual([3]);
      expect(defenseDownsOn(unit("enemy:1"))).toBe(0);
    });

    it("UT-R-SKL-03-015 [R-SKL-03, R-INT-02]: go to the unit that actually took the main hits", () => {
      const { unit } = run({
        stacks: 1,
        precedingEffects: true,
        attackerEffects: [
          effect("COVER", "ally:attacker", "enemy:2", {
            categories: ["DEBUFF"],
            cover: {
              covererUnitId: createBattleUnitId("enemy:2"),
              damageShareRate: 1,
              guardRate: 0,
              actionKinds: ["DAMAGE"],
            },
          }),
        ],
      });

      expect(unit("enemy:1").currentHp).toBe(1000);
      expect(defenseDownsOn(unit("enemy:1"))).toBe(0);
      expect(defenseDownsOn(unit("enemy:2"))).toBe(1);
    });

    it.each([{ includeDefeated: false }, { includeDefeated: true }])(
      "UT-R-SKL-03-016 [R-SKL-03]: are not granted to a target the main hits defeated (includeDefeated: $includeDefeated)",
      ({ includeDefeated }) => {
        const { unit } = run({ stacks: 1, enemyHp: 200, precedingEffects: true, includeDefeated });

        expect(unit("enemy:1").currentHp).toBe(0);
        expect(defenseDownsOn(unit("enemy:1"))).toBe(0);
      },
    );
  });
});
