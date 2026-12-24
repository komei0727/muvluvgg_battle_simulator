import { describe, expect, it } from "vitest";
import {
  definitionsOf,
  passiveSkillOf,
  unit,
  unitDefinitionOf,
} from "../../../testing/fixtures/passive-activation-runtime.js";
import {
  createMemoryDefinitionId,
  createRuntimeCounterId,
  createUnitDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { MemoryDefinition } from "../../catalog/definitions/memory-definition.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import {
  conditionTurnNumber,
  createBattleResolutionInputs,
  replaceDeployedFormation,
  type BattleResolutionInputs,
} from "./battle-resolution-inputs.js";
import { detectRuntimeCounterUpdates } from "./runtime-counter-matcher.js";
import { EMPTY_TRIGGER_INDEX } from "./trigger-index.js";
import { createUnitBoard } from "./unit-board.js";

const UNIT_ID = createUnitDefinitionId("UNIT_GATED");
const GATE = createMemoryDefinitionId("MEM_GATE");

/** 自陣営の編成が`MEM_GATE`を装備しているときだけ、ターン開始を数えるPS。 */
const GATED: SkillDefinition = {
  ...passiveSkillOf("SKL_GATED"),
  counterUpdates: [
    {
      kind: "INCREMENT",
      counter: createRuntimeCounterId("CNT_GATED"),
      scope: "SKILL_RUNTIME",
      trigger: {
        eventType: "TurnStarted",
        category: "FACT",
        sourceSelector: "ANY",
        targetSelector: "ANY",
        condition: { kind: "SELF_MEMORY_EQUIPPED", memoryDefinitionId: GATE },
      },
      amount: 1,
    },
  ],
};

function memory(id: string): MemoryDefinition {
  return {
    memoryDefinitionId: createMemoryDefinitionId(id),
    triggeredEffects: [],
    metadata: { displayName: id, tags: [] },
  };
}

const ALLY = unit("ALLY_1", "ALLY", { unitDefinitionId: UNIT_ID });
const ENEMY = unit("ENEMY_1", "ENEMY", { unitDefinitionId: UNIT_ID });
const DEFINITIONS = definitionsOf(
  new Map([[UNIT_ID, unitDefinitionOf(UNIT_ID, [GATED.skillDefinitionId])]]),
  new Map([[GATED.skillDefinitionId, GATED]]),
);
const UNITS = { ALLY: [ALLY], ENEMY: [ENEMY] };

/** ターン開始で条件が成立した所有者。 */
function gatedOwners(inputs: BattleResolutionInputs): readonly string[] {
  const { units } = detectRuntimeCounterUpdates({
    event: {
      eventType: "TurnStarted",
      category: "FACT",
      payload: { turnNumber: 1 },
    },
    board: createUnitBoard([ALLY, ENEMY]),
    inputs,
  });
  return units.filter((u) => u.skillCounters !== undefined).map((u) => u.battleUnitId);
}

describe("BattleResolutionInputs (決定B70〜B74)", () => {
  it("UT-RCOUNTER-M-022 [R-EFF-11]: 装備の判定は所有者側の一覧だけを読み、末尾の枠でも成立する。未装備は不成立とする", () => {
    const equipped = [memory("MEM_X"), memory("MEM_Y"), memory("MEM_GATE")];
    const inputsOf = (memoriesBySide?: BattleResolutionInputs["memoriesBySide"]) =>
      createBattleResolutionInputs(
        { ...DEFINITIONS, ...(memoriesBySide !== undefined ? { memoriesBySide } : {}) },
        UNITS,
      );

    expect(inputsOf().memoriesBySide).toEqual({ ALLY: [], ENEMY: [] });
    expect(gatedOwners(inputsOf())).toEqual([]);
    expect(gatedOwners(inputsOf({ ALLY: equipped, ENEMY: [] }))).toEqual(["ALLY_1"]);
    expect(gatedOwners(inputsOf({ ALLY: [], ENEMY: equipped }))).toEqual(["ENEMY_1"]);
  });

  it("UT-RCOUNTER-M-023 [R-EFF-11, R-TWR-05]: 編成を差し替えると、装備の判定と索引が同時に新しい編成のものになり、もう一方の陣営は同じものを使う", () => {
    const first = createBattleResolutionInputs(
      { ...DEFINITIONS, memoriesBySide: { ALLY: [memory("MEM_GATE")], ENEMY: [] } },
      UNITS,
    );

    const awaiting = replaceDeployedFormation(first, "ENEMY", undefined);
    expect(awaiting.triggerIndexes.ENEMY).toBe(EMPTY_TRIGGER_INDEX);
    expect(awaiting.memoriesBySide.ENEMY).toEqual([]);
    expect(gatedOwners(awaiting)).toEqual(["ALLY_1"]);

    const deployed = replaceDeployedFormation(awaiting, "ENEMY", {
      units: [ENEMY],
      memories: [memory("MEM_GATE")],
    });
    expect(gatedOwners(deployed)).toEqual(["ALLY_1", "ENEMY_1"]);
    expect(deployed.triggerIndexes.ALLY).toBe(first.triggerIndexes.ALLY);
    expect(deployed.memoriesBySide.ALLY).toBe(first.memoriesBySide.ALLY);

    const swapped = replaceDeployedFormation(deployed, "ALLY", { units: [ALLY], memories: [] });
    expect(gatedOwners(swapped)).toEqual(["ENEMY_1"]);
    // 差し替え前の入力は書き換わらない。
    expect(gatedOwners(first)).toEqual(["ALLY_1"]);
  });

  it("UT-R-CEX-03-001: TURN_NUMBER counts from the turn the current formation deployed, and stays cumulative elsewhere", () => {
    const inputs = createBattleResolutionInputs(DEFINITIONS, UNITS);
    expect(conditionTurnNumber(inputs, 6)).toBe(6);

    const deployedOnTurn6 = { ...inputs, formationStartTurn: 6 };
    expect([6, 7, 10].map((turn) => conditionTurnNumber(deployedOnTurn6, turn))).toEqual([1, 2, 5]);
  });
});
