import { describe, expect, it } from "vitest";
import {
  createMarkerId,
  createMemoryDefinitionId,
  createSkillDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import { createDomainEventId, createResolutionScopeId } from "../../shared/event-ids.js";
import { createBattleUnitId } from "../../shared/ids.js";
import {
  CandidateDiagnostics,
  type CandidateDiagnosticEntry,
  type CandidateDiagnosticSubject,
} from "./candidate-diagnostics.js";

const PASSIVE: CandidateDiagnosticSubject = {
  kind: "PASSIVE",
  battleUnitId: createBattleUnitId("U1"),
  skillDefinitionId: createSkillDefinitionId("SKL_A"),
  matchedTriggerIndex: 0,
};
const ENEMY_MEMORY: CandidateDiagnosticSubject = {
  kind: "MEMORY",
  side: "ENEMY",
  memoryIndex: 1,
  memoryDefinitionId: createMemoryDefinitionId("MEM_A"),
  triggeredEffectIndex: 0,
};

function entry(
  sequence: number,
  overrides: {
    readonly eventType?: string;
    readonly causeSequence?: number;
    readonly subject?: CandidateDiagnosticSubject;
  } = {},
): CandidateDiagnosticEntry {
  const eventType = overrides.eventType ?? "DamageApplied";
  const causeSequence = overrides.causeSequence ?? sequence;
  return {
    kind: "PassiveCandidateDetected",
    stage: "DETECTION",
    resolutionScopeId: createResolutionScopeId("B:scope:1"),
    subject: overrides.subject ?? PASSIVE,
    cause: {
      eventId: createDomainEventId(`B:${causeSequence}`),
      sequence: causeSequence,
      eventType,
    },
    trigger: { eventId: createDomainEventId(`B:${sequence}`), sequence, eventType },
  };
}

function recordAll(
  diagnostics: CandidateDiagnostics,
  entries: readonly CandidateDiagnosticEntry[],
): readonly number[] {
  for (const recorded of entries) {
    diagnostics.record(recorded);
  }
  return diagnostics.report().entries.map(({ trigger }) => trigger.sequence);
}

describe("CandidateDiagnostics", () => {
  it("UT-DIAG-001 (決定B31): 連番の範囲は発動機会の原因ではなく候補の実際の契機へ、両端を含めて適用する", () => {
    const diagnostics = new CandidateDiagnostics({
      catalogRevision: "rev",
      filter: { sequenceRange: { from: 3, to: 4 } },
    });

    expect(
      recordAll(diagnostics, [
        entry(2, { causeSequence: 3 }),
        entry(3, { causeSequence: 1 }),
        entry(4),
        entry(5, { causeSequence: 4 }),
      ]),
    ).toEqual([3, 4]);
  });

  it("UT-DIAG-002 (決定B31): イベント種別と候補の指定は、すべてを満たす診断だけを残す", () => {
    const diagnostics = new CandidateDiagnostics({
      catalogRevision: "rev",
      filter: {
        eventTypes: ["DamageApplied"],
        subjects: [{ kind: "MEMORY", side: "ENEMY", memoryIndex: 1 }],
      },
    });

    expect(
      recordAll(diagnostics, [
        entry(1),
        entry(2, { subject: ENEMY_MEMORY, eventType: "TurnStarted" }),
        entry(3, { subject: ENEMY_MEMORY }),
        entry(4, { subject: { ...ENEMY_MEMORY, memoryIndex: 0 } }),
        entry(5, { subject: { ...ENEMY_MEMORY, side: "ALLY" } }),
      ]),
    ).toEqual([3]);
  });

  it("UT-DIAG-003 (決定B30): 上限後は先頭を残し、省略件数と最初の省略位置を返す", () => {
    const diagnostics = new CandidateDiagnostics({ catalogRevision: "rev", maxEntries: 2 });

    expect(recordAll(diagnostics, [entry(1), entry(2), entry(3), entry(4)])).toEqual([1, 2]);
    expect(diagnostics.report()).toMatchObject({
      catalogRevision: "rev",
      complete: false,
      omittedCount: 2,
      firstOmitted: { subject: PASSIVE, trigger: { sequence: 3 } },
    });
  });

  it("UT-DIAG-004 (決定B30): 絞り込みの対象外は上限にも省略件数にも数えない", () => {
    const diagnostics = new CandidateDiagnostics({
      catalogRevision: "rev",
      maxEntries: 1,
      filter: { eventTypes: ["TurnStarted"] },
    });

    expect(
      recordAll(diagnostics, [entry(1), entry(2, { eventType: "TurnStarted" }), entry(3)]),
    ).toEqual([2]);
    expect(diagnostics.report()).toMatchObject({ complete: true, omittedCount: 0 });
  });

  it("UT-DIAG-009 (決定A10-3): マーカー減少は候補の絞り込みと件数に影響されず、同じ上限を別に数える", () => {
    const diagnostics = new CandidateDiagnostics({
      catalogRevision: "rev",
      maxEntries: 2,
      filter: { eventTypes: ["TurnStarted"] },
    });
    recordAll(
      diagnostics,
      [1, 2, 3].map((n) => entry(n, { eventType: "TurnStarted" })),
    );
    for (const removedStackCount of [1, 2, 3]) {
      diagnostics.recordMarkerReduction({
        resolutionScopeId: createResolutionScopeId("B:scope:1"),
        cause: "TIME_LIMIT",
        battleUnitId: createBattleUnitId("U1"),
        markerId: createMarkerId("MARKER_A"),
        removedStackCount,
        changeEventIds: [createDomainEventId("B:1")],
      });
    }

    const report = diagnostics.report();
    expect(report.omittedCount).toBe(1);
    expect(report.markerReductions.map((reduction) => reduction.removedStackCount)).toEqual([1, 2]);
    expect(report.omittedMarkerReductionCount).toBe(1);
  });
});
