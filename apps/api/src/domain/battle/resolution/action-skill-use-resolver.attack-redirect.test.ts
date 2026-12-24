import { describe, expect, it } from "vitest";
import { EventRecorder } from "../events/event-recorder.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import { effectKindKeyFromDefinitionId, type AppliedEffect } from "../model/applied-effect.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import { createActionId, createEffectInstanceId } from "../../shared/event-ids.js";
import { createBattleId, createBattleUnitId } from "../../shared/ids.js";
import { createEffectActionDefinition } from "../../catalog/definitions/effect-action-definition-factory.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import {
  createSkillDefinition,
  type SkillDefinition,
} from "../../catalog/definitions/skill-definition.js";
import {
  createEffectActionDefinitionId,
  createSkillDefinitionId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";
import { testBattleUnit } from "../../../testing/fixtures/battle-actors.js";
import { testUnitDefinition } from "../../../testing/fixtures/unit-definitions.js";
import { unitDefinitionOf } from "../../../testing/fixtures/passive-activation-runtime.js";
import { resolveSkillUse } from "../../../testing/fixtures/indexed-resolution.js";

/**
 * R-INT-02（攻撃スキルの攻撃しない分岐）: ダメージの無い分岐の効果を、攻撃側が保持する引き寄せの
 * 引き寄せ先へ向け直す規則と、既存規則（分配・戦闘不能者の除外）との組み合わせ。
 */
describe("attack skill redirect without damage via resolveSkillUse (R-INT-02)", () => {
  const DAMAGE_ID = "ACT_TEST_REDIRECT_DAMAGE";
  const DISTRIBUTE_ID = "ACT_TEST_REDIRECT_EX_DISTRIBUTE";
  const DEBUFF_ID = "ACT_TEST_REDIRECT_ATK_DOWN";
  const SELF_DESTRUCT_ID = "ACT_TEST_REDIRECT_SELF_DESTRUCT";
  const DOOMED_PS_ID = "SKL_TEST_REDIRECT_DOOMED_PS";

  const actions: readonly EffectActionDefinition[] = [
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
    createEffectActionDefinition(
      {
        effectActionDefinitionId: DEBUFF_ID,
        kind: "APPLY_STAT_MOD",
        payload: {
          stat: "ATTACK",
          valueType: "FIXED",
          formula: { kind: "CONSTANT", value: -20 },
          stacking: { mode: "STACKABLE" },
          duration: { timeLimit: { unit: "TURN", count: 2 }, dispellable: true },
        },
      },
      "effectAction",
    ),
    // 攻撃前PSで自分を確実に倒す自傷（最大HP1000・防御0に対し十分な固定値）。
    createEffectActionDefinition(
      {
        effectActionDefinitionId: SELF_DESTRUCT_ID,
        kind: "DAMAGE",
        payload: {
          damageType: "PHYSICAL",
          formula: { kind: "CONSTANT", value: 5000 },
          critical: { mode: "PREVENTED" },
          accuracy: { mode: "GUARANTEED" },
        },
      },
      "effectAction",
    ),
  ];

  /** 「攻撃される直前」に自分を倒すPS。束縛の後で元の対象を戦闘不能にするために使う。 */
  const doomedPassive: SkillDefinition = createSkillDefinition({
    skillDefinitionId: DOOMED_PS_ID,
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    triggers: [
      {
        eventType: "UnitBeingAttacked",
        category: "TIMING",
        sourceSelector: "ENEMY",
        targetSelector: "SELF",
        condition: { kind: "TRUE" },
      },
    ],
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: [],
      steps: [
        {
          kind: "ACTION",
          target: { kind: "SELF" },
          actions: [{ effectActionDefinitionId: SELF_DESTRUCT_ID }],
        },
      ],
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "doomed PS" },
  });

  function enemy(
    id: string,
    column: "LEFT" | "CENTER" | "RIGHT",
    definitionId: string,
  ): BattleUnit {
    return {
      ...testBattleUnit({
        battleUnitId: id,
        unitDefinitionId: definitionId,
        side: "ENEMY",
        position: { column, row: "FRONT" },
        combatStats: { attack: 50, defense: 0, maximumHp: 1000 },
      }),
      currentExtraGauge: 0,
      currentPp: 4,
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

  /**
   * 敵`count`体を束縛し、常に「ダメージの無い腕」（`supportActionId`）へ進む攻撃AS（もう一方の
   * 腕は同じ束縛への`DAMAGE`）を、`enemy:3`への引き寄せを保持した攻撃側が使う。
   */
  function run(options: {
    readonly count: number;
    readonly supportActionId: string;
    readonly doomedFirstEnemy?: boolean;
  }): { readonly units: readonly BattleUnit[]; readonly events: readonly BattleDomainEvent[] } {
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
      enemy(
        "enemy:1",
        "LEFT",
        options.doomedFirstEnemy === true ? "UNIT_TEST_DOOMED" : "UNIT_TEST_ENEMY",
      ),
      enemy("enemy:2", "CENTER", "UNIT_TEST_ENEMY"),
      enemy("enemy:3", "RIGHT", "UNIT_TEST_ENEMY"),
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
            selector: { kind: "SELECT", side: "ENEMY", count: options.count, order: ["DEFAULT"] },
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
                actions: [{ effectActionDefinitionId: options.supportActionId }],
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
    const attackerDefinition = testUnitDefinition("UNIT_TEST_ATTACKER");
    const enemyDefinition = testUnitDefinition("UNIT_TEST_ENEMY");
    const doomedDefinition = unitDefinitionOf(createUnitDefinitionId("UNIT_TEST_DOOMED"), [
      createSkillDefinitionId(DOOMED_PS_ID),
    ]);
    const definitions: BattleDefinitions = {
      activeSkillsByUnit: new Map(),
      exSkillByUnit: new Map(),
      effectActions: new Map(actions.map((a) => [a.effectActionDefinitionId, a])),
      unitDefinitions: new Map([
        [attackerDefinition.unitDefinitionId, attackerDefinition],
        [enemyDefinition.unitDefinitionId, enemyDefinition],
        [doomedDefinition.unitDefinitionId, doomedDefinition],
      ]),
      skillDefinitions: new Map([
        [skill.skillDefinitionId, skill],
        [doomedPassive.skillDefinitionId, doomedPassive],
      ]),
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
    return { units: result.units, events: recorder.getEvents() };
  }

  const unitIn = (units: readonly BattleUnit[], id: string): BattleUnit =>
    units.find((unit) => unit.battleUnitId === id)!;

  const effectRedirects = (events: readonly BattleDomainEvent[]) =>
    events
      .filter(
        (event): event is Extract<BattleDomainEvent, { eventType: "DamageRedirected" }> =>
          event.eventType === "DamageRedirected",
      )
      .map((event) => event.payload);

  it("UT-R-INT-02-034: a distributed total redirected from two targets onto one unit is given once", () => {
    const { units, events } = run({ count: 2, supportActionId: DISTRIBUTE_ID });

    // 2つの元の対象から向け直された2適用で総量4を分け合い、引き寄せ先が合計4を受け取る。
    expect(unitIn(units, "enemy:3").currentExtraGauge).toBe(4);
    expect(unitIn(units, "enemy:1").currentExtraGauge).toBe(0);
    expect(unitIn(units, "enemy:2").currentExtraGauge).toBe(0);
    expect(effectRedirects(events)).toEqual([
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

  it("UT-R-INT-02-036: an original target defeated after binding (pre-attack PS) is skipped, not redirected", () => {
    const { units, events } = run({
      count: 1,
      supportActionId: DEBUFF_ID,
      doomedFirstEnemy: true,
    });
    const hasDebuff = (id: string) =>
      unitIn(units, id).appliedEffects.some(
        (effect) => effect.effectActionDefinitionId === createEffectActionDefinitionId(DEBUFF_ID),
      );

    // 束縛（enemy:1）の後、攻撃前PSの自傷で元の対象が戦闘不能になる。
    expect(unitIn(units, "enemy:1").currentHp).toBe(0);
    // 戦闘不能者を対象にできる明示指定が無いため、適用はスキップされ引き寄せ先へも付かない。
    expect(hasDebuff("enemy:3")).toBe(false);
    expect(hasDebuff("enemy:1")).toBe(false);
    expect(effectRedirects(events)).toEqual([]);
  });
});
