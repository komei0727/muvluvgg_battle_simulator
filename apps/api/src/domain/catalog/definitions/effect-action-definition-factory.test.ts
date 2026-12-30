import { describe, expect, it } from "vitest";
import { createEffectActionDefinition } from "./effect-action-definition-factory.js";
import { DomainValidationError } from "../../shared/errors.js";

describe("EffectActionDefinition", () => {
  it("UT-CAT-ACT-001: maps a minimal DAMAGE action with defaults filled in", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_DAMAGE_PHYSICAL_15600",
        kind: "DAMAGE",
        payload: { damageType: "PHYSICAL", formula: { kind: "SKILL_POWER", power: 1.56 } },
      },
      "effectAction",
    );
    expect(result).toEqual({
      effectActionDefinitionId: "ACT_DAMAGE_PHYSICAL_15600",
      kind: "DAMAGE",
      payload: {
        damageType: "PHYSICAL",
        formula: { kind: "SKILL_POWER", power: 1.56 },
        hitCount: 1,
        critical: { mode: "NORMAL" },
        accuracy: { mode: "NORMAL" },
        piercing: { defenseIgnoreRate: 0, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
        damageModifiers: [],
        link: { enabled: false },
      },
      metadata: { tags: [] },
    });
  });

  it("UT-CAT-ACT-002: rejects a kind that is not in EFFECT_ACTION_KINDS", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_UNKNOWN_1",
          kind: "APPLY_TIME_STOP",
          payload: {},
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-003: rejects DAMAGE piercing rates outside [0, 1]", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_DAMAGE_1",
          kind: "DAMAGE",
          payload: {
            damageType: "PHYSICAL",
            formula: { kind: "CONSTANT", value: 1 },
            piercing: { defenseIgnoreRate: 1.5, shieldIgnoreRate: 0, damageReductionIgnoreRate: 0 },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-004: maps EFFECT_IMMUNITY with maxBlocks null and a required duration", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_IMMUNITY_DEBUFF",
        kind: "EFFECT_IMMUNITY",
        payload: {
          categories: ["DEBUFF"],
          duration: { timeLimit: { unit: "ACTION", count: 1 }, dispellable: true },
          maxBlocks: null,
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("EFFECT_IMMUNITY");
    if (result.kind === "EFFECT_IMMUNITY") {
      expect(result.payload.maxBlocks).toBeNull();
      expect(result.payload.duration.timeLimit).toEqual({ unit: "ACTION", count: 1 });
    }
  });

  it("UT-CAT-ACT-005: rejects EFFECT_IMMUNITY when duration is omitted (instantaneous is invalid)", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_IMMUNITY_DEBUFF",
          kind: "EFFECT_IMMUNITY",
          payload: { categories: ["DEBUFF"], maxBlocks: null },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-121: rejects EFFECT_IMMUNITY when maxBlocks is omitted entirely", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_IMMUNITY_DEBUFF",
          kind: "EFFECT_IMMUNITY",
          payload: {
            categories: ["DEBUFF"],
            duration: { timeLimit: { unit: "ACTION", count: 1 }, dispellable: true },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-122: rejects EFFECT_IMMUNITY when maxBlocks is a non-integer, non-null value", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_IMMUNITY_DEBUFF",
          kind: "EFFECT_IMMUNITY",
          payload: {
            categories: ["DEBUFF"],
            duration: { timeLimit: { unit: "ACTION", count: 1 }, dispellable: true },
            maxBlocks: -1,
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-006: maps APPLY_DEATH_SURVIVAL with LETHAL_DAMAGE consumption and maxCount", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_DEATH_SURVIVAL_1",
        kind: "APPLY_DEATH_SURVIVAL",
        payload: {
          trigger: { lethalDamageOnly: true },
          survivalHp: { kind: "CONSTANT", value: 1 },
          healAfterSurvival: { kind: "MAX_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.65 },
          duration: {
            timeLimit: { unit: "BATTLE", count: 1 },
            consumption: { kind: "LETHAL_DAMAGE", maxCount: 1 },
            dispellable: true,
          },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_DEATH_SURVIVAL");
    if (result.kind === "APPLY_DEATH_SURVIVAL") {
      expect(result.payload.duration.consumption).toEqual({ kind: "LETHAL_DAMAGE", maxCount: 1 });
      expect(result.payload.survivalHp).toEqual({ kind: "CONSTANT", value: 1 });
    }
  });

  it("UT-CAT-ACT-123: rejects APPLY_DEATH_SURVIVAL when trigger.lethalDamageOnly is not a boolean", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_DEATH_SURVIVAL_1",
          kind: "APPLY_DEATH_SURVIVAL",
          payload: {
            trigger: { lethalDamageOnly: "true" },
            survivalHp: { kind: "CONSTANT", value: 1 },
            healAfterSurvival: null,
            duration: { timeLimit: { unit: "BATTLE", count: 1 }, dispellable: true },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-153 (R-INT-01): APPLY_DEATH_SURVIVAL.healTiming defaults to ON_SURVIVAL and accepts AFTER_ATTACK", () => {
    const payload = (healTiming?: string) => ({
      effectActionDefinitionId: "ACT_DEATH_SURVIVAL_1",
      kind: "APPLY_DEATH_SURVIVAL",
      payload: {
        trigger: { lethalDamageOnly: true },
        survivalHp: { kind: "CONSTANT", value: 1 },
        healAfterSurvival: { kind: "MAX_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.5 },
        ...(healTiming === undefined ? {} : { healTiming }),
        duration: { timeLimit: { unit: "BATTLE", count: 1 }, dispellable: true },
      },
    });
    const omitted = createEffectActionDefinition(payload(), "effectAction");
    const afterAttack = createEffectActionDefinition(payload("AFTER_ATTACK"), "effectAction");
    expect(omitted.kind === "APPLY_DEATH_SURVIVAL" && omitted.payload.healTiming).toBe(
      "ON_SURVIVAL",
    );
    expect(afterAttack.kind === "APPLY_DEATH_SURVIVAL" && afterAttack.payload.healTiming).toBe(
      "AFTER_ATTACK",
    );
    expect(() => createEffectActionDefinition(payload("LATER"), "effectAction")).toThrow(
      DomainValidationError,
    );
  });

  it("UT-CAT-ACT-154 (R-INT-01): rejects APPLY_DEATH_SURVIVAL.healTiming without healAfterSurvival", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_DEATH_SURVIVAL_1",
          kind: "APPLY_DEATH_SURVIVAL",
          payload: {
            trigger: { lethalDamageOnly: true },
            survivalHp: { kind: "CONSTANT", value: 1 },
            healAfterSurvival: null,
            healTiming: "AFTER_ATTACK",
            duration: { timeLimit: { unit: "BATTLE", count: 1 }, dispellable: true },
          },
        },
        "effectAction",
      ),
    ).toThrow(/requires healAfterSurvival/);
  });

  it("UT-CAT-ACT-161 [R-SHD-04]: maps APPLY_SHIELD_DAMAGE_MOD with a signed formula and STACKABLE or NON_STACKABLE stacking", () => {
    for (const mode of ["STACKABLE", "NON_STACKABLE"] as const) {
      const result = createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_SHIELD_VULN",
          kind: "APPLY_SHIELD_DAMAGE_MOD",
          payload: {
            formula: { kind: "CONSTANT", value: 0.2 },
            stacking: { mode },
            duration: { dispellable: true, timeLimit: { unit: "BATTLE", count: 1 } },
          },
        },
        "effectAction",
      );
      expect(result).toMatchObject({
        kind: "APPLY_SHIELD_DAMAGE_MOD",
        payload: {
          formula: { kind: "CONSTANT", value: 0.2 },
          stacking: { mode },
          duration: { timeLimit: { unit: "BATTLE", count: 1 } },
        },
      });
    }
  });

  it("UT-CAT-ACT-162 [R-SHD-04]: rejects APPLY_SHIELD_DAMAGE_MOD without formula, with a direction, or with stacking.max", () => {
    const duration = { timeLimit: { unit: "BATTLE", count: 1 } };
    const formula = { kind: "CONSTANT", value: -0.2 };
    for (const payload of [
      { stacking: { mode: "STACKABLE" }, duration },
      { formula, direction: "INCOMING", stacking: { mode: "STACKABLE" }, duration },
      { formula, stacking: { mode: "NON_STACKABLE", max: 1 }, duration },
    ]) {
      expect(() =>
        createEffectActionDefinition(
          { effectActionDefinitionId: "ACT_SHIELD_VULN", kind: "APPLY_SHIELD_DAMAGE_MOD", payload },
          "effectAction",
        ),
      ).toThrow(DomainValidationError);
    }
  });

  function conditionalDamageMod(overrides: {
    readonly direction?: string;
    readonly condition?: unknown;
    readonly damageThreshold?: unknown;
    readonly consumption?: Record<string, unknown>;
  }) {
    const condition =
      "condition" in overrides
        ? overrides.condition
        : { kind: "UNIT_HAS_MARKER", unit: "OPPONENT", markerId: "MARKER_YUZAME" };
    return {
      effectActionDefinitionId: "ACT_YUZAME_GUARD",
      kind: "APPLY_DAMAGE_MOD",
      payload: {
        direction: overrides.direction ?? "INCOMING",
        damageType: null,
        formula: { kind: "CONSTANT", value: -0.25 },
        ...(condition !== undefined ? { condition } : {}),
        ...(overrides.damageThreshold !== undefined
          ? { damageThreshold: overrides.damageThreshold }
          : {}),
        stacking: { mode: "STACKABLE" },
        duration: {
          dispellable: true,
          timeLimit: { unit: "BATTLE", count: 1 },
          consumption: overrides.consumption ?? {
            kind: "INCOMING_HIT",
            maxCount: 3,
            onlyWhenConditionMet: true,
          },
        },
      },
    } as Parameters<typeof createEffectActionDefinition>[0];
  }

  it("UT-CAT-ACT-163 [R-EFF-07]: accepts consumption.onlyWhenConditionMet on a conditional APPLY_DAMAGE_MOD whose direction matches the hit kind", () => {
    expect(
      createEffectActionDefinition(conditionalDamageMod({}), "effectAction").payload,
    ).toMatchObject({
      duration: { consumption: { kind: "INCOMING_HIT", maxCount: 3, onlyWhenConditionMet: true } },
    });
    expect(
      createEffectActionDefinition(
        conditionalDamageMod({
          direction: "OUTGOING",
          consumption: { kind: "OUTGOING_HIT", maxCount: 2, onlyWhenConditionMet: true },
        }),
        "effectAction",
      ).payload,
    ).toMatchObject({ duration: { consumption: { onlyWhenConditionMet: true } } });
  });

  it.each([
    { label: "no condition", overrides: { condition: undefined } },
    {
      label: "a non-hit consumption kind",
      overrides: {
        consumption: { kind: "NEXT_INCOMING_ATTACK", maxCount: 1, onlyWhenConditionMet: true },
      },
    },
    {
      label: "a direction that does not match the hit kind",
      overrides: {
        consumption: { kind: "OUTGOING_HIT", maxCount: 3, onlyWhenConditionMet: true },
      },
    },
    {
      label: "a damageThreshold",
      overrides: {
        damageThreshold: {
          op: "GT",
          formula: { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.1 },
        },
      },
    },
    {
      label: "the value false",
      overrides: {
        consumption: { kind: "INCOMING_HIT", maxCount: 3, onlyWhenConditionMet: false },
      },
    },
  ])(
    "UT-CAT-ACT-164 [R-EFF-07]: rejects consumption.onlyWhenConditionMet with $label",
    ({ overrides }) => {
      expect(() =>
        createEffectActionDefinition(conditionalDamageMod(overrides), "effectAction"),
      ).toThrow(DomainValidationError);
    },
  );

  it("UT-CAT-ACT-165 [R-EFF-07]: rejects consumption.onlyWhenConditionMet on a kind other than APPLY_DAMAGE_MOD", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_STAT_UP",
          kind: "APPLY_STAT_MOD",
          payload: {
            stat: "ATTACK",
            valueType: "RATIO",
            formula: { kind: "CONSTANT", value: 0.1 },
            stacking: { mode: "STACKABLE" },
            duration: {
              dispellable: true,
              consumption: { kind: "OUTGOING_HIT", maxCount: 1, onlyWhenConditionMet: true },
            },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-155 [R-DMG-08]: maps APPLY_SKILL_POWER_MOD with a signed rateDelta and STACKABLE stacking", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_SKILL_POWER_DOWN",
        kind: "APPLY_SKILL_POWER_MOD",
        payload: {
          rateDelta: { kind: "CONSTANT", value: -0.75 },
          stacking: { mode: "STACKABLE" },
          duration: {
            dispellable: true,
            timeLimit: { unit: "ACTION", count: 1, countGrantAction: true },
          },
        },
      },
      "effectAction",
    );
    expect(result).toMatchObject({
      kind: "APPLY_SKILL_POWER_MOD",
      payload: {
        rateDelta: { kind: "CONSTANT", value: -0.75 },
        stacking: { mode: "STACKABLE" },
        duration: { timeLimit: { unit: "ACTION", count: 1, countGrantAction: true } },
      },
    });
  });

  it("UT-CAT-ACT-156 [R-DMG-08]: rejects APPLY_SKILL_POWER_MOD without rateDelta or with an unknown key", () => {
    const duration = { timeLimit: { unit: "ACTION", count: 1 } };
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_SKILL_POWER_DOWN",
          kind: "APPLY_SKILL_POWER_MOD",
          payload: { stacking: { mode: "STACKABLE" }, duration },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_SKILL_POWER_DOWN",
          kind: "APPLY_SKILL_POWER_MOD",
          payload: {
            rateDelta: { kind: "CONSTANT", value: -0.75 },
            direction: "OUTGOING",
            stacking: { mode: "STACKABLE" },
            duration,
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-157 [R-DMG-08]: maps APPLY_SKILL_POWER_BONUS with a powerDelta on the Catalog power scale", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_SKILL_POWER_BONUS",
        kind: "APPLY_SKILL_POWER_BONUS",
        payload: {
          powerDelta: { kind: "CONSTANT", value: 0.075 },
          stacking: { mode: "STACKABLE" },
          duration: { dispellable: true, timeLimit: { unit: "TURN", count: 1 } },
        },
      },
      "effectAction",
    );
    expect(result).toMatchObject({
      kind: "APPLY_SKILL_POWER_BONUS",
      payload: {
        powerDelta: { kind: "CONSTANT", value: 0.075 },
        stacking: { mode: "STACKABLE" },
        duration: { timeLimit: { unit: "TURN", count: 1 } },
      },
    });
  });

  it("UT-CAT-ACT-158 [R-DMG-08]: rejects APPLY_SKILL_POWER_BONUS without powerDelta, with rateDelta, or with NON_STACKABLE", () => {
    const duration = { timeLimit: { unit: "TURN", count: 1 } };
    const create = (payload: Record<string, unknown>) => () =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_SKILL_POWER_BONUS",
          kind: "APPLY_SKILL_POWER_BONUS",
          payload,
        },
        "effectAction",
      );
    expect(create({ stacking: { mode: "STACKABLE" }, duration })).toThrow(DomainValidationError);
    // 乗算の`APPLY_SKILL_POWER_MOD`の欄を取り違えた定義は受理しない。
    expect(
      create({
        powerDelta: { kind: "CONSTANT", value: 0.075 },
        rateDelta: { kind: "CONSTANT", value: 0.075 },
        stacking: { mode: "STACKABLE" },
        duration,
      }),
    ).toThrow(DomainValidationError);
    expect(
      create({
        powerDelta: { kind: "CONSTANT", value: 0.075 },
        stacking: { mode: "NON_STACKABLE" },
        duration,
      }),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-159 [R-ACT-04]: maps APPLY_RESOURCE_GAIN_MOD gainSources, and omits the key when not declared", () => {
    const create = (extra: Record<string, unknown>) =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_EX_GAIN_UP",
          kind: "APPLY_RESOURCE_GAIN_MOD",
          payload: {
            resource: "EX_GAUGE",
            rateDelta: { kind: "CONSTANT", value: 1 },
            stacking: { mode: "STACKABLE" },
            duration: { timeLimit: { unit: "BATTLE", count: 1 } },
            ...extra,
          },
        },
        "effectAction",
      );
    const limited = create({ gainSources: ["AS"] });
    expect(limited.kind === "APPLY_RESOURCE_GAIN_MOD" && limited.payload.gainSources).toEqual([
      "AS",
    ]);
    const unlimited = create({});
    expect(unlimited.kind === "APPLY_RESOURCE_GAIN_MOD" && "gainSources" in unlimited.payload).toBe(
      false,
    );
  });

  it("UT-CAT-ACT-160 [R-ACT-04]: rejects APPLY_RESOURCE_GAIN_MOD gainSources that are empty, unknown, or duplicated", () => {
    const create = (gainSources: unknown) => () =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_EX_GAIN_UP",
          kind: "APPLY_RESOURCE_GAIN_MOD",
          payload: {
            resource: "EX_GAUGE",
            gainSources,
            rateDelta: { kind: "CONSTANT", value: 1 },
            stacking: { mode: "STACKABLE" },
            duration: { timeLimit: { unit: "BATTLE", count: 1 } },
          },
        },
        "effectAction",
      );
    expect(create([])).toThrow(DomainValidationError);
    expect(create(["EX"])).toThrow(DomainValidationError);
    expect(create(["AS", "AS"])).toThrow(DomainValidationError);
    expect(create("AS")).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-007:maps APPLY_TARGET_REDIRECT with a SELF redirect", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_REDIRECT_SELF",
        kind: "APPLY_TARGET_REDIRECT",
        payload: {
          redirectTo: { kind: "SELF" },
          appliesTo: { actionKinds: ["DAMAGE"] },
          duration: { timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE" }, dispellable: true },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_TARGET_REDIRECT");
  });

  it("UT-CAT-ACT-008: maps APPLY_COVER with damageShareRate and guardRate", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_COVER_1",
        kind: "APPLY_COVER",
        payload: {
          coverer: { kind: "SELF" },
          damageShareRate: 1.0,
          guardRate: 0.5,
          appliesTo: { actionKinds: ["DAMAGE"] },
          duration: { timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE" }, dispellable: true },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_COVER");
    if (result.kind === "APPLY_COVER") {
      expect(result.payload.damageShareRate).toBe(1.0);
      expect(result.payload.guardRate).toBe(0.5);
    }
  });

  it("UT-CAT-ACT-009: rejects APPLY_COVER guardRate outside [0, 1]", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_COVER_1",
          kind: "APPLY_COVER",
          payload: {
            coverer: { kind: "SELF" },
            damageShareRate: 1,
            guardRate: 1.2,
            appliesTo: { actionKinds: ["DAMAGE"] },
            duration: { timeLimit: { unit: "ACTION", count: 1 }, dispellable: true },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-010: maps APPLY_REFLECT reflecting to TRIGGER_SOURCE", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_REFLECT_1",
        kind: "APPLY_REFLECT",
        payload: {
          reflectTo: { kind: "TRIGGER_SOURCE" },
          formula: {
            kind: "DAMAGE_RECEIVED_RATIO",
            sourceResult: "LAST_DAMAGE_RECEIVED",
            ratio: 0.5,
          },
          timing: "AFTER_DAMAGE_APPLIED",
          allowRecursiveReflect: false,
          duration: { timeLimit: { unit: "ACTION", count: 1 }, dispellable: true },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_REFLECT");
  });

  it("UT-CAT-ACT-124: rejects APPLY_REFLECT when allowRecursiveReflect is not a boolean", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_REFLECT_1",
          kind: "APPLY_REFLECT",
          payload: {
            reflectTo: { kind: "TRIGGER_SOURCE" },
            formula: { kind: "CONSTANT", value: 1 },
            timing: "AFTER_DAMAGE_APPLIED",
            allowRecursiveReflect: "yes",
            duration: { timeLimit: { unit: "ACTION", count: 1 }, dispellable: true },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-011: rejects APPLY_REFLECT when duration is omitted", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_REFLECT_1",
          kind: "APPLY_REFLECT",
          payload: {
            reflectTo: { kind: "TRIGGER_SOURCE" },
            formula: { kind: "CONSTANT", value: 1 },
            timing: "AFTER_DAMAGE_APPLIED",
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-012: maps requiredCapabilities as branded CapabilityIds", () => {});

  it("UT-CAT-ACT-013: does not existence-check a BINDING TargetReference inside a standalone payload", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_REDIRECT_1",
        kind: "APPLY_TARGET_REDIRECT",
        payload: {
          redirectTo: { kind: "BINDING", targetBindingId: "TGT_WHATEVER" },
          appliesTo: { actionKinds: ["DAMAGE"] },
          duration: { timeLimit: { unit: "ACTION", count: 1 }, dispellable: true },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_TARGET_REDIRECT");
  });

  it("UT-CAT-ACT-014: maps a HEAL action with an explicit overheal policy", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_HEAL_1",
        kind: "HEAL",
        payload: {
          formula: { kind: "MAX_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.45 },
          overheal: "DISCARD",
        },
      },
      "effectAction",
    );
    expect(result).toMatchObject({ kind: "HEAL", payload: { overheal: "DISCARD" } });
  });

  it("UT-CAT-ACT-015: rejects an unknown overheal policy", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_HEAL_1",
          kind: "HEAL",
          payload: { formula: { kind: "CONSTANT", value: 1 }, overheal: "BANK" },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-016: maps APPLY_CONTINUOUS_HEAL with timing and duration", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_CONT_HEAL_1",
        kind: "APPLY_CONTINUOUS_HEAL",
        payload: {
          formula: { kind: "MAX_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.1 },
          timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
          duration: { timeLimit: { unit: "ACTION", count: 2 }, dispellable: true },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_CONTINUOUS_HEAL");
    if (result.kind === "APPLY_CONTINUOUS_HEAL") {
      expect(result.payload.timing).toEqual({
        eventType: "ActionStarted",
        targetSelector: "EFFECT_OWNER",
      });
    }
  });

  it("UT-CAT-ACT-141 [R-HEAL-03]: maps APPLY_CONTINUOUS_HEAL evaluation, leaving it undefined (re-evaluated on every fire) when omitted", () => {
    const create = (evaluation?: string) =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_CONT_HEAL_SNAPSHOT",
          kind: "APPLY_CONTINUOUS_HEAL",
          payload: {
            formula: { kind: "MISSING_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.25 },
            timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
            ...(evaluation !== undefined ? { evaluation } : {}),
            duration: { timeLimit: { unit: "ACTION", count: 2 }, dispellable: true },
          },
        },
        "effectAction",
      );
    const onApply = create("ON_APPLY");
    const omitted = create();
    expect(onApply.kind === "APPLY_CONTINUOUS_HEAL" && onApply.payload.evaluation).toBe("ON_APPLY");
    expect(omitted.kind === "APPLY_CONTINUOUS_HEAL" && omitted.payload.evaluation).toBeUndefined();
  });

  it("UT-CAT-ACT-142 [R-HEAL-03]: rejects an APPLY_CONTINUOUS_HEAL evaluation other than ON_FIRE or ON_APPLY", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_CONT_HEAL_BAD",
          kind: "APPLY_CONTINUOUS_HEAL",
          payload: {
            formula: { kind: "MISSING_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.25 },
            timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
            evaluation: "ON_EXPIRE",
            duration: { timeLimit: { unit: "ACTION", count: 2 }, dispellable: true },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-017: maps APPLY_STAT_MOD with RATIO valueType and STACKABLE stacking", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_STAT_MOD_1",
        kind: "APPLY_STAT_MOD",
        payload: {
          stat: "ATTACK",
          valueType: "RATIO",
          formula: { kind: "CONSTANT", value: 0.2 },
          stacking: { mode: "STACKABLE" },
          duration: { timeLimit: { unit: "ACTION", count: 2 }, dispellable: true },
        },
      },
      "effectAction",
    );
    expect(result).toMatchObject({
      kind: "APPLY_STAT_MOD",
      payload: { stat: "ATTACK", valueType: "RATIO", stacking: { mode: "STACKABLE", max: null } },
    });
  });

  it("UT-CAT-ACT-018: rejects APPLY_STAT_MOD with an unknown stacking mode", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_STAT_MOD_1",
          kind: "APPLY_STAT_MOD",
          payload: {
            stat: "ATTACK",
            valueType: "RATIO",
            formula: { kind: "CONSTANT", value: 0.2 },
            // M7-012（Issue #266）で`NON_STACKABLE`が有効値になったため、この
            // 拒否ケースはenumに存在しない値（Marker側の`stack.policy`と混同した
            // 誤authoring）へ差し替えた。
            stacking: { mode: "REFRESH" },
            duration: { timeLimit: { unit: "ACTION", count: 2 } },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-019: maps APPLY_DAMAGE_MOD with a null damageType (applies to any damage type)", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_DAMAGE_MOD_1",
        kind: "APPLY_DAMAGE_MOD",
        payload: {
          direction: "OUTGOING",
          formula: { kind: "CONSTANT", value: 0.03 },
          stacking: { mode: "STACKABLE" },
          duration: { timeLimit: { unit: "BATTLE", count: 1 } },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_DAMAGE_MOD");
    if (result.kind === "APPLY_DAMAGE_MOD") {
      expect(result.payload.damageType).toBeNull();
    }
  });

  it("UT-CAT-ACT-020: rejects APPLY_DAMAGE_MOD with an unknown direction", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_DAMAGE_MOD_1",
          kind: "APPLY_DAMAGE_MOD",
          payload: {
            direction: "SIDEWAYS",
            formula: { kind: "CONSTANT", value: 0.03 },
            stacking: { mode: "STACKABLE" },
            duration: { timeLimit: { unit: "BATTLE", count: 1 } },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-166 [R-EFF-05]: accepts APPLY_DAMAGE_MOD with NON_STACKABLE, but not together with a damageThreshold", () => {
    const payload = {
      direction: "INCOMING",
      formula: { kind: "CONSTANT", value: -0.25 },
      stacking: { mode: "NON_STACKABLE" },
      duration: { timeLimit: { unit: "BATTLE", count: 1 } },
    };
    const result = createEffectActionDefinition(
      { effectActionDefinitionId: "ACT_DAMAGE_MOD_1", kind: "APPLY_DAMAGE_MOD", payload },
      "effectAction",
    );
    expect(result.payload).toMatchObject({ stacking: { mode: "NON_STACKABLE" } });
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_DAMAGE_MOD_1",
          kind: "APPLY_DAMAGE_MOD",
          payload: {
            ...payload,
            damageThreshold: {
              op: "GT",
              formula: { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.1 },
            },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-083 (DMG-002, Issue #192): maps an APPLY_DAMAGE_MOD dynamic condition tree", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_DAMAGE_MOD_1",
        kind: "APPLY_DAMAGE_MOD",
        payload: {
          direction: "INCOMING",
          formula: { kind: "CONSTANT", value: -0.3 },
          condition: {
            kind: "AND",
            conditions: [
              {
                kind: "UNIT_STATE",
                unit: "EFFECT_OWNER",
                field: "HP_RATIO",
                op: "GTE",
                value: 0.65,
              },
              { kind: "UNIT_HAS_MARKER", unit: "OPPONENT", markerId: "MARKER_UKIASHI" },
              { kind: "HP_RATIO_COMPARISON", left: "OPPONENT", op: "GT", right: "EFFECT_OWNER" },
            ],
          },
          stacking: { mode: "STACKABLE" },
          duration: { timeLimit: { unit: "BATTLE", count: 1 } },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_DAMAGE_MOD");
    if (result.kind === "APPLY_DAMAGE_MOD") {
      expect(result.payload.condition).toEqual({
        kind: "AND",
        conditions: [
          { kind: "UNIT_STATE", unit: "EFFECT_OWNER", field: "HP_RATIO", op: "GTE", value: 0.65 },
          { kind: "UNIT_HAS_MARKER", unit: "OPPONENT", markerId: "MARKER_UKIASHI" },
          { kind: "HP_RATIO_COMPARISON", left: "OPPONENT", op: "GT", right: "EFFECT_OWNER" },
        ],
      });
    }
  });

  it("UT-CAT-ACT-084 (DMG-002, Issue #192): leaves an APPLY_DAMAGE_MOD condition undefined when the payload omits it", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_DAMAGE_MOD_1",
        kind: "APPLY_DAMAGE_MOD",
        payload: {
          direction: "OUTGOING",
          formula: { kind: "CONSTANT", value: 0.1 },
          stacking: { mode: "STACKABLE" },
          duration: { timeLimit: { unit: "BATTLE", count: 1 } },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_DAMAGE_MOD");
    if (result.kind === "APPLY_DAMAGE_MOD") {
      expect(result.payload.condition).toBeUndefined();
    }
  });

  it("UT-CAT-ACT-085 (DMG-002, Issue #192): rejects an APPLY_DAMAGE_MOD condition that references a unit outside the two-unit damage scope", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_DAMAGE_MOD_1",
          kind: "APPLY_DAMAGE_MOD",
          payload: {
            direction: "INCOMING",
            formula: { kind: "CONSTANT", value: -0.3 },
            condition: {
              kind: "UNIT_STATE",
              unit: "TRIGGER_SOURCE",
              field: "HP_RATIO",
              op: "GTE",
              value: 0.65,
            },
            stacking: { mode: "STACKABLE" },
            duration: { timeLimit: { unit: "BATTLE", count: 1 } },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-108 (R-DMG-07): maps APPLY_DAMAGE_MOD INCOMING with a damageThreshold (only large hits are reduced)", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_DAMAGE_MOD_1",
        kind: "APPLY_DAMAGE_MOD",
        payload: {
          direction: "INCOMING",
          damageType: null,
          formula: { kind: "CONSTANT", value: -0.5 },
          stacking: { mode: "STACKABLE" },
          duration: {
            timeLimit: { unit: "BATTLE", count: 1 },
            consumption: { kind: "INCOMING_HIT", maxCount: 3 },
          },
          damageThreshold: {
            op: "GT",
            formula: { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.2 },
          },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_DAMAGE_MOD");
    if (result.kind === "APPLY_DAMAGE_MOD") {
      expect(result.payload.damageThreshold).toEqual({
        op: "GT",
        formula: { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.2 },
      });
    }
  });

  it("UT-CAT-ACT-167 [R-DMG-09]: maps APPLY_DAMAGE_MOD with guard: true, and omits guard when false or absent", () => {
    const base = {
      direction: "INCOMING",
      damageType: null,
      formula: { kind: "CONSTANT", value: -0.2 },
      stacking: { mode: "STACKABLE" },
      duration: { consumption: { kind: "NEXT_INCOMING_ATTACK", maxCount: 1 } },
    };
    const create = (payload: Record<string, unknown>) =>
      createEffectActionDefinition(
        { effectActionDefinitionId: "ACT_GUARD_1", kind: "APPLY_DAMAGE_MOD", payload },
        "effectAction",
      );
    const guarded = create({ ...base, guard: true });
    expect(guarded.payload).toMatchObject({ guard: true });
    for (const payload of [base, { ...base, guard: false }]) {
      expect(create(payload).payload).not.toHaveProperty("guard");
    }
    // 下限 −1（100%ガード）は受理する。
    expect(
      create({ ...base, guard: true, formula: { kind: "CONSTANT", value: -1 } }).payload,
    ).toMatchObject({ guard: true });
  });

  it("UT-CAT-ACT-168 [R-DMG-09]: rejects guard: true outside INCOMING / negative CONSTANT, with a damageThreshold, or as a non-boolean", () => {
    const base = {
      direction: "INCOMING",
      damageType: null,
      formula: { kind: "CONSTANT", value: -0.2 },
      stacking: { mode: "STACKABLE" },
      duration: { consumption: { kind: "NEXT_INCOMING_ATTACK", maxCount: 1 } },
      guard: true,
    };
    const invalid: readonly { label: string; payload: Record<string, unknown> }[] = [
      { label: "OUTGOING", payload: { ...base, direction: "OUTGOING" } },
      { label: "zero", payload: { ...base, formula: { kind: "CONSTANT", value: 0 } } },
      { label: "positive", payload: { ...base, formula: { kind: "CONSTANT", value: 0.2 } } },
      { label: "below -1", payload: { ...base, formula: { kind: "CONSTANT", value: -1.5 } } },
      {
        label: "non-CONSTANT formula",
        payload: { ...base, formula: { kind: "STAT_RATIO", stat: "ATTACK", ratio: 0.1 } },
      },
      {
        label: "damageThreshold",
        payload: {
          ...base,
          damageThreshold: {
            op: "GT",
            formula: { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.2 },
          },
        },
      },
      { label: "non-boolean", payload: { ...base, guard: "yes" } },
    ];
    for (const { label, payload } of invalid) {
      expect(
        () =>
          createEffectActionDefinition(
            { effectActionDefinitionId: "ACT_GUARD_1", kind: "APPLY_DAMAGE_MOD", payload },
            "effectAction",
          ),
        label,
      ).toThrow(DomainValidationError);
    }
  });

  it("UT-CAT-ACT-109 (R-DMG-07): rejects damageThreshold on an OUTGOING damage modifier", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_DAMAGE_MOD_1",
          kind: "APPLY_DAMAGE_MOD",
          payload: {
            direction: "OUTGOING",
            formula: { kind: "CONSTANT", value: 0.1 },
            stacking: { mode: "STACKABLE" },
            duration: { timeLimit: { unit: "BATTLE", count: 1 } },
            damageThreshold: {
              op: "GT",
              formula: { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.2 },
            },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-110 (R-DMG-07): rejects an APPLY_DAMAGE_MOD damageThreshold with an unknown op", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_DAMAGE_MOD_1",
          kind: "APPLY_DAMAGE_MOD",
          payload: {
            direction: "INCOMING",
            formula: { kind: "CONSTANT", value: -0.5 },
            stacking: { mode: "STACKABLE" },
            duration: { timeLimit: { unit: "BATTLE", count: 1 } },
            damageThreshold: { op: "ALMOST", formula: { kind: "CONSTANT", value: 100 } },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-086 (DMG-002, Issue #192): rejects an APPLY_DAMAGE_MOD UNIT_STATE field that damage-time resolution cannot evaluate", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_DAMAGE_MOD_1",
          kind: "APPLY_DAMAGE_MOD",
          payload: {
            direction: "INCOMING",
            formula: { kind: "CONSTANT", value: -0.3 },
            condition: {
              kind: "UNIT_STATE",
              unit: "EFFECT_OWNER",
              field: "UNIT_TYPE",
              op: "EQ",
              value: "TSF",
            },
            stacking: { mode: "STACKABLE" },
            duration: { timeLimit: { unit: "BATTLE", count: 1 } },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-021: maps MODIFY_RESOURCE with bounds.max as CURRENT_MAX", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MODIFY_PP_1",
        kind: "MODIFY_RESOURCE",
        payload: {
          resource: "PP",
          operation: "ADD",
          formula: { kind: "CONSTANT", value: -2 },
          bounds: { min: 0, max: "CURRENT_MAX" },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("MODIFY_RESOURCE");
    if (result.kind === "MODIFY_RESOURCE") {
      expect(result.payload.bounds).toEqual({ min: 0, max: "CURRENT_MAX" });
    }
  });

  it("UT-CAT-ACT-022: maps MODIFY_RESOURCE without bounds", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MODIFY_PP_1",
        kind: "MODIFY_RESOURCE",
        payload: {
          resource: "EX_GAUGE",
          operation: "SET_TO_MAX",
          formula: { kind: "CONSTANT", value: 0 },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("MODIFY_RESOURCE");
    if (result.kind === "MODIFY_RESOURCE") {
      expect(result.payload.bounds).toBeUndefined();
    }
  });

  it("UT-CAT-ACT-023: rejects MODIFY_RESOURCE with an unknown operation", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_MODIFY_PP_1",
          kind: "MODIFY_RESOURCE",
          payload: {
            resource: "PP",
            operation: "MULTIPLY",
            formula: { kind: "CONSTANT", value: 1 },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-024: maps APPLY_STATUS FREEZE with damageAmplificationOnBreak", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_FREEZE_1",
        kind: "APPLY_STATUS",
        payload: {
          status: "FREEZE",
          duration: { timeLimit: { unit: "ACTION", count: 1 }, dispellable: true },
          damageAmplificationOnBreak: 0.5,
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_STATUS");
    if (result.kind === "APPLY_STATUS") {
      expect(result.payload.damageAmplificationOnBreak).toBe(0.5);
    }
  });

  it("UT-CAT-ACT-025: maps APPLY_STATUS EVASION with probability and appliesTo.incomingActionKinds", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_EVASION_1",
        kind: "APPLY_STATUS",
        payload: {
          status: "EVASION",
          duration: {
            timeLimit: { unit: "ACTION", count: 1 },
            consumption: { kind: "INCOMING_HIT", maxCount: 1 },
            dispellable: true,
          },
          probability: 1.0,
          appliesTo: { incomingActionKinds: ["DAMAGE"] },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_STATUS");
    if (result.kind === "APPLY_STATUS") {
      expect(result.payload.probability).toBe(1.0);
      expect(result.payload.appliesTo).toEqual({ incomingActionKinds: ["DAMAGE"] });
      expect(result.payload.duration.consumption).toEqual({ kind: "INCOMING_HIT", maxCount: 1 });
    }
  });

  it("UT-CAT-ACT-026: rejects APPLY_STATUS with an out-of-range probability", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_EVASION_1",
          kind: "APPLY_STATUS",
          payload: {
            status: "EVASION",
            duration: { timeLimit: { unit: "ACTION", count: 1 } },
            probability: 1.5,
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-027: rejects an unknown status", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_UNKNOWN_STATUS",
          kind: "APPLY_STATUS",
          payload: { status: "CONFUSED", duration: { timeLimit: { unit: "ACTION", count: 1 } } },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-028: maps APPLY_MARKER with a stack policy and max", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MARKER_CURSE",
        kind: "APPLY_MARKER",
        payload: {
          markerId: "MARKER_CURSE",
          stack: { policy: "ADD", max: 4 },
          duration: { timeLimit: { unit: "BATTLE", count: 1 }, dispellable: false },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_MARKER");
    if (result.kind === "APPLY_MARKER") {
      expect(result.payload.stack).toEqual({ policy: "ADD", max: 4 });
      expect(result.payload.duration.dispellable).toBe(false);
    }
  });

  it("UT-CAT-ACT-029: maps APPLY_MARKER stack.max as null (no cap)", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MARKER_CURSE",
        kind: "APPLY_MARKER",
        payload: {
          markerId: "MARKER_CURSE",
          stack: { policy: "REFRESH" },
          duration: { timeLimit: { unit: "BATTLE", count: 1 } },
        },
      },
      "effectAction",
    );
    if (result.kind === "APPLY_MARKER") {
      expect(result.payload.stack).toEqual({ policy: "REFRESH", max: null });
    }
  });

  it("UT-CAT-ACT-125: rejects APPLY_MARKER stack.max that is not an integer or null", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_MARKER_CURSE",
          kind: "APPLY_MARKER",
          payload: {
            markerId: "MARKER_CURSE",
            stack: { policy: "REFRESH", max: "unlimited" },
            duration: { timeLimit: { unit: "BATTLE", count: 1 } },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  // MARKER_STACK_DECAY_OVER_TIME（Issue #674）: `APPLY_SHIELD.decay`と同じ
  // COMPLETING契機で、Markerのスタック数を行動ごとに一定数減らす宣言。
  it("UT-CAT-ACT-131: maps APPLY_MARKER decay, defaulting to no decay", () => {
    const decaying = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MARKER_FIGHTING_SPIRIT",
        kind: "APPLY_MARKER",
        payload: {
          markerId: "MARKER_FIGHTING_SPIRIT",
          stack: { policy: "ADD", max: 8 },
          duration: { timeLimit: { unit: "BATTLE", count: 1 }, dispellable: false },
          decay: { unit: "ACTION", amount: 1 },
        },
      },
      "effectAction",
    );
    expect(decaying.kind).toBe("APPLY_MARKER");
    if (decaying.kind === "APPLY_MARKER") {
      expect(decaying.payload.decay).toEqual({ unit: "ACTION", amount: 1 });
    }

    const nonDecaying = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MARKER_CURSE",
        kind: "APPLY_MARKER",
        payload: {
          markerId: "MARKER_CURSE",
          stack: { policy: "ADD", max: 4 },
          duration: { timeLimit: { unit: "BATTLE", count: 1 } },
        },
      },
      "effectAction",
    );
    if (nonDecaying.kind === "APPLY_MARKER") {
      expect(nonDecaying.payload.decay).toBeUndefined();
    }
  });

  it("UT-CAT-ACT-132: rejects APPLY_MARKER decay with an unsupported unit or a non-positive amount", () => {
    for (const decay of [
      { unit: "TURN", amount: 1 },
      { unit: "ACTION", amount: 0 },
      { unit: "ACTION", amount: 1.5 },
    ]) {
      expect(() =>
        createEffectActionDefinition(
          {
            effectActionDefinitionId: "ACT_MARKER_1",
            kind: "APPLY_MARKER",
            payload: {
              markerId: "MARKER_1",
              stack: { policy: "ADD", max: 4 },
              duration: { timeLimit: { unit: "BATTLE", count: 1 } },
              decay,
            },
          },
          "effectAction",
        ),
      ).toThrow(DomainValidationError);
    }
  });

  // linkedEffects（Issue #673レビュー対応）: 「Markerのスタック1個につき固定量の
  // AppliedEffectを1個重複付与する」設計のための、逓減連動先ID宣言。除去側
  // （`effect-removal-service.ts`の`matchesCriteria`）がkindKey単位で一致判定する
  // ため、ここで名指しした1つのIDが、同じ`kindKey`を共有する他の
  // `EffectActionDefinition`（ユニット自身のスキル付与分・Memory付与分など）由来の
  // インスタンスも解除対象に含める。
  it("UT-CAT-ACT-133: maps APPLY_MARKER decay.linkedEffects, defaulting to no linkedEffects", () => {
    const withLinked = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MARKER_FIGHTING_SPIRIT",
        kind: "APPLY_MARKER",
        payload: {
          markerId: "MARKER_FIGHTING_SPIRIT",
          stack: { policy: "ADD", max: 8 },
          duration: { timeLimit: { unit: "BATTLE", count: 1 }, dispellable: false },
          decay: {
            unit: "ACTION",
            amount: 1,
            linkedEffects: ["ACT_ATK_UP", "ACT_CRIT_DMG_UP"],
          },
        },
      },
      "effectAction",
    );
    if (withLinked.kind === "APPLY_MARKER") {
      expect(withLinked.payload.decay).toEqual({
        unit: "ACTION",
        amount: 1,
        linkedEffects: ["ACT_ATK_UP", "ACT_CRIT_DMG_UP"],
      });
    }

    const withoutLinked = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MARKER_CURSE",
        kind: "APPLY_MARKER",
        payload: {
          markerId: "MARKER_CURSE",
          stack: { policy: "ADD", max: 4 },
          duration: { timeLimit: { unit: "BATTLE", count: 1 } },
          decay: { unit: "ACTION", amount: 1 },
        },
      },
      "effectAction",
    );
    if (withoutLinked.kind === "APPLY_MARKER") {
      expect(withoutLinked.payload.decay).toEqual({ unit: "ACTION", amount: 1 });
    }
  });

  it("UT-CAT-ACT-134: rejects APPLY_MARKER decay.linkedEffects when it is an empty array", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_MARKER_FIGHTING_SPIRIT",
          kind: "APPLY_MARKER",
          payload: {
            markerId: "MARKER_FIGHTING_SPIRIT",
            stack: { policy: "ADD", max: 8 },
            duration: { timeLimit: { unit: "BATTLE", count: 1 } },
            decay: { unit: "ACTION", amount: 1, linkedEffects: [] },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-030: rejects APPLY_MARKER with an unknown stack policy", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_MARKER_CURSE",
          kind: "APPLY_MARKER",
          payload: {
            markerId: "MARKER_CURSE",
            stack: { policy: "MULTIPLY" },
            duration: { timeLimit: { unit: "BATTLE", count: 1 } },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-031: maps REMOVE_MARKER", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_REMOVE_CURSE",
        kind: "REMOVE_MARKER",
        payload: { markerId: "MARKER_CURSE" },
      },
      "effectAction",
    );
    expect(result).toMatchObject({ kind: "REMOVE_MARKER", payload: { markerId: "MARKER_CURSE" } });
  });

  it("UT-CAT-ACT-032: maps APPLY_SUBUNIT with durability and additionalDamage formulas", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_SUBUNIT_1",
        kind: "APPLY_SUBUNIT",
        payload: {
          durability: {
            formula: {
              kind: "STAT_RATIO",
              source: { kind: "SKILL_SOURCE" },
              stat: "ATTACK",
              ratio: 1.0,
            },
          },
          additionalDamage: {
            formula: {
              kind: "SUBUNIT_ADDITIONAL_DAMAGE",
              ownerAttack: "CURRENT_ATTACK",
              providerAttack: "SOURCE_SNAPSHOT_ATTACK",
              skillMultiplier: 0.5,
              targetDefense: "TARGET_CURRENT_DEFENSE",
            },
          },
          duration: { dispellable: true },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_SUBUNIT");
  });

  it("UT-CAT-ACT-092: maps APPLY_SUBUNIT duration so the subunit can expire on its own (SUBUNIT_DURATION)", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_SUBUNIT_1",
        kind: "APPLY_SUBUNIT",
        payload: {
          durability: { formula: { kind: "CONSTANT", value: 100 } },
          additionalDamage: {
            formula: {
              kind: "SUBUNIT_ADDITIONAL_DAMAGE",
              ownerAttack: "CURRENT_ATTACK",
              providerAttack: "SOURCE_SNAPSHOT_ATTACK",
              skillMultiplier: 0.5,
              targetDefense: "TARGET_CURRENT_DEFENSE",
            },
          },
          duration: { timeLimit: { unit: "ACTION", count: 3 }, dispellable: true },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_SUBUNIT");
    if (result.kind === "APPLY_SUBUNIT") {
      expect(result.payload.duration.timeLimit).toEqual({ unit: "ACTION", count: 3 });
    }
  });

  it("UT-CAT-ACT-093: rejects APPLY_SUBUNIT without duration", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_SUBUNIT_1",
          kind: "APPLY_SUBUNIT",
          payload: {
            durability: { formula: { kind: "CONSTANT", value: 100 } },
            additionalDamage: {
              formula: {
                kind: "SUBUNIT_ADDITIONAL_DAMAGE",
                ownerAttack: "CURRENT_ATTACK",
                providerAttack: "SOURCE_SNAPSHOT_ATTACK",
                skillMultiplier: 0.5,
                targetDefense: "TARGET_CURRENT_DEFENSE",
              },
            },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-094: maps APPLY_SUBUNIT additionalDamage damageType and debuff (SUBUNIT_ADDITIONAL_DAMAGE_DEBUFF)", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_SUBUNIT_1",
        kind: "APPLY_SUBUNIT",
        payload: {
          durability: { formula: { kind: "CONSTANT", value: 100 } },
          additionalDamage: {
            formula: {
              kind: "SUBUNIT_ADDITIONAL_DAMAGE",
              ownerAttack: "CURRENT_ATTACK",
              providerAttack: "SOURCE_SNAPSHOT_ATTACK",
              skillMultiplier: 0.5,
              targetDefense: "TARGET_CURRENT_DEFENSE",
            },
            damageType: "EN",
            debuff: { effectActionDefinitionId: "ACT_SPEED_DOWN" },
          },
          duration: { dispellable: true },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_SUBUNIT");
    if (result.kind === "APPLY_SUBUNIT") {
      expect(result.payload.additionalDamage.damageType).toBe("EN");
      expect(result.payload.additionalDamage.debuff).toEqual({
        effectActionDefinitionId: "ACT_SPEED_DOWN",
      });
    }
  });

  it("UT-CAT-ACT-095: rejects APPLY_SUBUNIT additionalDamage with an unknown damageType", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_SUBUNIT_1",
          kind: "APPLY_SUBUNIT",
          payload: {
            durability: { formula: { kind: "CONSTANT", value: 100 } },
            additionalDamage: {
              formula: {
                kind: "SUBUNIT_ADDITIONAL_DAMAGE",
                ownerAttack: "CURRENT_ATTACK",
                providerAttack: "SOURCE_SNAPSHOT_ATTACK",
                skillMultiplier: 0.5,
                targetDefense: "TARGET_CURRENT_DEFENSE",
              },
              damageType: "FIRE",
            },
            duration: { dispellable: true },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-033: rejects EFFECT_IMMUNITY with SPECIFIC_EFFECT but no effectActionDefinitionIds", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_IMMUNITY_1",
          kind: "EFFECT_IMMUNITY",
          payload: {
            categories: ["SPECIFIC_EFFECT"],
            duration: { timeLimit: { unit: "ACTION", count: 1 } },
            maxBlocks: null,
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-034: maps EFFECT_IMMUNITY with SPECIFIC_EFFECT and effectActionDefinitionIds", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_IMMUNITY_1",
        kind: "EFFECT_IMMUNITY",
        payload: {
          categories: ["SPECIFIC_EFFECT"],
          effectActionDefinitionIds: ["ACT_DAMAGE_PHYSICAL_7020"],
          duration: { timeLimit: { unit: "ACTION", count: 1 } },
          maxBlocks: 2,
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("EFFECT_IMMUNITY");
    if (result.kind === "EFFECT_IMMUNITY") {
      expect(result.payload.effectActionDefinitionIds).toEqual(["ACT_DAMAGE_PHYSICAL_7020"]);
      expect(result.payload.maxBlocks).toBe(2);
    }
  });

  it("UT-CAT-ACT-070: maps EFFECT_IMMUNITY with categories STATUS and no statusKinds (whole-category immunity)", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_IMMUNITY_STATUS",
        kind: "EFFECT_IMMUNITY",
        payload: {
          categories: ["STATUS"],
          duration: { timeLimit: { unit: "ACTION", count: 1 } },
          maxBlocks: null,
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("EFFECT_IMMUNITY");
    if (result.kind === "EFFECT_IMMUNITY") {
      expect(result.payload.statusKinds).toBeUndefined();
    }
  });

  it("UT-CAT-ACT-071: maps EFFECT_IMMUNITY with categories STATUS and statusKinds scoped to STUN (R-EFF-03 granularity)", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_IMMUNITY_STUN",
        kind: "EFFECT_IMMUNITY",
        payload: {
          categories: ["STATUS"],
          statusKinds: ["STUN"],
          duration: { timeLimit: { unit: "ACTION", count: 2 } },
          maxBlocks: null,
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("EFFECT_IMMUNITY");
    if (result.kind === "EFFECT_IMMUNITY") {
      expect(result.payload.statusKinds).toEqual(["STUN"]);
    }
  });

  it("UT-CAT-ACT-072: rejects EFFECT_IMMUNITY statusKinds when categories does not include STATUS (would be silently ignored)", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_IMMUNITY_1",
          kind: "EFFECT_IMMUNITY",
          payload: {
            categories: ["DEBUFF"],
            statusKinds: ["STUN"],
            duration: { timeLimit: { unit: "ACTION", count: 1 } },
            maxBlocks: null,
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-135 [R-EFF-03]: maps EFFECT_IMMUNITY statKinds scoping a BUFF immunity to attack buffs", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_IMMUNITY_ATK_BUFF",
        kind: "EFFECT_IMMUNITY",
        payload: {
          categories: ["BUFF"],
          statKinds: ["ATTACK"],
          duration: { timeLimit: { unit: "ACTION", count: 2 } },
          maxBlocks: null,
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("EFFECT_IMMUNITY");
    if (result.kind === "EFFECT_IMMUNITY") {
      expect(result.payload.statKinds).toEqual(["ATTACK"]);
    }
  });

  it("UT-CAT-ACT-136 [R-EFF-03]: rejects EFFECT_IMMUNITY statKinds when categories includes neither BUFF nor DEBUFF (would be silently ignored)", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_IMMUNITY_1",
          kind: "EFFECT_IMMUNITY",
          payload: {
            categories: ["STATUS"],
            statKinds: ["ATTACK"],
            duration: { timeLimit: { unit: "ACTION", count: 1 } },
            maxBlocks: null,
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-137 [R-EFF-03]: rejects EFFECT_IMMUNITY with an empty or unknown statKinds entry", () => {
    for (const statKinds of [[], ["ATTACK_POWER"]]) {
      expect(() =>
        createEffectActionDefinition(
          {
            effectActionDefinitionId: "ACT_IMMUNITY_1",
            kind: "EFFECT_IMMUNITY",
            payload: {
              categories: ["BUFF"],
              statKinds,
              duration: { timeLimit: { unit: "ACTION", count: 1 } },
              maxBlocks: null,
            },
          },
          "effectAction",
        ),
      ).toThrow(DomainValidationError);
    }
  });

  it("UT-CAT-ACT-138 [R-EFF-03]: maps EFFECT_IMMUNITY polarity, leaving it undefined when omitted", () => {
    const declared = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_IMMUNITY_AS_DEBUFF",
        kind: "EFFECT_IMMUNITY",
        payload: {
          categories: ["BUFF"],
          polarity: "DEBUFF",
          duration: { timeLimit: { unit: "ACTION", count: 2 } },
          maxBlocks: null,
        },
      },
      "effectAction",
    );
    const omitted = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_IMMUNITY_DEFAULT",
        kind: "EFFECT_IMMUNITY",
        payload: {
          categories: ["DEBUFF"],
          duration: { timeLimit: { unit: "ACTION", count: 1 } },
          maxBlocks: null,
        },
      },
      "effectAction",
    );
    expect(declared.kind === "EFFECT_IMMUNITY" && declared.payload.polarity).toBe("DEBUFF");
    expect(omitted.kind === "EFFECT_IMMUNITY" && omitted.payload.polarity).toBeUndefined();
  });

  it("UT-CAT-ACT-139 [R-EFF-03]: rejects an EFFECT_IMMUNITY polarity other than BUFF or DEBUFF", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_IMMUNITY_1",
          kind: "EFFECT_IMMUNITY",
          payload: {
            categories: ["DEBUFF"],
            polarity: "STATUS",
            duration: { timeLimit: { unit: "ACTION", count: 1 } },
            maxBlocks: null,
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-073: rejects EFFECT_IMMUNITY with an empty statusKinds array", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_IMMUNITY_1",
          kind: "EFFECT_IMMUNITY",
          payload: {
            categories: ["STATUS"],
            statusKinds: [],
            duration: { timeLimit: { unit: "ACTION", count: 1 } },
            maxBlocks: null,
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-074: rejects EFFECT_IMMUNITY statusKinds containing an invalid StatusKind value", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_IMMUNITY_1",
          kind: "EFFECT_IMMUNITY",
          payload: {
            categories: ["STATUS"],
            statusKinds: ["NOT_A_STATUS_KIND"],
            duration: { timeLimit: { unit: "ACTION", count: 1 } },
            maxBlocks: null,
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-075 [R-STS-01]: rejects EFFECT_IMMUNITY statusKinds containing a StatusKind that is schema-valid but not a status ailment (R-STS-01 only classifies STUN/FREEZE/BLIND as STATUS at runtime — anything else, e.g. STEALTH, would silently never block)", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_IMMUNITY_1",
          kind: "EFFECT_IMMUNITY",
          payload: {
            categories: ["STATUS"],
            statusKinds: ["STEALTH"],
            duration: { timeLimit: { unit: "ACTION", count: 1 } },
            maxBlocks: null,
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-035: rejects DAMAGE with an invalid hitCount", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_DAMAGE_1",
          kind: "DAMAGE",
          payload: {
            damageType: "PHYSICAL",
            formula: { kind: "CONSTANT", value: 1 },
            hitCount: 0,
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-143 [R-SKL-03]: maps DAMAGE bonusHits counting the summed stacks of several markers", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_DAMAGE_SCAR_HITS",
        kind: "DAMAGE",
        payload: {
          damageType: "PHYSICAL",
          formula: { kind: "SKILL_POWER", power: 0.702 },
          bonusHits: { markerIds: ["MARKER_SCAR", "MARKER_SCAR_TEMP"], perStack: 1, max: 9 },
        },
      },
      "effectAction",
    );
    expect(result.kind === "DAMAGE" && result.payload.bonusHits).toEqual({
      markerIds: ["MARKER_SCAR", "MARKER_SCAR_TEMP"],
      perStack: 1,
      max: 9,
    });
    expect(result.kind === "DAMAGE" && result.payload.hitCount).toBe(1);
  });

  it("UT-CAT-ACT-144 [R-SKL-03]: rejects DAMAGE bonusHits whose perStack or max is not a positive integer", () => {
    for (const bonusHits of [
      { markerId: "MARKER_SCAR", perStack: 0, max: 9 },
      { markerId: "MARKER_SCAR", perStack: 1.5, max: 9 },
      { markerId: "MARKER_SCAR", perStack: 1, max: 0 },
      { markerId: "MARKER_SCAR", perStack: 1 },
    ]) {
      expect(() =>
        createEffectActionDefinition(
          {
            effectActionDefinitionId: "ACT_DAMAGE_1",
            kind: "DAMAGE",
            payload: {
              damageType: "PHYSICAL",
              formula: { kind: "CONSTANT", value: 1 },
              bonusHits,
            },
          },
          "effectAction",
        ),
      ).toThrow(DomainValidationError);
    }
  });

  it("UT-CAT-ACT-145 [R-SKL-03]: rejects DAMAGE bonusHits without a marker reference or with an unknown key", () => {
    for (const bonusHits of [
      { perStack: 1, max: 9 },
      { markerId: "MARKER_SCAR", perStack: 1, max: 9, extra: true },
    ]) {
      expect(() =>
        createEffectActionDefinition(
          {
            effectActionDefinitionId: "ACT_DAMAGE_1",
            kind: "DAMAGE",
            payload: {
              damageType: "PHYSICAL",
              formula: { kind: "CONSTANT", value: 1 },
              bonusHits,
            },
          },
          "effectAction",
        ),
      ).toThrow(DomainValidationError);
    }
  });

  describe("DAMAGE selfMarkerHits (R-SKL-03)", () => {
    const HITS = { markerId: "MARKER_GIFT", formula: { kind: "SKILL_POWER", power: 1.06 }, max: 3 };
    const damageWith = (selfMarkerHits: unknown, payload: Readonly<Record<string, unknown>> = {}) =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_DAMAGE_GIFT",
          kind: "DAMAGE",
          payload: {
            damageType: "PHYSICAL",
            formula: { kind: "SKILL_POWER", power: 2.12 },
            selfMarkerHits,
            ...payload,
          },
        },
        "effectAction",
      );

    it("UT-CAT-ACT-180 [R-SKL-03]: maps the marker, the own formula, max and the preceding effects, and omits what is absent", () => {
      const mapped = (hits: unknown) => {
        const result = damageWith(hits);
        return result.kind === "DAMAGE" ? result.payload.selfMarkerHits : undefined;
      };

      expect(mapped(HITS)).toEqual(HITS);
      const precedingEffects = [{ effectActionDefinitionId: "ACT_DEFENSE_DOWN" }];
      expect(mapped({ ...HITS, precedingEffects })).toEqual({ ...HITS, precedingEffects });
      const plain = damageWith(undefined);
      expect(plain.kind === "DAMAGE" && "selfMarkerHits" in plain.payload).toBe(false);
    });

    it.each([
      ["a missing marker", { ...HITS, markerId: undefined }],
      ["several markers", { ...HITS, markerIds: ["MARKER_GIFT", "MARKER_OTHER"] }],
      ["a missing formula", { ...HITS, formula: undefined }],
      ["a missing max", { ...HITS, max: undefined }],
      ["max 0", { ...HITS, max: 0 }],
      ["a fractional max", { ...HITS, max: 1.5 }],
      ["empty precedingEffects", { ...HITS, precedingEffects: [] }],
      [
        "duplicated precedingEffects",
        {
          ...HITS,
          precedingEffects: [
            { effectActionDefinitionId: "ACT_DEFENSE_DOWN" },
            { effectActionDefinitionId: "ACT_DEFENSE_DOWN" },
          ],
        },
      ],
    ])("UT-CAT-ACT-181 [R-SKL-03]: rejects %s", (_label, hits) => {
      expect(() => damageWith(hits)).toThrow(DomainValidationError);
    });

    it("UT-CAT-ACT-182 [R-SKL-03, R-DMG-02, R-SKL-08]: rejects damageCap and continueHitsAfterTargetDefeated, whose meaning for the added hits is undefined", () => {
      const hitPointShare = { kind: "MAX_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.1 };
      const share = { formula: hitPointShare, critical: { mode: "PREVENTED" } };
      expect(() => damageWith(HITS, share)).not.toThrow();
      expect(() =>
        damageWith(HITS, { ...share, damageCap: { kind: "CONSTANT", value: 100 } }),
      ).toThrow(/damageCap/);
      expect(() => damageWith(HITS, { continueHitsAfterTargetDefeated: true })).toThrow(
        /continueHitsAfterTargetDefeated/,
      );
    });

    it("UT-CAT-ACT-183 [R-SKL-03, R-CRT-04]: requires critical.mode when only the added hits derive from a hit point ratio", () => {
      const formula = { kind: "MAX_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.1 };
      expect(() => damageWith({ ...HITS, formula })).toThrow(/critical/);
      expect(() =>
        damageWith({ ...HITS, formula }, { critical: { mode: "NORMAL" } }),
      ).not.toThrow();
    });
  });

  describe("[R-TGT-14] APPLY_STATUS ATTRACTION", () => {
    const attraction = (
      duration: Record<string, unknown> = {},
      payload: Record<string, unknown> = {},
    ) =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_ATTRACTION",
          kind: "APPLY_STATUS",
          payload: {
            status: "ATTRACTION",
            duration: {
              dispellable: true,
              consumption: { kind: "ATTRACTED_SKILL", maxCount: 2 },
              ...duration,
            },
            ...payload,
          },
        },
        "effectAction",
      );

    it("UT-CAT-ACT-184 [R-TGT-14]: accepts an attraction that lasts a number of attracted skills", () => {
      expect(attraction()).toMatchObject({
        payload: {
          status: "ATTRACTION",
          duration: { consumption: { kind: "ATTRACTED_SKILL", maxCount: 2 } },
        },
      });
    });

    it("UT-CAT-ACT-185 [R-TGT-14]: rejects an attraction that could end or be granted in any other way", () => {
      expect(() => attraction({ consumption: undefined })).toThrow(/ATTRACTED_SKILL/);
      expect(() => attraction({ consumption: { kind: "INCOMING_HIT", maxCount: 2 } })).toThrow(
        /ATTRACTED_SKILL/,
      );
      expect(() => attraction({ timeLimit: { unit: "TURN", count: 1 } })).toThrow(/timeLimit/);
      expect(() =>
        attraction({ linkedEffectGroupId: "GROUP_A", linkedEffectGroupScope: "SKILL_USE" }),
      ).toThrow(/linkedEffectGroupScope/);
      expect(() => attraction({}, { probability: 0.5 })).toThrow(/probability/);
    });

    it("UT-CAT-ACT-186 [R-TGT-14, R-EFF-07]: rejects ATTRACTED_SKILL on any other effect", () => {
      expect(() => attraction({}, { status: "STEALTH" })).toThrow(/ATTRACTED_SKILL/);
    });
  });

  it("UT-CAT-ACT-036: maps DAMAGE with critical/accuracy modes and a link", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_DAMAGE_2",
        kind: "DAMAGE",
        payload: {
          damageType: "EN",
          formula: { kind: "CONSTANT", value: 1 },
          critical: { mode: "GUARANTEED" },
          accuracy: { mode: "GUARANTEED" },
          damageModifiers: [{ kind: "CONSTANT", value: 0.1 }],
          link: { enabled: true },
        },
      },
      "effectAction",
    );
    if (result.kind === "DAMAGE") {
      expect(result.payload.critical).toEqual({ mode: "GUARANTEED" });
      expect(result.payload.accuracy).toEqual({ mode: "GUARANTEED" });
      expect(result.payload.damageModifiers).toEqual([{ kind: "CONSTANT", value: 0.1 }]);
      expect(result.payload.link).toEqual({ enabled: true });
    }
  });

  it("UT-CAT-ACT-118 [R-CRT-04] (R-CRT-04): rejects a DAMAGE whose formula derives from a hit point ratio when critical.mode is omitted", () => {
    const hpRatioFormulas = [
      { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.125 },
      { kind: "MAX_HP_RATIO", source: { kind: "SKILL_SOURCE" }, ratio: 0.2 },
      { kind: "LOST_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.5 },
      { kind: "MISSING_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.5 },
      // 合成越しでも見つける。productionの「HP割合をATK上限で頭打ちにする」形。
      {
        kind: "MIN",
        formulas: [
          { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.35 },
          { kind: "STAT_RATIO", source: { kind: "SKILL_SOURCE" }, stat: "ATTACK", ratio: 0.75 },
        ],
      },
      {
        kind: "CLAMP",
        formula: { kind: "MAX_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.2 },
        min: 0,
        max: 999,
      },
    ];
    for (const [index, formula] of hpRatioFormulas.entries()) {
      expect(() =>
        createEffectActionDefinition(
          {
            effectActionDefinitionId: `ACT_HP_RATIO_DAMAGE_${index}`,
            kind: "DAMAGE",
            payload: { damageType: "PHYSICAL", formula },
          },
          "effectAction",
        ),
      ).toThrow(DomainValidationError);
    }
  });

  it("UT-CAT-ACT-119 [R-CRT-04] (R-CRT-04): accepts a hit point ratio DAMAGE with either declared mode — 「HP×N%分のダメージ」はPREVENTED、「消費分HP×N%のダメージ」はNORMAL", () => {
    const build = (mode: string) =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: `ACT_HP_RATIO_DAMAGE_${mode}`,
          kind: "DAMAGE",
          payload: {
            damageType: "PHYSICAL",
            formula: { kind: "MAX_HP_RATIO", source: { kind: "SKILL_SOURCE" }, ratio: 0.2 },
            critical: { mode },
          },
        },
        "effectAction",
      );

    for (const mode of ["PREVENTED", "NORMAL", "GUARANTEED"]) {
      const result = build(mode);
      if (result.kind === "DAMAGE") {
        expect(result.payload.critical).toEqual({ mode });
      }
    }
  });

  it("UT-CAT-ACT-120 [R-CRT-04] (R-CRT-04): formulas that are not hit point derived keep defaulting to NORMAL — 固定値と反撃量は宣言必須の族に入らない", () => {
    const outside = [
      { kind: "CONSTANT", value: 100 },
      { kind: "DAMAGE_RECEIVED_RATIO", sourceResult: "LAST_DAMAGE_RECEIVED", ratio: 1.2 },
      { kind: "STAT_RATIO", source: { kind: "SKILL_SOURCE" }, stat: "ATTACK", ratio: 0.5 },
    ];
    for (const [index, formula] of outside.entries()) {
      const result = createEffectActionDefinition(
        {
          effectActionDefinitionId: `ACT_NON_HP_DAMAGE_${index}`,
          kind: "DAMAGE",
          payload: { damageType: "PHYSICAL", formula },
        },
        "effectAction",
      );
      if (result.kind === "DAMAGE") {
        expect(result.payload.critical).toEqual({ mode: "NORMAL" });
      }
    }
  });

  it("UT-CAT-ACT-178 [R-DMG-02]: accepts damageCap on 「HP×N%分のダメージ」 and keeps it out of the payload when omitted", () => {
    const build = (extra: Record<string, unknown>) =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_CAPPED_DAMAGE",
          kind: "DAMAGE",
          payload: {
            damageType: "PHYSICAL",
            formula: { kind: "MAX_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.3 },
            critical: { mode: "PREVENTED" },
            ...extra,
          },
        },
        "effectAction",
      );
    const cap = {
      kind: "STAT_RATIO",
      source: { kind: "SKILL_SOURCE" },
      stat: "ATTACK",
      ratio: 0.8,
    };
    expect(build({ damageCap: cap }).payload).toMatchObject({ damageCap: cap });
    expect(build({}).payload).not.toHaveProperty("damageCap");
    expect(() => build({ damageCap: { kind: "UNKNOWN" } })).toThrow(/payload\.damageCap/u);
  });

  it("UT-CAT-ACT-179 [R-DMG-02]: rejects damageCap outside 「HP×N%分のダメージ」 — 威力攻撃と消費HP型は上限の掛かる順を確かめていない", () => {
    const damageCap = { kind: "CONSTANT", value: 1000 };
    const hpRatio = { kind: "MAX_HP_RATIO", source: { kind: "SKILL_SOURCE" }, ratio: 0.3 };
    for (const payload of [
      { formula: { kind: "SKILL_POWER", power: 1 }, damageCap },
      { formula: { kind: "SKILL_POWER", power: 1 }, critical: { mode: "PREVENTED" }, damageCap },
      { formula: hpRatio, critical: { mode: "NORMAL" }, damageCap },
    ]) {
      expect(() =>
        createEffectActionDefinition(
          {
            effectActionDefinitionId: "ACT_CAPPED_DAMAGE",
            kind: "DAMAGE",
            payload: { damageType: "PHYSICAL", ...payload },
          },
          "effectAction",
        ),
      ).toThrow(/payload\.damageCap/u);
    }
  });

  it("UT-CAT-ACT-126: rejects DAMAGE when link.enabled is not a boolean", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_DAMAGE_2",
          kind: "DAMAGE",
          payload: {
            damageType: "EN",
            formula: { kind: "CONSTANT", value: 1 },
            link: { enabled: "yes" },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-127: rejects DAMAGE when damageModifiers is not an array", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_DAMAGE_2",
          kind: "DAMAGE",
          payload: {
            damageType: "EN",
            formula: { kind: "CONSTANT", value: 1 },
            damageModifiers: { kind: "CONSTANT", value: 0.1 },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-037: rejects an unknown EffectActionDefinitionId prefix", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "BAD_ID",
          kind: "DAMAGE",
          payload: { damageType: "PHYSICAL", formula: { kind: "CONSTANT", value: 1 } },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-039: rejects a typo'd sibling key inside payload (payload.typoDamageFiled)", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_DAMAGE_1",
          kind: "DAMAGE",
          payload: {
            damageType: "PHYSICAL",
            formula: { kind: "CONSTANT", value: 1 },
            typoDamageFiled: "oops",
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-040: rejects a typo'd sibling key inside a nested payload sub-object (piercing)", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_DAMAGE_1",
          kind: "DAMAGE",
          payload: {
            damageType: "PHYSICAL",
            formula: { kind: "CONSTANT", value: 1 },
            piercing: { defenseIgnoreRate: 0.5, typoRate: 0.1 },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-041: rejects a typo'd sibling key inside EFFECT_IMMUNITY payload", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_IMMUNITY_1",
          kind: "EFFECT_IMMUNITY",
          payload: {
            categories: ["DEBUFF"],
            duration: { timeLimit: { unit: "ACTION", count: 1 } },
            maxBlocks: null,
            typoField: true,
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  // --- Issue #44 G-01: APPLY_HEALING_MOD ---

  it("UT-CAT-ACT-042: maps APPLY_HEALING_MOD reducing incoming healing by a fixed ratio", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_HEALING_MOD_1",
        kind: "APPLY_HEALING_MOD",
        payload: {
          direction: "INCOMING",
          formula: { kind: "CONSTANT", value: -0.2 },
          stacking: { mode: "STACKABLE" },
          duration: { timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_SOURCE" } },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_HEALING_MOD");
    if (result.kind === "APPLY_HEALING_MOD") {
      expect(result.payload.direction).toBe("INCOMING");
      expect(result.payload.formula).toEqual({ kind: "CONSTANT", value: -0.2 });
    }
  });

  it("UT-CAT-ACT-043: rejects APPLY_HEALING_MOD with an unknown direction", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_HEALING_MOD_1",
          kind: "APPLY_HEALING_MOD",
          payload: {
            direction: "SIDEWAYS",
            formula: { kind: "CONSTANT", value: -0.2 },
            stacking: { mode: "STACKABLE" },
            duration: {},
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  // --- M7-005-HEAL-LINK (Issue #229, R-HEAL-04): APPLY_HEALING_LINK ---

  it("UT-CAT-ACT-076: maps APPLY_HEALING_LINK transferring 100% of the holder's incoming healing to the granter (SKL_ELENA_MOODMAKER_AS1)", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_HEALING_LINK_1",
        kind: "APPLY_HEALING_LINK",
        payload: {
          transferTo: { kind: "SELF" },
          transferRate: 1,
          duration: { timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_SOURCE" } },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_HEALING_LINK");
    if (result.kind === "APPLY_HEALING_LINK") {
      expect(result.payload.transferTo).toEqual({ kind: "SELF" });
      expect(result.payload.transferRate).toBe(1);
      expect(result.payload.duration.timeLimit).toEqual({
        unit: "ACTION",
        count: 1,
        owner: "EFFECT_SOURCE",
      });
    }
  });

  it("UT-CAT-ACT-077: rejects APPLY_HEALING_LINK with a transferRate outside [0, 1]", () => {
    for (const transferRate of [-0.1, 1.5]) {
      expect(() =>
        createEffectActionDefinition(
          {
            effectActionDefinitionId: "ACT_HEALING_LINK_1",
            kind: "APPLY_HEALING_LINK",
            payload: {
              transferTo: { kind: "SELF" },
              transferRate,
              duration: { timeLimit: { unit: "ACTION", count: 1 } },
            },
          },
          "effectAction",
        ),
      ).toThrow(DomainValidationError);
    }
  });

  it("UT-CAT-ACT-078: rejects APPLY_HEALING_LINK without transferTo (the transfer destination has no default)", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_HEALING_LINK_1",
          kind: "APPLY_HEALING_LINK",
          payload: {
            transferRate: 1,
            duration: { timeLimit: { unit: "ACTION", count: 1 } },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  // --- Issue #44 G-02: APPLY_CONTINUOUS_DAMAGE ---

  it("UT-CAT-ACT-044: maps APPLY_CONTINUOUS_DAMAGE (DoT) ticking on ActionStarted", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_BURN_1",
        kind: "APPLY_CONTINUOUS_DAMAGE",
        payload: {
          continuousDamageKind: "BURN",
          damageType: "PHYSICAL",
          formula: {
            kind: "STAT_RATIO",
            source: { kind: "SKILL_SOURCE" },
            stat: "ATTACK",
            ratio: 0.3,
          },
          timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
          duration: { timeLimit: { unit: "ACTION", count: 1 } },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_CONTINUOUS_DAMAGE");
    if (result.kind === "APPLY_CONTINUOUS_DAMAGE") {
      expect(result.payload.damageType).toBe("PHYSICAL");
      expect(result.payload.continuousDamageKind).toBe("BURN");
      expect(result.payload.timing).toEqual({
        eventType: "ActionStarted",
        targetSelector: "EFFECT_OWNER",
      });
    }
  });

  it("UT-CAT-ACT-045: rejects APPLY_CONTINUOUS_DAMAGE with an unknown damageType", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_BURN_1",
          kind: "APPLY_CONTINUOUS_DAMAGE",
          payload: {
            continuousDamageKind: "BURN",
            damageType: "FIRE",
            formula: { kind: "CONSTANT", value: 1 },
            timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
            duration: {},
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  // R-DOT-02/03/04（DMG-008、Issue #189）: 固定継続ダメージ・炎上・毒はそれぞれ
  // 別のダメージ算出・重複・シールド適用規則を持つため、Catalog上で判別できる
  // 必要がある（`continuousDamageKind`）。
  it("UT-CAT-ACT-089: maps APPLY_CONTINUOUS_DAMAGE continuousDamageKind POISON", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_POISON_1",
        kind: "APPLY_CONTINUOUS_DAMAGE",
        payload: {
          continuousDamageKind: "POISON",
          damageType: "PHYSICAL",
          formula: { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.1 },
          timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
          duration: { timeLimit: { unit: "ACTION", count: 2 } },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_CONTINUOUS_DAMAGE");
    if (result.kind === "APPLY_CONTINUOUS_DAMAGE") {
      expect(result.payload.continuousDamageKind).toBe("POISON");
    }
  });

  it("UT-CAT-ACT-090: rejects APPLY_CONTINUOUS_DAMAGE without continuousDamageKind", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_BURN_1",
          kind: "APPLY_CONTINUOUS_DAMAGE",
          payload: {
            damageType: "PHYSICAL",
            formula: { kind: "CONSTANT", value: 1 },
            timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
            duration: { timeLimit: { unit: "ACTION", count: 1 } },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-091: rejects APPLY_CONTINUOUS_DAMAGE with an unknown continuousDamageKind", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_BURN_1",
          kind: "APPLY_CONTINUOUS_DAMAGE",
          payload: {
            continuousDamageKind: "BLEED",
            damageType: "PHYSICAL",
            formula: { kind: "CONSTANT", value: 1 },
            timing: { eventType: "ActionStarted", targetSelector: "EFFECT_OWNER" },
            duration: { timeLimit: { unit: "ACTION", count: 1 } },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  // --- Issue #44 G-04: REMOVE_EFFECTS ---

  it("UT-CAT-ACT-046: maps REMOVE_EFFECTS clearing every DEBUFF category", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_REMOVE_DEBUFFS",
        kind: "REMOVE_EFFECTS",
        payload: { categories: ["DEBUFF"] },
      },
      "effectAction",
    );
    expect(result).toMatchObject({
      kind: "REMOVE_EFFECTS",
      payload: { categories: ["DEBUFF"] },
    });
  });

  it("UT-CAT-ACT-047: maps REMOVE_EFFECTS with SPECIFIC_EFFECT and effectActionDefinitionIds", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_REMOVE_SPECIFIC",
        kind: "REMOVE_EFFECTS",
        payload: {
          categories: ["SPECIFIC_EFFECT"],
          effectActionDefinitionIds: ["ACT_MARKER_CURSE_DEBUFF"],
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("REMOVE_EFFECTS");
    if (result.kind === "REMOVE_EFFECTS") {
      expect(result.payload.effectActionDefinitionIds).toEqual(["ACT_MARKER_CURSE_DEBUFF"]);
    }
  });

  it("UT-CAT-ACT-048: rejects REMOVE_EFFECTS with SPECIFIC_EFFECT but no effectActionDefinitionIds", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_REMOVE_SPECIFIC",
          kind: "REMOVE_EFFECTS",
          payload: { categories: ["SPECIFIC_EFFECT"] },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-128: rejects REMOVE_EFFECTS with effectActionDefinitionIds but no SPECIFIC_EFFECT category (would otherwise be silently dropped, widening the removal to every DEBUFF)", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_REMOVE_1",
          kind: "REMOVE_EFFECTS",
          payload: {
            categories: ["DEBUFF"],
            effectActionDefinitionIds: ["ACT_MARKER_CURSE_DEBUFF"],
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-172: maps REMOVE_EFFECTS with BUFF narrowed by damageModDirections (Issue #975)", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_REMOVE_OUTGOING_BUFFS",
        kind: "REMOVE_EFFECTS",
        payload: { categories: ["BUFF"], damageModDirections: ["OUTGOING"] },
      },
      "effectAction",
    );
    expect(result.kind).toBe("REMOVE_EFFECTS");
    if (result.kind === "REMOVE_EFFECTS") {
      expect(result.payload.damageModDirections).toEqual(["OUTGOING"]);
    }
  });

  it("UT-CAT-ACT-173: rejects REMOVE_EFFECTS damageModDirections when categories include neither BUFF nor DEBUFF (it would otherwise be silently ignored)", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_REMOVE_1",
          kind: "REMOVE_EFFECTS",
          payload: { categories: ["DAMAGE_MOD"], damageModDirections: ["OUTGOING"] },
        },
        "effectAction",
      ),
    ).toThrow(/damageModDirections/);
  });

  it("UT-CAT-ACT-174: rejects REMOVE_EFFECTS with an empty damageModDirections array", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_REMOVE_1",
          kind: "REMOVE_EFFECTS",
          payload: { categories: ["BUFF"], damageModDirections: [] },
        },
        "effectAction",
      ),
    ).toThrow(/damageModDirections/);
  });

  it("UT-CAT-ACT-175: rejects REMOVE_EFFECTS with an unknown damageModDirections value", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_REMOVE_1",
          kind: "REMOVE_EFFECTS",
          payload: { categories: ["BUFF"], damageModDirections: ["SIDEWAYS"] },
        },
        "effectAction",
      ),
    ).toThrow(/damageModDirections/);
  });

  it("UT-CAT-ACT-049: rejects REMOVE_EFFECTS with an empty categories array", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_REMOVE_1",
          kind: "REMOVE_EFFECTS",
          payload: { categories: [] },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  // --- M7-001 (Issue #181): REMOVE_BUFF_CATEGORY / REMOVE_EFFECTS_COUNT_LIMIT / CATEGORY_GAP ---

  it("UT-CAT-ACT-062: maps REMOVE_EFFECTS clearing the BUFF category (REMOVE_BUFF_CATEGORY)", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_REMOVE_BUFFS",
        kind: "REMOVE_EFFECTS",
        payload: { categories: ["BUFF"] },
      },
      "effectAction",
    );
    expect(result).toMatchObject({ kind: "REMOVE_EFFECTS", payload: { categories: ["BUFF"] } });
  });

  it("UT-CAT-ACT-063: maps REMOVE_EFFECTS with maxRemovals as a count limit (REMOVE_EFFECTS_COUNT_LIMIT)", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_REMOVE_3_DEBUFFS",
        kind: "REMOVE_EFFECTS",
        payload: { categories: ["DEBUFF"], maxRemovals: 3 },
      },
      "effectAction",
    );
    expect(result.kind).toBe("REMOVE_EFFECTS");
    if (result.kind === "REMOVE_EFFECTS") {
      expect(result.payload.maxRemovals).toBe(3);
    }
  });

  it("UT-CAT-ACT-064: rejects REMOVE_EFFECTS with a non-positive maxRemovals", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_REMOVE_1",
          kind: "REMOVE_EFFECTS",
          payload: { categories: ["DEBUFF"], maxRemovals: 0 },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-130: rejects REMOVE_EFFECTS with a non-integer maxRemovals", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_REMOVE_1",
          kind: "REMOVE_EFFECTS",
          payload: { categories: ["DEBUFF"], maxRemovals: 1.5 },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-066: maps REMOVE_MARKER with a count limiting how many stacks are removed (REMOVE_EFFECTS_COUNT_LIMIT)", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_REMOVE_3_STACKS",
        kind: "REMOVE_MARKER",
        payload: { markerId: "MARKER_MAKENKI", count: 3 },
      },
      "effectAction",
    );
    expect(result.kind).toBe("REMOVE_MARKER");
    if (result.kind === "REMOVE_MARKER") {
      expect(result.payload.count).toBe(3);
    }
  });

  it("UT-CAT-ACT-068: rejects REMOVE_EFFECTS with the MARKER category (use REMOVE_MARKER instead; would otherwise be a silent no-op)", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_REMOVE_MARKER_CAT",
          kind: "REMOVE_EFFECTS",
          payload: { categories: ["MARKER"] },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-069: maps REMOVE_EFFECTS with SHIELD/SUBUNIT categories at the Factory level (M7-001A/Issue #242: fully supported at runtime; the CAP_SHIELD/CAP_SUBUNIT declaration gate lives in catalog-integrity.ts, not here)", () => {
    for (const category of ["SHIELD", "SUBUNIT"] as const) {
      const result = createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_REMOVE_GAP",
          kind: "REMOVE_EFFECTS",
          payload: { categories: [category] },
        },
        "effectAction",
      );
      expect(result).toMatchObject({ kind: "REMOVE_EFFECTS", payload: { categories: [category] } });
    }
  });

  it("UT-CAT-ACT-067: rejects REMOVE_MARKER with a non-positive count", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_REMOVE_STACKS",
          kind: "REMOVE_MARKER",
          payload: { markerId: "MARKER_MAKENKI", count: 0 },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  // --- Issue #44 G-06: APPLY_STATUS.damageThreshold ---

  it("UT-CAT-ACT-050: maps APPLY_STATUS DAMAGE_IMMUNITY with a damageThreshold (only large hits are nullified)", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_BARRIER_1",
        kind: "APPLY_STATUS",
        payload: {
          status: "DAMAGE_IMMUNITY",
          duration: {
            timeLimit: { unit: "ACTION", count: 2 },
            consumption: { kind: "INCOMING_HIT", maxCount: 2 },
          },
          damageThreshold: {
            op: "GT",
            formula: { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.35 },
          },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_STATUS");
    if (result.kind === "APPLY_STATUS") {
      expect(result.payload.damageThreshold).toEqual({
        op: "GT",
        formula: { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.35 },
      });
    }
  });

  it("UT-CAT-ACT-051: rejects APPLY_STATUS damageThreshold with an unknown op", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_BARRIER_1",
          kind: "APPLY_STATUS",
          payload: {
            status: "DAMAGE_IMMUNITY",
            duration: {},
            damageThreshold: { op: "ALMOST", formula: { kind: "CONSTANT", value: 0.35 } },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-129: rejects APPLY_STATUS damageThreshold on a status other than DAMAGE_IMMUNITY (e.g. STUN)", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_STUN_1",
          kind: "APPLY_STATUS",
          payload: {
            status: "STUN",
            duration: { timeLimit: { unit: "ACTION", count: 1 } },
            damageThreshold: {
              op: "GT",
              formula: { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.35 },
            },
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  // --- Issue #44 G-08: APPLY_SHIELD ---

  it("UT-CAT-ACT-052: maps APPLY_SHIELD sized as a ratio of the source's attack", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_SHIELD_1",
        kind: "APPLY_SHIELD",
        payload: {
          formula: {
            kind: "STAT_RATIO",
            source: { kind: "SKILL_SOURCE" },
            stat: "ATTACK",
            ratio: 0.45,
          },
          duration: { timeLimit: { unit: "ACTION", count: 2, owner: "EFFECT_TARGET" } },
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("APPLY_SHIELD");
    if (result.kind === "APPLY_SHIELD") {
      expect(result.payload.formula).toEqual({
        kind: "STAT_RATIO",
        source: { kind: "SKILL_SOURCE" },
        stat: "ATTACK",
        ratio: 0.45,
      });
    }
  });

  // DMG-004（Issue #194、R-SHD-01）: shieldType（省略時タイプなし）と
  // SHIELD_DECAY_OVER_TIMEのdecay宣言。
  it("UT-CAT-ACT-087: maps APPLY_SHIELD shieldType and decay, defaulting shieldType to untyped", () => {
    const typed = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_SHIELD_EN",
        kind: "APPLY_SHIELD",
        payload: {
          formula: { kind: "CONSTANT", value: 100 },
          duration: { timeLimit: { unit: "ACTION", count: 2 } },
          shieldType: "EN",
          decay: { unit: "ACTION", ratio: 0.25 },
        },
      },
      "effectAction",
    );
    expect(typed.kind).toBe("APPLY_SHIELD");
    if (typed.kind === "APPLY_SHIELD") {
      expect(typed.payload.shieldType).toBe("EN");
      expect(typed.payload.decay).toEqual({ unit: "ACTION", ratio: 0.25 });
    }

    const untyped = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_SHIELD_UNTYPED",
        kind: "APPLY_SHIELD",
        payload: {
          formula: { kind: "CONSTANT", value: 100 },
          duration: { timeLimit: { unit: "ACTION", count: 2 } },
        },
      },
      "effectAction",
    );
    if (untyped.kind === "APPLY_SHIELD") {
      expect(untyped.payload.shieldType).toBeUndefined();
      expect(untyped.payload.decay).toBeUndefined();
    }
  });

  it("UT-CAT-ACT-088: rejects APPLY_SHIELD decay with an unsupported unit or a non-positive ratio", () => {
    for (const decay of [
      { unit: "TURN", ratio: 0.25 },
      { unit: "ACTION", ratio: 0 },
      { unit: "ACTION", ratio: 1.5 },
    ]) {
      expect(() =>
        createEffectActionDefinition(
          {
            effectActionDefinitionId: "ACT_SHIELD_1",
            kind: "APPLY_SHIELD",
            payload: {
              formula: { kind: "CONSTANT", value: 100 },
              duration: { timeLimit: { unit: "ACTION", count: 2 } },
              decay,
            },
          },
          "effectAction",
        ),
      ).toThrow(DomainValidationError);
    }
  });

  it("UT-CAT-ACT-053: rejects APPLY_SHIELD when duration is omitted", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_SHIELD_1",
          kind: "APPLY_SHIELD",
          payload: { formula: { kind: "CONSTANT", value: 100 } },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  // --- Issue #44 G-09: MODIFY_RESOURCE_CAPACITY ---

  it("UT-CAT-ACT-054: maps MODIFY_RESOURCE_CAPACITY adding 1 to maximum AP for the rest of the battle", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MAX_AP_UP",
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
    expect(result.kind).toBe("MODIFY_RESOURCE_CAPACITY");
    if (result.kind === "MODIFY_RESOURCE_CAPACITY") {
      expect(result.payload.resource).toBe("AP");
      expect(result.payload.operation).toBe("ADD");
    }
  });

  it("UT-CAT-ACT-055: rejects MODIFY_RESOURCE_CAPACITY with an unsupported operation (SET_TO_MAX is not meaningful for a capacity change)", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_MAX_AP_UP",
          kind: "MODIFY_RESOURCE_CAPACITY",
          payload: {
            resource: "AP",
            operation: "SET_TO_MAX",
            formula: { kind: "CONSTANT", value: 1 },
            duration: {},
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  function capacityInput(payload: Record<string, unknown>) {
    return {
      effectActionDefinitionId: "ACT_MAX_AP_UP",
      kind: "MODIFY_RESOURCE_CAPACITY",
      payload: {
        resource: "AP",
        operation: "ADD",
        formula: { kind: "CONSTANT", value: 1 },
        duration: { timeLimit: { unit: "TURN", count: 1 }, dispellable: false },
        ...payload,
      },
    };
  }

  it("UT-CAT-ACT-146: maps MODIFY_RESOURCE_CAPACITY.raiseCurrent and omits it when absent", () => {
    const raised = createEffectActionDefinition(
      capacityInput({ raiseCurrent: true }),
      "effectAction",
    );
    const plain = createEffectActionDefinition(capacityInput({}), "effectAction");
    expect(raised.kind === "MODIFY_RESOURCE_CAPACITY" && raised.payload.raiseCurrent).toBe(true);
    expect(plain.kind === "MODIFY_RESOURCE_CAPACITY" && "raiseCurrent" in plain.payload).toBe(
      false,
    );
  });

  it("UT-CAT-ACT-147: rejects MODIFY_RESOURCE_CAPACITY.raiseCurrent on HP (raising current HP is a heal) or with operation SET", () => {
    expect(() =>
      createEffectActionDefinition(
        capacityInput({ resource: "HP", raiseCurrent: true }),
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
    expect(() =>
      createEffectActionDefinition(
        capacityInput({ operation: "SET", raiseCurrent: true }),
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-148: rejects MODIFY_RESOURCE_CAPACITY.raiseCurrent other than true", () => {
    expect(() =>
      createEffectActionDefinition(capacityInput({ raiseCurrent: false }), "effectAction"),
    ).toThrow(DomainValidationError);
  });

  // --- Issue #129: COOLDOWN_MANIPULATION ---

  it("UT-CAT-ACT-056 [R-SKL-09]: maps COOLDOWN_MANIPULATION with operation RESET and no amount", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_SAYA_BUNNY_AS1_CD_RESET",
        kind: "COOLDOWN_MANIPULATION",
        payload: { targetSkillDefinitionId: "SKL_SAYA_BUNNY_AS1", operation: "RESET" },
      },
      "effectAction",
    );
    expect(result).toEqual({
      effectActionDefinitionId: "ACT_SAYA_BUNNY_AS1_CD_RESET",
      kind: "COOLDOWN_MANIPULATION",
      payload: { targetSkillDefinitionId: "SKL_SAYA_BUNNY_AS1", operation: "RESET" },
      metadata: { tags: [] },
    });
  });

  it("UT-CAT-ACT-057 [R-SKL-09]: maps COOLDOWN_MANIPULATION with operation REDUCE and a required amount", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_MERU_PS1_CD_REDUCE",
        kind: "COOLDOWN_MANIPULATION",
        payload: {
          targetSkillDefinitionId: "SKL_MERU_FLATSPIN_PS1",
          operation: "REDUCE",
          amount: 1,
        },
      },
      "effectAction",
    );
    expect(result.kind).toBe("COOLDOWN_MANIPULATION");
    if (result.kind === "COOLDOWN_MANIPULATION") {
      expect(result.payload).toEqual({
        targetSkillDefinitionId: "SKL_MERU_FLATSPIN_PS1",
        operation: "REDUCE",
        amount: 1,
      });
    }
  });

  it("UT-CAT-ACT-058 [R-SKL-09]: rejects COOLDOWN_MANIPULATION REDUCE without an amount", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_CD_REDUCE_NO_AMOUNT",
          kind: "COOLDOWN_MANIPULATION",
          payload: { targetSkillDefinitionId: "SKL_MERU_FLATSPIN_PS1", operation: "REDUCE" },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-059 [R-SKL-09]: rejects COOLDOWN_MANIPULATION REDUCE with a non-positive amount", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_CD_REDUCE_ZERO",
          kind: "COOLDOWN_MANIPULATION",
          payload: {
            targetSkillDefinitionId: "SKL_MERU_FLATSPIN_PS1",
            operation: "REDUCE",
            amount: 0,
          },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-060 [R-SKL-09]: rejects COOLDOWN_MANIPULATION with an unknown operation", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_CD_BAD_OP",
          kind: "COOLDOWN_MANIPULATION",
          payload: { targetSkillDefinitionId: "SKL_MERU_FLATSPIN_PS1", operation: "REVERSE" },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-ACT-061 [R-SKL-09]: rejects COOLDOWN_MANIPULATION with a targetSkillDefinitionId missing the SKL_ prefix", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_CD_BAD_TARGET",
          kind: "COOLDOWN_MANIPULATION",
          payload: { targetSkillDefinitionId: "BAD_ID", operation: "RESET" },
        },
        "effectAction",
      ),
    ).toThrow(DomainValidationError);
  });

  // M7-012（Issue #266、R-EFF-05／`STACK_LIMIT_ON_STAT_MOD`）: `APPLY_STAT_MOD`の
  // 重複なし表現（`NON_STACKABLE`）と重複上限（`stacking.max`）。
  it("UT-CAT-ACT-079 [R-EFF-05]: maps APPLY_STAT_MOD with NON_STACKABLE stacking (R-EFF-05)", () => {
    const result = createEffectActionDefinition(
      {
        effectActionDefinitionId: "ACT_STAT_MOD_NON_STACKABLE",
        kind: "APPLY_STAT_MOD",
        payload: {
          stat: "ATTACK",
          valueType: "RATIO",
          formula: { kind: "CONSTANT", value: 0.2 },
          stacking: { mode: "NON_STACKABLE" },
          duration: { timeLimit: { unit: "ACTION", count: 2 } },
        },
      },
      "effectAction",
    );
    expect(result).toMatchObject({
      kind: "APPLY_STAT_MOD",
      payload: { stacking: { mode: "NON_STACKABLE", max: null } },
    });
  });

  it("UT-CAT-ACT-080 [R-EFF-05]: maps APPLY_STAT_MOD stacking.max and accepts an explicit null (no limit)", () => {
    for (const [max, expected] of [
      [14, 14],
      [1, 1],
      [null, null],
    ] as const) {
      const result = createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_STAT_MOD_MAX",
          kind: "APPLY_STAT_MOD",
          payload: {
            stat: "ATTACK",
            valueType: "RATIO",
            formula: { kind: "CONSTANT", value: 0.025 },
            stacking: { mode: "STACKABLE", max },
            duration: { timeLimit: { unit: "BATTLE", count: 1 } },
          },
        },
        "effectAction",
      );
      expect(result).toMatchObject({
        kind: "APPLY_STAT_MOD",
        payload: { stacking: { mode: "STACKABLE", max: expected } },
      });
    }
  });

  it("UT-CAT-ACT-081 [R-EFF-05]: rejects a non-positive or fractional APPLY_STAT_MOD stacking.max", () => {
    for (const max of [0, -1, 1.5]) {
      expect(() =>
        createEffectActionDefinition(
          {
            effectActionDefinitionId: "ACT_STAT_MOD_BAD_MAX",
            kind: "APPLY_STAT_MOD",
            payload: {
              stat: "ATTACK",
              valueType: "RATIO",
              formula: { kind: "CONSTANT", value: 0.025 },
              stacking: { mode: "STACKABLE", max },
              duration: { timeLimit: { unit: "BATTLE", count: 1 } },
            },
          },
          "effectAction",
        ),
      ).toThrow(DomainValidationError);
    }
  });

  it("UT-CAT-ACT-082 [R-EFF-05]: rejects stacking.max on the other stacking-bearing kinds, and NON_STACKABLE on those without a strongest-pick composition", () => {
    const payloadsByKind = {
      APPLY_DAMAGE_MOD: {
        direction: "OUTGOING",
        formula: { kind: "CONSTANT", value: 0.03 },
        duration: { timeLimit: { unit: "BATTLE", count: 1 } },
      },
      APPLY_HEALING_MOD: {
        direction: "INCOMING",
        formula: { kind: "CONSTANT", value: -0.2 },
        duration: { timeLimit: { unit: "ACTION", count: 1 } },
      },
      APPLY_RESOURCE_GAIN_MOD: {
        resource: "EX_GAUGE",
        rateDelta: { kind: "CONSTANT", value: 0.5 },
        duration: { timeLimit: { unit: "ACTION", count: 1 } },
      },
      APPLY_SKILL_POWER_MOD: {
        rateDelta: { kind: "CONSTANT", value: -0.75 },
        duration: { timeLimit: { unit: "ACTION", count: 1 } },
      },
    } as const;
    for (const [kind, base] of Object.entries(payloadsByKind)) {
      // 重複なし最強選択の合成経路を持たないkindでは`NON_STACKABLE`を許可しない
      // （受理しても全インスタンスを合算するだけで何も変わらない silent partial
      // implementation になるため）。`APPLY_DAMAGE_MOD`は`composeDamageModifiers`が、
      // `APPLY_RESOURCE_GAIN_MOD`は`composeResourceGainRate`が最強選択を通すため受理する
      // （UT-CAT-ACT-166／176）。
      if (kind !== "APPLY_DAMAGE_MOD" && kind !== "APPLY_RESOURCE_GAIN_MOD") {
        expect(() =>
          createEffectActionDefinition(
            {
              effectActionDefinitionId: "ACT_OTHER_MOD",
              kind,
              payload: { ...base, stacking: { mode: "NON_STACKABLE" } },
            },
            "effectAction",
          ),
        ).toThrow(DomainValidationError);
      }
      // 重複上限は持たないため`stacking.max`は未知キーとして拒否する。
      expect(() =>
        createEffectActionDefinition(
          {
            effectActionDefinitionId: "ACT_OTHER_MOD",
            kind,
            payload: { ...base, stacking: { mode: "STACKABLE", max: 3 } },
          },
          "effectAction",
        ),
      ).toThrow(DomainValidationError);
    }
  });

  it("UT-CAT-ACT-176 [R-ACT-04, R-EFF-05]: maps APPLY_RESOURCE_GAIN_MOD with STACKABLE or NON_STACKABLE stacking", () => {
    for (const mode of ["STACKABLE", "NON_STACKABLE"] as const) {
      expect(
        createEffectActionDefinition(
          {
            effectActionDefinitionId: "ACT_EX_GAIN",
            kind: "APPLY_RESOURCE_GAIN_MOD",
            payload: {
              resource: "EX_GAUGE",
              rateDelta: { kind: "CONSTANT", value: 1 },
              stacking: { mode },
              duration: { timeLimit: { unit: "ACTION", count: 1 } },
            },
          },
          "effectAction",
        ).payload,
      ).toMatchObject({ stacking: { mode } });
    }
  });

  it("UT-CAT-ACT-177 [R-EFF-05]: rejects stacking.max together with NON_STACKABLE", () => {
    expect(() =>
      createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_STAT_MOD_NON_STACKABLE_MAX",
          kind: "APPLY_STAT_MOD",
          payload: {
            stat: "ATTACK",
            valueType: "RATIO",
            formula: { kind: "CONSTANT", value: 0.2 },
            stacking: { mode: "NON_STACKABLE", max: 2 },
            duration: { timeLimit: { unit: "BATTLE", count: 1 } },
          },
        },
        "effectAction",
      ),
    ).toThrow(/stacking\.max/);
  });

  // Issue #519（R-STA-03／R-EFF-05）: 同種グループの鍵をCatalogが宣言する
  // `kindKey`。宣言しない定義は`EffectActionDefinitionId`が鍵になる。
  describe("kindKey (R-STA-03 同種グループの鍵)", () => {
    const base = {
      effectActionDefinitionId: "ACT_STAT_MOD_KIND_KEY",
      kind: "APPLY_STAT_MOD",
      payload: {
        stat: "ATTACK",
        valueType: "RATIO",
        formula: { kind: "CONSTANT", value: 0.35 },
        stacking: { mode: "NON_STACKABLE" },
        duration: { timeLimit: { unit: "ACTION", count: 2 } },
      },
    } as const;

    it("UT-CAT-ACT-115 [R-STA-03]: maps a declared kindKey onto the definition", () => {
      const result = createEffectActionDefinition(
        { ...base, kindKey: "KIND_ELENA_MOODMAKER_EX_ATK_UP" },
        "effectAction",
      );
      expect(result.kindKey).toBe("KIND_ELENA_MOODMAKER_EX_ATK_UP");
    });

    it("UT-CAT-ACT-116 [R-STA-03]: omits kindKey entirely when the definition does not declare one", () => {
      const result = createEffectActionDefinition(base, "effectAction");
      expect(result.kindKey).toBeUndefined();
      expect("kindKey" in result).toBe(false);
    });

    it("UT-CAT-ACT-117 [R-STA-03]: rejects a kindKey missing the KIND_ prefix", () => {
      for (const kindKey of ["ACT_STAT_MOD_KIND_KEY", "ATK_UP", ""]) {
        expect(() => createEffectActionDefinition({ ...base, kindKey }, "effectAction")).toThrow(
          DomainValidationError,
        );
      }
    });
  });

  describe("APPLY_PIERCING_MOD (TEMP_PIERCING_GRANT, DMG-003/Issue #196)", () => {
    const base = {
      effectActionDefinitionId: "ACT_TEMP_PIERCING",
      kind: "APPLY_PIERCING_MOD",
    } as const;

    it("UT-CAT-ACT-096: maps the three ignore rates and defaults the omitted ones to 0", () => {
      const result = createEffectActionDefinition(
        {
          ...base,
          payload: {
            defenseIgnoreRate: 0.5,
            stacking: { mode: "STACKABLE" },
            duration: { consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 } },
          },
        },
        "effectAction",
      );
      expect(result.kind).toBe("APPLY_PIERCING_MOD");
      if (result.kind !== "APPLY_PIERCING_MOD") {
        throw new Error("expected APPLY_PIERCING_MOD");
      }
      expect(result.payload.defenseIgnoreRate).toBe(0.5);
      expect(result.payload.shieldIgnoreRate).toBe(0);
      expect(result.payload.damageReductionIgnoreRate).toBe(0);
    });

    it("UT-CAT-ACT-097: rejects an ignore rate outside [0, 1] (R-DMG-03: 0 は通常処理、1 は全量無視)", () => {
      for (const payload of [
        { defenseIgnoreRate: 1.5 },
        { shieldIgnoreRate: -0.1 },
        { damageReductionIgnoreRate: 2 },
      ]) {
        expect(() =>
          createEffectActionDefinition(
            {
              ...base,
              payload: {
                ...payload,
                stacking: { mode: "STACKABLE" },
                duration: { consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 } },
              },
            },
            "effectAction",
          ),
        ).toThrow(DomainValidationError);
      }
    });

    it("UT-CAT-ACT-098: rejects a definition that ignores nothing at all (all three rates 0 or omitted)", () => {
      expect(() =>
        createEffectActionDefinition(
          {
            ...base,
            payload: {
              stacking: { mode: "STACKABLE" },
              duration: { consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 } },
            },
          },
          "effectAction",
        ),
      ).toThrow(DomainValidationError);
    });
  });

  // --- DMG-007 (Issue #187, R-LNK-01〜03): APPLY_DAMAGE_LINK ---

  describe("APPLY_DAMAGE_LINK (DMG-007, Issue #187, R-LNK-01〜03)", () => {
    const base = {
      effectActionDefinitionId: "ACT_DAMAGE_LINK_1",
      kind: "APPLY_DAMAGE_LINK",
    };

    it("UT-CAT-ACT-099: maps APPLY_DAMAGE_LINK linking 50% of the holder's incoming damage to the granter (SKL_SUIRAN_CASINO_AS1)", () => {
      const result = createEffectActionDefinition(
        {
          ...base,
          payload: {
            linkTo: { kind: "SELF" },
            linkRate: 0.5,
            polarity: "BUFF",
            duration: { timeLimit: { unit: "ACTION", count: 2, owner: "EFFECT_SOURCE" } },
          },
        },
        "effectAction",
      );
      expect(result.kind).toBe("APPLY_DAMAGE_LINK");
      if (result.kind === "APPLY_DAMAGE_LINK") {
        expect(result.payload.linkTo).toEqual({ kind: "SELF" });
        expect(result.payload.linkRate).toBe(0.5);
        expect(result.payload.duration.timeLimit).toEqual({
          unit: "ACTION",
          count: 2,
          owner: "EFFECT_SOURCE",
        });
      }
    });

    it("UT-CAT-ACT-100: maps a BINDING linkTo so a mutual link can name the other side (SKL_DOROTHEA_PIONEER_PS1)", () => {
      const result = createEffectActionDefinition(
        {
          ...base,
          payload: {
            linkTo: { kind: "BINDING", targetBindingId: "TGT_FARTHEST" },
            linkRate: 0.35,
            polarity: "DEBUFF",
            duration: { timeLimit: { unit: "TURN", count: 1, owner: "EFFECT_SOURCE" } },
          },
        },
        "effectAction",
      );
      expect(result.kind).toBe("APPLY_DAMAGE_LINK");
      if (result.kind === "APPLY_DAMAGE_LINK") {
        expect(result.payload.linkTo).toEqual({
          kind: "BINDING",
          targetBindingId: "TGT_FARTHEST",
        });
        expect(result.payload.linkRate).toBe(0.35);
      }
    });

    it("UT-CAT-ACT-101: rejects a linkRate outside [0, 1]", () => {
      for (const linkRate of [-0.1, 1.5]) {
        expect(() =>
          createEffectActionDefinition(
            {
              ...base,
              payload: {
                linkTo: { kind: "SELF" },
                linkRate,
                polarity: "BUFF",
                duration: { timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_SOURCE" } },
              },
            },
            "effectAction",
          ),
        ).toThrow(DomainValidationError);
      }
    });

    it("UT-CAT-ACT-102: requires linkTo, linkRate and duration (no defaults)", () => {
      for (const payload of [
        {
          linkRate: 0.5,
          duration: { timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_SOURCE" } },
        },
        {
          linkTo: { kind: "SELF" },
          duration: { timeLimit: { unit: "ACTION", count: 1, owner: "EFFECT_SOURCE" } },
        },
        { linkTo: { kind: "SELF" }, linkRate: 0.5 },
      ]) {
        expect(() => createEffectActionDefinition({ ...base, payload }, "effectAction")).toThrow(
          DomainValidationError,
        );
      }
    });
  });

  // --- DMG-009 (Issue #193) R-CFS-01/02, R-DTH-01: CONFUSION / DAMAGE_TO_HEAL ---

  describe("APPLY_STATUS CONFUSION / DAMAGE_TO_HEAL", () => {
    const confusionDuration = { timeLimit: { unit: "ACTION", count: 1 }, dispellable: true };

    it("UT-CAT-ACT-103: maps APPLY_STATUS CONFUSION with its damage rates", () => {
      const result = createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_CONFUSION_1",
          kind: "APPLY_STATUS",
          payload: {
            status: "CONFUSION",
            duration: confusionDuration,
            confusion: { damageReductionRate: 0.3, lowAttackBaseDamageRate: 0.1 },
          },
        },
        "effectAction",
      );
      expect(result.kind).toBe("APPLY_STATUS");
      if (result.kind === "APPLY_STATUS") {
        expect(result.payload.status).toBe("CONFUSION");
        expect(result.payload.confusion).toEqual({
          damageReductionRate: 0.3,
          lowAttackBaseDamageRate: 0.1,
        });
      }
    });

    it("UT-CAT-ACT-104: maps APPLY_STATUS DAMAGE_TO_HEAL with its heal rate", () => {
      const result = createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_DAZZLE_1",
          kind: "APPLY_STATUS",
          payload: {
            status: "DAMAGE_TO_HEAL",
            duration: confusionDuration,
            damageToHeal: { healRate: 0.7 },
          },
        },
        "effectAction",
      );
      expect(result.kind).toBe("APPLY_STATUS");
      if (result.kind === "APPLY_STATUS") {
        expect(result.payload.damageToHeal).toEqual({ healRate: 0.7 });
      }
    });

    it("UT-CAT-ACT-105: requires the matching detail object for each status", () => {
      for (const payload of [
        { status: "CONFUSION", duration: confusionDuration },
        { status: "DAMAGE_TO_HEAL", duration: confusionDuration },
      ]) {
        expect(() =>
          createEffectActionDefinition(
            {
              effectActionDefinitionId: "ACT_CONFUSION_1",
              kind: "APPLY_STATUS",
              payload,
            },
            "effectAction",
          ),
        ).toThrow(DomainValidationError);
      }
    });

    it("UT-CAT-ACT-106: rejects confusion/damageToHeal declared on an unrelated status", () => {
      for (const payload of [
        {
          status: "STUN",
          duration: confusionDuration,
          confusion: { damageReductionRate: 0.3, lowAttackBaseDamageRate: 0.1 },
        },
        { status: "STUN", duration: confusionDuration, damageToHeal: { healRate: 0.7 } },
        {
          status: "CONFUSION",
          duration: confusionDuration,
          confusion: { damageReductionRate: 0.3, lowAttackBaseDamageRate: 0.1 },
          damageToHeal: { healRate: 0.7 },
        },
      ]) {
        expect(() =>
          createEffectActionDefinition(
            {
              effectActionDefinitionId: "ACT_CONFUSION_1",
              kind: "APPLY_STATUS",
              payload,
            },
            "effectAction",
          ),
        ).toThrow(DomainValidationError);
      }
    });

    it("UT-CAT-ACT-107: rejects out-of-range rates", () => {
      for (const payload of [
        {
          status: "CONFUSION",
          duration: confusionDuration,
          confusion: { damageReductionRate: 1.5, lowAttackBaseDamageRate: 0.1 },
        },
        {
          status: "CONFUSION",
          duration: confusionDuration,
          confusion: { damageReductionRate: 0.3, lowAttackBaseDamageRate: -0.1 },
        },
        { status: "DAMAGE_TO_HEAL", duration: confusionDuration, damageToHeal: { healRate: -0.1 } },
      ]) {
        expect(() =>
          createEffectActionDefinition(
            {
              effectActionDefinitionId: "ACT_CONFUSION_1",
              kind: "APPLY_STATUS",
              payload,
            },
            "effectAction",
          ),
        ).toThrow(DomainValidationError);
      }
    });
  });

  describe("APPLY_FOLLOW_UP_ATTACK (R-FUP-01, Issue #474)", () => {
    const followUpDuration = {
      consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1 },
      dispellable: true,
    };

    it("UT-CAT-ACT-111 [R-FUP-01]: maps APPLY_FOLLOW_UP_ATTACK with damage and an onHitEffect reference", () => {
      const result = createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_FOLLOW_UP_1",
          kind: "APPLY_FOLLOW_UP_ATTACK",
          payload: {
            damage: { damageType: "EN", formula: { kind: "SKILL_POWER", power: 0.3588 } },
            onHitEffect: { effectActionDefinitionId: "ACT_SPEED_DOWN_1" },
            duration: followUpDuration,
          },
        },
        "effectAction",
      );
      expect(result.kind).toBe("APPLY_FOLLOW_UP_ATTACK");
      if (result.kind === "APPLY_FOLLOW_UP_ATTACK") {
        expect(result.payload.damage).toEqual({
          damageType: "EN",
          formula: { kind: "SKILL_POWER", power: 0.3588 },
        });
        // 単一の`onHitEffect`は1件の`onHitEffects`へ正規化する。
        expect(result.payload.onHitEffects).toEqual([
          { effectActionDefinitionId: "ACT_SPEED_DOWN_1" },
        ]);
        expect(result.payload.duration.consumption).toEqual({
          kind: "NEXT_OUTGOING_ATTACK",
          maxCount: 1,
        });
      }
    });

    it("UT-CAT-ACT-112 [R-FUP-01]: maps APPLY_FOLLOW_UP_ATTACK without onHitEffect (damage only)", () => {
      const result = createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_FOLLOW_UP_2",
          kind: "APPLY_FOLLOW_UP_ATTACK",
          payload: {
            damage: { damageType: "PHYSICAL", formula: { kind: "SKILL_POWER", power: 0.3816 } },
            duration: followUpDuration,
          },
        },
        "effectAction",
      );
      expect(result.kind).toBe("APPLY_FOLLOW_UP_ATTACK");
      if (result.kind === "APPLY_FOLLOW_UP_ATTACK") {
        expect(result.payload.onHitEffects).toBeUndefined();
      }
    });

    it("UT-CAT-ACT-140 [R-FUP-01]: maps APPLY_FOLLOW_UP_ATTACK onHitEffects in declaration order", () => {
      const result = createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_FOLLOW_UP_5",
          kind: "APPLY_FOLLOW_UP_ATTACK",
          payload: {
            damage: { damageType: "PHYSICAL", formula: { kind: "SKILL_POWER", power: 0.53 } },
            onHitEffects: [
              { effectActionDefinitionId: "ACT_SCAR_TEMP_MARKER" },
              { effectActionDefinitionId: "ACT_SCAR_TEMP_ATK_DOWN" },
              { effectActionDefinitionId: "ACT_SCAR_TEMP_DMG_DOWN" },
            ],
            duration: followUpDuration,
          },
        },
        "effectAction",
      );
      expect(result.kind === "APPLY_FOLLOW_UP_ATTACK" && result.payload.onHitEffects).toEqual([
        { effectActionDefinitionId: "ACT_SCAR_TEMP_MARKER" },
        { effectActionDefinitionId: "ACT_SCAR_TEMP_ATK_DOWN" },
        { effectActionDefinitionId: "ACT_SCAR_TEMP_DMG_DOWN" },
      ]);
    });

    it("UT-CAT-ACT-113 [R-FUP-01]: rejects a duration whose consumption is missing or not NEXT_OUTGOING_ATTACK", () => {
      for (const duration of [
        { timeLimit: { unit: "ACTION", count: 1 }, dispellable: true },
        { consumption: { kind: "OUTGOING_HIT", maxCount: 1 }, dispellable: true },
      ]) {
        expect(() =>
          createEffectActionDefinition(
            {
              effectActionDefinitionId: "ACT_FOLLOW_UP_3",
              kind: "APPLY_FOLLOW_UP_ATTACK",
              payload: {
                damage: { damageType: "EN", formula: { kind: "SKILL_POWER", power: 0.2808 } },
                duration,
              },
            },
            "effectAction",
          ),
        ).toThrow(DomainValidationError);
      }
    });

    it("UT-CAT-ACT-114 [R-FUP-01]: rejects unknown keys and missing damage fields", () => {
      for (const payload of [
        {
          damage: { damageType: "EN", formula: { kind: "SKILL_POWER", power: 0.1 }, extra: 1 },
          duration: followUpDuration,
        },
        {
          damage: { damageType: "EN" },
          duration: followUpDuration,
        },
        {
          damage: { damageType: "EN", formula: { kind: "SKILL_POWER", power: 0.1 } },
          onHitEffect: {},
          duration: followUpDuration,
        },
        {
          damage: { damageType: "EN", formula: { kind: "SKILL_POWER", power: 0.1 } },
          onHitEffect: { effectActionDefinitionId: "ACT_A" },
          onHitEffects: [{ effectActionDefinitionId: "ACT_B" }],
          duration: followUpDuration,
        },
        {
          damage: { damageType: "EN", formula: { kind: "SKILL_POWER", power: 0.1 } },
          onHitEffects: [],
          duration: followUpDuration,
        },
        {
          damage: { damageType: "EN", formula: { kind: "SKILL_POWER", power: 0.1 } },
          onHitEffects: [
            { effectActionDefinitionId: "ACT_A" },
            { effectActionDefinitionId: "ACT_A" },
          ],
          duration: followUpDuration,
        },
      ]) {
        expect(() =>
          createEffectActionDefinition(
            {
              effectActionDefinitionId: "ACT_FOLLOW_UP_4",
              kind: "APPLY_FOLLOW_UP_ATTACK",
              payload,
            },
            "effectAction",
          ),
        ).toThrow(DomainValidationError);
      }
    });
  });

  describe("DAMAGE hitConfirmedEffects (R-DMG-05 #2a)", () => {
    const damageWith = (hitConfirmedEffects: unknown) => ({
      effectActionDefinitionId: "ACT_DAMAGE_NOMINATE",
      kind: "DAMAGE",
      payload: {
        damageType: "PHYSICAL",
        formula: { kind: "SKILL_POWER", power: 0.9036 },
        hitConfirmedEffects,
      },
    });

    it("UT-CAT-ACT-149 [R-DMG-05]: maps DAMAGE hitConfirmedEffects in declaration order and omits the field when absent", () => {
      const result = createEffectActionDefinition(
        damageWith([{ effectActionDefinitionId: "ACT_NOMINATION" }]),
        "effectAction",
      );
      expect(result.kind === "DAMAGE" && result.payload.hitConfirmedEffects).toEqual([
        { effectActionDefinitionId: "ACT_NOMINATION" },
      ]);
      const plain = createEffectActionDefinition(
        {
          effectActionDefinitionId: "ACT_DAMAGE_PLAIN",
          kind: "DAMAGE",
          payload: { damageType: "PHYSICAL", formula: { kind: "SKILL_POWER", power: 1 } },
        },
        "effectAction",
      );
      expect(plain.kind === "DAMAGE" && "hitConfirmedEffects" in plain.payload).toBe(false);
    });

    it("UT-CAT-ACT-150 [R-DMG-05]: rejects an empty, duplicated, or malformed hitConfirmedEffects", () => {
      for (const invalid of [
        [],
        [{ effectActionDefinitionId: "ACT_X" }, { effectActionDefinitionId: "ACT_X" }],
        [{ effectActionDefinitionId: "ACT_X", extra: true }],
      ]) {
        expect(() =>
          createEffectActionDefinition(damageWith(invalid) as never, "effectAction"),
        ).toThrow(DomainValidationError);
      }
    });
  });

  describe("DAMAGE continueHitsAfterTargetDefeated (R-SKL-08)", () => {
    const damageWith = (continueHitsAfterTargetDefeated: unknown) => ({
      effectActionDefinitionId: "ACT_DAMAGE_QUAD",
      kind: "DAMAGE",
      payload: {
        damageType: "PHYSICAL",
        formula: { kind: "SKILL_POWER", power: 0.3614 },
        hitCount: 4,
        continueHitsAfterTargetDefeated,
      },
    });

    it("UT-CAT-ACT-151 [R-SKL-08]: maps continueHitsAfterTargetDefeated: true and omits the field for false", () => {
      const declared = createEffectActionDefinition(damageWith(true), "effectAction");
      expect(declared.kind === "DAMAGE" && declared.payload.continueHitsAfterTargetDefeated).toBe(
        true,
      );
      const off = createEffectActionDefinition(damageWith(false), "effectAction");
      expect(off.kind === "DAMAGE" && "continueHitsAfterTargetDefeated" in off.payload).toBe(false);
    });

    it("UT-CAT-ACT-152 [R-SKL-08]: rejects a non-boolean continueHitsAfterTargetDefeated", () => {
      expect(() =>
        createEffectActionDefinition(damageWith("yes") as never, "effectAction"),
      ).toThrow(DomainValidationError);
    });
  });

  describe("timeLimit.countTriggerSkillUse", () => {
    const TRIGGER_SKILL_USE = { unit: "SKILL_USE", count: 1, countTriggerSkillUse: true };

    it("UT-CAT-ACT-169 [R-EFF-04, R-DMG-09]: accepts countTriggerSkillUse on an APPLY_DAMAGE_MOD", () => {
      expect(
        createEffectActionDefinition(
          {
            effectActionDefinitionId: "ACT_TRIGGER_ATTACK_GUARD",
            kind: "APPLY_DAMAGE_MOD",
            payload: {
              direction: "INCOMING",
              guard: true,
              damageType: null,
              formula: { kind: "CONSTANT", value: -0.2 },
              stacking: { mode: "NON_STACKABLE" },
              duration: {
                dispellable: true,
                timeLimit: TRIGGER_SKILL_USE,
                consumption: { kind: "NEXT_INCOMING_ATTACK", maxCount: 1 },
              },
            },
          },
          "effectAction",
        ).payload,
      ).toMatchObject({ duration: { timeLimit: TRIGGER_SKILL_USE } });
    });

    it.each([
      {
        label: "a kind other than APPLY_DAMAGE_MOD",
        input: {
          effectActionDefinitionId: "ACT_TRIGGER_ATTACK_STAT",
          kind: "APPLY_STAT_MOD",
          payload: {
            stat: "DEFENSE",
            valueType: "RATIO",
            formula: { kind: "CONSTANT", value: 0.2 },
            stacking: { mode: "STACKABLE" },
            duration: { dispellable: true, timeLimit: TRIGGER_SKILL_USE },
          },
        },
      },
      {
        label: "a damageThreshold modifier",
        input: {
          effectActionDefinitionId: "ACT_TRIGGER_ATTACK_THRESHOLD",
          kind: "APPLY_DAMAGE_MOD",
          payload: {
            direction: "INCOMING",
            damageType: null,
            formula: { kind: "CONSTANT", value: -0.2 },
            damageThreshold: {
              op: "GT",
              formula: { kind: "CURRENT_HP_RATIO", source: { kind: "TARGET" }, ratio: 0.2 },
            },
            stacking: { mode: "STACKABLE" },
            duration: { dispellable: true, timeLimit: TRIGGER_SKILL_USE },
          },
        },
      },
    ])(
      "UT-CAT-ACT-170 [R-EFF-04]: rejects countTriggerSkillUse on $label (the binding is applied only where damage modifiers are composed)",
      ({ input }) => {
        expect(() =>
          createEffectActionDefinition(
            input as Parameters<typeof createEffectActionDefinition>[0],
            "effectAction",
          ),
        ).toThrow(DomainValidationError);
      },
    );

    it("UT-CAT-ACT-171 [R-EFF-04, R-EFF-07]: rejects countTriggerSkillUse together with consumption.scope ACTION, which would keep a used-up guard on a later attack of the same skill use", () => {
      const guard = (scope: "ACTION" | undefined) => () =>
        createEffectActionDefinition(
          {
            effectActionDefinitionId: "ACT_TRIGGER_ATTACK_GUARD",
            kind: "APPLY_DAMAGE_MOD",
            payload: {
              direction: "INCOMING",
              guard: true,
              damageType: null,
              formula: { kind: "CONSTANT", value: -0.2 },
              stacking: { mode: "NON_STACKABLE" },
              duration: {
                dispellable: true,
                timeLimit: TRIGGER_SKILL_USE,
                consumption: {
                  kind: "NEXT_INCOMING_ATTACK",
                  maxCount: 1,
                  ...(scope === undefined ? {} : { scope }),
                },
              },
            },
          },
          "effectAction",
        );
      expect(guard(undefined)).not.toThrow();
      expect(guard("ACTION")).toThrow(/consumption\.scope ACTION/);
    });
  });
});
