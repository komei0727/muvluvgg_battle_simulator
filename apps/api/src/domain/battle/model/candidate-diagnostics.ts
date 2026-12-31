import type {
  MarkerId,
  MemoryDefinitionId,
  SkillDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";
import type { TriggerContextNeed } from "../../catalog/definitions/trigger-context-needs.js";
import type { DomainEventId, ResolutionScopeId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { Side } from "../../shared/side.js";

/** 候補診断の4種。戦闘イベントとしては発行しない。 */
export type CandidateDiagnosticKind =
  | "PassiveCandidateDetected"
  | "PassiveCandidateSuppressed"
  | "MemoryCandidateDetected"
  | "MemoryCandidateSuppressed";

/** 採否が確定した判定段階。 */
export type CandidateDiagnosticStage =
  | "DETECTION"
  | "FIRST_MATCH"
  | "AGGREGATION"
  | "SIMULTANEOUS_LIMIT"
  | "RECONFIRMATION"
  | "TARGET_SELECTION";

/** 検出時と発動直前確認の両方で、PSの所有者が発動できない理由。 */
export type PassiveIneligibilityReason =
  | "OWNER_DEFEATED"
  | "OWNER_CHARGING"
  | "OWNER_STUNNED"
  | "OWNER_FROZEN"
  | "INSUFFICIENT_PP"
  | "COOLING_DOWN";

export type CandidateSuppressionReason =
  | PassiveIneligibilityReason
  | "ALREADY_ACTIVATED"
  | "ACTIVATION_LIMIT_REACHED"
  | "TRIGGER_NOT_MET"
  | "REQUIRED_CONTEXT_UNAVAILABLE"
  | "ACTIVATION_CONDITION_NOT_MET"
  | "CONDITION_NOT_MET"
  | "FIRST_TRIGGER_CONSUMED"
  | "DUPLICATE_IN_OPPORTUNITY"
  | "SIMULTANEOUS_LIMIT_CLAIMED"
  | "NO_TARGETS";

/** 診断が参照する記録済みイベントの識別情報。 */
export interface DiagnosticEventRef {
  readonly eventId: DomainEventId;
  readonly sequence: number;
  readonly eventType: string;
}

export type CandidateDiagnosticSubject =
  | {
      readonly kind: "PASSIVE";
      readonly battleUnitId: BattleUnitId;
      readonly skillDefinitionId: SkillDefinitionId;
      /** 採用した発動条件の、`SkillDefinition.triggers`内の位置（0始まり）。未一致なら持たない。 */
      readonly matchedTriggerIndex?: number;
    }
  | {
      readonly kind: "MEMORY";
      readonly side: Side;
      /** その陣営の装備枠の位置（0始まり）。同じメモリーを複数枠へ装備できるため定義IDと別に持つ。 */
      readonly memoryIndex: number;
      readonly memoryDefinitionId: MemoryDefinitionId;
      readonly triggeredEffectIndex: number;
    };

/** 除外の判断に関係した先行候補。明細を自動で追加せず、参照だけを添える（決定B31）。 */
export interface PrecedingCandidateRef {
  readonly battleUnitId: BattleUnitId;
  readonly skillDefinitionId: SkillDefinitionId;
  readonly triggerEventId: DomainEventId;
}

export interface CandidateDiagnosticRecord {
  readonly kind: CandidateDiagnosticKind;
  readonly stage: CandidateDiagnosticStage;
  readonly subject: CandidateDiagnosticSubject;
  /** 発動機会の原因。攻撃前観測の集約では最初の観測で、`trigger`と異なり得る。 */
  readonly cause: DiagnosticEventRef;
  /** この候補の実際の契機。 */
  readonly trigger: DiagnosticEventRef;
  readonly reason?: CandidateSuppressionReason;
  /** `REQUIRED_CONTEXT_UNAVAILABLE`で得られなかった契機情報。 */
  readonly missingContext?: TriggerContextNeed;
  readonly precedingCandidate?: PrecedingCandidateRef;
}

export interface CandidateDiagnosticEntry extends CandidateDiagnosticRecord {
  readonly resolutionScopeId: ResolutionScopeId;
}

/**
 * `REMOVE_MARKER`の完了結果に含まれないマーカー減少を起こした処理の種類。`REMOVED`は
 * `REMOVE_EFFECTS`・`REMOVE_MARKER`による解除の連動で、対象以外のマーカーが減った場合。
 */
export type MarkerReductionCause =
  | "TIME_LIMIT"
  | "STACK_DECAY"
  | "CONSUMPTION"
  | "EXPIRATION_CONDITION"
  | "SOURCE_DEFEATED"
  | "SHIELD_DEPLETED"
  | "SUBUNIT_DEPLETED"
  | "FREEZE_REMOVED"
  | "BREAK"
  | "REMOVED";

/**
 * 原因処理1回が、1体の保持者の1つの`markerId`を減らした合計（A10-3②補足③・④）。
 * 専用の戦闘イベントは発行しないため、処理の完了時に確定した結果をここで確認する。
 */
export interface MarkerReductionEntry {
  readonly resolutionScopeId: ResolutionScopeId;
  readonly cause: MarkerReductionCause;
  readonly battleUnitId: BattleUnitId;
  readonly markerId: MarkerId;
  readonly removedStackCount: number;
  /** 減少を記録した変更イベント。記録順。 */
  readonly changeEventIds: readonly DomainEventId[];
}

/** 記録対象の絞り込み。未指定の項目は絞り込まない。 */
export interface CandidateDiagnosticFilter {
  /** 候補の実際の契機のイベント種別。 */
  readonly eventTypes?: readonly string[];
  /** 候補の実際の契機の連番（両端を含む）。 */
  readonly sequenceRange?: { readonly from?: number; readonly to?: number };
  /** いずれかに一致する候補だけを残す。指定した項目がすべて等しいものを一致とする。 */
  readonly subjects?: readonly CandidateDiagnosticSubjectFilter[];
}

export type CandidateDiagnosticSubjectFilter =
  | {
      readonly kind: "PASSIVE";
      readonly battleUnitId?: BattleUnitId;
      readonly skillDefinitionId?: SkillDefinitionId;
    }
  | {
      readonly kind: "MEMORY";
      readonly side?: Side;
      readonly memoryIndex?: number;
      readonly memoryDefinitionId?: MemoryDefinitionId;
      readonly triggeredEffectIndex?: number;
    };

export interface CandidateDiagnosticsOptions {
  readonly catalogRevision: string;
  readonly filter?: CandidateDiagnosticFilter;
  /** 省略時は{@link DEFAULT_MAX_CANDIDATE_DIAGNOSTIC_ENTRIES}。 */
  readonly maxEntries?: number;
}

export interface CandidateDiagnosticsReport {
  readonly catalogRevision: string;
  readonly entries: readonly CandidateDiagnosticEntry[];
  /** 記録上限を超えて省略した診断が無ければ真。 */
  readonly complete: boolean;
  readonly omittedCount: number;
  /** 最初に省略した診断の位置。後半を調べるときの絞り込みに使う。 */
  readonly firstOmitted?: Pick<
    CandidateDiagnosticEntry,
    "resolutionScopeId" | "kind" | "stage" | "subject" | "trigger"
  >;
  /** 候補の絞り込みは適用しない。候補とは別に、同じ記録上限を持つ。 */
  readonly markerReductions: readonly MarkerReductionEntry[];
  readonly omittedMarkerReductionCount: number;
}

/**
 * 既定の記録上限。3モード×120試行（`testing/audit/battle-event-audit.ts`）の全候補は1戦闘あたり
 * 最大4,920件（総力戦、JSONで約1.7MB）だった。その約4倍とし、通常の調査では省略が起きず、
 * 異常に候補が増えた戦闘でも記録を数MBに収める。
 */
export const DEFAULT_MAX_CANDIDATE_DIAGNOSTIC_ENTRIES = 20_000;

/**
 * PS・メモリーの候補検出と除外理由の、テスト・デバッグ専用の記録先（決定A8-7・B29〜31）。
 *
 * 診断を有効にした戦闘にだけ渡す。記録を読み返して判定に使わず、上限に達しても戦闘を
 * 止めない — 診断の有無と上限到達で、処理順・乱数・採番・戦闘結果が変わってはならないため。
 */
export class CandidateDiagnostics {
  private readonly options: CandidateDiagnosticsOptions;
  private readonly entries: CandidateDiagnosticEntry[] = [];
  private readonly eventTypes: ReadonlySet<string> | undefined;
  private omittedCount = 0;
  private firstOmitted: CandidateDiagnosticsReport["firstOmitted"];
  private readonly markerReductions: MarkerReductionEntry[] = [];
  private omittedMarkerReductionCount = 0;

  constructor(options: CandidateDiagnosticsOptions) {
    this.options = options;
    this.eventTypes =
      options.filter?.eventTypes === undefined ? undefined : new Set(options.filter.eventTypes);
  }

  record(entry: CandidateDiagnosticEntry): void {
    if (!this.isInScope(entry)) {
      return;
    }
    if (this.entries.length < this.maxEntries) {
      this.entries.push(entry);
      return;
    }
    this.omittedCount += 1;
    this.firstOmitted ??= {
      resolutionScopeId: entry.resolutionScopeId,
      kind: entry.kind,
      stage: entry.stage,
      subject: entry.subject,
      trigger: entry.trigger,
    };
  }

  recordMarkerReduction(entry: MarkerReductionEntry): void {
    if (this.markerReductions.length < this.maxEntries) {
      this.markerReductions.push(entry);
    } else {
      this.omittedMarkerReductionCount += 1;
    }
  }

  private get maxEntries(): number {
    return this.options.maxEntries ?? DEFAULT_MAX_CANDIDATE_DIAGNOSTIC_ENTRIES;
  }

  report(): CandidateDiagnosticsReport {
    return {
      catalogRevision: this.options.catalogRevision,
      entries: [...this.entries],
      complete: this.omittedCount === 0,
      omittedCount: this.omittedCount,
      ...(this.firstOmitted !== undefined ? { firstOmitted: this.firstOmitted } : {}),
      markerReductions: [...this.markerReductions],
      omittedMarkerReductionCount: this.omittedMarkerReductionCount,
    };
  }

  private isInScope({ trigger, subject }: CandidateDiagnosticEntry): boolean {
    const { sequenceRange, subjects } = this.options.filter ?? {};
    return (
      (this.eventTypes === undefined || this.eventTypes.has(trigger.eventType)) &&
      trigger.sequence >= (sequenceRange?.from ?? -Infinity) &&
      trigger.sequence <= (sequenceRange?.to ?? Infinity) &&
      (subjects === undefined || subjects.some((filter) => matchesSubject(filter, subject)))
    );
  }
}

function matchesSubject(
  filter: CandidateDiagnosticSubjectFilter,
  subject: CandidateDiagnosticSubject,
): boolean {
  const actual: Readonly<Record<string, unknown>> = { ...subject };
  return Object.entries(filter).every(
    ([field, expected]) => expected === undefined || actual[field] === expected,
  );
}
