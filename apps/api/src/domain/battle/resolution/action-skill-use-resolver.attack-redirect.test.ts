import { describe, expect, it } from "vitest";
import { resolveSkillUse } from "./action-skill-use-resolver.js";
import { EventRecorder } from "../events/event-recorder.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import { createActionId, createEffectInstanceId } from "../../shared/event-ids.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import { createEffectActionDefinition } from "../../catalog/definitions/effect-action-definition-factory.js";
import { createSkillDefinition } from "../../catalog/definitions/skill-definition.js";
import { createEffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";
import { testBattleUnit } from "../../../testing/fixtures/battle-actors.js";
import { testUnitDefinition } from "../../../testing/fixtures/unit-definitions.js";

/**
 * R-INT-02（攻撃スキルの攻撃しない分岐）: 引き寄せで向け直した効果の分配。複数の元の対象が
 * 同じユニットへ引き寄せられても、1つの参照の総量は1回だけ配る。
 */
describe("attack skill redirect without damage via resolveSkillUse (R-INT-02)", () => {
  const DAMAGE_ID = "ACT_TEST_REDIRECT_DAMAGE";
  const DISTRIBUTE_ID = "ACT_TEST_REDIRECT_EX_DISTRIBUTE";

  function enemy(id: string, column: "LEFT" | "CENTER" | "RIGHT"): BattleUnit {
    return {
      ...testBattleUnit({
        battleUnitId: id,
        unitDefinitionId: "UNIT_TEST_ENEMY",
        side: "ENEMY",
        position: { column, row: "FRONT" },
        combatStats: { attack: 50, defense: 0, maximumHp: 1000 },
      }),
      currentExtraGauge: 0,
    };
  }

  /** 攻撃側が保持する、`enemy:3`への引き寄せ。 */
  function redirectToThird(): AppliedEffect {
    const definitionId = createEffectActionDefinitionId("ACT_TEST_REDIRECT_TAUNT");
    return {
      effectInstanceId: createEffectInstanceId("REDIRECT_TO_THIRD"),
      effectActionDefinitionId: definitionId,
      kindKey: effectKindKeyFromDefinitionId(definitionId),
      duplicate: true,
      targetUnitId: createBattleUnitId("ally:attacker"),
      magnitude: 0,
      categories: ["DEBUFF"],
      targetRedirect: { redirectToUnitId: createBattleUnitId("enemy:3"), actionKinds: ["DAMAGE"] },
      duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
      appliedTurnNumber: 1,
    };
  }

  it("UT-R-INT-02-034: a distributed total redirected from two targets onto one unit is given once", () => {
    const attacker = {
      ...testBattleUnit({
        battleUnitId: "ally:attacker",
        unitDefinitionId: "UNIT_TEST_ATTACKER",
        combatStats: { attack: 100, defense: 10, maximumHp: 1000, criticalRate: 0 },
      }),
      currentAp: 2,
      appliedEffects: [redirectToThird()],
    };
    const units = [
      attacker,
      enemy("enemy:1", "LEFT"),
      enemy("enemy:2", "CENTER"),
      enemy("enemy:3", "RIGHT"),
    ];
    const skill = createSkillDefinition({
      skillDefinitionId: "SKL_TEST_REDIRECT_AS",
      skillType: "AS",
      cost: { resource: "AP", amount: 1 },
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          {
            targetBindingId: "TGT_ENEMIES",
            selector: { kind: "SELECT", side: "ENEMY", count: 2, order: ["DEFAULT"] },
          },
        ],
        steps: [
          {
            kind: "BRANCH",
            condition: { kind: "TRUE" },
            thenSteps: [
              {
                kind: "ACTION",
                target: { kind: "BINDING", targetBindingId: "TGT_ENEMIES" },
                actions: [{ effectActionDefinitionId: DISTRIBUTE_ID }],
              },
            ],
            elseSteps: [
              {
                kind: "ACTION",
                target: { kind: "BINDING", targetBindingId: "TGT_ENEMIES" },
                actions: [{ effectActionDefinitionId: DAMAGE_ID }],
              },
            ],
          },
        ],
      },
      cooldown: { unit: "ACTION", count: 0 },
      traits: {},
      metadata: { displayName: "redirect AS" },
    });
    const actions = [
      createEffectActionDefinition(
        {
          effectActionDefinitionId: DAMAGE_ID,
          kind: "DAMAGE",
          payload: {
            damageType: "PHYSICAL",
            formula: { kind: "SKILL_POWER", power: 1 },
            critical: { mode: "PREVENTED" },
          },
        },
        "effectAction",
      ),
      createEffectActionDefinition(
        {
          effectActionDefinitionId: DISTRIBUTE_ID,
          kind: "MODIFY_RESOURCE",
          payload: {
            resource: "EX_GAUGE",
            operation: "DISTRIBUTE",
            formula: { kind: "CONSTANT", value: 4 },
            bounds: { min: 0, max: "CURRENT_MAX" },
          },
        },
        "effectAction",
      ),
    ];
    const attackerDefinition = testUnitDefinition("UNIT_TEST_ATTACKER");
    const enemyDefinition = testUnitDefinition("UNIT_TEST_ENEMY");
    const definitions: BattleDefinitions = {
      activeSkillsByUnit: new Map(),
      exSkillByUnit: new Map(),
      effectActions: new Map(actions.map((a) => [a.effectActionDefinitionId, a])),
      unitDefinitions: new Map([
        [attackerDefinition.unitDefinitionId, attackerDefinition],
        [enemyDefinition.unitDefinitionId, enemyDefinition],
      ]),
      skillDefinitions: new Map([[skill.skillDefinitionId, skill]]),
    };
    const recorder = new EventRecorder(createBattleId("B_ATTACK_REDIRECT"));
    const result = resolveSkillUse(
      attacker,
      skill,
      "AS",
      "AS",
      units,
      definitions,
      new SequenceRandomSource(new Array<number>(16).fill(0.5)),
      recorder,
      1,
      0,
      createActionId("B_ATTACK_REDIRECT:action:1"),
      recorder.nextResolutionScopeId(),
    );
    const gauge = (id: string) =>
      result.units.find((unit) => unit.battleUnitId === id)!.currentExtraGauge;

    // 2つの元の対象から向け直された2適用で総量4を分け合い、引き寄せ先が合計4を受け取る。
    expect(gauge("enemy:3")).toBe(4);
    expect(gauge("enemy:1")).toBe(0);
    expect(gauge("enemy:2")).toBe(0);
    expect(
      recorder
        .getEvents()
        .filter((event) => event.eventType === "DamageRedirected")
        .map((event) => event.payload),
    ).toEqual([
      expect.objectContaining({
        originalTargetUnitId: "enemy:1",
        newTargetUnitId: "enemy:3",
        hitIndex: 0,
        isEffectRedirect: true,
      }),
      expect.objectContaining({
        originalTargetUnitId: "enemy:2",
        newTargetUnitId: "enemy:3",
        hitIndex: 0,
        isEffectRedirect: true,
      }),
    ]);
  });
});
