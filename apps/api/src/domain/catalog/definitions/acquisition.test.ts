import { describe, expect, it } from "vitest";
import { DomainValidationError } from "../../shared/errors.js";
import { createMemoryAcquisition, createUnitAcquisition } from "./acquisition.js";

describe("createUnitAcquisition", () => {
  it.each(["STANDARD", "LIMITED", "DISTRIBUTED"])(
    "UT-CAT-ACQ-001: keeps the release date and the acquisition kind (%s)",
    (kind) => {
      expect(createUnitAcquisition({ releasedOn: "2025-09-03", kind }, "acq")).toEqual({
        releasedOn: "2025-09-03",
        kind,
      });
    },
  );

  it("UT-CAT-ACQ-002: rejects an unknown kind", () => {
    expect(() => createUnitAcquisition({ releasedOn: "2025-09-03", kind: "GACHA" }, "acq")).toThrow(
      "acq.kind",
    );
  });

  it.each(["2025/09/03", "2025-9-3", "2025-02-30", "2025-13-01", ""])(
    "UT-CAT-ACQ-003: rejects a release date that is not a real YYYY-MM-DD date (%s)",
    (releasedOn) => {
      expect(() => createUnitAcquisition({ releasedOn, kind: "STANDARD" }, "acq")).toThrow(
        "acq.releasedOn",
      );
    },
  );
});

describe("createMemoryAcquisition", () => {
  const base = { releasedOn: "2025-10-09", kind: "LIMITED", paid: true };

  it("UT-CAT-ACQ-004: keeps whether the memory costs money, and omits requiredAffection when there is none", () => {
    expect(createMemoryAcquisition(base, "acq")).toEqual(base);
    expect(createMemoryAcquisition({ ...base, paid: false }, "acq").paid).toBe(false);
  });

  it.each([{ unitDefinitionId: "UNIT_LYDIA_GENIUS" }, { affiliationId: "AFF_SIRIUS_SUGAR" }])(
    "UT-CAT-ACQ-005: keeps the affection requirement of a unit or a team (%o)",
    (target) => {
      const requiredAffection = { ...target, level: 10 };
      expect(
        createMemoryAcquisition({ ...base, requiredAffection }, "acq").requiredAffection,
      ).toEqual(requiredAffection);
    },
  );

  it.each([
    { level: 10 },
    { unitDefinitionId: "UNIT_A", affiliationId: "AFF_B", level: 10 },
    { unitDefinitionId: "UNIT_A", level: 0 },
    { unitDefinitionId: "UNIT_A", level: 1.5 },
    { affiliationId: "SIRIUS", level: 45 },
  ])(
    "UT-CAT-ACQ-006: rejects an affection requirement without exactly one valid target and a positive level (%o)",
    (requiredAffection) => {
      expect(() => createMemoryAcquisition({ ...base, requiredAffection }, "acq")).toThrow(
        DomainValidationError,
      );
    },
  );

  it("UT-CAT-ACQ-007: a memory is never DISTRIBUTED — that kind only says a unit can be had without drawing it", () => {
    expect(() => createMemoryAcquisition({ ...base, kind: "DISTRIBUTED" }, "acq")).toThrow(
      "acq.kind",
    );
  });
});
