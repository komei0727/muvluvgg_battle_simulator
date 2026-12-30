import { describe, expect, it } from "vitest";
import { createEffectSequence } from "./effect-sequence.js";
import { DomainValidationError } from "../../shared/errors.js";

const baseTrigger = {
  eventType: "EffectActionCompleted",
  category: "FACT",
  sourceSelector: "SELF",
  targetSelector: "ANY",
} as const;

describe("EffectSequence", () => {
  it("UT-CAT-SEQ-001: maps a minimal single-target ACTION sequence", () => {
    const result = createEffectSequence(
      {
        targetBindings: [
          {
            targetBindingId: "TGT_PRIMARY",
            selector: {
              kind: "SELECT",
              side: "ENEMY",
              count: 1,
              order: ["NEAREST", "FRONT_ROW", "LEFT_TO_RIGHT"],
            },
          },
        ],
        steps: [
          {
            kind: "ACTION",
            target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
            actions: [{ effectActionDefinitionId: "ACT_DAMAGE_PHYSICAL_7020" }],
          },
        ],
      },
      "resolution",
    );

    expect(result.targetBindings).toHaveLength(1);
    expect(result.targetBindings[0]?.targetBindingId).toBe("TGT_PRIMARY");
    expect(result.steps).toEqual([
      {
        kind: "ACTION",
        stepCondition: { kind: "TRUE" },
        targetCondition: { kind: "TRUE" },
        target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
        actions: [{ effectActionDefinitionId: "ACT_DAMAGE_PHYSICAL_7020" }],
      },
    ]);
  });

  it("UT-CAT-SEQ-002: resolves a step target against a targetBindingId declared in the same sequence", () => {
    const result = createEffectSequence(
      {
        targetBindings: [
          { targetBindingId: "TGT_MAIN", selector: { kind: "SELECT", side: "ENEMY", count: 1 } },
        ],
        steps: [
          {
            kind: "BRANCH",
            condition: {
              kind: "TARGET_STATE",
              target: { kind: "BINDING", targetBindingId: "TGT_MAIN" },
              field: "IS_ALIVE",
              op: "EQ",
              value: true,
            },
            thenSteps: [
              {
                kind: "ACTION",
                target: { kind: "BINDING", targetBindingId: "TGT_MAIN" },
                actions: [{ effectActionDefinitionId: "ACT_DAMAGE_PHYSICAL_5300" }],
              },
            ],
            elseSteps: [],
          },
        ],
      },
      "resolution",
    );
    expect(result.steps[0]?.kind).toBe("BRANCH");
  });

  it("UT-CAT-SEQ-003: rejects a step target referencing an undeclared targetBindingId", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [
            {
              kind: "ACTION",
              target: { kind: "BINDING", targetBindingId: "TGT_GHOST" },
              actions: [{ effectActionDefinitionId: "ACT_DAMAGE_PHYSICAL_1" }],
            },
          ],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-004: rejects duplicate targetBindingId within one sequence", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [
            {
              targetBindingId: "TGT_PRIMARY",
              selector: { kind: "SELECT", side: "ENEMY", count: 1 },
            },
            {
              targetBindingId: "TGT_PRIMARY",
              selector: { kind: "SELECT", side: "ALLY", count: 1 },
            },
          ],
          steps: [
            {
              kind: "ACTION",
              target: { kind: "SELF" },
              actions: [{ effectActionDefinitionId: "ACT_HEAL_1" }],
            },
          ],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-005: rejects an empty steps array", () => {
    expect(() => createEffectSequence({ targetBindings: [], steps: [] }, "resolution")).toThrow(
      DomainValidationError,
    );
  });

  it("UT-CAT-SEQ-006: maps a REPEAT step", () => {
    const result = createEffectSequence(
      {
        targetBindings: [
          { targetBindingId: "TGT_PRIMARY", selector: { kind: "SELECT", side: "ENEMY", count: 1 } },
        ],
        steps: [
          {
            kind: "REPEAT",
            count: 5,
            steps: [
              {
                kind: "ACTION",
                target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
                actions: [{ effectActionDefinitionId: "ACT_DAMAGE_EN_2340" }],
              },
            ],
          },
        ],
      },
      "resolution",
    );
    expect(result.steps[0]).toEqual({
      kind: "REPEAT",
      count: 5,
      steps: [
        {
          kind: "ACTION",
          stepCondition: { kind: "TRUE" },
          targetCondition: { kind: "TRUE" },
          target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
          actions: [{ effectActionDefinitionId: "ACT_DAMAGE_EN_2340" }],
        },
      ],
    });
  });

  it("UT-CAT-SEQ-007: maps a RANDOM_BRANCH step with WEIGHTED_ONE mode", () => {
    const result = createEffectSequence(
      {
        targetBindings: [],
        steps: [
          {
            kind: "RANDOM_BRANCH",
            mode: "WEIGHTED_ONE",
            branches: [
              {
                weight: 10,
                label: "DAIKICHI",
                steps: [
                  {
                    kind: "ACTION",
                    target: { kind: "SELF" },
                    actions: [{ effectActionDefinitionId: "ACT_MARKER_LUCKY" }],
                  },
                ],
              },
              { weight: 90, label: "SHOKICHI", steps: [] },
            ],
          },
        ],
      },
      "resolution",
    );
    expect(result.steps[0]?.kind).toBe("RANDOM_BRANCH");
  });

  it("UT-CAT-SEQ-008: rejects a WEIGHTED_ONE branch missing weight", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [{ kind: "RANDOM_BRANCH", mode: "WEIGHTED_ONE", branches: [{ steps: [] }] }],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-009: rejects an ACTION step with an empty actions array", () => {
    expect(() =>
      createEffectSequence(
        { targetBindings: [], steps: [{ kind: "ACTION", target: { kind: "SELF" }, actions: [] }] },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-010: maps a RANDOM_BRANCH step with INDEPENDENT mode and probability", () => {
    const result = createEffectSequence(
      {
        targetBindings: [],
        steps: [
          {
            kind: "RANDOM_BRANCH",
            mode: "INDEPENDENT",
            branches: [{ probability: 0.3, steps: [] }],
          },
        ],
      },
      "resolution",
    );
    expect(result.steps[0]).toEqual({
      kind: "RANDOM_BRANCH",
      mode: "INDEPENDENT",
      branches: [{ steps: [], probability: 0.3 }],
    });
  });

  it("UT-CAT-SEQ-011: rejects an INDEPENDENT branch missing probability", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [{ kind: "RANDOM_BRANCH", mode: "INDEPENDENT", branches: [{ steps: [] }] }],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-012: rejects an INDEPENDENT branch probability outside [0, 1]", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [
            {
              kind: "RANDOM_BRANCH",
              mode: "INDEPENDENT",
              branches: [{ probability: 1.2, steps: [] }],
            },
          ],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-013: rejects a WEIGHTED_ONE branch with a negative weight", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [
            { kind: "RANDOM_BRANCH", mode: "WEIGHTED_ONE", branches: [{ weight: -1, steps: [] }] },
          ],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-014: rejects RANDOM_BRANCH missing mode", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [{ kind: "RANDOM_BRANCH", branches: [{ weight: 1, steps: [] }] }],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-015: rejects RANDOM_BRANCH with an empty branches array", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [{ kind: "RANDOM_BRANCH", mode: "WEIGHTED_ONE", branches: [] }],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-016: rejects REPEAT missing count", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [
            {
              kind: "REPEAT",
              steps: [
                {
                  kind: "ACTION",
                  target: { kind: "SELF" },
                  actions: [{ effectActionDefinitionId: "ACT_1" }],
                },
              ],
            },
          ],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-017: maps a RandomBranch with a label", () => {
    const result = createEffectSequence(
      {
        targetBindings: [],
        steps: [
          {
            kind: "RANDOM_BRANCH",
            mode: "WEIGHTED_ONE",
            branches: [{ weight: 1, label: "ONLY", steps: [] }],
          },
        ],
      },
      "resolution",
    );
    expect(result.steps[0]).toEqual({
      kind: "RANDOM_BRANCH",
      mode: "WEIGHTED_ONE",
      branches: [{ steps: [], label: "ONLY", weight: 1 }],
    });
  });

  it("UT-CAT-SEQ-018: raises DomainValidationError (not a raw TypeError) when a RANDOM_BRANCH branch omits steps", () => {
    let caught: unknown;
    try {
      createEffectSequence(
        {
          targetBindings: [],
          steps: [
            {
              kind: "RANDOM_BRANCH",
              mode: "WEIGHTED_ONE",
              branches: [{ weight: 1 } as unknown as { steps: never[] }],
            },
          ],
        },
        "resolution",
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DomainValidationError);
    expect(caught).not.toBeInstanceOf(TypeError);
  });

  it("UT-CAT-SEQ-019: rejects a RANDOM_BRANCH whose branches field is not an array", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [
            {
              kind: "RANDOM_BRANCH",
              mode: "WEIGHTED_ONE",
              branches: "not-an-array" as unknown as never[],
            },
          ],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-020: rejects an ACTION step whose actions field is not an array", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [
            {
              kind: "ACTION",
              target: { kind: "SELF" },
              actions: "not-an-array" as unknown as never[],
            },
          ],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-021: rejects a BRANCH step whose thenSteps field is not an array", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [
            {
              kind: "BRANCH",
              condition: { kind: "TRUE" },
              thenSteps: "not-an-array" as unknown as never[],
              elseSteps: [],
            },
          ],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-022: rejects a typo'd sibling key inside a step (steps[].typoStepField)", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [
            {
              kind: "ACTION",
              target: { kind: "SELF" },
              actions: [{ effectActionDefinitionId: "ACT_HEAL_1" }],
              typoStepField: "oops",
            } as never,
          ],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-023: rejects a typo'd sibling key inside a targetBinding", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [
            {
              targetBindingId: "TGT_PRIMARY",
              selector: { kind: "SELECT", side: "ENEMY", count: 1 },
              typoField: "oops",
            } as never,
          ],
          steps: [
            {
              kind: "ACTION",
              target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
              actions: [{ effectActionDefinitionId: "ACT_HEAL_1" }],
            },
          ],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-024: rejects a typo'd sibling key inside a RandomBranch", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [
            {
              kind: "RANDOM_BRANCH",
              mode: "WEIGHTED_ONE",
              branches: [{ weight: 1, steps: [], typoField: "oops" } as never],
            },
          ],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-025: rejects a stale probability on a WEIGHTED_ONE branch", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [
            {
              kind: "RANDOM_BRANCH",
              mode: "WEIGHTED_ONE",
              branches: [{ weight: 1, probability: 0.5, steps: [] }],
            },
          ],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-026: rejects a stale weight on an INDEPENDENT branch", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [
            {
              kind: "RANDOM_BRANCH",
              mode: "INDEPENDENT",
              branches: [{ weight: 1, probability: 0.5, steps: [] }],
            },
          ],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-027 [R-EFF-11] (EFF-006 Issue #212): maps counterUpdates with scope EFFECT_SEQUENCE", () => {
    const result = createEffectSequence(
      {
        targetBindings: [],
        steps: [
          {
            kind: "ACTION",
            target: { kind: "SELF" },
            actions: [{ effectActionDefinitionId: "ACT_DAMAGE_PHYSICAL_7020" }],
          },
        ],
        counterUpdates: [
          {
            kind: "INCREMENT",
            counter: "RUNTIME_COUNTER_SEQ_HITS",
            scope: "EFFECT_SEQUENCE",
            trigger: baseTrigger,
            amount: 1,
          },
        ],
      },
      "resolution",
    );

    expect(result.counterUpdates).toEqual([
      {
        kind: "INCREMENT",
        counter: "RUNTIME_COUNTER_SEQ_HITS",
        scope: "EFFECT_SEQUENCE",
        trigger: { ...baseTrigger, condition: { kind: "TRUE" } },
        amount: 1,
      },
    ]);
  });

  it("UT-CAT-SEQ-028 [R-EFF-11] (EFF-006 Issue #212): omits counterUpdates when not declared", () => {
    const result = createEffectSequence(
      {
        targetBindings: [],
        steps: [
          {
            kind: "ACTION",
            target: { kind: "SELF" },
            actions: [{ effectActionDefinitionId: "ACT_DAMAGE_PHYSICAL_7020" }],
          },
        ],
      },
      "resolution",
    );

    expect(result).not.toHaveProperty("counterUpdates");
  });

  it("UT-CAT-SEQ-029 [R-EFF-11] (EFF-006 Issue #212): rejects counterUpdates with a scope other than EFFECT_SEQUENCE", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [
            {
              kind: "ACTION",
              target: { kind: "SELF" },
              actions: [{ effectActionDefinitionId: "ACT_DAMAGE_PHYSICAL_7020" }],
            },
          ],
          counterUpdates: [
            {
              kind: "INCREMENT",
              counter: "RUNTIME_COUNTER_SEQ_HITS",
              scope: "SKILL_RUNTIME",
              trigger: baseTrigger,
              amount: 1,
            },
          ],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-031: rejects counterUpdates that declares resetScope: RESOLUTION_SCOPE, since EffectSequence counters always discard at resolution end regardless of resetScope", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [
            {
              kind: "ACTION",
              target: { kind: "SELF" },
              actions: [{ effectActionDefinitionId: "ACT_DAMAGE_PHYSICAL_7020" }],
            },
          ],
          counterUpdates: [
            {
              kind: "INCREMENT",
              counter: "RUNTIME_COUNTER_SEQ_HITS",
              scope: "EFFECT_SEQUENCE",
              trigger: baseTrigger,
              amount: 1,
              resetScope: "RESOLUTION_SCOPE",
            },
          ],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-030 [R-EFF-11] (EFF-006 Issue #212): rejects a non-array counterUpdates", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [
            {
              kind: "ACTION",
              target: { kind: "SELF" },
              actions: [{ effectActionDefinitionId: "ACT_DAMAGE_PHYSICAL_7020" }],
            },
          ],
          counterUpdates: "not-an-array" as unknown as never[],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-032: rejects a WEIGHTED_ONE RANDOM_BRANCH where every branch has weight: 0 (selectWeightedBranch would have no branch to choose)", () => {
    expect(() =>
      createEffectSequence(
        {
          targetBindings: [],
          steps: [
            {
              kind: "RANDOM_BRANCH",
              mode: "WEIGHTED_ONE",
              branches: [
                { weight: 0, steps: [] },
                { weight: 0, steps: [] },
              ],
            },
          ],
        },
        "resolution",
      ),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-SEQ-033: accepts a WEIGHTED_ONE RANDOM_BRANCH where only one of several branches has weight > 0", () => {
    const result = createEffectSequence(
      {
        targetBindings: [],
        steps: [
          {
            kind: "RANDOM_BRANCH",
            mode: "WEIGHTED_ONE",
            branches: [
              { weight: 0, steps: [], label: "unreachable" },
              { weight: 1, steps: [], label: "only" },
            ],
          },
        ],
      },
      "resolution",
    );

    expect(result.steps).toEqual([
      {
        kind: "RANDOM_BRANCH",
        mode: "WEIGHTED_ONE",
        branches: [
          { weight: 0, steps: [], label: "unreachable" },
          { weight: 1, steps: [], label: "only" },
        ],
      },
    ]);
  });

  describe("ACTION step stepCondition/targetCondition scope separation (Issue #230 RES-004-CONDITION-SCOPE)", () => {
    const targetBindings = [
      {
        targetBindingId: "TGT_PRIMARY",
        selector: { kind: "SELECT" as const, side: "ENEMY" as const, count: 1 },
      },
      {
        targetBindingId: "TGT_OTHER",
        selector: { kind: "SELECT" as const, side: "ALLY" as const, count: "ALL" as const },
      },
    ];

    it("UT-CAT-SEQ-034: accepts an ACTION step that declares both a non-TRUE stepCondition (TARGET_SET_COUNT, the step-wide gate) and a non-TRUE targetCondition (own-target TARGET_STATE, the per-target filter) together — the combination Issue #227 rejected outright", () => {
      const result = createEffectSequence(
        {
          targetBindings,
          steps: [
            {
              kind: "ACTION",
              stepCondition: {
                kind: "TARGET_SET_COUNT",
                target: { kind: "BINDING", targetBindingId: "TGT_OTHER" },
                op: "GTE",
                value: 1,
              },
              targetCondition: {
                kind: "TARGET_STATE",
                target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
                field: "IS_ALIVE",
                op: "EQ",
                value: true,
              },
              target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
              actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
            },
          ],
        },
        "resolution",
      );

      const step = result.steps[0];
      if (step?.kind !== "ACTION") {
        throw new Error("expected an ACTION step");
      }
      expect(step.stepCondition.kind).toBe("TARGET_SET_COUNT");
      expect(step.targetCondition.kind).toBe("TARGET_STATE");
    });

    it("UT-CAT-SEQ-035: rejects an ACTION step's stepCondition containing TARGET_STATE — that kind belongs to targetCondition's scope only", () => {
      expect(() =>
        createEffectSequence(
          {
            targetBindings,
            steps: [
              {
                kind: "ACTION",
                stepCondition: {
                  kind: "TARGET_STATE",
                  target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
                  field: "IS_ALIVE",
                  op: "EQ",
                  value: true,
                },
                target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
                actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
              },
            ],
          },
          "resolution",
        ),
      ).toThrow(DomainValidationError);
    });

    it("UT-CAT-SEQ-036: rejects an ACTION step's stepCondition containing TARGET_HAS_MARKER, even nested inside AND/NOT", () => {
      expect(() =>
        createEffectSequence(
          {
            targetBindings,
            steps: [
              {
                kind: "ACTION",
                stepCondition: {
                  kind: "AND",
                  conditions: [
                    { kind: "TRUE" },
                    {
                      kind: "NOT",
                      condition: {
                        kind: "TARGET_HAS_MARKER",
                        target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
                        markerId: "MARKER_X",
                      },
                    },
                  ],
                },
                target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
                actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
              },
            ],
          },
          "resolution",
        ),
      ).toThrow(DomainValidationError);
    });

    it("UT-CAT-SEQ-037: rejects an ACTION step's targetCondition containing TARGET_SET_COUNT — that kind belongs to stepCondition's scope only", () => {
      expect(() =>
        createEffectSequence(
          {
            targetBindings,
            steps: [
              {
                kind: "ACTION",
                targetCondition: {
                  kind: "TARGET_SET_COUNT",
                  target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
                  op: "GTE",
                  value: 1,
                },
                target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
                actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
              },
            ],
          },
          "resolution",
        ),
      ).toThrow(DomainValidationError);
    });

    it("UT-CAT-SEQ-038: rejects an ACTION step's targetCondition whose TARGET_STATE references a TargetReference other than the step's own target (e.g. SELF while target is TGT_PRIMARY) — targetCondition only ever filters the step's own target set", () => {
      expect(() =>
        createEffectSequence(
          {
            targetBindings,
            steps: [
              {
                kind: "ACTION",
                targetCondition: {
                  kind: "TARGET_STATE",
                  target: { kind: "SELF" },
                  field: "IS_ALIVE",
                  op: "EQ",
                  value: true,
                },
                target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
                actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
              },
            ],
          },
          "resolution",
        ),
      ).toThrow(DomainValidationError);
    });

    it("UT-CAT-SEQ-044 (Issue #649): accepts an ACTION step's own-target targetCondition containing TARGET_EFFECT_COUNT, the count sibling of TARGET_HAS_EFFECT", () => {
      const result = createEffectSequence(
        {
          targetBindings,
          steps: [
            {
              kind: "ACTION",
              targetCondition: {
                kind: "TARGET_EFFECT_COUNT",
                target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
                categories: ["BUFF"],
                op: "GTE",
                value: 2,
              },
              target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
              actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
            },
          ],
        },
        "resolution",
      );

      const step = result.steps[0];
      if (step?.kind !== "ACTION") {
        throw new Error("expected an ACTION step");
      }
      expect(step.targetCondition.kind).toBe("TARGET_EFFECT_COUNT");
    });

    it("UT-CAT-SEQ-045 (Issue #649): rejects an ACTION step's stepCondition containing TARGET_EFFECT_COUNT — like TARGET_HAS_EFFECT, that kind belongs to targetCondition's scope only", () => {
      expect(() =>
        createEffectSequence(
          {
            targetBindings,
            steps: [
              {
                kind: "ACTION",
                stepCondition: {
                  kind: "TARGET_EFFECT_COUNT",
                  target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
                  categories: ["BUFF"],
                  op: "GTE",
                  value: 2,
                },
                target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
                actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
              },
            ],
          },
          "resolution",
        ),
      ).toThrow(DomainValidationError);
    });

    it("UT-CAT-SEQ-039: rejects an ACTION step still using the retired unified condition field — Issue #230 is a breaking schema migration with no dual-field compatibility shim", () => {
      expect(() =>
        createEffectSequence(
          {
            targetBindings,
            steps: [
              {
                kind: "ACTION",
                condition: { kind: "TRUE" },
                target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
                actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
              },
            ],
          },
          "resolution",
        ),
      ).toThrow(DomainValidationError);
    });

    it("UT-CAT-SEQ-040: BRANCH keeps its single, step-wide-only condition field unchanged — it has no target of its own, so no per-target scope ever applied to it", () => {
      const result = createEffectSequence(
        {
          targetBindings,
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
              thenSteps: [],
              elseSteps: [],
            },
          ],
        },
        "resolution",
      );
      expect(result.steps[0]?.kind).toBe("BRANCH");
    });
  });

  describe("targetBinding optional (Issue #494)", () => {
    const selector = { kind: "SELECT" as const, side: "ENEMY" as const, count: 1 };

    it("UT-CAT-SEQ-041 [R-TGT-10]: keeps optional off the binding entirely when the input omits it, so a binding is required by default", () => {
      const result = createEffectSequence(
        {
          targetBindings: [{ targetBindingId: "TGT_PRIMARY", selector }],
          steps: [
            {
              kind: "ACTION",
              target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
              actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
            },
          ],
        },
        "resolution",
      );

      expect(result.targetBindings[0]).not.toHaveProperty("optional");
    });

    it("UT-CAT-SEQ-042 [R-TGT-10]: carries optional: true through to the definition", () => {
      const result = createEffectSequence(
        {
          targetBindings: [{ targetBindingId: "TGT_PRIMARY", selector, optional: true }],
          steps: [
            {
              kind: "ACTION",
              target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
              actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
            },
          ],
        },
        "resolution",
      );

      expect(result.targetBindings[0]?.optional).toBe(true);
    });

    it("UT-CAT-SEQ-043 [R-TGT-10]: rejects a non-boolean optional", () => {
      expect(() =>
        createEffectSequence(
          {
            targetBindings: [
              {
                targetBindingId: "TGT_PRIMARY",
                selector,
                optional: "true" as unknown as boolean,
              },
            ],
            steps: [
              {
                kind: "ACTION",
                target: { kind: "BINDING", targetBindingId: "TGT_PRIMARY" },
                actions: [{ effectActionDefinitionId: "ACT_DAMAGE_1" }],
              },
            ],
          },
          "resolution",
        ),
      ).toThrow(DomainValidationError);
    });
  });

  describe("actions[].hitCondition (R-SKL-06 #4a)", () => {
    const hitSequence = (hitCondition: unknown) => ({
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
          actions: [
            { effectActionDefinitionId: "ACT_DAMAGE_1" },
            { effectActionDefinitionId: "ACT_DEBUFF_1", hitCondition },
          ],
        },
      ],
    });

    it("UT-CAT-SEQ-046 [R-SKL-06]: maps hitCondition.effectActionDefinitionIds onto the action reference", () => {
      const result = createEffectSequence(
        hitSequence({ effectActionDefinitionIds: ["ACT_DAMAGE_1"] }) as never,
        "resolution",
      );
      const step = result.steps[0];
      expect(step?.kind === "ACTION" ? step.actions : undefined).toEqual([
        { effectActionDefinitionId: "ACT_DAMAGE_1" },
        {
          effectActionDefinitionId: "ACT_DEBUFF_1",
          hitCondition: { effectActionDefinitionIds: ["ACT_DAMAGE_1"] },
        },
      ]);
    });

    it("UT-CAT-SEQ-047 [R-SKL-06]: rejects an empty hitCondition.effectActionDefinitionIds", () => {
      expect(() =>
        createEffectSequence(hitSequence({ effectActionDefinitionIds: [] }) as never, "resolution"),
      ).toThrow(DomainValidationError);
    });

    it("UT-CAT-SEQ-049 [R-SKL-06]: maps hitCondition.scope TRIGGER_SKILL_USE onto the action reference", () => {
      const result = createEffectSequence(
        hitSequence({ scope: "TRIGGER_SKILL_USE" }) as never,
        "resolution",
      );
      const step = result.steps[0];
      expect(step?.kind === "ACTION" ? step.actions[1] : undefined).toEqual({
        effectActionDefinitionId: "ACT_DEBUFF_1",
        hitCondition: { scope: "TRIGGER_SKILL_USE" },
      });
    });

    it("UT-CAT-SEQ-050 [R-SKL-06]: rejects a hitCondition carrying both scope and effectActionDefinitionIds, neither, or an unknown scope", () => {
      for (const hitCondition of [
        { scope: "TRIGGER_SKILL_USE", effectActionDefinitionIds: ["ACT_DAMAGE_1"] },
        {},
        { scope: "SAME_ACTION" },
      ]) {
        expect(() =>
          createEffectSequence(hitSequence(hitCondition) as never, "resolution"),
        ).toThrow(DomainValidationError);
      }
    });

    it("UT-CAT-SEQ-048 [R-SKL-06]: rejects an unknown key inside hitCondition", () => {
      expect(() =>
        createEffectSequence(
          hitSequence({ effectActionDefinitionIds: ["ACT_DAMAGE_1"], minHits: 2 }) as never,
          "resolution",
        ),
      ).toThrow(DomainValidationError);
    });
  });

  describe("targetBindings[].evaluation (SR-117)", () => {
    const lowestAlly = {
      kind: "SELECT",
      side: "ALLY",
      count: 1,
      order: ["LOWEST_HP_RATIO"],
    };
    const healSteps = (lowestTarget: unknown) => [
      {
        kind: "ACTION",
        target: { kind: "BINDING", targetBindingId: "TGT_ALL" },
        actions: [{ effectActionDefinitionId: "ACT_HEAL_ALL" }],
      },
      {
        kind: "ACTION",
        target: lowestTarget,
        actions: [{ effectActionDefinitionId: "ACT_HEAL_LOWEST" }],
      },
    ];
    const bindings = (evaluation?: string) => [
      { targetBindingId: "TGT_ALL", selector: { kind: "SELECT", side: "ALLY", count: "ALL" } },
      {
        targetBindingId: "TGT_LOWEST",
        selector: lowestAlly,
        ...(evaluation === undefined ? {} : { evaluation }),
      },
    ];

    it("UT-CAT-SEQ-051 [R-SKL-01]: accepts ON_FIRST_REFERENCE on a SELECT binding targeted by a top-level ACTION step, and rejects an unknown value", () => {
      const sequence = createEffectSequence(
        {
          targetBindings: bindings("ON_FIRST_REFERENCE"),
          steps: healSteps({ kind: "BINDING", targetBindingId: "TGT_LOWEST" }),
        } as never,
        "resolution",
      );
      expect(sequence.targetBindings[1]).toMatchObject({ evaluation: "ON_FIRST_REFERENCE" });
      expect(sequence.targetBindings[0]).not.toHaveProperty("evaluation");
      expect(() =>
        createEffectSequence(
          {
            kind: "IMMEDIATE",
            targetBindings: bindings("ON_APPLY"),
            steps: healSteps({ kind: "BINDING", targetBindingId: "TGT_LOWEST" }),
          } as never,
          "resolution",
        ),
      ).toThrow(DomainValidationError);
    });

    it("UT-CAT-SEQ-054 [R-TGT-14]: keeps ignoresAttraction only when declared true, and rejects any other value", () => {
      const steps = [
        {
          kind: "ACTION",
          target: { kind: "SELF" },
          actions: [{ effectActionDefinitionId: "ACT_TEST" }],
        },
      ];
      expect(
        createEffectSequence({ steps, ignoresAttraction: true }, "sequence").ignoresAttraction,
      ).toBe(true);
      expect(createEffectSequence({ steps }, "sequence")).not.toHaveProperty("ignoresAttraction");
      expect(() => createEffectSequence({ steps, ignoresAttraction: false }, "sequence")).toThrow(
        /ignoresAttraction/,
      );
    });

    it("UT-CAT-SEQ-053 [R-TGT-12]: rejects an ON_FIRST_REFERENCE binding that draws by side weights, because every draw comes before the first attack", () => {
      expect(() =>
        createEffectSequence(
          {
            targetBindings: [
              {
                targetBindingId: "TGT_DRAW",
                selector: {
                  kind: "SELECT",
                  side: "ALL",
                  count: 1,
                  order: ["RANDOM"],
                  sideWeights: { ally: 1, enemy: 1 },
                },
                evaluation: "ON_FIRST_REFERENCE",
              },
            ],
            steps: [
              {
                kind: "ACTION",
                target: { kind: "BINDING", targetBindingId: "TGT_DRAW" },
                actions: [{ effectActionDefinitionId: "ACT_TEST" }],
              },
            ],
          },
          "sequence",
        ),
      ).toThrow(/sideWeights/);
    });

    it("UT-CAT-SEQ-052 [R-SKL-01]: rejects an ON_FIRST_REFERENCE binding referenced from a condition, a nested step or another binding's base", () => {
      const referencedFromCondition = {
        targetBindings: bindings("ON_FIRST_REFERENCE"),
        steps: [
          ...healSteps({ kind: "BINDING", targetBindingId: "TGT_LOWEST" }),
          {
            kind: "BRANCH",
            condition: {
              kind: "TARGET_STATE",
              target: { kind: "BINDING", targetBindingId: "TGT_LOWEST" },
              field: "IS_ALIVE",
              op: "EQ",
              value: true,
            },
            thenSteps: [],
            elseSteps: [],
          },
        ],
      };
      const usedAsBase = {
        targetBindings: [
          ...bindings("ON_FIRST_REFERENCE"),
          {
            targetBindingId: "TGT_NEXT_TO_LOWEST",
            selector: {
              kind: "BINDING_DERIVED",
              base: { kind: "BINDING", targetBindingId: "TGT_LOWEST" },
              area: { kind: "SAME_ROW_AS_BASE", includeBase: false },
              side: "ALLY",
            },
          },
        ],
        steps: [
          ...healSteps({ kind: "BINDING", targetBindingId: "TGT_LOWEST" }),
          {
            kind: "ACTION",
            target: { kind: "BINDING", targetBindingId: "TGT_NEXT_TO_LOWEST" },
            actions: [{ effectActionDefinitionId: "ACT_HEAL_LOWEST" }],
          },
        ],
      };
      for (const input of [referencedFromCondition, usedAsBase]) {
        expect(() => createEffectSequence(input as never, "resolution")).toThrow(
          DomainValidationError,
        );
      }
    });
  });
});
