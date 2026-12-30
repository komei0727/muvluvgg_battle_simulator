import { describe, expect, it } from "vitest";
import { EventRecorder } from "../events/event-recorder.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import type { BattleUnit } from "../model/battle-unit.js";
import { createActionId, createEffectInstanceId } from "../../shared/event-ids.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import {
  createEffectActionDefinitionId,
  createMarkerId,
} from "../../catalog/definitions/catalog-ids.js";
import { createEffectActionDefinition } from "../../catalog/definitions/effect-action-definition-factory.js";
import type {
  EffectSequenceInput,
  EffectStepDefinitionInput,
} from "../../catalog/definitions/effect-sequence.js";
import { createSkillDefinition } from "../../catalog/definitions/skill-definition.js";
import { markerStackTotal } from "../model/marker-holdings.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";
import { testBattleUnit } from "../../../testing/fixtures/battle-actors.js";
import { testUnitDefinition } from "../../../testing/fixtures/unit-definitions.js";
import { resolveSkillUse } from "../../../testing/fixtures/indexed-resolution.js";

/**
 * R-TGT-12: 陣営を重みで選ぶ抽選を攻撃の前に回数ぶん行い、当たった相手の陣営で効果を分ける
 * スキルを、攻撃前観測（R-ATM-03）・途中の戦闘不能（R-TGT-10）・肩代わり（R-INT-02）まで通す。
 */
describe("a skill that attacks units drawn by side weights", () => {
  const ENEMY_HIT = "ACT_TEST_DRAW_ENEMY_HIT";
  const ALLY_HIT = "ACT_TEST_DRAW_ALLY_HIT";
  const ENEMY_MARK = "ACT_TEST_DRAW_ENEMY_MARK";
  const SELF_MARK = "ACT_TEST_DRAW_SELF_MARK";
  const DOWN = createMarkerId("MARKER_TEST_DOWN");
  const UP = createMarkerId("MARKER_TEST_UP");

  // 1回の抽選が消費する乱数。1つ目が陣営（20未満なら味方）、残りが陣営内の抽選。
  const E1 = [0.5, 0, 0];
  const E2 = [0.5, 0.34, 0];
  const E3 = [0.5, 0.67, 0];
  const SELF = [0, 0];
  const MATE = [0, 0.5];

  const hit = (id: string, power: number) =>
    createEffectActionDefinition(
      {
        effectActionDefinitionId: id,
        kind: "DAMAGE",
        payload: {
          damageType: "PHYSICAL",
          formula: { kind: "SKILL_POWER", power },
          critical: { mode: "PREVENTED" },
        },
      },
      "effectAction",
    );
  const mark = (id: string, markerId: string) =>
    createEffectActionDefinition(
      {
        effectActionDefinitionId: id,
        kind: "APPLY_MARKER",
        payload: {
          markerId,
          stack: { policy: "ADD", max: null },
          duration: { dispellable: true, linkedEffectGroupId: null },
        },
      },
      "effectAction",
    );
  const actions = [
    hit(ENEMY_HIT, 1),
    hit(ALLY_HIT, 0.5),
    mark(ENEMY_MARK, DOWN),
    mark(SELF_MARK, UP),
  ];

  function unit(
    id: string,
    side: "ALLY" | "ENEMY",
    column: "LEFT" | "CENTER" | "RIGHT",
    overrides: Partial<BattleUnit> = {},
  ): BattleUnit {
    return {
      ...testBattleUnit({
        battleUnitId: id,
        unitDefinitionId: "UNIT_TEST_DRAW",
        side,
        position: { column, row: "FRONT" },
        combatStats: { attack: 100, defense: 0, maximumHp: 1000, criticalRate: 0 },
      }),
      currentAp: 2,
      ...overrides,
    };
  }

  /** 使用者が保持する、`covererUnitId`が使用者の攻撃を引き受ける肩代わり。 */
  function coveredBy(covererUnitId: string): AppliedEffect {
    const definitionId = createEffectActionDefinitionId("ACT_TEST_DRAW_COVER");
    return {
      effectInstanceId: createEffectInstanceId("COVER"),
      effectActionDefinitionId: definitionId,
      kindKey: effectKindKeyFromDefinitionId(definitionId),
      duplicate: true,
      targetUnitId: createBattleUnitId("user"),
      magnitude: 0,
      categories: ["DEBUFF"],
      cover: {
        covererUnitId: createBattleUnitId(covererUnitId),
        actionKinds: ["DAMAGE"],
        damageShareRate: 1,
        guardRate: 0,
      },
      duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
      appliedTurnNumber: 1,
    };
  }

  /** 抽選`count`回ぶんの束縛・攻撃・分岐。当たった相手が生存していれば、陣営ごとの腕へ進む。 */
  function draws(count: number): EffectSequenceInput {
    const ids = Array.from({ length: count }, (_, i) => `TGT_DRAW_${i + 1}`);
    const arm = (
      targetBindingId: string,
      side: "ALLY" | "ENEMY",
      thenSteps: readonly EffectStepDefinitionInput[],
    ): EffectStepDefinitionInput => {
      const state = (field: string, value: string | boolean) => ({
        kind: "TARGET_STATE",
        target: { kind: "BINDING", targetBindingId },
        field,
        op: "EQ",
        value,
      });
      return {
        kind: "BRANCH",
        condition: { kind: "AND", conditions: [state("SIDE", side), state("IS_ALIVE", true)] },
        thenSteps,
        elseSteps: [],
      };
    };
    return {
      targetBindings: ids.map((targetBindingId) => ({
        targetBindingId,
        selector: {
          kind: "SELECT",
          side: "ALL",
          count: 1,
          order: ["RANDOM"],
          sideWeights: { ally: 20, enemy: 80 },
        },
      })),
      attacks: ids.map((targetBindingId) => ({
        attackKey: targetBindingId,
        attackType: "SINGLE",
        origin: { kind: "BINDING", targetBindingId },
      })),
      steps: ids.flatMap((targetBindingId) => {
        const target = { kind: "BINDING", targetBindingId };
        return [
          arm(targetBindingId, "ENEMY", [
            {
              kind: "ACTION",
              target,
              actions: [
                { effectActionDefinitionId: ENEMY_HIT, attackKey: targetBindingId },
                { effectActionDefinitionId: ENEMY_MARK },
              ],
            },
          ]),
          arm(targetBindingId, "ALLY", [
            {
              kind: "ACTION",
              target,
              actions: [{ effectActionDefinitionId: ALLY_HIT, attackKey: targetBindingId }],
            },
            {
              kind: "ACTION",
              target: { kind: "SELF" },
              actions: [{ effectActionDefinitionId: SELF_MARK }],
            },
          ]),
        ];
      }),
    };
  }

  function run(
    drawn: readonly (readonly number[])[],
    options: {
      readonly user?: Partial<BattleUnit>;
      readonly enemy1?: Partial<BattleUnit>;
      readonly userSide?: "ALLY" | "ENEMY";
    } = {},
  ) {
    const userSide = options.userSide ?? "ALLY";
    const opposite = userSide === "ALLY" ? "ENEMY" : "ALLY";
    const user = unit("user", userSide, "LEFT", options.user);
    const units = [
      user,
      unit("mate", userSide, "CENTER"),
      unit("e1", opposite, "LEFT", options.enemy1),
      unit("e2", opposite, "CENTER"),
      unit("e3", opposite, "RIGHT"),
    ];
    const skill = createSkillDefinition({
      skillDefinitionId: "SKL_TEST_DRAW_AS",
      skillType: "AS",
      cost: { resource: "AP", amount: 1 },
      resolution: { kind: "IMMEDIATE", ...draws(drawn.length) },
      cooldown: { unit: "ACTION", count: 0 },
      traits: {},
      metadata: { displayName: "draw AS" },
    });
    const unitDefinition = testUnitDefinition("UNIT_TEST_DRAW");
    const definitions: BattleDefinitions = {
      activeSkillsByUnit: new Map(),
      exSkillByUnit: new Map(),
      effectActions: new Map(actions.map((a) => [a.effectActionDefinitionId, a])),
      unitDefinitions: new Map([[unitDefinition.unitDefinitionId, unitDefinition]]),
      skillDefinitions: new Map([[skill.skillDefinitionId, skill]]),
    };
    const recorder = new EventRecorder(createBattleId("B_DRAW"));
    const result = resolveSkillUse(
      user,
      skill,
      "AS",
      "AS",
      units,
      definitions,
      new SequenceRandomSource([...drawn.flat()]),
      recorder,
      1,
      0,
      createActionId("B_DRAW:action:1"),
      recorder.nextResolutionScopeId(),
    );
    const find = (id: string) => result.units.find((u) => u.battleUnitId === id)!;
    return {
      hp: Object.fromEntries(result.units.map((u) => [u.battleUnitId, u.currentHp])),
      downs: (id: string) => markerStackTotal(find(id).markers, DOWN) ?? 0,
      ups: markerStackTotal(find("user").markers, UP) ?? 0,
      events: recorder.getEvents(),
    };
  }

  const beingAttacked = (events: readonly BattleDomainEvent[]) =>
    events
      .filter((event) => event.eventType === "UnitBeingAttacked")
      .flatMap((event) => event.targetUnitIds ?? []);
  const intercepted = (events: readonly BattleDomainEvent[]) =>
    events.flatMap((event) =>
      event.eventType === "DamageRedirected" ? [event.payload.originalTargetUnitId] : [],
    );

  it("UT-R-TGT-12-010: resolves every draw against the drawn unit, with the effects of its side, and allows the same unit again", () => {
    const { hp, downs, ups } = run([E1, MATE, E3, E1, SELF]);

    expect(hp).toEqual({ user: 950, mate: 950, e1: 800, e2: 1000, e3: 900 });
    expect([downs("e1"), downs("e2"), downs("e3"), downs("mate")]).toEqual([2, 0, 1, 0]);
    expect(ups).toBe(2);
  });

  it("UT-R-TGT-12-011 [R-ATM-03]: notifies only the drawn units, once each in the order of the draws, before the first damage", () => {
    const { events } = run([E3, MATE, E3, E1, E3]);

    expect(beingAttacked(events)).toEqual(["e3", "mate", "e1"]);
    const types = events.map((event) => event.eventType);
    expect(types.lastIndexOf("UnitBeingAttacked")).toBeLessThan(types.indexOf("DamageApplied"));
  });

  it("UT-R-TGT-12-012 [R-TGT-10]: a draw whose unit was defeated by an earlier draw deals no damage, grants nothing and is not drawn again", () => {
    const { hp, downs, ups, events } = run([E1, E1, E2], { enemy1: { currentHp: 100 } });

    expect(hp).toMatchObject({ e1: 0, e2: 900, e3: 1000 });
    expect([downs("e2"), downs("e3"), ups]).toEqual([1, 0, 0]);
    expect(events.filter((event) => event.eventType === "DamageApplied")).toHaveLength(2);
  });

  it("UT-R-TGT-12-013: a user of the enemy side reads the sides relative to itself", () => {
    const { hp, downs, ups } = run([E2, MATE], { userSide: "ENEMY" });

    expect(hp).toEqual({ user: 1000, mate: 950, e1: 1000, e2: 900, e3: 1000 });
    expect([downs("e2"), ups]).toEqual([1, 1]);
  });

  it("UT-R-INT-02-038: only attacks on the enemy drawn first are covered, including a later draw of the same enemy", () => {
    const { hp, events } = run([E1, E2, E1, MATE], {
      user: { appliedEffects: [coveredBy("e3")] },
    });

    expect(intercepted(events)).toEqual(["e1", "e1"]);
    expect(hp).toEqual({ user: 1000, mate: 950, e1: 1000, e2: 900, e3: 800 });
  });

  it("UT-R-INT-02-039: when an ally is drawn first, the first enemy drawn after it is the one that is covered", () => {
    const { hp, events } = run([MATE, E2, E1], { user: { appliedEffects: [coveredBy("e3")] } });

    expect(intercepted(events)).toEqual(["e2"]);
    expect(hp).toEqual({ user: 1000, mate: 950, e1: 900, e2: 1000, e3: 900 });
  });
});
