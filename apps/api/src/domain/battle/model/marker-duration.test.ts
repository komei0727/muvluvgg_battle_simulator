import { describe, expect, it } from "vitest";
import { applyMarkerStackDecay, planMarkerStackDecay } from "./marker-duration.js";
import { markerHoldingsOf } from "./marker-holdings.js";
import type { BattleUnit } from "./battle-unit.js";
import type { MarkerState } from "./marker-state.js";
import { createBattleUnitId } from "../../shared/ids.js";
import { testBattleUnit } from "../../../testing/fixtures/battle-actors.js";
import { testMarker } from "../../../testing/fixtures/markers.js";

const U1 = createBattleUnitId("U1");
const BY_ONE = { unit: "ACTION", amount: 1 } as const;

function holderWith(id: string, grants: readonly Partial<MarkerState>[]): BattleUnit {
  const base = testBattleUnit({ battleUnitId: id, unitDefinitionId: "UNIT_A" });
  return {
    ...base,
    markers: markerHoldingsOf(
      grants.map((overrides, index) => ({
        ...testMarker(base, "MARKER_A", { markerInstanceId: `${id}_MI_${index + 1}` }),
        ...overrides,
      })),
    ),
  };
}

function decaying(count: number, amount = 1): Partial<MarkerState> {
  return { stackCount: count, decayingStackCount: count, decay: { ...BY_ONE, amount } };
}

function plannedOf(units: readonly BattleUnit[]): readonly (readonly [string, number])[] {
  return planMarkerStackDecay(units, U1).map((planned) => [
    planned.markerInstanceId,
    planned.amount,
  ]);
}

describe("planMarkerStackDecay", () => {
  it("UT-R-EFF-10-040 [R-EFF-10]: 逓減対象の付与分だけへ、最も新しい付与の逓減量を古い順に割り当てる", () => {
    expect(
      plannedOf([
        holderWith("U1", [
          { stackCount: 5 },
          decaying(1),
          // 逓減しない付与で積まれたスタックが混ざる付与分は、逓減対象の1つだけが減る。
          { stackCount: 4, decayingStackCount: 1, decay: BY_ONE },
          decaying(3, 4),
        ]),
      ]),
    ).toEqual([
      ["U1_MI_2", 1],
      ["U1_MI_3", 1],
      ["U1_MI_4", 2],
    ]);
  });

  it("UT-R-EFF-10-065 [R-EFF-10]: 逓減量を保持者間・マーカー間で分け合わず、所有者の行動でない付与分は対象にしない", () => {
    const other = { markerId: testMarker(holderWith("U1", []), "MARKER_B").markerId };
    const byBattle = { decay: { ...BY_ONE, owner: "BATTLE" as const } };
    expect(
      plannedOf([
        holderWith("U1", [decaying(2), { ...decaying(2), ...other }]),
        holderWith("U2", [decaying(2), { ...decaying(2), ...other, ...byBattle }]),
      ]),
    ).toEqual([
      ["U1_MI_1", 1],
      ["U1_MI_2", 1],
      ["U2_MI_2", 1],
    ]);
  });
});

describe("applyMarkerStackDecay", () => {
  const [planned] = planMarkerStackDecay([holderWith("U1", [decaying(3, 3)])], U1);

  it("UT-R-EFF-10-066 [R-EFF-10]: 予定数・現在の逓減対象数・現在のスタック数の最小値だけを減らす", () => {
    const leftAfter = (stackCount: number, decayingStackCount: number) => {
      const holder = holderWith("U1", [{ stackCount, decayingStackCount, decay: BY_ONE }]);
      const change = applyMarkerStackDecay([holder], planned!, U1)?.change;
      return [change?.after.stackCount, change?.after.decayingStackCount];
    };
    expect(leftAfter(5, 4)).toEqual([2, 1]);
    expect(leftAfter(5, 2)).toEqual([3, 0]);
    expect(leftAfter(1, 2)).toEqual([0, 1]);
  });

  it("UT-R-EFF-10-067 [R-EFF-10]: 付与分が消えた・逓減設定が無くなった・所有者が変わった場合は何も減らさない", () => {
    for (const grants of [
      [],
      [{ stackCount: 3 }],
      [
        {
          ...decaying(3),
          decay: { ...BY_ONE, owner: "EFFECT_SOURCE" as const },
          sourceUnitId: createBattleUnitId("U2"),
        },
      ],
    ]) {
      expect(applyMarkerStackDecay([holderWith("U1", grants)], planned!, U1)).toBeUndefined();
    }
  });
});
