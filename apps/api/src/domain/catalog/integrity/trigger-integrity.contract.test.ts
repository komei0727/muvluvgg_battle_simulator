import { describe, expect, it } from "vitest";
import type { AttackDefinitionInput } from "../definitions/attack-definition.js";
import { createEffectActionDefinition } from "../definitions/effect-action-definition-factory.js";
import type { EffectActionDefinition } from "../definitions/effect-action-definition.js";
import type { ConditionDefinitionInput } from "../definitions/condition-definition.js";
import type { EffectSequenceInput } from "../definitions/effect-sequence.js";
import { createMemoryDefinition, type MemoryDefinition } from "../definitions/memory-definition.js";
import type { RuntimeCounterUpdateDefinitionInput } from "../definitions/runtime-counter-update-definition.js";
import {
  createSkillDefinition,
  type SkillDefinition,
  type SkillDefinitionInput,
} from "../definitions/skill-definition.js";
import { activationContextNeeds } from "../definitions/trigger-context-needs.js";
import type { TriggerDefinitionInput } from "../definitions/trigger-definition.js";
import {
  buildCatalogIndex,
  CatalogIntegrityError,
  type CatalogDefinitions,
  type CatalogIntegrityViolation,
} from "./catalog-integrity.js";

type Steps = EffectSequenceInput["steps"];

const FIXED_DURATION = { dispellable: true, linkedEffectGroupId: null } as const;

function effect(id: string, kind: string, payload: object): EffectActionDefinition {
  return createEffectActionDefinition(
    { effectActionDefinitionId: id, kind, payload } as never,
    "effectAction",
  );
}

function damage(id: string, formula: object = { kind: "SKILL_POWER", power: 1 }) {
  return effect(id, "DAMAGE", {
    damageType: "PHYSICAL",
    hitCount: 1,
    critical: { mode: "NORMAL" },
    accuracy: { mode: "NORMAL" },
    formula,
  });
}

function marker(id: string, markerId: string) {
  return effect(id, "APPLY_MARKER", {
    markerId,
    stack: { policy: "ADD", max: null },
    duration: FIXED_DURATION,
  });
}

function action(actionId: string, target: object = { kind: "SELF" }): Steps[number] {
  return {
    kind: "ACTION",
    target,
    actions: [{ effectActionDefinitionId: actionId }],
  } as Steps[number];
}

/** 敵1体への攻撃1件。`attacks: [ATTACK]` と `steps: [strike()]` を組で使う。 */
function strike(): Steps[number] {
  return {
    kind: "ACTION",
    target: ENEMY_REFERENCE,
    actions: [{ effectActionDefinitionId: "ACT_DAMAGE", attackKey: ATTACK.attackKey }],
  };
}

function trigger(
  eventType: string,
  condition?: ConditionDefinitionInput,
  selectors: { source?: string; target?: string } = {},
): TriggerDefinitionInput {
  return {
    eventType,
    sourceSelector: selectors.source ?? "ANY",
    targetSelector: selectors.target ?? "ANY",
    ...(condition !== undefined ? { condition } : {}),
  };
}

function payload(field: string, op: string, value: unknown): ConditionDefinitionInput {
  return { kind: "EVENT_PAYLOAD", field, op, value } as ConditionDefinitionInput;
}
const all = (...conditions: ConditionDefinitionInput[]): ConditionDefinitionInput => ({
  kind: "AND",
  conditions,
});
const any = (...conditions: ConditionDefinitionInput[]): ConditionDefinitionInput => ({
  kind: "OR",
  conditions,
});
const not = (condition: ConditionDefinitionInput): ConditionDefinitionInput => ({
  kind: "NOT",
  condition,
});

function skill(
  id: string,
  skillType: "AS" | "PS" | "EX",
  overrides: Partial<SkillDefinitionInput> & { steps?: Steps } = {},
): SkillDefinition {
  const { steps, ...rest } = overrides;
  const strikesEnemy = steps === undefined && skillType !== "PS";
  return createSkillDefinition({
    skillDefinitionId: id,
    skillType,
    cost: {
      resource: skillType === "PS" ? "PP" : skillType === "EX" ? "EX_GAUGE" : "AP",
      amount: 1,
    },
    ...(skillType === "PS" ? { triggers: [trigger("DamageApplied")] } : {}),
    resolution: {
      kind: "IMMEDIATE",
      ...(strikesEnemy ? { targetBindings: [ENEMY_BINDING], attacks: [ATTACK] } : {}),
      steps: steps ?? [strikesEnemy ? strike() : action("ACT_DAMAGE")],
    },
    cooldown: { unit: "ACTION", count: 0 },
    traits: {},
    metadata: { displayName: id },
    ...rest,
  });
}

const ENEMY_REFERENCE = { kind: "BINDING", targetBindingId: "TGT_MAIN" };
const ATTACK: AttackDefinitionInput = {
  attackKey: "MAIN",
  attackType: "SINGLE",
  origin: { kind: "BINDING", targetBindingId: "TGT_MAIN" },
};
const ENEMY_BINDING = {
  targetBindingId: "TGT_MAIN",
  selector: { kind: "SELECT", side: "ENEMY", count: 1, order: ["DEFAULT"], filters: [] },
};

function ps(
  triggers: readonly TriggerDefinitionInput[],
  overrides: Partial<SkillDefinitionInput> & { steps?: Steps } = {},
): SkillDefinition {
  return skill("SKL_PS", "PS", { triggers, ...overrides });
}

function memory(eventTrigger: TriggerDefinitionInput, steps?: Steps): MemoryDefinition {
  return createMemoryDefinition({
    memoryDefinitionId: "MEM_1",
    triggeredEffects: [
      {
        trigger: eventTrigger,
        effectSequence: {
          targetBindings: [
            {
              targetBindingId: "TGT_MAIN",
              selector: { kind: "SELECT", side: "ALLY", count: 1, order: ["DEFAULT"], filters: [] },
            },
          ],
          steps: steps ?? [action("ACT_MEMORY_MARKER", ENEMY_REFERENCE)],
        },
      },
    ],
    metadata: { displayName: "MEM_1" },
  });
}

function increment(
  counter: string,
  updateTrigger: TriggerDefinitionInput,
  scope = "SKILL_RUNTIME",
): RuntimeCounterUpdateDefinitionInput {
  return { kind: "INCREMENT", counter, scope, trigger: updateTrigger, amount: 1 };
}

const BASE_EFFECTS = [
  damage("ACT_DAMAGE"),
  marker("ACT_MARKER", "MARKER_KNOWN"),
  effect("ACT_MEMORY_MARKER", "APPLY_MARKER", {
    markerId: "MARKER_KNOWN",
    stack: { policy: "ADD", max: null },
    duration: { dispellable: false, linkedEffectGroupId: null },
  }),
];

function violationsOf(definitions: Partial<CatalogDefinitions>): CatalogIntegrityViolation[] {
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
      return [...error.violations];
    }
    throw error;
  }
}

function rulesOf(definitions: Partial<CatalogDefinitions>): string[] {
  return violationsOf(definitions).map((violation) => violation.rule);
}

const NOTIFIED_COUNTER = "RUNTIME_COUNTER_HITS";

describe("発動契機に指定できるイベント", () => {
  it.each([
    "ResourcesRecovered",
    "ActionQueueCreated",
    "TargetsSelected",
    "BlindnessCheckResolved",
    "DamageCalculated",
    "RuntimeCounterReset",
    "ExerciseScoreAccumulated",
    "UnitBroken",
    "FormationDeployed",
    "FormationDefeated",
    "FormationEnded",
  ])(
    "UT-CAT-TRGC-001: 直接指定できない%sをPS・メモリー・カウンター更新のいずれでも拒否する",
    (eventType) => {
      expect(rulesOf({ skills: [ps([trigger(eventType)])] })).toContain("EVENT_NOT_TRIGGERABLE");
      expect(rulesOf({ memories: [memory(trigger(eventType))] })).toContain(
        "EVENT_NOT_TRIGGERABLE",
      );
      expect(
        rulesOf({
          skills: [
            skill("SKL_AS", "AS", {
              counterUpdates: [increment(NOTIFIED_COUNTER, trigger(eventType))],
            }),
          ],
        }),
      ).toContain("EVENT_NOT_TRIGGERABLE");
    },
  );

  it("UT-CAT-TRGC-002: 廃止した契機名と候補の診断記録は、分類を宣言しても契機と認めない", () => {
    for (const eventType of [
      "ActionPointConsumed",
      "PassivePointConsumed",
      "ExtraGaugeIncreased",
      "ExtraGaugeConsumed",
      "TargetBindingsResolved",
      "ChargeReleaseReady",
      "SkillMissed",
      "PassiveCandidateDetected",
      "EffectStepSkipped",
    ]) {
      const violations = violationsOf({
        skills: [ps([{ ...trigger(eventType), category: "FACT" }])],
      });
      expect(violations.map((violation) => violation.rule)).toEqual(["UNKNOWN_EVENT_TYPE"]);
      expect(violations[0]?.message).toContain("triggers[0]");
    }
  });

  it("UT-CAT-TRGC-053 [R-EFF-10]: 戦闘イベントとして記録しないマーカー減少の集約も契機に指定でき、未知の原因・項目は拒否する", () => {
    const rules = (condition?: ConditionDefinitionInput) =>
      rulesOf({ skills: [ps([trigger("MarkerReductionSettled", condition)])] });
    expect(
      rules(
        all(
          payload("markerId", "EQ", "MARKER_KNOWN"),
          payload("cause", "IN", ["TIME_LIMIT", "STACK_DECAY"]),
          payload("removedStackCount", "GTE", 2),
        ),
      ),
    ).toEqual([]);
    expect(rules(payload("cause", "EQ", "EXPIRED"))).not.toEqual([]);
    expect(rules(payload("markerInstanceId", "EQ", "MI_1"))).not.toEqual([]);
    expect(rules(payload("markerId", "EQ", "MARKER_UNKNOWN"))).not.toEqual([]);
    expect(rulesOf({ memories: [memory(trigger("MarkerReductionSettled"))] })).toEqual([]);
  });

  it("UT-CAT-TRGC-005 [R-HIT-03]: EffectMissedは効果か共有する組で指定でき、対象を持たず、判定順の番号と診断用の参照では比べられない", () => {
    const rules = (condition?: ConditionDefinitionInput, extra: object = {}) =>
      rulesOf({ skills: [ps([{ ...trigger("EffectMissed", condition), ...extra }])] });
    expect(rules(payload("attackKey", "EQ", "MAIN"))).toEqual([]);
    expect(rules(payload("blindnessGroupKey", "EQ", "SPLIT"))).toEqual([]);
    expect(rules(payload("blindnessCheckGroupIndex", "EQ", 0))).toEqual([
      "EVENT_PAYLOAD_TYPE_MISMATCH",
    ]);
    expect(rules(payload("checkedEffectActionDefinitionId", "EQ", "ACT_HIT"))).toEqual([
      "EVENT_PAYLOAD_TYPE_MISMATCH",
    ]);
    expect(rules(undefined, { targetSelector: "SELF" })).toEqual(["EVENT_SELECTOR_UNMATCHABLE"]);
  });

  it("UT-CAT-TRGC-003: ResourceChangedは効果による変化とEX獲得だけを受理し、消費・ターン回復だけの条件を拒否する", () => {
    const withReason = (condition: ConditionDefinitionInput) =>
      rulesOf({ skills: [ps([trigger("ResourceChanged", condition)])] });
    expect(withReason(payload("reason", "EQ", "EX_GAIN"))).toEqual([]);
    expect(withReason(payload("reason", "IN", ["SKILL_COST", "EFFECT_ACTION"]))).toEqual([]);
    expect(withReason(payload("reason", "EQ", "SKILL_COST"))).toEqual(["TRIGGER_NEVER_SATISFIED"]);
    expect(withReason(not(payload("reason", "IN", ["EX_GAIN", "EFFECT_ACTION"])))).toEqual([
      "TRIGGER_NEVER_SATISFIED",
    ]);
  });

  it("UT-CAT-TRGC-054 [R-ACT-04]: 効果によるリソース変化は原因の種類で絞り込め、未定義の種類は拒否する", () => {
    const withKind = (kind: string) => {
      const condition = payload("effectChangeKind", "EQ", kind);
      return [
        rulesOf({ skills: [ps([trigger("ResourceChanged", condition)])] }),
        rulesOf({ memories: [memory(trigger("ResourceChanged", condition))] }),
      ];
    };
    for (const kind of [
      "DIRECT_MODIFICATION",
      "CAPACITY_CLAMP",
      "CAPACITY_INCREASE",
      "HP_RATIO_PRESERVATION",
    ]) {
      expect(withKind(kind), kind).toEqual([[], []]);
    }
    expect(withKind("MAXIMUM_HP_UP")).toEqual([
      ["EVENT_PAYLOAD_TYPE_MISMATCH"],
      ["EVENT_PAYLOAD_TYPE_MISMATCH"],
    ]);
  });

  it("UT-CAT-TRGC-004: 効果の寿命・効果列に宣言したカウンター更新の契機も同じ規則で検査する", () => {
    const withDuration = effect("ACT_COUNTING", "APPLY_STAT_MOD", {
      stat: "ATTACK",
      valueType: "FIXED",
      formula: { kind: "CONSTANT", value: 1 },
      stacking: { mode: "STACKABLE" },
      duration: {
        ...FIXED_DURATION,
        timeLimit: { unit: "TURN", count: 1 },
        counterUpdates: [
          increment(NOTIFIED_COUNTER, trigger("DamageCalculated"), "APPLIED_EFFECT"),
        ],
      },
    });
    const [violation] = violationsOf({ effectActions: [withDuration] });
    expect(violation).toMatchObject({ targetId: "ACT_COUNTING", rule: "EVENT_NOT_TRIGGERABLE" });
    expect(violation?.message).toContain("payload.duration.counterUpdates[0].trigger");

    const withSequence = skill("SKL_AS", "AS", {
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [ENEMY_BINDING],
        attacks: [ATTACK],
        steps: [strike()],
        counterUpdates: [
          increment(NOTIFIED_COUNTER, trigger("DamageCalculated"), "EFFECT_SEQUENCE"),
        ],
      },
    });
    expect(rulesOf({ skills: [withSequence] })).toEqual(["EVENT_NOT_TRIGGERABLE"]);
  });

  it("UT-R-EFF-11-022 [R-EFF-11]: RuntimeCounterResetは、どのスコープのカウンター更新の契機にも指定できない", () => {
    const onReset = trigger("RuntimeCounterReset");
    const effectScoped = effect("ACT_COUNTING", "APPLY_STAT_MOD", {
      stat: "ATTACK",
      valueType: "FIXED",
      formula: { kind: "CONSTANT", value: 1 },
      stacking: { mode: "STACKABLE" },
      duration: {
        ...FIXED_DURATION,
        timeLimit: { unit: "TURN", count: 1 },
        counterUpdates: [increment(NOTIFIED_COUNTER, onReset, "APPLIED_EFFECT")],
      },
    });
    const sequenceScoped = skill("SKL_AS", "AS", {
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [ENEMY_BINDING],
        attacks: [ATTACK],
        steps: [strike()],
        counterUpdates: [increment(NOTIFIED_COUNTER, onReset, "EFFECT_SEQUENCE")],
      },
    });
    const skillScoped = ps([trigger("TurnStarted")], {
      counterUpdates: [{ ...increment(NOTIFIED_COUNTER, onReset), resetScope: "RESOLUTION_SCOPE" }],
    });
    expect(rulesOf({ effectActions: [effectScoped] })).toEqual(["EVENT_NOT_TRIGGERABLE"]);
    expect(rulesOf({ skills: [sequenceScoped] })).toEqual(["EVENT_NOT_TRIGGERABLE"]);
    expect(rulesOf({ skills: [skillScoped] })).toEqual(["EVENT_NOT_TRIGGERABLE"]);
  });
});

describe("発生元・対象の選択子", () => {
  it("UT-CAT-TRGC-010: SYSTEM発生・対象なしのSELFは、許可したイベントだけ受理する", () => {
    const self = { source: "SELF", target: "SELF" };
    for (const eventType of ["BattleStarted", "TurnStarted", "TurnCompleting", "PassiveResolved"]) {
      expect(rulesOf({ skills: [ps([trigger(eventType, undefined, self)])] })).toEqual([]);
    }
    for (const eventType of ["ActionStarted", "ActionCompleted", "MemoryResolved"]) {
      const violations = violationsOf({
        skills: [ps([trigger(eventType, undefined, { target: "SELF" })])],
      });
      expect(violations.map((violation) => violation.rule)).toEqual(["EVENT_SELECTOR_UNMATCHABLE"]);
      expect(violations[0]?.message).toContain("triggers[0]");
    }
  });

  it("UT-CAT-TRGC-011: メモリーのSELFは戦闘・ターンのイベントだけで成立し、ユニット由来の契機では拒否する", () => {
    const self = { source: "SELF", target: "SELF" };
    expect(rulesOf({ memories: [memory(trigger("TurnStarted", undefined, self))] })).toEqual([]);
    expect(
      rulesOf({ memories: [memory(trigger("DamageApplied", undefined, { source: "SELF" }))] }),
    ).toEqual(["EVENT_SELECTOR_UNMATCHABLE"]);
    expect(
      rulesOf({ memories: [memory(trigger("PassiveResolved", undefined, { target: "SELF" }))] }),
    ).toEqual(["EVENT_SELECTOR_UNMATCHABLE"]);
  });

  it("UT-CAT-TRGC-012: 陣営やユニットを持たない契機への陣営指定と、評価できない選択子を拒否する", () => {
    const rejected: [string, { source?: string; target?: string }][] = [
      ["TurnStarted", { source: "ENEMY", target: "SELF" }],
      ["TurnStarted", { source: "SELF", target: "ENEMY" }],
      ["PassiveActivated", { source: "SELF", target: "ALLY" }],
      ["MemoryResolved", { source: "OTHER_ALLY" }],
      ["DamageApplied", { source: "EFFECT_OWNER" }],
    ];
    for (const [eventType, selectors] of rejected) {
      expect(rulesOf({ skills: [ps([trigger(eventType, undefined, selectors)])] })).toEqual([
        "EVENT_SELECTOR_UNMATCHABLE",
      ]);
    }
    expect(
      rulesOf({
        memories: [memory(trigger("DamageApplied", undefined, { source: "OTHER_ALLY" }))],
      }),
    ).toEqual(["EVENT_SELECTOR_UNMATCHABLE"]);
    expect(
      rulesOf({ skills: [ps([trigger("MemoryResolved", undefined, { source: "ALLY" })])] }),
    ).toEqual([]);
  });
});

describe("EVENT_PAYLOADのフィールド・演算子・値", () => {
  const rejects = (eventType: string, condition: ConditionDefinitionInput) =>
    violationsOf({ skills: [ps([trigger(eventType, condition)])] });

  it("UT-CAT-TRGC-020: 実HP減少はhitPointDamageで指定し、payloadに無いhpDamageは否定の内側でも拒否する", () => {
    expect(rejects("DamageApplied", payload("hitPointDamage", "GT", 0))).toEqual([]);
    const violations = rejects(
      "DamageApplied",
      all(payload("skillType", "EQ", "AS"), not(payload("hpDamage", "GT", 0))),
    );
    expect(violations.map((violation) => violation.rule)).toEqual(["EVENT_PAYLOAD_UNKNOWN_FIELD"]);
    expect(violations[0]?.targetId).toBe("SKL_PS");
    expect(violations[0]?.message).toContain("triggers[0].condition.conditions[1].condition");
    expect(
      rejects("DamageApplied", {
        kind: "DAMAGE_MAX_HP_RATIO",
        field: "hpDamage",
        op: "GTE",
        value: 0.1,
      }).map((violation) => violation.rule),
    ).toEqual(["EVENT_PAYLOAD_UNKNOWN_FIELD"]);
  });

  it("UT-CAT-TRGC-021: 会心の成否はCriticalCheckResolved.resultの真偽で指定する", () => {
    expect(rejects("CriticalCheckResolved", payload("result", "EQ", true))).toEqual([]);
    for (const value of ["true", 1]) {
      expect(
        rejects("CriticalCheckResolved", payload("result", "EQ", value)).map((v) => v.rule),
      ).toEqual(["EVENT_PAYLOAD_TYPE_MISMATCH"]);
    }
  });

  it("UT-CAT-TRGC-022: 値型・列挙値・配列の一部・演算子がフィールドに合わない比較を拒否する", () => {
    const invalid: [string, ConditionDefinitionInput][] = [
      ["DamageApplied", payload("skillType", "EQ", "ACTIVE")],
      ["DamageApplied", payload("skillType", "IN", ["AS", "ACTIVE"])],
      ["DamageApplied", payload("skillType", "GT", "AS")],
      ["DamageApplied", payload("hitPointDamage", "GT", "10")],
      ["DamageApplied", payload("defeated", "GTE", true)],
      ["EffectApplied", payload("categories", "EQ", "DEBUFF")],
      ["EffectApplied", payload("categories", "CONTAINS", "DEBUF")],
      ["EffectApplied", payload("snapshot", "EQ", 1)],
      ["EffectApplied", payload("statusKind", "IN", ["STUN", "SLEEP"])],
    ];
    for (const [eventType, condition] of invalid) {
      expect(rejects(eventType, condition).map((v) => v.rule)).toEqual([
        "EVENT_PAYLOAD_TYPE_MISMATCH",
      ]);
    }
    expect(rejects("EffectApplied", payload("categories", "CONTAINS", "DEBUFF"))).toEqual([]);
    expect(rejects("EffectApplied", payload("statusKind", "IN", ["STUN", "FREEZE"]))).toEqual([]);
  });

  it("UT-CAT-TRGC-023: ダメージ型の別名はUnitBeingAttackedだけに許す", () => {
    expect(rejects("UnitBeingAttacked", payload("damageType", "EQ", "EN"))).toEqual([]);
    expect(rejects("UnitBeingAttacked", payload("damageTypes", "CONTAINS", "EN"))).toEqual([]);
    expect(rejects("DamageApplied", payload("damageType", "EQ", "EN")).map((v) => v.rule)).toEqual([
      "EVENT_PAYLOAD_UNKNOWN_FIELD",
    ]);
  });

  it("UT-CAT-TRGC-024: 発動後のステップ条件は、契機のいずれかが持つフィールドだけを参照できる", () => {
    const withStep = (triggers: TriggerDefinitionInput[], condition: ConditionDefinitionInput) =>
      rulesOf({
        skills: [ps(triggers, { steps: [{ ...action("ACT_DAMAGE"), stepCondition: condition }] })],
      });
    const hit = payload("hitPointDamage", "GT", 0);
    expect(withStep([trigger("DamageApplied")], hit)).toEqual([]);
    expect(withStep([trigger("SkillUseCompleted"), trigger("DamageApplied")], hit)).toEqual([]);
    expect(withStep([trigger("SkillUseCompleted")], hit)).toEqual(["EVENT_PAYLOAD_UNKNOWN_FIELD"]);
  });

  it("UT-CAT-TRGC-025: 同じ分岐で両立しない列挙値だけのときは不成立の定義として拒否し、別のOR分岐は混ぜない", () => {
    const as = payload("skillType", "EQ", "AS");
    const ex = payload("skillType", "EQ", "EX");
    expect(rejects("DamageApplied", all(as, ex)).map((v) => v.rule)).toEqual([
      "TRIGGER_NEVER_SATISFIED",
    ]);
    expect(rejects("DamageApplied", any(as, ex))).toEqual([]);
    expect(rejects("DamageApplied", any(all(as, ex), as))).toEqual([]);
  });

  it("UT-CAT-TRGC-026: 累計ダメージの更新契機には実HP減少量を持つイベントだけを使える", () => {
    const cumulative = (eventType: string) =>
      rulesOf({
        skills: [
          skill("SKL_AS", "AS", {
            counterUpdates: [
              {
                kind: "CUMULATIVE_DAMAGE_THRESHOLD",
                counter: NOTIFIED_COUNTER,
                scope: "SKILL_RUNTIME",
                trigger: trigger(eventType),
                maxHpRatio: 0.2,
              },
            ],
          }),
        ],
      });
    expect(cumulative("DamageApplied")).toEqual([]);
    expect(cumulative("SkillUseCompleted")).toEqual(["EVENT_PAYLOAD_UNKNOWN_FIELD"]);
  });
});

describe("条件が参照するカタログID", () => {
  const catalog = (
    condition: ConditionDefinitionInput,
    eventType = "SkillUseCompleted",
    extra: readonly SkillDefinition[] = [],
  ) =>
    violationsOf({
      skills: [
        ps([trigger(eventType, condition)]),
        AS_ATTACK,
        AS_SUPPORT,
        EX_ATTACK,
        CHARGE,
        ...extra,
      ],
    });
  const AS_ATTACK = skill("SKL_AS_ATTACK", "AS");
  const AS_SUPPORT = skill("SKL_AS_SUPPORT", "AS", { steps: [action("ACT_MARKER")] });
  const EX_ATTACK = skill("SKL_EX_ATTACK", "EX");
  const CHARGE = skill("SKL_AS_CHARGE", "AS", {
    resolution: {
      kind: "CHARGE",
      targetBindings: [],
      steps: [],
      chargeRelease: {
        targetBindings: [ENEMY_BINDING],
        attacks: [ATTACK],
        steps: [strike()],
      },
    },
  });
  const id = (op: string, value: unknown) => payload("skillDefinitionId", op, value);
  const rules = (violations: readonly CatalogIntegrityViolation[]) => violations.map((v) => v.rule);

  it("UT-CAT-TRGC-030: 未定義のスキルIDを、配列の一部・NEQ・否定の内側でも位置付きで拒否する", () => {
    expect(rules(catalog(id("EQ", "SKL_AS_ATTACK")))).toEqual([]);
    for (const condition of [
      id("EQ", "SKL_MISSING"),
      id("IN", ["SKL_AS_ATTACK", "SKL_MISSING"]),
      id("NEQ", "SKL_MISSING"),
      not(id("EQ", "SKL_MISSING")),
    ]) {
      const violations = catalog(condition);
      expect(rules(violations)).toEqual(["DANGLING_REFERENCE"]);
      expect(violations[0]?.message).toContain("triggers[0].condition");
      expect(violations[0]?.message).toContain("SKL_MISSING");
    }
  });

  it("UT-CAT-TRGC-031: 戦闘中に採番するIDはカタログと照合しない", () => {
    expect(
      rules(catalog(payload("actorUnitId", "EQ", "UNIT_NOT_IN_CATALOG"), "PassiveResolved")),
    ).toEqual([]);
  });

  it("UT-CAT-TRGC-032: マーカーIDの比較値は付与定義のあるIDだけを受理する", () => {
    expect(rules(catalog(payload("markerId", "EQ", "MARKER_KNOWN"), "MarkerApplied"))).toEqual([]);
    expect(rules(catalog(payload("markerId", "EQ", "MARKER_TYPO"), "MarkerApplied"))).toEqual([
      "DANGLING_REFERENCE",
    ]);
  });

  it("UT-CAT-TRGC-033: スキル種別がイベントや同じ分岐のskillTypeと両立しないIDを拒否し、別のOR分岐とは比べない", () => {
    expect(rules(catalog(id("EQ", "SKL_AS_ATTACK"), "PassiveActivated"))).toEqual([
      "EVENT_PAYLOAD_SKILL_TYPE_MISMATCH",
    ]);
    const as = payload("skillType", "EQ", "AS");
    expect(rules(catalog(all(as, id("EQ", "SKL_EX_ATTACK"))))).toEqual([
      "EVENT_PAYLOAD_SKILL_TYPE_MISMATCH",
    ]);
    expect(rules(catalog(any(as, id("EQ", "SKL_EX_ATTACK"))))).toEqual([]);
    expect(rules(catalog(id("IN", ["SKL_AS_ATTACK", "SKL_EX_ATTACK"])))).toEqual([]);
  });

  it("UT-CAT-TRGC-034: 即時発動とチャージの完了イベントに、発行し得ないスキルを指定すると拒否する", () => {
    expect(rules(catalog(id("EQ", "SKL_AS_CHARGE")))).toEqual([
      "EVENT_PAYLOAD_RESOLUTION_KIND_MISMATCH",
    ]);
    expect(rules(catalog(id("EQ", "SKL_AS_CHARGE"), "ChargeReleaseCompleted"))).toEqual([]);
    expect(
      rules(catalog(id("IN", ["SKL_AS_CHARGE", "SKL_AS_ATTACK"]), "SkillUseStarting")),
    ).toEqual([]);
  });

  it("UT-CAT-TRGC-035: 指定した全スキルがisAttackの要求と矛盾するときだけ拒否し、チャージは解放側で判定する", () => {
    const attack = (value: boolean) => payload("isAttack", "EQ", value);
    expect(rules(catalog(all(attack(true), id("EQ", "SKL_AS_SUPPORT"))))).toEqual([
      "EVENT_PAYLOAD_IS_ATTACK_CONTRADICTION",
    ]);
    expect(
      rules(catalog(all(attack(true), id("IN", ["SKL_AS_SUPPORT", "SKL_AS_ATTACK"])))),
    ).toEqual([]);
    expect(rules(catalog(any(attack(true), id("EQ", "SKL_AS_SUPPORT"))))).toEqual([]);
    expect(
      rules(catalog(all(attack(true), id("EQ", "SKL_AS_CHARGE")), "SkillUseStarting")),
    ).toEqual([]);
    expect(
      rules(catalog(all(not(attack(true)), id("EQ", "SKL_AS_CHARGE")), "SkillUseStarting")),
    ).toEqual(["EVENT_PAYLOAD_IS_ATTACK_CONTRADICTION"]);
  });

  it("UT-CAT-TRGC-036: カウンターIDを、同じ分岐のスコープ・更新元スキルで絞った更新定義と照合する", () => {
    const updating = skill("SKL_COUNTING", "AS", {
      counterUpdates: [increment(NOTIFIED_COUNTER, trigger("DamageApplied"))],
    });
    const watch = (condition: ConditionDefinitionInput) =>
      rules(catalog(condition, "RuntimeCounterChanged", [updating]));
    const counter = payload("counter", "EQ", NOTIFIED_COUNTER);
    expect(watch(counter)).toEqual([]);
    expect(watch(payload("counter", "EQ", "RUNTIME_COUNTER_TYPO"))).toEqual([
      "RUNTIME_COUNTER_UPDATE_NOT_FOUND",
    ]);
    expect(watch(all(counter, payload("scope", "EQ", "SKILL_RUNTIME")))).toEqual([]);
    expect(watch(all(counter, payload("scope", "EQ", "APPLIED_EFFECT")))).toEqual([
      "RUNTIME_COUNTER_UPDATE_NOT_FOUND",
    ]);
    expect(watch(all(counter, id("EQ", "SKL_COUNTING")))).toEqual([]);
    expect(watch(all(counter, id("EQ", "SKL_AS_ATTACK")))).toEqual([
      "RUNTIME_COUNTER_UPDATE_NOT_FOUND",
    ]);
    expect(watch(any(counter, payload("scope", "EQ", "APPLIED_EFFECT")))).toEqual([]);
  });

  it("UT-CAT-TRGC-039: 除外されるスキルIDには存在だけを求め、条件が許す値にだけ種別・解決方式を照合する", () => {
    const starting = (condition: ConditionDefinitionInput) =>
      rules(catalog(condition, "SkillUseStarting", [skill("SKL_OTHER_PS", "PS")]));
    for (const excluding of [
      id("NEQ", "SKL_OTHER_PS"),
      not(id("EQ", "SKL_OTHER_PS")),
      not(id("IN", ["SKL_OTHER_PS", "SKL_EX_ATTACK"])),
      not(any(id("EQ", "SKL_OTHER_PS"), payload("isAttack", "EQ", false))),
      all(id("IN", ["SKL_AS_ATTACK", "SKL_OTHER_PS"]), id("NEQ", "SKL_OTHER_PS")),
    ]) {
      expect(starting(excluding)).toEqual([]);
    }
    expect(rules(catalog(id("NEQ", "SKL_AS_ATTACK"), "ChargeReleaseCompleted"))).toEqual([]);
    // 二重否定は元の比較へ戻るため、許される値として照合する。
    for (const admitting of [
      id("EQ", "SKL_OTHER_PS"),
      not(id("NEQ", "SKL_OTHER_PS")),
      not(not(id("EQ", "SKL_OTHER_PS"))),
      id("IN", ["SKL_AS_ATTACK", "SKL_OTHER_PS"]),
    ]) {
      expect(starting(admitting)).toEqual(["EVENT_PAYLOAD_SKILL_TYPE_MISMATCH"]);
    }
  });

  it("UT-CAT-TRGC-046: 発動後の条件でも、除外されるスキルIDには存在だけを求める", () => {
    const step = (condition: ConditionDefinitionInput) =>
      rulesOf({
        skills: [
          AS_ATTACK,
          skill("SKL_OTHER_PS", "PS"),
          ps([trigger("SkillUseStarting")], {
            steps: [{ ...action("ACT_MARKER"), stepCondition: condition }],
          }),
        ],
      });
    expect(step(not(id("EQ", "SKL_OTHER_PS")))).toEqual([]);
    expect(step(not(id("EQ", "SKL_MISSING")))).toEqual(["DANGLING_REFERENCE"]);
    expect(step(id("EQ", "SKL_OTHER_PS"))).toEqual(["EVENT_PAYLOAD_SKILL_TYPE_MISMATCH"]);
  });

  it("UT-CAT-TRGC-047: 除外されるカウンターIDは更新定義の存在だけを求め、同じ分岐の範囲では絞らない", () => {
    const skillCounter = skill("SKL_COUNTING", "AS", {
      counterUpdates: [increment(NOTIFIED_COUNTER, trigger("DamageApplied"))],
    });
    const applied = payload("scope", "EQ", "APPLIED_EFFECT");
    const watch = (counter: ConditionDefinitionInput) =>
      rules(catalog(all(applied, counter), "RuntimeCounterChanged", [skillCounter]));
    expect(watch(payload("counter", "NEQ", NOTIFIED_COUNTER))).toEqual([]);
    expect(watch(not(payload("counter", "EQ", NOTIFIED_COUNTER)))).toEqual([]);
    expect(watch(payload("counter", "NEQ", "RUNTIME_COUNTER_TYPO"))).toEqual([
      "RUNTIME_COUNTER_UPDATE_NOT_FOUND",
    ]);
  });

  it("UT-CAT-TRGC-037: 装備メモリーの条件はスキルのカウンター更新だけに許し、存在しないメモリーを拒否する", () => {
    const equipped = (memoryDefinitionId: string): ConditionDefinitionInput => ({
      kind: "SELF_MEMORY_EQUIPPED",
      memoryDefinitionId,
    });
    const memories = [memory(trigger("BattleStarted"))];
    const updating = (condition: ConditionDefinitionInput) =>
      skill("SKL_AS", "AS", {
        counterUpdates: [increment(NOTIFIED_COUNTER, trigger("DamageApplied", condition))],
      });
    expect(rulesOf({ memories, skills: [updating(not(equipped("MEM_1")))] })).toEqual([]);
    const dangling = violationsOf({ memories, skills: [updating(not(equipped("MEM_TYPO")))] });
    expect(rules(dangling)).toEqual(["DANGLING_REFERENCE"]);
    expect(dangling[0]?.message).toContain("counterUpdates[0].trigger.condition.condition");
    for (const misplaced of [
      ps([trigger("DamageApplied", not(equipped("MEM_1")))]),
      ps([trigger("DamageApplied")], { activationCondition: equipped("MEM_1") }),
    ]) {
      expect(rulesOf({ memories, skills: [misplaced] })).toEqual([
        "SELF_MEMORY_EQUIPPED_OUTSIDE_COUNTER_UPDATE",
      ]);
    }
  });

  it("UT-CAT-TRGC-052 [R-EFF-10]: 付与上限から成立しないと断定できる所持数の比較を、3種類の所持条件すべてで拒否する", () => {
    const grantOf = (id: string, markerId: string, policy: string, max: number | null) =>
      effect(id, "APPLY_MARKER", { markerId, stack: { policy, max }, duration: FIXED_DURATION });
    const effectActions = [
      grantOf("ACT_CAPPED_3", "MARKER_CAPPED", "ADD", 3),
      grantOf("ACT_CAPPED_8", "MARKER_CAPPED", "ADD", 8),
      grantOf("ACT_SINGLE", "MARKER_SINGLE", "REPLACE", null),
      grantOf("ACT_MIXED_CAPPED", "MARKER_MIXED", "ADD", 2),
      grantOf("ACT_MIXED_OPEN", "MARKER_MIXED", "ADD", null),
    ];
    const holds = (ids: object, op: string, value: number) =>
      ({
        kind: "TARGET_HAS_MARKER",
        target: { kind: "SELF" },
        ...ids,
        countCondition: { op, value },
      }) as ConditionDefinitionInput;
    const rulesFor = (condition: ConditionDefinitionInput) =>
      rulesOf({ effectActions, skills: [ps([trigger("DamageApplied", condition)])] });
    const capped = { markerId: "MARKER_CAPPED" };
    const single = { markerId: "MARKER_SINGLE" };
    const both = { markerIds: ["MARKER_CAPPED", "MARKER_SINGLE"] };
    const open = { markerIds: ["MARKER_CAPPED", "MARKER_MIXED"] };
    for (const condition of [
      holds(capped, "GTE", 8),
      holds(capped, "EQ", 8),
      holds(single, "LTE", 1),
      holds(both, "GTE", 9),
      holds(open, "GTE", 99),
    ]) {
      expect(rulesFor(condition), JSON.stringify(condition)).toEqual([]);
    }
    for (const condition of [
      holds(capped, "GT", 8),
      holds(capped, "GTE", 9),
      not(holds(capped, "EQ", 9)),
      holds(single, "NEQ", 1),
      holds(single, "GTE", 2),
      holds(both, "GT", 9),
    ]) {
      expect(rulesFor(condition), JSON.stringify(condition)).toEqual([
        "MARKER_COUNT_CONDITION_NEVER_SATISFIED",
      ]);
    }

    const damageMod = effect("ACT_GUARD", "APPLY_DAMAGE_MOD", {
      direction: "INCOMING",
      damageType: null,
      formula: { kind: "CONSTANT", value: -0.1 },
      condition: {
        kind: "UNIT_HAS_MARKER",
        unit: "OPPONENT",
        ...capped,
        countCondition: { op: "GT", value: 8 },
      },
      stacking: { mode: "STACKABLE" },
      duration: FIXED_DURATION,
    });
    const violations = violationsOf({ effectActions: [...effectActions, damageMod] });
    expect(rules(violations)).toEqual(["MARKER_COUNT_CONDITION_NEVER_SATISFIED"]);
    expect(violations[0]).toMatchObject({ targetId: "ACT_GUARD" });
    expect(violations[0]!.message).toContain("payload.condition.countCondition");

    const selecting = skill("SKL_SELECTING", "AS", {
      resolution: {
        kind: "IMMEDIATE",
        targetBindings: [
          {
            targetBindingId: "TGT_MAIN",
            selector: {
              kind: "SELECT",
              side: "ENEMY",
              count: 1,
              filters: [{ kind: "HAS_MARKER", ...capped, countCondition: { op: "GTE", value: 9 } }],
            },
          },
        ],
        attacks: [ATTACK],
        steps: [strike()],
      },
    });
    expect(rulesOf({ effectActions, skills: [selecting] })).toEqual([
      "MARKER_COUNT_CONDITION_NEVER_SATISFIED",
    ]);
  });

  it("UT-CAT-TRGC-038: マーカーを参照する条件・対象選択・解除・計算は、すべてのIDに付与定義を要求する", () => {
    const holds = (ids: object) =>
      ({ kind: "TARGET_HAS_MARKER", target: { kind: "SELF" }, ...ids }) as ConditionDefinitionInput;
    expect(rules(catalog(holds({ markerId: "MARKER_KNOWN" })))).toEqual([]);
    expect(rules(catalog(not(holds({ markerIds: ["MARKER_KNOWN", "MARKER_TYPO"] }))))).toEqual([
      "DANGLING_REFERENCE",
    ]);
    const removal = effect("ACT_REMOVE", "REMOVE_MARKER", { markerId: "MARKER_TYPO" });
    const scaled = damage("ACT_SCALED", {
      kind: "MARKER_COUNT_SCALE",
      target: { kind: "TARGET" },
      markerId: "MARKER_TYPO",
      perStack: 0.1,
      max: 1,
    });
    for (const definition of [removal, scaled]) {
      const violations = violationsOf({ effectActions: [definition] });
      expect(rules(violations)).toEqual(["DANGLING_REFERENCE"]);
      expect(violations[0]?.targetId).toBe(definition.effectActionDefinitionId);
      expect(violations[0]?.message).toContain("payload.");
    }
  });
});

describe("発動契機から得られない情報の参照", () => {
  const referencing = (kind: string, triggers: readonly TriggerDefinitionInput[]) =>
    ps(triggers, { steps: [action("ACT_MARKER", { kind })] });
  const branching = (triggers: readonly TriggerDefinitionInput[]) =>
    ps(triggers, {
      steps: [
        {
          kind: "BRANCH",
          condition: {
            kind: "TARGET_STATE",
            target: { kind: "TRIGGER_TARGET_SINGLE" },
            field: "IS_ALIVE",
            op: "EQ",
            value: true,
          },
          thenSteps: [action("ACT_MARKER")],
          elseSteps: [],
        },
      ],
    });

  it("UT-CAT-TRGC-040: 発生元ユニット・対象が常に得られない契機だけのPSを拒否し、得られる経路があれば受理する", () => {
    const turn = trigger("TurnStarted");
    const hit = trigger("DamageApplied");
    for (const kind of ["TRIGGER_SOURCE", "TRIGGER_TARGET", "TRIGGER_PRIMARY_TARGET"]) {
      expect(rulesOf({ skills: [referencing(kind, [turn])] })).toEqual([
        "TRIGGER_CONTEXT_UNAVAILABLE",
      ]);
      expect(rulesOf({ skills: [referencing(kind, [turn, hit])] })).toEqual([]);
    }
    expect(
      rulesOf({ skills: [referencing("TRIGGER_TARGET", [trigger("PassiveResolved")])] }),
    ).toEqual(["TRIGGER_CONTEXT_UNAVAILABLE"]);
  });

  it("UT-CAT-TRGC-055 [R-TGT-13]: 契機の対象を先頭にする並び順は、対象を持つ契機のPSだけが使える", () => {
    const targetBindings: EffectSequenceInput["targetBindings"] = [
      {
        targetBindingId: "TGT_INCLUDING",
        selector: {
          kind: "SELECT",
          side: "ENEMY",
          count: 3,
          order: ["TRIGGER_TARGET_FIRST", "DEFAULT"],
        },
      },
    ];
    const steps = [action("ACT_MARKER", { kind: "BINDING", targetBindingId: "TGT_INCLUDING" })];
    const resolution = { kind: "IMMEDIATE", targetBindings, steps } as const;

    expect(rulesOf({ skills: [ps([trigger("DamageApplied")], { resolution })] })).toEqual([]);
    expect(rulesOf({ skills: [ps([trigger("TurnStarted")], { resolution })] })).toEqual([
      "TRIGGER_CONTEXT_UNAVAILABLE",
    ]);
    for (const skillType of ["AS", "EX"] as const) {
      expect(rulesOf({ skills: [skill("SKL_ACTION", skillType, { resolution })] })).toEqual([
        "TRIGGER_CONTEXT_UNAVAILABLE",
      ]);
    }
  });

  it("UT-CAT-TRGC-041: 契機自身の条件が、その契機に無い発生元・対象を参照する定義を拒否する", () => {
    const targetAlive: ConditionDefinitionInput = {
      kind: "TARGET_STATE",
      target: { kind: "TRIGGER_TARGET" },
      field: "IS_ALIVE",
      op: "EQ",
      value: true,
    };
    expect(rulesOf({ skills: [ps([trigger("TurnStarted", targetAlive)])] })).toEqual([
      "TRIGGER_CONTEXT_UNAVAILABLE",
    ]);
    expect(rulesOf({ skills: [ps([trigger("DamageApplied", targetAlive)])] })).toEqual([]);
  });

  it("UT-CAT-TRGC-042: 単体対象の参照は、全契機が必ず1体を持つときだけ受理する", () => {
    expect(rulesOf({ skills: [branching([trigger("DamageApplied")])] })).toEqual([]);
    expect(
      rulesOf({ skills: [branching([trigger("DamageApplied"), trigger("SkillUseCompleted")])] }),
    ).toEqual(["TRIGGER_TARGET_SINGLE_NOT_GUARANTEED"]);
  });

  it("UT-CAT-TRGC-043: カウンター更新を契機にする単体参照は、該当する全更新経路の契機をたどって判定する", () => {
    const watching = branching([
      trigger("RuntimeCounterChanged", payload("counter", "EQ", NOTIFIED_COUNTER)),
    ]);
    const updating = (id: string, eventType: string, scope?: string) =>
      skill(id, "AS", { counterUpdates: [increment(NOTIFIED_COUNTER, trigger(eventType), scope)] });
    expect(rulesOf({ skills: [watching, updating("SKL_A", "DamageApplied")] })).toEqual([]);
    expect(
      rulesOf({
        skills: [
          watching,
          updating("SKL_A", "DamageApplied"),
          updating("SKL_B", "SkillUseCompleted"),
        ],
      }),
    ).toEqual(["TRIGGER_TARGET_SINGLE_NOT_GUARANTEED"]);
  });

  it("UT-CAT-TRGC-044: 元の使用が終わる経路の無いPSは、式・ステップ条件・入れ子のどこで合計ダメージを読んでも拒否する", () => {
    const counter = damage("ACT_COUNTER", {
      kind: "DAMAGE_RECEIVED_RATIO",
      sourceResult: "TRIGGER_SKILL_USE_DAMAGE_RECEIVED",
      ratio: 1,
    });
    const total: ConditionDefinitionInput = {
      kind: "TRIGGER_SKILL_USE_DAMAGE",
      field: "RECEIVED",
      op: "GT",
      value: 0,
    };
    const readers: Steps[] = [
      [action("ACT_COUNTER", { kind: "SELF" })],
      [{ ...action("ACT_MARKER"), stepCondition: total }],
      [
        {
          kind: "BRANCH",
          condition: total,
          thenSteps: [action("ACT_MARKER")],
          elseSteps: [],
        },
      ],
    ];
    const before = trigger("UnitBeingAttacked");
    const after = trigger("DamageApplied");
    for (const steps of readers) {
      const rules = (triggers: TriggerDefinitionInput[]) =>
        rulesOf({ skills: [ps(triggers, { steps })], effectActions: [counter] });
      expect(rules([before])).toEqual(["TRIGGER_SKILL_USE_DAMAGE_NEVER_SETTLED"]);
      expect(rules([trigger("TurnStarted")])).toEqual(["TRIGGER_SKILL_USE_DAMAGE_NEVER_SETTLED"]);
      expect(rules([after])).toEqual([]);
      expect(rules([before, after])).toEqual([]);
    }
  });

  it("UT-CAT-TRGC-045: 解決に必須の契機情報を、分岐の条件と入れ子の対象指定からも集める", () => {
    const steps: Steps = [
      {
        kind: "BRANCH",
        condition: {
          kind: "TRIGGER_SKILL_USE_DAMAGE",
          field: "RECEIVED",
          op: "GT",
          value: 0,
        },
        thenSteps: [action("ACT_MARKER", { kind: "TRIGGER_SOURCE" })],
        elseSteps: [],
      },
    ];
    const { skills, effectActions } = buildCatalogIndex({
      units: [],
      skills: [ps([trigger("UnitBeingAttacked"), trigger("DamageApplied")], { steps })],
      effectActions: BASE_EFFECTS,
      memories: [],
    });
    const [skill] = skills.values();
    expect([...activationContextNeeds(skill!.resolution, effectActions)].sort()).toEqual([
      "SETTLED_SKILL_USE",
      "SOURCE_UNIT",
    ]);
  });
});
