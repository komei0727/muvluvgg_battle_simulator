import { describe, expect, it } from "vitest";
import { createConditionDefinition } from "./condition-definition.js";
import { DomainValidationError } from "../../shared/errors.js";

describe("ConditionDefinition", () => {
  it("UT-CAT-COND-001: maps a TRUE condition", () => {
    expect(createConditionDefinition({ kind: "TRUE" }, "condition", undefined)).toEqual({
      kind: "TRUE",
    });
  });

  it("UT-CAT-COND-002: maps a nested AND of TARGET_STATE conditions", () => {
    const result = createConditionDefinition(
      {
        kind: "AND",
        conditions: [
          {
            kind: "TARGET_STATE",
            target: { kind: "SELF" },
            field: "HP_RATIO",
            op: "LTE",
            value: 0.3,
          },
          {
            kind: "TARGET_STATE",
            target: { kind: "SELF" },
            field: "IS_ALIVE",
            op: "EQ",
            value: true,
          },
        ],
      },
      "condition",
      undefined,
    );
    expect(result).toEqual({
      kind: "AND",
      conditions: [
        {
          kind: "TARGET_STATE",
          target: { kind: "SELF" },
          field: "HP_RATIO",
          op: "LTE",
          value: 0.3,
        },
        {
          kind: "TARGET_STATE",
          target: { kind: "SELF" },
          field: "IS_ALIVE",
          op: "EQ",
          value: true,
        },
      ],
    });
  });

  it("UT-CAT-COND-003: rejects a TARGET_STATE value whose type mismatches the field", () => {
    expect(() =>
      createConditionDefinition(
        {
          kind: "TARGET_STATE",
          target: { kind: "SELF" },
          field: "IS_ALIVE",
          op: "EQ",
          value: "true",
        },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-004: rejects an empty AND conditions array", () => {
    expect(() =>
      createConditionDefinition({ kind: "AND", conditions: [] }, "condition", undefined),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-005: rejects an unknown condition kind", () => {
    expect(() => createConditionDefinition({ kind: "IMPOSSIBLE" }, "condition", undefined)).toThrow(
      DomainValidationError,
    );
  });

  it("UT-CAT-COND-006: resolves a BINDING target reference declared in scope", () => {
    const scope = new Set(["TGT_PRIMARY"]);
    const result = createConditionDefinition(
      {
        kind: "TARGET_STATE",
        target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
        field: "IS_ALIVE",
        op: "EQ",
        value: true,
      },
      "condition",
      scope,
    );
    expect(result).toEqual({
      kind: "TARGET_STATE",
      target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
      field: "IS_ALIVE",
      op: "EQ",
      value: true,
    });
  });

  it("UT-CAT-COND-007: rejects a BINDING target reference absent from scope", () => {
    const scope = new Set(["TGT_OTHER"]);
    expect(() =>
      createConditionDefinition(
        {
          kind: "TARGET_STATE",
          target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
          field: "IS_ALIVE",
          op: "EQ",
          value: true,
        },
        "condition",
        scope,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-008: maps a RUNTIME_COUNTER condition", () => {
    const result = createConditionDefinition(
      { kind: "RUNTIME_COUNTER", counter: "ps-scope-1", op: "GTE", value: 2 },
      "condition",
      undefined,
    );
    expect(result).toEqual({ kind: "RUNTIME_COUNTER", counter: "ps-scope-1", op: "GTE", value: 2 });
  });

  it("UT-CAT-COND-009: maps a TURN_NUMBER condition with modulo", () => {
    const result = createConditionDefinition(
      { kind: "TURN_NUMBER", op: "EQ", value: 0, modulo: 3 },
      "condition",
      undefined,
    );
    expect(result).toEqual({ kind: "TURN_NUMBER", op: "EQ", value: 0, modulo: 3 });
  });

  it("UT-CAT-COND-028: rejects a zero modulo on TURN_NUMBER", () => {
    expect(() =>
      createConditionDefinition(
        { kind: "TURN_NUMBER", op: "EQ", value: 0, modulo: 0 },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-029: rejects a negative modulo on TURN_NUMBER", () => {
    expect(() =>
      createConditionDefinition(
        { kind: "TURN_NUMBER", op: "EQ", value: 0, modulo: -2 },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-030: rejects a non-integer modulo on TURN_NUMBER", () => {
    expect(() =>
      createConditionDefinition(
        { kind: "TURN_NUMBER", op: "EQ", value: 0, modulo: 1.5 },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-010: rejects an invalid comparison operator", () => {
    expect(() =>
      createConditionDefinition(
        { kind: "TURN_NUMBER", op: "ALMOST", value: 1 },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-011: rejects a typo'd sibling key not valid for the given kind", () => {
    expect(() =>
      createConditionDefinition(
        { kind: "TRUE", typoField: "oops" } as never,
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-012: rejects a typo'd sibling key inside countCondition", () => {
    expect(() =>
      createConditionDefinition(
        {
          kind: "TARGET_HAS_MARKER",
          target: { kind: "SELF" },
          markerId: "MARKER_CURSE",
          countCondition: { op: "GTE", value: 2, typoField: 1 } as never,
        },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-013: maps ALIVE_UNIT_COUNT with excludeSelf defaulted to false (G-03, Issue #44)", () => {
    const result = createConditionDefinition(
      { kind: "ALIVE_UNIT_COUNT", side: "ALLY", op: "GT", value: 0 },
      "condition",
      undefined,
    );
    expect(result).toEqual({
      kind: "ALIVE_UNIT_COUNT",
      side: "ALLY",
      excludeSelf: false,
      op: "GT",
      value: 0,
    });
  });

  it("UT-CAT-COND-014: maps ALIVE_UNIT_COUNT with excludeSelf true (self excluded from the count)", () => {
    const result = createConditionDefinition(
      { kind: "ALIVE_UNIT_COUNT", side: "ALLY", excludeSelf: true, op: "GT", value: 0 },
      "condition",
      undefined,
    );
    expect(result).toEqual({
      kind: "ALIVE_UNIT_COUNT",
      side: "ALLY",
      excludeSelf: true,
      op: "GT",
      value: 0,
    });
  });

  it("UT-CAT-COND-015: rejects ALIVE_UNIT_COUNT with an unknown side", () => {
    expect(() =>
      createConditionDefinition(
        { kind: "ALIVE_UNIT_COUNT", side: "SELF", op: "GT", value: 0 },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-016: rejects a typo'd sibling key on ALIVE_UNIT_COUNT", () => {
    expect(() =>
      createConditionDefinition(
        { kind: "ALIVE_UNIT_COUNT", side: "ALLY", op: "GT", value: 0, typoField: 1 } as never,
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  // SELF_MEMORY_EQUIPPED（Issue #674）: 自身の編成に特定メモリーが装備されているか。
  it("UT-CAT-COND-063: maps SELF_MEMORY_EQUIPPED with a memoryDefinitionId", () => {
    const result = createConditionDefinition(
      { kind: "SELF_MEMORY_EQUIPPED", memoryDefinitionId: "MEM_FATHERS_AND_MY_WISH" },
      "condition",
      undefined,
    );
    expect(result).toEqual({
      kind: "SELF_MEMORY_EQUIPPED",
      memoryDefinitionId: "MEM_FATHERS_AND_MY_WISH",
    });
  });

  it("UT-CAT-COND-064: rejects SELF_MEMORY_EQUIPPED without a memoryDefinitionId", () => {
    expect(() =>
      createConditionDefinition({ kind: "SELF_MEMORY_EQUIPPED" }, "condition", undefined),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-017: maps a RUNTIME_COUNTER condition with modulo (Issue #143)", () => {
    const result = createConditionDefinition(
      {
        kind: "RUNTIME_COUNTER",
        counter: "RUNTIME_COUNTER_AS_USE",
        op: "GTE",
        value: 1,
        modulo: 3,
      },
      "condition",
      undefined,
    );
    expect(result).toEqual({
      kind: "RUNTIME_COUNTER",
      counter: "RUNTIME_COUNTER_AS_USE",
      op: "GTE",
      value: 1,
      modulo: 3,
    });
  });

  it("UT-CAT-COND-018: rejects a non-finite modulo on RUNTIME_COUNTER", () => {
    expect(() =>
      createConditionDefinition(
        {
          kind: "RUNTIME_COUNTER",
          counter: "RUNTIME_COUNTER_AS_USE",
          op: "GTE",
          value: 1,
          modulo: Number.NaN,
        },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-019: rejects a zero or negative modulo on RUNTIME_COUNTER (Issue #143)", () => {
    expect(() =>
      createConditionDefinition(
        {
          kind: "RUNTIME_COUNTER",
          counter: "RUNTIME_COUNTER_AS_USE",
          op: "GTE",
          value: 1,
          modulo: 0,
        },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-020: rejects a non-integer modulo on RUNTIME_COUNTER (Issue #143)", () => {
    expect(() =>
      createConditionDefinition(
        {
          kind: "RUNTIME_COUNTER",
          counter: "RUNTIME_COUNTER_AS_USE",
          op: "GTE",
          value: 1,
          modulo: 1.5,
        },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-021: maps a POSITION_RELATION condition (Issue #144, TRIGGER_POSITION_RELATION)", () => {
    const result = createConditionDefinition(
      { kind: "POSITION_RELATION", target: { kind: "TRIGGER_TARGET" }, relation: "IN_FRONT_OF" },
      "condition",
      undefined,
    );
    expect(result).toEqual({
      kind: "POSITION_RELATION",
      target: { kind: "TRIGGER_TARGET" },
      relation: "IN_FRONT_OF",
    });
  });

  it("UT-CAT-COND-080: maps a POSITION_RELATION condition with the adjacent relation (Issue #1156)", () => {
    expect(
      createConditionDefinition(
        {
          kind: "POSITION_RELATION",
          target: { kind: "TRIGGER_TARGET" },
          relation: "ADJACENT_ORTHOGONAL",
        },
        "condition",
        undefined,
      ),
    ).toEqual({
      kind: "POSITION_RELATION",
      target: { kind: "TRIGGER_TARGET" },
      relation: "ADJACENT_ORTHOGONAL",
    });
  });

  it("UT-CAT-COND-022: rejects POSITION_RELATION with an unknown relation", () => {
    expect(() =>
      createConditionDefinition(
        { kind: "POSITION_RELATION", target: { kind: "TRIGGER_TARGET" }, relation: "BEHIND_OF" },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-023: rejects a typo'd sibling key on POSITION_RELATION", () => {
    expect(() =>
      createConditionDefinition(
        {
          kind: "POSITION_RELATION",
          target: { kind: "TRIGGER_TARGET" },
          relation: "IN_FRONT_OF",
          typoField: 1,
        } as never,
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-024: maps a RESOLUTION_PHASE condition with negate defaulted to false (Issue #144, TRIGGER_EXCLUSION_TIMING)", () => {
    const result = createConditionDefinition(
      { kind: "RESOLUTION_PHASE", phase: "TURN_START" },
      "condition",
      undefined,
    );
    expect(result).toEqual({ kind: "RESOLUTION_PHASE", phase: "TURN_START", negate: false });
  });

  it("UT-CAT-COND-025: maps a RESOLUTION_PHASE condition with negate true (exclusion form)", () => {
    const result = createConditionDefinition(
      { kind: "RESOLUTION_PHASE", phase: "BATTLE_START", negate: true },
      "condition",
      undefined,
    );
    expect(result).toEqual({ kind: "RESOLUTION_PHASE", phase: "BATTLE_START", negate: true });
  });

  it("UT-CAT-COND-026: rejects RESOLUTION_PHASE with an unknown phase", () => {
    expect(() =>
      createConditionDefinition(
        { kind: "RESOLUTION_PHASE", phase: "ACTION_START" },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-027: rejects a typo'd sibling key on RESOLUTION_PHASE", () => {
    expect(() =>
      createConditionDefinition(
        { kind: "RESOLUTION_PHASE", phase: "TURN_END", typoField: 1 } as never,
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-031: maps a TARGET_SET_COUNT condition referencing a BINDING declared in scope (RES-004後半, Issue #227)", () => {
    const scope = new Set(["TGT_COLUMNS"]);
    const result = createConditionDefinition(
      {
        kind: "TARGET_SET_COUNT",
        target: { kind: "BINDING", targetBindingId: "TGT_COLUMNS" },
        op: "GTE",
        value: 1,
      },
      "condition",
      scope,
    );
    expect(result).toEqual({
      kind: "TARGET_SET_COUNT",
      target: { kind: "BINDING", targetBindingId: "TGT_COLUMNS" },
      // DMG-003（Issue #196）: `countOf`省略時はIssue #227時点の意味（生存数）。
      countOf: "ALIVE",
      op: "GTE",
      value: 1,
    });
  });

  it("UT-CAT-COND-032: maps a TARGET_SET_COUNT condition referencing SELF/TRIGGER_SOURCE-style non-BINDING targets", () => {
    const result = createConditionDefinition(
      { kind: "TARGET_SET_COUNT", target: { kind: "TRIGGER_TARGET" }, op: "LT", value: 1 },
      "condition",
      undefined,
    );
    expect(result).toEqual({
      kind: "TARGET_SET_COUNT",
      target: { kind: "TRIGGER_TARGET" },
      countOf: "ALIVE",
      op: "LT",
      value: 1,
    });
  });

  it("UT-CAT-COND-036 (POST_DAMAGE_SURVIVAL_BRANCH, DMG-003/Issue #196): maps an explicit countOf DEFEATED and rejects an unknown value", () => {
    const result = createConditionDefinition(
      {
        kind: "TARGET_SET_COUNT",
        target: { kind: "LAST_ACTION_TARGETS" },
        countOf: "DEFEATED",
        op: "GTE",
        value: 1,
      },
      "condition",
      undefined,
    );
    expect(result).toEqual({
      kind: "TARGET_SET_COUNT",
      target: { kind: "LAST_ACTION_TARGETS" },
      countOf: "DEFEATED",
      op: "GTE",
      value: 1,
    });
    expect(() =>
      createConditionDefinition(
        {
          kind: "TARGET_SET_COUNT",
          target: { kind: "LAST_ACTION_TARGETS" },
          countOf: "SURVIVING",
          op: "GTE",
          value: 1,
        },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-033: rejects a negative value on TARGET_SET_COUNT", () => {
    expect(() =>
      createConditionDefinition(
        {
          kind: "TARGET_SET_COUNT",
          target: { kind: "TRIGGER_TARGET" },
          op: "GTE",
          value: -1,
        },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-034: rejects a non-integer value on TARGET_SET_COUNT", () => {
    expect(() =>
      createConditionDefinition(
        {
          kind: "TARGET_SET_COUNT",
          target: { kind: "TRIGGER_TARGET" },
          op: "GTE",
          value: 1.5,
        },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-035: rejects a typo'd sibling key on TARGET_SET_COUNT", () => {
    expect(() =>
      createConditionDefinition(
        {
          kind: "TARGET_SET_COUNT",
          target: { kind: "TRIGGER_TARGET" },
          op: "GTE",
          value: 1,
          typoField: 1,
        } as never,
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-048: rejects a TARGET_SET_COUNT BINDING target outside the declared scope", () => {
    expect(() =>
      createConditionDefinition(
        {
          kind: "TARGET_SET_COUNT",
          target: { kind: "BINDING", targetBindingId: "TGT_UNKNOWN" },
          op: "GTE",
          value: 1,
        },
        "condition",
        new Set(["TGT_COLUMNS"]),
      ),
    ).toThrow(DomainValidationError);
  });
});

/**
 * M7-001E（Issue #248、`TARGET_STATE_QUERY_BUFF_DEBUFF`、`CAP_TARGET_EFFECT_QUERY`）:
 * 「対象が何らかのバフ／デバフ／状態異常を保持しているか」を、R-EFF-02/03の
 * 分類軸（`EffectImmunityCategory`）で照会する`TARGET_HAS_EFFECT`。絞り込み
 * （`statusKinds`/`continuousDamageKinds`/`statKinds`）は`REMOVE_EFFECTS`／
 * `EFFECT_IMMUNITY`のselector形と同じく、カテゴリ一致にANDで重ねる。
 */
describe("createConditionDefinition (TARGET_HAS_EFFECT)", () => {
  it("UT-CAT-COND-037 [R-EFF-02]: maps a bare category query, defaulting every narrowing filter to absent", () => {
    const result = createConditionDefinition(
      {
        kind: "TARGET_HAS_EFFECT",
        target: { kind: "BINDING", targetBindingId: "TGT_BASE" },
        categories: ["DEBUFF"],
      },
      "condition",
      new Set(["TGT_BASE"]),
    );

    expect(result).toEqual({
      kind: "TARGET_HAS_EFFECT",
      target: { kind: "BINDING", targetBindingId: "TGT_BASE" },
      categories: ["DEBUFF"],
    });
  });

  it("UT-CAT-COND-038 [R-EFF-02]: maps both narrowing filters (continuousDamageKinds / statKinds)", () => {
    const result = createConditionDefinition(
      {
        kind: "TARGET_HAS_EFFECT",
        target: { kind: "SELF" },
        categories: ["DEBUFF"],
        continuousDamageKinds: ["POISON"],
        statKinds: ["ATTACK"],
      },
      "condition",
      undefined,
    );

    expect(result).toEqual({
      kind: "TARGET_HAS_EFFECT",
      target: { kind: "SELF" },
      categories: ["DEBUFF"],
      continuousDamageKinds: ["POISON"],
      statKinds: ["ATTACK"],
    });
  });

  it("UT-CAT-COND-039 [R-EFF-02]: rejects an empty categories array (a query that can never match)", () => {
    expect(() =>
      createConditionDefinition(
        { kind: "TARGET_HAS_EFFECT", target: { kind: "SELF" }, categories: [] },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-040 [R-EFF-02]: rejects MARKER and SPECIFIC_EFFECT categories, which TARGET_HAS_MARKER and a definition-id match own instead", () => {
    for (const category of ["MARKER", "SPECIFIC_EFFECT"]) {
      expect(() =>
        createConditionDefinition(
          { kind: "TARGET_HAS_EFFECT", target: { kind: "SELF" }, categories: [category] },
          "condition",
          undefined,
        ),
      ).toThrow(DomainValidationError);
    }
  });

  it("UT-CAT-COND-041 [R-EFF-02]: rejects an unknown or empty value in any narrowing filter", () => {
    for (const narrowing of [
      { continuousDamageKinds: ["NOT_A_DOT"] },
      { statKinds: ["NOT_A_STAT"] },
      { continuousDamageKinds: [] },
      { statKinds: [] },
    ]) {
      expect(() =>
        createConditionDefinition(
          {
            kind: "TARGET_HAS_EFFECT",
            target: { kind: "SELF" },
            categories: ["DEBUFF"],
            ...narrowing,
          },
          "condition",
          undefined,
        ),
      ).toThrow(DomainValidationError);
    }
  });

  it("UT-CAT-COND-042 [R-EFF-02]: rejects a narrowing filter that its categories can never reach", () => {
    // `continuousDamageKinds`は`APPLY_CONTINUOUS_DAMAGE`（`DEBUFF`、うち炎上・毒は
    // `STATUS`も）だけが、`statKinds`は`APPLY_STAT_MOD`（符号で`BUFF`/`DEBUFF`）だけが
    // 持つ。`SHIELD`だけを問い合わせる条件へ重ねると実行時に一切一致しない「黙って
    // 効かない定義」になるため、`EFFECT_IMMUNITY.statusKinds`と同じ理由でロード時に拒否する。
    for (const narrowing of [{ continuousDamageKinds: ["POISON"] }, { statKinds: ["ATTACK"] }]) {
      expect(() =>
        createConditionDefinition(
          {
            kind: "TARGET_HAS_EFFECT",
            target: { kind: "SELF" },
            categories: ["SHIELD"],
            ...narrowing,
          },
          "condition",
          undefined,
        ),
      ).toThrow(DomainValidationError);
    }
  });

  it("UT-CAT-COND-046 (DMG-007, Issue #187): maps effectActionDefinitionIds and grantedBy: SELF (SKL_DOROTHEA_PIONEER_PS2)", () => {
    const result = createConditionDefinition(
      {
        kind: "TARGET_HAS_EFFECT",
        target: { kind: "TRIGGER_TARGET" },
        categories: ["DEBUFF"],
        effectActionDefinitionIds: ["ACT_LINK_A", "ACT_LINK_B"],
        grantedBy: "SELF",
      },
      "condition",
      undefined,
    );

    expect(result).toEqual({
      kind: "TARGET_HAS_EFFECT",
      target: { kind: "TRIGGER_TARGET" },
      categories: ["DEBUFF"],
      effectActionDefinitionIds: ["ACT_LINK_A", "ACT_LINK_B"],
      grantedBy: "SELF",
    });
  });

  it("UT-CAT-COND-047 (DMG-007, Issue #187, NEGATIVE): rejects an empty effectActionDefinitionIds and an unknown grantedBy", () => {
    for (const narrowing of [
      { effectActionDefinitionIds: [] },
      { grantedBy: "TRIGGER_SOURCE" },
      { effectActionDefinitionIds: ["not-an-act-id"] },
    ]) {
      expect(() =>
        createConditionDefinition(
          {
            kind: "TARGET_HAS_EFFECT",
            target: { kind: "SELF" },
            categories: ["DEBUFF"],
            ...narrowing,
          },
          "condition",
          undefined,
        ),
      ).toThrow(DomainValidationError);
    }
  });

  it("UT-CAT-COND-061 (Issue #650レビュー): maps dispellable: true/false, and rejects a non-boolean value", () => {
    for (const dispellable of [true, false]) {
      const result = createConditionDefinition(
        {
          kind: "TARGET_HAS_EFFECT",
          target: { kind: "SELF" },
          categories: ["BUFF"],
          dispellable,
        },
        "condition",
        undefined,
      );
      expect(result).toEqual({
        kind: "TARGET_HAS_EFFECT",
        target: { kind: "SELF" },
        categories: ["BUFF"],
        dispellable,
      });
    }

    expect(() =>
      createConditionDefinition(
        {
          kind: "TARGET_HAS_EFFECT",
          target: { kind: "SELF" },
          categories: ["BUFF"],
          dispellable: "true",
        } as never,
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-044 (RES-004-STATUS-CONDITION, Issue #224): accepts continuousDamageKinds under categories STATUS", () => {
    // 炎上・毒は`STATUS`にも分類されるようになった（`effect-category-classifier.ts`）
    // ため、「状態異常のうち毒だけ」という照会は実行時に到達可能であり、
    // `NARROWING_REACHABLE_CATEGORIES`は`STATUS`も到達元として認めなければならない。
    expect(
      createConditionDefinition(
        {
          kind: "TARGET_HAS_EFFECT",
          target: { kind: "SELF" },
          categories: ["STATUS"],
          continuousDamageKinds: ["POISON"],
        },
        "condition",
        undefined,
      ),
    ).toEqual({
      kind: "TARGET_HAS_EFFECT",
      target: { kind: "SELF" },
      categories: ["STATUS"],
      continuousDamageKinds: ["POISON"],
    });
  });

  it("UT-CAT-COND-045: rejects a continuousDamageKind that the queried categories can never reach, value by value", () => {
    // `STATUS`が到達元になるのは炎上・毒だけで、`FIXED`（固定継続ダメージ）は
    // `DEBUFF`にしか分類されない（R-STS-01「状態異常として定義された効果」）。
    // フィールド単位で「`STATUS`があればOK」にすると、実行時に一切一致しない
    // `STATUS`+`FIXED`が通ってしまうため、値ごとに到達可能性を検証する。
    for (const continuousDamageKinds of [["FIXED"], ["POISON", "FIXED"]]) {
      expect(() =>
        createConditionDefinition(
          {
            kind: "TARGET_HAS_EFFECT",
            target: { kind: "SELF" },
            categories: ["STATUS"],
            continuousDamageKinds,
          },
          "condition",
          undefined,
        ),
      ).toThrow(DomainValidationError);
    }

    // `DEBUFF`側からは`FIXED`も到達できる（`SKL_CHIYURU_MAZE_AS1`と同じ形）。
    expect(
      createConditionDefinition(
        {
          kind: "TARGET_HAS_EFFECT",
          target: { kind: "SELF" },
          categories: ["DEBUFF"],
          continuousDamageKinds: ["FIXED", "POISON"],
        },
        "condition",
        undefined,
      ),
    ).toMatchObject({ continuousDamageKinds: ["FIXED", "POISON"] });

    // 両方を問い合わせる場合も、`DEBUFF`が到達元になるので`FIXED`は受理される。
    expect(
      createConditionDefinition(
        {
          kind: "TARGET_HAS_EFFECT",
          target: { kind: "SELF" },
          categories: ["DEBUFF", "STATUS"],
          continuousDamageKinds: ["FIXED"],
        },
        "condition",
        undefined,
      ),
    ).toMatchObject({ continuousDamageKinds: ["FIXED"] });
  });

  it("UT-CAT-COND-043 [R-EFF-02]: rejects a typo'd sibling key and a BINDING target outside the declared scope", () => {
    expect(() =>
      createConditionDefinition(
        {
          kind: "TARGET_HAS_EFFECT",
          target: { kind: "SELF" },
          categories: ["DEBUFF"],
          typoField: 1,
        } as never,
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);

    expect(() =>
      createConditionDefinition(
        {
          kind: "TARGET_HAS_EFFECT",
          target: { kind: "BINDING", targetBindingId: "TGT_UNKNOWN" },
          categories: ["DEBUFF"],
        },
        "condition",
        new Set(["TGT_BASE"]),
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-050 (R-PS-01): maps DAMAGE_MAX_HP_RATIO (per-hit damage compared against the damaged unit's maximum HP)", () => {
    const result = createConditionDefinition(
      {
        kind: "DAMAGE_MAX_HP_RATIO",
        field: "hitPointDamage",
        op: "GTE",
        value: 0.15,
      },
      "condition",
      undefined,
    );

    expect(result).toEqual({
      kind: "DAMAGE_MAX_HP_RATIO",
      field: "hitPointDamage",
      op: "GTE",
      value: 0.15,
    });
  });

  it("UT-CAT-COND-051 (R-PS-01, NEGATIVE): rejects DAMAGE_MAX_HP_RATIO without a field, with an unknown op, or with a non-number value", () => {
    expect(() =>
      createConditionDefinition(
        { kind: "DAMAGE_MAX_HP_RATIO", op: "GTE", value: 0.15 },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
    expect(() =>
      createConditionDefinition(
        { kind: "DAMAGE_MAX_HP_RATIO", field: "hitPointDamage", op: "ALMOST", value: 0.15 },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
    expect(() =>
      createConditionDefinition(
        {
          kind: "DAMAGE_MAX_HP_RATIO",
          field: "hitPointDamage",
          op: "GTE",
          value: "0.15",
        },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });
});

/**
 * Issue #649: `TARGET_HAS_EFFECT`（存在判定）の個数版。同じ`categories`/
 * `continuousDamageKinds`/`statKinds`/`effectActionDefinitionIds`/`grantedBy`の
 * narrowing規約に、`TARGET_SET_COUNT`と同じ`op`/`value`（非負整数）を組み合わせる。
 */
describe("createConditionDefinition (TARGET_EFFECT_COUNT)", () => {
  it("UT-CAT-COND-052 (Issue #649): maps a bare category+op/value query, defaulting every narrowing filter to absent", () => {
    const result = createConditionDefinition(
      {
        kind: "TARGET_EFFECT_COUNT",
        target: { kind: "SELF" },
        categories: ["BUFF"],
        op: "GTE",
        value: 2,
      },
      "condition",
      undefined,
    );

    expect(result).toEqual({
      kind: "TARGET_EFFECT_COUNT",
      target: { kind: "SELF" },
      categories: ["BUFF"],
      op: "GTE",
      value: 2,
    });
  });

  it("UT-CAT-COND-053 (Issue #649): maps both narrowing filters (continuousDamageKinds / statKinds)", () => {
    const result = createConditionDefinition(
      {
        kind: "TARGET_EFFECT_COUNT",
        target: { kind: "SELF" },
        categories: ["DEBUFF"],
        continuousDamageKinds: ["POISON"],
        statKinds: ["ATTACK"],
        op: "GTE",
        value: 1,
      },
      "condition",
      undefined,
    );

    expect(result).toEqual({
      kind: "TARGET_EFFECT_COUNT",
      target: { kind: "SELF" },
      categories: ["DEBUFF"],
      continuousDamageKinds: ["POISON"],
      statKinds: ["ATTACK"],
      op: "GTE",
      value: 1,
    });
  });

  it("UT-CAT-COND-054 (Issue #649): maps effectActionDefinitionIds and grantedBy: SELF", () => {
    const result = createConditionDefinition(
      {
        kind: "TARGET_EFFECT_COUNT",
        target: { kind: "TRIGGER_TARGET" },
        categories: ["DEBUFF"],
        effectActionDefinitionIds: ["ACT_LINK_A", "ACT_LINK_B"],
        grantedBy: "SELF",
        op: "GTE",
        value: 1,
      },
      "condition",
      undefined,
    );

    expect(result).toEqual({
      kind: "TARGET_EFFECT_COUNT",
      target: { kind: "TRIGGER_TARGET" },
      categories: ["DEBUFF"],
      effectActionDefinitionIds: ["ACT_LINK_A", "ACT_LINK_B"],
      grantedBy: "SELF",
      op: "GTE",
      value: 1,
    });
  });

  it("UT-CAT-COND-055 (Issue #649): rejects an empty categories array (a query that can never match)", () => {
    expect(() =>
      createConditionDefinition(
        {
          kind: "TARGET_EFFECT_COUNT",
          target: { kind: "SELF" },
          categories: [],
          op: "GTE",
          value: 1,
        },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-056 (Issue #649): rejects MARKER and SPECIFIC_EFFECT categories, which TARGET_HAS_MARKER and a definition-id match own instead", () => {
    for (const category of ["MARKER", "SPECIFIC_EFFECT"]) {
      expect(() =>
        createConditionDefinition(
          {
            kind: "TARGET_EFFECT_COUNT",
            target: { kind: "SELF" },
            categories: [category],
            op: "GTE",
            value: 1,
          },
          "condition",
          undefined,
        ),
      ).toThrow(DomainValidationError);
    }
  });

  it("UT-CAT-COND-057 (Issue #649): rejects a narrowing filter that its categories can never reach", () => {
    for (const narrowing of [{ continuousDamageKinds: ["POISON"] }, { statKinds: ["ATTACK"] }]) {
      expect(() =>
        createConditionDefinition(
          {
            kind: "TARGET_EFFECT_COUNT",
            target: { kind: "SELF" },
            categories: ["SHIELD"],
            op: "GTE",
            value: 1,
            ...narrowing,
          },
          "condition",
          undefined,
        ),
      ).toThrow(DomainValidationError);
    }
  });

  it("UT-CAT-COND-058 (Issue #649): rejects a negative or non-integer value, mirroring TARGET_SET_COUNT's count semantics", () => {
    expect(() =>
      createConditionDefinition(
        {
          kind: "TARGET_EFFECT_COUNT",
          target: { kind: "SELF" },
          categories: ["BUFF"],
          op: "GTE",
          value: -1,
        },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
    expect(() =>
      createConditionDefinition(
        {
          kind: "TARGET_EFFECT_COUNT",
          target: { kind: "SELF" },
          categories: ["BUFF"],
          op: "GTE",
          value: 1.5,
        },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-059 (Issue #649): rejects a typo'd sibling key and a BINDING target outside the declared scope", () => {
    expect(() =>
      createConditionDefinition(
        {
          kind: "TARGET_EFFECT_COUNT",
          target: { kind: "SELF" },
          categories: ["BUFF"],
          op: "GTE",
          value: 1,
          typoField: 1,
        } as never,
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);

    expect(() =>
      createConditionDefinition(
        {
          kind: "TARGET_EFFECT_COUNT",
          target: { kind: "BINDING", targetBindingId: "TGT_UNKNOWN" },
          categories: ["BUFF"],
          op: "GTE",
          value: 1,
        },
        "condition",
        new Set(["TGT_BASE"]),
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-060 (Issue #649, review fix): rejects IN/CONTAINS on TARGET_EFFECT_COUNT.op — compareWithOperator needs an array on the side value never provides, so both would silently never match", () => {
    for (const op of ["IN", "CONTAINS"]) {
      expect(() =>
        createConditionDefinition(
          {
            kind: "TARGET_EFFECT_COUNT",
            target: { kind: "SELF" },
            categories: ["BUFF"],
            op,
            value: 1,
          },
          "condition",
          undefined,
        ),
      ).toThrow(DomainValidationError);
    }
  });

  it("UT-CAT-COND-062 (Issue #650レビュー): maps dispellable: true/false, and rejects a non-boolean value (production example: SKL_YURIA_JOKER_PS2's removable-buff guard)", () => {
    for (const dispellable of [true, false]) {
      const result = createConditionDefinition(
        {
          kind: "TARGET_EFFECT_COUNT",
          target: { kind: "SELF" },
          categories: ["BUFF"],
          dispellable,
          op: "GTE",
          value: 2,
        },
        "condition",
        undefined,
      );
      expect(result).toEqual({
        kind: "TARGET_EFFECT_COUNT",
        target: { kind: "SELF" },
        categories: ["BUFF"],
        dispellable,
        op: "GTE",
        value: 2,
      });
    }

    expect(() =>
      createConditionDefinition(
        {
          kind: "TARGET_EFFECT_COUNT",
          target: { kind: "SELF" },
          categories: ["BUFF"],
          dispellable: "true",
          op: "GTE",
          value: 2,
        } as never,
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-065: maps TARGET_HAS_MARKER with markerIds and a countCondition over their total", () => {
    const result = createConditionDefinition(
      {
        kind: "TARGET_HAS_MARKER",
        target: { kind: "SELF" },
        markerIds: ["MARKER_SCAR", "MARKER_SCAR_TEMP"],
        countCondition: { op: "GTE", value: 4 },
      },
      "condition",
      undefined,
    );
    expect(result).toEqual({
      kind: "TARGET_HAS_MARKER",
      target: { kind: "SELF" },
      markerIds: ["MARKER_SCAR", "MARKER_SCAR_TEMP"],
      countCondition: { op: "GTE", value: 4 },
    });
  });

  it("UT-CAT-COND-066: rejects TARGET_HAS_MARKER declaring both markerId and markerIds", () => {
    expect(() =>
      createConditionDefinition(
        {
          kind: "TARGET_HAS_MARKER",
          target: { kind: "SELF" },
          markerId: "MARKER_SCAR",
          markerIds: ["MARKER_SCAR_TEMP"],
        },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-067 [R-PS-01]: maps HP_RATIO_CROSSED with a threshold and the DOWN direction", () => {
    expect(
      createConditionDefinition(
        { kind: "HP_RATIO_CROSSED", threshold: 0.5, direction: "DOWN" },
        "condition",
        undefined,
      ),
    ).toEqual({ kind: "HP_RATIO_CROSSED", threshold: 0.5, direction: "DOWN" });
  });

  it("UT-CAT-COND-068 [R-PS-01]: rejects HP_RATIO_CROSSED with a threshold outside 0..1 or a non-numeric threshold", () => {
    for (const threshold of [-0.1, 1.1, "0.5"]) {
      expect(() =>
        createConditionDefinition(
          { kind: "HP_RATIO_CROSSED", threshold, direction: "DOWN" } as never,
          "condition",
          undefined,
        ),
      ).toThrow(DomainValidationError);
    }
  });

  it("UT-CAT-COND-069 [R-PS-01]: rejects HP_RATIO_CROSSED with an unsupported or missing direction", () => {
    for (const input of [
      { kind: "HP_RATIO_CROSSED", threshold: 0.5, direction: "UP" },
      { kind: "HP_RATIO_CROSSED", threshold: 0.5 },
    ]) {
      expect(() => createConditionDefinition(input as never, "condition", undefined)).toThrow(
        DomainValidationError,
      );
    }
  });

  it("UT-CAT-COND-070 [R-ATR-05]: maps ATTRIBUTE_ADVANTAGE with a target reference", () => {
    expect(
      createConditionDefinition(
        { kind: "ATTRIBUTE_ADVANTAGE", target: { kind: "TRIGGER_SOURCE" } },
        "condition",
        undefined,
      ),
    ).toEqual({ kind: "ATTRIBUTE_ADVANTAGE", target: { kind: "TRIGGER_SOURCE" } });
  });

  it("UT-CAT-COND-071 [R-ATR-05]: rejects ATTRIBUTE_ADVANTAGE without a target or with an unknown key", () => {
    expect(() =>
      createConditionDefinition({ kind: "ATTRIBUTE_ADVANTAGE" }, "condition", undefined),
    ).toThrow(DomainValidationError);
    expect(() =>
      createConditionDefinition(
        { kind: "ATTRIBUTE_ADVANTAGE", target: { kind: "SELF" }, field: "ATTRIBUTE" },
        "condition",
        undefined,
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-COND-072 [R-PS-09]: maps SELECTED_TARGET_STATE with a SELECT selector and a TARGET_STATE field comparison", () => {
    expect(
      createConditionDefinition(
        {
          kind: "SELECTED_TARGET_STATE",
          selector: { kind: "SELECT", side: "ENEMY", count: 1, order: ["FARTHEST"] },
          field: "ATTRIBUTE",
          op: "EQ",
          value: "CUTE",
        },
        "condition",
        undefined,
      ),
    ).toEqual({
      kind: "SELECTED_TARGET_STATE",
      selector: {
        kind: "SELECT",
        side: "ENEMY",
        count: 1,
        filters: [],
        order: ["FARTHEST"],
        includeDefeated: false,
      },
      field: "ATTRIBUTE",
      op: "EQ",
      value: "CUTE",
    });
  });

  it("UT-CAT-COND-076 [R-TGT-11, R-PS-09]: rejects SELECTED_TARGET_STATE whose selector (or its fallback) draws with RANDOM — the PS activation check resolves without drawing, so it would judge a unit the PS does not hit", () => {
    const random = { kind: "SELECT", side: "ENEMY", count: 1, order: ["RANDOM"] } as const;
    for (const selector of [
      random,
      {
        kind: "SELECT",
        side: "ENEMY",
        count: 1,
        filters: [{ kind: "POSITION_ROW", row: "BACK" }],
        fallback: random,
      },
    ]) {
      expect(() =>
        createConditionDefinition(
          { kind: "SELECTED_TARGET_STATE", selector, field: "ATTRIBUTE", op: "EQ", value: "CUTE" },
          "condition",
          undefined,
        ),
      ).toThrow(/RANDOM/);
    }
  });

  it("UT-CAT-COND-073 [R-PS-09]: rejects SELECTED_TARGET_STATE whose selector is not SELECT, references a TargetBinding, or whose value type does not match the field", () => {
    const base = {
      kind: "SELECTED_TARGET_STATE",
      selector: { kind: "SELECT", side: "ENEMY", count: 1, order: ["FARTHEST"] },
      field: "ATTRIBUTE",
      op: "EQ",
      value: "CUTE",
    } as const;
    for (const input of [
      {
        ...base,
        selector: {
          kind: "BINDING_DERIVED",
          side: "ENEMY",
          base: { kind: "SELF" },
          area: { kind: "SAME_ROW_AS_BASE", includeBase: true },
        },
      },
      {
        ...base,
        selector: {
          kind: "SELECT",
          side: "ENEMY",
          count: 1,
          filters: [
            {
              kind: "EXCLUDE_RESOLVED_UNIT",
              reference: { kind: "BINDING", targetBindingId: "TGT" },
            },
          ],
        },
      },
      { ...base, value: 1 },
      { ...base, field: "UNKNOWN" },
    ]) {
      expect(() => createConditionDefinition(input, "condition", new Set(["TGT"]))).toThrow(
        DomainValidationError,
      );
    }
  });
});

describe("TRIGGER_SKILL_USE_DAMAGE (R-SKL-08)", () => {
  it("UT-CAT-COND-074 [R-SKL-08]: maps field DEALT/RECEIVED with a numeric comparison", () => {
    expect(
      createConditionDefinition(
        { kind: "TRIGGER_SKILL_USE_DAMAGE", field: "DEALT", op: "LTE", value: 10 },
        "condition",
        undefined,
      ),
    ).toEqual({ kind: "TRIGGER_SKILL_USE_DAMAGE", field: "DEALT", op: "LTE", value: 10 });
  });

  it("UT-CAT-COND-075 [R-SKL-08]: rejects an unknown field, a non-numeric value, and unknown keys", () => {
    for (const input of [
      { kind: "TRIGGER_SKILL_USE_DAMAGE", field: "HEALED", op: "LTE", value: 10 },
      { kind: "TRIGGER_SKILL_USE_DAMAGE", field: "DEALT", op: "LTE", value: "10" },
      {
        kind: "TRIGGER_SKILL_USE_DAMAGE",
        field: "DEALT",
        op: "LTE",
        value: 10,
        target: { kind: "SELF" },
      },
    ]) {
      expect(() => createConditionDefinition(input as never, "condition", undefined)).toThrow(
        DomainValidationError,
      );
    }
  });
});

describe("TARGET_STATE field SIDE (R-SKL-06)", () => {
  const side = (value: unknown) =>
    createConditionDefinition(
      { kind: "TARGET_STATE", target: { kind: "SELF" }, field: "SIDE", op: "EQ", value } as never,
      "condition",
      undefined,
    );

  it("UT-CAT-COND-081 [R-SKL-06]: accepts ALLY and ENEMY as the side of the target", () => {
    expect(side("ALLY")).toMatchObject({ field: "SIDE", value: "ALLY" });
    expect(side("ENEMY")).toMatchObject({ field: "SIDE", value: "ENEMY" });
  });

  it("UT-CAT-COND-082 [R-SKL-06]: rejects a value that no unit can have as its side", () => {
    expect(() => side("ALL")).toThrow(DomainValidationError);
    expect(() => side(true)).toThrow(DomainValidationError);
  });
});

describe("SELECTED_TARGET_STATE without the trigger context (R-PS-09)", () => {
  it("UT-CAT-COND-083 [R-TGT-13, R-PS-09]: rejects a selector (or its fallback) ordered by the target of the trigger", () => {
    const ordered = {
      kind: "SELECT",
      side: "ENEMY",
      count: 1,
      order: ["TRIGGER_TARGET_FIRST"],
    } as const;
    for (const selector of [
      ordered,
      { kind: "SELECT", side: "ENEMY", count: 1, fallback: ordered },
    ]) {
      expect(() =>
        createConditionDefinition(
          { kind: "SELECTED_TARGET_STATE", selector, field: "ATTRIBUTE", op: "EQ", value: "CUTE" },
          "condition",
          undefined,
        ),
      ).toThrow(/TRIGGER_TARGET_FIRST/);
    }
  });
});
