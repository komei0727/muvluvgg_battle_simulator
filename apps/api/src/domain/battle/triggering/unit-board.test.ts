import { describe, expect, it } from "vitest";
import { unit } from "../../../testing/fixtures/passive-activation-runtime.js";
import { DomainValidationError } from "../../shared/errors.js";
import { createBattleUnitId } from "../../shared/ids.js";
import type { BattleUnit } from "../model/battle-unit.js";
import { createUnitBoard, requireEntryOwner } from "./unit-board.js";

describe("UnitBoard (決定B19)", () => {
  it("UT-R-PS-01-188 [R-PS-01]: 検索表は最初に引いた時点で一度だけ作り、同じ盤面の照合で共有する", () => {
    const units: BattleUnit[] = [unit("A", "ALLY"), unit("B", "ENEMY")];
    let scans = 0;
    const counted = new Proxy(units, {
      get(target, key, receiver) {
        if (key === "map") {
          scans += 1;
        }
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    const board = createUnitBoard(counted);

    expect(scans).toBe(0);
    expect(requireEntryOwner(board, createBattleUnitId("B"))).toBe(units[1]);
    expect(requireEntryOwner(board, createBattleUnitId("A"))).toBe(units[0]);
    expect(scans).toBe(1);
  });

  it("UT-R-PS-01-189 [R-PS-01]: 索引にあって盤面に居ない所有者は、照合の対象外にせず例外にする", () => {
    const board = createUnitBoard([unit("A", "ALLY")]);

    expect(() => requireEntryOwner(board, createBattleUnitId("GONE"))).toThrow(
      DomainValidationError,
    );
  });
});
