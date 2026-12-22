import { describe, expect, it } from "vitest";
import { DomainValidationError } from "../../shared/errors.js";
import { createBattleUnitId } from "../../shared/ids.js";
import { resolveEventSource } from "./event-source.js";

const UNIT = createBattleUnitId("UNIT_1");
const NOBODY = new Map();

describe("resolveEventSource (R-PS-01 発生元)", () => {
  it("UT-R-PS-01-166: ユニット・陣営・システムの発生元を区別する", () => {
    expect(
      resolveEventSource(
        { eventType: "DamageApplied", sourceUnitId: UNIT, sourceSide: "ALLY" },
        NOBODY,
      ),
    ).toEqual({ kind: "UNIT", unitId: UNIT, side: "ALLY" });
    expect(resolveEventSource({ eventType: "HealApplied", sourceSide: "ENEMY" }, NOBODY)).toEqual({
      kind: "SIDE",
      side: "ENEMY",
    });
    expect(resolveEventSource({ eventType: "TurnStarted" }, NOBODY)).toEqual({ kind: "SYSTEM" });
  });

  it("UT-R-PS-01-167: システム発生でないイベントの発生元欠落は、システム発生とみなさず止める", () => {
    expect(() => resolveEventSource({ eventType: "DamageApplied" }, NOBODY)).toThrow(
      DomainValidationError,
    );
    expect(() => resolveEventSource({ eventType: "NoSuchEvent" }, NOBODY)).toThrow(
      DomainValidationError,
    );
  });
});
