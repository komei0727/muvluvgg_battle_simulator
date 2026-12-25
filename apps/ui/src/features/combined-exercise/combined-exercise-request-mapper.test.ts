import { describe, expect, it } from "vitest";
import {
  buildCombinedExerciseEvaluationRequest,
  buildCombinedExerciseReplay,
  buildCombinedExerciseRequest,
  mapCombinedExerciseEvaluationViolations,
  mapCombinedExerciseServerViolations,
} from "./combined-exercise-request-mapper.js";
import {
  combinedExerciseReducer,
  createInitialCombinedExerciseState,
} from "./combined-exercise-reducer.js";
import type { CombinedExerciseAction } from "./combined-exercise-reducer.js";
import { memorySlotKeyOf, slotKeyOf } from "../formation/types.js";
import type { UiColumn, UiRow } from "../../entities/battle-draft.js";
import invalidCommandFixture from "../../test/fixtures/combined-exercise-error-invalid-command.json";

function place(row: UiRow, column: UiColumn, unitDefinitionId: string): CombinedExerciseAction {
  return { type: "unitSelected", slotKey: slotKeyOf("ally", row, column), unitDefinitionId };
}

function build(...actions: readonly CombinedExerciseAction[]) {
  return actions.reduce(combinedExerciseReducer, createInitialCombinedExerciseState()).draft;
}

const TWO_FORMATIONS: readonly CombinedExerciseAction[] = [
  { type: "encounterSelected", encounterId: "ENC_1" },
  place("FRONT", 1, "UNIT_A"),
  { type: "formationAdded" },
  place("REAR", 2, "UNIT_B"),
  place("FRONT", 0, "UNIT_A"),
  { type: "memorySelected", side: "ally", index: 4, memoryDefinitionId: "MEM_1" },
];

// UI-API-058。
describe("buildCombinedExerciseRequest (UI-UT-CEX-006)", () => {
  it("sends only the used ally formations and the encounter id, always as DETAILED", () => {
    const result = buildCombinedExerciseRequest(build(...TWO_FORMATIONS));

    expect(result.ok && result.request).toEqual({
      allyFormations: [
        {
          units: [{ unitDefinitionId: "UNIT_A", position: { column: 1, row: "FRONT" } }],
          memoryDefinitionIds: [],
        },
        {
          units: [
            { unitDefinitionId: "UNIT_A", position: { column: 0, row: "FRONT" } },
            { unitDefinitionId: "UNIT_B", position: { column: 2, row: "REAR" } },
          ],
          memoryDefinitionIds: ["MEM_1"],
        },
      ],
      encounterId: "ENC_1",
      options: { logLevel: "DETAILED" },
    });
  });

  it("does not build without an encounter", () => {
    expect(buildCombinedExerciseRequest(build(place("FRONT", 0, "UNIT_A"))).ok).toBe(false);
  });
});

// UI-API-061。
describe("mapCombinedExerciseServerViolations", () => {
  function map(path: string) {
    const result = buildCombinedExerciseRequest(build(...TWO_FORMATIONS));
    if (!result.ok) {
      throw new Error("the draft must build");
    }
    return mapCombinedExerciseServerViolations(
      [{ path, message: "invalid" }],
      result.formationSlotMaps,
    )[0];
  }

  it("maps unit and memory paths to the slot of the submitted formation", () => {
    expect(map("/allyFormations/1/units/1/position")).toMatchObject({
      slotKey: slotKeyOf("ally", "REAR", 2),
      formationIndex: 1,
    });
    expect(map("/allyFormations/1/memoryDefinitionIds/0")).toMatchObject({
      slotKey: memorySlotKeyOf("ally", 4),
      formationIndex: 1,
    });
  });

  it("maps the real HTTP 422 fixture to the second unit of formation 2", () => {
    const { path } = invalidCommandFixture.body.error.violations[0]!;

    expect(map(path)).toMatchObject({ slotKey: slotKeyOf("ally", "REAR", 2), formationIndex: 1 });
  });

  it("keeps /encounterId as a violation without a slot or a formation", () => {
    expect(map("/encounterId")).toEqual({
      path: "/encounterId",
      code: "SERVER_VIOLATION",
      message: "invalid",
      severity: "error",
    });
  });
});

describe("buildCombinedExerciseEvaluationRequest", () => {
  it("sends the same formations as the single run in one case, without any log option", () => {
    const draft = build(...TWO_FORMATIONS);
    const single = buildCombinedExerciseRequest(draft);
    const evaluation = buildCombinedExerciseEvaluationRequest(draft, {
      seed: "study",
      runIndices: [3, 4],
    });
    if (!single.ok || !evaluation.ok) {
      throw new Error("the draft must build");
    }

    expect(evaluation.request).toEqual({
      seed: "study",
      cases: [
        {
          caseId: "combined-exercise",
          allyFormations: single.request.allyFormations,
          encounterId: "ENC_1",
          runIndices: [3, 4],
        },
      ],
    });
    expect(evaluation.formationSlotMaps).toEqual(single.formationSlotMaps);
  });

  it("does not build without an encounter", () => {
    expect(
      buildCombinedExerciseEvaluationRequest(build(place("FRONT", 0, "UNIT_A")), {
        seed: "study",
        runIndices: [0],
      }).ok,
    ).toBe(false);
  });
});

describe("buildCombinedExerciseReplay", () => {
  it("UI-API-062: rebuilds the submitted formations with the identity of the evaluation response", () => {
    const evaluation = buildCombinedExerciseEvaluationRequest(build(...TWO_FORMATIONS), {
      seed: "study",
      runIndices: [0],
    });
    if (!evaluation.ok) {
      throw new Error("the draft must build");
    }
    const { allyFormations, encounterId } = evaluation.request.cases[0]!;

    expect(
      buildCombinedExerciseReplay(
        {
          seed: "study",
          submission: { allyFormations, encounterId },
          aggregate: {
            catalogRevision: "rev-1",
            engineRevision: "engine-1",
            seedDerivationVersion: "V1",
          },
        },
        42,
      ),
    ).toEqual({
      allyFormations,
      encounterId: "ENC_1",
      options: { logLevel: "DETAILED" },
      replay: {
        seed: "study",
        runIndex: 42,
        expectedCatalogRevision: "rev-1",
        expectedEngineRevision: "engine-1",
        expectedSeedDerivationVersion: "V1",
      },
    });
  });
});

describe("mapCombinedExerciseEvaluationViolations", () => {
  function map(path: string) {
    const result = buildCombinedExerciseEvaluationRequest(build(...TWO_FORMATIONS), {
      seed: "study",
      runIndices: [0],
    });
    if (!result.ok) {
      throw new Error("the draft must build");
    }
    return mapCombinedExerciseEvaluationViolations(
      [{ path, message: "invalid" }],
      result.formationSlotMaps,
    )[0];
  }

  // 編成タブ・枠・選択欄は単一実行の形のpathで違反を引くため、ケースindexは落としたまま返す。
  it("maps a case path to the slot of the submitted formation", () => {
    expect(map("/cases/0/allyFormations/1/units/1/position")).toMatchObject({
      path: "/allyFormations/1/units/1/position",
      slotKey: slotKeyOf("ally", "REAR", 2),
      formationIndex: 1,
    });
  });

  it("sends the encounter to its select and the run plan to the run count", () => {
    expect(map("/cases/0/encounterId")).toMatchObject({ path: "/encounterId" });
    expect(map("/cases/0/runIndices/3")).toMatchObject({ path: "/runCount" });
    expect(map("/cases")).toMatchObject({ path: "/runCount" });
  });
});
