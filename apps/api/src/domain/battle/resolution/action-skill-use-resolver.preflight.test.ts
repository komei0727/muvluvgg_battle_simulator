import { describe, expect, it } from "vitest";
import { EventRecorder } from "../events/event-recorder.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import { toGlobalCoordinate } from "../model/global-coordinate.js";
import { createActionId } from "../../shared/event-ids.js";
import { createBattleId } from "../../shared/ids.js";
import {
  createEffectActionDefinitionId,
  createSkillDefinitionId,
  createTargetBindingId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import { createEffectActionDefinition } from "../../catalog/definitions/effect-action-definition-factory.js";
import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { TargetBindingDefinition } from "../../catalog/definitions/effect-sequence.js";
import { SequenceRandomSource } from "../../../testing/random/sequence-random-source.js";
import {
  damageEffectAction,
  passiveSkillOf,
  unit,
  unitDefinitionOf,
} from "../../../testing/fixtures/passive-activation-runtime.js";
import { resolveSkillUse } from "../../../testing/fixtures/indexed-resolution.js";

/**
 * R-ACT-02（選択後の再確認）／`06_戦闘状態遷移.md` EXECUTING #3: 選択済みのAS/EXは、
 * 行動開始時処理と `SkillUseStarting` のPS連鎖を経た最新の盤面で発動条件を確認し直す。
 * 発動条件が参照する対象集合も最新の盤面から副作用なしに求め直す。
 */

const ACTOR = "ally:actor";
const ENEMY = "enemy:1";
const SKILL_ID = "SKL_TEST_PREFLIGHT_AS";
const DAMAGE_ID = "ACT_TEST_PREFLIGHT_DAMAGE";
const MARKER_ACTION_ID = "ACT_TEST_PREFLIGHT_MARKER";
const HEAL_ACTION_ID = "ACT_TEST_PREFLIGHT_HEAL";
const MARKER_ID = "MARKER_TEST_PREFLIGHT_LOCK";
const TGT_ENEMY = createTargetBindingId("TGT_ENEMY");
const TGT_LOW_HP_ALLIES = createTargetBindingId("TGT_LOW_HP_ALLIES");

const ACTOR_DEFINITION = createUnitDefinitionId("UNIT_TEST_PREFLIGHT_ACTOR");
const HEALER_DEFINITION = createUnitDefinitionId("UNIT_TEST_PREFLIGHT_HEALER");
const PLAIN_DEFINITION = createUnitDefinitionId("UNIT_A");

const LOW_HP_ALLIES: TargetBindingDefinition = {
  targetBindingId: TGT_LOW_HP_ALLIES,
  selector: {
    kind: "SELECT",
    side: "ALLY",
    count: "ALL",
    filters: [{ kind: "HP_RATIO", op: "LT", value: 0.7 }],
    order: ["DEFAULT"],
    includeDefeated: false,
  },
};

function attackSkill(
  activationCondition: ConditionDefinition,
  extraBindings: readonly TargetBindingDefinition[] = [],
): SkillDefinition {
  return {
    skillDefinitionId: createSkillDefinitionId(SKILL_ID),
    skillType: "AS",
    cost: { resource: "AP", amount: 1 },
    activationCondition,
    triggers: [],
    counterUpdates: [],
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: [
        {
          targetBindingId: TGT_ENEMY,
          selector: {
            kind: "SELECT",
            side: "ENEMY",
            count: 1,
            filters: [],
            order: ["DEFAULT"],
            includeDefeated: false,
          },
        },
        ...extraBindings,
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: TGT_ENEMY },
          actions: [{ effectActionDefinitionId: createEffectActionDefinitionId(DAMAGE_ID) }],
        },
      ],
    },
    cooldown: { unit: "ACTION", count: 2 },
    traits: {
      priorityAttack: false,
      simultaneousActivationLimited: false,
      exclusiveActivationGroupId: null,
      accuracy: { guaranteedHit: true },
      piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
    },
    metadata: { displayName: SKILL_ID, tags: [] },
  };
}

/** `sourceSelector` の使用者が `SkillUseStarting` を発行したときに、`target` へ効果を与えるPS。 */
function onSkillUseStarting(
  id: string,
  sourceSelector: "SELF" | "OTHER_ALLY",
  effectActionId: string,
  target: TargetBindingDefinition,
): SkillDefinition {
  return passiveSkillOf(id, {
    ppCost: 1,
    triggers: [
      {
        eventType: "SkillUseStarting",
        category: "TIMING",
        sourceSelector,
        targetSelector: "ANY",
        condition: { kind: "TRUE" },
      },
    ],
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: [target],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: target.targetBindingId },
          actions: [{ effectActionDefinitionId: createEffectActionDefinitionId(effectActionId) }],
        },
      ],
    },
  });
}

const markerAction = createEffectActionDefinition(
  {
    effectActionDefinitionId: MARKER_ACTION_ID,
    kind: "APPLY_MARKER",
    payload: {
      markerId: MARKER_ID,
      stack: { policy: "ADD", max: 1 },
      duration: { dispellable: true, linkedEffectGroupId: null },
    },
  },
  "effectAction",
);

const healAction = createEffectActionDefinition(
  {
    effectActionDefinitionId: HEAL_ACTION_ID,
    kind: "HEAL",
    payload: { formula: { kind: "CONSTANT", value: 100 }, distribution: "EVEN" },
  },
  "effectAction",
);

function definitionsWith(
  skill: SkillDefinition,
  passives: readonly { owner: typeof ACTOR_DEFINITION; skill: SkillDefinition }[],
): BattleDefinitions {
  const actions: EffectActionDefinition[] = [
    damageEffectAction(DAMAGE_ID),
    markerAction,
    healAction,
  ];
  const passiveIdsOf = (owner: typeof ACTOR_DEFINITION) =>
    passives.filter((entry) => entry.owner === owner).map((entry) => entry.skill.skillDefinitionId);
  return {
    activeSkillsByUnit: new Map(),
    exSkillByUnit: new Map(),
    effectActions: new Map(actions.map((action) => [action.effectActionDefinitionId, action])),
    unitDefinitions: new Map(
      [ACTOR_DEFINITION, HEALER_DEFINITION, PLAIN_DEFINITION].map((id) => [
        id,
        unitDefinitionOf(id, passiveIdsOf(id)),
      ]),
    ),
    skillDefinitions: new Map(
      [skill, ...passives.map((entry) => entry.skill)].map((definition) => [
        definition.skillDefinitionId,
        definition,
      ]),
    ),
  };
}

function useSkill(
  units: readonly BattleUnit[],
  definitions: BattleDefinitions,
  random = new SequenceRandomSource([]),
) {
  const recorder = new EventRecorder(createBattleId("B_PREFLIGHT"));
  const actor = units.find((candidate) => candidate.battleUnitId === ACTOR)!;
  const skill = definitions.skillDefinitions.get(createSkillDefinitionId(SKILL_ID))!;
  const result = resolveSkillUse(
    actor,
    skill,
    "AS",
    "AS",
    units,
    definitions,
    random,
    recorder,
    1,
    0,
    createActionId("B_PREFLIGHT:action:1"),
    recorder.nextResolutionScopeId(),
  );
  const events = recorder.getEvents();
  return {
    result,
    events,
    types: events.map((event) => event.eventType),
    interruption: events.find((event) => event.eventType === "SkillUseInterrupted"),
  };
}

const actorUnit = () =>
  ({
    ...unit(ACTOR, "ALLY", { unitDefinitionId: ACTOR_DEFINITION, currentPp: 3 }),
    currentAp: 2,
  }) as BattleUnit;
const enemyUnit = () => unit(ENEMY, "ENEMY", { unitDefinitionId: PLAIN_DEFINITION });

/** 中断したスキル使用は本体へ進まない: ダメージ・効果適用・クールタイム設定・開始確定のいずれも無い。 */
function expectInterruptedBeforeBody(observed: ReturnType<typeof useSkill>) {
  expect(observed.interruption?.payload).toEqual(
    expect.objectContaining({
      skillDefinitionId: SKILL_ID,
      reason: "ACTIVATION_CONDITION_UNMET",
      resolvedEffectCount: 0,
      unresolvedEffectCount: 0,
    }),
  );
  for (const absent of [
    "SkillUseStarted",
    "CooldownStarted",
    "DamageApplied",
    "SkillUseCompleted",
  ]) {
    expect(observed.types).not.toContain(absent);
  }
  expect(observed.types.at(-1)).toBe("ActionCompleted");
  // 消費済みのAPは戻さない。
  const actorAfter = observed.result.units.find((candidate) => candidate.battleUnitId === ACTOR)!;
  expect(actorAfter.currentAp).toBe(1);
}

describe("selected AS preflight after SkillUseStarting (R-ACT-02, EXECUTING #3)", () => {
  it("UT-R-ACT-02-016 [R-ACT-02, R-ATM-02]: a marker granted by the user's own pre-skill PS that the activationCondition forbids interrupts the selected AS before its body", () => {
    const skill = attackSkill({
      kind: "NOT",
      condition: { kind: "TARGET_HAS_MARKER", target: { kind: "SELF" }, markerId: MARKER_ID },
    } as ConditionDefinition);
    const lockSelf = onSkillUseStarting("SKL_TEST_PREFLIGHT_LOCK", "SELF", MARKER_ACTION_ID, {
      targetBindingId: createTargetBindingId("TGT_SELF"),
      selector: {
        kind: "SELF",
        count: 1,
        filters: [],
        order: ["DEFAULT"],
        includeDefeated: false,
      },
    });
    const observed = useSkill(
      [actorUnit(), enemyUnit()],
      definitionsWith(skill, [{ owner: ACTOR_DEFINITION, skill: lockSelf }]),
    );

    expect(observed.types).toContain("MarkerApplied");
    expectInterruptedBeforeBody(observed);
  });

  it("UT-R-ACT-02-017 [R-ACT-02, R-TGT-10]: the target set the activationCondition counts is re-resolved on the latest board, so healing the only low-HP ally before the skill interrupts it", () => {
    const skill = attackSkill(
      {
        kind: "TARGET_SET_COUNT",
        target: { kind: "BINDING", targetBindingId: TGT_LOW_HP_ALLIES },
        op: "GTE",
        value: 1,
      } as ConditionDefinition,
      [LOW_HP_ALLIES],
    );
    const healLowAllies = onSkillUseStarting(
      "SKL_TEST_PREFLIGHT_HEAL",
      "OTHER_ALLY",
      HEAL_ACTION_ID,
      { ...LOW_HP_ALLIES, targetBindingId: createTargetBindingId("TGT_HEAL") },
    );
    const wounded = unit("ally:wounded", "ALLY", {
      unitDefinitionId: PLAIN_DEFINITION,
      currentHp: 50,
    });
    const healer = unit("ally:healer", "ALLY", {
      unitDefinitionId: HEALER_DEFINITION,
      currentPp: 3,
    });
    const observed = useSkill(
      [actorUnit(), wounded, healer, enemyUnit()],
      definitionsWith(skill, [{ owner: HEALER_DEFINITION, skill: healLowAllies }]),
    );

    expect(observed.types).toContain("HealApplied");
    expectInterruptedBeforeBody(observed);
  });

  it("UT-R-ACT-02-018 [R-ACT-02, R-SKL-01]: an ON_FIRST_REFERENCE binding the activationCondition counts is probed on the latest board; the AS completes when it still holds and is interrupted once it no longer does", () => {
    const skill = attackSkill(
      {
        kind: "TARGET_SET_COUNT",
        target: { kind: "BINDING", targetBindingId: TGT_LOW_HP_ALLIES },
        op: "GTE",
        value: 1,
      } as ConditionDefinition,
      [{ ...LOW_HP_ALLIES, evaluation: "ON_FIRST_REFERENCE" }],
    );
    const wounded = unit("ally:wounded", "ALLY", {
      unitDefinitionId: PLAIN_DEFINITION,
      currentHp: 50,
    });

    const holds = useSkill([actorUnit(), wounded, enemyUnit()], definitionsWith(skill, []));
    expect(holds.interruption).toBeUndefined();
    expect(holds.types).toContain("SkillUseCompleted");
    expect(holds.types).toContain("CooldownStarted");

    const healer = unit("ally:healer", "ALLY", {
      unitDefinitionId: HEALER_DEFINITION,
      currentPp: 3,
    });
    const healLowAllies = onSkillUseStarting(
      "SKL_TEST_PREFLIGHT_HEAL",
      "OTHER_ALLY",
      HEAL_ACTION_ID,
      { ...LOW_HP_ALLIES, targetBindingId: createTargetBindingId("TGT_HEAL") },
    );
    const broken = useSkill(
      [actorUnit(), wounded, healer, enemyUnit()],
      definitionsWith(skill, [{ owner: HEALER_DEFINITION, skill: healLowAllies }]),
    );
    expectInterruptedBeforeBody(broken);
  });

  it("UT-R-ACT-02-019 [R-ACT-02, R-TGT-11]: the preflight probes a RANDOM binding without drawing, so only the body's own draw is consumed and decides the target", () => {
    const skill = attackSkill({
      kind: "TARGET_SET_COUNT",
      target: { kind: "BINDING", targetBindingId: TGT_ENEMY },
      op: "GTE",
      value: 1,
    } as ConditionDefinition);
    const randomSkill: SkillDefinition = {
      ...skill,
      resolution: {
        ...skill.resolution,
        targetBindings: [
          {
            targetBindingId: TGT_ENEMY,
            selector: {
              kind: "SELECT",
              side: "ENEMY",
              count: 1,
              filters: [],
              order: ["RANDOM"],
              includeDefeated: false,
            },
          },
        ],
      },
    };
    const front = unit("enemy:front", "ENEMY", { unitDefinitionId: PLAIN_DEFINITION });
    const backPosition = { column: "LEFT", row: "BACK" } as const;
    const back: BattleUnit = {
      ...unit("enemy:back", "ENEMY", { unitDefinitionId: PLAIN_DEFINITION }),
      position: backPosition,
      globalCoordinate: toGlobalCoordinate("ENEMY", backPosition),
    };
    const random = new SequenceRandomSource([0.99]);
    const observed = useSkill([actorUnit(), front, back], definitionsWith(randomSkill, []), random);

    expect(observed.interruption).toBeUndefined();
    expect(random.consumedValues).toEqual([0.99]);
    const damaged = observed.events
      .filter((event) => event.eventType === "DamageApplied")
      .flatMap((event) => event.targetUnitIds ?? []);
    expect(damaged).toEqual(["enemy:back"]);
  });

  it("UT-R-ACT-02-020 [R-ACT-02, R-ATM-02]: when the preflight passes, the effect targets are bound on the board left by the pre-skill PS, so an ally it fully healed is no longer healed by the skill", () => {
    const skill = attackSkill(
      {
        kind: "TARGET_SET_COUNT",
        target: { kind: "BINDING", targetBindingId: TGT_LOW_HP_ALLIES },
        op: "GTE",
        value: 1,
      } as ConditionDefinition,
      [LOW_HP_ALLIES],
    );
    const healSkill: SkillDefinition = {
      ...skill,
      resolution: {
        ...skill.resolution,
        steps: [
          {
            kind: "ACTION",
            stepCondition: { kind: "TRUE" },
            targetCondition: { kind: "TRUE" },
            target: { kind: "BINDING", targetBindingId: TGT_LOW_HP_ALLIES },
            actions: [{ effectActionDefinitionId: createEffectActionDefinitionId(HEAL_ACTION_ID) }],
          },
        ],
      },
    };
    // 開始前PSはHP割合の最も低い味方1体（50%）だけを全回復させる。60%の味方が残るので再確認は通る。
    const healLowest = onSkillUseStarting("SKL_TEST_PREFLIGHT_HEAL", "OTHER_ALLY", HEAL_ACTION_ID, {
      targetBindingId: createTargetBindingId("TGT_HEAL"),
      selector: {
        kind: "SELECT",
        side: "ALLY",
        count: 1,
        filters: [],
        order: ["LOWEST_HP_RATIO"],
        includeDefeated: false,
      },
    });
    const half = unit("ally:half", "ALLY", { unitDefinitionId: PLAIN_DEFINITION, currentHp: 50 });
    const sixty = unit("ally:sixty", "ALLY", { unitDefinitionId: PLAIN_DEFINITION, currentHp: 60 });
    const healer = unit("ally:healer", "ALLY", {
      unitDefinitionId: HEALER_DEFINITION,
      currentPp: 3,
    });
    const observed = useSkill(
      [actorUnit(), half, sixty, healer, enemyUnit()],
      definitionsWith(healSkill, [{ owner: HEALER_DEFINITION, skill: healLowest }]),
    );

    expect(observed.interruption).toBeUndefined();
    const starting = observed.types.indexOf("SkillUseStarting");
    const selected = observed.events.find(
      (event) => event.eventType === "TargetsSelected" && event.sourceUnitId === ACTOR,
    )!;
    // 対象の確定は開始前PSの後。
    expect(observed.events.indexOf(selected)).toBeGreaterThan(starting);
    const healedBySkill = observed.events
      .filter(
        (event) => event.eventType === "HealApplied" && event.skillUseId === selected.skillUseId,
      )
      .flatMap((event) => event.targetUnitIds ?? []);
    expect(healedBySkill).toEqual(["ally:sixty"]);
  });

  it("UT-R-ACT-02-021 [R-ACT-02, R-TGT-11]: an AS interrupted by the preflight draws no random number for its RANDOM binding", () => {
    const skill = attackSkill({
      kind: "NOT",
      condition: { kind: "TARGET_HAS_MARKER", target: { kind: "SELF" }, markerId: MARKER_ID },
    } as ConditionDefinition);
    const randomSkill: SkillDefinition = {
      ...skill,
      resolution: {
        ...skill.resolution,
        targetBindings: [
          {
            targetBindingId: TGT_ENEMY,
            selector: {
              kind: "SELECT",
              side: "ENEMY",
              count: 1,
              filters: [],
              order: ["RANDOM"],
              includeDefeated: false,
            },
          },
        ],
      },
    };
    const lockSelf = onSkillUseStarting("SKL_TEST_PREFLIGHT_LOCK", "SELF", MARKER_ACTION_ID, {
      targetBindingId: createTargetBindingId("TGT_SELF"),
      selector: { kind: "SELF", count: 1, filters: [], order: ["DEFAULT"], includeDefeated: false },
    });
    const second = unit("enemy:2", "ENEMY", { unitDefinitionId: PLAIN_DEFINITION });
    const random = new SequenceRandomSource([0.5]);
    const observed = useSkill(
      [actorUnit(), enemyUnit(), second],
      definitionsWith(randomSkill, [{ owner: ACTOR_DEFINITION, skill: lockSelf }]),
      random,
    );

    expectInterruptedBeforeBody(observed);
    expect(random.consumedValues).toEqual([]);
  });

  it("UT-R-ACT-02-022 [R-ACT-02, R-SKL-01]: when an enemy PS reacting to SkillUseStarting defeats the user, the AS is interrupted with ACTOR_DEFEATED before its targets are bound", () => {
    const skill = attackSkill({ kind: "TRUE" });
    const randomSkill: SkillDefinition = {
      ...skill,
      resolution: {
        ...skill.resolution,
        targetBindings: [
          {
            targetBindingId: TGT_ENEMY,
            selector: {
              kind: "SELECT",
              side: "ENEMY",
              count: 1,
              filters: [],
              order: ["RANDOM"],
              includeDefeated: false,
            },
          },
        ],
      },
    };
    const ambushBase = onSkillUseStarting("SKL_TEST_PREFLIGHT_AMBUSH", "SELF", DAMAGE_ID, {
      targetBindingId: createTargetBindingId("TGT_USER"),
      selector: {
        kind: "SELECT",
        side: "ENEMY",
        count: 1,
        filters: [],
        order: ["DEFAULT"],
        includeDefeated: false,
      },
    });
    const ambush: SkillDefinition = {
      ...ambushBase,
      triggers: [{ ...ambushBase.triggers[0]!, sourceSelector: "ENEMY" }],
      traits: { ...ambushBase.traits, accuracy: { guaranteedHit: true } },
    };
    const user = { ...actorUnit(), currentHp: 1 };
    const ambusher = unit("enemy:1", "ENEMY", {
      unitDefinitionId: HEALER_DEFINITION,
      currentPp: 3,
    });
    const second = unit("enemy:2", "ENEMY", { unitDefinitionId: PLAIN_DEFINITION });
    const random = new SequenceRandomSource([]);
    const observed = useSkill(
      [user, ambusher, second],
      definitionsWith(randomSkill, [{ owner: HEALER_DEFINITION, skill: ambush }]),
      random,
    );

    expect(observed.types).toContain("UnitDefeated");
    expect(observed.interruption?.payload).toEqual(
      expect.objectContaining({
        reason: "ACTOR_DEFEATED",
        resolvedEffectCount: 0,
        unresolvedEffectCount: 0,
      }),
    );
    for (const absent of ["CooldownStarted", "SkillUseStarted"]) {
      expect(observed.types).not.toContain(absent);
    }
    // 開始前PS自身の対象だけが確定している。
    expect(
      observed.events
        .filter((event) => event.eventType === "TargetsSelected")
        .map((event) => event.sourceUnitId),
    ).toEqual([ambusher.battleUnitId]);
    expect(random.consumedValues).toEqual([]);
  });
});
