import { describe, expect, it } from "vitest";
import { createSkillDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";
import { createEffectActionDefinition } from "../../domain/catalog/definitions/effect-action-definition-factory.js";
import type {
  EffectActionDefinition,
  EffectActionDefinitionInput,
} from "../../domain/catalog/definitions/effect-action-definition.js";
import {
  createSkillDefinition,
  type SkillDefinition,
  type SkillDefinitionInput,
} from "../../domain/catalog/definitions/skill-definition.js";
import type { EffectStepDefinitionInput } from "../../domain/catalog/definitions/effect-sequence.js";
import { CatalogBuilder } from "../../testing/scenario/catalog-builder.js";
import {
  battleCommand,
  formationSlot,
  hpCostEffectAction,
  unitDefinition,
} from "../../testing/scenario/definition-builders.js";
import { assertBattleInvariants, runScenario } from "../../testing/scenario/run-scenario.js";

/**
 * R-EFF-04 `timeLimit.countTriggerSkillUse`: 攻撃前観測（`UnitBeingAttacked`）で付与した
 * ガードを、契機のスキル使用の攻撃だけに適用・消費し、未消費なら契機のスキル使用の終了で
 * 失効させる。攻撃単位の区切り（多段・別のDAMAGE・追撃）は R-EFF-07 に従う。
 */
describe("countTriggerSkillUse: a pre-attack guard is bound to the triggering skill use (R-EFF-04, R-EFF-07)", () => {
  const GUARDIAN = "ally:1";
  const GUARD_ID = "ACT_BOUND_GUARD";

  function action(input: EffectActionDefinitionInput): EffectActionDefinition {
    return createEffectActionDefinition(input, "effectAction");
  }

  function skill(input: SkillDefinitionInput): SkillDefinition {
    return createSkillDefinition(input);
  }

  /** 攻撃前観測ごとに自身へ50%のガードを付ける（1回の攻撃で消費）。 */
  const guardAction = action({
    effectActionDefinitionId: GUARD_ID,
    kind: "APPLY_DAMAGE_MOD",
    payload: {
      direction: "INCOMING",
      guard: true,
      damageType: null,
      formula: { kind: "CONSTANT", value: -0.5 },
      stacking: { mode: "NON_STACKABLE" },
      duration: {
        dispellable: true,
        timeLimit: { unit: "SKILL_USE", count: 1, countTriggerSkillUse: true },
        consumption: { kind: "NEXT_INCOMING_ATTACK", maxCount: 1 },
      },
    },
  });

  const guardPassive = skill({
    skillDefinitionId: "SKL_GUARD_PS",
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    triggers: [
      {
        eventType: "UnitBeingAttacked",
        category: "TIMING",
        sourceSelector: "ENEMY",
        targetSelector: "SELF",
      },
    ],
    resolution: {
      kind: "IMMEDIATE",
      steps: [
        {
          kind: "ACTION",
          target: { kind: "SELF" },
          actions: [{ effectActionDefinitionId: GUARD_ID }],
        },
      ],
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "guard" },
  });

  function damage(id: string, hitCount = 1): EffectActionDefinition {
    return action({
      effectActionDefinitionId: id,
      kind: "DAMAGE",
      payload: {
        damageType: "PHYSICAL",
        formula: { kind: "SKILL_POWER", power: 1 },
        hitCount,
        critical: { mode: "PREVENTED" },
      },
    });
  }

  const enemyBinding = {
    targetBindingId: "TGT_ENEMY",
    selector: { kind: "SELECT", side: "ENEMY", count: 1, order: ["DEFAULT"] },
  } as const;

  function enemyStep(...actionIds: readonly string[]): EffectStepDefinitionInput {
    return {
      kind: "ACTION",
      target: { kind: "BINDING", targetBindingId: "TGT_ENEMY" },
      actions: actionIds.map((effectActionDefinitionId) => ({ effectActionDefinitionId })),
    };
  }

  function attackerSkill(
    id: string,
    steps: readonly EffectStepDefinitionInput[],
    skillType: "AS" | "PS" = "AS",
  ): SkillDefinitionInput {
    return {
      skillDefinitionId: id,
      skillType,
      cost: skillType === "AS" ? { resource: "AP", amount: 1 } : { resource: "PP", amount: 1 },
      resolution: { kind: "IMMEDIATE", targetBindings: [enemyBinding], steps },
      cooldown: { unit: "ACTION", count: 0 },
      traits: {},
      metadata: { displayName: id },
    };
  }

  interface BoardOptions {
    readonly attackerSkills: readonly SkillDefinition[];
    readonly effectActions: readonly EffectActionDefinition[];
    readonly guardianPp?: number;
    readonly attackerPassives?: readonly string[];
    readonly extraEnemies?: readonly {
      readonly id: string;
      readonly passives: readonly string[];
    }[];
    readonly guardianSkills?: readonly string[];
    readonly turnLimit?: number;
  }

  function run(options: BoardOptions) {
    const catalog = new CatalogBuilder()
      .withUnit(
        unitDefinition("UNIT_GUARDIAN", {
          baseStats: {
            maximumHp: 100000,
            defense: 0,
            actionSpeed: 200,
            maximumAp: options.guardianSkills === undefined ? 0 : 1,
            maximumPp: options.guardianPp ?? 3,
          },
          activeSkillDefinitionIds: (options.guardianSkills ?? []).map((id) =>
            createSkillDefinitionId(id),
          ),
          passiveSkillDefinitionIds: [createSkillDefinitionId("SKL_GUARD_PS")],
        }),
        unitDefinition("UNIT_ATTACKER", {
          baseStats: { maximumHp: 100000, attack: 100, defense: 0, maximumAp: 1 },
          activeSkillDefinitionIds: options.attackerSkills
            .filter((definition) => definition.skillType === "AS")
            .map((definition) => definition.skillDefinitionId),
          passiveSkillDefinitionIds: (options.attackerPassives ?? []).map((id) =>
            createSkillDefinitionId(id),
          ),
        }),
        ...(options.extraEnemies ?? []).map((extra) =>
          unitDefinition(extra.id, {
            baseStats: { maximumHp: 100000, attack: 100, defense: 0, maximumAp: 0 },
            passiveSkillDefinitionIds: extra.passives.map((id) => createSkillDefinitionId(id)),
          }),
        ),
      )
      .withSkill(guardPassive, ...options.attackerSkills)
      .withEffectAction(guardAction, ...options.effectActions)
      .build();
    return runScenario({
      catalog,
      command: battleCommand({
        allyFormation: { slots: [formationSlot("UNIT_GUARDIAN", 0)], memoryDefinitionIds: [] },
        enemyFormation: {
          slots: [
            formationSlot("UNIT_ATTACKER", 0),
            ...(options.extraEnemies ?? []).map((extra, index) =>
              formationSlot(extra.id, (index + 1) as 1 | 2),
            ),
          ],
          memoryDefinitionIds: [],
        },
        turnLimit: options.turnLimit ?? 1,
      }),
      randomValues: Array.from({ length: 200 }, () => 0.5),
    });
  }

  /** ガードの付与・失効と、守護者への各ヒットのガード倍率を発生順に並べる。 */
  function guardTimeline(result: ReturnType<typeof run>): readonly string[] {
    const timeline: string[] = [];
    for (const event of result.events) {
      const details = event.details as Record<string, unknown>;
      switch (event.type) {
        case "SKILL_USE_STARTED":
        case "SKILL_USE_COMPLETED":
        case "SKILL_USE_INTERRUPTED":
        case "CHARGE_RELEASE_COMPLETED":
          if (details["skillDefinitionId"] !== "SKL_GUARD_PS") {
            timeline.push(`${event.type}(${String(details["skillDefinitionId"])})`);
          }
          break;
        case "EFFECT_APPLIED":
          if (details["effectActionDefinitionId"] === GUARD_ID) {
            timeline.push("GUARD_APPLIED");
          }
          break;
        case "EFFECT_EXPIRED":
          if (details["effectActionDefinitionId"] === GUARD_ID) {
            timeline.push(`GUARD_EXPIRED(${String(details["reason"])})`);
          }
          break;
        case "DAMAGE_CALCULATED":
          if (details["targetUnitId"] === GUARDIAN) {
            timeline.push(`HIT(${String(details["guardMultiplier"])})`);
          }
          break;
        default:
          break;
      }
    }
    return timeline;
  }

  it("SCN-BTL-043 [R-EFF-04, R-EFF-07]: guards every hit of the triggering multi-hit attack and is consumed once", () => {
    const result = run({
      attackerSkills: [skill(attackerSkill("SKL_MULTI_HIT", [enemyStep("ACT_MULTI_HIT")]))],
      effectActions: [damage("ACT_MULTI_HIT", 3)],
    });
    expect(guardTimeline(result)).toEqual([
      "SKILL_USE_STARTED(SKL_MULTI_HIT)",
      "GUARD_APPLIED",
      "HIT(0.5)",
      "HIT(0.5)",
      "HIT(0.5)",
      "GUARD_EXPIRED(CONSUMPTION)",
      "SKILL_USE_COMPLETED(SKL_MULTI_HIT)",
    ]);
    assertBattleInvariants(result);
  });

  it("SCN-BTL-044 [R-EFF-04, R-EFF-07, R-HIT-02]: is consumed once even when every hit of the triggering attack is evaded", () => {
    const evasion = action({
      effectActionDefinitionId: "ACT_SELF_EVASION",
      kind: "APPLY_STATUS",
      payload: {
        status: "EVASION",
        probability: 1,
        appliesTo: { incomingActionKinds: ["DAMAGE"] },
        duration: { dispellable: true, timeLimit: { unit: "ACTION", count: 2 } },
      },
    });
    const result = run({
      attackerSkills: [
        skill(attackerSkill("SKL_MULTI_HIT", [enemyStep("ACT_MULTI_HIT")])),
        skill({
          skillDefinitionId: "SKL_SELF_EVASION",
          skillType: "AS",
          cost: { resource: "AP", amount: 1 },
          resolution: {
            kind: "IMMEDIATE",
            steps: [
              {
                kind: "ACTION",
                target: { kind: "SELF" },
                actions: [{ effectActionDefinitionId: "ACT_SELF_EVASION" }],
              },
            ],
          },
          cooldown: { unit: "ACTION", count: 0 },
          traits: {},
          metadata: { displayName: "evasion" },
        }),
      ],
      effectActions: [damage("ACT_MULTI_HIT", 2), evasion],
      guardianSkills: ["SKL_SELF_EVASION"],
    });
    expect(guardTimeline(result)).toEqual([
      "SKILL_USE_STARTED(SKL_SELF_EVASION)",
      "SKILL_USE_COMPLETED(SKL_SELF_EVASION)",
      "SKILL_USE_STARTED(SKL_MULTI_HIT)",
      "GUARD_APPLIED",
      "GUARD_EXPIRED(CONSUMPTION)",
      "SKILL_USE_COMPLETED(SKL_MULTI_HIT)",
    ]);
    assertBattleInvariants(result);
  });

  it("SCN-BTL-045 [R-EFF-04, R-EFF-07]: a second DAMAGE of the same skill use belongs to the same attack, which the consumed guard still covers", () => {
    const result = run({
      attackerSkills: [
        skill(attackerSkill("SKL_TWO_DAMAGES", [enemyStep("ACT_FIRST"), enemyStep("ACT_SECOND")])),
      ],
      effectActions: [damage("ACT_FIRST"), damage("ACT_SECOND")],
    });
    expect(guardTimeline(result)).toEqual([
      "SKILL_USE_STARTED(SKL_TWO_DAMAGES)",
      "GUARD_APPLIED",
      "HIT(0.5)",
      "HIT(0.5)",
      "GUARD_EXPIRED(CONSUMPTION)",
      "SKILL_USE_COMPLETED(SKL_TWO_DAMAGES)",
    ]);
    assertBattleInvariants(result);
  });

  it("SCN-BTL-046 [R-EFF-04, R-EFF-07, R-FUP-01]: a follow-up riding the triggering attack is another attack, which the consumed guard no longer covers", () => {
    const followUp = action({
      effectActionDefinitionId: "ACT_SELF_FOLLOW_UP",
      kind: "APPLY_FOLLOW_UP_ATTACK",
      payload: {
        damage: { damageType: "PHYSICAL", formula: { kind: "SKILL_POWER", power: 1 } },
        duration: {
          dispellable: true,
          consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 },
        },
      },
    });
    const result = run({
      attackerSkills: [
        skill(
          attackerSkill("SKL_FOLLOWED_ATTACK", [
            {
              kind: "ACTION",
              target: { kind: "SELF" },
              actions: [{ effectActionDefinitionId: "ACT_SELF_FOLLOW_UP" }],
            },
            enemyStep("ACT_MAIN"),
          ]),
        ),
      ],
      effectActions: [damage("ACT_MAIN"), followUp],
    });
    expect(guardTimeline(result)).toEqual([
      "SKILL_USE_STARTED(SKL_FOLLOWED_ATTACK)",
      "GUARD_APPLIED",
      "HIT(0.5)",
      "GUARD_EXPIRED(CONSUMPTION)",
      "HIT(1)",
      "SKILL_USE_COMPLETED(SKL_FOLLOWED_ATTACK)",
    ]);
    assertBattleInvariants(result);
  });

  /** 実行されない分岐（生存99体以上）の中で守護者を攻撃する。攻撃前観測だけは届く。 */
  const unexecutedBranch: EffectStepDefinitionInput = {
    kind: "BRANCH",
    condition: {
      kind: "TARGET_SET_COUNT",
      target: { kind: "BINDING", targetBindingId: "TGT_ENEMY" },
      countOf: "ALIVE",
      op: "GTE",
      value: 99,
    },
    thenSteps: [enemyStep("ACT_SKIPPED")],
    elseSteps: [],
  };

  it("SCN-BTL-047 [R-EFF-04, R-ATM-03]: when the triggering attack never comes, the guard expires at that skill use's end and does not cover another unit's attack in the same action", () => {
    const result = run({
      attackerSkills: [
        skill(attackerSkill("SKL_SKIPPING", [unexecutedBranch])),
        skill({
          ...attackerSkill("SKL_ALLY_FOLLOWER_PS", [enemyStep("ACT_FOLLOWER")], "PS"),
          triggers: [
            {
              eventType: "SkillUseCompleted",
              category: "FACT",
              sourceSelector: "ALLY",
              targetSelector: "ANY",
            },
          ],
        }),
      ],
      effectActions: [damage("ACT_SKIPPED"), damage("ACT_FOLLOWER")],
      extraEnemies: [{ id: "UNIT_FOLLOWER", passives: ["SKL_ALLY_FOLLOWER_PS"] }],
      // 2件目のガードを付けさせず、1件目の持ち越しだけを観測する。
      guardianPp: 1,
    });
    expect(guardTimeline(result)).toEqual([
      "SKILL_USE_STARTED(SKL_SKIPPING)",
      "GUARD_APPLIED",
      "GUARD_EXPIRED(TIME_LIMIT)",
      "SKILL_USE_COMPLETED(SKL_SKIPPING)",
      "HIT(1)",
    ]);
    assertBattleInvariants(result);
  });

  function chargeAttack(id: string, releaseSteps: readonly EffectStepDefinitionInput[]) {
    return skill({
      skillDefinitionId: id,
      skillType: "AS",
      cost: { resource: "AP", amount: 1 },
      resolution: {
        kind: "CHARGE",
        steps: [],
        chargeRelease: { targetBindings: [enemyBinding], steps: releaseSteps },
      },
      cooldown: { unit: "ACTION", count: 0 },
      traits: {},
      metadata: { displayName: id },
    });
  }

  it("SCN-BTL-048 [R-EFF-04, R-SKL-05]: a charge release is the triggering skill use — its hits are guarded, and an unused guard expires before ChargeReleaseCompleted", () => {
    const consumed = run({
      attackerSkills: [chargeAttack("SKL_CHARGE_HIT", [enemyStep("ACT_RELEASE")])],
      effectActions: [damage("ACT_RELEASE", 2)],
    });
    expect(guardTimeline(consumed)).toEqual([
      "GUARD_APPLIED",
      "HIT(0.5)",
      "HIT(0.5)",
      "GUARD_EXPIRED(CONSUMPTION)",
      "CHARGE_RELEASE_COMPLETED(SKL_CHARGE_HIT)",
    ]);
    assertBattleInvariants(consumed);

    const unused = run({
      attackerSkills: [chargeAttack("SKL_CHARGE_SKIP", [unexecutedBranch])],
      effectActions: [damage("ACT_SKIPPED")],
    });
    expect(guardTimeline(unused)).toEqual([
      "GUARD_APPLIED",
      "GUARD_EXPIRED(TIME_LIMIT)",
      "CHARGE_RELEASE_COMPLETED(SKL_CHARGE_SKIP)",
    ]);
    assertBattleInvariants(unused);
  });

  it("SCN-BTL-049 [R-EFF-04, R-SKL-01]: when the attacker is defeated before the guarded attack, the guard expires before SkillUseInterrupted", () => {
    const result = run({
      attackerSkills: [
        skill(
          attackerSkill("SKL_SELF_DEFEAT", [
            {
              kind: "ACTION",
              target: { kind: "SELF" },
              actions: [{ effectActionDefinitionId: "ACT_SELF_COST" }],
            },
            enemyStep("ACT_NEVER"),
          ]),
        ),
      ],
      effectActions: [hpCostEffectAction("ACT_SELF_COST", 1), damage("ACT_NEVER")],
    });
    expect(guardTimeline(result)).toEqual([
      "SKILL_USE_STARTED(SKL_SELF_DEFEAT)",
      "GUARD_APPLIED",
      "GUARD_EXPIRED(TIME_LIMIT)",
      "SKILL_USE_INTERRUPTED(SKL_SELF_DEFEAT)",
    ]);
    assertBattleInvariants(result);
  });

  it("SCN-BTL-050 [R-EFF-04, R-ATM-03]: an attack by another unit that cuts in before the triggering attack neither uses nor consumes the guard, which stays for the triggering attack", () => {
    const result = run({
      attackerSkills: [
        skill(attackerSkill("SKL_MAIN_ATTACK", [enemyStep("ACT_MAIN")])),
        skill({
          ...attackerSkill("SKL_CUT_IN_PS", [enemyStep("ACT_CUT_IN")], "PS"),
          triggers: [
            {
              eventType: "UnitBeingAttacked",
              category: "TIMING",
              sourceSelector: "ALLY",
              targetSelector: "ENEMY",
            },
          ],
        }),
      ],
      effectActions: [damage("ACT_MAIN"), damage("ACT_CUT_IN")],
      extraEnemies: [{ id: "UNIT_CUT_IN", passives: ["SKL_CUT_IN_PS"] }],
      // 割り込んだ攻撃で2件目のガードを付けさせず、1件目の扱いだけを観測する。
      guardianPp: 1,
    });
    expect(guardTimeline(result)).toEqual([
      "SKILL_USE_STARTED(SKL_MAIN_ATTACK)",
      "GUARD_APPLIED",
      "HIT(1)",
      "HIT(0.5)",
      "GUARD_EXPIRED(CONSUMPTION)",
      "SKILL_USE_COMPLETED(SKL_MAIN_ATTACK)",
    ]);
    assertBattleInvariants(result);
  });
});
