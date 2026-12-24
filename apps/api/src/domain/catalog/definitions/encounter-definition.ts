import {
  createEncounterId,
  createUnitDefinitionId,
  type EncounterId,
  type UnitDefinitionId,
} from "./catalog-ids.js";
import { deepFreeze } from "../../shared/deep-freeze.js";
import { DomainValidationError } from "../../shared/errors.js";
import { assertBoolean, assertEnumValue } from "../../shared/validate.js";

const MIN_UNITS = 1;
const MAX_UNITS = 5;
const COLUMNS = [0, 1, 2] as const;
const ROWS = ["FRONT", "REAR"] as const;

/** 配置。APIの編成入力と同じ表記で、`column`は絶対左からの列（R-POS-02）。 */
export interface EncounterPosition {
  readonly column: (typeof COLUMNS)[number];
  readonly row: (typeof ROWS)[number];
}

export interface EncounterUnit {
  readonly unitDefinitionId: UnitDefinitionId;
  readonly position: EncounterPosition;
  /** 同じユニット定義を複数置いても区別できるよう、ユニット定義ではなく参加枠が持つ。 */
  readonly boss: boolean;
}

/** 複合戦術演習の固定編成（R-CEX-01）。編成全体の整合は`encounter-integrity.ts`が検証する。 */
export interface EncounterDefinition {
  readonly encounterId: EncounterId;
  readonly displayName: string;
  /** R-CEX-01 #8: 開催中かどうか。表示専用で、受理条件に影響しない。 */
  readonly active: boolean;
  readonly units: readonly EncounterUnit[];
}

export interface EncounterUnitInput {
  readonly unitDefinitionId: string;
  readonly position: { readonly column: number; readonly row: string };
  readonly boss?: boolean;
}

export interface EncounterDefinitionInput {
  readonly encounterId: string;
  readonly displayName: string;
  readonly active: boolean;
  readonly units: readonly EncounterUnitInput[];
}

function createEncounterUnit(input: EncounterUnitInput, path: string): EncounterUnit {
  const { row } = input.position;
  const column = COLUMNS.find((candidate) => candidate === input.position.column);
  if (column === undefined) {
    throw new DomainValidationError(
      `${path}.position.column`,
      `must be one of [${COLUMNS.join(", ")}], got ${input.position.column}`,
    );
  }
  assertEnumValue(row, ROWS, `${path}.position.row`);
  const boss = input.boss ?? false;
  assertBoolean(boss, `${path}.boss`);
  return {
    unitDefinitionId: createUnitDefinitionId(input.unitDefinitionId, `${path}.unitDefinitionId`),
    position: { column, row },
    boss,
  };
}

export function createEncounterDefinition(
  input: EncounterDefinitionInput,
  path = "encounter",
): EncounterDefinition {
  const encounterId = createEncounterId(input.encounterId, `${path}.encounterId`);
  if (input.displayName === "") {
    throw new DomainValidationError(`${path}.displayName`, "must not be empty");
  }
  assertBoolean(input.active, `${path}.active`);
  if (input.units.length < MIN_UNITS || input.units.length > MAX_UNITS) {
    throw new DomainValidationError(
      `${path}.units`,
      `must contain between ${MIN_UNITS} and ${MAX_UNITS} units, got ${input.units.length}`,
    );
  }
  return deepFreeze({
    encounterId,
    displayName: input.displayName,
    active: input.active,
    units: input.units.map((unit, index) => createEncounterUnit(unit, `${path}.units[${index}]`)),
  });
}
