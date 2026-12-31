import { DomainValidationError } from "../../shared/errors.js";
import { assertBoolean, assertEnumValue, assertInteger } from "../../shared/validate.js";
import { createUnitDefinitionId, type UnitDefinitionId } from "./catalog-ids.js";

/**
 * 入手区分。戦闘の計算には使わず、所持状況を組み立てる側（分析ラボ）が読む。
 *
 * - `STANDARD`: 恒常。いつでも手に入る。
 * - `LIMITED`: 限定。期間や特典など、決まった機会にだけ手に入る。
 * - `DISTRIBUTED`: 配布。引かなくても手に入る。ユニットだけが使う。
 */
export const UNIT_ACQUISITION_KINDS = ["STANDARD", "LIMITED", "DISTRIBUTED"] as const;
export type UnitAcquisitionKind = (typeof UNIT_ACQUISITION_KINDS)[number];

export const MEMORY_ACQUISITION_KINDS = ["STANDARD", "LIMITED"] as const;
export type MemoryAcquisitionKind = (typeof MEMORY_ACQUISITION_KINDS)[number];

export interface UnitAcquisition {
  /** 実装日（`YYYY-MM-DD`）。 */
  readonly releasedOn: string;
  readonly kind: UnitAcquisitionKind;
}

/** 手に入れるのに要る親愛度。相手はユニットか所属チームのどちらか一方。 */
export interface RequiredAffection {
  readonly unitDefinitionId?: UnitDefinitionId;
  readonly affiliationId?: string;
  /** 相手が所属チームのときは、チーム全員の合計。 */
  readonly level: number;
}

export interface MemoryAcquisition {
  /** 実装日（`YYYY-MM-DD`）。復刻があっても最初の日付。 */
  readonly releasedOn: string;
  readonly kind: MemoryAcquisitionKind;
  /** お金を払わないと手に入らないか。 */
  readonly paid: boolean;
  readonly requiredAffection?: RequiredAffection;
}

export interface UnitAcquisitionInput {
  readonly releasedOn: string;
  readonly kind: string;
}

export interface MemoryAcquisitionInput {
  readonly releasedOn: string;
  readonly kind: string;
  readonly paid: boolean;
  readonly requiredAffection?: {
    readonly unitDefinitionId?: string;
    readonly affiliationId?: string;
    readonly level: number;
  };
}

function assertCalendarDate(value: string, path: string): void {
  // `Date`は2月30日のような日付を翌月へ繰り越して受理するため、書き戻して一致を確かめる。
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : undefined;
  if (
    parsed === undefined ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    throw new DomainValidationError(path, `must be a calendar date (YYYY-MM-DD), got "${value}"`);
  }
}

export function createUnitAcquisition(input: UnitAcquisitionInput, path: string): UnitAcquisition {
  assertCalendarDate(input.releasedOn, `${path}.releasedOn`);
  assertEnumValue(input.kind, UNIT_ACQUISITION_KINDS, `${path}.kind`);
  return { releasedOn: input.releasedOn, kind: input.kind };
}

function createRequiredAffection(
  input: NonNullable<MemoryAcquisitionInput["requiredAffection"]>,
  path: string,
): RequiredAffection {
  const { unitDefinitionId, affiliationId, level } = input;
  assertInteger(level, `${path}.level`, { min: 1 });
  if (unitDefinitionId !== undefined && affiliationId === undefined) {
    return {
      unitDefinitionId: createUnitDefinitionId(unitDefinitionId, `${path}.unitDefinitionId`),
      level,
    };
  }
  if (affiliationId !== undefined && unitDefinitionId === undefined) {
    if (!affiliationId.startsWith("AFF_")) {
      throw new DomainValidationError(
        `${path}.affiliationId`,
        `must start with "AFF_", got "${affiliationId}"`,
      );
    }
    return { affiliationId, level };
  }
  throw new DomainValidationError(
    path,
    "must have exactly one of unitDefinitionId and affiliationId",
  );
}

export function createMemoryAcquisition(
  input: MemoryAcquisitionInput,
  path: string,
): MemoryAcquisition {
  assertCalendarDate(input.releasedOn, `${path}.releasedOn`);
  assertEnumValue(input.kind, MEMORY_ACQUISITION_KINDS, `${path}.kind`);
  assertBoolean(input.paid, `${path}.paid`);
  return {
    releasedOn: input.releasedOn,
    kind: input.kind,
    paid: input.paid,
    ...(input.requiredAffection === undefined
      ? {}
      : {
          requiredAffection: createRequiredAffection(
            input.requiredAffection,
            `${path}.requiredAffection`,
          ),
        }),
  };
}
