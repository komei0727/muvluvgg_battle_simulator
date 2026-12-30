import {
  createEffectActionDefinitionId,
  createSkillDefinitionId,
  createTargetBindingId,
} from "../../domain/catalog/definitions/catalog-ids.js";
import { createMemoryDefinition } from "../../domain/catalog/definitions/memory-definition.js";
import type { SkillDefinition } from "../../domain/catalog/definitions/skill-definition.js";
import type { TargetSelectorDefinition } from "../../domain/catalog/definitions/target-selector-definition.js";
import { CatalogBuilder, type TestBattleCatalog } from "./catalog-builder.js";
import { selfEffectSkill, statModEffectAction, unitDefinition } from "./definition-builders.js";

/**
 * 戦術演習の開始時点プレビューの検証盤面。能力値順の付与先・契機依存のPS・開始時の速度メモリーを
 * 1つのCatalogへ置き、ユースケースとHTTPの両方のテストで同じ盤面を使う。
 */
export const BUFF_SKILL_ID = "SKL_BUFF_HIGHEST_ATTACK";
export const DEFENSE_UP_ID = "ACT_DEFENSE_UP";
export const SPEED_UP_ID = "ACT_SPEED_UP";
const IDLE_SKILL_ID = "SKL_IDLE";
const IDLE_ACTION_ID = "ACT_IDLE";
export const SPEED_MEMORY_ID = "MEM_OPENING_SPEED";
export const TRIGGER_PS_ID = "SKL_TRIGGER_PS";
export const BUFF_BINDING = "TGT_HIGHEST_ATTACK_ALLY";
export const TURN_START_PS_ID = "SKL_TURN_START_PS";
export const TURN_START_BINDING = "TGT_LOWEST_ATTACK_ALLY";

const HIGHEST_ATTACK_ALLY: TargetSelectorDefinition = {
  kind: "SELECT",
  side: "ALLY",
  count: 1,
  filters: [],
  order: ["HIGHEST_ATTACK"],
  includeDefeated: false,
};

/**
 * 攻撃力が最も高い味方1体へ防御力を上げるAS。攻撃力を変えない効果にするのは、
 * プレビューから実際の発動までの間に選択の基準が動かないようにするためである。
 */
function buffHighestAttackSkill(selfLast: boolean): SkillDefinition {
  const binding = createTargetBindingId(BUFF_BINDING);
  // 自身を後回しにしてから攻撃力の低い順に並べると、候補の攻撃力は単調に並ばない。
  const selector: TargetSelectorDefinition = selfLast
    ? { ...HIGHEST_ATTACK_ALLY, order: ["SELF_LOWEST_PRIORITY", "LOWEST_ATTACK"] }
    : HIGHEST_ATTACK_ALLY;
  return {
    ...selfEffectSkill(BUFF_SKILL_ID, []),
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: [{ targetBindingId: binding, selector }],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: binding },
          actions: [{ effectActionDefinitionId: createEffectActionDefinitionId(DEFENSE_UP_ID) }],
        },
      ],
    },
  };
}

/**
 * 契機の対象を攻撃力順に並べて選ぶPS。契機の文脈がないと解決できない。`triggerTargetFirst`なら
 * 盤面の敵から、契機の対象を先頭にして選ぶ。
 */
function triggerTargetPassive(triggerTargetFirst: boolean): SkillDefinition {
  const binding = createTargetBindingId("TGT_TRIGGER_TARGET");
  return {
    ...selfEffectSkill(TRIGGER_PS_ID, []),
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    triggers: [
      {
        eventType: "DamageApplied",
        category: "FACT",
        sourceSelector: "ALLY",
        targetSelector: "ENEMY",
        condition: { kind: "TRUE" },
      },
    ] as unknown as SkillDefinition["triggers"],
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: [
        {
          targetBindingId: binding,
          selector: triggerTargetFirst
            ? {
                kind: "SELECT",
                side: "ENEMY",
                count: 1,
                filters: [],
                order: ["TRIGGER_TARGET_FIRST", "HIGHEST_ATTACK"],
                includeDefeated: false,
              }
            : {
                kind: "TRIGGER_TARGET",
                count: 1,
                filters: [],
                order: ["HIGHEST_ATTACK"],
                includeDefeated: false,
              },
        },
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: binding },
          actions: [{ effectActionDefinitionId: createEffectActionDefinitionId(DEFENSE_UP_ID) }],
        },
      ],
    },
  };
}

/**
 * ターン開始時に攻撃力が最も低い味方1体の防御力を上げるPS。攻撃力を変えないため、
 * 開始時の選択とプレビュー時点の選び直しが一致する。
 */
function turnStartPassive(): SkillDefinition {
  const binding = createTargetBindingId(TURN_START_BINDING);
  return {
    ...selfEffectSkill(TURN_START_PS_ID, []),
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    triggers: [
      {
        eventType: "TurnStarted",
        category: "FACT",
        sourceSelector: "ANY",
        targetSelector: "ANY",
        condition: { kind: "TRUE" },
      },
    ] as unknown as SkillDefinition["triggers"],
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: [
        {
          targetBindingId: binding,
          selector: { ...HIGHEST_ATTACK_ALLY, order: ["LOWEST_ATTACK"] },
        },
      ],
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: binding },
          actions: [{ effectActionDefinitionId: createEffectActionDefinitionId(DEFENSE_UP_ID) }],
        },
      ],
    },
  };
}

/** 戦闘開始時に、2番目の味方（最遅）の速度を1行動だけ上げて最速にするメモリー。 */
function openingSpeedMemory() {
  return createMemoryDefinition({
    memoryDefinitionId: SPEED_MEMORY_ID,
    triggeredEffects: [
      {
        trigger: {
          eventType: "BattleStarted",
          category: "FACT",
          sourceSelector: "ANY",
          targetSelector: "ANY",
        },
        effectSequence: {
          targetBindings: [
            {
              targetBindingId: "TGT_SLOWEST_ALLY",
              selector: { kind: "SELECT", side: "ALLY", count: 1, order: ["SLOWEST"] },
            },
          ],
          steps: [
            {
              kind: "ACTION",
              target: { kind: "BINDING", targetBindingId: "TGT_SLOWEST_ALLY" },
              actions: [{ effectActionDefinitionId: SPEED_UP_ID }],
            },
          ],
        },
      },
    ],
    metadata: { displayName: "Opening speed" },
  });
}

/**
 * 味方3体と演習敵1体。`UNIT_LEADER`が最速で`SKL_BUFF_HIGHEST_ATTACK`を使い、
 * 他の2体は攻撃力だけが違う（`tiedAttack`なら同値）。`turnStartPassive`なら`UNIT_STRONG`が
 * ターン開始時のPS（攻撃力が最も低い味方の防御力を上げる）を持つ。`selfLastBuff`なら
 * `SKL_BUFF_HIGHEST_ATTACK`の付与先を「自身を後回し→攻撃力の低い順」で選ぶ。
 */
export function previewCatalog(
  options: {
    readonly tiedAttack?: boolean;
    readonly turnStartPassive?: boolean;
    readonly selfLastBuff?: boolean;
    readonly triggerTargetFirst?: boolean;
  } = {},
): TestBattleCatalog {
  const idle = [createSkillDefinitionId(IDLE_SKILL_ID)];
  return new CatalogBuilder()
    .withUnit(
      unitDefinition("UNIT_LEADER", {
        baseStats: { attack: 10, actionSpeed: 30, maximumAp: 1 },
        activeSkillDefinitionIds: [createSkillDefinitionId(BUFF_SKILL_ID)],
        passiveSkillDefinitionIds: [createSkillDefinitionId(TRIGGER_PS_ID)],
      }),
      unitDefinition("UNIT_STRONG", {
        baseStats: { attack: 50, actionSpeed: 20, maximumAp: 1 },
        activeSkillDefinitionIds: idle,
        ...(options.turnStartPassive === true
          ? { passiveSkillDefinitionIds: [createSkillDefinitionId(TURN_START_PS_ID)] }
          : {}),
      }),
      unitDefinition("UNIT_SLOW", {
        baseStats: {
          attack: options.tiedAttack === true ? 50 : 40,
          actionSpeed: 15,
          maximumAp: 1,
        },
        activeSkillDefinitionIds: idle,
      }),
      unitDefinition("UNIT_TARGET", {
        category: "EXERCISE_ENEMY",
        exerciseActive: true,
        baseStats: { maximumHp: 100000, defense: 0, actionSpeed: 1, maximumAp: 1 },
        activeSkillDefinitionIds: idle,
      }),
    )
    .withSkill(
      buffHighestAttackSkill(options.selfLastBuff === true),
      triggerTargetPassive(options.triggerTargetFirst === true),
      turnStartPassive(),
      selfEffectSkill(IDLE_SKILL_ID, [IDLE_ACTION_ID]),
    )
    .withEffectAction(
      statModEffectAction(DEFENSE_UP_ID, { stat: "DEFENSE", value: 5 }),
      statModEffectAction(SPEED_UP_ID, { stat: "ACTION_SPEED", value: 100 }),
      statModEffectAction(IDLE_ACTION_ID, { stat: "DEFENSE", value: 1 }),
    )
    .withMemory(openingSpeedMemory())
    .build();
}
