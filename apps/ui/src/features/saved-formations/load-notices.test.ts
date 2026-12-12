import { describe, expect, it } from "vitest";
import { createInitialTotalWarState, totalWarReducer } from "../total-war/total-war-reducer.js";
import type { TotalWarState } from "../total-war/total-war-reducer.js";
import { FORMATION_INDICES } from "../total-war/total-war-draft.js";
import {
  describeLoadNotice,
  formationSignatureOf,
  shiftLoadNoticesOnRemoval,
  visibleLoadNotice,
  withLoadNotice,
} from "./load-notices.js";
import type { LoadNotice } from "./load-notices.js";

function notice(
  side: LoadNotice["side"],
  formationIndex: LoadNotice["formationIndex"],
  signature = `sig-${side}-${String(formationIndex)}`,
): LoadNotice {
  return { side, formationIndex, removedUnitCount: 1, removedMemoryCount: 0, loadId: 1, signature };
}

describe("shiftLoadNoticesOnRemoval (UI-UT-SAV-011)", () => {
  it("drops the removed formation, moves later ones forward and keeps the rest", () => {
    const notices = [notice("ally", 0), notice("ally", 1), notice("ally", 2), notice("enemy", 2)];

    expect(shiftLoadNoticesOnRemoval(notices, "ally", 1)).toEqual([
      notice("ally", 0),
      { ...notice("ally", 2), formationIndex: 1 },
      notice("enemy", 2),
    ]);
  });

  it("matches how totalWarReducer packs the formations after formationRemoved", () => {
    // 各編成の中身を印にして、削除後に印がどの番号へ移るかと通知の移り先を突き合わせる。
    const mark = (state: TotalWarState, index: 0 | 1 | 2) =>
      state.draft.formations[index].allySlots.find(
        (slot) => slot.column === 0 && slot.row === "FRONT",
      )?.unitDefinitionId;
    for (const removed of FORMATION_INDICES) {
      let state = createInitialTotalWarState();
      state = totalWarReducer(state, { type: "formationAdded", side: "ally" });
      state = totalWarReducer(state, { type: "formationAdded", side: "ally" });
      for (const index of FORMATION_INDICES) {
        state = totalWarReducer(state, { type: "formationActivated", side: "ally", index });
        state = totalWarReducer(state, {
          type: "unitSelected",
          slotKey: "ally:FRONT:0",
          unitDefinitionId: `UNIT_${String(index)}`,
        });
      }
      state = totalWarReducer(state, { type: "formationActivated", side: "ally", index: removed });
      const after = totalWarReducer(state, { type: "formationRemoved", side: "ally" });

      const notices = FORMATION_INDICES.map((index) =>
        notice("ally", index, `UNIT_${String(index)}`),
      );
      const shifted = shiftLoadNoticesOnRemoval(notices, "ally", removed);

      for (const shiftedNotice of shifted) {
        expect(mark(after, shiftedNotice.formationIndex)).toBe(shiftedNotice.signature);
      }
      expect(shifted.map((n) => n.signature)).not.toContain(`UNIT_${String(removed)}`);
    }
  });
});

describe("load notices", () => {
  const content = {
    slots: [{ row: "FRONT" as const, column: 0 as const, unitDefinitionId: "UNIT_A" }],
    memoryDefinitionIds: ["MEM_A", undefined],
  };

  it("shows a notice only while the formation still holds what was loaded", () => {
    const signature = formationSignatureOf(content.slots, content.memoryDefinitionIds);
    const notices = withLoadNotice([], {
      side: "ally",
      formationIndex: 0,
      removedUnitCount: 1,
      removedMemoryCount: 1,
      loadId: 1,
      signature,
    });

    expect(visibleLoadNotice(notices, "ally", 0, signature)).toBeDefined();
    expect(visibleLoadNotice(notices, "enemy", 0, signature)).toBeUndefined();
    expect(visibleLoadNotice(notices, "ally", 1, signature)).toBeUndefined();
    expect(
      visibleLoadNotice(
        notices,
        "ally",
        0,
        formationSignatureOf(content.slots, ["MEM_B", undefined]),
      ),
    ).toBeUndefined();
  });

  it("tells an edited enhancement of a slot apart from the loaded one", () => {
    const edited = [{ ...content.slots[0]!, enhancement: { level: 230 } as never }];
    expect(formationSignatureOf(edited, content.memoryDefinitionIds)).not.toBe(
      formationSignatureOf(content.slots, content.memoryDefinitionIds),
    );
  });

  it("treats slot order and empty memory spellings alike", () => {
    expect(
      formationSignatureOf(
        [
          { row: "REAR", column: 2 },
          { row: "FRONT", column: 0, unitDefinitionId: "UNIT_A" },
        ],
        ["MEM_A", null, undefined],
      ),
    ).toBe(
      formationSignatureOf(
        [{ row: "FRONT", column: 0, unitDefinitionId: "UNIT_A" }],
        ["MEM_A", undefined, undefined, undefined, undefined, undefined],
      ),
    );
  });

  it("replaces the notice of the same formation and drops it when nothing was removed", () => {
    const first = withLoadNotice([], notice("ally", 1));
    const replaced = withLoadNotice(first, { ...notice("ally", 1), removedUnitCount: 2 });
    expect(replaced).toEqual([{ ...notice("ally", 1), removedUnitCount: 2 }]);

    expect(
      withLoadNotice(replaced, {
        ...notice("ally", 1),
        removedUnitCount: 0,
        removedMemoryCount: 0,
      }),
    ).toEqual([]);
  });

  it("describes the counts of units and memories", () => {
    expect(describeLoadNotice({ ...notice("ally", 0), removedMemoryCount: 1 })).toBe(
      "Catalogに無いユニット1体・メモリー1件を空にしました",
    );
    expect(describeLoadNotice({ ...notice("ally", 0), removedUnitCount: 2 })).toBe(
      "Catalogに無いユニット2体を空にしました",
    );
    expect(
      describeLoadNotice({ ...notice("ally", 0), removedUnitCount: 0, removedMemoryCount: 3 }),
    ).toBe("Catalogに無いメモリー3件を空にしました");
  });
});
