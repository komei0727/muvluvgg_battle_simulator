import { describe, expect, it } from "vitest";
import { createEffectActionDefinition } from "../definitions/effect-action-definition-factory.js";
import type { EffectActionDefinition } from "../definitions/effect-action-definition.js";
import type { ConditionDefinitionInput } from "../definitions/condition-definition.js";
import type { EffectSequenceInput } from "../definitions/effect-sequence.js";
import { createMemoryDefinition, type MemoryDefinition } from "../definitions/memory-definition.js";
import {
  createSkillDefinition,
  type SkillDefinition,
  type SkillDefinitionInput,
} from "../definitions/skill-definition.js";
import type { TriggerDefinitionInput } from "../definitions/trigger-definition.js";
import {
  buildCatalogIndex,
  CatalogIntegrityError,
  type CatalogDefinitions,
} from "./catalog-integrity.js";

/** 契機イベントの役割（回復リンクの転送元）を指す条件・対象・計算式の読込時検査。 */
const TRANSFER_FROM = { kind: "TRIGGER_UNIT", role: "TRANSFER_FROM" } as const;
const TRUE: ConditionDefinitionInput = { kind: "TRUE" };
const DURATION = { dispellable: true, linkedEffectGroupId: null } as const;
const FROM_MAX_HP = { kind: "MAX_HP_RATIO", source: TRANSFER_FROM, ratio: 0.1 } as const;
const CONSTANT = { kind: "CONSTANT", value: 1 } as const;

const NOT_GUARANTEED = "EVENT_UNIT_ROLE_NOT_GUARANTEED";
const UNSUPPORTED = "EVENT_UNIT_REFERENCE_UNSUPPORTED";

const relation = (value: string): ConditionDefinitionInput => ({
  kind: "EVENT_UNIT",
  role: "TRANSFER_FROM",
  relation: value,
});
const isAlive: ConditionDefinitionInput = {
  kind: "TARGET_STATE",
  target: TRANSFER_FROM,
  field: "IS_ALIVE",
  op: "EQ",
  value: true,
};
const holdsBuff = (overrides: object = {}): ConditionDefinitionInput => ({
  kind: "TARGET_HAS_EFFECT",
  target: { kind: "TRIGGER_TARGET" },
  categories: ["BUFF"],
  ...overrides,
});
const countsDebuffs = (overrides: object = {}): ConditionDefinitionInput => ({
  kind: "TARGET_EFFECT_COUNT",
  target: TRANSFER_FROM,
  categories: ["DEBUFF"],
  op: "GTE",
  value: 2,
  ...overrides,
});
const holdsMarker: ConditionDefinitionInput = {
  kind: "TARGET_HAS_MARKER",
  target: TRANSFER_FROM,
  markerId: "MARKER_KNOWN",
};

function effect(id: string, kind: string, payload: object): EffectActionDefinition {
  return createEffectActionDefinition(
    { effectActionDefinitionId: id, kind, payload } as never,
    "effectAction",
  );
}
const heal = (formula: object) =>
  effect("ACT_TESTED", "HEAL", { formula, overheal: "DISCARD", distribution: "NONE" });
const statMod = (id: string, formula: object) =>
  effect(id, "APPLY_STAT_MOD", {
    stat: "ATTACK",
    valueType: "FIXED",
    stacking: { mode: "STACKABLE", max: null },
    formula,
    duration: DURATION,
  });
const BASE_EFFECTS = [
  effect("ACT_MARKER", "APPLY_MARKER", {
    markerId: "MARKER_KNOWN",
    stack: { policy: "ADD", max: null },
    duration: { ...DURATION, dispellable: false },
  }),
];

const trigger = (
  eventType: string,
  condition: ConditionDefinitionInput = TRUE,
): TriggerDefinitionInput => ({
  eventType,
  sourceSelector: "ANY",
  targetSelector: "ANY",
  condition,
});
const transferred = (condition?: ConditionDefinitionInput) =>
  trigger("HealingTransferred", condition);

const act = (id: string, target: object = { kind: "SELF" }): EffectSequenceInput["steps"][number] =>
  ({
    kind: "ACTION",
    target,
    actions: [{ effectActionDefinitionId: id }],
  }) as EffectSequenceInput["steps"][number];

type Sequence = Partial<EffectSequenceInput>;

function skill(
  skillType: "AS" | "PS",
  overrides: Partial<SkillDefinitionInput> = {},
  sequence: Sequence = {},
): SkillDefinition {
  return createSkillDefinition({
    skillDefinitionId: "SKL_TESTED",
    skillType,
    cost: { resource: skillType === "PS" ? "PP" : "AP", amount: 1 },
    ...(skillType === "PS" ? { triggers: [transferred()] } : {}),
    resolution: { kind: "IMMEDIATE", steps: [act("ACT_MARKER")], ...sequence },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: "SKL_TESTED" },
    ...overrides,
  });
}
const ps = (triggers: readonly TriggerDefinitionInput[], sequence: Sequence = {}) =>
  skill("PS", { triggers }, sequence);

function memory(eventTrigger: TriggerDefinitionInput, sequence: Sequence = {}): MemoryDefinition {
  return createMemoryDefinition({
    memoryDefinitionId: "MEM_TESTED",
    triggeredEffects: [
      {
        trigger: eventTrigger,
        effectSequence: { steps: [act("ACT_MARKER", { kind: "TRIGGER_TARGET" })], ...sequence },
      },
    ],
    metadata: { displayName: "MEM_TESTED" },
  });
}

function rulesOf(definitions: Partial<CatalogDefinitions>): string[] {
  try {
    buildCatalogIndex({
      units: [],
      skills: definitions.skills ?? [],
      effectActions: [...BASE_EFFECTS, ...(definitions.effectActions ?? [])],
      memories: definitions.memories ?? [],
    });
    return [];
  } catch (error) {
    if (error instanceof CatalogIntegrityError) {
      return error.violations.map(({ rule }) => rule);
    }
    throw error;
  }
}

const boundTo = (selector: object): Sequence =>
  ({
    targetBindings: [{ targetBindingId: "TGT_MAIN", selector }],
    steps: [act("ACT_MARKER", { kind: "BINDING", targetBindingId: "TGT_MAIN" })],
  }) as unknown as Sequence;
const AS_CANDIDATE = boundTo(TRANSFER_FROM);
const AS_BASE = boundTo({
  kind: "BINDING_DERIVED",
  base: TRANSFER_FROM,
  area: { kind: "ADJACENT_ORTHOGONAL" },
});
const AS_STEP_TARGET: Sequence = { steps: [act("ACT_MARKER", TRANSFER_FROM)] };

describe("契機イベントの役割を参照する定義の読込時検査", () => {
  it("UT-CAT-EVU-001 [R-HEAL-04]: PSは転送元との4種類の関係を条件にでき、他のイベントへの指定は拒否する", () => {
    for (const value of ["SELF", "ALLY", "OTHER_ALLY", "ENEMY"]) {
      expect(rulesOf({ skills: [ps([transferred(relation(value))])] })).toEqual([]);
      expect(rulesOf({ skills: [ps([trigger("HealApplied", relation(value))])] })).toEqual([
        NOT_GUARANTEED,
      ]);
    }
  });

  it("UT-CAT-EVU-002 [R-HEAL-04]: メモリーは味方・敵だけを条件にでき、本人を特定する関係は拒否する", () => {
    expect(rulesOf({ memories: [memory(transferred(relation("ALLY")))] })).toEqual([]);
    expect(rulesOf({ memories: [memory(transferred(relation("ENEMY")))] })).toEqual([]);
    expect(rulesOf({ memories: [memory(transferred(relation("SELF")))] })).toEqual([
      "MEMORY_REQUIRES_SOURCE_UNIT",
    ]);
    expect(rulesOf({ memories: [memory(transferred(relation("OTHER_ALLY")))] })).toEqual([
      "MEMORY_REQUIRES_SOURCE_UNIT",
    ]);
  });

  it("UT-CAT-EVU-003 [R-HEAL-04]: 効果対象・範囲の基準・ステップの対象・計算式は、全契機が転送元を持つときだけ受理する", () => {
    const users: readonly { sequence: Sequence; effectActions?: EffectActionDefinition[] }[] = [
      { sequence: AS_CANDIDATE },
      { sequence: AS_BASE },
      { sequence: AS_STEP_TARGET },
      { sequence: { steps: [act("ACT_TESTED")] }, effectActions: [heal(FROM_MAX_HP)] },
    ];
    for (const { sequence, effectActions = [] } of users) {
      expect(rulesOf({ skills: [ps([transferred()], sequence)], effectActions })).toEqual([]);
      expect(
        rulesOf({
          skills: [ps([transferred(), trigger("HealApplied")], sequence)],
          effectActions,
        }),
      ).toEqual([NOT_GUARANTEED]);
    }
    for (const sequence of [AS_CANDIDATE, AS_BASE, AS_STEP_TARGET]) {
      expect(rulesOf({ memories: [memory(transferred(), sequence)] })).toEqual([]);
      expect(rulesOf({ memories: [memory(trigger("HealApplied"), sequence)] })).toEqual([
        NOT_GUARANTEED,
      ]);
    }
  });

  it("UT-CAT-EVU-010 [R-HEAL-04, R-DMG-02]: DAMAGEの上限は攻撃の解決中に評価するため、全契機が持つ転送元を参照できる", () => {
    const capped = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_TESTED",
        kind: "DAMAGE",
        payload: {
          damageType: "PHYSICAL",
          formula: { kind: "MAX_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.1 },
          critical: { mode: "PREVENTED" },
          damageCap: FROM_MAX_HP,
        },
      },
      "effectAction",
    );
    const sequence: Sequence = { steps: [act("ACT_TESTED")] };
    expect(rulesOf({ skills: [ps([transferred()], sequence)], effectActions: [capped] })).toEqual(
      [],
    );
    expect(
      rulesOf({ skills: [ps([trigger("HealApplied")], sequence)], effectActions: [capped] }),
    ).toEqual([NOT_GUARANTEED]);
  });

  it("UT-CAT-EVU-004 [R-HEAL-04]: 発動条件は、契機の条件と発動条件のどちらでも転送元の状態・効果・マーカーを参照できる", () => {
    for (const condition of [
      isAlive,
      holdsBuff({ target: TRANSFER_FROM }),
      countsDebuffs(),
      holdsMarker,
    ]) {
      expect(rulesOf({ skills: [ps([transferred(condition)])] })).toEqual([]);
      expect(rulesOf({ skills: [ps([trigger("HealApplied", condition)])] })).toEqual([
        NOT_GUARANTEED,
      ]);
      expect(rulesOf({ skills: [skill("PS", { activationCondition: condition })] })).toEqual([]);
      expect(rulesOf({ memories: [memory(transferred(condition))] })).toEqual([]);
    }
  });

  it("UT-CAT-EVU-005 [R-HEAL-04]: 付与者としての転送元はPSの発動条件だけが指定でき、メモリーとステップの条件では拒否する", () => {
    const grantedByFrom = holdsBuff({ grantedBy: TRANSFER_FROM });
    expect(rulesOf({ skills: [ps([transferred(grantedByFrom)])] })).toEqual([]);
    expect(
      rulesOf({ skills: [ps([transferred(countsDebuffs({ grantedBy: TRANSFER_FROM }))])] }),
    ).toEqual([]);
    expect(rulesOf({ skills: [ps([trigger("HealApplied", grantedByFrom)])] })).toEqual([
      NOT_GUARANTEED,
    ]);
    expect(rulesOf({ memories: [memory(transferred(grantedByFrom))] })).toEqual([
      "GRANTED_BY_OUTSIDE_TRIGGER",
    ]);
    const branch = {
      kind: "BRANCH",
      condition: holdsBuff({ target: { kind: "SELF" }, grantedBy: TRANSFER_FROM }),
      thenSteps: [act("ACT_MARKER")],
      elseSteps: [],
    } as unknown as EffectSequenceInput["steps"][number];
    expect(rulesOf({ skills: [ps([transferred()], { steps: [branch] })] })).toContain(
      "GRANTED_BY_OUTSIDE_TRIGGER",
    );
  });

  it("UT-CAT-EVU-006 [R-HEAL-04]: 契機を持たないASは、対象・条件・計算式のどこからも転送元を参照できない", () => {
    expect(rulesOf({ skills: [skill("AS", {}, AS_CANDIDATE)] })).toEqual([UNSUPPORTED]);
    expect(rulesOf({ skills: [skill("AS", { activationCondition: relation("ALLY") })] })).toEqual([
      UNSUPPORTED,
    ]);
    expect(
      rulesOf({
        skills: [skill("AS", {}, { steps: [act("ACT_TESTED")] })],
        effectActions: [heal(FROM_MAX_HP)],
      }),
    ).toEqual([UNSUPPORTED]);
  });

  it("UT-CAT-EVU-007 [R-HEAL-04]: 別のイベントで評価するカウンター更新からは、転送元を参照できない", () => {
    const counterUpdates = [
      {
        kind: "INCREMENT",
        counter: "RUNTIME_COUNTER_TRANSFERS",
        scope: "SKILL_RUNTIME",
        trigger: transferred(relation("SELF")),
        amount: 1,
      },
    ] as const;
    expect(rulesOf({ skills: [skill("PS", { counterUpdates })] })).toEqual([UNSUPPORTED]);
  });

  it("UT-CAT-EVU-008 [R-HEAL-04]: 付与後に評価する計算式・失効条件・命中時の付与では、転送元を参照できない", () => {
    const later: readonly EffectActionDefinition[][] = [
      [
        effect("ACT_TESTED", "APPLY_DEATH_SURVIVAL", {
          trigger: { lethalDamageOnly: true },
          survivalHp: CONSTANT,
          healAfterSurvival: FROM_MAX_HP,
          duration: DURATION,
        }),
      ],
      [
        effect("ACT_TESTED", "APPLY_CONTINUOUS_HEAL", {
          formula: FROM_MAX_HP,
          timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
          duration: DURATION,
        }),
      ],
      [
        effect("ACT_TESTED", "APPLY_STAT_MOD", {
          stat: "ATTACK",
          valueType: "FIXED",
          stacking: { mode: "STACKABLE", max: null },
          formula: CONSTANT,
          duration: { ...DURATION, expiration: { conditions: [isAlive] } },
        }),
      ],
      [
        effect("ACT_TESTED", "APPLY_FOLLOW_UP_ATTACK", {
          damage: { damageType: "PHYSICAL", formula: { kind: "SKILL_POWER", power: 1 } },
          onHitEffects: [{ effectActionDefinitionId: "ACT_ON_HIT" }],
          duration: { ...DURATION, consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 } },
        }),
        statMod("ACT_ON_HIT", FROM_MAX_HP),
      ],
    ];
    for (const effectActions of later) {
      expect(
        rulesOf({
          skills: [ps([transferred()], { steps: [act("ACT_TESTED")] })],
          effectActions,
        }),
      ).toEqual([UNSUPPORTED]);
    }
    // 追撃の基本ダメージは付与時に確定する（R-FUP-01 #7）ため、能力補正と同じく参照できる。
    const evaluatedOnGrant: readonly EffectActionDefinition[] = [
      statMod("ACT_TESTED", FROM_MAX_HP),
      effect("ACT_TESTED", "APPLY_FOLLOW_UP_ATTACK", {
        damage: { damageType: "PHYSICAL", formula: FROM_MAX_HP },
        duration: { ...DURATION, consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 } },
      }),
    ];
    for (const effectAction of evaluatedOnGrant) {
      expect(
        rulesOf({
          skills: [ps([transferred()], { steps: [act("ACT_TESTED")] })],
          effectActions: [effectAction],
        }),
      ).toEqual([]);
    }
  });

  it("UT-CAT-EVU-009 [R-HEAL-04]: 役割の無い参照・未知の役割・役割を持てない参照と条件を拒否する", () => {
    const withTarget = (target: object) => () => ps([transferred({ ...isAlive, target } as never)]);
    expect(withTarget({ kind: "TRIGGER_UNIT" })).toThrowError(/role/);
    expect(withTarget({ kind: "TRIGGER_UNIT", role: "TRANSFER_TO" })).toThrowError(/role/);
    expect(withTarget({ kind: "SELF", role: "TRANSFER_FROM" })).toThrowError(/role/);
    expect(() =>
      ps([
        transferred({ kind: "POSITION_RELATION", target: TRANSFER_FROM, relation: "IN_FRONT_OF" }),
      ]),
    ).toThrowError(/TRIGGER_UNIT/);
    expect(() =>
      ps([transferred(holdsBuff({ grantedBy: { kind: "TRIGGER_SOURCE" } }))]),
    ).toThrowError(/grantedBy/);
    expect(() => ps([transferred(relation("ANY"))])).toThrowError(/relation/);
    expect(() => ps([transferred()], boundTo({ kind: "TRIGGER_UNIT" }))).toThrowError(/role/);
    expect(() =>
      ps([transferred()], boundTo({ kind: "TRIGGER_SOURCE", role: "TRANSFER_FROM" })),
    ).toThrowError(/role/);
  });
});
