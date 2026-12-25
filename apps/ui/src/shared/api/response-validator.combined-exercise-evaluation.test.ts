import { describe, expect, expectTypeOf, it } from "vitest";
import type { paths } from "./generated/v1.js";
import type { CombinedExerciseEvaluationRequest } from "./api-contract.js";
import { validateCombinedExerciseEvaluationResponse } from "./response-validator.js";

type Overrides = Record<string, unknown>;

function unit(
  side: "ALLY" | "ENEMY",
  formationNumber: number,
  unitIndex: number,
  overrides: Overrides = {},
) {
  return {
    side,
    formationNumber,
    unitIndex,
    unitDefinitionId: side === "ALLY" ? "UNIT_A" : "UNIT_BOSS",
    damageDealt: 100,
    damageTaken: 0,
    healingDone: 0,
    finalHp: 100,
    maximumHp: 100,
    combatStatus: "ACTIVE",
    appearanceNumber: 1,
    ...overrides,
  };
}

function breaks(formationNumber: number, unitIndex: number, breakCount = 1) {
  return { formationNumber, unitIndex, unitDefinitionId: "UNIT_A", breakCount };
}

function stage(formationNumber: number, overrides: Overrides = {}) {
  return {
    formationNumber,
    startTurn: formationNumber,
    endTurn: formationNumber,
    endReason: "DEFEATED",
    score: 100,
    breakCount: 1,
    ...overrides,
  };
}

/** 編成1が2体、編成2が1体。 */
function run(runIndex: number, overrides: Overrides = {}) {
  return {
    runIndex,
    totalScore: 200,
    breakCount: 2,
    completionReason: "ALLY_DEFEATED",
    completedTurn: 2,
    stages: [stage(1), stage(2)],
    units: [unit("ALLY", 1, 0), unit("ALLY", 1, 1), unit("ALLY", 2, 0), unit("ENEMY", 1, 0)],
    allyUnitBreaks: [breaks(1, 0), breaks(1, 1, 0), breaks(2, 0)],
    ...overrides,
  };
}

function body(runs: readonly unknown[] = [run(0), run(1)], overrides: Overrides = {}) {
  return {
    schemaVersion: 1,
    seed: "abc123",
    seedDerivationVersion: "V1",
    catalogRevision: "rev-1",
    engineRevision: "engine-1",
    requestedRuns: runs.length + 1,
    completedRuns: runs.length,
    partial: true,
    cases: [{ caseId: "combined-exercise", runs, incompleteRunIndices: [99] }],
    ...overrides,
  };
}

function expectMismatch(value: unknown): void {
  const result = validateCombinedExerciseEvaluationResponse(value);
  expect(result.ok).toBe(false);
  expect(result.ok ? undefined : result.error.kind).toBe("RESPONSE_CONTRACT_MISMATCH");
}

// 大量試行の200を受理し、試行ごとの編成別の内訳と合計の整合まで確かめる。
describe("validateCombinedExerciseEvaluationResponse", () => {
  it("UI-UT-API-021: accepts runs whose ally slots restart from 0 in every formation", () => {
    const result = validateCombinedExerciseEvaluationResponse(body());

    expect(result.ok ? result.response.cases[0]?.runs.map((r) => r.runIndex) : []).toEqual([0, 1]);
  });

  it("accepts a formation whose score went negative", () => {
    const negative = run(0, {
      totalScore: 50,
      stages: [stage(1, { score: 100 }), stage(2, { score: -50 })],
    });
    expect(validateCombinedExerciseEvaluationResponse(body([negative])).ok).toBe(true);
  });

  it("rejects stages that do not add up to the run, or are not numbered from 1", () => {
    expectMismatch(body([run(0, { totalScore: 201 })]));
    expectMismatch(body([run(0, { breakCount: 3 })]));
    expectMismatch(body([run(0, { stages: [stage(2), stage(1)] })]));
    expectMismatch(body([run(0, { stages: [] })]));
    expectMismatch(body([run(0, { stages: undefined })]));
  });

  it("rejects ally slots that are not grouped by the formations of the run", () => {
    // 通し番号の戦術演習の形（編成2の枠が2から始まる）。
    expectMismatch(
      body([
        run(0, {
          units: [unit("ALLY", 1, 0), unit("ALLY", 1, 1), unit("ALLY", 2, 2)],
          allyUnitBreaks: [breaks(1, 0), breaks(1, 1), breaks(2, 2)],
        }),
      ]),
    );
    // 成績の無い編成の枠。
    expectMismatch(
      body([
        run(0, {
          units: [unit("ALLY", 1, 0), unit("ALLY", 3, 0)],
          allyUnitBreaks: [breaks(1, 0), breaks(3, 0)],
        }),
      ]),
    );
    // 内訳が与ダメージの枠と対応しない。
    expectMismatch(body([run(0, { allyUnitBreaks: [breaks(1, 0), breaks(2, 0)] })]));
  });

  it("rejects runs that disagree about which formation a slot belongs to", () => {
    const shifted = run(1, {
      units: [unit("ALLY", 1, 0), unit("ALLY", 2, 0), unit("ALLY", 2, 1)],
      allyUnitBreaks: [breaks(1, 0), breaks(2, 0), breaks(2, 1)],
    });
    expectMismatch(body([run(0), shifted]));
  });

  it("applies the envelope checks of the tactical exercise evaluation", () => {
    expectMismatch(null);
    expectMismatch(body(undefined, { engineRevision: "" }));
    expectMismatch(body(undefined, { completedRuns: 5 }));
    expectMismatch(body([run(0), run(0)]));
  });

  it("keeps the hand-written request assignable to the published contract", () => {
    type Published = NonNullable<
      paths["/api/v1/combined-exercise-evaluations"]["post"]["requestBody"]
    >["content"]["application/json"];
    expectTypeOf<keyof CombinedExerciseEvaluationRequest["cases"][number]>().toEqualTypeOf<
      keyof Published["cases"][number]
    >();
  });
});
