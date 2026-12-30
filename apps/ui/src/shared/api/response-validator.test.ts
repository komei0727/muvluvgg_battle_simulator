import { describe, expect, it } from "vitest";
import {
  validateCatalogResponse,
  validateFormationStatPreviewResponse,
} from "./response-validator.js";

function validUnit(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    unitDefinitionId: "UNIT_A",
    displayName: "Unit A",
    characterName: "Character A",
    attribute: "FIRE",
    unitType: "ATTACKER",
    role: "DPS",
    positionAptitudes: ["FRONT"],
    ...overrides,
  };
}

function validMemory(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    memoryDefinitionId: "MEMORY_A",
    displayName: "Memory A",
    ...overrides,
  };
}

function validResponse(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    schemaVersion: 1,
    catalogRevision: "rev-1",
    units: [validUnit()],
    memories: [validMemory()],
    ...overrides,
  };
}

describe("validateCatalogResponse", () => {
  // UI-UT-CAT-000
  it("accepts a well-formed response", () => {
    const result = validateCatalogResponse(validResponse());

    expect(result).toEqual({ ok: true, response: validResponse() });
  });

  it("rejects a non-object body", () => {
    const result = validateCatalogResponse(null);

    expect(result.ok).toBe(false);
  });

  // UI-UT-CAT-010 (Issue #423): ギア効果表は加算的に追加された任意項目.
  it("carries a well-formed gearEffects table through", () => {
    const gearEffects = [
      {
        stat: "MAXIMUM_HP",
        application: "RATIO",
        values: [{ tier: "III", grade: "S", percentagePoints: 3.33 }],
      },
    ];

    const result = validateCatalogResponse(validResponse({ gearEffects }));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.response.gearEffects).toEqual(gearEffects);
  });

  it("accepts a response from an older API that does not publish gearEffects at all", () => {
    const result = validateCatalogResponse(validResponse());

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.response.gearEffects).toBeUndefined();
  });

  it("rejects a malformed gearEffects entry rather than showing a half-read table", () => {
    for (const gearEffects of [
      {},
      [{ stat: "MAXIMUM_HP", application: "RATIO" }],
      [{ stat: "", application: "RATIO", values: [] }],
      [
        {
          stat: "MAXIMUM_HP",
          application: "RATIO",
          values: [{ tier: "III", grade: "S", percentagePoints: "3.33" }],
        },
      ],
    ]) {
      expect(validateCatalogResponse(validResponse({ gearEffects })).ok).toBe(false);
    }
  });

  // UI-UT-CAT-013 (Issue #812): スキル・効果の表示用要約は加算的に追加された任意項目.
  it("carries well-formed skill and effect summaries through", () => {
    const skills = [
      {
        skillDefinitionId: "SKL_A_PS1",
        displayName: "スキルA",
        skillType: "PS",
        ownerUnitDefinitionId: "UNIT_A",
        slotLabel: "PS1",
      },
      { skillDefinitionId: "SKL_ORPHAN", displayName: "孤立", skillType: "AS" },
    ];
    const effects = [
      {
        effectActionDefinitionId: "ACT_A",
        kind: "APPLY_STAT_MOD",
        stat: "ATTACK",
        valueType: "RATIO",
        constantMagnitude: 0.05,
      },
      { effectActionDefinitionId: "ACT_B", kind: "DAMAGE" },
    ];

    const result = validateCatalogResponse(validResponse({ skills, effects }));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.response.skills).toEqual(skills);
    expect(result.response.effects).toEqual(effects);
  });

  it("accepts a response from an older API that does not publish skill or effect summaries", () => {
    const result = validateCatalogResponse(validResponse());

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.response.skills).toBeUndefined();
    expect(result.response.effects).toBeUndefined();
  });

  it("rejects malformed skill or effect summaries rather than labelling with half-read entries", () => {
    for (const overrides of [
      { skills: {} },
      { skills: [{ skillDefinitionId: "SKL_A", displayName: "A" }] },
      { skills: [{ skillDefinitionId: "SKL_A", displayName: "A", skillType: "AS", slotLabel: 1 }] },
      { effects: {} },
      { effects: [{ effectActionDefinitionId: "", kind: "DAMAGE" }] },
      { effects: [{ effectActionDefinitionId: "ACT_A", kind: "APPLY_STAT_MOD", stat: 3 }] },
      {
        effects: [
          { effectActionDefinitionId: "ACT_A", kind: "APPLY_STAT_MOD", constantMagnitude: "0.1" },
        ],
      },
    ]) {
      expect(validateCatalogResponse(validResponse(overrides)).ok).toBe(false);
    }
  });

  // R-TEX-11 #1 #4: category/exerciseActiveは加算的に追加された任意項目.
  it("carries category and exerciseActive through", () => {
    const units = [validUnit({ category: "EXERCISE_ENEMY", exerciseActive: false })];

    const result = validateCatalogResponse(validResponse({ units }));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.response.units[0]?.category).toBe("EXERCISE_ENEMY");
    expect(result.response.units[0]?.exerciseActive).toBe(false);
  });

  it("accepts a response from an older API that does not publish category at all", () => {
    const result = validateCatalogResponse(validResponse());

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.response.units[0]?.category).toBeUndefined();
  });

  it("rejects a malformed category or exerciseActive rather than guessing the pool", () => {
    for (const overrides of [
      { category: "" },
      { category: 42 },
      { exerciseActive: "true" },
      { exerciseActive: null },
    ]) {
      expect(validateCatalogResponse(validResponse({ units: [validUnit(overrides)] })).ok).toBe(
        false,
      );
    }
  });

  it("UI-UT-CAT-014: 一覧応答のsubAttributeは不在を許し、届いた場合は形が壊れていれば契約違反とする（R-ATR-03）", () => {
    const withSub = validateCatalogResponse(
      validResponse({ units: [validUnit({ subAttribute: "AGGRESSIVE" })] }),
    );
    expect(withSub.ok && withSub.response.units[0]?.subAttribute).toBe("AGGRESSIVE");
    expect(validateCatalogResponse(validResponse()).ok).toBe(true);
    for (const subAttribute of ["", 42, null]) {
      expect(
        validateCatalogResponse(validResponse({ units: [validUnit({ subAttribute })] })).ok,
      ).toBe(false);
    }
  });

  // UI-API-060: 固定編成を公開しない旧APIの応答も受理する。
  it("carries combinedExerciseEncounters through and accepts a response without them", () => {
    const encounter = {
      encounterId: "ENC_1",
      displayName: "固定編成",
      active: true,
      units: [{ unitDefinitionId: "UNIT_BOSS", position: { column: 1, row: "FRONT" }, boss: true }],
    };

    const withEncounters = validateCatalogResponse(
      validResponse({ combinedExerciseEncounters: [encounter] }),
    );
    const without = validateCatalogResponse(validResponse());

    expect(withEncounters.ok && withEncounters.response.combinedExerciseEncounters).toEqual([
      encounter,
    ]);
    expect(without.ok && "combinedExerciseEncounters" in without.response).toBe(false);
  });

  it("rejects malformed combinedExerciseEncounters rather than dropping entries", () => {
    const unit = {
      unitDefinitionId: "UNIT_BOSS",
      position: { column: 1, row: "FRONT" },
      boss: true,
    };
    const encounter = {
      encounterId: "ENC_1",
      displayName: "固定編成",
      active: true,
      units: [unit],
    };
    for (const combinedExerciseEncounters of [
      null,
      {},
      [{ ...encounter, encounterId: "" }],
      [{ ...encounter, displayName: undefined }],
      [{ ...encounter, active: "true" }],
      [{ ...encounter, units: [] }],
      [{ ...encounter, units: [{ ...unit, boss: undefined }] }],
      [{ ...encounter, units: [{ ...unit, position: { column: 3, row: "FRONT" } }] }],
      [{ ...encounter, units: [{ ...unit, position: { column: 0, row: "MIDDLE" } }] }],
      [encounter, encounter],
    ]) {
      expect(validateCatalogResponse(validResponse({ combinedExerciseEncounters })).ok).toBe(false);
    }
  });

  it("rejects schemaVersion other than 1", () => {
    const result = validateCatalogResponse(validResponse({ schemaVersion: 2 }));

    expect(result.ok).toBe(false);
  });

  it("rejects an empty catalogRevision", () => {
    const result = validateCatalogResponse(validResponse({ catalogRevision: "" }));

    expect(result.ok).toBe(false);
  });

  it("rejects a non-string catalogRevision", () => {
    const result = validateCatalogResponse(validResponse({ catalogRevision: 42 }));

    expect(result.ok).toBe(false);
  });

  it("rejects units that are not an array", () => {
    const result = validateCatalogResponse(validResponse({ units: {} }));

    expect(result.ok).toBe(false);
  });

  it("rejects memories that are not an array", () => {
    const result = validateCatalogResponse(validResponse({ memories: {} }));

    expect(result.ok).toBe(false);
  });

  it("rejects a unit with an empty definition id", () => {
    const result = validateCatalogResponse(
      validResponse({ units: [validUnit({ unitDefinitionId: "" })] }),
    );

    expect(result.ok).toBe(false);
  });

  it("rejects duplicate unit definition ids", () => {
    const result = validateCatalogResponse(validResponse({ units: [validUnit(), validUnit()] }));

    expect(result.ok).toBe(false);
  });

  it("rejects duplicate memory definition ids", () => {
    const result = validateCatalogResponse(
      validResponse({ memories: [validMemory(), validMemory()] }),
    );

    expect(result.ok).toBe(false);
  });

  it("rejects a unit with an empty positionAptitudes array", () => {
    const result = validateCatalogResponse(
      validResponse({ units: [validUnit({ positionAptitudes: [] })] }),
    );

    expect(result.ok).toBe(false);
  });

  it("rejects a unit with a positionAptitudes value outside FRONT/BACK", () => {
    const result = validateCatalogResponse(
      validResponse({ units: [validUnit({ positionAptitudes: ["FRONT", "SIDE"] })] }),
    );

    expect(result.ok).toBe(false);
  });

  it("accepts a unit with both FRONT and BACK aptitudes", () => {
    const result = validateCatalogResponse(
      validResponse({ units: [validUnit({ positionAptitudes: ["FRONT", "BACK"] })] }),
    );

    expect(result.ok).toBe(true);
  });

  it("rejects a unit missing displayName", () => {
    const { displayName: _displayName, ...withoutDisplayName } = validUnit();
    const result = validateCatalogResponse(validResponse({ units: [withoutDisplayName] }));

    expect(result.ok).toBe(false);
  });

  it("reports RESPONSE_CONTRACT_MISMATCH as the error kind on failure", () => {
    const result = validateCatalogResponse(validResponse({ schemaVersion: 2 }));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe("RESPONSE_CONTRACT_MISMATCH");
    }
  });
});

// docs/ui-design/03_API・データ連携設計.md §9.1: プレビューレスポンスの検証.
describe("validateFormationStatPreviewResponse (UI-UT-API-009)", () => {
  const previewUnit = {
    side: "ALLY",
    unitDefinitionId: "UNIT_ALLY",
    formationPosition: { column: 0, row: "FRONT" },
    maximumHp: 1000.5,
    combatStats: {
      attack: 100,
      defense: 50,
      criticalRate: 12.5,
      actionSpeed: 12,
      affinityBonus: 25,
      criticalDamageBonus: 50,
    },
  };
  const previewBody = { schemaVersion: 1, catalogRevision: "rev-1", units: [previewUnit] };

  it("accepts a well-formed body and keeps unknown optional properties", () => {
    const result = validateFormationStatPreviewResponse({ ...previewBody, futureField: 1 });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.response.units[0]?.maximumHp).toBe(1000.5);
    expect(result.response.catalogRevision).toBe("rev-1");
  });

  it("rejects a unit missing a combatStats member as a contract mismatch", () => {
    const { criticalRate: _dropped, ...withoutCriticalRate } = previewUnit.combatStats;

    const result = validateFormationStatPreviewResponse({
      ...previewBody,
      units: [{ ...previewUnit, combatStats: withoutCriticalRate }],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("RESPONSE_CONTRACT_MISMATCH");
  });

  it("rejects a non-finite maximumHp, so NaN never reaches the display", () => {
    const result = validateFormationStatPreviewResponse({
      ...previewBody,
      units: [{ ...previewUnit, maximumHp: Number.NaN }],
    });

    expect(result.ok).toBe(false);
  });

  it("rejects a body whose units is not an array", () => {
    expect(validateFormationStatPreviewResponse({ ...previewBody, units: {} }).ok).toBe(false);
  });

  const enhancedBaseStats = {
    maximumHp: 900,
    attack: 80,
    defense: 40,
    criticalRate: 10,
    actionSpeed: 12,
    affinityBonus: 25,
    criticalDamageBonus: 50,
  };

  it("UI-CT-064: keeps enhancedBaseStats on the validated unit so the display can show the pre-correction values", () => {
    const result = validateFormationStatPreviewResponse({
      ...previewBody,
      units: [{ ...previewUnit, enhancedBaseStats }],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.response.units[0]?.enhancedBaseStats).toEqual(enhancedBaseStats);
  });

  it("UI-CT-065: accepts a unit without enhancedBaseStats, so an API deployed before the field still previews", () => {
    const result = validateFormationStatPreviewResponse(previewBody);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.response.units[0]?.enhancedBaseStats).toBeUndefined();
  });

  it("UI-UT-API-023: 編成ステータスのsubAffinityBonusは不在を許し、届いた場合は有限の数値でなければ契約違反とする（R-ATR-03）", () => {
    const resultOf = (subAffinityBonus: unknown) =>
      validateFormationStatPreviewResponse({
        ...previewBody,
        units: [
          {
            ...previewUnit,
            combatStats: { ...previewUnit.combatStats, subAffinityBonus },
            enhancedBaseStats: { ...enhancedBaseStats, subAffinityBonus: 15 },
          },
        ],
      });

    expect(resultOf(17.5).ok).toBe(true);
    expect(resultOf("15").ok).toBe(false);
    expect(resultOf(Number.NaN).ok).toBe(false);
  });

  it("UI-CT-066: rejects a present but malformed enhancedBaseStats instead of showing partial values", () => {
    const { defense: _dropped, ...withoutDefense } = enhancedBaseStats;

    expect(
      validateFormationStatPreviewResponse({
        ...previewBody,
        units: [{ ...previewUnit, enhancedBaseStats: withoutDefense }],
      }).ok,
    ).toBe(false);
    expect(
      validateFormationStatPreviewResponse({
        ...previewBody,
        units: [
          { ...previewUnit, enhancedBaseStats: { ...enhancedBaseStats, maximumHp: Number.NaN } },
        ],
      }).ok,
    ).toBe(false);
  });
});
