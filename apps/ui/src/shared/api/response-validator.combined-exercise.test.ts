import { describe, expect, expectTypeOf, it } from "vitest";
import type { paths } from "./generated/v1.js";
import type { CombinedExerciseRequest, CombinedExerciseResponse } from "./api-contract.js";
import { validateCombinedExerciseResponse } from "./response-validator.js";

type Overrides = Partial<Record<string, unknown>>;

const ALLY_1 = "ally:1";
const ALLY_2 = "ally:2";
const ESCORT = "enemy:1";
const BOSS = "enemy:2";

function stateUnit(battleUnitId: string, side: string, formationNumber: number) {
  return {
    battleUnitId,
    unitDefinitionId: `UNIT_${battleUnitId}`,
    side,
    formationNumber,
    combatStatus: "ACTIVE",
    hp: { current: 100, maximum: 100 },
  };
}

function rosterEntry(
  battleUnitId: string,
  side: string,
  formationNumber: number,
  overrides: Overrides = {},
) {
  return {
    battleUnitId,
    unitDefinitionId: `UNIT_${battleUnitId}`,
    side,
    formationNumber,
    formationPosition: { column: 0, row: "FRONT" },
    coordinate: { x: 0, y: 0 },
    appearanceNumber: 1,
    boss: false,
    ...overrides,
  };
}

function summary(battleUnitId: string, side: string, formationNumber: number) {
  return {
    battleUnitId,
    side,
    formationNumber,
    damageDealt: 0,
    damageTaken: 0,
    healingDone: 0,
    finalHp: 100,
    maximumHp: 100,
    combatStatus: "ACTIVE",
  };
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

function breakEntry(breakNumber: number, formationNumber: number, overrides: Overrides = {}) {
  return {
    breakNumber,
    turnNumber: formationNumber,
    cumulativeScoreAtBreak: 100,
    formationNumber,
    overkillDamage: 0,
    ...overrides,
  };
}

function escortDefeat(overrides: Overrides = {}) {
  return {
    battleUnitId: ESCORT,
    unitDefinitionId: `UNIT_${ESCORT}`,
    turnNumber: 1,
    formationNumber: 1,
    ...overrides,
  };
}

function validResult(overrides: Overrides = {}) {
  return {
    completionReason: "ALLY_DEFEATED",
    completedTurn: 2,
    totalScore: 200,
    breakCount: 2,
    breaks: [breakEntry(1, 1), breakEntry(2, 2)],
    stages: [stage(1), stage(2)],
    escortDefeats: [escortDefeat()],
    ...overrides,
  };
}

/** 味方2編成。編成2は途中出撃（`initialState`に居ない）で、編成1と同じユニットの2回目。 */
function validResponse(overrides: Overrides = {}) {
  return {
    schemaVersion: 1,
    battleId: "B_CEX",
    catalogRevision: "rev-1",
    encounterId: "ENC_1",
    result: validResult(),
    initialState: {
      units: [
        stateUnit(ALLY_1, "ALLY", 1),
        stateUnit(ESCORT, "ENEMY", 1),
        stateUnit(BOSS, "ENEMY", 1),
      ],
    },
    finalState: {
      units: [
        stateUnit(ALLY_1, "ALLY", 1),
        stateUnit(ALLY_2, "ALLY", 2),
        stateUnit(ESCORT, "ENEMY", 1),
        stateUnit(BOSS, "ENEMY", 1),
      ],
    },
    unitRoster: [
      rosterEntry(ALLY_1, "ALLY", 1),
      rosterEntry(ALLY_2, "ALLY", 2, { appearanceNumber: 2 }),
      rosterEntry(ESCORT, "ENEMY", 1),
      rosterEntry(BOSS, "ENEMY", 1, { boss: true }),
    ],
    unitSummaries: [
      summary(ALLY_1, "ALLY", 1),
      summary(ALLY_2, "ALLY", 2),
      summary(ESCORT, "ENEMY", 1),
      summary(BOSS, "ENEMY", 1),
    ],
    events: [{ type: "FORMATION_ENDED" }],
    stateTransitions: [{ delta: { addedUnits: [stateUnit(ALLY_2, "ALLY", 2)] } }],
    ...overrides,
  };
}

function expectMismatch(body: unknown): void {
  const result = validateCombinedExerciseResponse(body);

  expect(result.ok).toBe(false);
  expect(result.ok ? undefined : result.error.kind).toBe("RESPONSE_CONTRACT_MISMATCH");
}

function expectResultMismatch(overrides: Overrides): void {
  expectMismatch(validResponse({ result: validResult(overrides) }));
}

type CombinedExercisePost = paths["/api/v1/combined-exercise-simulations"]["post"];
type GeneratedResponse = CombinedExercisePost["responses"][200]["content"]["application/json"];
type DeepReadonly<T> = T extends readonly (infer U)[]
  ? readonly DeepReadonly<U>[]
  : T extends object
    ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
    : T;
// 送信本文の型は不変（readonly）で公開しているため、生成型の配列も不変として比べる。
type GeneratedRequest = DeepReadonly<
  CombinedExercisePost["requestBody"]["content"]["application/json"]
>;

describe("CombinedExercise wire types", () => {
  it("accepts every response the generated OpenAPI type allows", () => {
    expectTypeOf<GeneratedResponse>().toExtend<CombinedExerciseResponse>();
  });

  it("sends a body the generated OpenAPI request type accepts", () => {
    expectTypeOf<CombinedExerciseRequest>().toExtend<GeneratedRequest>();
  });
});

// UI-API-059（03_API・データ連携設計.md §9.3）。
describe("validateCombinedExerciseResponse (UI-UT-CEX-007)", () => {
  it("accepts a well-formed response with a mid-battle deployment and a second appearance", () => {
    const body = validResponse();

    expect(validateCombinedExerciseResponse(body)).toEqual({ ok: true, response: body });
  });

  it("accepts a SUMMARY response without finalState", () => {
    const { finalState: _omitted, ...body } = validResponse();

    expect(validateCombinedExerciseResponse(body).ok).toBe(true);
  });

  it("accepts a negative stage score as long as the sum equals the total score", () => {
    const body = validResponse({
      result: validResult({
        stages: [stage(1, { score: 250 }), stage(2, { score: -50 })],
      }),
    });

    expect(validateCombinedExerciseResponse(body).ok).toBe(true);
  });

  it("accepts unknown completion and end reasons", () => {
    const body = validResponse({
      result: validResult({
        completionReason: "FUTURE_REASON",
        stages: [stage(1, { endReason: "FUTURE_END" }), stage(2)],
      }),
    });

    expect(validateCombinedExerciseResponse(body).ok).toBe(true);
  });

  it.each([null, "body", []])("rejects a non-object body %j", (body) => {
    expectMismatch(body);
  });

  it.each([
    ["schemaVersion", "1"],
    ["battleId", ""],
    ["encounterId", undefined],
    ["encounterId", ""],
    ["events", {}],
    ["stateTransitions", null],
    ["unitRoster", undefined],
  ])("rejects a malformed %s", (key, value) => {
    expectMismatch(validResponse({ [key]: value }));
  });

  it.each([
    ["completionReason", 1],
    ["completedTurn", 0],
    ["completedTurn", 16],
    ["completedTurn", 2.5],
    ["totalScore", -1],
    ["totalScore", 200.5],
    ["breakCount", -1],
    ["stages", []],
    ["breaks", undefined],
    ["escortDefeats", undefined],
  ])("rejects a result with %s %j", (key, value) => {
    expectResultMismatch({ [key]: value });
  });

  it.each([
    ["not starting at 1", [stage(2), stage(3)]],
    ["skipping a number", [stage(1), stage(3)]],
    ["more than three", [stage(1), stage(2), stage(3), stage(4)]],
  ])("rejects stages %s", (_label, stages) => {
    expectResultMismatch({
      stages,
      totalScore: stages.length * 100,
      breakCount: stages.length,
      breaks: stages.map((entry, index) => breakEntry(index + 1, entry.formationNumber)),
    });
  });

  it.each([
    ["startTurn", 0],
    ["endTurn", "5"],
    ["endReason", ""],
    ["score", 100.5],
    ["breakCount", -1],
  ])("rejects a stage with %s %j", (key, value) => {
    expectResultMismatch({ stages: [stage(1, { [key]: value }), stage(2)] });
  });

  it("rejects stage scores that do not add up to the total score", () => {
    expectResultMismatch({ stages: [stage(1, { score: 101 }), stage(2)] });
  });

  it("rejects stage break counts that do not add up to the break count", () => {
    expectResultMismatch({ stages: [stage(1, { breakCount: 2 }), stage(2)] });
  });

  it("rejects a break history whose length differs from the break count", () => {
    expectResultMismatch({ breaks: [breakEntry(1, 1)] });
  });

  it("rejects a break attributed to a formation without a stage", () => {
    expectResultMismatch({ breaks: [breakEntry(1, 1), breakEntry(2, 3)] });
  });

  it("accepts a break after turn 5, which only this mode reaches", () => {
    const body = validResponse({
      result: validResult({
        breaks: [breakEntry(1, 1), breakEntry(2, 2, { turnNumber: 15 })],
      }),
    });

    expect(validateCombinedExerciseResponse(body).ok).toBe(true);
  });

  it.each([
    ["the boss", BOSS],
    ["an ally", ALLY_1],
    ["a unit outside the roster", "GHOST"],
  ])("rejects an escort defeat naming %s", (_label, battleUnitId) => {
    expectResultMismatch({ escortDefeats: [escortDefeat({ battleUnitId })] });
  });

  it.each([
    ["formationNumber", 4],
    ["appearanceNumber", 0],
    ["appearanceNumber", 4],
    ["boss", undefined],
    ["formationPosition", { column: "0", row: "FRONT" }],
  ])("rejects a roster entry with %s %j", (key, value) => {
    const body = validResponse();
    expectMismatch({
      ...body,
      unitRoster: [rosterEntry(ALLY_1, "ALLY", 1, { [key]: value }), ...body.unitRoster.slice(1)],
    });
  });

  it.each([
    ["no boss", { boss: false }, { boss: false }],
    ["two bosses", { boss: true }, { boss: true }],
  ])("rejects a roster with %s", (_label, escort, boss) => {
    const body = validResponse({ result: validResult({ escortDefeats: [] }) });
    expectMismatch({
      ...body,
      unitRoster: [
        ...body.unitRoster.slice(0, 2),
        rosterEntry(ESCORT, "ENEMY", 1, escort),
        rosterEntry(BOSS, "ENEMY", 1, boss),
      ],
    });
  });

  it("rejects a roster whose boss is an ally", () => {
    const body = validResponse();
    expectMismatch({
      ...body,
      unitRoster: [
        rosterEntry(ALLY_1, "ALLY", 1, { boss: true }),
        ...body.unitRoster.slice(1, 3),
        rosterEntry(BOSS, "ENEMY", 1),
      ],
    });
  });

  it("rejects a roster that repeats a battleUnitId", () => {
    const body = validResponse();
    expectMismatch({ ...body, unitRoster: [...body.unitRoster, rosterEntry(ALLY_1, "ALLY", 1)] });
  });

  it("rejects summaries that miss a roster unit", () => {
    const body = validResponse();
    expectMismatch({ ...body, unitSummaries: body.unitSummaries.slice(1) });
  });

  it("rejects a final state that lacks a roster unit", () => {
    const body = validResponse();
    expectMismatch({ ...body, finalState: { units: body.finalState.units.slice(1) } });
  });

  it("rejects an initial state holding a unit outside the roster", () => {
    const body = validResponse();
    expectMismatch({
      ...body,
      initialState: { units: [...body.initialState.units, stateUnit("GHOST", "ALLY", 1)] },
    });
  });

  describe("formation numbers agree with the roster", () => {
    it("rejects a summary with another formation number", () => {
      const body = validResponse();
      expectMismatch({
        ...body,
        unitSummaries: [summary(ALLY_1, "ALLY", 2), ...body.unitSummaries.slice(1)],
      });
    });

    it("rejects an initial state unit with another formation number", () => {
      const body = validResponse();
      expectMismatch({
        ...body,
        initialState: {
          units: [stateUnit(ALLY_1, "ALLY", 2), ...body.initialState.units.slice(1)],
        },
      });
    });

    it("rejects a final state unit with another formation number", () => {
      const body = validResponse();
      expectMismatch({
        ...body,
        finalState: { units: [stateUnit(ALLY_1, "ALLY", 3), ...body.finalState.units.slice(1)] },
      });
    });

    it.each([
      ["another formation number", [stateUnit(ALLY_2, "ALLY", 3)]],
      ["a unit outside the roster", [stateUnit("GHOST", "ALLY", 2)]],
      ["a shape that is not a list", {}],
    ])("rejects addedUnits with %s", (_label, addedUnits) => {
      expectMismatch(validResponse({ stateTransitions: [{ delta: { addedUnits } }] }));
    });
  });
});
