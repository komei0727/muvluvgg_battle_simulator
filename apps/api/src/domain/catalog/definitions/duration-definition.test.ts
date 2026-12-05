import { describe, expect, it } from "vitest";
import { createDurationDefinition } from "./duration-definition.js";
import { DomainValidationError } from "../../shared/errors.js";

describe("DurationDefinition", () => {
  it("UT-CAT-DUR-001: maps a timeLimit with default dispellable and linkedEffectGroupId", () => {
    const result = createDurationDefinition(
      { timeLimit: { unit: "ACTION", count: 2 } },
      "duration",
      undefined,
    );
    expect(result).toEqual({
      timeLimit: { unit: "ACTION", count: 2 },
      dispellable: true,
      linkedEffectGroupId: null,
    });
  });

  it("UT-CAT-DUR-002: maps timeLimit.owner when present", () => {
    const result = createDurationDefinition(
      { timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE" } },
      "duration",
      undefined,
    );
    expect(result.timeLimit).toEqual({ unit: "ACTION", count: 1, owner: "BATTLE" });
  });

  it("UT-CAT-DUR-003: maps consumption.kind LETHAL_DAMAGE with maxCount", () => {
    const result = createDurationDefinition(
      {
        timeLimit: { unit: "BATTLE", count: 1 },
        consumption: { kind: "LETHAL_DAMAGE", maxCount: 1 },
      },
      "duration",
      undefined,
    );
    expect(result.consumption).toEqual({ kind: "LETHAL_DAMAGE", maxCount: 1 });
  });

  it("UT-CAT-DUR-004: rejects consumption.maxCount below 1", () => {
    expect(() =>
      createDurationDefinition(
        { consumption: { kind: "LETHAL_DAMAGE", maxCount: 0 } },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-005: rejects timeLimit.count below 1", () => {
    expect(() =>
      createDurationDefinition({ timeLimit: { unit: "ACTION", count: 0 } }, "duration", undefined),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-006: rejects an unknown consumption kind", () => {
    expect(() =>
      createDurationDefinition(
        { consumption: { kind: "NEXT_MOON", maxCount: 1 } },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-007: honors an explicit dispellable=false and a linkedEffectGroupId", () => {
    const result = createDurationDefinition(
      { dispellable: false, linkedEffectGroupId: "GROUP_1" },
      "duration",
      undefined,
    );
    expect(result).toEqual({ dispellable: false, linkedEffectGroupId: "GROUP_1" });
  });

  it("UT-CAT-DUR-008: maps expiration.conditions, resolving nested BINDING references against scope", () => {
    const scope = new Set(["TGT_PRIMARY"]);
    const result = createDurationDefinition(
      {
        expiration: {
          conditions: [
            {
              kind: "TARGET_STATE",
              target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
              field: "IS_ALIVE",
              op: "EQ",
              value: false,
            },
          ],
        },
      },
      "duration",
      scope,
    );
    expect(result.expiration).toEqual({
      conditions: [
        {
          kind: "TARGET_STATE",
          target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
          field: "IS_ALIVE",
          op: "EQ",
          value: false,
        },
      ],
    });
  });

  it("UT-CAT-DUR-009: rejects a non-boolean dispellable", () => {
    expect(() =>
      createDurationDefinition(
        { dispellable: "nope" as unknown as boolean },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-010: rejects a linkedEffectGroupId that is neither a string nor null", () => {
    expect(() =>
      createDurationDefinition(
        { linkedEffectGroupId: 123 as unknown as string },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-011: rejects a non-array expiration.conditions", () => {
    expect(() =>
      createDurationDefinition(
        { expiration: { conditions: "not-an-array" as unknown as never[] } },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-012: rejects a typo'd sibling key at the top level", () => {
    expect(() =>
      createDurationDefinition(
        { dispellable: true, typoField: "oops" } as never,
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-013: rejects a typo'd sibling key inside timeLimit", () => {
    expect(() =>
      createDurationDefinition(
        { timeLimit: { unit: "ACTION", count: 1, typoField: "oops" } as never },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-014: rejects a typo'd sibling key inside consumption", () => {
    expect(() =>
      createDurationDefinition(
        { consumption: { kind: "LETHAL_DAMAGE", maxCount: 1, typoField: "oops" } as never },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  const incomingHitTrigger = {
    eventType: "HitPointReduced",
    category: "FACT",
    sourceSelector: "ENEMY",
    targetSelector: "SELF",
  } as const;

  it("UT-CAT-DUR-015 [R-EFF-11] (EFF-005 Issue #162): maps counterUpdates with scope APPLIED_EFFECT", () => {
    const result = createDurationDefinition(
      {
        counterUpdates: [
          {
            kind: "INCREMENT",
            counter: "RUNTIME_COUNTER_HIT_COUNT",
            scope: "APPLIED_EFFECT",
            trigger: incomingHitTrigger,
            amount: 1,
          },
        ],
      },
      "duration",
      undefined,
    );
    expect(result.counterUpdates).toEqual([
      {
        kind: "INCREMENT",
        counter: "RUNTIME_COUNTER_HIT_COUNT",
        scope: "APPLIED_EFFECT",
        trigger: { ...incomingHitTrigger, condition: { kind: "TRUE" } },
        amount: 1,
      },
    ]);
  });

  it("UT-CAT-DUR-016 [R-EFF-11] (EFF-005 Issue #162): omits counterUpdates when not declared", () => {
    const result = createDurationDefinition({ dispellable: true }, "duration", undefined);
    expect(result).not.toHaveProperty("counterUpdates");
  });

  it("UT-CAT-DUR-017 [R-EFF-11] (EFF-005 Issue #162): rejects counterUpdates with a scope other than APPLIED_EFFECT", () => {
    expect(() =>
      createDurationDefinition(
        {
          counterUpdates: [
            {
              kind: "INCREMENT",
              counter: "RUNTIME_COUNTER_HIT_COUNT",
              scope: "SKILL_RUNTIME",
              trigger: incomingHitTrigger,
              amount: 1,
            },
          ],
        },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-018 [R-EFF-11] (EFF-005 Issue #162): allows expiration.conditions to reference a counter declared in counterUpdates", () => {
    const result = createDurationDefinition(
      {
        counterUpdates: [
          {
            kind: "INCREMENT",
            counter: "RUNTIME_COUNTER_HIT_COUNT",
            scope: "APPLIED_EFFECT",
            trigger: incomingHitTrigger,
            amount: 1,
          },
        ],
        expiration: {
          conditions: [
            { kind: "RUNTIME_COUNTER", counter: "RUNTIME_COUNTER_HIT_COUNT", op: "GTE", value: 3 },
          ],
        },
      },
      "duration",
      undefined,
    );
    expect(result.expiration).toEqual({
      conditions: [
        { kind: "RUNTIME_COUNTER", counter: "RUNTIME_COUNTER_HIT_COUNT", op: "GTE", value: 3 },
      ],
    });
  });

  it("UT-CAT-DUR-019 [R-EFF-11] (EFF-005 Issue #162): rejects expiration.conditions RUNTIME_COUNTER reference not declared in counterUpdates", () => {
    expect(() =>
      createDurationDefinition(
        {
          expiration: {
            conditions: [
              {
                kind: "RUNTIME_COUNTER",
                counter: "RUNTIME_COUNTER_HIT_COUNT",
                op: "GTE",
                value: 3,
              },
            ],
          },
        },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-020 [R-EFF-11] (EFF-005 Issue #162): rejects a non-array counterUpdates", () => {
    expect(() =>
      createDurationDefinition(
        { counterUpdates: "not-an-array" as unknown as never[] },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-021 [R-EFF-12] (R-EFF-12 M7-014 Issue #268): maps reapply with an existingRemaining comparison and an override count", () => {
    const result = createDurationDefinition(
      {
        timeLimit: { unit: "ACTION", count: 1 },
        reapply: { existingRemaining: { op: "EQ", value: 1 }, count: 2 },
      },
      "duration",
      undefined,
    );
    expect(result.reapply).toEqual({ existingRemaining: { op: "EQ", value: 1 }, count: 2 });
  });

  it("UT-CAT-DUR-022 [R-EFF-12] (R-EFF-12 M7-014 Issue #268): rejects reapply without a base timeLimit", () => {
    expect(() =>
      createDurationDefinition(
        { reapply: { existingRemaining: { op: "EQ", value: 1 }, count: 2 } },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-023 [R-EFF-12] (R-EFF-12 M7-014 Issue #268): rejects reapply.count below 1", () => {
    expect(() =>
      createDurationDefinition(
        {
          timeLimit: { unit: "ACTION", count: 1 },
          reapply: { existingRemaining: { op: "EQ", value: 1 }, count: 0 },
        },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-024 [R-EFF-12] (R-EFF-12 M7-014 Issue #268): rejects a non-numeric existingRemaining operator", () => {
    expect(() =>
      createDurationDefinition(
        {
          timeLimit: { unit: "ACTION", count: 1 },
          reapply: { existingRemaining: { op: "CONTAINS", value: 1 }, count: 2 },
        },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-025 [R-EFF-12] (R-EFF-12 M7-014 Issue #268): rejects an unknown key inside reapply", () => {
    expect(() =>
      createDurationDefinition(
        {
          timeLimit: { unit: "ACTION", count: 1 },
          reapply: {
            existingRemaining: { op: "EQ", value: 1 },
            count: 2,
            unit: "TURN",
          } as unknown as never,
        },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-026 [R-EFF-12] (R-EFF-12 M7-014 Issue #268): rejects a negative existingRemaining value", () => {
    expect(() =>
      createDurationDefinition(
        {
          timeLimit: { unit: "ACTION", count: 1 },
          reapply: { existingRemaining: { op: "GTE", value: -1 }, count: 2 },
        },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-027 [R-EFF-10] (R-EFF-10 M7-020 Issue #279): maps removeOnSourceDefeated=true", () => {
    const result = createDurationDefinition(
      { timeLimit: { unit: "BATTLE", count: 1 }, removeOnSourceDefeated: true },
      "duration",
      undefined,
    );
    expect(result).toEqual({
      timeLimit: { unit: "BATTLE", count: 1 },
      dispellable: true,
      linkedEffectGroupId: null,
      removeOnSourceDefeated: true,
    });
  });

  it("UT-CAT-DUR-028 [R-EFF-10] (R-EFF-10 M7-020 Issue #279): omits removeOnSourceDefeated when not declared", () => {
    const result = createDurationDefinition(
      { timeLimit: { unit: "BATTLE", count: 1 } },
      "duration",
      undefined,
    );
    expect(result.removeOnSourceDefeated).toBeUndefined();
    expect(Object.hasOwn(result, "removeOnSourceDefeated")).toBe(false);
  });

  it("UT-CAT-DUR-029 [R-EFF-10] (R-EFF-10 M7-020 Issue #279): rejects a non-boolean removeOnSourceDefeated", () => {
    expect(() =>
      createDurationDefinition(
        {
          timeLimit: { unit: "BATTLE", count: 1 },
          removeOnSourceDefeated: "true" as unknown as boolean,
        },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-030 [R-EFF-10] (R-EFF-10 M7-020 Issue #279): keeps an explicit removeOnSourceDefeated=false", () => {
    const result = createDurationDefinition(
      { timeLimit: { unit: "BATTLE", count: 1 }, removeOnSourceDefeated: false },
      "duration",
      undefined,
    );
    expect(result.removeOnSourceDefeated).toBe(false);
  });

  it("UT-CAT-DUR-031 [R-EFF-09]: maps linkedEffectGroupScope HOLDER, leaving it undefined (BATTLE-wide) when omitted", () => {
    const holder = createDurationDefinition(
      {
        dispellable: true,
        linkedEffectGroupId: "GROUP_SCAR_TEMP",
        linkedEffectGroupRole: "PARENT",
        linkedEffectGroupScope: "HOLDER",
      },
      "duration",
      undefined,
    );
    const omitted = createDurationDefinition(
      { dispellable: true, linkedEffectGroupId: "GROUP_SCAR_TEMP" },
      "duration",
      undefined,
    );
    expect(holder.linkedEffectGroupScope).toBe("HOLDER");
    expect(omitted.linkedEffectGroupScope).toBeUndefined();
  });

  it("UT-CAT-DUR-032 [R-EFF-09]: rejects linkedEffectGroupScope without a linkedEffectGroupId", () => {
    expect(() =>
      createDurationDefinition(
        { dispellable: true, linkedEffectGroupScope: "HOLDER" },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-033 [R-EFF-09]: rejects a linkedEffectGroupScope other than BATTLE or HOLDER", () => {
    expect(() =>
      createDurationDefinition(
        { dispellable: true, linkedEffectGroupId: "GROUP_A", linkedEffectGroupScope: "UNIT" },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });
  it("UT-CAT-DUR-034 [R-EFF-06]: maps timeLimit.countGrantTurn on a TURN-unit timeLimit and omits it when absent", () => {
    expect(
      createDurationDefinition(
        { timeLimit: { unit: "TURN", count: 1, countGrantTurn: true } },
        "duration",
        undefined,
      ).timeLimit,
    ).toEqual({ unit: "TURN", count: 1, countGrantTurn: true });
    expect(
      createDurationDefinition({ timeLimit: { unit: "TURN", count: 1 } }, "duration", undefined)
        .timeLimit,
    ).toEqual({ unit: "TURN", count: 1 });
  });

  it("UT-CAT-DUR-035 [R-EFF-06]: rejects timeLimit.countGrantTurn on a unit other than TURN", () => {
    expect(() =>
      createDurationDefinition(
        { timeLimit: { unit: "ACTION", count: 1, countGrantTurn: true } },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-036 [R-EFF-06]: rejects timeLimit.countGrantTurn other than true", () => {
    expect(() =>
      createDurationDefinition(
        { timeLimit: { unit: "TURN", count: 1, countGrantTurn: false } },
        "duration",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-041 [R-EFF-04]: maps timeLimit.countGrantAction on an ACTION-unit timeLimit with any owner", () => {
    expect(
      createDurationDefinition(
        { timeLimit: { unit: "ACTION", count: 1, owner: "BATTLE", countGrantAction: true } },
        "duration",
        undefined,
      ).timeLimit,
    ).toEqual({ unit: "ACTION", count: 1, owner: "BATTLE", countGrantAction: true });
    expect(
      createDurationDefinition(
        { timeLimit: { unit: "ACTION", count: 1, countGrantAction: true } },
        "duration",
        undefined,
      ).timeLimit,
    ).toEqual({ unit: "ACTION", count: 1, countGrantAction: true });
  });

  it("UT-CAT-DUR-042 [R-EFF-04]: maps timeLimit.countGrantSkillUse on a SKILL_USE-unit timeLimit", () => {
    expect(
      createDurationDefinition(
        { timeLimit: { unit: "SKILL_USE", count: 1, countGrantSkillUse: true } },
        "duration",
        undefined,
      ).timeLimit,
    ).toEqual({ unit: "SKILL_USE", count: 1, countGrantSkillUse: true });
  });

  it("UT-CAT-DUR-043 [R-EFF-04]: rejects a grant-scope flag that does not match its unit or is not true", () => {
    const invalid = [
      { unit: "TURN", count: 1, countGrantAction: true },
      { unit: "SKILL_USE", count: 1, countGrantAction: true },
      { unit: "ACTION", count: 1, countGrantSkillUse: true },
      { unit: "SKILL_USE", count: 1, countGrantTurn: true },
      { unit: "ACTION", count: 1, countGrantAction: false },
      { unit: "SKILL_USE", count: 1, countGrantSkillUse: false },
      // 行動外の付与は付与した解決フェーズを持たないため、1回で終わる効果に限る。
      { unit: "ACTION", count: 2, owner: "BATTLE", countGrantAction: true },
    ];
    for (const timeLimit of invalid) {
      expect(() => createDurationDefinition({ timeLimit }, "duration", undefined)).toThrow(
        DomainValidationError,
      );
    }
  });

  it("UT-CAT-DUR-044 [R-EFF-04]: maps timeLimit.countTriggerSkillUse on a SKILL_USE-unit timeLimit of count 1", () => {
    expect(
      createDurationDefinition(
        { timeLimit: { unit: "SKILL_USE", count: 1, countTriggerSkillUse: true } },
        "duration",
        undefined,
      ).timeLimit,
    ).toEqual({ unit: "SKILL_USE", count: 1, countTriggerSkillUse: true });
  });

  it("UT-CAT-DUR-045 [R-EFF-04]: rejects countTriggerSkillUse on another unit, other than true, with a count other than 1, or together with countGrantSkillUse", () => {
    const invalid = [
      { unit: "ACTION", count: 1, countTriggerSkillUse: true },
      { unit: "SKILL_USE", count: 1, countTriggerSkillUse: false },
      // 契機のスキル使用は1つだけなので、2回目以降の減算契機が無い。
      { unit: "SKILL_USE", count: 2, countTriggerSkillUse: true },
      // 付与したスキル使用と契機のスキル使用は別の時計で、同時には宣言できない。
      { unit: "SKILL_USE", count: 1, countGrantSkillUse: true, countTriggerSkillUse: true },
    ];
    for (const timeLimit of invalid) {
      expect(() => createDurationDefinition({ timeLimit }, "duration", undefined)).toThrow(
        DomainValidationError,
      );
    }
  });

  it("UT-CAT-DUR-046 [R-EFF-04, R-EFF-05]: rejects a reapply count other than 1 with countTriggerSkillUse, since the triggering skill use ends only once", () => {
    const withReapply = (count: number) => () =>
      createDurationDefinition(
        {
          timeLimit: { unit: "SKILL_USE", count: 1, countTriggerSkillUse: true },
          reapply: { existingRemaining: { op: "EQ", value: 1 }, count },
        },
        "duration",
        undefined,
      );
    expect(withReapply(1)).not.toThrow();
    expect(withReapply(2)).toThrow(DomainValidationError);
  });

  it("UT-CAT-DUR-037 [R-EFF-07]: accepts consumption.damageType and scope on NEXT_*_ATTACK kinds", () => {
    const incoming = createDurationDefinition(
      { consumption: { kind: "NEXT_INCOMING_ATTACK", maxCount: 3, damageType: "EN" } },
      "duration",
      undefined,
    );
    expect(incoming.consumption).toEqual({
      kind: "NEXT_INCOMING_ATTACK",
      maxCount: 3,
      damageType: "EN",
    });
    const outgoing = createDurationDefinition(
      { consumption: { kind: "NEXT_OUTGOING_ATTACK", maxCount: 1, scope: "ACTION" } },
      "duration",
      undefined,
    );
    expect(outgoing.consumption).toEqual({
      kind: "NEXT_OUTGOING_ATTACK",
      maxCount: 1,
      scope: "ACTION",
    });
  });

  it.each([
    { kind: "INCOMING_HIT", maxCount: 1, damageType: "EN" },
    { kind: "OUTGOING_HIT", maxCount: 1, scope: "ATTACK" },
  ])(
    "UT-CAT-DUR-038 [R-EFF-07]: rejects consumption.damageType/scope on per-hit or non-attack kinds ($kind)",
    (consumption) => {
      expect(() => createDurationDefinition({ consumption }, "duration", undefined)).toThrow(
        DomainValidationError,
      );
    },
  );

  it.each([
    { kind: "NEXT_INCOMING_ATTACK", maxCount: 1, damageType: "FIRE" },
    { kind: "NEXT_INCOMING_ATTACK", maxCount: 1, scope: "TURN" },
    { kind: "NEXT_INCOMING_ATTACK", maxCount: 2, scope: "ACTION" },
    { kind: "NEXT_INCOMING_ATTACK", maxCount: 1, instancePolicy: "OLDEST_ONLY" },
  ])(
    "UT-CAT-DUR-039 [R-EFF-07]: rejects an unknown damageType/scope, ACTION scope above one use, and the removed instancePolicy (%o)",
    (consumption) => {
      expect(() => createDurationDefinition({ consumption }, "duration", undefined)).toThrow(
        DomainValidationError,
      );
    },
  );

  it("UT-CAT-DUR-040 [R-EFF-09]: accepts linkedEffectGroupScope SKILL_USE", () => {
    const result = createDurationDefinition(
      {
        linkedEffectGroupId: "LINK_A",
        linkedEffectGroupRole: "PARENT",
        linkedEffectGroupScope: "SKILL_USE",
      },
      "duration",
      undefined,
    );
    expect(result.linkedEffectGroupScope).toBe("SKILL_USE");
  });
});
