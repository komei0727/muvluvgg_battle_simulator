import type { DomainEventId, ResolutionScopeId } from "../../shared/event-ids.js";
import type {
  CandidateDiagnosticRecord,
  CandidateDiagnostics,
  CandidateDiagnosticStage,
  CandidateDiagnosticSubject,
  CandidateSuppressionReason,
  DiagnosticEventRef,
  PrecedingCandidateRef,
} from "../model/candidate-diagnostics.js";
import type { TriggerContextNeed } from "../../catalog/definitions/trigger-context-needs.js";
import type { TriggerDefinition } from "../../catalog/definitions/trigger-definition.js";
import type { MemoryCandidate } from "./memory-candidate.js";
import type { PassiveCandidate } from "./passive-candidate.js";
import type { RecordedTriggerEvent } from "./trigger-event.js";

/** 検出前に外れた候補も同じ形で記録するため、`PassiveCandidate`のうち必要な項目だけを受け取る。 */
type PassiveSubjectSource = Pick<PassiveCandidate, "unit" | "skillDefinition"> & {
  readonly trigger?: TriggerDefinition;
};

/** 除外1件の判定段階と理由。`cause`は発動機会の原因で、省略時は契機と同じ。 */
export interface CandidateSuppressionDetail {
  readonly stage: CandidateDiagnosticStage;
  readonly reason: CandidateSuppressionReason;
  readonly cause?: RecordedTriggerEvent;
  readonly missingContext?: TriggerContextNeed;
  readonly preceding?: PrecedingCandidateRef;
}

/**
 * 1解決スコープぶんの候補診断。候補の判定箇所が確定させた採否を、`CandidateDiagnostics`の
 * 記録形式へ変換する。初回一致・発動の契機は記録の絞り込みと無関係に覚える — 絞り込みで
 * 明細に残らない先行候補でも、除外理由として参照するため。
 */
export class CandidateDiagnosticScope {
  private readonly diagnostics: CandidateDiagnostics;
  private readonly resolutionScopeId: ResolutionScopeId;
  private readonly consumedTriggers = new Map<string, DomainEventId>();

  constructor(diagnostics: CandidateDiagnostics, resolutionScopeId: ResolutionScopeId) {
    this.diagnostics = diagnostics;
    this.resolutionScopeId = resolutionScopeId;
  }

  passiveDetected(
    candidate: PassiveCandidate,
    trigger: RecordedTriggerEvent,
    cause: RecordedTriggerEvent = trigger,
  ): void {
    this.record({
      kind: "PassiveCandidateDetected",
      stage: "DETECTION",
      subject: passiveSubject(candidate),
      cause: eventRef(cause),
      trigger: eventRef(trigger),
    });
  }

  passiveSuppressed(
    candidate: PassiveSubjectSource,
    trigger: RecordedTriggerEvent,
    detail: CandidateSuppressionDetail,
  ): void {
    const preceding = detail.preceding ?? this.ownPrecedingTrigger(candidate, detail.reason);
    this.record({
      kind: "PassiveCandidateSuppressed",
      stage: detail.stage,
      subject: passiveSubject(candidate),
      cause: eventRef(detail.cause ?? trigger),
      trigger: eventRef(trigger),
      reason: detail.reason,
      ...(detail.missingContext !== undefined ? { missingContext: detail.missingContext } : {}),
      ...(preceding !== undefined ? { precedingCandidate: preceding } : {}),
    });
  }

  memoryDetected(
    candidate: MemoryCandidate,
    trigger: RecordedTriggerEvent,
    cause: RecordedTriggerEvent = trigger,
  ): void {
    this.record({
      kind: "MemoryCandidateDetected",
      stage: "DETECTION",
      subject: memorySubject(candidate),
      cause: eventRef(cause),
      trigger: eventRef(trigger),
    });
  }

  memorySuppressed(
    candidate: MemoryCandidate,
    trigger: RecordedTriggerEvent,
    detail: CandidateSuppressionDetail,
  ): void {
    this.record({
      kind: "MemoryCandidateSuppressed",
      stage: detail.stage,
      subject: memorySubject(candidate),
      cause: eventRef(detail.cause ?? trigger),
      trigger: eventRef(trigger),
      reason: detail.reason,
      ...(detail.missingContext !== undefined ? { missingContext: detail.missingContext } : {}),
    });
  }

  /** 初回一致または発動した契機を覚える。同じPSの後の契機では、最初の記録を残す。 */
  rememberConsumedTrigger(candidate: PassiveCandidate, trigger: RecordedTriggerEvent): void {
    const key = subjectKey(candidate);
    if (!this.consumedTriggers.has(key)) {
      this.consumedTriggers.set(key, trigger.eventId);
    }
  }

  private ownPrecedingTrigger(
    candidate: PassiveSubjectSource,
    reason: CandidateSuppressionReason,
  ): PrecedingCandidateRef | undefined {
    if (reason !== "ALREADY_ACTIVATED" && reason !== "FIRST_TRIGGER_CONSUMED") {
      return undefined;
    }
    const triggerEventId = this.consumedTriggers.get(subjectKey(candidate));
    return triggerEventId === undefined ? undefined : precedingRef(candidate, triggerEventId);
  }

  private record(record: CandidateDiagnosticRecord): void {
    this.diagnostics.record({ ...record, resolutionScopeId: this.resolutionScopeId });
  }
}

export function precedingRef(
  candidate: PassiveSubjectSource,
  triggerEventId: DomainEventId,
): PrecedingCandidateRef {
  return {
    battleUnitId: candidate.unit.battleUnitId,
    skillDefinitionId: candidate.skillDefinition.skillDefinitionId,
    triggerEventId,
  };
}

function subjectKey(candidate: PassiveSubjectSource): string {
  return `${candidate.unit.battleUnitId}::${candidate.skillDefinition.skillDefinitionId}`;
}

function eventRef(event: RecordedTriggerEvent): DiagnosticEventRef {
  return { eventId: event.eventId, sequence: event.sequence, eventType: event.eventType };
}

function passiveSubject(candidate: PassiveSubjectSource): CandidateDiagnosticSubject {
  return {
    kind: "PASSIVE",
    battleUnitId: candidate.unit.battleUnitId,
    skillDefinitionId: candidate.skillDefinition.skillDefinitionId,
    ...(candidate.trigger !== undefined
      ? { matchedTriggerIndex: candidate.skillDefinition.triggers.indexOf(candidate.trigger) }
      : {}),
  };
}

function memorySubject(candidate: MemoryCandidate): CandidateDiagnosticSubject {
  return {
    kind: "MEMORY",
    side: candidate.side,
    memoryIndex: candidate.memoryIndex,
    memoryDefinitionId: candidate.memoryDefinitionId,
    triggeredEffectIndex: candidate.triggeredEffectIndex,
  };
}
