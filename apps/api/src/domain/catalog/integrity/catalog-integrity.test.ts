import type { AttackDefinitionInput } from "../definitions/attack-definition.js";
import { describe, expect, it } from "vitest";
import { DomainValidationError } from "../../shared/errors.js";
import {
  buildCatalogIndex,
  CatalogIntegrityError,
  type CatalogDefinitions,
} from "./catalog-integrity.js";
import type { CatalogIntegrityViolation } from "./catalog-integrity-violation.js";
import type { EffectActionDefinition } from "../definitions/effect-action-definition.js";
import { createEffectActionDefinition } from "../definitions/effect-action-definition-factory.js";
import { createMemoryDefinition } from "../definitions/memory-definition.js";
import { createSkillDefinition, type SkillDefinition } from "../definitions/skill-definition.js";
import type { TargetReferenceInput } from "../definitions/references.js";
import type { TargetSelectorDefinitionInput } from "../definitions/target-selector-definition.js";
import { createUnitDefinition, type UnitDefinition } from "../definitions/unit-definition.js";
import type { ConditionDefinitionInput } from "../definitions/condition-definition.js";
import type { EffectStepDefinitionInput } from "../definitions/effect-sequence.js";
import type { StatKind } from "../definitions/catalog-enums.js";

function damageAction(id: string): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "DAMAGE",
      payload: { damageType: "PHYSICAL", formula: { kind: "SKILL_POWER", power: 1 } },
    },
    "effectAction",
  );
}

/**
 * M7-006（Issue #179、R-MEM-04）: Memory の `triggeredEffects` は使用者BattleUnitを
 * 持たないため、`DAMAGE`のように発生源を必要とするEffectActionを参照できない
 * （`MEMORY_REQUIRES_SOURCE_UNIT`）。Memory用fixtureはこの静的なmodifierを使う。
 */
function memoryModifierAction(id: string): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "APPLY_DAMAGE_MOD",
      payload: {
        direction: "INCOMING",
        damageType: null,
        formula: { kind: "CONSTANT", value: 0.1 },
        stacking: { mode: "STACKABLE" },
        duration: { dispellable: false, timeLimit: { unit: "BATTLE", count: 1 } },
      },
    },
    "effectAction",
  );
}

/**
 * M7-006: Memoryの`triggeredEffects`が「使用者BattleUnitを
 * 必要とする」構成を宣言したケースを組み立てるためのfixture群。
 */
function memoryWithTrigger(
  memoryDefinitionId: string,
  condition: ConditionDefinitionInput,
  effectActionDefinitionId = "ACT_MEMORY_STAT_MOD",
) {
  return createMemoryDefinition({
    memoryDefinitionId,
    triggeredEffects: [
      {
        trigger: {
          eventType: "BattleStarted",
          category: "FACT",
          sourceSelector: "ANY",
          targetSelector: "ANY",
          condition,
        },
        effectSequence: {
          targetBindings: [
            {
              targetBindingId: "TGT_ALL_ALLIES",
              selector: { kind: "SELECT", side: "ALLY", count: "ALL" },
            },
          ],
          steps: [
            {
              kind: "ACTION",
              target: { kind: "BINDING", targetBindingId: "TGT_ALL_ALLIES" },
              actions: [{ effectActionDefinitionId }],
            },
          ],
        },
      },
    ],
    metadata: { displayName: memoryDefinitionId },
  });
}

function memoryUsing(memoryDefinitionId: string, effectActionDefinitionId: string) {
  return createMemoryDefinition({
    memoryDefinitionId,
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
              targetBindingId: "TGT_ALL_ALLIES",
              selector: { kind: "SELECT", side: "ALLY", count: "ALL" },
            },
          ],
          steps: [
            {
              kind: "ACTION",
              target: { kind: "BINDING", targetBindingId: "TGT_ALL_ALLIES" },
              actions: [{ effectActionDefinitionId }],
            },
          ],
        },
      },
    ],
    metadata: { displayName: memoryDefinitionId },
  });
}

function effectImmunityAction(
  id: string,
  referencedEffectActionIds: readonly string[],
): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "EFFECT_IMMUNITY",
      payload: {
        categories: ["SPECIFIC_EFFECT"],
        effectActionDefinitionIds: referencedEffectActionIds,
        duration: { timeLimit: { unit: "ACTION", count: 1 }, dispellable: true },
        maxBlocks: null,
      },
    },
    "effectAction",
  );
}

function removeEffectsAction(
  id: string,
  referencedEffectActionIds: readonly string[],
): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "REMOVE_EFFECTS",
      payload: {
        categories: ["SPECIFIC_EFFECT"],
        effectActionDefinitionIds: referencedEffectActionIds,
      },
    },
    "effectAction",
  );
}

/** M7-001B（Issue #243、EFFECT_IMMUNITY_STATUS_GRANULARITY、R-EFF-03）。 */
function statusScopedImmunityAction(id: string): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "EFFECT_IMMUNITY",
      payload: {
        categories: ["STATUS"],
        statusKinds: ["STUN"],
        duration: { timeLimit: { unit: "ACTION", count: 1 }, dispellable: true },
        maxBlocks: null,
      },
    },
    "effectAction",
  );
}

function removeEffectsCategoryAction(
  id: string,
  categories: readonly ("BUFF" | "DEBUFF" | "STATUS" | "DAMAGE_MOD" | "SHIELD" | "SUBUNIT")[],
): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "REMOVE_EFFECTS",
      payload: { categories },
    },
    "effectAction",
  );
}

/** 束縛への攻撃1件。複数体を選ぶ束縛では、選択順の先頭を元の攻撃ターゲットにする。 */
function attackOn(
  targetBindingId: string,
  { count }: Pick<TargetSelectorDefinitionInput, "count">,
): AttackDefinitionInput {
  const single = count === undefined || count === 1;
  return {
    attackKey: "MAIN",
    attackType: single ? "SINGLE" : count === "ALL" ? "RANGE" : "MULTIPLE",
    origin: { kind: single ? "BINDING" : "FIRST_OF_BINDING", targetBindingId },
  };
}

function namesAttack(steps: readonly EffectStepDefinitionInput[]): boolean {
  return steps.some(
    (step) => step.actions?.some(({ attackKey }) => attackKey !== undefined) ?? false,
  );
}

function asSkill(
  id: string,
  targetActionId: string,
  { isAttack = targetActionId === "ACT_DAMAGE_1" }: { readonly isAttack?: boolean } = {},
): SkillDefinition {
  return createSkillDefinition({
    skillDefinitionId: id,
    skillType: "AS",
    cost: { resource: "AP", amount: 1 },
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: [
        {
          targetBindingId: "TGT_PRIMARY",
          selector: { kind: "SELECT", side: "ENEMY", count: 1, order: ["DEFAULT"] },
        },
      ],
      ...(isAttack
        ? {
            attacks: [
              {
                attackKey: "MAIN",
                attackType: "SINGLE",
                origin: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
              },
            ],
          }
        : {}),
      steps: [
        {
          kind: "ACTION",
          target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
          actions: [
            {
              effectActionDefinitionId: targetActionId,
              ...(isAttack ? { attackKey: "MAIN" } : {}),
            },
          ],
        },
      ],
    },
    cooldown: { unit: "ACTION", count: 1 },
    traits: {},
    metadata: { displayName: "AS" },
  });
}

/**
 * M7-016（Issue #270）: `resolution.kind: CHARGE`の最小スキル。開始側・解放側とも
 * 敵1体を対象にし、`CAP_CHARGE_RESTRICTION`宣言の有無だけを切り替えられる。
 */

/** CAP_TRIGGER_PAYLOAD_IN_RESOLUTION（Issue #247 M7-001D）: `stepCondition`にEVENT_PAYLOADを含むACTION step。 */
function eventPayloadActionSkill(id: string, skillType: "AS" | "EX" = "AS"): SkillDefinition {
  return createSkillDefinition({
    skillDefinitionId: id,
    skillType,
    cost: skillType === "AS" ? { resource: "AP", amount: 1 } : { resource: "EX_GAUGE", amount: 7 },
    resolution: {
      kind: "IMMEDIATE",
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "EVENT_PAYLOAD", field: "calculatedDamage", op: "LTE", value: 10 },
          target: { kind: "SELF" },
          actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
        },
      ],
    },
    cooldown: { unit: "ACTION", count: skillType === "AS" ? 1 : 0 },
    traits: {},
    metadata: { displayName: `Event-payload-condition ${skillType}` },
  });
}

/** CAP_TRIGGER_PAYLOAD_IN_RESOLUTION（Issue #247 M7-001D）: `stepCondition`にEVENT_PAYLOADを含むPSスキル（唯一の合法なskillType）。 */
function eventPayloadPassiveSkill(id: string): SkillDefinition {
  return createSkillDefinition({
    skillDefinitionId: id,
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    triggers: [
      {
        eventType: "DamageApplied",
        category: "FACT",
        sourceSelector: "SELF",
        targetSelector: "ENEMY",
      },
    ],
    resolution: {
      kind: "IMMEDIATE",
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "EVENT_PAYLOAD", field: "calculatedDamage", op: "LTE", value: 10 },
          target: { kind: "SELF" },
          actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
        },
      ],
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "Event-payload-condition PS" },
  });
}

function psSkill(
  id: string,
  eventType: string,
  category: string,
  targetSelector = "SELF",
): SkillDefinition {
  return createSkillDefinition({
    skillDefinitionId: id,
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    triggers: [{ eventType, category, sourceSelector: "SELF", targetSelector }],
    resolution: {
      kind: "IMMEDIATE",
      steps: [
        {
          kind: "ACTION",
          target: { kind: "SELF" },
          actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
        },
      ],
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "PS" },
  });
}

function runtimeCounterSkillWithTrigger(eventType: string, category: string): SkillDefinition {
  return createSkillDefinition({
    skillDefinitionId: "SKL_PS1",
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    triggers: [
      {
        eventType: "TurnStarted",
        category: "FACT",
        sourceSelector: "ANY",
        targetSelector: "SELF",
      },
    ],
    counterUpdates: [
      {
        kind: "INCREMENT",
        counter: "SKL_PS1_ACTIVATIONS",
        scope: "SKILL_RUNTIME",
        trigger: {
          eventType,
          category,
          sourceSelector: "SELF",
          targetSelector: "SELF",
        },
        amount: 1,
      },
    ],
    resolution: {
      kind: "IMMEDIATE",
      steps: [
        {
          kind: "ACTION",
          target: { kind: "SELF" },
          actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
        },
      ],
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "Runtime counter PS" },
  });
}

function exSkill(id: string, amount: number): SkillDefinition {
  return createSkillDefinition({
    skillDefinitionId: id,
    skillType: "EX",
    cost: { resource: "EX_GAUGE", amount },
    resolution: {
      kind: "IMMEDIATE",
      targetBindings: [
        {
          targetBindingId: "TGT_PRIMARY",
          selector: { kind: "SELECT", side: "ENEMY", count: 1, order: ["DEFAULT"] },
        },
      ],
      attacks: [
        {
          attackKey: "MAIN",
          attackType: "SINGLE",
          origin: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
        },
      ],
      steps: [
        {
          kind: "ACTION",
          target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
          actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1", attackKey: "MAIN" }],
        },
      ],
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "EX" },
  });
}

function cooldownManipulationAction(
  id: string,
  targetSkillDefinitionId: string,
  operation: "RESET" | "REDUCE" = "RESET",
): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "COOLDOWN_MANIPULATION",
      payload: { targetSkillDefinitionId, operation },
    },
    "effectAction",
  );
}

function statModAction(
  id: string,
  linkedEffectGroupId: string | null = null,
): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "APPLY_STAT_MOD",
      payload: {
        stat: "ATTACK",
        valueType: "FIXED",
        formula: { kind: "CONSTANT", value: 20 },
        stacking: { mode: "STACKABLE" },
        duration: { timeLimit: { unit: "TURN", count: 2 }, dispellable: true, linkedEffectGroupId },
      },
    },
    "effectAction",
  );
}

/** R-STA-01／Q-STA-04（Issue #460）: `stat`と`valueType`の組み合わせを振るためのfixture。 */
function pointStatModAction(
  id: string,
  stat: StatKind,
  valueType: "RATIO" | "FIXED",
): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "APPLY_STAT_MOD",
      payload: {
        stat,
        valueType,
        formula: { kind: "CONSTANT", value: 0.1 },
        stacking: { mode: "STACKABLE" },
        duration: { timeLimit: { unit: "TURN", count: 2 }, dispellable: true },
      },
    },
    "effectAction",
  );
}

/** DMG-005（Issue #190、R-SUB-01/02）: `APPLY_SUBUNIT`のfixture。 */
function subunitAction(
  id: string,
  options: { readonly debuffId?: string } = {},
): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "APPLY_SUBUNIT",
      payload: {
        durability: {
          formula: { kind: "MAX_HP_RATIO", source: { kind: "SKILL_SOURCE" }, ratio: 0.25 },
        },
        additionalDamage: {
          formula: {
            kind: "SUBUNIT_ADDITIONAL_DAMAGE",
            ownerAttack: "CURRENT_ATTACK",
            providerAttack: "SOURCE_SNAPSHOT_ATTACK",
            skillMultiplier: 0.3,
            targetDefense: "TARGET_CURRENT_DEFENSE",
          },
          ...(options.debuffId !== undefined
            ? { debuff: { effectActionDefinitionId: options.debuffId } }
            : {}),
        },
        duration: { timeLimit: { unit: "ACTION", count: 3 }, dispellable: true },
      },
    },
    "effectAction",
  );
}

/** R-FUP-01（Issue #474）: `APPLY_FOLLOW_UP_ATTACK`のfixture。 */
function followUpAttackAction(
  id: string,
  options: { readonly onHitEffectId?: string; readonly onHitEffectIds?: readonly string[] } = {},
): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "APPLY_FOLLOW_UP_ATTACK",
      payload: {
        damage: { damageType: "EN", formula: { kind: "SKILL_POWER", power: 0.3588 } },
        ...(options.onHitEffectId !== undefined
          ? { onHitEffect: { effectActionDefinitionId: options.onHitEffectId } }
          : {}),
        ...(options.onHitEffectIds !== undefined
          ? {
              onHitEffects: options.onHitEffectIds.map((effectActionDefinitionId) => ({
                effectActionDefinitionId,
              })),
            }
          : {}),
        duration: {
          consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 },
          dispellable: true,
        },
      },
    },
    "effectAction",
  );
}

/** R-FUP-01（Issue #474）: `onHitEffect`が受理する側の`APPLY_CONTINUOUS_DAMAGE` fixture。 */
function continuousDamageAction(id: string): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "APPLY_CONTINUOUS_DAMAGE",
      payload: {
        continuousDamageKind: "POISON",
        damageType: "PHYSICAL",
        formula: { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.1 },
        timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
        duration: { timeLimit: { unit: "ACTION", count: 3 }, dispellable: true },
      },
    },
    "effectAction",
  );
}

function modifyResourceDistributeAction(id: string): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "MODIFY_RESOURCE",
      payload: {
        resource: "EX_GAUGE",
        operation: "DISTRIBUTE",
        formula: { kind: "CONSTANT", value: 8 },
        bounds: { min: 0, max: "CURRENT_MAX" },
      },
    },
    "effectAction",
  );
}

function modifyResourceCapacityAction(id: string): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "MODIFY_RESOURCE_CAPACITY",
      payload: {
        resource: "AP",
        operation: "ADD",
        formula: { kind: "CONSTANT", value: 1 },
        duration: { timeLimit: { unit: "BATTLE", count: 1 }, dispellable: false },
      },
    },
    "effectAction",
  );
}

function sumDamageHealAction(id: string): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "HEAL",
      payload: {
        // Nested under SUM/CLAMP so the walker's recursion is exercised too.
        formula: {
          kind: "CLAMP",
          formula: {
            kind: "SUM",
            formulas: [
              { kind: "CONSTANT", value: 1 },
              { kind: "DAMAGE_DEALT_RATIO", sourceResult: "SUM_DAMAGE_DEALT", ratio: 0.7 },
            ],
          },
          min: 0,
          max: 9999,
        },
        overheal: "DISCARD",
      },
    },
    "effectAction",
  );
}

/**
 * M7-015（Issue #269、R-NUM-04）: `MARKER_COUNT_SCALE`を`damageModifiers`の中に
 * 置き、さらに`SUM`/`CLAMP`で入れ子にして、`sumDamageHealAction`と同じく
 * walkerの再帰と`DAMAGE`の`damageModifiers`収集の両方を通す。
 */
function markerCountScaleDamageAction(id: string): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "DAMAGE",
      payload: {
        damageType: "PHYSICAL",
        formula: { kind: "SKILL_POWER", power: 1 },
        damageModifiers: [
          {
            kind: "CLAMP",
            formula: {
              kind: "SUM",
              formulas: [
                { kind: "CONSTANT", value: 0 },
                {
                  kind: "MARKER_COUNT_SCALE",
                  target: { kind: "TARGET" },
                  markerId: "MARKER_TEST",
                  perStack: 0.15,
                  max: 0.45,
                },
              ],
            },
            min: 0,
            max: 1,
          },
        ],
      },
    },
    "effectAction",
  );
}

function healingLinkAction(
  id: string,
  transferTo: { kind: string; targetBindingId?: string } = { kind: "SELF" },
): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "APPLY_HEALING_LINK",
      payload: {
        transferTo,
        transferRate: 1,
        duration: {
          timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_SOURCE" },
          dispellable: true,
          linkedEffectGroupId: null,
        },
      },
    },
    "effectAction",
  );
}

function continuousHealAction(
  id: string,
  timing: { eventType: string; targetSelector: string } = {
    eventType: "ActionStarted",
    targetSelector: "EFFECT_OWNER",
  },
): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "APPLY_CONTINUOUS_HEAL",
      payload: {
        formula: { kind: "MAX_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.1 },
        timing,
        duration: {
          timeLimit: { unit: "ACTION", count: 2 },
          dispellable: true,
          linkedEffectGroupId: null,
        },
      },
    },
    "effectAction",
  );
}

function markerAction(
  id: string,
  linkedEffectGroupId: string | null = null,
): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "APPLY_MARKER",
      payload: {
        markerId: "MARKER_TEST",
        stack: { policy: "ADD", max: null },
        duration: { dispellable: true, linkedEffectGroupId },
      },
    },
    "effectAction",
  );
}

const hitCounterUpdate = {
  kind: "INCREMENT" as const,
  counter: "RUNTIME_COUNTER_HIT_COUNT",
  scope: "APPLIED_EFFECT" as const,
  trigger: {
    eventType: "HitPointReduced",
    category: "FACT" as const,
    sourceSelector: "ENEMY" as const,
    targetSelector: "SELF" as const,
  },
  amount: 1,
};

function markerActionWithCounterUpdates(id: string): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "APPLY_MARKER",
      payload: {
        markerId: "MARKER_TEST",
        stack: { policy: "ADD", max: null },
        duration: {
          dispellable: true,
          linkedEffectGroupId: null,
          counterUpdates: [hitCounterUpdate],
        },
      },
    },
    "effectAction",
  );
}

function statModActionWithCounterUpdates(id: string): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "APPLY_STAT_MOD",
      payload: {
        stat: "ATTACK",
        valueType: "FIXED",
        formula: { kind: "CONSTANT", value: 20 },
        stacking: { mode: "STACKABLE" },
        duration: {
          timeLimit: { unit: "TURN", count: 2 },
          dispellable: true,
          linkedEffectGroupId: null,
          counterUpdates: [hitCounterUpdate],
        },
      },
    },
    "effectAction",
  );
}

function unit(
  id: string,
  overrides: {
    active?: readonly string[];
    passive?: readonly string[];
    extra?: string;
    extraGaugeMaximum?: number;
    requiredCapabilities?: readonly string[];
  } = {},
): UnitDefinition {
  return createUnitDefinition({
    unitDefinitionId: id,
    attribute: "COMICAL",
    unitType: "AGILE",
    role: "CONTROL",
    positionAptitudes: ["FRONT"],
    baseStats: {
      maximumHp: 1000,
      attack: 100,
      defense: 50,
      criticalRate: 0.1,
      actionSpeed: 100,
      maximumAp: 4,
      maximumPp: 4,
    },
    extraGaugeMaximum: overrides.extraGaugeMaximum ?? 7,
    activeSkillDefinitionIds: overrides.active ?? ["SKL_AS1"],
    passiveSkillDefinitionIds: overrides.passive ?? [],
    extraSkillDefinitionId: overrides.extra ?? "SKL_EX1",
    metadata: { displayName: "Unit", characterName: "Character", characterId: "CHAR_1" },
  });
}

/**
 * DMG-006（Issue #188、R-INT-01/R-INT-02）: production定義
 * （`ACT_KARINA_DOWNER_PS1_REDIRECT`／`ACT_EVIE_ECO_PS1_COVER`）と同じ形の防御介入定義。
 * 実装済みの形（`SELF`・`["DAMAGE"]`・`damageShareRate: 1`）を既定にし、テストごとに
 * 未実装の形へ差し替える。
 */
function targetRedirectAction(
  id: string,
  overrides: {
    redirectTo?: { kind: string };
    actionKinds?: readonly string[];
    requiredCapabilities?: readonly string[];
  } = {},
): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "APPLY_TARGET_REDIRECT",
      payload: {
        redirectTo: overrides.redirectTo ?? { kind: "SELF" },
        appliesTo: { actionKinds: overrides.actionKinds ?? ["DAMAGE"] },
        duration: {
          timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE" },
          dispellable: true,
          linkedEffectGroupId: null,
        },
      },
    },
    "effectAction",
  );
}

function coverAction(
  id: string,
  overrides: {
    coverer?: { kind: string };
    damageShareRate?: number;
    actionKinds?: readonly string[];
    requiredCapabilities?: readonly string[];
  } = {},
): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "APPLY_COVER",
      payload: {
        coverer: overrides.coverer ?? { kind: "SELF" },
        damageShareRate: overrides.damageShareRate ?? 1,
        guardRate: 0.5,
        appliesTo: { actionKinds: overrides.actionKinds ?? ["DAMAGE"] },
        duration: {
          timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE" },
          dispellable: true,
          linkedEffectGroupId: null,
        },
      },
    },
    "effectAction",
  );
}

/**
 * DMG-007（Issue #187、R-LNK-01〜03）: リンクダメージ状態の最小定義。既定は
 * production `ACT_SUIRAN_CASINO_AS1_DAMAGE_LINK` と同じ`linkTo: SELF`・50%。
 */
function damageLinkAction(
  id: string,
  overrides: {
    linkTo?: { kind: string; targetBindingId?: string };
    linkRate?: number;
    requiredCapabilities?: readonly string[];
  } = {},
): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "APPLY_DAMAGE_LINK",
      payload: {
        linkTo: overrides.linkTo ?? { kind: "SELF" },
        linkRate: overrides.linkRate ?? 0.5,
        polarity: "BUFF",
        duration: {
          timeLimit: { unit: "ACTION", count: 2, owner: "EFFECT_SOURCE" },
          dispellable: false,
          linkedEffectGroupId: null,
        },
      },
    },
    "effectAction",
  );
}

function reflectAction(
  id: string,
  overrides: {
    reflectTo?: { kind: string };
    allowRecursiveReflect?: boolean;
    requiredCapabilities?: readonly string[];
  } = {},
): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "APPLY_REFLECT",
      payload: {
        reflectTo: overrides.reflectTo ?? { kind: "TRIGGER_SOURCE" },
        formula: {
          kind: "DAMAGE_RECEIVED_RATIO",
          sourceResult: "LAST_DAMAGE_RECEIVED",
          ratio: 0.75,
        },
        timing: "AFTER_DAMAGE_APPLIED",
        allowRecursiveReflect: overrides.allowRecursiveReflect ?? false,
        duration: {
          timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE" },
          dispellable: true,
          linkedEffectGroupId: null,
        },
      },
    },
    "effectAction",
  );
}

function deathSurvivalAction(
  id: string,
  overrides: { lethalDamageOnly?: boolean; requiredCapabilities?: readonly string[] } = {},
): EffectActionDefinition {
  return createEffectActionDefinition(
    {
      effectActionDefinitionId: id,
      kind: "APPLY_DEATH_SURVIVAL",
      payload: {
        trigger: { lethalDamageOnly: overrides.lethalDamageOnly ?? true },
        survivalHp: { kind: "CONSTANT", value: 1 },
        healAfterSurvival: null,
        duration: {
          timeLimit: { unit: "BATTLE", count: 1 },
          consumption: { kind: "LETHAL_DAMAGE", maxCount: 1 },
          dispellable: true,
          linkedEffectGroupId: null,
        },
      },
    },
    "effectAction",
  );
}

/**
 * `TARGET_HAS_EFFECT`を置ける4か所（PS trigger／
 * `counterUpdates[].trigger`／`activationCondition`／ACTION stepの`targetCondition`）へ
 * 同じ条件を差し込める最小のPS。
 */
function psSkillWithCondition(
  id: string,
  where: {
    trigger?: ConditionDefinitionInput;
    counterUpdateTrigger?: ConditionDefinitionInput;
    activationCondition?: ConditionDefinitionInput;
    targetCondition?: ConditionDefinitionInput;
  },
  eventType = "TurnStarted",
): SkillDefinition {
  const trigger = {
    eventType,
    category: "FACT",
    sourceSelector: "SELF",
    targetSelector: "SELF",
    ...(where.trigger !== undefined ? { condition: where.trigger } : {}),
  };
  return createSkillDefinition({
    skillDefinitionId: id,
    skillType: "PS",
    cost: { resource: "PP", amount: 1 },
    triggers: [trigger],
    ...(where.activationCondition !== undefined
      ? { activationCondition: where.activationCondition }
      : {}),
    ...(where.counterUpdateTrigger !== undefined
      ? {
          counterUpdates: [
            {
              kind: "INCREMENT",
              counter: `${id}_COUNT`,
              scope: "SKILL_RUNTIME",
              trigger: {
                eventType: "TurnStarted",
                category: "FACT",
                sourceSelector: "SELF",
                targetSelector: "SELF",
                condition: where.counterUpdateTrigger,
              },
              amount: 1,
            },
          ],
        }
      : {}),
    resolution: {
      kind: "IMMEDIATE",
      steps: [
        {
          kind: "ACTION",
          target: { kind: "SELF" },
          ...(where.targetCondition !== undefined
            ? { targetCondition: where.targetCondition }
            : {}),
          actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
        },
      ],
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: id },
  });
}

function baseDefinitions(): CatalogDefinitions {
  return {
    units: [unit("UNIT_001")],
    skills: [asSkill("SKL_AS1", "ACT_DAMAGE_1"), exSkill("SKL_EX1", 7)],
    effectActions: [damageAction("ACT_DAMAGE_1")],
    memories: [],
  };
}

describe("buildCatalogIndex", () => {
  it("UT-CAT-IDX-001: indexes a valid minimal catalog without violations", () => {
    const index = buildCatalogIndex(baseDefinitions());
    expect(index.units.get("UNIT_001" as never)).toBeDefined();
    expect(index.skills.size).toBe(2);
    expect(index.effectActions.size).toBe(1);
  });

  it("UT-CAT-IDX-002: rejects duplicate ids within the same definition type", () => {
    const defs = baseDefinitions();
    const withDup: CatalogDefinitions = {
      ...defs,
      effectActions: [...defs.effectActions, damageAction("ACT_DAMAGE_1")],
    };
    expect(() => buildCatalogIndex(withDup)).toThrow(CatalogIntegrityError);
    try {
      buildCatalogIndex(withDup);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(CatalogIntegrityError);
      const err = error as CatalogIntegrityError;
      expect(err.violations).toHaveLength(1);
      expect(err.violations[0]?.targetId).toBe("ACT_DAMAGE_1");
      expect(err.violations[0]?.rule).toBe("DUPLICATE_ID");
    }
  });

  it("UT-CAT-IDX-003: rejects a Unit's activeSkillDefinitionIds referencing a missing Skill", () => {
    const defs = baseDefinitions();
    const withDangling: CatalogDefinitions = {
      ...defs,
      units: [unit("UNIT_001", { active: ["SKL_MISSING"] })],
    };
    expect(() => buildCatalogIndex(withDangling)).toThrow(CatalogIntegrityError);
    try {
      buildCatalogIndex(withDangling);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations[0]?.rule).toBe("DANGLING_REFERENCE");
      expect(err.violations[0]?.targetId).toBe("UNIT_001");
    }
  });

  it("UT-CAT-IDX-004: rejects a Unit referencing a Skill of the wrong skillType", () => {
    const defs = baseDefinitions();
    const withWrongType: CatalogDefinitions = {
      ...defs,
      units: [unit("UNIT_001", { active: ["SKL_EX1"] })],
    };
    expect(() => buildCatalogIndex(withWrongType)).toThrow(CatalogIntegrityError);
    try {
      buildCatalogIndex(withWrongType);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations[0]?.rule).toBe("TYPE_MISMATCH");
    }
  });

  it("UT-CAT-IDX-005: rejects an EX skill whose cost.amount does not match the Unit's extraGaugeMaximum", () => {
    const defs = baseDefinitions();
    const mismatched: CatalogDefinitions = {
      ...defs,
      units: [unit("UNIT_001", { extraGaugeMaximum: 9 })],
    };
    expect(() => buildCatalogIndex(mismatched)).toThrow(CatalogIntegrityError);
    try {
      buildCatalogIndex(mismatched);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations[0]?.rule).toBe("EX_COST_MISMATCH");
    }
  });

  it("UT-CAT-IDX-006: rejects a Skill effectSequence referencing a missing EffectActionDefinition", () => {
    const defs = baseDefinitions();
    const withDangling: CatalogDefinitions = {
      ...defs,
      skills: [asSkill("SKL_AS1", "ACT_MISSING"), exSkill("SKL_EX1", 7)],
    };
    expect(() => buildCatalogIndex(withDangling)).toThrow(CatalogIntegrityError);
    try {
      buildCatalogIndex(withDangling);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations[0]?.rule).toBe("DANGLING_REFERENCE");
      expect(err.violations[0]?.targetId).toBe("SKL_AS1");
    }
  });

  it("UT-CAT-IDX-007: rejects a Memory triggeredEffect referencing a missing EffectActionDefinition", () => {
    const defs = baseDefinitions();
    const withDangling: CatalogDefinitions = {
      ...defs,
      memories: [
        createMemoryDefinition({
          memoryDefinitionId: "MEM_001",
          triggeredEffects: [
            {
              trigger: {
                eventType: "BattleStarted",
                category: "FACT",
                sourceSelector: "SELF",
                targetSelector: "ALLY",
              },
              effectSequence: {
                targetBindings: [
                  {
                    targetBindingId: "TGT_ALL_ALLIES",
                    selector: { kind: "SELECT", side: "ALLY", count: "ALL" },
                  },
                ],
                steps: [
                  {
                    kind: "ACTION",
                    target: { kind: "BINDING", targetBindingId: "TGT_ALL_ALLIES" },
                    actions: [{ effectActionDefinitionId: "ACT_MISSING" }],
                  },
                ],
              },
            },
          ],
          metadata: { displayName: "Memory" },
        }),
      ],
    };
    expect(() => buildCatalogIndex(withDangling)).toThrow(CatalogIntegrityError);
    try {
      buildCatalogIndex(withDangling);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations[0]?.rule).toBe("DANGLING_REFERENCE");
      expect(err.violations[0]?.targetId).toBe("MEM_001");
    }
  });

  it("UT-CAT-IDX-010: rejects a PS trigger referencing an unknown eventType", () => {
    const defs = baseDefinitions();
    const withUnknownEvent: CatalogDefinitions = {
      ...defs,
      units: [unit("UNIT_001", { passive: ["SKL_PS1"] })],
      skills: [...defs.skills, psSkill("SKL_PS1", "NotARealEvent", "FACT")],
    };
    expect(() => buildCatalogIndex(withUnknownEvent)).toThrow(CatalogIntegrityError);
    try {
      buildCatalogIndex(withUnknownEvent);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations[0]?.rule).toBe("UNKNOWN_EVENT_TYPE");
      expect(err.violations[0]?.targetId).toBe("SKL_PS1");
    }
  });

  it("UT-CAT-IDX-011: rejects a PS trigger whose declared category mismatches the eventType's documented category", () => {
    const defs = baseDefinitions();
    const withMismatch: CatalogDefinitions = {
      ...defs,
      units: [unit("UNIT_001", { passive: ["SKL_PS1"] })],
      // UnitBeingAttacked is documented as TIMING, not FACT.
      skills: [...defs.skills, psSkill("SKL_PS1", "UnitBeingAttacked", "FACT")],
    };
    expect(() => buildCatalogIndex(withMismatch)).toThrow(CatalogIntegrityError);
    try {
      buildCatalogIndex(withMismatch);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations[0]?.rule).toBe("EVENT_CATEGORY_MISMATCH");
    }
  });

  it("UT-CAT-IDX-012: accepts the documented EffectApplied (FACT) trigger", () => {
    const defs = baseDefinitions();
    const withEffectApplied: CatalogDefinitions = {
      ...defs,
      units: [unit("UNIT_001", { passive: ["SKL_PS1"] })],
      skills: [...defs.skills, psSkill("SKL_PS1", "EffectApplied", "FACT")],
    };
    const index = buildCatalogIndex(withEffectApplied);
    expect(index.skills.get("SKL_PS1" as never)).toBeDefined();
  });

  it("UT-R-ATM-04-001: rejects a trigger on a TIMING event emitted inside the effect processing phase, and keeps the ones emitted outside it usable", () => {
    const defs = baseDefinitions();
    // R-ATM-04: 効果処理フェーズの内部で発行されるTIMINGイベントは発動契機にできない。
    for (const eventType of ["DamageWillBeApplied", "EffectStepStarting", "EffectActionStarting"]) {
      const withForbidden: CatalogDefinitions = {
        ...defs,
        units: [unit("UNIT_001", { passive: ["SKL_PS1"] })],
        skills: [...defs.skills, psSkill("SKL_PS1", eventType, "TIMING")],
      };
      try {
        buildCatalogIndex(withForbidden);
        expect.unreachable(`${eventType} must be rejected as a Trigger target`);
      } catch (error) {
        const err = error as CatalogIntegrityError;
        expect(err.violations[0]?.rule).toBe("EFFECT_PROCESSING_TIMING_EVENT_TRIGGER");
        expect(err.violations[0]?.targetId).toBe("SKL_PS1");
      }
    }
    // 効果処理の外で発行されるTIMINGイベントは引き続き発動契機に使える。
    for (const eventType of [
      "SkillUseStarting",
      "UnitBeingAttacked",
      "ActionCompleting",
      "TurnCompleting",
    ]) {
      const withAllowed: CatalogDefinitions = {
        ...defs,
        units: [unit("UNIT_001", { passive: ["SKL_PS1"] })],
        skills: [...defs.skills, psSkill("SKL_PS1", eventType, "TIMING", "ANY")],
      };
      expect(buildCatalogIndex(withAllowed).skills.get("SKL_PS1" as never)).toBeDefined();
    }
  });

  it("UT-CAT-IDX-013: rejects a Unit that lists the same Skill id twice in activeSkillDefinitionIds", () => {
    const defs = baseDefinitions();
    const withDupRef: CatalogDefinitions = {
      ...defs,
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS1"] })],
    };
    expect(() => buildCatalogIndex(withDupRef)).toThrow(CatalogIntegrityError);
    try {
      buildCatalogIndex(withDupRef);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations[0]?.rule).toBe("DUPLICATE_SKILL_REFERENCE");
      expect(err.violations[0]?.targetId).toBe("UNIT_001");
    }
  });

  it("UT-CAT-IDX-014: collects multiple violations in a single pass", () => {
    const defs = baseDefinitions();
    const multi: CatalogDefinitions = {
      ...defs,
      units: [unit("UNIT_001", { active: ["SKL_MISSING", "SKL_ALSO_MISSING"] })],
    };
    try {
      buildCatalogIndex(multi);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("UT-CAT-IDX-015: rejects an EFFECT_IMMUNITY payload.effectActionDefinitionIds referencing a missing EffectActionDefinition", () => {
    const defs = baseDefinitions();
    const withDangling: CatalogDefinitions = {
      ...defs,
      effectActions: [
        ...defs.effectActions,
        effectImmunityAction("ACT_IMMUNITY_1", ["ACT_MISSING"]),
      ],
    };
    expect(() => buildCatalogIndex(withDangling)).toThrow(CatalogIntegrityError);
    try {
      buildCatalogIndex(withDangling);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations[0]?.rule).toBe("DANGLING_REFERENCE");
      expect(err.violations[0]?.targetId).toBe("ACT_IMMUNITY_1");
    }
  });

  it("UT-CAT-IDX-016: rejects a REMOVE_EFFECTS payload.effectActionDefinitionIds referencing a missing EffectActionDefinition (Issue #44 G-04 follow-up)", () => {
    const defs = baseDefinitions();
    const withDangling: CatalogDefinitions = {
      ...defs,
      effectActions: [...defs.effectActions, removeEffectsAction("ACT_REMOVE_1", ["ACT_MISSING"])],
    };
    expect(() => buildCatalogIndex(withDangling)).toThrow(CatalogIntegrityError);
    try {
      buildCatalogIndex(withDangling);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations[0]?.rule).toBe("DANGLING_REFERENCE");
      expect(err.violations[0]?.targetId).toBe("ACT_REMOVE_1");
    }
  });

  it("UT-CAT-IDX-120 (Issue #673レビュー対応): rejects an APPLY_MARKER payload.decay.linkedEffects referencing a missing EffectActionDefinition", () => {
    const defs = baseDefinitions();
    const withDangling: CatalogDefinitions = {
      ...defs,
      effectActions: [
        ...defs.effectActions,
        createEffectActionDefinition(
          {
            effectActionDefinitionId: "ACT_MARKER_DANGLING",
            kind: "APPLY_MARKER",
            payload: {
              markerId: "MARKER_TEST",
              stack: { policy: "ADD", max: 8 },
              duration: { dispellable: false, linkedEffectGroupId: null },
              decay: { unit: "ACTION", amount: 1, linkedEffects: ["ACT_MISSING"] },
            },
          },
          "effectAction",
        ),
      ],
    };
    try {
      buildCatalogIndex(withDangling);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations[0]?.rule).toBe("DANGLING_REFERENCE");
      expect(err.violations[0]?.targetId).toBe("ACT_MARKER_DANGLING");
    }
  });

  describe("removals that name specific effects (R-EFF-02)", () => {
    function statMod(id: string, options: { kindKey?: string; dispellable?: boolean } = {}) {
      return createEffectActionDefinition(
        {
          effectActionDefinitionId: id,
          kind: "APPLY_STAT_MOD",
          ...(options.kindKey !== undefined ? { kindKey: options.kindKey } : {}),
          payload: {
            stat: "ATTACK",
            valueType: "RATIO",
            formula: { kind: "CONSTANT", value: 0.1 },
            stacking: { mode: "STACKABLE", max: null },
            duration: { dispellable: options.dispellable ?? true, linkedEffectGroupId: null },
          },
        },
        "effectAction",
      );
    }

    function marker(id: string, linkedEffects?: readonly string[]) {
      return createEffectActionDefinition(
        {
          effectActionDefinitionId: id,
          kind: "APPLY_MARKER",
          payload: {
            markerId: `MARKER_OF_${id}`,
            stack: { policy: "ADD", max: 8 },
            duration: { dispellable: true, linkedEffectGroupId: null },
            ...(linkedEffects !== undefined
              ? { decay: { unit: "ACTION", amount: 1, linkedEffects } }
              : {}),
          },
        },
        "effectAction",
      );
    }

    function violationsWith(...added: readonly EffectActionDefinition[]) {
      const defs = baseDefinitions();
      try {
        buildCatalogIndex({ ...defs, effectActions: [...defs.effectActions, ...added] });
        return [];
      } catch (error) {
        return (error as CatalogIntegrityError).violations.map(({ rule, targetId }) => ({
          rule,
          targetId,
        }));
      }
    }

    const KIND = "KIND_SHARED";
    const sharedA = statMod("ACT_SHARED_A", { kindKey: KIND });
    const sharedB = statMod("ACT_SHARED_B", { kindKey: KIND });
    const other = statMod("ACT_OTHER");

    it.each([
      { name: "the same ID twice", ids: ["ACT_OTHER", "ACT_OTHER"], accepted: false },
      { name: "two IDs of one kind", ids: ["ACT_SHARED_A", "ACT_SHARED_B"], accepted: false },
      { name: "IDs of different kinds", ids: ["ACT_SHARED_A", "ACT_OTHER"], accepted: true },
      { name: "one ID of a shared kind", ids: ["ACT_SHARED_B"], accepted: true },
    ])(
      "UT-CAT-IDX-160 [R-EFF-10]: one decay.linkedEffects listing $name is accepted=$accepted",
      ({ ids, accepted }) => {
        expect(violationsWith(sharedA, sharedB, other, marker("ACT_DECAY", ids))).toEqual(
          accepted ? [] : [{ rule: "DUPLICATE_DECAY_LINKED_EFFECT_KIND", targetId: "ACT_DECAY" }],
        );
      },
    );

    it("UT-CAT-IDX-161 [R-EFF-10]: separate markers may each decay the same kind", () => {
      expect(
        violationsWith(
          sharedA,
          sharedB,
          marker("ACT_DECAY_1", ["ACT_SHARED_A"]),
          marker("ACT_DECAY_2", ["ACT_SHARED_B"]),
        ),
      ).toEqual([]);
    });

    const locked = statMod("ACT_LOCKED", { dispellable: false });
    const lockedShared = statMod("ACT_LOCKED_SHARED", { kindKey: KIND, dispellable: false });
    const instant = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_INSTANT",
        kind: "REMOVE_EFFECTS",
        payload: { categories: ["BUFF"] },
      },
      "effectAction",
    );
    const removalOf = {
      "decay.linkedEffects": (id: string) => marker("ACT_REMOVAL", [id]),
      SPECIFIC_EFFECT: (id: string) => removeEffectsAction("ACT_REMOVAL", [id]),
    } as const;

    it.each(
      (["decay.linkedEffects", "SPECIFIC_EFFECT"] as const).flatMap((via) => [
        { via, name: "an undispellable effect", id: "ACT_LOCKED", accepted: false },
        { via, name: "an instant effect", id: "ACT_INSTANT", accepted: false },
        { via, name: "a marker", id: "ACT_PLAIN_MARKER", accepted: false },
        {
          via,
          name: "an undispellable effect whose kind another definition grants dispellable",
          id: "ACT_LOCKED_SHARED",
          accepted: true,
        },
      ]),
    )(
      "UT-CAT-IDX-162 [R-EFF-02, R-EFF-10]: $via naming $name is accepted=$accepted",
      ({ via, id, accepted }) => {
        expect(
          violationsWith(
            locked,
            lockedShared,
            sharedA,
            instant,
            marker("ACT_PLAIN_MARKER"),
            removalOf[via](id),
          ),
        ).toEqual(
          accepted ? [] : [{ rule: "SPECIFIC_EFFECT_NEVER_REMOVABLE", targetId: "ACT_REMOVAL" }],
        );
      },
    );

    it("UT-CAT-IDX-163 [R-EFF-02]: each named ID must be removable on its own, even when another ID or category would match", () => {
      const removal = createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_REMOVAL",
          kind: "REMOVE_EFFECTS",
          payload: {
            categories: ["BUFF", "SPECIFIC_EFFECT"],
            effectActionDefinitionIds: ["ACT_OTHER", "ACT_LOCKED"],
          },
        },
        "effectAction",
      );
      expect(violationsWith(other, locked, removal)).toEqual([
        { rule: "SPECIFIC_EFFECT_NEVER_REMOVABLE", targetId: "ACT_REMOVAL" },
      ]);
    });
  });

  describe("EFFECT_IMMUNITY that can never work (R-EFF-03, R-EFF-07)", () => {
    const define = (id: string, kind: string, payload: Record<string, unknown>) =>
      createEffectActionDefinition({ effectActionDefinitionId: id, kind, payload }, "effectAction");
    const duration = { timeLimit: { unit: "ACTION", count: 1 }, dispellable: true };
    const immunity = (payload: Record<string, unknown>, statusBlocked?: number) =>
      define("ACT_IMMUNITY", "EFFECT_IMMUNITY", {
        maxBlocks: null,
        duration: {
          ...duration,
          ...(statusBlocked !== undefined
            ? { consumption: { kind: "STATUS_BLOCKED", maxCount: statusBlocked } }
            : {}),
        },
        ...payload,
      });
    const continuousDamage = (id: string, continuousDamageKind: string) =>
      define(id, "APPLY_CONTINUOUS_DAMAGE", {
        continuousDamageKind,
        damageType: "PHYSICAL",
        formula:
          continuousDamageKind === "POISON"
            ? { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.1 }
            : { kind: "CONSTANT", value: 1 },
        timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
        duration,
      });
    const status = (id: string, kind: string) =>
      define(id, "APPLY_STATUS", { status: kind, probability: 1, duration });
    const referenced = [
      status("ACT_STUN", "STUN"),
      status("ACT_FREEZE", "FREEZE"),
      status("ACT_BLIND", "BLIND"),
      status("ACT_STEALTH", "STEALTH"),
      continuousDamage("ACT_BURN", "BURN"),
      continuousDamage("ACT_POISON", "POISON"),
      continuousDamage("ACT_FIXED", "FIXED"),
      define("ACT_MARKER", "APPLY_MARKER", {
        markerId: "MARKER_TEST",
        stack: { policy: "ADD", max: null },
        duration: { dispellable: true },
      }),
      define("ACT_REMOVE", "REMOVE_EFFECTS", { categories: ["BUFF"] }),
    ];
    const violationsOf = (definition: EffectActionDefinition) => {
      const defs = baseDefinitions();
      try {
        buildCatalogIndex({
          ...defs,
          effectActions: [...defs.effectActions, ...referenced, definition],
        });
        return [];
      } catch (error) {
        return (error as CatalogIntegrityError).violations;
      }
    };
    const specific = (...ids: string[]) => ({
      categories: ["SPECIFIC_EFFECT"],
      effectActionDefinitionIds: ids,
    });

    it.each([
      { maxCount: 1, maxBlocks: 1, accepted: true },
      { maxCount: 1, maxBlocks: 2, accepted: true },
      { maxCount: 9, maxBlocks: null, accepted: true },
      { maxCount: 2, maxBlocks: 1, accepted: false },
    ])(
      "UT-CAT-IDX-164 [R-EFF-07]: STATUS_BLOCKED maxCount=$maxCount with maxBlocks=$maxBlocks is accepted=$accepted",
      ({ maxCount, maxBlocks, accepted }) => {
        const violations = violationsOf(immunity({ categories: ["STATUS"], maxBlocks }, maxCount));
        expect(violations).toEqual(
          accepted
            ? []
            : [
                {
                  targetId: "ACT_IMMUNITY",
                  rule: "STATUS_BLOCKED_EXCEEDS_MAX_BLOCKS",
                  message: expect.stringMatching(/maxCount \(2\).*maxBlocks \(1\)/) as string,
                },
              ],
        );
      },
    );

    it("UT-CAT-IDX-165 [R-EFF-07]: other consumption kinds are not compared with maxBlocks", () => {
      expect(
        violationsOf(
          immunity({
            categories: ["BUFF"],
            maxBlocks: 1,
            duration: { ...duration, consumption: { kind: "INCOMING_HIT", maxCount: 3 } },
          }),
        ),
      ).toEqual([]);
    });

    it.each([
      { name: "STATUS", payload: { categories: ["STATUS"] }, accepted: true },
      { name: "DEBUFF", payload: { categories: ["DEBUFF"] }, accepted: true },
      {
        name: "DEBUFF narrowed by statKinds",
        payload: { categories: ["DEBUFF"], statKinds: ["ATTACK"] },
        accepted: false,
      },
      {
        name: "narrowed DEBUFF with STATUS",
        payload: { categories: ["DEBUFF", "STATUS"], statKinds: ["ATTACK"] },
        accepted: true,
      },
      { name: "BUFF", payload: { categories: ["BUFF"] }, accepted: false },
      ...["ACT_STUN", "ACT_FREEZE", "ACT_BLIND", "ACT_BURN", "ACT_POISON"].map((id) => ({
        name: id,
        payload: specific("ACT_FIXED", id),
        accepted: true,
      })),
      ...["ACT_FIXED", "ACT_STEALTH", "ACT_MARKER"].map((id) => ({
        name: id,
        payload: specific(id),
        accepted: false,
      })),
    ])(
      "UT-CAT-IDX-166 [R-EFF-07, R-STS-01]: STATUS_BLOCKED on an immunity against $name is accepted=$accepted",
      ({ payload, accepted }) => {
        expect(violationsOf(immunity(payload, 1)).map(({ rule }) => rule)).toEqual(
          accepted ? [] : ["STATUS_BLOCKED_NEVER_CONSUMED"],
        );
        expect(violationsOf(immunity(payload))).toEqual([]);
      },
    );

    it("UT-CAT-IDX-167 [R-EFF-03]: each named ID must be a grant judged by immunities, even when another ID or category would match, and an undefined ID stays a dangling reference", () => {
      const violations = violationsOf(
        immunity({
          categories: ["STATUS", "SPECIFIC_EFFECT"],
          effectActionDefinitionIds: ["ACT_MARKER", "ACT_REMOVE", "ACT_MISSING"],
        }),
      );
      expect(violations.map(({ rule, targetId }) => ({ rule, targetId }))).toEqual([
        { rule: "DANGLING_REFERENCE", targetId: "ACT_IMMUNITY" },
        { rule: "SPECIFIC_EFFECT_NEVER_BLOCKABLE", targetId: "ACT_IMMUNITY" },
      ]);
      expect(violations[1]?.message).toContain("ACT_REMOVE");
    });
  });

  it("UT-CAT-IDX-072 (M7-001, Issue #181): accepts a REMOVE_EFFECTS with the SHIELD category that declares both CAP_REMOVE_EFFECTS and CAP_SHIELD, even though CAP_SHIELD itself is PLANNED (Catalog build only checks declaration, not implementation status)", () => {
    const defs = baseDefinitions();
    const withCapability: CatalogDefinitions = {
      ...defs,
      effectActions: [
        ...defs.effectActions,
        removeEffectsCategoryAction("ACT_REMOVE_SHIELD", ["SHIELD"]),
      ],
    };

    const index = buildCatalogIndex(withCapability);

    expect(index.effectActions.get("ACT_REMOVE_SHIELD" as never)).toBeDefined();
  });

  it("UT-CAT-IDX-074 (M7-001, Issue #181): accepts a REMOVE_EFFECTS with the SUBUNIT category that declares both CAP_REMOVE_EFFECTS and CAP_SUBUNIT", () => {
    const defs = baseDefinitions();
    const withCapability: CatalogDefinitions = {
      ...defs,
      effectActions: [
        ...defs.effectActions,
        removeEffectsCategoryAction("ACT_REMOVE_SUBUNIT", ["SUBUNIT"]),
      ],
    };

    const index = buildCatalogIndex(withCapability);

    expect(index.effectActions.get("ACT_REMOVE_SUBUNIT" as never)).toBeDefined();
  });

  it("UT-CAT-IDX-098 (DMG-005, Issue #190, R-SUB-02): rejects an APPLY_SUBUNIT whose additionalDamage.debuff references a missing EffectActionDefinition", () => {
    const defs = baseDefinitions();
    const withDangling: CatalogDefinitions = {
      ...defs,
      effectActions: [
        ...defs.effectActions,
        subunitAction("ACT_SUBUNIT_DANGLING", { debuffId: "ACT_MISSING_DEBUFF" }),
      ],
    };
    try {
      buildCatalogIndex(withDangling);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(
        err.violations.some(
          (v) => v.rule === "DANGLING_REFERENCE" && v.targetId === "ACT_SUBUNIT_DANGLING",
        ),
      ).toBe(true);
    }
  });

  it("UT-CAT-IDX-099 (DMG-005, Issue #190, R-SUB-02): rejects an APPLY_SUBUNIT whose additionalDamage.debuff references a non-APPLY_STAT_MOD EffectAction", () => {
    const defs = baseDefinitions();
    const withNonGrantable: CatalogDefinitions = {
      ...defs,
      effectActions: [
        ...defs.effectActions,
        subunitAction("ACT_SUBUNIT_BAD_DEBUFF", { debuffId: "ACT_DAMAGE_1" }),
      ],
    };
    try {
      buildCatalogIndex(withNonGrantable);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(
        err.violations.some(
          (v) => v.rule === "TYPE_MISMATCH" && v.targetId === "ACT_SUBUNIT_BAD_DEBUFF",
        ),
      ).toBe(true);
    }
  });

  it("UT-CAT-IDX-100 (DMG-005, Issue #190, R-SUB-02): accepts an APPLY_SUBUNIT whose additionalDamage.debuff references a grantable EffectAction", () => {
    const defs = baseDefinitions();
    const withDebuff: CatalogDefinitions = {
      ...defs,
      effectActions: [
        ...defs.effectActions,
        statModAction("ACT_SPEED_DOWN"),
        subunitAction("ACT_SUBUNIT_WITH_DEBUFF", { debuffId: "ACT_SPEED_DOWN" }),
      ],
    };

    const index = buildCatalogIndex(withDebuff);

    expect(index.effectActions.get("ACT_SUBUNIT_WITH_DEBUFF" as never)).toBeDefined();
  });

  it("UT-CAT-IDX-105 [R-FUP-01] (Issue #474, R-FUP-01): rejects an APPLY_FOLLOW_UP_ATTACK whose onHitEffect references a missing EffectActionDefinition", () => {
    const defs = baseDefinitions();
    const withDangling: CatalogDefinitions = {
      ...defs,
      effectActions: [
        ...defs.effectActions,
        followUpAttackAction("ACT_FOLLOW_UP_DANGLING", { onHitEffectId: "ACT_MISSING_ON_HIT" }),
      ],
    };
    try {
      buildCatalogIndex(withDangling);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(
        err.violations.some(
          (v) => v.rule === "DANGLING_REFERENCE" && v.targetId === "ACT_FOLLOW_UP_DANGLING",
        ),
      ).toBe(true);
    }
  });

  it("UT-CAT-IDX-106 [R-FUP-01] (Issue #474, R-FUP-01): rejects an APPLY_FOLLOW_UP_ATTACK whose onHitEffect references a kind that is neither APPLY_STAT_MOD nor APPLY_CONTINUOUS_DAMAGE", () => {
    const defs = baseDefinitions();
    const withNonGrantable: CatalogDefinitions = {
      ...defs,
      effectActions: [
        ...defs.effectActions,
        followUpAttackAction("ACT_FOLLOW_UP_BAD_ON_HIT", { onHitEffectId: "ACT_DAMAGE_1" }),
      ],
    };
    try {
      buildCatalogIndex(withNonGrantable);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(
        err.violations.some(
          (v) => v.rule === "TYPE_MISMATCH" && v.targetId === "ACT_FOLLOW_UP_BAD_ON_HIT",
        ),
      ).toBe(true);
    }
  });

  it("UT-CAT-IDX-107 [R-FUP-01] (Issue #474, R-FUP-01): accepts APPLY_FOLLOW_UP_ATTACK onHitEffect references to APPLY_STAT_MOD and APPLY_CONTINUOUS_DAMAGE", () => {
    const defs = baseDefinitions();
    const withRiders: CatalogDefinitions = {
      ...defs,
      effectActions: [
        ...defs.effectActions,
        statModAction("ACT_FUP_SPEED_DOWN"),
        continuousDamageAction("ACT_FUP_POISON"),
        followUpAttackAction("ACT_FOLLOW_UP_STAT", { onHitEffectId: "ACT_FUP_SPEED_DOWN" }),
        followUpAttackAction("ACT_FOLLOW_UP_POISON", { onHitEffectId: "ACT_FUP_POISON" }),
        followUpAttackAction("ACT_FOLLOW_UP_PLAIN"),
      ],
    };

    const index = buildCatalogIndex(withRiders);

    expect(index.effectActions.get("ACT_FOLLOW_UP_STAT" as never)).toBeDefined();
    expect(index.effectActions.get("ACT_FOLLOW_UP_POISON" as never)).toBeDefined();
    expect(index.effectActions.get("ACT_FOLLOW_UP_PLAIN" as never)).toBeDefined();
  });

  it("UT-CAT-IDX-121 [R-FUP-01]: accepts APPLY_FOLLOW_UP_ATTACK onHitEffects referencing APPLY_MARKER, APPLY_STAT_MOD and APPLY_DAMAGE_MOD", () => {
    const defs = baseDefinitions();
    const withMarkerRider: CatalogDefinitions = {
      ...defs,
      effectActions: [
        ...defs.effectActions,
        markerAction("ACT_FUP_SCAR_MARKER"),
        statModAction("ACT_FUP_SCAR_ATK_DOWN"),
        memoryModifierAction("ACT_FUP_SCAR_DMG_DOWN"),
        followUpAttackAction("ACT_FOLLOW_UP_SCAR", {
          onHitEffectIds: ["ACT_FUP_SCAR_MARKER", "ACT_FUP_SCAR_ATK_DOWN", "ACT_FUP_SCAR_DMG_DOWN"],
        }),
      ],
    };

    expect(
      buildCatalogIndex(withMarkerRider).effectActions.get("ACT_FOLLOW_UP_SCAR" as never),
    ).toBeDefined();
  });

  it("UT-CAT-IDX-122 [R-FUP-01]: rejects APPLY_FOLLOW_UP_ATTACK onHitEffects when any entry references a kind the follow-up cannot grant", () => {
    const defs = baseDefinitions();
    const withBadEntry: CatalogDefinitions = {
      ...defs,
      effectActions: [
        ...defs.effectActions,
        markerAction("ACT_FUP_SCAR_MARKER"),
        followUpAttackAction("ACT_FOLLOW_UP_BAD_ENTRY", {
          onHitEffectIds: ["ACT_FUP_SCAR_MARKER", "ACT_DAMAGE_1"],
        }),
      ],
    };
    try {
      buildCatalogIndex(withBadEntry);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(
        err.violations.filter(
          (v) => v.rule === "TYPE_MISMATCH" && v.targetId === "ACT_FOLLOW_UP_BAD_ENTRY",
        ),
      ).toHaveLength(1);
    }
  });

  it("UT-CAT-IDX-126 [R-EFF-09]: rejects definitions sharing a linkedEffectGroupId but declaring different linkedEffectGroupScope, and accepts consistent ones", () => {
    const linked = (id: string, scope?: "BATTLE" | "HOLDER"): EffectActionDefinition =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: id,
          kind: "APPLY_MARKER",
          payload: {
            markerId: `MARKER_${id}`,
            stack: { policy: "ADD", max: null },
            duration: {
              dispellable: true,
              linkedEffectGroupId: "GROUP_SCOPE_TEST",
              ...(scope !== undefined ? { linkedEffectGroupScope: scope } : {}),
            },
          },
        },
        "effectAction",
      );
    const defs = baseDefinitions();
    const build = (actions: readonly EffectActionDefinition[]) =>
      buildCatalogIndex({ ...defs, effectActions: [...defs.effectActions, ...actions] });

    expect(() =>
      build([linked("ACT_SCOPE_A", "HOLDER"), linked("ACT_SCOPE_B", "HOLDER")]),
    ).not.toThrow();
    // 省略は`BATTLE`と同じ意味のため、明示の`BATTLE`と混在しても食い違いではない。
    expect(() => build([linked("ACT_SCOPE_A", "BATTLE"), linked("ACT_SCOPE_B")])).not.toThrow();
    try {
      build([linked("ACT_SCOPE_A", "HOLDER"), linked("ACT_SCOPE_B")]);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(
        err.violations.filter((v) => v.rule === "INCONSISTENT_LINKED_EFFECT_GROUP_SCOPE"),
      ).toHaveLength(1);
    }
  });

  it("UT-CAT-IDX-077 (M7-001B, Issue #243, EFFECT_IMMUNITY_STATUS_GRANULARITY): accepts an EFFECT_IMMUNITY with statusKinds that declares CAP_SPECIFIC_IMMUNITY", () => {
    const defs = baseDefinitions();
    const withCapability: CatalogDefinitions = {
      ...defs,
      effectActions: [...defs.effectActions, statusScopedImmunityAction("ACT_STUN_IMMUNITY")],
    };

    const index = buildCatalogIndex(withCapability);

    expect(index.effectActions.get("ACT_STUN_IMMUNITY" as never)).toBeDefined();
  });

  it("UT-CAT-IDX-017 [R-SKL-09]: rejects a COOLDOWN_MANIPULATION payload.targetSkillDefinitionId referencing a missing SkillDefinition (Issue #129)", () => {
    const defs = baseDefinitions();
    const withDangling: CatalogDefinitions = {
      ...defs,
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
      skills: [...defs.skills, asSkill("SKL_AS2", "ACT_CD_RESET")],
      effectActions: [
        ...defs.effectActions,
        cooldownManipulationAction("ACT_CD_RESET", "SKL_MISSING"),
      ],
    };
    try {
      buildCatalogIndex(withDangling);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(
        err.violations.some(
          (v) => v.rule === "DANGLING_REFERENCE" && v.targetId === "ACT_CD_RESET",
        ),
      ).toBe(true);
    }
  });

  it("UT-CAT-IDX-018 [R-SKL-09]: rejects a COOLDOWN_MANIPULATION targeting a SkillDefinition owned by a different Unit (Issue #129)", () => {
    const defs = baseDefinitions();
    const withUnowned: CatalogDefinitions = {
      ...defs,
      units: [
        unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] }),
        unit("UNIT_002", { active: ["SKL_U2_AS1"], extra: "SKL_U2_EX1" }),
      ],
      skills: [
        ...defs.skills,
        asSkill("SKL_AS2", "ACT_CD_RESET"),
        asSkill("SKL_U2_AS1", "ACT_DAMAGE_1"),
        exSkill("SKL_U2_EX1", 7),
      ],
      effectActions: [
        ...defs.effectActions,
        cooldownManipulationAction("ACT_CD_RESET", "SKL_U2_AS1"),
      ],
    };
    try {
      buildCatalogIndex(withUnowned);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(
        err.violations.some(
          (v) => v.rule === "UNOWNED_SKILL_REFERENCE" && v.targetId === "UNIT_001",
        ),
      ).toBe(true);
    }
  });

  it("UT-CAT-IDX-019 [R-SKL-09]: accepts a COOLDOWN_MANIPULATION targeting a SkillDefinition owned by the same Unit (Issue #129)", () => {
    const defs = baseDefinitions();
    const withOwned: CatalogDefinitions = {
      ...defs,
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
      skills: [...defs.skills, asSkill("SKL_AS2", "ACT_CD_RESET")],
      effectActions: [...defs.effectActions, cooldownManipulationAction("ACT_CD_RESET", "SKL_AS1")],
    };

    const index = buildCatalogIndex(withOwned);

    expect(index.effectActions.get("ACT_CD_RESET" as never)).toBeDefined();
  });

  it("UT-R-EFF-01-025: accepts an APPLY_STAT_MOD that declares the required CAP_STAT_MOD capability", () => {
    const defs = baseDefinitions();
    const withStatMod: CatalogDefinitions = {
      ...defs,
      skills: [...defs.skills, asSkill("SKL_AS2", "ACT_STAT_MOD")],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
      effectActions: [...defs.effectActions, statModAction("ACT_STAT_MOD")],
    };

    const index = buildCatalogIndex(withStatMod);

    expect(index.effectActions.get("ACT_STAT_MOD" as never)).toBeDefined();
  });

  it("UT-R-ACTN-02-012: accepts a MODIFY_RESOURCE(operation: DISTRIBUTE) that declares the required CAP_RESOURCE_DISTRIBUTE capability", () => {
    const defs = baseDefinitions();
    const withDistribute: CatalogDefinitions = {
      ...defs,
      skills: [...defs.skills, asSkill("SKL_AS2", "ACT_DISTRIBUTE")],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
      effectActions: [...defs.effectActions, modifyResourceDistributeAction("ACT_DISTRIBUTE")],
    };

    const index = buildCatalogIndex(withDistribute);

    expect(index.effectActions.get("ACT_DISTRIBUTE" as never)).toBeDefined();
  });

  it("UT-R-ACTN-03-017 (G-09, M7-002A Issue #255): accepts a MODIFY_RESOURCE_CAPACITY that declares the required CAP_RESOURCE_CAPACITY_MOD capability", () => {
    const defs = baseDefinitions();
    const withCapacity: CatalogDefinitions = {
      ...defs,
      skills: [...defs.skills, asSkill("SKL_AS2", "ACT_MAX_AP_UP")],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
      effectActions: [...defs.effectActions, modifyResourceCapacityAction("ACT_MAX_AP_UP")],
    };

    const index = buildCatalogIndex(withCapacity);

    expect(index.effectActions.get("ACT_MAX_AP_UP" as never)).toBeDefined();
  });

  it("UT-R-HEAL-01-009 (RES-003A, Issue #257): accepts a HEAL referencing SUM_DAMAGE_DEALT when it declares the required CAP_SUM_DAMAGE_RESULT capability", () => {
    const defs = baseDefinitions();
    const withSum: CatalogDefinitions = {
      ...defs,
      skills: [...defs.skills, asSkill("SKL_AS2", "ACT_SUM_HEAL")],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
      effectActions: [...defs.effectActions, sumDamageHealAction("ACT_SUM_HEAL")],
    };

    const index = buildCatalogIndex(withSum);

    expect(index.effectActions.get("ACT_SUM_HEAL" as never)).toBeDefined();
  });

  it("UT-R-NUM-04-032 (M7-015, Issue #269): accepts a DAMAGE whose damageModifiers reference MARKER_COUNT_SCALE when it declares the required CAP_MARKER_STACK_FORMULA capability", () => {
    const defs = baseDefinitions();
    const withMarkerScale: CatalogDefinitions = {
      ...defs,
      skills: [...defs.skills, asSkill("SKL_AS2", "ACT_MARKER_SCALE_DAMAGE", { isAttack: true })],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
      effectActions: [
        ...defs.effectActions,
        markerCountScaleDamageAction("ACT_MARKER_SCALE_DAMAGE"),
        markerAction("ACT_GRANT_MARKER"),
      ],
    };

    const index = buildCatalogIndex(withMarkerScale);

    expect(index.effectActions.get("ACT_MARKER_SCALE_DAMAGE" as never)).toBeDefined();
  });

  it("UT-R-HEAL-03-003 (M7-005 Issue #184): accepts an APPLY_CONTINUOUS_HEAL whose timing is the implemented ActionStarted/EFFECT_OWNER combination", () => {
    const defs = baseDefinitions();
    const withHot: CatalogDefinitions = {
      ...defs,
      skills: [...defs.skills, asSkill("SKL_AS2", "ACT_HOT")],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
      effectActions: [...defs.effectActions, continuousHealAction("ACT_HOT")],
    };

    const index = buildCatalogIndex(withHot);

    expect(index.effectActions.get("ACT_HOT" as never)).toBeDefined();
  });

  it("UT-R-HEAL-03-004 (M7-005 Issue #184, NEGATIVE): rejects an APPLY_CONTINUOUS_HEAL whose timing is not the implemented ActionStarted/EFFECT_OWNER combination, so an unfired continuous heal is caught at Catalog load time rather than silently never healing", () => {
    const defs = baseDefinitions();
    const withUnsupportedTiming: CatalogDefinitions = {
      ...defs,
      skills: [...defs.skills, asSkill("SKL_AS2", "ACT_HOT")],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
      effectActions: [
        ...defs.effectActions,
        continuousHealAction("ACT_HOT", {
          eventType: "TurnStarted",
          targetSelector: "EFFECT_OWNER",
        }),
      ],
    };

    try {
      buildCatalogIndex(withUnsupportedTiming);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(
        err.violations.some(
          (v) => v.rule === "UNSUPPORTED_CONTINUOUS_HEAL_TIMING" && v.targetId === "ACT_HOT",
        ),
      ).toBe(true);
    }
  });

  // R-STA-01／Q-STA-04（Issue #460）: 会心率・会心ダメージボーナス・属性相性ボーナスは
  // パーセントポイント加算ステータスであり、`RATIO`（基本値への割合乗算）を宣言すると
  // 「会心率20%へ会心率5%上昇が乗って21%になる」という別の式で解決されてしまう。
  // 分類は`calculateCombatStat`側にも持つが、Catalog投入時点でも拒否して再発の余地を残さない。
  it.each(["CRITICAL_RATE", "CRITICAL_DAMAGE_BONUS", "AFFINITY_BONUS"] as const)(
    "UT-R-STA-01-027 (Issue #460, NEGATIVE): rejects an APPLY_STAT_MOD declaring valueType RATIO for the percentage-point stat %s",
    (stat) => {
      const defs = baseDefinitions();
      const withRatioPointStat: CatalogDefinitions = {
        ...defs,
        skills: [...defs.skills, asSkill("SKL_AS2", "ACT_POINT_STAT_RATIO")],
        units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
        effectActions: [
          ...defs.effectActions,
          pointStatModAction("ACT_POINT_STAT_RATIO", stat, "RATIO"),
        ],
      };

      try {
        buildCatalogIndex(withRatioPointStat);
        expect.unreachable();
      } catch (error) {
        const err = error as CatalogIntegrityError;
        expect(
          err.violations.some(
            (v) =>
              v.rule === "UNSUPPORTED_POINT_ADDITIVE_STAT_RATIO" &&
              v.targetId === "ACT_POINT_STAT_RATIO",
          ),
        ).toBe(true);
      }
    },
  );

  it.each(["CRITICAL_RATE", "CRITICAL_DAMAGE_BONUS", "AFFINITY_BONUS"] as const)(
    "UT-R-STA-01-028 (Issue #460): accepts an APPLY_STAT_MOD declaring valueType FIXED for the percentage-point stat %s",
    (stat) => {
      const defs = baseDefinitions();
      const withFixedPointStat: CatalogDefinitions = {
        ...defs,
        skills: [...defs.skills, asSkill("SKL_AS2", "ACT_POINT_STAT_FIXED")],
        units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
        effectActions: [
          ...defs.effectActions,
          pointStatModAction("ACT_POINT_STAT_FIXED", stat, "FIXED"),
        ],
      };

      const index = buildCatalogIndex(withFixedPointStat);

      expect(index.effectActions.get("ACT_POINT_STAT_FIXED" as never)).toBeDefined();
    },
  );

  it.each(["MAXIMUM_HP", "ATTACK", "DEFENSE", "ACTION_SPEED"] as const)(
    "UT-R-STA-01-029 (Issue #460): keeps accepting valueType RATIO for the ratio-corrected stat %s",
    (stat) => {
      const defs = baseDefinitions();
      const withRatioStat: CatalogDefinitions = {
        ...defs,
        skills: [...defs.skills, asSkill("SKL_AS2", "ACT_RATIO_STAT")],
        units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
        effectActions: [...defs.effectActions, pointStatModAction("ACT_RATIO_STAT", stat, "RATIO")],
      };

      const index = buildCatalogIndex(withRatioStat);

      expect(index.effectActions.get("ACT_RATIO_STAT" as never)).toBeDefined();
    },
  );

  it("UT-R-HEAL-04-001 (M7-005-HEAL-LINK Issue #229): accepts an APPLY_HEALING_LINK transferring to SELF, the only destination heal-application-service.ts can resolve", () => {
    const defs = baseDefinitions();
    const withLink: CatalogDefinitions = {
      ...defs,
      skills: [...defs.skills, asSkill("SKL_AS2", "ACT_LINK")],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
      effectActions: [...defs.effectActions, healingLinkAction("ACT_LINK")],
    };

    const index = buildCatalogIndex(withLink);

    expect(index.effectActions.get("ACT_LINK" as never)).toBeDefined();
  });

  it("UT-R-HEAL-04-002 (M7-005-HEAL-LINK Issue #229, NEGATIVE): rejects an APPLY_HEALING_LINK whose transferTo is not SELF, so a link that would be granted without a resolvable destination is caught at Catalog load time", () => {
    const defs = baseDefinitions();
    const withUnsupportedDestination: CatalogDefinitions = {
      ...defs,
      skills: [...defs.skills, asSkill("SKL_AS2", "ACT_LINK")],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
      effectActions: [
        ...defs.effectActions,
        healingLinkAction("ACT_LINK", { kind: "TRIGGER_SOURCE" }),
      ],
    };

    try {
      buildCatalogIndex(withUnsupportedDestination);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(
        err.violations.some(
          (v) => v.rule === "UNSUPPORTED_HEALING_LINK_TRANSFER_TARGET" && v.targetId === "ACT_LINK",
        ),
      ).toBe(true);
    }
  });

  it("UT-R-INT-01-020 (DMG-006 Issue #188): accepts the production shape of every defensive intervention kind (SELF destination, DAMAGE-only appliesTo, full damageShareRate, non-recursive reflect, lethal-only survival)", () => {
    const defs = baseDefinitions();
    const withInterventions: CatalogDefinitions = {
      ...defs,
      skills: [
        ...defs.skills,
        asSkill("SKL_AS2", "ACT_REDIRECT"),
        asSkill("SKL_AS3", "ACT_COVER"),
        asSkill("SKL_AS4", "ACT_REFLECT"),
        asSkill("SKL_AS5", "ACT_SURVIVAL"),
      ],
      units: [
        unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2", "SKL_AS3", "SKL_AS4", "SKL_AS5"] }),
      ],
      effectActions: [
        ...defs.effectActions,
        targetRedirectAction("ACT_REDIRECT"),
        coverAction("ACT_COVER"),
        reflectAction("ACT_REFLECT"),
        deathSurvivalAction("ACT_SURVIVAL"),
      ],
    };

    const index = buildCatalogIndex(withInterventions);

    expect(index.effectActions.get("ACT_REDIRECT" as never)).toBeDefined();
    expect(index.effectActions.get("ACT_COVER" as never)).toBeDefined();
    expect(index.effectActions.get("ACT_REFLECT" as never)).toBeDefined();
    expect(index.effectActions.get("ACT_SURVIVAL" as never)).toBeDefined();
  });

  it("UT-R-INT-01-021 (DMG-006 Issue #188, NEGATIVE): rejects an APPLY_TARGET_REDIRECT/APPLY_COVER whose appliesTo.actionKinds reaches beyond DAMAGE, so a declaration that would never take effect is caught at Catalog load time", () => {
    const defs = baseDefinitions();

    /** `damage-application-service.ts`はDAMAGEでしか介入解決を呼ばないため、どちらもsilent no-opになる。 */
    for (const [actionId, action] of [
      ["ACT_REDIRECT", targetRedirectAction("ACT_REDIRECT", { actionKinds: ["DEBUFF"] })],
      ["ACT_REDIRECT", targetRedirectAction("ACT_REDIRECT", { actionKinds: ["ANY"] })],
      ["ACT_REDIRECT", targetRedirectAction("ACT_REDIRECT", { actionKinds: ["DAMAGE", "DEBUFF"] })],
      ["ACT_COVER", coverAction("ACT_COVER", { actionKinds: ["ANY"] })],
    ] as const) {
      const withUnimplementedAppliesTo: CatalogDefinitions = {
        ...defs,
        skills: [...defs.skills, asSkill("SKL_AS2", actionId)],
        units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
        effectActions: [...defs.effectActions, action],
      };

      try {
        buildCatalogIndex(withUnimplementedAppliesTo);
        expect.unreachable();
      } catch (error) {
        const err = error as CatalogIntegrityError;
        expect(
          err.violations.some(
            (v) => v.rule === "UNSUPPORTED_DEFENSIVE_INTERVENTION" && v.targetId === actionId,
          ),
        ).toBe(true);
      }
    }
  });

  it("UT-R-INT-02-020 (DMG-006 Issue #188, NEGATIVE): rejects the defensive intervention payload shapes the runtime does not implement (non-SELF destination, partial damageShareRate, non-TRIGGER_SOURCE reflect, recursive reflect, non-lethal-only survival)", () => {
    const defs = baseDefinitions();

    for (const [actionId, action] of [
      [
        "ACT_REDIRECT",
        targetRedirectAction("ACT_REDIRECT", { redirectTo: { kind: "TRIGGER_SOURCE" } }),
      ],
      ["ACT_COVER", coverAction("ACT_COVER", { coverer: { kind: "TRIGGER_SOURCE" } })],
      ["ACT_COVER", coverAction("ACT_COVER", { damageShareRate: 0.5 })],
      ["ACT_REFLECT", reflectAction("ACT_REFLECT", { reflectTo: { kind: "SELF" } })],
      ["ACT_REFLECT", reflectAction("ACT_REFLECT", { allowRecursiveReflect: true })],
      ["ACT_SURVIVAL", deathSurvivalAction("ACT_SURVIVAL", { lethalDamageOnly: false })],
    ] as const) {
      const withUnimplementedShape: CatalogDefinitions = {
        ...defs,
        skills: [...defs.skills, asSkill("SKL_AS2", actionId)],
        units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
        effectActions: [...defs.effectActions, action],
      };

      try {
        buildCatalogIndex(withUnimplementedShape);
        expect.unreachable();
      } catch (error) {
        const err = error as CatalogIntegrityError;
        expect(
          err.violations.some(
            (v) => v.rule === "UNSUPPORTED_DEFENSIVE_INTERVENTION" && v.targetId === actionId,
          ),
        ).toBe(true);
      }
    }
  });

  it("UT-R-LNK-03-034 (DMG-007 Issue #187, NEGATIVE): rejects TARGET_HAS_EFFECT.grantedBy outside a trigger condition, where no evaluating unit exists", () => {
    const defs = baseDefinitions();
    const skill = createSkillDefinition({
      skillDefinitionId: "SKL_AS2",
      skillType: "AS",
      cost: { resource: "AP", amount: 1 },
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          {
            targetBindingId: "TGT_PRIMARY",
            selector: { kind: "SELECT", side: "ENEMY", count: 1, order: ["DEFAULT"] },
          },
        ],
        steps: [
          {
            kind: "ACTION",
            target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
            targetCondition: {
              kind: "TARGET_HAS_EFFECT",
              target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
              categories: ["DEBUFF"],
              grantedBy: "SELF",
            },
            actions: [{ effectActionDefinitionId: "ACT_DAMAGE" }],
          },
        ],
      },
      cooldown: { unit: "ACTION", count: 1 },
      traits: {},
      metadata: { displayName: "AS" },
    });
    const withMisscopedGrantedBy: CatalogDefinitions = {
      ...defs,
      skills: [...defs.skills, skill],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
    };

    try {
      buildCatalogIndex(withMisscopedGrantedBy);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations.some((v) => v.rule === "GRANTED_BY_OUTSIDE_TRIGGER")).toBe(true);
    }
  });

  it("UT-R-LNK-03-035 (NEGATIVE): rejects a TARGET_HAS_EFFECT.effectActionDefinitionIds that references an undefined EffectActionDefinition, in every condition placement", () => {
    const query = (id: string): ConditionDefinitionInput => ({
      kind: "TARGET_HAS_EFFECT",
      target: { kind: "SELF" },
      categories: ["DEBUFF"],
      effectActionDefinitionIds: [id],
    });
    // trigger / counterUpdates[].trigger / activationCondition / step条件のいずれに
    // 置いても、参照先が存在しなければ条件は常に偽になる（silent no-op）。
    const placements: readonly (readonly [string, SkillDefinition])[] = [
      ["trigger", psSkillWithCondition("SKL_PS_TRIGGER", { trigger: query("ACT_MISSING") })],
      [
        "counterUpdates[].trigger",
        psSkillWithCondition("SKL_PS_COUNTER", { counterUpdateTrigger: query("ACT_MISSING") }),
      ],
      [
        "activationCondition",
        psSkillWithCondition("SKL_PS_ACTIVATION", { activationCondition: query("ACT_MISSING") }),
      ],
      [
        "targetCondition",
        psSkillWithCondition("SKL_PS_TARGET", { targetCondition: query("ACT_MISSING") }),
      ],
    ];

    for (const [placement, skill] of placements) {
      const defs = baseDefinitions();
      const withDanglingQuery: CatalogDefinitions = {
        ...defs,
        skills: [...defs.skills, skill],
        units: [unit("UNIT_001", { passive: [skill.skillDefinitionId] })],
      };

      try {
        buildCatalogIndex(withDanglingQuery);
        expect.unreachable();
      } catch (error) {
        const err = error as CatalogIntegrityError;
        expect(
          err.violations.some((v) => v.rule === "DANGLING_REFERENCE"),
          `${placement} must report DANGLING_REFERENCE`,
        ).toBe(true);
      }
    }
  });

  it("UT-R-LNK-03-037 (NEGATIVE): rejects a dangling TARGET_HAS_EFFECT.effectActionDefinitionIds inside a DurationDefinition (expiration.conditions / counterUpdates[].trigger.condition)", () => {
    const danglingQuery = {
      kind: "TARGET_HAS_EFFECT",
      target: { kind: "SELF" },
      categories: ["DEBUFF"],
      effectActionDefinitionIds: ["ACT_MISSING"],
    } as const;
    // `DurationDefinition`もSkill/Memoryの条件とまったく同じ`ConditionDefinition`を
    // 2か所に持つ。どちらも走査しなければ、存在しないIDを指す条件が実行時に一切
    // 一致しないまま（silent no-op）ロードを通ってしまう。
    const durations = [
      ["expiration.conditions", { expiration: { conditions: [danglingQuery] } }],
      [
        "counterUpdates[].trigger.condition",
        {
          counterUpdates: [
            {
              kind: "INCREMENT",
              counter: "EFF_TEST_COUNT",
              scope: "APPLIED_EFFECT",
              trigger: {
                eventType: "TurnStarted",
                category: "FACT",
                sourceSelector: "SELF",
                targetSelector: "SELF",
                condition: danglingQuery,
              },
              amount: 1,
            },
          ],
        },
      ],
    ] as const;

    for (const [placement, durationExtra] of durations) {
      const action = createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_DURATION_QUERY",
          kind: "APPLY_STAT_MOD",
          payload: {
            stat: "ATTACK",
            valueType: "FIXED",
            formula: { kind: "CONSTANT", value: 20 },
            stacking: { mode: "STACKABLE" },
            duration: {
              timeLimit: { unit: "BATTLE", count: 1 },
              dispellable: true,
              ...durationExtra,
            },
          },
        },
        "effectAction",
      );
      const defs = baseDefinitions();
      const withDanglingDurationQuery: CatalogDefinitions = {
        ...defs,
        skills: [...defs.skills, asSkill("SKL_AS2", "ACT_DURATION_QUERY")],
        units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
        effectActions: [...defs.effectActions, action],
      };

      try {
        buildCatalogIndex(withDanglingDurationQuery);
        expect.unreachable();
      } catch (error) {
        const err = error as CatalogIntegrityError;
        expect(
          err.violations.some(
            (v) => v.rule === "DANGLING_REFERENCE" && v.targetId === "ACT_DURATION_QUERY",
          ),
          `${placement} must report DANGLING_REFERENCE`,
        ).toBe(true);
      }
    }
  });

  it("UT-R-LNK-03-036 (NEGATIVE): rejects TARGET_HAS_EFFECT.grantedBy inside a Memory trigger, whose evaluator has no owning BattleUnit", () => {
    const defs = baseDefinitions();
    const withMemoryGrantedBy: CatalogDefinitions = {
      ...defs,
      effectActions: [...defs.effectActions, memoryModifierAction("ACT_MEMORY_STAT_MOD")],
      memories: [
        memoryWithTrigger("MEM_GRANTED_BY", {
          kind: "TARGET_HAS_EFFECT",
          target: { kind: "SELF" },
          categories: ["DEBUFF"],
          grantedBy: "SELF",
        }),
      ],
    };

    try {
      buildCatalogIndex(withMemoryGrantedBy);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations.some((v) => v.rule === "GRANTED_BY_OUTSIDE_TRIGGER")).toBe(true);
    }
  });

  it("UT-R-LNK-02-030 (DMG-007 Issue #187): accepts an APPLY_DAMAGE_LINK whose linkTo is SELF and whose binding reference is declared by the using skill", () => {
    const defs = baseDefinitions();
    const withLinks: CatalogDefinitions = {
      ...defs,
      skills: [
        ...defs.skills,
        asSkill("SKL_AS2", "ACT_LINK_SELF"),
        asSkill("SKL_AS3", "ACT_LINK_BINDING"),
      ],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2", "SKL_AS3"] })],
      effectActions: [
        ...defs.effectActions,
        damageLinkAction("ACT_LINK_SELF"),
        damageLinkAction("ACT_LINK_BINDING", {
          // `asSkill`が宣言するbinding。
          linkTo: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
        }),
      ],
    };

    const index = buildCatalogIndex(withLinks);

    expect(index.effectActions.get("ACT_LINK_SELF" as never)).toBeDefined();
    expect(index.effectActions.get("ACT_LINK_BINDING" as never)).toBeDefined();
  });

  it("UT-R-LNK-02-031 (DMG-007 Issue #187, NEGATIVE): rejects a linkTo kind the runtime cannot resolve at grant time", () => {
    for (const linkTo of [{ kind: "TRIGGER_SOURCE" }, { kind: "LAST_DAMAGED_TARGETS" }]) {
      const defs = baseDefinitions();
      const withUnsupportedLink: CatalogDefinitions = {
        ...defs,
        skills: [...defs.skills, asSkill("SKL_AS2", "ACT_LINK")],
        units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
        effectActions: [...defs.effectActions, damageLinkAction("ACT_LINK", { linkTo })],
      };

      try {
        buildCatalogIndex(withUnsupportedLink);
        expect.unreachable();
      } catch (error) {
        const err = error as CatalogIntegrityError;
        expect(
          err.violations.some(
            (v) => v.rule === "UNSUPPORTED_DEFENSIVE_INTERVENTION" && v.targetId === "ACT_LINK",
          ),
        ).toBe(true);
      }
    }
  });

  it("UT-R-LNK-02-033 (DMG-007 Issue #187, NEGATIVE): rejects a BINDING linkTo that the using skill never declares (silent no-op at grant time)", () => {
    const defs = baseDefinitions();
    const withUnboundBinding: CatalogDefinitions = {
      ...defs,
      skills: [...defs.skills, asSkill("SKL_AS2", "ACT_LINK")],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
      effectActions: [
        ...defs.effectActions,
        damageLinkAction("ACT_LINK", {
          linkTo: { kind: "BINDING", targetBindingId: "TGT_NOT_DECLARED" },
        }),
      ],
    };

    try {
      buildCatalogIndex(withUnboundBinding);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations.some((v) => v.rule === "DAMAGE_LINK_UNBOUNDED_BINDING")).toBe(true);
    }
  });

  it("UT-R-EFF-10-015 (R-EFF-10): accepts an APPLY_MARKER with linkedEffectGroupId: null", () => {
    const defs = baseDefinitions();
    const withMarker: CatalogDefinitions = {
      ...defs,
      skills: [...defs.skills, asSkill("SKL_AS2", "ACT_MARKER")],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
      effectActions: [...defs.effectActions, markerAction("ACT_MARKER", null)],
    };

    const index = buildCatalogIndex(withMarker);

    expect(index.effectActions.get("ACT_MARKER" as never)).toBeDefined();
  });

  it("UT-R-EFF-10-016 (R-EFF-10): accepts two APPLY_MARKER definitions sharing a linkedEffectGroupId (Marker-to-Marker cascade is implemented, linked-effect-group.ts)", () => {
    const defs = baseDefinitions();
    const withLinkedMarkers: CatalogDefinitions = {
      ...defs,
      skills: [
        ...defs.skills,
        asSkill("SKL_AS2", "ACT_MARKER_1"),
        asSkill("SKL_AS3", "ACT_MARKER_2"),
      ],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2", "SKL_AS3"] })],
      effectActions: [
        ...defs.effectActions,
        markerAction("ACT_MARKER_1", "GROUP_1"),
        markerAction("ACT_MARKER_2", "GROUP_1"),
      ],
    };

    const index = buildCatalogIndex(withLinkedMarkers);

    expect(index.effectActions.get("ACT_MARKER_1" as never)).toBeDefined();
    expect(index.effectActions.get("ACT_MARKER_2" as never)).toBeDefined();
  });

  it("UT-R-EFF-10-017 (R-EFF-10/R-EFF-09 cross-type, M7-013): accepts an APPLY_MARKER sharing a linkedEffectGroupId with a non-Marker EffectActionDefinition now that the AppliedEffect<->MarkerState cascade is implemented", () => {
    const defs = baseDefinitions();
    const withCrossTypeGroup: CatalogDefinitions = {
      ...defs,
      skills: [
        ...defs.skills,
        asSkill("SKL_AS2", "ACT_MARKER"),
        asSkill("SKL_AS3", "ACT_STAT_MOD"),
      ],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2", "SKL_AS3"] })],
      effectActions: [
        ...defs.effectActions,
        markerAction("ACT_MARKER", "GROUP_1"),
        statModAction("ACT_STAT_MOD", "GROUP_1"),
      ],
    };

    const index = buildCatalogIndex(withCrossTypeGroup);

    expect(index.effectActions.get("ACT_MARKER" as never)).toBeDefined();
    expect(index.effectActions.get("ACT_STAT_MOD" as never)).toBeDefined();
  });

  it("UT-R-EFF-10-018 (R-EFF-10): rejects an APPLY_MARKER with duration.consumption, duration.expiration, or a HIT/SKILL_USE timeLimit unit, since Marker consumption/special-expiration/per-hit-or-use decrement are not implemented (marker-duration.ts)", () => {
    const withConsumptionPatched = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MARKER_CONSUMPTION",
        kind: "APPLY_MARKER",
        payload: {
          markerId: "MARKER_TEST",
          stack: { policy: "ADD", max: null },
          duration: {
            dispellable: true,
            linkedEffectGroupId: null,
            consumption: { kind: "INCOMING_HIT", maxCount: 1 },
          },
        },
      },
      "effectAction",
    );
    const withExpirationPatched = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MARKER_EXPIRATION",
        kind: "APPLY_MARKER",
        payload: {
          markerId: "MARKER_TEST",
          stack: { policy: "ADD", max: null },
          duration: {
            dispellable: true,
            linkedEffectGroupId: null,
            expiration: { conditions: [{ kind: "TRUE" }] },
          },
        },
      },
      "effectAction",
    );
    const withHitUnitPatched = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MARKER_HIT_UNIT",
        kind: "APPLY_MARKER",
        payload: {
          markerId: "MARKER_TEST",
          stack: { policy: "ADD", max: null },
          duration: {
            dispellable: true,
            linkedEffectGroupId: null,
            timeLimit: { unit: "HIT", count: 1 },
          },
        },
      },
      "effectAction",
    );

    const defs = baseDefinitions();
    const withUnsupportedDurations: CatalogDefinitions = {
      ...defs,
      skills: [
        ...defs.skills,
        asSkill("SKL_AS2", "ACT_MARKER_CONSUMPTION"),
        asSkill("SKL_AS3", "ACT_MARKER_EXPIRATION"),
        asSkill("SKL_AS4", "ACT_MARKER_HIT_UNIT"),
      ],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2", "SKL_AS3", "SKL_AS4"] })],
      effectActions: [
        ...defs.effectActions,
        withConsumptionPatched,
        withExpirationPatched,
        withHitUnitPatched,
      ],
    };

    try {
      buildCatalogIndex(withUnsupportedDurations);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(
        err.violations
          .filter((v) => v.rule === "UNSUPPORTED_MARKER_DURATION")
          .map((v) => v.targetId),
      ).toEqual(
        expect.arrayContaining([
          "ACT_MARKER_CONSUMPTION",
          "ACT_MARKER_EXPIRATION",
          "ACT_MARKER_HIT_UNIT",
        ]),
      );
    }
  });

  it("UT-R-EFF-10-021 (R-EFF-10 M7-020 Issue #279): accepts duration.removeOnSourceDefeated on APPLY_MARKER", () => {
    const markerWithSourceDefeatRemoval = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MARKER_SOURCE_DEFEAT",
        kind: "APPLY_MARKER",
        payload: {
          markerId: "MARKER_TEST",
          stack: { policy: "ADD", max: null },
          duration: {
            dispellable: true,
            linkedEffectGroupId: null,
            timeLimit: { unit: "BATTLE", count: 1 },
            removeOnSourceDefeated: true,
          },
        },
      },
      "effectAction",
    );

    const defs = baseDefinitions();
    const index = buildCatalogIndex({
      ...defs,
      skills: [...defs.skills, asSkill("SKL_AS2", "ACT_MARKER_SOURCE_DEFEAT")],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
      effectActions: [...defs.effectActions, markerWithSourceDefeatRemoval],
    });

    expect(index.effectActions.get("ACT_MARKER_SOURCE_DEFEAT" as never)).toBeDefined();
  });

  it("UT-R-EFF-10-022 (R-EFF-10 M7-020 Issue #279): rejects duration.removeOnSourceDefeated on a non-APPLY_MARKER kind, since only MarkerState carries the granter identity that the removal trigger reads", () => {
    const statModWithSourceDefeatRemoval = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_STAT_MOD_SOURCE_DEFEAT",
        kind: "APPLY_STAT_MOD",
        payload: {
          stat: "ATTACK",
          valueType: "FIXED",
          formula: { kind: "CONSTANT", value: 20 },
          stacking: { mode: "STACKABLE" },
          duration: {
            timeLimit: { unit: "TURN", count: 2 },
            dispellable: true,
            linkedEffectGroupId: null,
            removeOnSourceDefeated: true,
          },
        },
      },
      "effectAction",
    );

    const defs = baseDefinitions();
    try {
      buildCatalogIndex({
        ...defs,
        skills: [...defs.skills, asSkill("SKL_AS2", "ACT_STAT_MOD_SOURCE_DEFEAT")],
        units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
        effectActions: [...defs.effectActions, statModWithSourceDefeatRemoval],
      });
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(
        err.violations
          .filter((v) => v.rule === "UNSUPPORTED_SOURCE_DEFEATED_REMOVAL")
          .map((v) => v.targetId),
      ).toEqual(["ACT_STAT_MOD_SOURCE_DEFEAT"]);
    }
  });

  it("UT-R-EFF-09-036 [R-EFF-09, R-EFF-10]: accepts linkedEffectGroupScope SKILL_USE on an ADD/KEEP_EXISTING APPLY_MARKER and rejects it on REFRESH/REPLACE, which rebuild the grant in place", () => {
    const markerWith = (id: string, policy: string, markerId: string) =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: id,
          kind: "APPLY_MARKER",
          payload: {
            markerId,
            stack: { policy, max: null },
            duration: {
              dispellable: true,
              linkedEffectGroupId: `GROUP_${id}`,
              linkedEffectGroupScope: "SKILL_USE",
            },
          },
        },
        "effectAction",
      );
    const markers = [
      markerWith("ACT_MARKER_ADD", "ADD", "MARKER_A"),
      markerWith("ACT_MARKER_KEEP", "KEEP_EXISTING", "MARKER_B"),
      markerWith("ACT_MARKER_REFRESH", "REFRESH", "MARKER_C"),
      markerWith("ACT_MARKER_REPLACE", "REPLACE", "MARKER_D"),
    ];

    const defs = baseDefinitions();
    try {
      buildCatalogIndex({
        ...defs,
        skills: [
          ...defs.skills,
          ...markers.map((marker, index) =>
            asSkill(`SKL_AS${index + 2}`, marker.effectActionDefinitionId),
          ),
        ],
        units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2", "SKL_AS3"] })],
        effectActions: [...defs.effectActions, ...markers],
      });
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(
        err.violations
          .filter((v) => v.rule === "UNSUPPORTED_SKILL_USE_LINKED_GROUP_SCOPE")
          .map((v) => v.targetId),
      ).toEqual(["ACT_MARKER_REFRESH", "ACT_MARKER_REPLACE"]);
    }
  });

  it("UT-R-EFF-09-047 [R-EFF-09, R-EFF-10]: rejects linkedEffectGroupScope SKILL_USE_ANY_HOLDER on a REFRESH/REPLACE APPLY_MARKER, like SKILL_USE", () => {
    const markerWith = (id: string, policy: string) =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: id,
          kind: "APPLY_MARKER",
          payload: {
            markerId: `MARKER_${id}`,
            stack: { policy, max: null },
            duration: {
              dispellable: true,
              linkedEffectGroupId: `GROUP_${id}`,
              linkedEffectGroupScope: "SKILL_USE_ANY_HOLDER",
            },
          },
        },
        "effectAction",
      );
    const defs = baseDefinitions();
    try {
      buildCatalogIndex({
        ...defs,
        effectActions: [
          ...defs.effectActions,
          markerWith("ACT_MARKER_ADD", "ADD"),
          markerWith("ACT_MARKER_REFRESH", "REFRESH"),
          markerWith("ACT_MARKER_REPLACE", "REPLACE"),
        ],
      });
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(
        err.violations
          .filter((v) => v.rule === "UNSUPPORTED_SKILL_USE_LINKED_GROUP_SCOPE")
          .map((v) => v.targetId),
      ).toEqual(["ACT_MARKER_REFRESH", "ACT_MARKER_REPLACE"]);
    }
  });

  it("UT-R-EFF-09-048 [R-EFF-09]: accepts one SKILL_USE_ANY_HOLDER PARENT on a single unit per skill use, and rejects a skill that can grant it more than once in one use", () => {
    const groupMember = (id: string, role: "PARENT" | "CHILD"): EffectActionDefinition =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: id,
          kind: "APPLY_STAT_MOD",
          payload: {
            stat: "ATTACK",
            valueType: "FIXED",
            formula: { kind: "CONSTANT", value: 20 },
            stacking: { mode: "STACKABLE" },
            duration: {
              dispellable: true,
              linkedEffectGroupId: "GROUP_GUARD",
              linkedEffectGroupRole: role,
              linkedEffectGroupScope: "SKILL_USE_ANY_HOLDER",
            },
          },
        },
        "effectAction",
      );
    const actionOn = (
      target: TargetReferenceInput,
      effectActionDefinitionId: string,
    ): EffectStepDefinitionInput => ({
      kind: "ACTION",
      target,
      actions: [{ effectActionDefinitionId }],
    });
    const self = { kind: "SELF" } as const;
    const allies = { kind: "BINDING", targetBindingId: "TGT_ALLIES" } as const;
    const skillWith = (steps: readonly EffectStepDefinitionInput[]): SkillDefinition =>
      createSkillDefinition({
        skillDefinitionId: "SKL_AS2",
        skillType: "AS",
        cost: { resource: "AP", amount: 1 },
        resolution: {
          kind: "IMMEDIATE",
          targetBindings: [
            {
              targetBindingId: "TGT_ALLIES",
              selector: { kind: "SELECT", side: "ALLY", count: "ALL" },
            },
          ],
          steps,
        },
        cooldown: { unit: "ACTION", count: 1 },
        traits: {},
        metadata: { displayName: "AS" },
      });
    const defs = baseDefinitions();
    const buildWith = (steps: readonly EffectStepDefinitionInput[]) => () =>
      buildCatalogIndex({
        ...defs,
        units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
        skills: [...defs.skills, skillWith(steps)],
        effectActions: [
          ...defs.effectActions,
          groupMember("ACT_GUARD_SHIELD", "PARENT"),
          groupMember("ACT_GUARD_LINK", "CHILD"),
        ],
      });
    const violationsOf = (steps: readonly EffectStepDefinitionInput[]) => {
      try {
        buildWith(steps)();
        return [];
      } catch (error) {
        return (error as CatalogIntegrityError).violations.filter(
          (v) => v.rule === "AMBIGUOUS_SKILL_USE_ANY_HOLDER_PARENT",
        );
      }
    };
    const parentOnSelf = actionOn(self, "ACT_GUARD_SHIELD");
    const childOnAllies = actionOn(allies, "ACT_GUARD_LINK");

    expect(buildWith([parentOnSelf, childOnAllies])).not.toThrow();
    expect(violationsOf([parentOnSelf, childOnAllies, parentOnSelf])).toHaveLength(1);
    expect(violationsOf([actionOn(allies, "ACT_GUARD_SHIELD"), childOnAllies])).toHaveLength(1);
    expect(
      violationsOf([{ kind: "REPEAT", count: 2, steps: [parentOnSelf] }, childOnAllies]),
    ).toHaveLength(1);
    expect(violationsOf([parentOnSelf, childOnAllies])).toEqual([]);
    expect(violationsOf([parentOnSelf, parentOnSelf])[0]?.targetId).toBe("SKL_AS2");
  });

  it("UT-R-EFF-09-049 [R-EFF-09, R-DMG-05, R-FUP-01, R-SUB-02]: rejects a SKILL_USE_ANY_HOLDER PARENT granted per hit through hitConfirmedEffects, follow-up onHitEffects or a subunit debuff, and accepts a CHILD there", () => {
    const groupMember = (id: string, role: "PARENT" | "CHILD"): EffectActionDefinition =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: id,
          kind: "APPLY_STAT_MOD",
          payload: {
            stat: "ATTACK",
            valueType: "FIXED",
            formula: { kind: "CONSTANT", value: 20 },
            stacking: { mode: "STACKABLE" },
            duration: {
              dispellable: true,
              linkedEffectGroupId: `GROUP_${id}`,
              linkedEffectGroupRole: role,
              linkedEffectGroupScope: "SKILL_USE_ANY_HOLDER",
            },
          },
        },
        "effectAction",
      );
    const damageGranting = (id: string, referencedId: string): EffectActionDefinition =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: id,
          kind: "DAMAGE",
          payload: {
            damageType: "PHYSICAL",
            formula: { kind: "SKILL_POWER", power: 1 },
            hitConfirmedEffects: [{ effectActionDefinitionId: referencedId }],
          },
        },
        "effectAction",
      );
    const followUpGranting = (id: string, referencedId: string): EffectActionDefinition =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: id,
          kind: "APPLY_FOLLOW_UP_ATTACK",
          payload: {
            damage: { damageType: "PHYSICAL", formula: { kind: "SKILL_POWER", power: 1 } },
            onHitEffects: [{ effectActionDefinitionId: referencedId }],
            duration: {
              dispellable: true,
              linkedEffectGroupId: null,
              consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 },
            },
          },
        },
        "effectAction",
      );
    const defs = baseDefinitions();
    const added = [
      groupMember("ACT_HIT_PARENT", "PARENT"),
      groupMember("ACT_HIT_CHILD", "CHILD"),
      groupMember("ACT_FUP_PARENT", "PARENT"),
      damageGranting("ACT_DAMAGE_PARENT", "ACT_HIT_PARENT"),
      damageGranting("ACT_DAMAGE_CHILD", "ACT_HIT_CHILD"),
      followUpGranting("ACT_FUP_GRANTING_PARENT", "ACT_FUP_PARENT"),
      groupMember("ACT_SUBUNIT_DEBUFF_PARENT", "PARENT"),
      subunitAction("ACT_SUBUNIT_GRANTING_PARENT", { debuffId: "ACT_SUBUNIT_DEBUFF_PARENT" }),
    ];
    try {
      buildCatalogIndex({ ...defs, effectActions: [...defs.effectActions, ...added] });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(CatalogIntegrityError);
      const err = error as CatalogIntegrityError;
      expect(
        err.violations
          .filter((v) => v.rule === "AMBIGUOUS_SKILL_USE_ANY_HOLDER_PARENT")
          .map((v) => v.targetId),
      ).toEqual(["ACT_DAMAGE_PARENT", "ACT_FUP_GRANTING_PARENT", "ACT_SUBUNIT_GRANTING_PARENT"]);
    }
  });

  it("UT-R-EFF-10-057 [R-EFF-10]: rejects a markerId granted both by ADD and by REFRESH/REPLACE, since ADD keeps several grants that REFRESH/REPLACE cannot address", () => {
    const markerWith = (id: string, policy: string) =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: id,
          kind: "APPLY_MARKER",
          payload: {
            markerId: "MARKER_MIXED",
            stack: { policy, max: null },
            duration: { dispellable: true, linkedEffectGroupId: null },
          },
        },
        "effectAction",
      );
    const markers = [
      markerWith("ACT_MIXED_ADD", "ADD"),
      markerWith("ACT_MIXED_KEEP", "KEEP_EXISTING"),
      markerWith("ACT_MIXED_REPLACE", "REPLACE"),
    ];

    const defs = baseDefinitions();
    try {
      buildCatalogIndex({
        ...defs,
        effectActions: [...defs.effectActions, ...markers],
      });
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(
        err.violations.filter((v) => v.rule === "MIXED_MARKER_STACK_POLICY").map((v) => v.targetId),
      ).toEqual(["ACT_MIXED_REPLACE"]);
    }
  });

  it("UT-R-EFF-10-044 (R-EFF-10 APPLY_SHIELD拡張、Issue #660): accepts duration.removeOnSourceDefeated on APPLY_SHIELD", () => {
    const shieldWithSourceDefeatRemoval = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_SHIELD_SOURCE_DEFEAT",
        kind: "APPLY_SHIELD",
        payload: {
          formula: { kind: "CONSTANT", value: 100 },
          duration: {
            dispellable: false,
            linkedEffectGroupId: null,
            timeLimit: { unit: "BATTLE", count: 1 },
            removeOnSourceDefeated: true,
          },
        },
      },
      "effectAction",
    );

    const defs = baseDefinitions();
    const index = buildCatalogIndex({
      ...defs,
      skills: [...defs.skills, asSkill("SKL_AS2", "ACT_SHIELD_SOURCE_DEFEAT")],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
      effectActions: [...defs.effectActions, shieldWithSourceDefeatRemoval],
    });

    expect(index.effectActions.get("ACT_SHIELD_SOURCE_DEFEAT" as never)).toBeDefined();
  });

  /**
   * Issue #227: `TargetReference`の走査は従来ACTIONの
   * `step.target`だけを見ており、`condition`（`TARGET_SET_COUNT`等）に埋め込まれた
   * `TargetReference`を見ていなかった。この2つのテストは、その走査が`condition`側
   * まで及ぶことを確認する。
   */
  function conditionTargetRefSkill(
    conditionTarget: TargetReferenceInput,
    withPrecedingAction = false,
  ): SkillDefinition {
    const conditionStep = {
      kind: "ACTION",
      stepCondition: { kind: "TARGET_SET_COUNT", target: conditionTarget, op: "GTE", value: 1 },
      target: { kind: "SELF" },
      actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
    } as const;
    return createSkillDefinition({
      skillDefinitionId: "SKL_AS1",
      skillType: "AS",
      cost: { resource: "AP", amount: 1 },
      resolution: {
        kind: "IMMEDIATE",
        steps: withPrecedingAction
          ? [
              {
                kind: "ACTION",
                target: { kind: "SELF" },
                actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
              },
              conditionStep,
            ]
          : [conditionStep],
      },
      cooldown: { unit: "ACTION", count: 1 },
      traits: {},
      metadata: { displayName: "Set-condition TargetReference AS" },
    });
  }

  it("UT-CAT-IDX-058（Issue #227）: rejects a TARGET_SET_COUNT condition referencing LAST_ACTION_TARGETS with no preceding EffectAction result (MISSING_PRECEDING_RESULT)", () => {
    const defs = baseDefinitions();
    expect(() =>
      buildCatalogIndex({
        ...defs,
        skills: [
          conditionTargetRefSkill({ kind: "LAST_ACTION_TARGETS" }, false),
          exSkill("SKL_EX1", 7),
        ],
      }),
    ).toThrowError(/MISSING_PRECEDING_RESULT/);

    expect(() =>
      buildCatalogIndex({
        ...defs,
        skills: [
          conditionTargetRefSkill({ kind: "LAST_ACTION_TARGETS" }, true),
          exSkill("SKL_EX1", 7),
        ],
      }),
    ).not.toThrow();
  });

  // UT-CAT-IDX-059/060/061（Issue #227）はACTION自身のconditionツリーへ
  // TARGET_SET_COUNTとTARGET_STATE/TARGET_HAS_MARKERを混在させる構成の
  // 拒否を検証していたが、Issue #230でACTIONの`condition`は`stepCondition`/
  // `targetCondition`という独立したスキーマフィールドへ分離され、この種の
  // 混在は型・Catalogスキーマの両方で構築不可能になった（`assertKnownKeys`が
  // ACTIONの`condition`キー自体を拒否する）。同等のscope制約は
  // `effect-sequence.test.ts`（`createEffectStepDefinition`のACTIONケース）が
  // 検証する。BRANCH自身のconditionは今も単一フィールドのままのため、
  // BRANCHについての同種の混在拒否はUT-CAT-IDX-062が引き続き検証する。

  it("UT-CAT-IDX-062（Issue #227）: rejects the same mix inside a BRANCH's own condition, which also evaluates with no per-target context at runtime", () => {
    const defs = baseDefinitions();
    const branchMixedSkill = createSkillDefinition({
      skillDefinitionId: "SKL_AS1",
      skillType: "AS",
      cost: { resource: "AP", amount: 1 },
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          {
            targetBindingId: "TGT_OTHER",
            selector: {
              kind: "SELECT",
              side: "ALLY",
              count: "ALL",
              filters: [],
              order: ["DEFAULT"],
              includeDefeated: false,
            },
          },
        ],
        steps: [
          {
            kind: "BRANCH",
            condition: {
              kind: "AND",
              conditions: [
                {
                  kind: "TARGET_STATE",
                  target: { kind: "SELF" },
                  field: "IS_ALIVE",
                  op: "EQ",
                  value: true,
                },
                {
                  kind: "TARGET_SET_COUNT",
                  target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
                  op: "GTE",
                  value: 1,
                },
              ],
            },
            thenSteps: [
              {
                kind: "ACTION",
                target: { kind: "SELF" },
                actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
              },
            ],
            elseSteps: [],
          },
        ],
      },
      cooldown: { unit: "ACTION", count: 1 },
      traits: {},
      metadata: { displayName: "Branch-condition mixed AS" },
    });

    expect(() =>
      buildCatalogIndex({
        ...defs,
        skills: [branchMixedSkill, exSkill("SKL_EX1", 7)],
      }),
    ).toThrowError(/MIXED_STEP_TARGET_SET_CONDITION/);
  });

  it("UT-CAT-IDX-114 (Issue #649): rejects a BRANCH condition mixing TARGET_EFFECT_COUNT with TARGET_SET_COUNT, the same as TARGET_HAS_EFFECT", () => {
    const defs = baseDefinitions();
    const branchMixedSkill = createSkillDefinition({
      skillDefinitionId: "SKL_AS1",
      skillType: "AS",
      cost: { resource: "AP", amount: 1 },
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          {
            targetBindingId: "TGT_OTHER",
            selector: {
              kind: "SELECT",
              side: "ALLY",
              count: "ALL",
              filters: [],
              order: ["DEFAULT"],
              includeDefeated: false,
            },
          },
        ],
        steps: [
          {
            kind: "BRANCH",
            condition: {
              kind: "AND",
              conditions: [
                {
                  kind: "TARGET_EFFECT_COUNT",
                  target: { kind: "SELF" },
                  categories: ["BUFF"],
                  op: "GTE",
                  value: 1,
                },
                {
                  kind: "TARGET_SET_COUNT",
                  target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
                  op: "GTE",
                  value: 1,
                },
              ],
            },
            thenSteps: [
              {
                kind: "ACTION",
                target: { kind: "SELF" },
                actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
              },
            ],
            elseSteps: [],
          },
        ],
      },
      cooldown: { unit: "ACTION", count: 1 },
      traits: {},
      metadata: { displayName: "Branch-condition mixed AS (TARGET_EFFECT_COUNT)" },
    });

    expect(() =>
      buildCatalogIndex({
        ...defs,
        skills: [branchMixedSkill, exSkill("SKL_EX1", 7)],
      }),
    ).toThrowError(/MIXED_STEP_TARGET_SET_CONDITION/);
  });

  it("UT-CAT-IDX-115 (Issue #649): rejects a dangling TARGET_EFFECT_COUNT.effectActionDefinitionIds inside a BRANCH condition", () => {
    const defs = baseDefinitions();
    const skill = createSkillDefinition({
      skillDefinitionId: "SKL_AS1",
      skillType: "AS",
      cost: { resource: "AP", amount: 1 },
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [],
        steps: [
          {
            kind: "BRANCH",
            condition: {
              kind: "TARGET_EFFECT_COUNT",
              target: { kind: "SELF" },
              categories: ["BUFF"],
              effectActionDefinitionIds: ["ACT_MISSING"],
              op: "GTE",
              value: 1,
            },
            thenSteps: [
              {
                kind: "ACTION",
                target: { kind: "SELF" },
                actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
              },
            ],
            elseSteps: [],
          },
        ],
      },
      cooldown: { unit: "ACTION", count: 1 },
      traits: {},
      metadata: { displayName: "Dangling TARGET_EFFECT_COUNT reference AS" },
    });

    try {
      buildCatalogIndex({ ...defs, skills: [skill, exSkill("SKL_EX1", 7)] });
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations.some((v) => v.rule === "DANGLING_REFERENCE")).toBe(true);
    }
  });

  it("UT-CAT-IDX-116 (Issue #649): rejects TARGET_EFFECT_COUNT.grantedBy outside a trigger condition, where no evaluating unit exists", () => {
    const defs = baseDefinitions();
    const skill = createSkillDefinition({
      skillDefinitionId: "SKL_AS2",
      skillType: "AS",
      cost: { resource: "AP", amount: 1 },
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          {
            targetBindingId: "TGT_PRIMARY",
            selector: { kind: "SELECT", side: "ENEMY", count: 1, order: ["DEFAULT"] },
          },
        ],
        steps: [
          {
            kind: "ACTION",
            target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
            targetCondition: {
              kind: "TARGET_EFFECT_COUNT",
              target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
              categories: ["DEBUFF"],
              grantedBy: "SELF",
              op: "GTE",
              value: 1,
            },
            actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
          },
        ],
      },
      cooldown: { unit: "ACTION", count: 1 },
      traits: {},
      metadata: { displayName: "AS" },
    });
    const withMisscopedGrantedBy: CatalogDefinitions = {
      ...defs,
      skills: [...defs.skills, skill],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
    };

    try {
      buildCatalogIndex(withMisscopedGrantedBy);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations.some((v) => v.rule === "GRANTED_BY_OUTSIDE_TRIGGER")).toBe(true);
    }
  });

  describe("BRANCH_TARGET_STATE_UNBOUNDED_REFERENCE（Issue #230）: BRANCHのcondition内のTARGET_STATE/TARGET_HAS_MARKERは高々1体に解決される参照だけを許可する", () => {
    function branchConditionSkill(
      condition: ConditionDefinitionInput,
      multiBindingSelector?: TargetSelectorDefinitionInput,
    ): SkillDefinition {
      return createSkillDefinition({
        skillDefinitionId: "SKL_AS1",
        skillType: "AS",
        cost: { resource: "AP", amount: 1 },
        resolution: {
          kind: "IMMEDIATE",
          targetBindings:
            multiBindingSelector !== undefined
              ? [{ targetBindingId: "TGT_OTHER", selector: multiBindingSelector }]
              : [],
          steps: [
            {
              kind: "BRANCH",
              condition,
              thenSteps: [
                {
                  kind: "ACTION",
                  target: { kind: "SELF" },
                  actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
                },
              ],
              elseSteps: [],
            },
          ],
        },
        cooldown: { unit: "ACTION", count: 1 },
        traits: {},
        metadata: { displayName: "Branch target-state scope AS" },
      });
    }

    it("UT-CAT-IDX-064: rejects a BRANCH condition whose TARGET_STATE references TRIGGER_TARGET (not guaranteed to resolve to at most one unit)", () => {
      const defs = baseDefinitions();
      const skill = branchConditionSkill({
        kind: "TARGET_STATE",
        target: { kind: "TRIGGER_TARGET" },
        field: "IS_ALIVE",
        op: "EQ",
        value: true,
      });
      expect(() =>
        buildCatalogIndex({ ...defs, skills: [skill, exSkill("SKL_EX1", 7)] }),
      ).toThrowError(/BRANCH_TARGET_STATE_UNBOUNDED_REFERENCE/);
    });

    it("UT-CAT-IDX-065: rejects a BRANCH condition whose TARGET_HAS_MARKER references a BINDING whose selector.count is not 1 (ALL or a number > 1)", () => {
      const defs = baseDefinitions();
      const allSkill = branchConditionSkill(
        {
          kind: "TARGET_HAS_MARKER",
          target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
          markerId: "MARKER_X",
        },
        { kind: "SELECT", side: "ENEMY", count: "ALL", order: ["DEFAULT"] },
      );
      expect(() =>
        buildCatalogIndex({ ...defs, skills: [allSkill, exSkill("SKL_EX1", 7)] }),
      ).toThrowError(/BRANCH_TARGET_STATE_UNBOUNDED_REFERENCE/);

      const twoSkill = branchConditionSkill(
        {
          kind: "TARGET_HAS_MARKER",
          target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
          markerId: "MARKER_X",
        },
        { kind: "SELECT", side: "ENEMY", count: 2, order: ["DEFAULT"] },
      );
      expect(() =>
        buildCatalogIndex({ ...defs, skills: [twoSkill, exSkill("SKL_EX1", 7)] }),
      ).toThrowError(/BRANCH_TARGET_STATE_UNBOUNDED_REFERENCE/);
    });

    it("UT-CAT-IDX-157 [R-TEX-03]: rejects a BRANCH condition that tests IS_ALIVE for false (EQ false, NEQ true, or a negated IS_ALIVE EQ true), which never holds in a tactical exercise while the break is pending", () => {
      const defs = baseDefinitions();
      const isAlive = (op: "EQ" | "NEQ", value: boolean): ConditionDefinitionInput => ({
        kind: "TARGET_STATE",
        target: { kind: "SELF" },
        field: "IS_ALIVE",
        op,
        value,
      });
      for (const condition of [
        isAlive("EQ", false),
        isAlive("NEQ", true),
        { kind: "NOT", condition: isAlive("EQ", true) },
        { kind: "AND", conditions: [{ kind: "TRUE" }, isAlive("EQ", false)] },
      ] satisfies ConditionDefinitionInput[]) {
        expect(() =>
          buildCatalogIndex({
            ...defs,
            skills: [branchConditionSkill(condition), exSkill("SKL_EX1", 7)],
          }),
        ).toThrowError(/BRANCH_NEGATED_IS_ALIVE/);
      }
    });

    it("UT-CAT-IDX-158 [R-TEX-03]: accepts a BRANCH condition that tests IS_ALIVE for true or IS_DEFEATED for true, and a negated IS_ALIVE comparison other than EQ true / NEQ false", () => {
      const defs = baseDefinitions();
      for (const condition of [
        // NOT(GT false)は生存・戦闘不能のどちらでも真になり、撃破判定ではない。
        {
          kind: "NOT",
          condition: {
            kind: "TARGET_STATE",
            target: { kind: "SELF" },
            field: "IS_ALIVE",
            op: "GT",
            value: false,
          },
        },
        {
          kind: "TARGET_STATE",
          target: { kind: "SELF" },
          field: "IS_ALIVE",
          op: "EQ",
          value: true,
        },
        {
          kind: "NOT",
          condition: {
            kind: "TARGET_STATE",
            target: { kind: "SELF" },
            field: "IS_ALIVE",
            op: "EQ",
            value: false,
          },
        },
        {
          kind: "TARGET_STATE",
          target: { kind: "SELF" },
          field: "IS_DEFEATED",
          op: "EQ",
          value: true,
        },
      ] satisfies ConditionDefinitionInput[]) {
        expect(() =>
          buildCatalogIndex({
            ...defs,
            skills: [branchConditionSkill(condition), exSkill("SKL_EX1", 7)],
          }),
        ).not.toThrow();
      }
    });

    it("UT-CAT-IDX-066: rejects a BRANCH condition whose TARGET_STATE references a BINDING_DERIVED selector (area-filtered, unbounded 0..N)", () => {
      const defs = baseDefinitions();
      const skill = branchConditionSkill(
        {
          kind: "TARGET_STATE",
          target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
          field: "IS_ALIVE",
          op: "EQ",
          value: true,
        },
        {
          kind: "BINDING_DERIVED",
          base: { kind: "SELF" },
          area: { kind: "ADJACENT_ORTHOGONAL" },
        },
      );
      expect(() =>
        buildCatalogIndex({ ...defs, skills: [skill, exSkill("SKL_EX1", 7)] }),
      ).toThrowError(/BRANCH_TARGET_STATE_UNBOUNDED_REFERENCE/);
    });

    it("UT-CAT-IDX-067: accepts a BRANCH condition whose TARGET_STATE/TARGET_HAS_MARKER references SELF, TRIGGER_SOURCE, or a count:1 BINDING", () => {
      const defs = baseDefinitions();
      const selfSkill = branchConditionSkill({
        kind: "TARGET_STATE",
        target: { kind: "SELF" },
        field: "IS_ALIVE",
        op: "EQ",
        value: true,
      });
      expect(() =>
        buildCatalogIndex({ ...defs, skills: [selfSkill, exSkill("SKL_EX1", 7)] }),
      ).not.toThrow();

      const triggerSourceSkill = branchConditionSkill({
        kind: "TARGET_STATE",
        target: { kind: "TRIGGER_SOURCE" },
        field: "IS_ALIVE",
        op: "EQ",
        value: true,
      });
      expect(() =>
        buildCatalogIndex({
          ...defs,
          skills: [triggerSourceSkill, exSkill("SKL_EX1", 7)],
        }),
      ).not.toThrow();

      const bindingSkill = branchConditionSkill(
        {
          kind: "TARGET_HAS_MARKER",
          target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
          markerId: "MARKER_TEST",
        },
        { kind: "SELECT", side: "ENEMY", count: 1, order: ["DEFAULT"] },
      );
      expect(() =>
        buildCatalogIndex({
          ...defs,
          skills: [bindingSkill, exSkill("SKL_EX1", 7)],
          effectActions: [...defs.effectActions, markerAction("ACT_GRANT_MARKER")],
        }),
      ).not.toThrow();
    });

    it("UT-CAT-IDX-068: detects the same unbounded reference nested inside REPEAT > RANDOM_BRANCH > BRANCH", () => {
      const defs = baseDefinitions();
      const unboundedCondition: ConditionDefinitionInput = {
        kind: "TARGET_STATE",
        target: { kind: "TRIGGER_TARGET" },
        field: "IS_ALIVE",
        op: "EQ",
        value: true,
      };
      const withNestedBranch = createSkillDefinition({
        skillDefinitionId: "SKL_AS1",
        skillType: "AS",
        cost: { resource: "AP", amount: 1 },
        resolution: {
          kind: "IMMEDIATE",
          targetBindings: [],
          steps: [
            {
              kind: "REPEAT",
              count: 1,
              steps: [
                {
                  kind: "RANDOM_BRANCH",
                  mode: "INDEPENDENT",
                  branches: [
                    {
                      probability: 1,
                      steps: [
                        {
                          kind: "BRANCH",
                          condition: unboundedCondition,
                          thenSteps: [],
                          elseSteps: [],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
        cooldown: { unit: "ACTION", count: 1 },
        traits: {},
        metadata: { displayName: "Nested branch target-state scope AS" },
      });
      expect(() =>
        buildCatalogIndex({
          ...defs,
          skills: [withNestedBranch, exSkill("SKL_EX1", 7)],
        }),
      ).toThrowError(/BRANCH_TARGET_STATE_UNBOUNDED_REFERENCE/);
    });

    it("UT-CAT-IDX-069: rejects a BRANCH condition referencing a BINDING whose primary selector is count:1 but whose fallback can resolve to more than one unit", () => {
      const defs = baseDefinitions();
      const skill = branchConditionSkill(
        {
          kind: "TARGET_STATE",
          target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
          field: "IS_ALIVE",
          op: "EQ",
          value: true,
        },
        {
          kind: "SELECT",
          side: "ENEMY",
          count: 1,
          order: ["DEFAULT"],
          fallback: { kind: "SELECT", side: "ENEMY", count: "ALL", order: ["DEFAULT"] },
        },
      );
      expect(() =>
        buildCatalogIndex({ ...defs, skills: [skill, exSkill("SKL_EX1", 7)] }),
      ).toThrowError(/BRANCH_TARGET_STATE_UNBOUNDED_REFERENCE/);
    });

    /**
     * Issue #248: AS/EXの`activationCondition`は
     * `evaluateActivationCondition`（`lifecycle/activation-condition-evaluator.ts`）が
     * 解決済みbindingを`TargetSetResolver`として渡して評価するため、BRANCHと
     * まったく同じ「高々1体」制約が実行時に効く。Catalogロード側にこの制約が
     * 無いと、`count: "ALL"`のbindingを参照する定義が正常にロードされたまま
     * 行動選択中に`DomainValidationError`で落ちる。
     */
    function activationConditionSkill(
      condition: ConditionDefinitionInput,
      selector: TargetSelectorDefinitionInput,
      skillType: "AS" | "EX" | "PS" = "AS",
    ): SkillDefinition {
      return createSkillDefinition({
        skillDefinitionId:
          skillType === "EX" ? "SKL_EX1" : skillType === "PS" ? "SKL_PS1" : "SKL_AS1",
        skillType,
        cost: {
          resource: skillType === "EX" ? "EX_GAUGE" : skillType === "PS" ? "PP" : "AP",
          amount: 1,
        },
        activationCondition: condition,
        ...(skillType === "PS"
          ? {
              triggers: [
                {
                  eventType: "DamageApplied",
                  category: "FACT",
                  sourceSelector: "ENEMY",
                  targetSelector: "SELF",
                },
              ],
            }
          : {}),
        resolution: {
          kind: "IMMEDIATE",
          targetBindings: [{ targetBindingId: "TGT_OTHER", selector }],
          attacks: [attackOn("TGT_OTHER", selector)],
          steps: [
            {
              kind: "ACTION",
              target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
              actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1", attackKey: "MAIN" }],
            },
          ],
        },
        cooldown: { unit: "ACTION", count: 1 },
        traits: {},
        metadata: { displayName: "Activation condition scope AS" },
      });
    }

    it("UT-CAT-IDX-092 [R-EFF-02] (Issue #248): rejects an AS activationCondition whose TARGET_HAS_EFFECT references a BINDING that can resolve to more than one unit", () => {
      const defs = baseDefinitions();
      const skill = activationConditionSkill(
        {
          kind: "TARGET_HAS_EFFECT",
          target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
          categories: ["DEBUFF"],
        },
        { kind: "SELECT", side: "ENEMY", count: "ALL", order: ["DEFAULT"] },
      );
      expect(() =>
        buildCatalogIndex({
          ...defs,
          skills: [skill, exSkill("SKL_EX1", 7)],
        }),
      ).toThrowError(/ACTIVATION_CONDITION_UNBOUNDED_REFERENCE/);
    });

    it("UT-CAT-IDX-093 [R-EFF-02] (Issue #248): applies the same rule to TARGET_STATE/TARGET_HAS_MARKER, which share the AS/EX activationCondition evaluation path", () => {
      const defs = baseDefinitions();
      const multiSelector: TargetSelectorDefinitionInput = {
        kind: "SELECT",
        side: "ENEMY",
        count: "ALL",
        order: ["DEFAULT"],
      };
      for (const condition of [
        {
          kind: "TARGET_STATE",
          target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
          field: "IS_ALIVE",
          op: "EQ",
          value: true,
        },
        {
          kind: "TARGET_HAS_MARKER",
          target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
          markerId: "MARKER_TEST",
        },
      ] satisfies ConditionDefinitionInput[]) {
        expect(() =>
          buildCatalogIndex({
            ...defs,
            skills: [activationConditionSkill(condition, multiSelector), exSkill("SKL_EX1", 7)],
          }),
        ).toThrowError(/ACTIVATION_CONDITION_UNBOUNDED_REFERENCE/);
      }
    });

    it("UT-CAT-IDX-094 [R-EFF-02] (Issue #248): accepts a count:1 BINDING on an AS activationCondition", () => {
      const defs = baseDefinitions();
      expect(() =>
        buildCatalogIndex({
          ...defs,
          skills: [
            activationConditionSkill(
              {
                kind: "TARGET_HAS_EFFECT",
                target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
                categories: ["DEBUFF"],
              },
              { kind: "SELECT", side: "ENEMY", count: 1, order: ["DEFAULT"] },
            ),
            exSkill("SKL_EX1", 7),
          ],
        }),
      ).not.toThrow();
    });

    it("UT-CAT-IDX-095 [R-EFF-02] (Issue #248): rejects an AS/EX activationCondition referencing a TargetReference kind that evaluateActivationCondition cannot resolve (only SELF/BINDING exist at action-selection time)", () => {
      const defs = baseDefinitions();
      const singleSelector: TargetSelectorDefinitionInput = {
        kind: "SELECT",
        side: "ENEMY",
        count: 1,
        order: ["DEFAULT"],
      };
      // `TRIGGER_SOURCE`は常に1体なのでcardinalityだけを見る検証は通過してしまうが、
      // 行動選択時にはトリガーイベントが存在しないため実行時に必ず落ちる。
      for (const referenceKind of ["TRIGGER_SOURCE", "TRIGGER_TARGET"] as const) {
        expect(() =>
          buildCatalogIndex({
            ...defs,
            skills: [
              activationConditionSkill(
                {
                  kind: "TARGET_HAS_EFFECT",
                  target: { kind: referenceKind },
                  categories: ["DEBUFF"],
                },
                singleSelector,
              ),
              exSkill("SKL_EX1", 7),
            ],
          }),
        ).toThrowError(/ACTIVATION_CONDITION_UNSUPPORTED_REFERENCE/);
      }
    });

    it("UT-CAT-IDX-096 [R-EFF-02] (Issue #248): rejects a PS activationCondition referencing a BINDING, which evaluateTriggerCondition cannot resolve, while still accepting its own trigger-context kinds", () => {
      const defs = baseDefinitions();
      const psSkill = (target: TargetReferenceInput, selector: TargetSelectorDefinitionInput) =>
        activationConditionSkill(
          { kind: "TARGET_HAS_EFFECT", target, categories: ["DEBUFF"] },
          selector,
          "PS",
        );
      const anySelector: TargetSelectorDefinitionInput = {
        kind: "SELECT",
        side: "ENEMY",
        count: 1,
        order: ["DEFAULT"],
      };

      expect(() =>
        buildCatalogIndex({
          ...defs,
          skills: [
            psSkill({ kind: "BINDING", targetBindingId: "TGT_OTHER" }, anySelector),
            asSkill("SKL_AS1", "ACT_DAMAGE_1"),
            exSkill("SKL_EX1", 7),
          ],
        }),
      ).toThrowError(/ACTIVATION_CONDITION_UNSUPPORTED_REFERENCE/);

      // PSは解決済みid集合へ存在量化するため、TRIGGER_TARGETが複数対象でも受理する。
      for (const target of [
        { kind: "SELF" },
        { kind: "TRIGGER_SOURCE" },
        { kind: "TRIGGER_TARGET" },
      ] satisfies TargetReferenceInput[]) {
        expect(() =>
          buildCatalogIndex({
            ...defs,
            skills: [
              psSkill(target, anySelector),
              asSkill("SKL_AS1", "ACT_DAMAGE_1"),
              exSkill("SKL_EX1", 7),
            ],
          }),
        ).not.toThrow();
      }
    });

    /**
     * R-ACT-02: AS/EXの`activationCondition`は行動選択時にEffectStep評価器で評価される。
     * 評価器が扱えないkindはロードを通すと行動選択で例外になるため、ロード時点で拒否する。
     */
    const singleEnemySelector: TargetSelectorDefinitionInput = {
      kind: "SELECT",
      side: "ENEMY",
      count: 1,
      order: ["DEFAULT"],
    };
    const aliveAllies: ConditionDefinitionInput = {
      kind: "ALIVE_UNIT_COUNT",
      side: "ALLY",
      op: "GTE",
      value: 5,
    };

    it("UT-CAT-IDX-141 [R-ACT-02] (Issue #868): rejects an AS/EX activationCondition that declares a condition kind the action-selection evaluator cannot evaluate", () => {
      const defs = baseDefinitions();
      const unevaluable: ConditionDefinitionInput[] = [
        aliveAllies,
        { kind: "TURN_NUMBER", op: "GTE", value: 2 },
        { kind: "SELF_MEMORY_EQUIPPED", memoryDefinitionId: "MEM_TEST" },
        { kind: "RESOLUTION_PHASE", phase: "BATTLE_START" },
        { kind: "LAST_RESULT", field: "damageDealt", op: "GT", value: 0 },
        { kind: "EVENT_PAYLOAD", field: "calculatedDamage", op: "GT", value: 0 },
      ];
      for (const skillType of ["AS", "EX"] as const) {
        for (const condition of unevaluable) {
          const skill = activationConditionSkill(condition, singleEnemySelector, skillType);
          const others =
            skillType === "AS" ? [exSkill("SKL_EX1", 7)] : [asSkill("SKL_AS1", "ACT_DAMAGE_1")];
          expect(() => buildCatalogIndex({ ...defs, skills: [skill, ...others] })).toThrowError(
            /ACTIVATION_CONDITION_UNEVALUABLE_KIND[\s\S]*TARGET_SET_COUNT/,
          );
        }
      }
    });

    it("UT-CAT-IDX-142 [R-ACT-02] (Issue #868): rejects the unevaluable kind nested inside AND/OR/NOT of an AS activationCondition", () => {
      const defs = baseDefinitions();
      const selfAlive: ConditionDefinitionInput = {
        kind: "TARGET_STATE",
        target: { kind: "SELF" },
        field: "IS_ALIVE",
        op: "EQ",
        value: true,
      };
      for (const condition of [
        { kind: "AND", conditions: [selfAlive, aliveAllies] },
        { kind: "OR", conditions: [selfAlive, aliveAllies] },
        { kind: "NOT", condition: aliveAllies },
        { kind: "AND", conditions: [selfAlive, { kind: "NOT", condition: aliveAllies }] },
      ] satisfies ConditionDefinitionInput[]) {
        expect(() =>
          buildCatalogIndex({
            ...defs,
            skills: [
              activationConditionSkill(condition, singleEnemySelector),
              exSkill("SKL_EX1", 7),
            ],
          }),
        ).toThrowError(/ACTIVATION_CONDITION_UNEVALUABLE_KIND/);
      }
    });

    it("UT-CAT-IDX-143 [R-ACT-02] (Issue #868): keeps accepting ALIVE_UNIT_COUNT on a PS activationCondition and TARGET_SET_COUNT on an AS activationCondition", () => {
      const defs = baseDefinitions();
      expect(() =>
        buildCatalogIndex({
          ...defs,
          skills: [
            activationConditionSkill(aliveAllies, singleEnemySelector, "PS"),
            asSkill("SKL_AS1", "ACT_DAMAGE_1"),
            exSkill("SKL_EX1", 7),
          ],
        }),
      ).not.toThrow();
      expect(() =>
        buildCatalogIndex({
          ...defs,
          skills: [
            activationConditionSkill(
              {
                kind: "NOT",
                condition: {
                  kind: "TARGET_SET_COUNT",
                  target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
                  op: "GTE",
                  value: 1,
                },
              },
              { kind: "SELECT", side: "ENEMY", count: "ALL", order: ["DEFAULT"] },
            ),
            exSkill("SKL_EX1", 7),
          ],
        }),
      ).not.toThrow();
    });

    it("UT-CAT-IDX-144 [R-TGT-11, R-ACT-02]: rejects an activationCondition that references a RANDOM binding — action selection resolves it without drawing, so the condition would judge different units than the skill hits", () => {
      const defs = baseDefinitions();
      const randomEnemy: TargetSelectorDefinitionInput = {
        kind: "SELECT",
        side: "ENEMY",
        count: 1,
        order: ["RANDOM"],
      };
      const countOfRandom: ConditionDefinitionInput = {
        kind: "TARGET_SET_COUNT",
        target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
        op: "GTE",
        value: 1,
      };
      expect(() =>
        buildCatalogIndex({
          ...defs,
          skills: [activationConditionSkill(countOfRandom, randomEnemy), exSkill("SKL_EX1", 7)],
        }),
      ).toThrowError(/ACTIVATION_CONDITION_RANDOM_BINDING/);
      // fallback側の抽選も同じ束縛の結果になる。
      expect(() =>
        buildCatalogIndex({
          ...defs,
          skills: [
            activationConditionSkill(countOfRandom, {
              kind: "SELECT",
              side: "ENEMY",
              count: 1,
              order: ["DEFAULT"],
              filters: [{ kind: "POSITION_ROW", row: "BACK" }],
              fallback: randomEnemy,
            }),
            exSkill("SKL_EX1", 7),
          ],
        }),
      ).toThrowError(/ACTIVATION_CONDITION_RANDOM_BINDING/);
      // 抽選しない束縛への参照と、抽選する束縛を参照しない条件は従来どおり受け付ける。
      expect(() =>
        buildCatalogIndex({
          ...defs,
          skills: [
            activationConditionSkill(countOfRandom, singleEnemySelector),
            exSkill("SKL_EX1", 7),
          ],
        }),
      ).not.toThrow();
      expect(() =>
        buildCatalogIndex({
          ...defs,
          skills: [activationConditionSkill({ kind: "TRUE" }, randomEnemy), exSkill("SKL_EX1", 7)],
        }),
      ).not.toThrow();
    });

    /** 抽選する束縛 `TGT_RANDOM` と、それに依存しうる2つ目の束縛 `TGT_OTHER` を持つAS。 */
    function randomDependentSkill(
      other: TargetSelectorDefinitionInput,
      options: {
        readonly optional?: boolean;
        readonly activationCondition?: ConditionDefinitionInput;
        readonly skillType?: "AS" | "PS";
      } = {},
    ): SkillDefinition {
      const skillType = options.skillType ?? "AS";
      return createSkillDefinition({
        skillDefinitionId: skillType === "PS" ? "SKL_PS1" : "SKL_AS1",
        skillType,
        cost: { resource: skillType === "PS" ? "PP" : "AP", amount: 1 },
        ...(options.activationCondition === undefined
          ? {}
          : { activationCondition: options.activationCondition }),
        ...(skillType === "PS"
          ? {
              triggers: [
                {
                  eventType: "DamageApplied",
                  category: "FACT",
                  sourceSelector: "ENEMY",
                  targetSelector: "SELF",
                },
              ],
            }
          : {}),
        resolution: {
          kind: "IMMEDIATE",
          targetBindings: [
            {
              targetBindingId: "TGT_RANDOM",
              selector: { kind: "SELECT", side: "ENEMY", count: 1, order: ["RANDOM"] },
            },
            {
              targetBindingId: "TGT_OTHER",
              selector: other,
              ...(options.optional === true ? { optional: true } : {}),
            },
          ],
          attacks: [attackOn("TGT_OTHER", other)],
          steps: [
            {
              kind: "ACTION",
              target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
              actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1", attackKey: "MAIN" }],
            },
          ],
        },
        cooldown: { unit: "ACTION", count: 1 },
        traits: {},
        metadata: { displayName: "Random dependent" },
      });
    }
    const aheadOfRandom: TargetSelectorDefinitionInput = {
      kind: "BINDING_DERIVED",
      side: "ENEMY",
      base: { kind: "BINDING", targetBindingId: "TGT_RANDOM" },
      area: { kind: "DIRECTLY_AHEAD_OF_BASE" },
    };
    const otherThanRandom: TargetSelectorDefinitionInput = {
      kind: "SELECT",
      side: "ENEMY",
      count: 1,
      order: ["DEFAULT"],
      filters: [
        {
          kind: "AND",
          conditions: [
            { kind: "POSITION_ROW", row: "FRONT" },
            {
              kind: "NOT",
              condition: {
                kind: "NOT",
                condition: {
                  kind: "EXCLUDE_RESOLVED_UNIT",
                  reference: { kind: "BINDING", targetBindingId: "TGT_RANDOM" },
                },
              },
            },
          ],
        },
      ],
    };

    it("UT-CAT-IDX-145 [R-TGT-11, R-TGT-10, R-ACT-02]: rejects a required AS/EX binding whose candidates depend on a RANDOM binding — action selection resolves it without drawing, so whether it has candidates can differ from the real resolution", () => {
      const defs = baseDefinitions();
      for (const other of [aheadOfRandom, otherThanRandom]) {
        expect(() =>
          buildCatalogIndex({
            ...defs,
            skills: [randomDependentSkill(other), exSkill("SKL_EX1", 7)],
          }),
        ).toThrowError(/RANDOM_DEPENDENT_REQUIRED_BINDING/);
        // 0件でも発動不能にしない（optional）なら、抽選に依らず判定が一致する。
        expect(() =>
          buildCatalogIndex({
            ...defs,
            skills: [randomDependentSkill(other, { optional: true }), exSkill("SKL_EX1", 7)],
          }),
        ).not.toThrow();
        // PSは対象の有無で発動可否を判定しないため対象外。
        expect(() =>
          buildCatalogIndex({
            ...defs,
            skills: [
              randomDependentSkill(other, { skillType: "PS" }),
              asSkill("SKL_AS1", "ACT_DAMAGE_1"),
              exSkill("SKL_EX1", 7),
            ],
          }),
        ).not.toThrow();
      }
    });

    it("UT-CAT-IDX-146 [R-TGT-11, R-ACT-02]: rejects an activationCondition on a binding that depends on a RANDOM binding through an EXCLUDE_RESOLVED_UNIT filter nested in AND/NOT", () => {
      const defs = baseDefinitions();
      expect(() =>
        buildCatalogIndex({
          ...defs,
          skills: [
            randomDependentSkill(otherThanRandom, {
              optional: true,
              activationCondition: {
                kind: "TARGET_STATE",
                target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
                field: "HP_RATIO",
                op: "GTE",
                value: 0.5,
              },
            }),
            exSkill("SKL_EX1", 7),
          ],
        }),
      ).toThrowError(/ACTIVATION_CONDITION_RANDOM_BINDING/);
    });

    it("UT-CAT-IDX-097 [R-EFF-02] (Issue #248): scopes a CHARGE skill's activationCondition validation to the charge-start targetBindings only — the release-side bindings are not resolved at action-selection time", () => {
      const defs = baseDefinitions();
      const chargeSkill = (
        activationCondition: ConditionDefinitionInput,
        startSelector: TargetSelectorDefinitionInput,
        releaseSelector: TargetSelectorDefinitionInput = {
          kind: "SELECT",
          side: "ENEMY",
          count: 1,
          order: ["DEFAULT"],
        },
        releaseBindingId = "TGT_RELEASE_ONLY",
      ): SkillDefinition =>
        createSkillDefinition({
          skillDefinitionId: "SKL_AS1",
          skillType: "AS",
          cost: { resource: "AP", amount: 1 },
          activationCondition,
          resolution: {
            kind: "CHARGE",
            targetBindings: [{ targetBindingId: "TGT_START", selector: startSelector }],
            // M7-016（Issue #270）: 開始側`steps`は空。`targetBindings`は
            // `activationCondition`のスコープとして引き続き意味を持つ。
            steps: [],
            chargeRelease: {
              targetBindings: [{ targetBindingId: releaseBindingId, selector: releaseSelector }],
              attacks: [attackOn(releaseBindingId, releaseSelector)],
              steps: [
                {
                  kind: "ACTION",
                  target: { kind: "BINDING", targetBindingId: releaseBindingId },
                  actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1", attackKey: "MAIN" }],
                },
              ],
            },
          },
          cooldown: { unit: "ACTION", count: 1 },
          traits: {},
          // M7-016（Issue #270）: `resolution.kind: CHARGE`は`CAP_CHARGE_RESTRICTION`
          // の宣言が必須（`validateSkill`）。
          metadata: { displayName: "Charge activation condition AS" },
        });
      const startSelector: TargetSelectorDefinitionInput = {
        kind: "SELECT",
        side: "ENEMY",
        count: 1,
        order: ["DEFAULT"],
      };

      // 解放側にしか存在しないbindingは、それ自体がcount:1でも行動選択時には
      // 解決できない（未解決参照で落ちる）。解放側を検証対象へ混ぜていると、
      // 単一対象なので通過してしまう。
      expect(() =>
        buildCatalogIndex({
          ...defs,
          skills: [
            chargeSkill(
              {
                kind: "TARGET_HAS_EFFECT",
                target: { kind: "BINDING", targetBindingId: "TGT_RELEASE_ONLY" },
                categories: ["DEBUFF"],
              },
              startSelector,
            ),
            exSkill("SKL_EX1", 7),
          ],
        }),
      ).toThrowError(/ACTIVATION_CONDITION_UNBOUNDED_REFERENCE/);

      // 開始側のcount:1 bindingはそのまま受理する。開始側と解放側が同じbinding IDを
      // 使い、解放側だけがcount:"ALL"であっても、開始側の単一対象性を上書きしない。
      expect(() =>
        buildCatalogIndex({
          ...defs,
          skills: [
            chargeSkill(
              {
                kind: "TARGET_HAS_EFFECT",
                target: { kind: "BINDING", targetBindingId: "TGT_START" },
                categories: ["DEBUFF"],
              },
              startSelector,
              { kind: "SELECT", side: "ENEMY", count: "ALL", order: ["DEFAULT"] },
              "TGT_START",
            ),
            exSkill("SKL_EX1", 7),
          ],
        }),
      ).not.toThrow();
    });

    it("UT-CAT-IDX-070: accepts a BRANCH condition referencing a BINDING whose fallback chain is entirely count:1 (every reachable path resolves to at most one unit)", () => {
      const defs = baseDefinitions();
      const skill = branchConditionSkill(
        {
          kind: "TARGET_STATE",
          target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
          field: "IS_ALIVE",
          op: "EQ",
          value: true,
        },
        {
          kind: "SELECT",
          side: "ENEMY",
          count: 1,
          order: ["DEFAULT"],
          fallback: { kind: "SELECT", side: "ENEMY", count: 1, order: ["DEFAULT"] },
        },
      );
      expect(() =>
        buildCatalogIndex({
          ...defs,
          skills: [skill, exSkill("SKL_EX1", 7)],
        }),
      ).not.toThrow();
    });

    it("UT-CAT-IDX-117 (Issue #649): accepts a BRANCH condition whose TARGET_EFFECT_COUNT references SELF, the same as TARGET_HAS_EFFECT", () => {
      const defs = baseDefinitions();
      const selfSkill = branchConditionSkill({
        kind: "TARGET_EFFECT_COUNT",
        target: { kind: "SELF" },
        categories: ["BUFF"],
        op: "GTE",
        value: 2,
      });
      expect(() =>
        buildCatalogIndex({ ...defs, skills: [selfSkill, exSkill("SKL_EX1", 7)] }),
      ).not.toThrow();
    });

    it("UT-CAT-IDX-118 (Issue #649): rejects a BRANCH condition whose TARGET_EFFECT_COUNT references TRIGGER_TARGET (not guaranteed to resolve to at most one unit)", () => {
      const defs = baseDefinitions();
      const skill = branchConditionSkill({
        kind: "TARGET_EFFECT_COUNT",
        target: { kind: "TRIGGER_TARGET" },
        categories: ["BUFF"],
        op: "GTE",
        value: 2,
      });
      expect(() =>
        buildCatalogIndex({ ...defs, skills: [skill, exSkill("SKL_EX1", 7)] }),
      ).toThrowError(/BRANCH_TARGET_STATE_UNBOUNDED_REFERENCE/);
    });

    it("UT-CAT-IDX-119 (Issue #649): rejects an AS activationCondition whose TARGET_EFFECT_COUNT references a BINDING that can resolve to more than one unit", () => {
      const defs = baseDefinitions();
      const skill = activationConditionSkill(
        {
          kind: "TARGET_EFFECT_COUNT",
          target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
          categories: ["BUFF"],
          op: "GTE",
          value: 2,
        },
        { kind: "SELECT", side: "ENEMY", count: "ALL", order: ["DEFAULT"] },
      );
      expect(() =>
        buildCatalogIndex({
          ...defs,
          skills: [skill, exSkill("SKL_EX1", 7)],
        }),
      ).toThrowError(/ACTIVATION_CONDITION_UNBOUNDED_REFERENCE/);
    });
  });

  /**
   * UT-CAT-IDX-030 (Issue #217 follow-up): `targetingSkill`'s single-ACTION-step
   * shape can't be reused here once `MISSING_PRECEDING_RESULT` (design point E)
   * exists — a bare `LAST_ACTION_TARGETS`/`LAST_DAMAGED_TARGETS` step with no
   * preceding EffectAction result is now *also* independently invalid. This
   * variant adds an unconditional preceding ACTION step so the capability
   * check under test stays isolated from that separate invariant.
   */

  it("UT-CAT-IDX-079 [R-SKL-06] (Issue #247 M7-001D): accepts EffectStep EVENT_PAYLOAD stepCondition on a PS skill once both CAP_EFFECT_STEP_CONDITION and CAP_TRIGGER_PAYLOAD_IN_RESOLUTION are declared", () => {
    const defs = baseDefinitions();
    expect(() =>
      buildCatalogIndex({
        ...defs,
        units: [unit("UNIT_001", { active: ["SKL_AS1"], passive: ["SKL_PS1"] })],
        skills: [
          asSkill("SKL_AS1", "ACT_DAMAGE_1"),
          eventPayloadPassiveSkill("SKL_PS1"),
          exSkill("SKL_EX1", 7),
        ],
      }),
    ).not.toThrow();
  });

  it.each([{ skillType: "AS" as const }, { skillType: "EX" as const }])(
    "UT-CAT-IDX-080 [R-SKL-06] (Issue #247 M7-001D): rejects EffectStep EVENT_PAYLOAD stepCondition on a $skillType skill — the triggering event's payload only exists during a PS activation",
    ({ skillType }) => {
      const defs = baseDefinitions();
      expect(() =>
        buildCatalogIndex({
          ...defs,
          skills: [eventPayloadActionSkill("SKL_ACTIVE1", skillType), exSkill("SKL_EX1", 7)],
        }),
      ).toThrowError(/EVENT_PAYLOAD condition requires a PS Skill/);
    },
  );

  it.each([
    { skillType: "AS" as const },
    { skillType: "EX" as const },
    { skillType: "PS" as const },
  ])(
    "UT-CAT-IDX-101 (R-PS-01): rejects an EffectStep DAMAGE_MAX_HP_RATIO stepCondition on a $skillType skill — the kind is trigger-scoped, and the step evaluator cannot resolve it even during a PS activation",
    ({ skillType }) => {
      const defs = baseDefinitions();
      const skill = createSkillDefinition({
        skillDefinitionId: skillType === "PS" ? "SKL_PS1" : "SKL_ACTIVE1",
        skillType,
        cost:
          skillType === "AS"
            ? { resource: "AP", amount: 1 }
            : skillType === "EX"
              ? { resource: "EX_GAUGE", amount: 7 }
              : { resource: "PP", amount: 1 },
        ...(skillType === "PS"
          ? {
              triggers: [
                {
                  eventType: "HitPointReduced",
                  category: "FACT",
                  sourceSelector: "ENEMY",
                  targetSelector: "SELF",
                },
              ],
            }
          : {}),
        resolution: {
          kind: "IMMEDIATE",
          steps: [
            {
              kind: "ACTION",
              stepCondition: {
                kind: "DAMAGE_MAX_HP_RATIO",
                field: "hitPointDamage",
                op: "GTE",
                value: 0.15,
              },
              target: { kind: "SELF" },
              actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
            },
          ],
        },
        cooldown: { unit: "ACTION", count: skillType === "AS" ? 1 : 0 },
        traits: {},
        metadata: { displayName: `Damage-ratio-condition ${skillType}` },
      });
      const units =
        skillType === "PS"
          ? [unit("UNIT_001", { passive: ["SKL_PS1"] })]
          : [unit("UNIT_001", { active: ["SKL_ACTIVE1"] })];
      expect(() =>
        buildCatalogIndex({
          ...defs,
          units,
          skills: skillType === "PS" ? [...defs.skills, skill] : [skill, exSkill("SKL_EX1", 7)],
        }),
      ).toThrowError(/DAMAGE_MAX_HP_RATIO condition is trigger-scoped/);
    },
  );

  it("UT-CAT-IDX-102 (R-PS-01): rejects a Memory EffectStep DAMAGE_MAX_HP_RATIO stepCondition — the step evaluator cannot resolve it in Memory resolution either", () => {
    const defs = baseDefinitions();
    const memory = createMemoryDefinition({
      memoryDefinitionId: "MEM_DAMAGE_RATIO",
      triggeredEffects: [
        {
          trigger: {
            eventType: "HitPointReduced",
            category: "FACT",
            sourceSelector: "ANY",
            targetSelector: "ANY",
          },
          effectSequence: {
            targetBindings: [
              {
                targetBindingId: "TGT_ALL_ALLIES",
                selector: { kind: "SELECT", side: "ALLY", count: "ALL" },
              },
            ],
            steps: [
              {
                kind: "ACTION",
                stepCondition: {
                  kind: "DAMAGE_MAX_HP_RATIO",
                  field: "hitPointDamage",
                  op: "GTE",
                  value: 0.15,
                },
                target: { kind: "BINDING", targetBindingId: "TGT_ALL_ALLIES" },
                actions: [{ effectActionDefinitionId: "ACT_MEMORY_STAT_MOD" }],
              },
            ],
          },
        },
      ],
      metadata: { displayName: "MEM_DAMAGE_RATIO" },
    });
    expect(() =>
      buildCatalogIndex({
        ...defs,
        memories: [memory],
      }),
    ).toThrowError(/DAMAGE_MAX_HP_RATIO condition is trigger-scoped/);
  });

  it.each([
    { skillType: "AS" as const },
    { skillType: "EX" as const },
    { skillType: "PS" as const },
  ])(
    "UT-CAT-IDX-103 (R-PS-01): rejects a DAMAGE_MAX_HP_RATIO activationCondition on a $skillType skill — AS/EX action selection evaluates it with the step evaluator and would halt the battle",
    ({ skillType }) => {
      const defs = baseDefinitions();
      const skill = createSkillDefinition({
        skillDefinitionId: skillType === "PS" ? "SKL_PS1" : "SKL_ACTIVE1",
        skillType,
        cost:
          skillType === "AS"
            ? { resource: "AP", amount: 1 }
            : skillType === "EX"
              ? { resource: "EX_GAUGE", amount: 7 }
              : { resource: "PP", amount: 1 },
        ...(skillType === "PS"
          ? {
              triggers: [
                {
                  eventType: "HitPointReduced",
                  category: "FACT",
                  sourceSelector: "ENEMY",
                  targetSelector: "SELF",
                },
              ],
            }
          : {}),
        activationCondition: {
          kind: "DAMAGE_MAX_HP_RATIO",
          field: "hitPointDamage",
          op: "GTE",
          value: 0.15,
        },
        resolution: {
          kind: "IMMEDIATE",
          steps: [
            {
              kind: "ACTION",
              target: { kind: "SELF" },
              actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
            },
          ],
        },
        cooldown: { unit: "ACTION", count: skillType === "AS" ? 1 : 0 },
        traits: {},
        metadata: { displayName: `Damage-ratio-activation ${skillType}` },
      });
      const units =
        skillType === "PS"
          ? [unit("UNIT_001", { passive: ["SKL_PS1"] })]
          : [unit("UNIT_001", { active: ["SKL_ACTIVE1"] })];
      expect(() =>
        buildCatalogIndex({
          ...defs,
          units,
          skills: skillType === "PS" ? [...defs.skills, skill] : [skill, exSkill("SKL_EX1", 7)],
        }),
      ).toThrowError(/DAMAGE_MAX_HP_RATIO condition is trigger-scoped/);
    },
  );

  it("UT-CAT-IDX-104 (R-PS-01): rejects a DAMAGE_MAX_HP_RATIO inside DurationDefinition expiration.conditions — the kind is TriggerDefinition.condition only", () => {
    const action = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_DAMAGE_RATIO_EXPIRY",
        kind: "APPLY_STAT_MOD",
        payload: {
          stat: "ATTACK",
          valueType: "FIXED",
          formula: { kind: "CONSTANT", value: 20 },
          stacking: { mode: "STACKABLE" },
          duration: {
            timeLimit: { unit: "BATTLE", count: 1 },
            dispellable: true,
            expiration: {
              conditions: [
                {
                  kind: "DAMAGE_MAX_HP_RATIO",
                  field: "hitPointDamage",
                  op: "GTE",
                  value: 0.15,
                },
              ],
            },
          },
        },
      },
      "effectAction",
    );
    const defs = baseDefinitions();
    expect(() =>
      buildCatalogIndex({
        ...defs,
        skills: [...defs.skills, asSkill("SKL_AS2", "ACT_DAMAGE_RATIO_EXPIRY")],
        units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
        effectActions: [...defs.effectActions, action],
      }),
    ).toThrowError(/DAMAGE_MAX_HP_RATIO condition is trigger-scoped/);
  });

  function hpCrossedPassive(options: {
    readonly eventType: string;
    readonly inTrigger: boolean;
  }): ReturnType<typeof createSkillDefinition> {
    const crossed = { kind: "HP_RATIO_CROSSED", threshold: 0.5, direction: "DOWN" } as const;
    return createSkillDefinition({
      skillDefinitionId: "SKL_PS1",
      skillType: "PS",
      cost: { resource: "PP", amount: 1 },
      triggers: [
        {
          eventType: options.eventType,
          category: "FACT",
          sourceSelector: "ANY",
          targetSelector: "SELF",
          ...(options.inTrigger ? { condition: crossed } : {}),
        },
      ],
      resolution: {
        kind: "IMMEDIATE",
        steps: [
          {
            kind: "ACTION",
            ...(options.inTrigger ? {} : { stepCondition: crossed }),
            target: { kind: "SELF" },
            actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
          },
        ],
      },
      cooldown: { unit: "ACTION", count: 0 },
      traits: {},
      metadata: { displayName: "HP crossing PS" },
    });
  }

  function buildWithPassive(skill: ReturnType<typeof createSkillDefinition>): void {
    const defs = baseDefinitions();
    buildCatalogIndex({
      ...defs,
      units: [unit("UNIT_001", { passive: ["SKL_PS1"] })],
      skills: [...defs.skills.filter((s) => s.skillDefinitionId !== "SKL_PS1"), skill],
    });
  }

  it("UT-CAT-IDX-123 [R-PS-01]: rejects an HP_RATIO_CROSSED placed in an EffectStep condition — the kind is trigger-scoped like DAMAGE_MAX_HP_RATIO", () => {
    expect(() =>
      buildWithPassive(hpCrossedPassive({ eventType: "HitPointReduced", inTrigger: false })),
    ).toThrowError(/HP_RATIO_CROSSED condition is trigger-scoped/);
  });

  it.each([
    { eventType: "HitPointReduced", targetSelector: "SELF" },
    { eventType: "ContinuousDamageApplied", targetSelector: "SELF" },
    // 自分で消費したHPの変化は対象を持たず、発生元が消費したユニットを表す。
    { eventType: "ResourceChanged", targetSelector: "ANY" },
  ] as const)(
    "UT-CAT-IDX-124 [R-PS-01]: accepts an HP_RATIO_CROSSED trigger condition on $eventType, whose payload carries the HP before and after",
    ({ eventType, targetSelector }) => {
      const skill = hpCrossedPassive({ eventType, inTrigger: true });
      expect(() =>
        buildWithPassive({
          ...skill,
          triggers: skill.triggers.map((trigger) => ({ ...trigger, targetSelector })),
        }),
      ).not.toThrow();
    },
  );

  it("UT-CAT-IDX-125 [R-PS-01]: rejects an HP_RATIO_CROSSED trigger condition on an event without hpBefore/hpAfter, where it could never match", () => {
    try {
      buildWithPassive(hpCrossedPassive({ eventType: "DamageApplied", inTrigger: true }));
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(err.violations.some((v) => v.rule === "HP_RATIO_CROSSED_UNSUPPORTED_EVENT")).toBe(
        true,
      );
    }
  });

  it.each([
    { eventType: "DamageApplied", supported: true },
    { eventType: "SkillUseCompleted", supported: false },
  ])(
    "UT-CAT-IDX-159 [R-PS-01]: a DAMAGE_MAX_HP_RATIO trigger condition on $eventType is accepted only when that event records the target's maximum HP (supported: $supported)",
    ({ eventType, supported }) => {
      const base = hpCrossedPassive({ eventType, inTrigger: true });
      const skill = {
        ...base,
        triggers: base.triggers.map((trigger) => ({
          ...trigger,
          condition: {
            kind: "DAMAGE_MAX_HP_RATIO",
            field: "hitPointDamage",
            op: "GTE",
            value: 0.1,
          } as const,
        })),
      };
      const rules = (() => {
        try {
          buildWithPassive(skill);
          return [];
        } catch (error) {
          return (error as CatalogIntegrityError).violations.map((v) => v.rule);
        }
      })();
      expect(rules.includes("DAMAGE_MAX_HP_RATIO_UNSUPPORTED_EVENT")).toBe(!supported);
    },
  );

  it("UT-CAT-IDX-036 [R-EFF-11]: rejects a Skill counterUpdates trigger referencing an unknown eventType", () => {
    const defs = baseDefinitions();
    const units = [unit("UNIT_001", { passive: ["SKL_PS1"] })];

    expect(() =>
      buildCatalogIndex({
        ...defs,
        units,
        skills: [...defs.skills, runtimeCounterSkillWithTrigger("NotARealEvent", "FACT")],
      }),
    ).toThrowError(/references unknown eventType "NotARealEvent"/);
  });

  it("UT-CAT-IDX-037 [R-EFF-11]: rejects a Skill counterUpdates trigger whose declared category mismatches the eventType's documented category", () => {
    const defs = baseDefinitions();
    const units = [unit("UNIT_001", { passive: ["SKL_PS1"] })];

    expect(() =>
      buildCatalogIndex({
        ...defs,
        units,
        skills: [
          ...defs.skills,
          // UnitBeingAttacked is documented as TIMING, not FACT (see UT-CAT-IDX-011).
          runtimeCounterSkillWithTrigger("UnitBeingAttacked", "FACT"),
        ],
      }),
    ).toThrowError(/is documented as category/);
  });

  it("UT-CAT-IDX-038 [R-EFF-11] (EFF-005 Issue #162): rejects APPLY_MARKER duration.counterUpdates (Marker RuntimeCounter is not implemented)", () => {
    const defs = baseDefinitions();
    const withCounterUpdates: CatalogDefinitions = {
      ...defs,
      skills: [...defs.skills, asSkill("SKL_AS2", "ACT_MARKER_COUNTER")],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
      effectActions: [...defs.effectActions, markerActionWithCounterUpdates("ACT_MARKER_COUNTER")],
    };

    try {
      buildCatalogIndex(withCounterUpdates);
      expect.unreachable();
    } catch (error) {
      const err = error as CatalogIntegrityError;
      expect(
        err.violations
          .filter((v) => v.rule === "UNSUPPORTED_MARKER_DURATION")
          .map((v) => v.targetId),
      ).toEqual(["ACT_MARKER_COUNTER"]);
    }
  });

  it("UT-CAT-IDX-040 [R-EFF-11] (EFF-005 Issue #162): accepts APPLY_STAT_MOD duration.counterUpdates that declares CAP_EFFECT_RUNTIME_COUNTER", () => {
    const defs = baseDefinitions();
    const index = buildCatalogIndex({
      ...defs,
      skills: [...defs.skills, asSkill("SKL_AS2", "ACT_STAT_MOD_COUNTER")],
      units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
      effectActions: [
        ...defs.effectActions,
        statModActionWithCounterUpdates("ACT_STAT_MOD_COUNTER"),
      ],
    });

    expect(index.effectActions.get("ACT_STAT_MOD_COUNTER" as never)).toBeDefined();
  });

  describe("MISSING_PRECEDING_RESULT: LAST_RESULT/LAST_*_TARGETS definite-assignment (Issue #217 design point E)", () => {
    function skillWithSteps(steps: readonly EffectStepDefinitionInput[]): SkillDefinition {
      return createSkillDefinition({
        skillDefinitionId: "SKL_AS2",
        skillType: "AS",
        cost: { resource: "AP", amount: 1 },
        resolution: { kind: "IMMEDIATE", steps },
        cooldown: { unit: "ACTION", count: 1 },
        traits: {},
        metadata: { displayName: "LAST_RESULT dataflow AS" },
      });
    }

    const selfAction = {
      kind: "ACTION",
      target: { kind: "SELF" },
      actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
    } as const;
    const lastResultBranch = {
      kind: "BRANCH",
      condition: { kind: "LAST_RESULT", field: "resultKind", op: "EQ", value: "APPLIED" },
      thenSteps: [],
      elseSteps: [],
    } as const;

    function buildWith(steps: readonly EffectStepDefinitionInput[]) {
      const defs = baseDefinitions();
      return () =>
        buildCatalogIndex({
          ...defs,
          skills: [...defs.skills, skillWithSteps(steps)],
          units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
        });
    }

    it("UT-CAT-IDX-042 [R-SKL-08]: rejects a first ACTION step whose condition references LAST_RESULT (nothing precedes it)", () => {
      expect(
        buildWith([
          {
            ...selfAction,
            stepCondition: { kind: "LAST_RESULT", field: "resultKind", op: "EQ", value: "APPLIED" },
          },
        ]),
      ).toThrowError(/MISSING_PRECEDING_RESULT/);
    });

    it("UT-CAT-IDX-043 [R-SKL-08]: rejects a first BRANCH step whose own condition references LAST_RESULT", () => {
      expect(buildWith([lastResultBranch])).toThrowError(/MISSING_PRECEDING_RESULT/);
    });

    it("UT-CAT-IDX-044 [R-SKL-08]: accepts a LAST_RESULT condition once a preceding always-true ACTION step exists", () => {
      expect(buildWith([selfAction, lastResultBranch])).not.toThrow();
    });

    it("UT-CAT-IDX-045 [R-SKL-08]: rejects LAST_RESULT after a BRANCH where only one side (thenSteps) produces a result", () => {
      const branch = {
        kind: "BRANCH",
        condition: { kind: "TRUE" },
        thenSteps: [selfAction],
        elseSteps: [],
      } as const;
      expect(buildWith([branch, lastResultBranch])).toThrowError(/MISSING_PRECEDING_RESULT/);
    });

    it("UT-CAT-IDX-046 [R-SKL-08]: accepts LAST_RESULT after a BRANCH where both then/elseSteps produce a result", () => {
      const branch = {
        kind: "BRANCH",
        condition: { kind: "TRUE" },
        thenSteps: [selfAction],
        elseSteps: [selfAction],
      } as const;
      expect(buildWith([branch, lastResultBranch])).not.toThrow();
    });

    it("UT-CAT-IDX-047 [R-SKL-08]: rejects LAST_RESULT after RANDOM_BRANCH WEIGHTED_ONE where one reachable branch is missing a result", () => {
      const randomBranch = {
        kind: "RANDOM_BRANCH",
        mode: "WEIGHTED_ONE",
        branches: [
          { weight: 1, steps: [selfAction] },
          { weight: 1, steps: [] },
        ],
      } as const;
      expect(buildWith([randomBranch, lastResultBranch])).toThrowError(/MISSING_PRECEDING_RESULT/);
    });

    it("UT-CAT-IDX-048 [R-SKL-08]: a weight-0 (unreachable) WEIGHTED_ONE branch missing a result does not block LAST_RESULT afterward", () => {
      const randomBranch = {
        kind: "RANDOM_BRANCH",
        mode: "WEIGHTED_ONE",
        branches: [
          { weight: 1, steps: [selfAction] },
          { weight: 0, steps: [] },
        ],
      } as const;
      expect(buildWith([randomBranch, lastResultBranch])).not.toThrow();
    });

    it("UT-CAT-IDX-049 [R-SKL-08]: rejects LAST_RESULT after RANDOM_BRANCH INDEPENDENT relying solely on branch-interior ACTIONs (0-branch-success path is always live)", () => {
      const randomBranch = {
        kind: "RANDOM_BRANCH",
        mode: "INDEPENDENT",
        branches: [
          { probability: 1, steps: [selfAction] },
          { probability: 1, steps: [selfAction] },
        ],
      } as const;
      expect(buildWith([randomBranch, lastResultBranch])).toThrowError(/MISSING_PRECEDING_RESULT/);
    });

    it("UT-CAT-IDX-050 [R-SKL-08]: accepts LAST_RESULT after RANDOM_BRANCH INDEPENDENT when already definitely-assigned beforehand", () => {
      const randomBranch = {
        kind: "RANDOM_BRANCH",
        mode: "INDEPENDENT",
        branches: [{ probability: 1, steps: [] }],
      } as const;
      expect(buildWith([selfAction, randomBranch, lastResultBranch])).not.toThrow();
    });

    it("UT-CAT-IDX-051 [R-SKL-08]: rejects LAST_RESULT after a REPEAT whose body only conditionally produces a result", () => {
      const repeat = {
        kind: "REPEAT",
        count: 2,
        steps: [{ ...selfAction, stepCondition: { kind: "TURN_NUMBER", op: "GTE", value: 1 } }],
      } as const;
      expect(buildWith([repeat, lastResultBranch])).toThrowError(/MISSING_PRECEDING_RESULT/);
    });

    it("UT-CAT-IDX-052 [R-SKL-08]: accepts LAST_RESULT after a REPEAT whose body unconditionally produces a result", () => {
      const repeat = { kind: "REPEAT", count: 2, steps: [selfAction] } as const;
      expect(buildWith([repeat, lastResultBranch])).not.toThrow();
    });

    it("UT-CAT-IDX-053 [R-SKL-08]: rejects a nested BRANCH (inside thenSteps) whose own condition references LAST_RESULT with nothing preceding it", () => {
      const outer = {
        kind: "BRANCH",
        condition: { kind: "TRUE" },
        thenSteps: [lastResultBranch],
        elseSteps: [],
      } as const;
      expect(buildWith([outer])).toThrowError(/MISSING_PRECEDING_RESULT/);
    });

    it("UT-CAT-IDX-054 [R-SKL-08]: rejects a first ACTION step targeting LAST_ACTION_TARGETS/LAST_DAMAGED_TARGETS", () => {
      for (const kind of ["LAST_ACTION_TARGETS", "LAST_DAMAGED_TARGETS"] as const) {
        expect(
          buildWith([
            {
              kind: "ACTION",
              target: { kind },
              actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
            },
          ]),
        ).toThrowError(/MISSING_PRECEDING_RESULT/);
      }
    });

    it("UT-CAT-IDX-055 [R-SKL-08]: violation carries the Catalog path and rule id", () => {
      try {
        buildWith([lastResultBranch])();
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(CatalogIntegrityError);
        const err = error as CatalogIntegrityError;
        const violation = err.violations.find((v) => v.rule === "MISSING_PRECEDING_RESULT");
        expect(violation?.targetId).toBe("SKL_AS2");
        expect(violation?.message).toContain("steps[0].condition");
      }
    });
  });
  it("UT-CAT-IDX-081 [R-MEM-04] (R-MEM-04): rejects a Memory triggeredEffect whose EffectAction needs a source BattleUnit", () => {
    const defs = baseDefinitions();
    expect(() =>
      buildCatalogIndex({
        ...defs,
        effectActions: [...defs.effectActions, damageAction("ACT_MEMORY_DAMAGE")],
        memories: [
          createMemoryDefinition({
            memoryDefinitionId: "MEM_DAMAGE",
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
                      targetBindingId: "TGT_ENEMIES",
                      selector: { kind: "SELECT", side: "ENEMY", count: "ALL" },
                    },
                  ],
                  steps: [
                    {
                      kind: "ACTION",
                      target: { kind: "BINDING", targetBindingId: "TGT_ENEMIES" },
                      actions: [{ effectActionDefinitionId: "ACT_MEMORY_DAMAGE" }],
                    },
                  ],
                },
              },
            ],
            metadata: { displayName: "Damage Memory" },
          }),
        ],
      }),
    ).toThrowError(/requires a source BattleUnit/);
  });

  it("UT-CAT-IDX-082 [R-MEM-04] (R-MEM-04): rejects a Memory triggeredEffect that references SELF as a target", () => {
    const defs = baseDefinitions();
    expect(() =>
      buildCatalogIndex({
        ...defs,
        effectActions: [...defs.effectActions, memoryModifierAction("ACT_MEMORY_STAT_MOD")],
        memories: [
          createMemoryDefinition({
            memoryDefinitionId: "MEM_SELF",
            triggeredEffects: [
              {
                trigger: {
                  eventType: "BattleStarted",
                  category: "FACT",
                  sourceSelector: "ANY",
                  targetSelector: "ANY",
                },
                effectSequence: {
                  steps: [
                    {
                      kind: "ACTION",
                      target: { kind: "SELF" },
                      actions: [{ effectActionDefinitionId: "ACT_MEMORY_STAT_MOD" }],
                    },
                  ],
                },
              },
            ],
            metadata: { displayName: "Self Memory" },
          }),
        ],
      }),
    ).toThrowError(/cannot use the "SELF" target reference/);
  });

  it("UT-CAT-IDX-083 [R-MEM-04] (R-MEM-04): rejects a Memory targetBinding ordered relative to the source unit", () => {
    const defs = baseDefinitions();
    expect(() =>
      buildCatalogIndex({
        ...defs,
        effectActions: [...defs.effectActions, memoryModifierAction("ACT_MEMORY_STAT_MOD")],
        memories: [
          createMemoryDefinition({
            memoryDefinitionId: "MEM_NEAREST",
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
                      targetBindingId: "TGT_NEAREST_ENEMY",
                      selector: {
                        kind: "SELECT",
                        side: "ENEMY",
                        count: 1,
                        order: ["NEAREST"],
                      },
                    },
                  ],
                  steps: [
                    {
                      kind: "ACTION",
                      target: { kind: "BINDING", targetBindingId: "TGT_NEAREST_ENEMY" },
                      actions: [{ effectActionDefinitionId: "ACT_MEMORY_STAT_MOD" }],
                    },
                  ],
                },
              },
            ],
            metadata: { displayName: "Nearest Memory" },
          }),
        ],
      }),
    ).toThrowError(/resolves relative to the source unit/);
  });
  it("UT-CAT-IDX-084 [R-MEM-04] (R-MEM-04): rejects a Memory EffectAction whose Formula references SKILL_SOURCE", () => {
    const defs = baseDefinitions();
    const skillSourceStatMod = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MEMORY_SKILL_SOURCE",
        kind: "APPLY_STAT_MOD",
        payload: {
          stat: "ATTACK",
          valueType: "FIXED",
          // 使用者の攻撃力を基準にするFormula（Memoryには使用者が存在しない）。
          formula: {
            kind: "SUM",
            formulas: [
              { kind: "CONSTANT", value: 10 },
              { kind: "STAT_RATIO", source: { kind: "SKILL_SOURCE" }, stat: "ATTACK", ratio: 0.1 },
            ],
          },
          stacking: { mode: "STACKABLE" },
          duration: { timeLimit: { unit: "BATTLE", count: 1 }, dispellable: true },
        },
      },
      "effectAction",
    );
    expect(() =>
      buildCatalogIndex({
        ...defs,
        effectActions: [...defs.effectActions, skillSourceStatMod],
        memories: [memoryUsing("MEM_SKILL_SOURCE", "ACT_MEMORY_SKILL_SOURCE")],
      }),
    ).toThrowError(/references the source BattleUnit/);
  });

  it("UT-CAT-IDX-085 [R-MEM-04] (R-MEM-04): rejects a Memory EffectAction payload that targets the source unit (APPLY_HEALING_LINK transferTo SELF)", () => {
    const defs = baseDefinitions();
    const healingLink = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MEMORY_HEALING_LINK",
        kind: "APPLY_HEALING_LINK",
        payload: {
          transferTo: { kind: "SELF" },
          transferRate: 0.5,
          duration: { timeLimit: { unit: "BATTLE", count: 1 }, dispellable: true },
        },
      },
      "effectAction",
    );
    expect(() =>
      buildCatalogIndex({
        ...defs,
        effectActions: [...defs.effectActions, healingLink],
        memories: [memoryUsing("MEM_HEALING_LINK", "ACT_MEMORY_HEALING_LINK")],
      }),
    ).toThrowError(/references the source BattleUnit/);
  });

  it.each([
    { eventType: "UnitAttacked", supported: true },
    { eventType: "TurnStarted", supported: false },
  ])(
    "UT-R-MEM-06-007: oncePerTriggerSkillUse on $eventType is accepted only when that event can belong to a skill use (supported: $supported)",
    ({ eventType, supported }) => {
      const defs = baseDefinitions();
      const undispellable = createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_MEMORY_ONCE",
          kind: "APPLY_STAT_MOD",
          payload: {
            stat: "ATTACK",
            valueType: "RATIO",
            formula: { kind: "CONSTANT", value: 0.1 },
            stacking: { mode: "STACKABLE" },
            duration: { timeLimit: { unit: "BATTLE", count: 1 }, dispellable: false },
          },
        },
        "effectAction",
      );
      const base = memoryUsing("MEM_ONCE", "ACT_MEMORY_ONCE");
      const memory = {
        ...base,
        triggeredEffects: base.triggeredEffects.map((effect) => ({
          ...effect,
          trigger: { ...effect.trigger, eventType },
          activationLimit: { oncePerTriggerSkillUse: true },
        })),
      };
      const rules = (() => {
        try {
          buildCatalogIndex({
            ...defs,
            effectActions: [...defs.effectActions, undispellable],
            memories: [memory],
          });
          return [];
        } catch (error) {
          return (error as CatalogIntegrityError).violations.map(({ rule }) => rule);
        }
      })();
      expect(rules).toEqual(supported ? [] : ["MEMORY_ACTIVATION_LIMIT_WITHOUT_SKILL_USE"]);
    },
  );

  it("UT-R-MEM-05-001: rejects a Memory whose granted effect is dispellable (explicit true or the default)", () => {
    const defs = baseDefinitions();
    const statModWith = (id: string, duration: Record<string, unknown>) =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: id,
          kind: "APPLY_STAT_MOD",
          payload: {
            stat: "ATTACK",
            valueType: "RATIO",
            formula: { kind: "CONSTANT", value: 0.1 },
            stacking: { mode: "STACKABLE" },
            duration: { timeLimit: { unit: "BATTLE", count: 1 }, ...duration },
          },
        },
        "effectAction",
      );
    for (const [id, duration] of [
      ["ACT_MEMORY_DISPELLABLE", { dispellable: true }],
      ["ACT_MEMORY_DISPELLABLE_DEFAULT", {}],
    ] as const) {
      const rules = (() => {
        try {
          buildCatalogIndex({
            ...defs,
            effectActions: [...defs.effectActions, statModWith(id, duration)],
            memories: [memoryUsing("MEM_DISPELLABLE", id)],
          });
          return [];
        } catch (error) {
          if (!(error instanceof CatalogIntegrityError)) throw error;
          return error.violations.map((violation) => violation.rule);
        }
      })();
      expect(rules).toEqual(["MEMORY_EFFECT_MUST_BE_UNDISPELLABLE"]);
    }
  });

  it("UT-R-MEM-05-002: accepts a Memory whose granted effects all declare dispellable false", () => {
    const defs = baseDefinitions();
    const undispellable = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MEMORY_UNDISPELLABLE",
        kind: "APPLY_MARKER",
        payload: {
          markerId: "MARKER_MEMORY",
          stack: { policy: "ADD", max: 1 },
          duration: { timeLimit: { unit: "BATTLE", count: 1 }, dispellable: false },
        },
      },
      "effectAction",
    );
    expect(() =>
      buildCatalogIndex({
        ...defs,
        effectActions: [...defs.effectActions, undispellable],
        memories: [memoryUsing("MEM_UNDISPELLABLE", "ACT_MEMORY_UNDISPELLABLE")],
      }),
    ).not.toThrow();
  });

  it("UT-CAT-IDX-086 [R-MEM-04] (R-MEM-04): rejects Memory trigger conditions that need an owner BattleUnit", () => {
    const defs = baseDefinitions();
    const withMemory = (memory: ReturnType<typeof memoryWithTrigger>) => ({
      ...defs,
      effectActions: [...defs.effectActions, memoryModifierAction("ACT_MEMORY_STAT_MOD")],
      memories: [memory],
    });

    expect(() =>
      buildCatalogIndex(
        withMemory(
          memoryWithTrigger("MEM_POSITION", {
            kind: "POSITION_RELATION",
            target: { kind: "TRIGGER_SOURCE" },
            relation: "IN_FRONT_OF",
          }),
        ),
      ),
    ).toThrowError(/trigger condition/);

    expect(() =>
      buildCatalogIndex(
        withMemory(
          memoryWithTrigger("MEM_COUNTER", {
            kind: "RUNTIME_COUNTER",
            counter: "CNT_1",
            op: "GTE",
            value: 1,
          }),
        ),
      ),
    ).toThrowError(/trigger condition/);

    expect(() =>
      buildCatalogIndex(
        withMemory(
          memoryWithTrigger("MEM_EXCLUDE_SELF", {
            kind: "AND",
            conditions: [
              { kind: "TRUE" },
              {
                kind: "ALIVE_UNIT_COUNT",
                side: "ALLY",
                excludeSelf: true,
                op: "GTE",
                value: 1,
              },
            ],
          }),
        ),
      ),
    ).toThrowError(/trigger condition/);

    expect(() =>
      buildCatalogIndex(
        withMemory(
          memoryWithTrigger("MEM_SELF_STATE", {
            kind: "TARGET_STATE",
            target: { kind: "SELF" },
            field: "IS_ALIVE",
            op: "EQ",
            value: true,
          }),
        ),
      ),
    ).toThrowError(/trigger condition/);

    // 使用者に依存しない条件（イベントpayload参照）は従来どおり受理する。
    expect(() =>
      buildCatalogIndex(
        withMemory(
          memoryWithTrigger("MEM_PAYLOAD", {
            kind: "ALIVE_UNIT_COUNT",
            side: "ALLY",
            op: "GTE",
            value: 1,
          }),
        ),
      ),
    ).not.toThrow();
  });
  it("UT-CAT-IDX-087 [R-MEM-04]: accepts a Memory effect whose expiration.conditions reference SELF (the effect holder, not the Memory source)", () => {
    const defs = baseDefinitions();
    // `DurationDefinition.expiration.conditions`の`SELF`は効果保持者を指す
    // （`effect-expiration-condition-service.ts`が保持者を`context.owner`として渡す）。
    // Memoryの使用者参照ではないため拒否してはならない。
    const holderScopedExpiry = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MEMORY_HOLDER_EXPIRY",
        kind: "APPLY_STAT_MOD",
        payload: {
          stat: "ATTACK",
          valueType: "FIXED",
          formula: { kind: "CONSTANT", value: 20 },
          stacking: { mode: "STACKABLE" },
          duration: {
            timeLimit: { unit: "BATTLE", count: 1 },
            dispellable: false,
            expiration: {
              conditions: [
                {
                  kind: "TARGET_STATE",
                  target: { kind: "SELF" },
                  field: "HP_RATIO",
                  op: "LTE",
                  value: 0.5,
                },
              ],
            },
          },
        },
      },
      "effectAction",
    );

    expect(() =>
      buildCatalogIndex({
        ...defs,
        effectActions: [...defs.effectActions, holderScopedExpiry],
        memories: [memoryUsing("MEM_HOLDER_EXPIRY", "ACT_MEMORY_HOLDER_EXPIRY")],
      }),
    ).not.toThrow();
  });

  it("UT-CAT-IDX-088 [R-MEM-04] (R-MEM-04): rejects a Memory EffectAction whose Formula reads a preceding DAMAGE result", () => {
    const defs = baseDefinitions();
    // `LAST_DAMAGE_*`/`SUM_DAMAGE_*`は使用者ごとの直前DAMAGE結果であり、
    // 使用者を持たないMemoryの解決では`lastResults`自体が評価contextへ渡らない。
    const lastDamageStatMod = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MEMORY_LAST_DAMAGE",
        kind: "APPLY_STAT_MOD",
        payload: {
          stat: "ATTACK",
          valueType: "FIXED",
          formula: {
            kind: "CLAMP",
            formula: {
              kind: "DAMAGE_DEALT_RATIO",
              sourceResult: "LAST_DAMAGE_DEALT",
              ratio: 0.1,
            },
            min: 0,
            max: 100,
          },
          stacking: { mode: "STACKABLE" },
          duration: { timeLimit: { unit: "BATTLE", count: 1 }, dispellable: true },
        },
      },
      "effectAction",
    );

    expect(() =>
      buildCatalogIndex({
        ...defs,
        effectActions: [...defs.effectActions, lastDamageStatMod],
        memories: [memoryUsing("MEM_LAST_DAMAGE", "ACT_MEMORY_LAST_DAMAGE")],
      }),
    ).toThrowError(/references the source BattleUnit/);
  });
  it("UT-CAT-IDX-089 [R-MEM-04] (R-MEM-04): rejects a Memory effect whose timeLimit.owner is the granting unit", () => {
    const defs = baseDefinitions();
    // `EFFECT_SOURCE`は「付与者の行動・ターン完了で減算する」意味であり、
    // 付与者を持たないMemoryでは減算契機を特定できない。
    const sourceOwnedDuration = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MEMORY_SOURCE_OWNED",
        kind: "APPLY_STAT_MOD",
        payload: {
          stat: "ATTACK",
          valueType: "FIXED",
          formula: { kind: "CONSTANT", value: 20 },
          stacking: { mode: "STACKABLE" },
          duration: {
            timeLimit: { unit: "TURN", count: 2, owner: "EFFECT_SOURCE" },
            dispellable: true,
          },
        },
      },
      "effectAction",
    );

    expect(() =>
      buildCatalogIndex({
        ...defs,
        effectActions: [...defs.effectActions, sourceOwnedDuration],
        memories: [memoryUsing("MEM_SOURCE_OWNED", "ACT_MEMORY_SOURCE_OWNED")],
      }),
    ).toThrowError(/timeLimit.owner "EFFECT_SOURCE"/);
  });

  it("UT-CAT-IDX-090 [R-EFF-12] (R-EFF-12, M7-014 Issue #268): rejects an APPLY_MARKER with duration.reapply, since MarkerState grant does not resolve it", () => {
    const defs = baseDefinitions();
    // `marker-apply-service.ts`は`stack.policy`（ADD/REFRESH/KEEP_EXISTING/
    // REPLACE、R-EFF-10）で再付与を解決し、`resolveDurationOnReapply`を通らない。
    // 宣言できてしまうと`MarkerApplied`は成功するのに期間だけ差し替わらない
    // silent partial implementationになるため、`UNSUPPORTED_MARKER_DURATION`と
    // 同じくCatalogロード時点で拒否する。
    const markerWithReapply = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MARKER_REAPPLY",
        kind: "APPLY_MARKER",
        payload: {
          markerId: "MARKER_TEST",
          stack: { policy: "ADD", max: null },
          duration: {
            dispellable: true,
            linkedEffectGroupId: null,
            timeLimit: { unit: "ACTION", count: 1 },
            reapply: { existingRemaining: { op: "EQ", value: 1 }, count: 2 },
          },
        },
      },
      "effectAction",
    );

    expect(() =>
      buildCatalogIndex({
        ...defs,
        skills: [...defs.skills, asSkill("SKL_AS2", "ACT_MARKER_REAPPLY")],
        units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
        effectActions: [...defs.effectActions, markerWithReapply],
      }),
    ).toThrowError(/duration\.reapply is not/);
  });

  it("UT-CAT-IDX-091 [R-EFF-12] (R-EFF-12/R-STS-03, M7-014 Issue #268): rejects a FREEZE APPLY_STATUS with duration.reapply, since freeze re-grant is a no-op", () => {
    const defs = baseDefinitions();
    // R-STS-03「再付与時に期間延長や増幅率加算を行わない」により
    // `grantFreezeStatus`は既存インスタンスをそのまま返す。`reapply`を宣言しても
    // 一度も評価されないため、宣言自体を拒否する。
    const freezeWithReapply = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_FREEZE_REAPPLY",
        kind: "APPLY_STATUS",
        payload: {
          status: "FREEZE",
          duration: {
            dispellable: true,
            linkedEffectGroupId: null,
            timeLimit: { unit: "ACTION", count: 1 },
            reapply: { existingRemaining: { op: "EQ", value: 1 }, count: 2 },
          },
        },
      },
      "effectAction",
    );

    expect(() =>
      buildCatalogIndex({
        ...defs,
        skills: [...defs.skills, asSkill("SKL_AS2", "ACT_FREEZE_REAPPLY")],
        units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
        effectActions: [...defs.effectActions, freezeWithReapply],
      }),
    ).toThrowError(/duration\.reapply is not/);
  });
});

/**
 * Issue #519（R-STA-03／R-EFF-05）: 同じ`kindKey`を宣言した定義群は1つの同種
 * グループになる。グループの合成・重複上限は1つの規則で解決されるため、鍵を
 * 共有しながら合成規則が食い違う定義群はCatalogロード時点で拒否する — 受理すると
 * 「どの定義から付与されたか」で結果が変わり、グループ鍵の意味が失われる。
 */
describe("buildCatalogIndex — kindKey group consistency (R-STA-03, Issue #519)", () => {
  function statModWithKindKey(
    id: string,
    kindKey: string,
    payload: {
      readonly stat?: StatKind;
      readonly valueType?: "RATIO" | "FIXED";
      readonly mode?: "STACKABLE" | "NON_STACKABLE";
      readonly max?: number;
    } = {},
  ): EffectActionDefinition {
    return createEffectActionDefinition(
      {
        effectActionDefinitionId: id,
        kindKey,
        kind: "APPLY_STAT_MOD",
        payload: {
          stat: payload.stat ?? "ATTACK",
          valueType: payload.valueType ?? "RATIO",
          formula: { kind: "CONSTANT", value: 0.35 },
          stacking: {
            mode: payload.mode ?? "NON_STACKABLE",
            ...(payload.max !== undefined ? { max: payload.max } : {}),
          },
          duration: { timeLimit: { unit: "TURN", count: 2 }, dispellable: true },
        },
      },
      "effectAction",
    );
  }

  function catalogWith(actions: readonly EffectActionDefinition[]): CatalogDefinitions {
    const defs = baseDefinitions();
    return {
      ...defs,
      skills: [
        ...defs.skills,
        ...actions.map((a, i) => asSkill(`SKL_AS_K${i}`, a.effectActionDefinitionId)),
      ],
      units: [unit("UNIT_001", { active: ["SKL_AS1", ...actions.map((_, i) => `SKL_AS_K${i}`)] })],
      effectActions: [...defs.effectActions, ...actions],
    };
  }

  function violationsOf(defs: CatalogDefinitions): readonly CatalogIntegrityViolation[] {
    try {
      buildCatalogIndex(defs);
      return [];
    } catch (error) {
      return (error as CatalogIntegrityError).violations;
    }
  }

  it("UT-CAT-IDX-108 [R-STA-03]: accepts a kindKey group whose definitions agree on stacking and stat", () => {
    const index = buildCatalogIndex(
      catalogWith([
        statModWithKindKey("ACT_ELENA_ATK_UP_HIGH", "KIND_ELENA_ATK_UP"),
        statModWithKindKey("ACT_ELENA_ATK_UP_LOW", "KIND_ELENA_ATK_UP"),
      ]),
    );
    expect(index.effectActions.get("ACT_ELENA_ATK_UP_LOW" as never)?.kindKey).toBe(
      "KIND_ELENA_ATK_UP",
    );
  });

  // 上限は`EffectKindKey`単位で数えるため、鍵を共有する定義が違う`max`を宣言すると
  // 「どの定義で付与しようとしたか」によって同じ保持数の判定が変わる。
  it("UT-CAT-IDX-109 [R-EFF-05]: rejects a kindKey group whose definitions declare different stacking.max values", () => {
    const violations = violationsOf(
      catalogWith([
        statModWithKindKey("ACT_MAX_A", "KIND_SHARED_MAX", { mode: "STACKABLE", max: 3 }),
        statModWithKindKey("ACT_MAX_B", "KIND_SHARED_MAX", { mode: "STACKABLE", max: 5 }),
      ]),
    );
    expect(
      violations.some(
        (v) => v.rule === "INCONSISTENT_EFFECT_KIND_KEY_GROUP" && v.targetId === "ACT_MAX_B",
      ),
    ).toBe(true);
  });

  it("UT-CAT-IDX-110 [R-EFF-05]: accepts a kindKey group whose definitions declare the same stacking.max", () => {
    const index = buildCatalogIndex(
      catalogWith([
        statModWithKindKey("ACT_MAX_A", "KIND_SHARED_MAX", { mode: "STACKABLE", max: 3 }),
        statModWithKindKey("ACT_MAX_B", "KIND_SHARED_MAX", { mode: "STACKABLE", max: 3 }),
      ]),
    );
    expect(index.effectActions.size).toBeGreaterThan(0);
  });

  // 片方が重複あり・片方が重複なしだと、同じグループの一部だけが最強選択に入る。
  it("UT-CAT-IDX-111 [R-STA-03]: rejects a kindKey group mixing STACKABLE and NON_STACKABLE", () => {
    const violations = violationsOf(
      catalogWith([
        statModWithKindKey("ACT_MODE_A", "KIND_SHARED_MODE", { mode: "NON_STACKABLE" }),
        statModWithKindKey("ACT_MODE_B", "KIND_SHARED_MODE", { mode: "STACKABLE" }),
      ]),
    );
    expect(
      violations.some(
        (v) => v.rule === "INCONSISTENT_EFFECT_KIND_KEY_GROUP" && v.targetId === "ACT_MODE_B",
      ),
    ).toBe(true);
  });

  // 最強選択はkindを問わず鍵で絞り込むため、シールド被ダメージ補正が攻撃力補正に
  // 押しのけられたと記録されつつ、吸収計算では掛かってしまう。
  it("UT-CAT-IDX-147 [R-SHD-04]: rejects a NON_STACKABLE kindKey group mixing APPLY_SHIELD_DAMAGE_MOD with another kind", () => {
    const shieldDamageMod = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MIXED_KIND_B",
        kindKey: "KIND_SHARED_MIXED",
        kind: "APPLY_SHIELD_DAMAGE_MOD",
        payload: {
          formula: { kind: "CONSTANT", value: 0.2 },
          stacking: { mode: "NON_STACKABLE" },
          duration: { timeLimit: { unit: "TURN", count: 2 }, dispellable: true },
        },
      },
      "effectAction",
    );
    const violations = violationsOf(
      catalogWith([
        statModWithKindKey("ACT_MIXED_KIND_A", "KIND_SHARED_MIXED", { mode: "NON_STACKABLE" }),
        shieldDamageMod,
      ]),
    );
    expect(
      violations.some(
        (v) =>
          v.rule === "INCONSISTENT_EFFECT_KIND_KEY_GROUP" &&
          v.targetId === "ACT_MIXED_KIND_B" &&
          v.message.includes("kinds differ"),
      ),
    ).toBe(true);
  });

  // 重複なしの与/被ダメージ補正は最強1件を選んでから適用可否を見るため、適用範囲の
  // 異なる補正が同じ鍵にあると、そのヒットに効かない補正が効く補正を押しのける。
  it.each([
    { label: "direction", a: { direction: "OUTGOING" }, b: { direction: "INCOMING" } },
    { label: "damageType", a: { damageType: "PHYSICAL" }, b: { damageType: "EN" } },
    {
      label: "condition",
      a: {},
      b: { condition: { kind: "UNIT_HAS_MARKER", unit: "OPPONENT", markerId: "MARKER_X" } },
    },
  ])(
    "UT-CAT-IDX-148 [R-DMG-04]: rejects a NON_STACKABLE APPLY_DAMAGE_MOD kindKey group whose definitions differ in $label",
    ({ a, b }) => {
      const damageMod = (id: string, overrides: Record<string, unknown>) =>
        createEffectActionDefinition(
          {
            effectActionDefinitionId: id,
            kindKey: "KIND_SHARED_DAMAGE_MOD",
            kind: "APPLY_DAMAGE_MOD",
            payload: {
              direction: "INCOMING",
              damageType: null,
              formula: { kind: "CONSTANT", value: -0.25 },
              stacking: { mode: "NON_STACKABLE" },
              duration: { timeLimit: { unit: "BATTLE", count: 1 }, dispellable: true },
              ...overrides,
            },
          },
          "effectAction",
        );
      const violations = violationsOf(
        catalogWith([damageMod("ACT_DMG_A", a), damageMod("ACT_DMG_B", b)]),
      );
      expect(
        violations.some(
          (v) => v.rule === "INCONSISTENT_EFFECT_KIND_KEY_GROUP" && v.targetId === "ACT_DMG_B",
        ),
      ).toBe(true);
    },
  );

  // ガード（独立倍率）と被ダメージ減少（加算）は別の計算経路に入るため、同じ鍵で最強1件を
  // 選ぶと、一方の経路の補正が他方の経路の補正を押しのける。
  it("UT-CAT-IDX-150 [R-DMG-09]: rejects a NON_STACKABLE APPLY_DAMAGE_MOD kindKey group that mixes guard and non-guard definitions", () => {
    const damageMod = (id: string, guard: boolean) =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: id,
          kindKey: "KIND_SHARED_DAMAGE_MOD",
          kind: "APPLY_DAMAGE_MOD",
          payload: {
            direction: "INCOMING",
            damageType: null,
            formula: { kind: "CONSTANT", value: -0.25 },
            ...(guard ? { guard: true } : {}),
            stacking: { mode: "NON_STACKABLE" },
            duration: { timeLimit: { unit: "BATTLE", count: 1 }, dispellable: true },
          },
        },
        "effectAction",
      );
    const violations = violationsOf(
      catalogWith([damageMod("ACT_DMG_A", false), damageMod("ACT_DMG_B", true)]),
    );
    expect(
      violations.some(
        (v) => v.rule === "INCONSISTENT_EFFECT_KIND_KEY_GROUP" && v.targetId === "ACT_DMG_B",
      ),
    ).toBe(true);
    expect(
      violationsOf(
        catalogWith([damageMod("ACT_DMG_A", true), damageMod("ACT_DMG_B", true)]),
      ).filter((v) => v.rule === "INCONSISTENT_EFFECT_KIND_KEY_GROUP"),
    ).toEqual([]);
  });

  it("UT-CAT-IDX-149 [R-DMG-04]: accepts a NON_STACKABLE APPLY_DAMAGE_MOD kindKey group whose definitions share direction, damageType and condition", () => {
    const damageMod = (id: string, value: number) =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: id,
          kindKey: "KIND_SHARED_DAMAGE_MOD",
          kind: "APPLY_DAMAGE_MOD",
          payload: {
            direction: "INCOMING",
            damageType: null,
            formula: { kind: "CONSTANT", value },
            condition: { kind: "UNIT_HAS_MARKER", unit: "OPPONENT", markerId: "MARKER_X" },
            stacking: { mode: "NON_STACKABLE" },
            duration: { timeLimit: { unit: "BATTLE", count: 1 }, dispellable: true },
          },
        },
        "effectAction",
      );
    expect(
      violationsOf(
        catalogWith([damageMod("ACT_DMG_A", -0.25), damageMod("ACT_DMG_B", -0.4)]),
      ).filter((v) => v.rule === "INCONSISTENT_EFFECT_KIND_KEY_GROUP"),
    ).toEqual([]);
  });

  // 別ステータス・別valueTypeの補正を同種と宣言するのは定義ミスである
  // （攻撃力バフと防御力バフのうち強い方1件だけが有効になってしまう）。
  it.each([
    { label: "stat", a: { stat: "ATTACK" as const }, b: { stat: "DEFENSE" as const } },
    {
      label: "valueType",
      a: { valueType: "RATIO" as const },
      b: { stat: "ATTACK" as const, valueType: "FIXED" as const },
    },
  ])(
    "UT-CAT-IDX-112 [R-STA-03]: rejects a kindKey group whose APPLY_STAT_MOD definitions differ in $label",
    ({ a, b }) => {
      const violations = violationsOf(
        catalogWith([
          statModWithKindKey("ACT_STAT_A", "KIND_SHARED_STAT", a),
          statModWithKindKey("ACT_STAT_B", "KIND_SHARED_STAT", b),
        ]),
      );
      expect(
        violations.some(
          (v) => v.rule === "INCONSISTENT_EFFECT_KIND_KEY_GROUP" && v.targetId === "ACT_STAT_B",
        ),
      ).toBe(true);
    },
  );

  it("UT-CAT-IDX-113 [R-STA-03]: does not group definitions that declare no kindKey, even with identical payloads", () => {
    const noKindKey = (id: string): EffectActionDefinition =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: id,
          kind: "APPLY_STAT_MOD",
          payload: {
            stat: "ATTACK",
            valueType: "RATIO",
            formula: { kind: "CONSTANT", value: 0.35 },
            stacking: { mode: "STACKABLE", max: 3 },
            duration: { timeLimit: { unit: "TURN", count: 2 }, dispellable: true },
          },
        },
        "effectAction",
      );
    const index = buildCatalogIndex(
      catalogWith([noKindKey("ACT_PLAIN_A"), noKindKey("ACT_PLAIN_B")]),
    );
    expect(index.effectActions.get("ACT_PLAIN_A" as never)?.kindKey).toBeUndefined();
  });

  describe("SELECTED_TARGET_STATE placement (R-PS-09) / ATTRIBUTE_ADVANTAGE owner (R-ATR-05)", () => {
    const farthestIsCute = {
      kind: "SELECTED_TARGET_STATE",
      selector: { kind: "SELECT", side: "ENEMY", count: 1, order: ["FARTHEST"] },
      field: "ATTRIBUTE",
      op: "EQ",
      value: "CUTE",
    } as const;
    const rulesOf = (definitions: CatalogDefinitions): readonly string[] => {
      try {
        buildCatalogIndex(definitions);
        return [];
      } catch (error) {
        return (error as CatalogIntegrityError).violations.map((v) => v.rule);
      }
    };
    const withSkill = (skill: SkillDefinition, slot: "active" | "passive") => {
      const defs = baseDefinitions();
      return {
        ...defs,
        skills: [...defs.skills, skill],
        units: [
          unit(
            "UNIT_001",
            slot === "passive"
              ? { passive: [skill.skillDefinitionId] }
              : { active: ["SKL_AS1", skill.skillDefinitionId] },
          ),
        ],
      };
    };

    it("UT-R-PS-09-005: accepts SELECTED_TARGET_STATE in a PS activationCondition, trigger condition, and counterUpdates trigger", () => {
      for (const where of [
        { activationCondition: farthestIsCute },
        { trigger: farthestIsCute },
        { counterUpdateTrigger: farthestIsCute },
      ]) {
        expect(rulesOf(withSkill(psSkillWithCondition("SKL_PS_SEL", where), "passive"))).toEqual(
          [],
        );
      }
    });

    it("UT-R-PS-09-006: rejects SELECTED_TARGET_STATE in an AS/EX activationCondition and in any resolution step condition", () => {
      const asWithActivation = createSkillDefinition({
        skillDefinitionId: "SKL_AS_SEL",
        skillType: "AS",
        cost: { resource: "AP", amount: 1 },
        activationCondition: farthestIsCute,
        resolution: {
          kind: "IMMEDIATE",
          steps: [
            {
              kind: "ACTION",
              target: { kind: "SELF" },
              actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
            },
          ],
        },
        cooldown: { unit: "ACTION", count: 1 },
        traits: {},
        metadata: { displayName: "AS" },
      });
      expect(rulesOf(withSkill(asWithActivation, "active"))).toContain(
        "SELECTED_TARGET_STATE_REQUIRES_PS_TRIGGER",
      );

      const psWithBranch = createSkillDefinition({
        skillDefinitionId: "SKL_PS_BRANCH",
        skillType: "PS",
        cost: { resource: "PP", amount: 1 },
        triggers: [
          {
            eventType: "TurnStarted",
            category: "FACT",
            sourceSelector: "SELF",
            targetSelector: "SELF",
          },
        ],
        resolution: {
          kind: "IMMEDIATE",
          steps: [
            {
              kind: "BRANCH",
              condition: farthestIsCute,
              thenSteps: [
                {
                  kind: "ACTION",
                  target: { kind: "SELF" },
                  actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
                },
              ],
              elseSteps: [],
            },
          ],
        },
        cooldown: { unit: "ACTION", count: 0 },
        traits: {},
        metadata: { displayName: "PS" },
      });
      expect(rulesOf(withSkill(psWithBranch, "passive"))).toContain(
        "SELECTED_TARGET_STATE_REQUIRES_PS_TRIGGER",
      );
    });

    it("UT-R-PS-04-021: accepts TRIGGER_SKILL_USE_HIT only in a PS activationCondition or trigger condition", () => {
      const firstEnemyHit = {
        kind: "TRIGGER_SKILL_USE_HIT",
        target: { kind: "TRIGGER_PRIMARY_TARGET" },
      } as const;
      for (const where of [{ activationCondition: firstEnemyHit }, { trigger: firstEnemyHit }]) {
        expect(
          rulesOf(withSkill(psSkillWithCondition("SKL_PS_HIT", where, "DamageApplied"), "passive")),
        ).toEqual([]);
      }
      expect(
        rulesOf(
          withSkill(
            psSkillWithCondition("SKL_PS_HIT_BAD", { counterUpdateTrigger: firstEnemyHit }),
            "passive",
          ),
        ),
      ).toContain("TRIGGER_SKILL_USE_HIT_REQUIRES_PS_TRIGGER");
      // resolution stepの条件は定義の生成時点で許可kind外として拒否される。
      expect(() =>
        psSkillWithCondition("SKL_PS_HIT_STEP", { targetCondition: firstEnemyHit }),
      ).toThrow(DomainValidationError);
    });

    it("UT-R-PS-04-025: accepts TRIGGER_SKILL_USE_TARGET only in a PS activationCondition or trigger condition, and rejects it in a Memory", () => {
      const receivedBySelf = {
        kind: "TRIGGER_SKILL_USE_TARGET",
        target: { kind: "SELF" },
      } as const;
      for (const where of [{ activationCondition: receivedBySelf }, { trigger: receivedBySelf }]) {
        expect(
          rulesOf(
            withSkill(psSkillWithCondition("SKL_PS_RECEIVED", where, "DamageApplied"), "passive"),
          ),
        ).toEqual([]);
      }
      expect(
        rulesOf(
          withSkill(
            psSkillWithCondition("SKL_PS_RECEIVED_BAD", { counterUpdateTrigger: receivedBySelf }),
            "passive",
          ),
        ),
      ).toContain("TRIGGER_SKILL_USE_HIT_REQUIRES_PS_TRIGGER");
      expect(() =>
        psSkillWithCondition("SKL_PS_RECEIVED_STEP", { targetCondition: receivedBySelf }),
      ).toThrow(DomainValidationError);
      const defs = baseDefinitions();
      expect(
        rulesOf({
          ...defs,
          effectActions: [...defs.effectActions, memoryModifierAction("ACT_MEMORY_STAT_MOD")],
          memories: [
            memoryWithTrigger("MEM_RECEIVED_COND", {
              kind: "TRIGGER_SKILL_USE_TARGET",
              target: { kind: "TRIGGER_TARGET" },
            }),
          ],
        }),
      ).toContain("MEMORY_REQUIRES_SOURCE_UNIT");
    });

    it("UT-R-PS-09-007: rejects SELECTED_TARGET_STATE in an effect's expiration.conditions (a holder-scoped expiry, not a PS activation check)", () => {
      const action = createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_EXPIRING",
          kind: "APPLY_STAT_MOD",
          payload: {
            stat: "ATTACK",
            valueType: "FIXED",
            formula: { kind: "CONSTANT", value: 20 },
            stacking: { mode: "STACKABLE" },
            duration: {
              timeLimit: { unit: "BATTLE", count: 1 },
              dispellable: true,
              expiration: { conditions: [farthestIsCute] },
            },
          },
        },
        "effectAction",
      );
      const defs = baseDefinitions();
      expect(
        rulesOf({
          ...defs,
          skills: [...defs.skills, asSkill("SKL_AS2", "ACT_EXPIRING")],
          units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
          effectActions: [...defs.effectActions, action],
        }),
      ).toContain("SELECTED_TARGET_STATE_REQUIRES_PS_TRIGGER");
    });

    it("UT-R-PS-09-009: rejects SELECTED_TARGET_STATE in an effect's duration.counterUpdates trigger (an AppliedEffect-scoped counter, not a PS activation check)", () => {
      const action = createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_COUNTING",
          kind: "APPLY_STAT_MOD",
          payload: {
            stat: "ATTACK",
            valueType: "FIXED",
            formula: { kind: "CONSTANT", value: 20 },
            stacking: { mode: "STACKABLE" },
            duration: {
              timeLimit: { unit: "BATTLE", count: 1 },
              dispellable: true,
              counterUpdates: [
                {
                  kind: "INCREMENT",
                  counter: "EFF_TEST_COUNT",
                  scope: "APPLIED_EFFECT",
                  trigger: {
                    eventType: "TurnStarted",
                    category: "FACT",
                    sourceSelector: "SELF",
                    targetSelector: "SELF",
                    condition: farthestIsCute,
                  },
                  amount: 1,
                },
              ],
            },
          },
        },
        "effectAction",
      );
      const defs = baseDefinitions();
      expect(
        rulesOf({
          ...defs,
          skills: [...defs.skills, asSkill("SKL_AS2", "ACT_COUNTING")],
          units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
          effectActions: [...defs.effectActions, action],
        }),
      ).toContain("SELECTED_TARGET_STATE_REQUIRES_PS_TRIGGER");
    });

    it("UT-R-ATR-05-011: rejects ATTRIBUTE_ADVANTAGE and SELECTED_TARGET_STATE in a Memory trigger condition (no attacking / selecting unit, R-MEM-04)", () => {
      const defs = baseDefinitions();
      for (const condition of [
        { kind: "ATTRIBUTE_ADVANTAGE", target: { kind: "TRIGGER_SOURCE" } },
        farthestIsCute,
      ] as const) {
        expect(
          rulesOf({
            ...defs,
            effectActions: [...defs.effectActions, memoryModifierAction("ACT_MEMORY_STAT_MOD")],
            memories: [memoryWithTrigger("MEM_OWNERLESS", condition)],
          }),
        ).toContain("MEMORY_REQUIRES_SOURCE_UNIT");
      }
    });

    it("UT-R-MEM-04-006: rejects TARGET_STATE field SIDE in a Memory trigger condition (the side is relative to an owner unit)", () => {
      const defs = baseDefinitions();
      expect(
        rulesOf({
          ...defs,
          effectActions: [...defs.effectActions, memoryModifierAction("ACT_MEMORY_STAT_MOD")],
          memories: [
            memoryWithTrigger("MEM_SIDE", {
              kind: "TARGET_STATE",
              target: { kind: "TRIGGER_SOURCE" },
              field: "SIDE",
              op: "EQ",
              value: "ALLY",
            }),
          ],
        }),
      ).toContain("MEMORY_REQUIRES_SOURCE_UNIT");
    });

    it("UT-R-FUP-01-020 [R-FUP-01, R-MEM-04]: rejects a Memory granting APPLY_FOLLOW_UP_ATTACK (its base damage is the granting unit's attack)", () => {
      const defs = baseDefinitions();
      expect(
        rulesOf({
          ...defs,
          effectActions: [...defs.effectActions, followUpAttackAction("ACT_MEMORY_FOLLOW_UP")],
          memories: [memoryWithTrigger("MEM_FOLLOW_UP", { kind: "TRUE" }, "ACT_MEMORY_FOLLOW_UP")],
        }),
      ).toContain("MEMORY_REQUIRES_SOURCE_UNIT");
    });

    it("UT-R-PS-04-022: rejects TRIGGER_PRIMARY_TARGET / TRIGGER_SKILL_USE_HIT in a Memory, both in the trigger condition and as an EffectSequence target (the primary enemy is relative to an owner unit, R-MEM-04)", () => {
      const defs = baseDefinitions();
      const withMemory = (memory: ReturnType<typeof createMemoryDefinition>) =>
        rulesOf({
          ...defs,
          effectActions: [...defs.effectActions, memoryModifierAction("ACT_MEMORY_STAT_MOD")],
          memories: [memory],
        });
      for (const condition of [
        {
          kind: "TARGET_STATE",
          target: { kind: "TRIGGER_PRIMARY_TARGET" },
          field: "IS_ALIVE",
          op: "EQ",
          value: true,
        },
        { kind: "TRIGGER_SKILL_USE_HIT", target: { kind: "TRIGGER_TARGET" } },
      ] as const) {
        expect(withMemory(memoryWithTrigger("MEM_PRIMARY_COND", condition))).toContain(
          "MEMORY_REQUIRES_SOURCE_UNIT",
        );
      }
      const targeting = createMemoryDefinition({
        memoryDefinitionId: "MEM_PRIMARY_TARGET",
        triggeredEffects: [
          {
            trigger: {
              eventType: "SkillUseCompleted",
              category: "FACT",
              sourceSelector: "ALLY",
              targetSelector: "ENEMY",
            },
            effectSequence: {
              steps: [
                {
                  kind: "ACTION",
                  target: { kind: "TRIGGER_PRIMARY_TARGET" },
                  actions: [{ effectActionDefinitionId: "ACT_MEMORY_STAT_MOD" }],
                },
              ],
            },
          },
        ],
        metadata: { displayName: "MEM_PRIMARY_TARGET" },
      });
      expect(withMemory(targeting)).toContain("MEMORY_REQUIRES_SOURCE_UNIT");
    });
  });
});

describe("HIT_CONDITION_WITHOUT_PRECEDING_DAMAGE: actions[].hitCondition (R-SKL-06 #4a)", () => {
  function buildWith(steps: readonly EffectStepDefinitionInput[]) {
    const defs = baseDefinitions();
    const skill = createSkillDefinition({
      skillDefinitionId: "SKL_AS2",
      skillType: "AS",
      cost: { resource: "AP", amount: 1 },
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          {
            targetBindingId: "TGT_ENEMY",
            selector: { kind: "SELECT", side: "ENEMY", count: 1, order: ["DEFAULT"] },
          },
        ],
        ...(namesAttack(steps) ? { attacks: [attackOn("TGT_ENEMY", { count: 1 })] } : {}),
        steps,
      },
      cooldown: { unit: "ACTION", count: 1 },
      traits: {},
      metadata: { displayName: "hitCondition AS" },
    });
    return () =>
      buildCatalogIndex({
        ...defs,
        skills: [...defs.skills, skill],
        effectActions: [...defs.effectActions, statModAction("ACT_ATK_DOWN")],
        units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
      });
  }
  const enemy = { kind: "BINDING", targetBindingId: "TGT_ENEMY" } as const;

  it("UT-CAT-IDX-127 [R-SKL-06]: accepts a hitCondition referencing a DAMAGE that precedes it in the same ACTION", () => {
    expect(
      buildWith([
        {
          kind: "ACTION",
          target: enemy,
          actions: [
            { effectActionDefinitionId: "ACT_DAMAGE_1", attackKey: "MAIN" },
            {
              effectActionDefinitionId: "ACT_ATK_DOWN",
              hitCondition: { effectActionDefinitionIds: ["ACT_DAMAGE_1"] },
            },
          ],
        },
      ]),
    ).not.toThrow();
  });

  it("UT-CAT-IDX-128 [R-SKL-06]: rejects a hitCondition whose DAMAGE is only resolved after it", () => {
    expect(
      buildWith([
        {
          kind: "ACTION",
          target: enemy,
          actions: [
            {
              effectActionDefinitionId: "ACT_ATK_DOWN",
              hitCondition: { effectActionDefinitionIds: ["ACT_DAMAGE_1"] },
            },
            { effectActionDefinitionId: "ACT_DAMAGE_1" },
          ],
        },
      ]),
    ).toThrowError(/HIT_CONDITION_WITHOUT_PRECEDING_DAMAGE/);
  });

  it("UT-CAT-IDX-129 [R-SKL-06]: rejects a hitCondition referencing a non-DAMAGE EffectAction", () => {
    expect(
      buildWith([
        {
          kind: "ACTION",
          target: enemy,
          actions: [
            { effectActionDefinitionId: "ACT_ATK_DOWN" },
            {
              effectActionDefinitionId: "ACT_DAMAGE_1",
              hitCondition: { effectActionDefinitionIds: ["ACT_ATK_DOWN"] },
            },
          ],
        },
      ]),
    ).toThrowError(/TYPE_MISMATCH/);
  });

  it("UT-CAT-IDX-133 [R-SKL-06, R-SKL-08]: an ACTION whose every action carries hitCondition does not definitely record a result for a later LAST_RESULT", () => {
    expect(
      buildWith([
        {
          kind: "BRANCH",
          condition: {
            kind: "TARGET_STATE",
            target: enemy,
            field: "HP_RATIO",
            op: "GTE",
            value: 0.5,
          },
          thenSteps: [
            {
              kind: "ACTION",
              target: enemy,
              actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
            },
          ],
          elseSteps: [],
        },
        {
          kind: "ACTION",
          target: enemy,
          actions: [
            {
              effectActionDefinitionId: "ACT_ATK_DOWN",
              hitCondition: { effectActionDefinitionIds: ["ACT_DAMAGE_1"] },
            },
          ],
        },
        {
          kind: "BRANCH",
          condition: { kind: "LAST_RESULT", field: "resultKind", op: "EQ", value: "APPLIED" },
          thenSteps: [],
          elseSteps: [],
        },
      ]),
    ).toThrowError(/MISSING_PRECEDING_RESULT/);
  });

  it("UT-CAT-IDX-134 [R-SKL-06, R-HEAL-01]: rejects a distributed HEAL whose hitCondition references a DAMAGE in the same ACTION, but accepts it from a later ACTION", () => {
    const evenHeal = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_EVEN_HEAL",
        kind: "HEAL",
        payload: { formula: { kind: "CONSTANT", value: 100 }, distribution: "EVEN" },
      },
      "effectAction",
    );
    const build = (steps: readonly EffectStepDefinitionInput[]) => {
      const defs = baseDefinitions();
      return () =>
        buildCatalogIndex({
          ...defs,
          skills: [
            ...defs.skills,
            createSkillDefinition({
              skillDefinitionId: "SKL_AS2",
              skillType: "AS",
              cost: { resource: "AP", amount: 1 },
              resolution: {
                kind: "IMMEDIATE",
                targetBindings: [
                  {
                    targetBindingId: "TGT_ENEMY",
                    selector: { kind: "SELECT", side: "ENEMY", count: 2, order: ["DEFAULT"] },
                  },
                ],
                attacks: [attackOn("TGT_ENEMY", { count: 2 })],
                steps,
              },
              cooldown: { unit: "ACTION", count: 1 },
              traits: {},
              metadata: { displayName: "distribution AS" },
            }),
          ],
          effectActions: [...defs.effectActions, evenHeal],
          units: [unit("UNIT_001", { active: ["SKL_AS1", "SKL_AS2"] })],
        });
    };
    const heal = {
      effectActionDefinitionId: "ACT_EVEN_HEAL",
      hitCondition: { effectActionDefinitionIds: ["ACT_DAMAGE_1"] },
    };
    const damage = { effectActionDefinitionId: "ACT_DAMAGE_1", attackKey: "MAIN" };

    expect(build([{ kind: "ACTION", target: enemy, actions: [damage, heal] }])).toThrowError(
      /UNSUPPORTED_HIT_CONDITION_DISTRIBUTION/,
    );
    expect(
      build([
        { kind: "ACTION", target: enemy, actions: [damage] },
        { kind: "ACTION", target: enemy, actions: [heal] },
      ]),
    ).not.toThrow();
  });

  it("UT-CAT-IDX-130 [R-SKL-06]: rejects a hitCondition referencing an undefined EffectAction", () => {
    expect(
      buildWith([
        {
          kind: "ACTION",
          target: enemy,
          actions: [
            { effectActionDefinitionId: "ACT_DAMAGE_1" },
            {
              effectActionDefinitionId: "ACT_ATK_DOWN",
              hitCondition: { effectActionDefinitionIds: ["ACT_MISSING"] },
            },
          ],
        },
      ]),
    ).toThrowError(/DANGLING_REFERENCE/);
  });
});

describe("DAMAGE hitConfirmedEffects references (R-DMG-05 #2a)", () => {
  function damageWithHitConfirmed(id: string, referencedId: string): EffectActionDefinition {
    return createEffectActionDefinition(
      {
        effectActionDefinitionId: id,
        kind: "DAMAGE",
        payload: {
          damageType: "PHYSICAL",
          formula: { kind: "SKILL_POWER", power: 1 },
          hitConfirmedEffects: [{ effectActionDefinitionId: referencedId }],
        },
      },
      "effectAction",
    );
  }

  function build(extra: readonly EffectActionDefinition[]) {
    const defs = baseDefinitions();
    return () => buildCatalogIndex({ ...defs, effectActions: [...defs.effectActions, ...extra] });
  }

  it("UT-CAT-IDX-131 [R-DMG-05]: accepts hitConfirmedEffects referencing an APPLY_STAT_MOD", () => {
    expect(
      build([damageWithHitConfirmed("ACT_DMG_HC", "ACT_HC_MOD"), statModAction("ACT_HC_MOD")]),
    ).not.toThrow();
  });

  it("UT-CAT-IDX-132 [R-DMG-05]: rejects hitConfirmedEffects referencing a missing or unsupported EffectAction", () => {
    expect(build([damageWithHitConfirmed("ACT_DMG_HC", "ACT_MISSING")])).toThrowError(
      /DANGLING_REFERENCE/,
    );
    expect(build([damageWithHitConfirmed("ACT_DMG_HC", "ACT_DAMAGE_1")])).toThrowError(
      /TYPE_MISMATCH/,
    );
  });
});

describe("DAMAGE selfMarkerHits references (R-SKL-03)", () => {
  function build(referencedId: string, extra: readonly EffectActionDefinition[] = []) {
    const defs = baseDefinitions();
    const damage = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_DMG_GIFT",
        kind: "DAMAGE",
        payload: {
          damageType: "PHYSICAL",
          formula: { kind: "SKILL_POWER", power: 1 },
          selfMarkerHits: {
            markerId: "MARKER_GIFT",
            formula: { kind: "SKILL_POWER", power: 0.5 },
            max: 2,
            precedingEffects: [{ effectActionDefinitionId: referencedId }],
          },
        },
      },
      "effectAction",
    );
    const marker = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_GIFT",
        kind: "APPLY_MARKER",
        payload: {
          markerId: "MARKER_GIFT",
          stack: { policy: "ADD", max: null },
          duration: { dispellable: true, linkedEffectGroupId: null },
        },
      },
      "effectAction",
    );
    return () =>
      buildCatalogIndex({
        ...defs,
        effectActions: [...defs.effectActions, damage, marker, ...extra],
      });
  }

  it("UT-CAT-IDX-168 [R-SKL-03]: accepts precedingEffects referencing an APPLY_STAT_MOD", () => {
    expect(build("ACT_GIFT_MOD", [statModAction("ACT_GIFT_MOD")])).not.toThrow();
  });

  it("UT-CAT-IDX-169 [R-SKL-03]: rejects precedingEffects referencing a missing or unsupported EffectAction", () => {
    expect(build("ACT_MISSING")).toThrowError(/DANGLING_REFERENCE/);
    expect(build("ACT_DAMAGE_1")).toThrowError(/TYPE_MISMATCH/);
  });
});

describe("UNSUPPORTED_HIT_CONDITION_SCOPE: hitCondition.scope TRIGGER_SKILL_USE (R-SKL-06 #4a)", () => {
  function triggerScopedSkill(skillType: "AS" | "PS"): SkillDefinition {
    return createSkillDefinition({
      skillDefinitionId: "SKL_TRIGGER_HIT",
      skillType,
      cost: skillType === "PS" ? { resource: "PP", amount: 1 } : { resource: "AP", amount: 1 },
      ...(skillType === "PS"
        ? {
            triggers: [
              {
                eventType: "SkillUseCompleted",
                category: "FACT",
                sourceSelector: "SELF",
                targetSelector: "ENEMY",
              },
            ],
          }
        : {}),
      resolution: {
        kind: "IMMEDIATE",
        steps: [
          {
            kind: "ACTION",
            target: skillType === "PS" ? { kind: "TRIGGER_TARGET" } : { kind: "SELF" },
            actions: [
              {
                effectActionDefinitionId: "ACT_ATK_DOWN",
                hitCondition: { scope: "TRIGGER_SKILL_USE" },
              },
            ],
          },
        ],
      },
      cooldown: { unit: "ACTION", count: 1 },
      traits: {},
      metadata: { displayName: "trigger-scoped hitCondition" },
    });
  }
  function build(skillType: "AS" | "PS") {
    const defs = baseDefinitions();
    return () =>
      buildCatalogIndex({
        ...defs,
        skills: [...defs.skills, triggerScopedSkill(skillType)],
        effectActions: [...defs.effectActions, statModAction("ACT_ATK_DOWN")],
        units: [
          unit("UNIT_001", {
            ...(skillType === "PS"
              ? { passive: ["SKL_TRIGGER_HIT"] }
              : { active: ["SKL_AS1", "SKL_TRIGGER_HIT"] }),
          }),
        ],
      });
  }

  it("UT-CAT-IDX-135 [R-SKL-06]: accepts scope TRIGGER_SKILL_USE on a PS", () => {
    expect(build("PS")).not.toThrow();
  });

  it("UT-CAT-IDX-136 [R-SKL-06]: rejects scope TRIGGER_SKILL_USE outside a PS, which has no triggering skill use", () => {
    expect(build("AS")).toThrowError(/UNSUPPORTED_HIT_CONDITION_SCOPE/);
  });
});

describe("TRIGGER_SKILL_USE_DAMAGE_REQUIRES_PS_SKILL: 契機スキル使用の合計はPSだけが読める（R-SKL-08）", () => {
  const counterAction = createEffectActionDefinition(
    {
      effectActionDefinitionId: "ACT_COUNTER_TOTAL",
      kind: "DAMAGE",
      payload: {
        damageType: "PHYSICAL",
        formula: {
          kind: "DAMAGE_RECEIVED_RATIO",
          sourceResult: "TRIGGER_SKILL_USE_DAMAGE_RECEIVED",
          ratio: 1,
        },
      },
    },
    "effectAction",
  );
  function build(skillType: "AS" | "PS") {
    const defs = baseDefinitions();
    const resolved =
      skillType === "PS"
        ? createSkillDefinition({
            skillDefinitionId: "SKL_COUNTER_TOTAL",
            skillType: "PS",
            cost: { resource: "PP", amount: 1 },
            triggers: [
              {
                eventType: "DamageApplied",
                category: "FACT",
                sourceSelector: "ENEMY",
                targetSelector: "SELF",
              },
            ],
            resolution: {
              kind: "IMMEDIATE",
              attacks: [
                { attackKey: "MAIN", attackType: "SINGLE", origin: { kind: "TRIGGER_SOURCE" } },
              ],
              steps: [
                {
                  kind: "ACTION",
                  target: { kind: "TRIGGER_SOURCE" },
                  actions: [{ effectActionDefinitionId: "ACT_COUNTER_TOTAL", attackKey: "MAIN" }],
                },
              ],
            },
            cooldown: { unit: "ACTION", count: 0 },
            traits: {},
            metadata: { displayName: "PS" },
          })
        : asSkill("SKL_COUNTER_TOTAL", "ACT_COUNTER_TOTAL", { isAttack: true });
    return () =>
      buildCatalogIndex({
        ...defs,
        skills: [...defs.skills, resolved],
        effectActions: [...defs.effectActions, counterAction],
        units: [
          unit("UNIT_001", {
            ...(skillType === "PS"
              ? { passive: ["SKL_COUNTER_TOTAL"] }
              : { active: ["SKL_AS1", "SKL_COUNTER_TOTAL"] }),
          }),
        ],
      });
  }

  it("UT-CAT-IDX-137 [R-SKL-08]: accepts sourceResult TRIGGER_SKILL_USE_DAMAGE_RECEIVED in a PS", () => {
    expect(build("PS")).not.toThrow();
  });

  it("UT-CAT-IDX-138 [R-SKL-08]: rejects sourceResult TRIGGER_SKILL_USE_DAMAGE_RECEIVED in an AS, which has no triggering skill use", () => {
    expect(build("AS")).toThrowError(/TRIGGER_SKILL_USE_DAMAGE_REQUIRES_PS_SKILL/);
  });

  const lowDamage = {
    kind: "TRIGGER_SKILL_USE_DAMAGE",
    field: "DEALT",
    op: "LTE",
    value: 10,
  } as const;
  function conditionedSkill(
    skillType: "AS" | "PS",
    where: "step" | "trigger" | "activation",
  ): () => unknown {
    const skill = createSkillDefinition({
      skillDefinitionId: "SKL_LOW_DAMAGE",
      skillType,
      cost: skillType === "PS" ? { resource: "PP", amount: 1 } : { resource: "AP", amount: 1 },
      ...(skillType === "PS"
        ? {
            triggers: [
              {
                eventType: "DamageApplied",
                category: "FACT",
                sourceSelector: "SELF",
                targetSelector: "ENEMY",
                ...(where === "trigger" ? { condition: lowDamage } : {}),
              },
            ],
          }
        : {}),
      ...(where === "activation" ? { activationCondition: lowDamage } : {}),
      resolution: {
        kind: "IMMEDIATE",
        steps: [
          {
            kind: "ACTION",
            target: { kind: "SELF" },
            ...(where === "step" ? { stepCondition: lowDamage } : {}),
            actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
          },
        ],
      },
      cooldown: { unit: "ACTION", count: 0 },
      traits: {},
      metadata: { displayName: "low damage" },
    });
    const defs = baseDefinitions();
    return () =>
      buildCatalogIndex({
        ...defs,
        skills: [...defs.skills, skill],
        units: [
          unit("UNIT_001", {
            ...(skillType === "PS"
              ? { passive: ["SKL_LOW_DAMAGE"] }
              : { active: ["SKL_AS1", "SKL_LOW_DAMAGE"] }),
          }),
        ],
      });
  }

  it("UT-CAT-IDX-139 [R-SKL-08]: accepts a TRIGGER_SKILL_USE_DAMAGE stepCondition in a PS resolution step", () => {
    expect(conditionedSkill("PS", "step")).not.toThrow();
  });

  it("UT-CAT-IDX-140 [R-SKL-08]: rejects TRIGGER_SKILL_USE_DAMAGE outside a PS resolution step (AS step, PS trigger, PS activationCondition), where the original attack's total is not settled", () => {
    for (const [skillType, where] of [
      ["AS", "step"],
      ["PS", "trigger"],
      ["PS", "activation"],
    ] as const) {
      expect(conditionedSkill(skillType, where)).toThrowError(
        /TRIGGER_SKILL_USE_DAMAGE_REQUIRES_PS_SKILL/,
      );
    }
  });
});

describe("TRIGGER_SKILL_USE_BINDING_UNSUPPORTED_TRIGGER: 契機スキル使用に結ぶ効果は進行中の攻撃を契機にするPSだけが付与できる（R-EFF-04）", () => {
  function boundGuard(dispellable: boolean) {
    return createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_BOUND_GUARD",
        kind: "APPLY_DAMAGE_MOD",
        payload: {
          direction: "INCOMING",
          guard: true,
          damageType: null,
          formula: { kind: "CONSTANT", value: -0.2 },
          stacking: { mode: "NON_STACKABLE" },
          duration: {
            dispellable,
            timeLimit: { unit: "SKILL_USE", count: 1, countTriggerSkillUse: true },
            consumption: { kind: "NEXT_INCOMING_ATTACK", maxCount: 1 },
          },
        },
      },
      "effectAction",
    );
  }
  function guardPassive(
    eventType: string,
    category: "FACT" | "TIMING",
    actionId = "ACT_BOUND_GUARD",
  ): SkillDefinition {
    return createSkillDefinition({
      skillDefinitionId: "SKL_BOUND_GUARD",
      skillType: "PS",
      cost: { resource: "PP", amount: 1 },
      triggers: [{ eventType, category, sourceSelector: "ENEMY", targetSelector: "SELF" }],
      resolution: {
        kind: "IMMEDIATE",
        steps: [
          {
            kind: "ACTION",
            target: { kind: "SELF" },
            actions: [{ effectActionDefinitionId: actionId }],
          },
        ],
      },
      cooldown: { unit: "ACTION", count: 0 },
      traits: {},
      metadata: { displayName: "bound guard" },
    });
  }
  function buildWith(
    skill: SkillDefinition,
    slot: "passive" | "active",
    extraActions: readonly EffectActionDefinition[] = [],
  ) {
    const defs = baseDefinitions();
    return () =>
      buildCatalogIndex({
        ...defs,
        skills: [...defs.skills, skill],
        effectActions: [...defs.effectActions, boundGuard(true), ...extraActions],
        units: [
          unit("UNIT_001", {
            ...(slot === "passive"
              ? { passive: ["SKL_BOUND_GUARD"] }
              : { active: ["SKL_AS1", "SKL_BOUND_GUARD"] }),
          }),
        ],
      });
  }

  it("UT-CAT-IDX-151 [R-EFF-04]: accepts a countTriggerSkillUse effect granted by a PS triggered by UnitBeingAttacked, whose attack is still in progress", () => {
    expect(buildWith(guardPassive("UnitBeingAttacked", "TIMING"), "passive")).not.toThrow();
  });

  it("UT-CAT-IDX-152 [R-EFF-04]: rejects a countTriggerSkillUse effect granted by a PS triggered by SkillUseCompleted, whose skill use has already ended and could never expire the effect", () => {
    expect(buildWith(guardPassive("SkillUseCompleted", "FACT"), "passive")).toThrowError(
      /TRIGGER_SKILL_USE_BINDING_UNSUPPORTED_TRIGGER/,
    );
  });

  it("UT-CAT-IDX-153 [R-EFF-04]: rejects a countTriggerSkillUse effect granted by an AS or a Memory, which have no triggering skill use", () => {
    expect(buildWith(asSkill("SKL_BOUND_GUARD", "ACT_BOUND_GUARD"), "active")).toThrowError(
      /TRIGGER_SKILL_USE_BINDING_UNSUPPORTED_TRIGGER/,
    );
    const defs = baseDefinitions();
    expect(() =>
      buildCatalogIndex({
        ...defs,
        effectActions: [...defs.effectActions, boundGuard(false)],
        memories: [...defs.memories, memoryUsing("MEM_BOUND_GUARD", "ACT_BOUND_GUARD")],
      }),
    ).toThrowError(/TRIGGER_SKILL_USE_BINDING_UNSUPPORTED_TRIGGER/);
  });

  const damageGrantingGuard = createEffectActionDefinition(
    {
      effectActionDefinitionId: "ACT_DAMAGE_GRANTING_GUARD",
      kind: "DAMAGE",
      payload: {
        damageType: "PHYSICAL",
        formula: { kind: "SKILL_POWER", power: 1 },
        hitConfirmedEffects: [{ effectActionDefinitionId: "ACT_BOUND_GUARD" }],
      },
    },
    "effectAction",
  );

  it("UT-CAT-IDX-154 [R-EFF-04, R-DMG-05]: judges a grant through DAMAGE hitConfirmedEffects by the granting PS's trigger, since it is granted while the PS resolves", () => {
    expect(
      buildWith(
        guardPassive("UnitBeingAttacked", "TIMING", "ACT_DAMAGE_GRANTING_GUARD"),
        "passive",
        [damageGrantingGuard],
      ),
    ).not.toThrow();
    expect(
      buildWith(guardPassive("SkillUseCompleted", "FACT", "ACT_DAMAGE_GRANTING_GUARD"), "passive", [
        damageGrantingGuard,
      ]),
    ).toThrowError(/TRIGGER_SKILL_USE_BINDING_UNSUPPORTED_TRIGGER/);
  });

  it("UT-CAT-IDX-155 [R-EFF-04, R-FUP-01]: rejects a countTriggerSkillUse effect granted on a follow-up hit (onHitEffects or the singular onHitEffect), which happens in a later attack than the one that triggered the PS granting the follow-up", () => {
    for (const followUp of [
      followUpAttackAction("ACT_FUP_GRANTING_GUARD", { onHitEffectIds: ["ACT_BOUND_GUARD"] }),
      followUpAttackAction("ACT_FUP_GRANTING_GUARD", { onHitEffectId: "ACT_BOUND_GUARD" }),
    ]) {
      expect(
        buildWith(
          guardPassive("UnitBeingAttacked", "TIMING", "ACT_FUP_GRANTING_GUARD"),
          "passive",
          [followUp],
        ),
      ).toThrowError(/TRIGGER_SKILL_USE_BINDING_UNSUPPORTED_TRIGGER/);
    }
  });

  it("UT-CAT-IDX-156 [R-EFF-04, R-FUP-01]: accepts the same PS granting a follow-up buff whose on-hit effect is not bound to the triggering skill use", () => {
    expect(
      buildWith(guardPassive("UnitBeingAttacked", "TIMING", "ACT_FUP_PLAIN"), "passive", [
        followUpAttackAction("ACT_FUP_PLAIN", {}),
      ]),
    ).not.toThrow();
  });
});
