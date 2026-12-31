import { describe, expect, it } from "vitest";
import { createMemoryDefinition, type MemoryActivationLimitInput } from "./memory-definition.js";
import { DomainValidationError } from "../../shared/errors.js";

describe("MemoryDefinition", () => {
  it("UT-CAT-MEM-001: maps the doc's triggeredEffects example (BattleStarted fixed-attack Memory)", () => {
    const result = createMemoryDefinition({
      memoryDefinitionId: "MEM_001",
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
                actions: [{ effectActionDefinitionId: "ACT_MEMORY_ATTACK_FIXED_250" }],
              },
            ],
          },
        },
      ],
      metadata: { displayName: "Colorful Bouquet" },
    });
    expect(result.memoryDefinitionId).toBe("MEM_001");
    expect(result.triggeredEffects).toHaveLength(1);
  });

  it("UT-CAT-MEM-003: rejects a Memory with no triggeredEffects", () => {
    expect(() =>
      createMemoryDefinition({
        memoryDefinitionId: "MEM_003",
        metadata: { displayName: "Empty" },
      }),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-MEM-006: rejects a non-array triggeredEffects", () => {
    expect(() =>
      createMemoryDefinition({
        memoryDefinitionId: "MEM_006",
        triggeredEffects: "not-an-array" as unknown as never[],
        metadata: { displayName: "Invalid" },
      }),
    ).toThrow(DomainValidationError);
  });

  it("UT-CAT-MEM-008: rejects a typo'd sibling key inside a triggeredEffect", () => {
    expect(() =>
      createMemoryDefinition({
        memoryDefinitionId: "MEM_008",
        triggeredEffects: [
          {
            trigger: {
              eventType: "BattleStarted",
              category: "FACT",
              sourceSelector: "ANY",
              targetSelector: "ANY",
            },
            effectSequence: {
              targetBindings: [],
              steps: [
                {
                  kind: "ACTION",
                  target: { kind: "SELF" },
                  actions: [{ effectActionDefinitionId: "ACT_1" }],
                },
              ],
            },
            typoField: "oops",
          } as never,
        ],
        metadata: { displayName: "Invalid" },
      }),
    ).toThrow(DomainValidationError);
  });

  describe("activationLimit (R-MEM-06)", () => {
    const memoryWith = (...limits: readonly unknown[]) =>
      createMemoryDefinition({
        memoryDefinitionId: "MEM_LIMIT",
        triggeredEffects: limits.map((activationLimit) => ({
          trigger: {
            eventType: "UnitAttacked",
            category: "FACT",
            sourceSelector: "ANY",
            targetSelector: "ANY",
          },
          ...(activationLimit !== undefined
            ? { activationLimit: activationLimit as MemoryActivationLimitInput }
            : {}),
          effectSequence: {
            targetBindings: [],
            steps: [
              {
                kind: "ACTION",
                target: { kind: "TRIGGER_SOURCE" },
                actions: [{ effectActionDefinitionId: "ACT_1" }],
              },
            ],
          },
        })),
        metadata: { displayName: "Limited" },
      });

    it("UT-CAT-MEM-009 [R-MEM-06]: keeps the declared limits, defaults oncePerTriggerSkillUse to false, and leaves an effect without a limit untouched", () => {
      const { triggeredEffects } = memoryWith(
        { maxPerBattle: 3, oncePerTriggerSkillUse: true },
        { maxPerBattle: 1, sharedGroupId: "ONCE" },
        { maxPerBattle: 1, sharedGroupId: "ONCE" },
        undefined,
      );
      expect(triggeredEffects.map(({ activationLimit }) => activationLimit)).toEqual([
        { maxPerBattle: 3, oncePerTriggerSkillUse: true },
        { maxPerBattle: 1, oncePerTriggerSkillUse: false, sharedGroupId: "ONCE" },
        { maxPerBattle: 1, oncePerTriggerSkillUse: false, sharedGroupId: "ONCE" },
        undefined,
      ]);
      expect(triggeredEffects[3]).not.toHaveProperty("activationLimit");
    });

    it.each([
      { reason: "no limit at all", limits: [{}] },
      { reason: "only a disabled limit", limits: [{ oncePerTriggerSkillUse: false }] },
      { reason: "a zero count", limits: [{ maxPerBattle: 0 }] },
      { reason: "a fractional count", limits: [{ maxPerBattle: 1.5 }] },
      { reason: "a non-boolean flag", limits: [{ oncePerTriggerSkillUse: "yes" }] },
      { reason: "an empty group", limits: [{ maxPerBattle: 1, sharedGroupId: "" }] },
      { reason: "an unknown key", limits: [{ maxPerBattle: 1, perTurn: 1 }] },
      {
        reason: "different counts in one group",
        limits: [
          { maxPerBattle: 1, sharedGroupId: "G" },
          { maxPerBattle: 2, sharedGroupId: "G" },
        ],
      },
      { reason: "a group with one member", limits: [{ maxPerBattle: 1, sharedGroupId: "G" }] },
    ])("UT-CAT-MEM-010 [R-MEM-06]: rejects $reason", ({ limits }) => {
      expect(() => memoryWith(...limits)).toThrow(DomainValidationError);
    });
  });

  it("UT-CAT-MEM-011: carries the acquisition label, and omits it when the definition has none", () => {
    const acquisition = {
      releasedOn: "2025-12-23",
      kind: "STANDARD",
      paid: false,
      requiredAffection: { unitDefinitionId: "UNIT_LYDIA_GENIUS", level: 10 },
    };
    const input = {
      memoryDefinitionId: "MEM_011",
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
                actions: [{ effectActionDefinitionId: "ACT_MEMORY_ATTACK_FIXED_250" }],
              },
            ],
          },
        },
      ],
      metadata: { displayName: "『こい』" },
    } as const;
    const labelled = createMemoryDefinition({
      ...input,
      metadata: { ...input.metadata, acquisition },
    });
    expect(labelled.metadata.acquisition).toEqual(acquisition);
    expect(createMemoryDefinition(input).metadata).not.toHaveProperty("acquisition");
  });
});
