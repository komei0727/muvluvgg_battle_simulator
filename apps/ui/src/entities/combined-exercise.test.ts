import { describe, expect, it } from "vitest";
import {
  formationTurnShortTextAt,
  formationTurnTextAt,
  selectFormationTurn,
} from "./combined-exercise.js";

// 編成1は2ターン目に全滅、編成2は5ターン経過、編成3は途中で全滅した戦闘。
const STAGES = [
  { formationNumber: 1, startTurn: 1, endTurn: 2 },
  { formationNumber: 2, startTurn: 3, endTurn: 7 },
  { formationNumber: 3, startTurn: 8, endTurn: 9 },
];

// UI-UT-CEX-009（01_UI要求・画面設計.md §7.6・§8.11）。
describe("combined exercise formation turns (R-CEX-03 #2)", () => {
  it.each([
    [1, 1, 1],
    [2, 1, 2],
    [3, 2, 1],
    [7, 2, 5],
    [8, 3, 1],
    [9, 3, 2],
  ])(
    "UI-UT-CEX-009: turn %i belongs to formation %i as its turn %i",
    (turnNumber, formationNumber, turnInFormation) => {
      expect(selectFormationTurn(STAGES, turnNumber)).toEqual({
        formationNumber,
        turnInFormation,
        turnNumber,
      });
    },
  );

  it("has no formation turn before the first turn or after the last one", () => {
    expect(selectFormationTurn(STAGES, 0)).toBeUndefined();
    expect(selectFormationTurn(STAGES, 10)).toBeUndefined();
  });

  it("writes both the turn within the formation and the overall one", () => {
    expect(formationTurnTextAt(STAGES, 5)).toBe("編成2・3ターン目（通算5）");
    expect(formationTurnShortTextAt(STAGES, 5)).toBe("2-3（5）");
  });

  it("writes nothing for the modes without stages", () => {
    expect(formationTurnTextAt(undefined, 5)).toBeUndefined();
    expect(formationTurnShortTextAt(undefined, 5)).toBeUndefined();
  });
});
