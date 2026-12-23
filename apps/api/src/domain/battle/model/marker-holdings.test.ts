import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  NO_MARKERS,
  changeMarkers,
  markerHoldingsOf,
  markerStackTotal,
  referencedMarkerStacks,
  satisfiesMarkerCondition,
  type MarkerChanges,
  type MarkerHoldings,
} from "./marker-holdings.js";
import type { MarkerState } from "./marker-state.js";
import { createMarkerId } from "../../catalog/definitions/catalog-ids.js";
import {
  NUMERIC_COMPARISON_OPERATORS,
  compareNumbers,
} from "../../catalog/definitions/numeric-comparison.js";
import { createMarkerInstanceId } from "../../shared/event-ids.js";
import { createBattleUnitId } from "../../shared/ids.js";

const A = createMarkerId("MARKER_A");
const B = createMarkerId("MARKER_B");
const C = createMarkerId("MARKER_C");
const MARKER_IDS = [A, B, C];

function grant(instance: string, markerId = A, stackCount = 1): MarkerState {
  const holder = createBattleUnitId("U_HOLDER");
  return {
    markerInstanceId: createMarkerInstanceId(instance),
    markerId,
    sourceUnitId: holder,
    targetUnitId: holder,
    stackCount,
    stackMax: null,
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    decayingStackCount: 0,
  };
}

/** 付与分の一覧だけから数え直した合計。合計0のマーカーは未所持なので載せない。 */
function recount({ grants }: MarkerHoldings): Map<string, number> {
  const totals = new Map<string, number>();
  for (const { markerId, stackCount } of grants) {
    totals.set(markerId, (totals.get(markerId) ?? 0) + stackCount);
  }
  return new Map([...totals].filter(([, total]) => total > 0));
}

const stacks = fc.integer({ min: 0, max: 4 });
const operation = fc.oneof(
  fc.record({ kind: fc.constant("ADD" as const), id: fc.constantFrom(...MARKER_IDS), stacks }),
  fc.record({ kind: fc.constant("UPDATE" as const), at: fc.nat(), stacks }),
  fc.record({ kind: fc.constant("REMOVE" as const), at: fc.nat() }),
  fc.record({ kind: fc.constant("REMOVE_MISSING" as const) }),
);

describe("changeMarkers", () => {
  it("PROP-R-EFF-10-001 [R-EFF-10]: 付与・部分減算・除去をどの順で重ねても合計は付与分の数え直しと一致し、変更前の盤面は変わらない", () => {
    fc.assert(
      fc.property(fc.array(operation, { maxLength: 30 }), (operations) => {
        let held = NO_MARKERS;
        operations.forEach((op, step) => {
          const before = held;
          const beforeGrants = [...before.grants];
          const beforeTotals = new Map(before.totals);
          let changes: MarkerChanges = {};
          if (op.kind === "ADD") {
            changes = { added: [grant(`MI_${step}`, op.id, op.stacks)] };
          } else if (op.kind === "REMOVE_MISSING") {
            changes = {
              updated: [grant("MI_GONE", A, 3)],
              removed: [createMarkerInstanceId("MI_GONE_TOO")],
            };
          } else if (held.grants.length > 0) {
            const chosen = held.grants[op.at % held.grants.length]!;
            changes =
              op.kind === "UPDATE"
                ? { updated: [{ ...chosen, stackCount: op.stacks }] }
                : { removed: [chosen.markerInstanceId] };
          }
          held = changeMarkers(before, changes);
          expect(new Map(held.totals)).toEqual(recount(held));
          expect(before.grants).toEqual(beforeGrants);
          expect(new Map(before.totals)).toEqual(beforeTotals);
        });
      }),
    );
  });

  it("UT-R-EFF-10-058 [R-EFF-10]: スタック数を変えない更新は付与順を保ち、合計表を使い回す", () => {
    const held = markerHoldingsOf([grant("MI_1"), grant("MI_2", B), grant("MI_3")]);
    const refreshed = { ...grant("MI_1"), stackMax: 9 };
    const next = changeMarkers(held, { updated: [refreshed] });
    expect(next.grants.map((marker) => marker.markerInstanceId)).toEqual(["MI_1", "MI_2", "MI_3"]);
    expect(next.grants[0]).toBe(refreshed);
    expect(next.totals).toBe(held.totals);
  });

  it("UT-R-EFF-10-059 [R-EFF-10]: 0スタックで除去を待つ付与分は一覧に残るが未所持とし、別の付与分があれば所持を保つ", () => {
    const waiting = markerHoldingsOf([grant("MI_1", A, 0)]);
    expect(waiting.grants).toHaveLength(1);
    expect(markerStackTotal(waiting, A)).toBeUndefined();
    expect(satisfiesMarkerCondition(waiting, { markerId: A })).toBe(false);
    expect(referencedMarkerStacks(waiting, { markerId: A })).toBe(0);

    const another = changeMarkers(waiting, { added: [grant("MI_2")] });
    expect(markerStackTotal(another, A)).toBe(1);
    expect(satisfiesMarkerCondition(another, { markerId: A })).toBe(true);
  });
});

describe("satisfiesMarkerCondition", () => {
  it("UT-R-EFF-10-060 [R-EFF-10]: 参照の途中で打ち切っても、全マーカーを合計してから比べた結果と一致する", () => {
    const counts = [0, 1, 2, 3];
    for (const a of counts) {
      for (const b of counts) {
        for (const c of counts) {
          const held = markerHoldingsOf(
            [grant("MI_A", A, a), grant("MI_B", B, b), grant("MI_C", C, c)].filter(
              (marker) => marker.stackCount > 0,
            ),
          );
          const total = a + b + c;
          expect(satisfiesMarkerCondition(held, { markerIds: MARKER_IDS })).toBe(total > 0);
          for (const op of NUMERIC_COMPARISON_OPERATORS) {
            for (let value = 0; value <= 10; value++) {
              const countCondition = { op, value };
              expect(
                satisfiesMarkerCondition(held, { markerIds: MARKER_IDS, countCondition }),
                `${a}+${b}+${c} ${op} ${value}`,
              ).toBe(total > 0 && compareNumbers(total, op, value));
              expect(
                satisfiesMarkerCondition(held, { markerId: A, countCondition }),
                `${a} ${op} ${value}`,
              ).toBe(a > 0 && compareNumbers(a, op, value));
            }
          }
        }
      }
    }
  });
});
