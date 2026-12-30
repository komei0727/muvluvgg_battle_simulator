import { createMarkerReference, type MarkerReference } from "./marker-reference.js";
import type {
  Attribute,
  PositionColumn,
  PositionRow,
  Role,
  UnitType,
  Side,
} from "./catalog-enums.js";
import { createMarkerId, type MarkerId } from "./catalog-ids.js";
import { createMarkerCountCondition, type MarkerCountCondition } from "./marker-count-condition.js";
import {
  NUMERIC_COMPARISON_OPERATORS,
  type NumericComparisonOperator,
} from "./numeric-comparison.js";
import {
  createTargetReference,
  type TargetBindingScope,
  type TargetReference,
  type TargetReferenceInput,
} from "./references.js";
import { createRoleOfKind, type EventUnitRole } from "./event-unit-role.js";
import { DomainValidationError } from "../../shared/errors.js";
import {
  assertArray,
  assertBoolean,
  assertEnumValue,
  assertFinite,
  assertKnownKeys,
  assertNonEmptyArray,
} from "../../shared/validate.js";

const SIDES = ["ALLY", "ENEMY", "ALL"] as const;
const ATTRIBUTES = ["AGGRESSIVE", "SHY", "CUTE", "SMART", "COMICAL", "CLEVER"] as const;
const UNIT_TYPES = ["PHYSICAL", "ENERGY", "AGILE"] as const;
const ROLES = ["PHYSICAL_ATTACKER", "EN_ATTACKER", "TANK", "SUPPORT", "CONTROL"] as const;
const POSITION_ROWS = ["FRONT", "BACK"] as const;
const POSITION_COLUMNS = ["LEFT", "CENTER", "RIGHT"] as const;
const TARGET_ORDER_KEYS = [
  "DEFAULT",
  "NEAREST",
  "FARTHEST",
  "LOWEST_HP_RATIO",
  "HIGHEST_HP_RATIO",
  "HIGHEST_ATTACK",
  "LOWEST_ATTACK",
  "HIGHEST_DEFENSE",
  "LOWEST_DEFENSE",
  "HIGHEST_CRITICAL_RATE",
  "LOWEST_MAX_HP",
  "HIGHEST_MAX_HP",
  "LOWEST_CURRENT_HP",
  "HIGHEST_CURRENT_HP",
  "HIGHEST_CUMULATIVE_DAMAGE_DEALT",
  "HIGHEST_EX_GAUGE_RATIO",
  "FASTEST",
  "SLOWEST",
  "FRONT_ROW",
  "BACK_ROW",
  "LEFT_TO_RIGHT",
  "SELF_LOWEST_PRIORITY",
  "ADJACENT_DIRECTION",
  "TRIGGER_TARGET_FIRST",
  "RANDOM",
] as const;
export type TargetOrderKey = (typeof TARGET_ORDER_KEYS)[number];

/** R-TGT-09 #5（TGT-002、CAP_TARGET_FILTER_ORDER）: Marker所持数を比較キーにする、パラメータ付きの`order`要素。 */
export type MarkerCountOrderDefinition = {
  readonly kind: "MARKER_COUNT";
  readonly direction: "ASC" | "DESC";
} & MarkerReference;

/** unitType優先を比較キーにする、パラメータ付きの`order`要素（TARGET_ORDER_UNITTYPE_OR_SELF_EXCLUDEテーマ）。 */
export interface UnitTypePriorityOrderDefinition {
  readonly kind: "UNIT_TYPE_PRIORITY";
  readonly unitType: UnitType;
}

/** ロール優先を比較キーにする、パラメータ付きの`order`要素。 */
export interface RolePriorityOrderDefinition {
  readonly kind: "ROLE_PRIORITY";
  readonly role: Role;
}

/**
 * `order`配列の1要素。既存のパラメータなしキー（`TargetOrderKey`、フラットな
 * 文字列）に加え、Marker種別やunitType・ロールなどskillごとに異なるパラメータを
 * 持つ比較キーはオブジェクト形式で表現する。既存Catalogの文字列配列はそのまま
 * 有効であり続ける（後方互換）。
 */
export type TargetOrderEntry =
  | TargetOrderKey
  | MarkerCountOrderDefinition
  | UnitTypePriorityOrderDefinition
  | RolePriorityOrderDefinition;

const TARGET_ORDER_ENTRY_OBJECT_KINDS = [
  "MARKER_COUNT",
  "UNIT_TYPE_PRIORITY",
  "ROLE_PRIORITY",
] as const;
const MARKER_COUNT_ORDER_ALLOWED_KEYS = ["kind", "markerId", "markerIds", "direction"] as const;
const UNIT_TYPE_PRIORITY_ORDER_ALLOWED_KEYS = ["kind", "unitType"] as const;
const ROLE_PRIORITY_ORDER_ALLOWED_KEYS = ["kind", "role"] as const;
const ORDER_DIRECTIONS = ["ASC", "DESC"] as const;

export interface TargetOrderEntryInput {
  readonly kind: string;
  readonly markerId?: string;
  readonly markerIds?: readonly string[];
  readonly direction?: string;
  readonly unitType?: string;
  readonly role?: string;
}

// ---- TargetFilterDefinition ----

// `resolveExcludeReferenceUnits`（target-selection-policy.ts）は
// SELF/BINDINGのみ対応するため、Catalogロード時点でも同じ範囲に制限する。
const EXCLUDE_RESOLVED_UNIT_REFERENCE_KINDS = ["SELF", "BINDING"] as const;

// `applyArea`（target-selection-policy.ts）が実装するarea kindのみ
// MARKER_IN_AREAへ許可する（SINGLE/ALL/ROW/COLUMNは未実装のため実行時例外になる）。
const MARKER_IN_AREA_SUPPORTED_AREA_KINDS = [
  "ADJACENT_ORTHOGONAL",
  "DIRECTLY_AHEAD_OF_BASE",
  "BEHIND_BASE",
  "SAME_ROW_AS_BASE",
  "SAME_COLUMN_AS_BASE",
] as const;

const TARGET_FILTER_KINDS = [
  "POSITION_ROW",
  "POSITION_COLUMN",
  "POSITION_SLOT",
  "UNIT_TYPE",
  "ROLE",
  "ATTRIBUTE",
  "AFFILIATION",
  "CHARACTER",
  "UNIT_DEFINITION",
  "HAS_MARKER",
  "HP_RATIO",
  "EXCLUDE_RESOLVED_UNIT",
  "MARKER_IN_AREA",
  "AND",
  "OR",
  "NOT",
] as const;

export type TargetFilterDefinition =
  | { readonly kind: "POSITION_ROW"; readonly row: PositionRow }
  | { readonly kind: "POSITION_COLUMN"; readonly column: PositionColumn }
  | { readonly kind: "POSITION_SLOT"; readonly row: PositionRow; readonly column: PositionColumn }
  | { readonly kind: "UNIT_TYPE"; readonly unitType: UnitType }
  | { readonly kind: "ROLE"; readonly role: Role }
  | { readonly kind: "ATTRIBUTE"; readonly attribute: Attribute }
  | { readonly kind: "AFFILIATION"; readonly affiliationId: string }
  | { readonly kind: "CHARACTER"; readonly characterId: string }
  /**
   * `CHARACTER`と異なり衣装/バージョン単位（`unitDefinitionId`）で一致判定する。
   * 同一`characterId`を持つ複数バリアントを区別する必要がある場合に使う
   * （例: メモリーが特定バリアントのみを対象にする、Issue #674）。
   */
  | { readonly kind: "UNIT_DEFINITION"; readonly unitDefinitionId: string }
  | {
      readonly kind: "HAS_MARKER";
      readonly markerId: MarkerId;
      readonly countCondition?: MarkerCountCondition;
    }
  | { readonly kind: "HP_RATIO"; readonly op: NumericComparisonOperator; readonly value: number }
  /**
   * TARGET_EXCLUDE_RESOLVED_UNIT（TGT-002）: `reference`（SELF/BINDING）が指す
   * 解決済みユニット集合に含まれる候補を除外する（例:「自身を除く味方全体」、
   * 「もう1体」＝先行bindingの対象を除外）。
   */
  | { readonly kind: "EXCLUDE_RESOLVED_UNIT"; readonly reference: TargetReference }
  /**
   * TARGET_FILTER_MARKER_BY_AREA（TGT-002）: 候補自身を基準にした`area`の範囲内に、
   * `markerId`を所持するユニットが1体でもいるかどうかを判定する（候補個体が
   * Markerを所持しているかではなく、候補の列などにMarker所持者がいるかを見る）。
   */
  | { readonly kind: "MARKER_IN_AREA"; readonly area: AreaDefinition; readonly markerId: MarkerId }
  | { readonly kind: "AND" | "OR"; readonly conditions: readonly TargetFilterDefinition[] }
  | { readonly kind: "NOT"; readonly condition: TargetFilterDefinition };

const TARGET_FILTER_ALLOWED_KEYS: Record<(typeof TARGET_FILTER_KINDS)[number], readonly string[]> =
  {
    POSITION_ROW: ["kind", "row"],
    POSITION_COLUMN: ["kind", "column"],
    POSITION_SLOT: ["kind", "row", "column"],
    UNIT_TYPE: ["kind", "unitType"],
    ROLE: ["kind", "role"],
    ATTRIBUTE: ["kind", "attribute"],
    AFFILIATION: ["kind", "affiliationId"],
    CHARACTER: ["kind", "characterId"],
    UNIT_DEFINITION: ["kind", "unitDefinitionId"],
    HAS_MARKER: ["kind", "markerId", "countCondition"],
    HP_RATIO: ["kind", "op", "value"],
    EXCLUDE_RESOLVED_UNIT: ["kind", "reference"],
    MARKER_IN_AREA: ["kind", "area", "markerId"],
    AND: ["kind", "conditions"],
    OR: ["kind", "conditions"],
    NOT: ["kind", "condition"],
  };

export interface TargetFilterDefinitionInput {
  readonly kind: string;
  readonly row?: string;
  readonly column?: string;
  readonly unitType?: string;
  readonly role?: string;
  readonly attribute?: string;
  readonly affiliationId?: string;
  readonly characterId?: string;
  readonly unitDefinitionId?: string;
  readonly markerId?: string;
  readonly countCondition?: { readonly op?: string; readonly value?: number };
  readonly op?: string;
  readonly value?: number;
  readonly reference?: TargetReferenceInput;
  readonly area?: AreaDefinitionInput;
  readonly conditions?: readonly TargetFilterDefinitionInput[];
  readonly condition?: TargetFilterDefinitionInput;
}

function requireStringField(value: string | undefined, path: string): string {
  if (value === undefined) {
    throw new DomainValidationError(path, "is required");
  }
  return value;
}

export function createTargetFilterDefinition(
  input: TargetFilterDefinitionInput,
  path: string,
  scope: TargetBindingScope | undefined = undefined,
): TargetFilterDefinition {
  assertEnumValue(input.kind, TARGET_FILTER_KINDS, `${path}.kind`);
  assertKnownKeys(input, TARGET_FILTER_ALLOWED_KEYS[input.kind], path);
  switch (input.kind) {
    case "POSITION_ROW": {
      const row = requireStringField(input.row, `${path}.row`);
      assertEnumValue(row, POSITION_ROWS, `${path}.row`);
      return { kind: "POSITION_ROW", row };
    }
    case "POSITION_COLUMN": {
      const column = requireStringField(input.column, `${path}.column`);
      assertEnumValue(column, POSITION_COLUMNS, `${path}.column`);
      return { kind: "POSITION_COLUMN", column };
    }
    case "POSITION_SLOT": {
      const row = requireStringField(input.row, `${path}.row`);
      assertEnumValue(row, POSITION_ROWS, `${path}.row`);
      const column = requireStringField(input.column, `${path}.column`);
      assertEnumValue(column, POSITION_COLUMNS, `${path}.column`);
      return { kind: "POSITION_SLOT", row, column };
    }
    case "UNIT_TYPE": {
      const unitType = requireStringField(input.unitType, `${path}.unitType`);
      assertEnumValue(unitType, UNIT_TYPES, `${path}.unitType`);
      return { kind: "UNIT_TYPE", unitType };
    }
    case "ROLE": {
      const role = requireStringField(input.role, `${path}.role`);
      assertEnumValue(role, ROLES, `${path}.role`);
      return { kind: "ROLE", role };
    }
    case "ATTRIBUTE": {
      const attribute = requireStringField(input.attribute, `${path}.attribute`);
      assertEnumValue(attribute, ATTRIBUTES, `${path}.attribute`);
      return { kind: "ATTRIBUTE", attribute };
    }
    case "AFFILIATION":
      return {
        kind: "AFFILIATION",
        affiliationId: requireStringField(input.affiliationId, `${path}.affiliationId`),
      };
    case "CHARACTER":
      return {
        kind: "CHARACTER",
        characterId: requireStringField(input.characterId, `${path}.characterId`),
      };
    case "UNIT_DEFINITION":
      return {
        kind: "UNIT_DEFINITION",
        unitDefinitionId: requireStringField(input.unitDefinitionId, `${path}.unitDefinitionId`),
      };
    case "HAS_MARKER": {
      const markerId = createMarkerId(
        requireStringField(input.markerId, `${path}.markerId`),
        `${path}.markerId`,
      );
      return {
        kind: "HAS_MARKER",
        markerId,
        ...(input.countCondition !== undefined
          ? {
              countCondition: createMarkerCountCondition(
                input.countCondition,
                `${path}.countCondition`,
              ),
            }
          : {}),
      };
    }
    case "HP_RATIO": {
      const op = requireStringField(input.op, `${path}.op`);
      assertEnumValue(op, NUMERIC_COMPARISON_OPERATORS, `${path}.op`);
      if (input.value === undefined) {
        throw new DomainValidationError(`${path}.value`, "is required");
      }
      assertFinite(input.value, `${path}.value`);
      return { kind: "HP_RATIO", op, value: input.value };
    }
    case "EXCLUDE_RESOLVED_UNIT": {
      if (input.reference === undefined) {
        throw new DomainValidationError(`${path}.reference`, "is required");
      }
      const reference = createTargetReference(input.reference, `${path}.reference`, scope);
      // 実行時（resolveExcludeReferenceUnits）はSELF/BINDING
      // のみ対応するため、それ以外はCatalogロード時点で拒否する（起動時検証を
      // 通過させて実行時例外に持ち越さない）。
      assertEnumValue(
        reference.kind,
        EXCLUDE_RESOLVED_UNIT_REFERENCE_KINDS,
        `${path}.reference.kind`,
      );
      return { kind: "EXCLUDE_RESOLVED_UNIT", reference };
    }
    case "MARKER_IN_AREA": {
      if (input.area === undefined) {
        throw new DomainValidationError(`${path}.area`, "is required");
      }
      const area = createAreaDefinition(input.area, `${path}.area`);
      // 実行時（applyArea）はADJACENT_ORTHOGONAL/
      // DIRECTLY_AHEAD_OF_BASE/BEHIND_BASE/SAME_ROW_AS_BASE/SAME_COLUMN_AS_BASE
      // のみ対応するため、それ以外（SINGLE/ALL/ROW/COLUMN）はCatalogロード時点で
      // 拒否する。
      assertEnumValue(area.kind, MARKER_IN_AREA_SUPPORTED_AREA_KINDS, `${path}.area.kind`);
      return {
        kind: "MARKER_IN_AREA",
        area,
        markerId: createMarkerId(
          requireStringField(input.markerId, `${path}.markerId`),
          `${path}.markerId`,
        ),
      };
    }
    case "AND":
    case "OR": {
      const conditions = input.conditions;
      if (conditions === undefined) {
        throw new DomainValidationError(`${path}.conditions`, "is required");
      }
      assertNonEmptyArray(conditions, `${path}.conditions`);
      return {
        kind: input.kind,
        conditions: conditions.map((c, i) =>
          createTargetFilterDefinition(c, `${path}.conditions[${i}]`, scope),
        ),
      };
    }
    case "NOT": {
      if (input.condition === undefined) {
        throw new DomainValidationError(`${path}.condition`, "is required");
      }
      return {
        kind: "NOT",
        condition: createTargetFilterDefinition(input.condition, `${path}.condition`, scope),
      };
    }
  }
}

// ---- AreaDefinition ----

const AREA_KINDS = [
  "SINGLE",
  "ALL",
  "ROW",
  "COLUMN",
  "SAME_ROW_AS_BASE",
  "SAME_COLUMN_AS_BASE",
  "ADJACENT_ORTHOGONAL",
  "DIRECTLY_AHEAD_OF_BASE",
  "BEHIND_BASE",
] as const;

export type AreaDefinition =
  | {
      readonly kind: "SINGLE" | "ALL" | "DIRECTLY_AHEAD_OF_BASE" | "BEHIND_BASE";
    }
  /**
   * R-TGT-04: `includeBase: true`は基準対象も含める（「攻撃してきた敵単体および隣接する敵」を
   * 1つの対象集合として1回の攻撃にするため）。省略時は基準を含めない。
   */
  | { readonly kind: "ADJACENT_ORTHOGONAL"; readonly includeBase?: true }
  | { readonly kind: "ROW"; readonly row: PositionRow }
  | { readonly kind: "COLUMN"; readonly column: PositionColumn }
  | { readonly kind: "SAME_ROW_AS_BASE" | "SAME_COLUMN_AS_BASE"; readonly includeBase: boolean };

export interface AreaDefinitionInput {
  readonly kind: string;
  readonly row?: string;
  readonly column?: string;
  readonly includeBase?: boolean;
}

const AREA_ALLOWED_KEYS: Record<(typeof AREA_KINDS)[number], readonly string[]> = {
  SINGLE: ["kind"],
  ALL: ["kind"],
  ADJACENT_ORTHOGONAL: ["kind", "includeBase"],
  DIRECTLY_AHEAD_OF_BASE: ["kind"],
  BEHIND_BASE: ["kind"],
  ROW: ["kind", "row"],
  COLUMN: ["kind", "column"],
  SAME_ROW_AS_BASE: ["kind", "includeBase"],
  SAME_COLUMN_AS_BASE: ["kind", "includeBase"],
};

export function createAreaDefinition(input: AreaDefinitionInput, path: string): AreaDefinition {
  assertEnumValue(input.kind, AREA_KINDS, `${path}.kind`);
  assertKnownKeys(input, AREA_ALLOWED_KEYS[input.kind], path);
  switch (input.kind) {
    case "SINGLE":
    case "ALL":
    case "DIRECTLY_AHEAD_OF_BASE":
    case "BEHIND_BASE":
      return { kind: input.kind };
    case "ADJACENT_ORTHOGONAL": {
      if (input.includeBase === undefined) {
        return { kind: input.kind };
      }
      assertBoolean(input.includeBase, `${path}.includeBase`);
      return input.includeBase ? { kind: input.kind, includeBase: true } : { kind: input.kind };
    }
    case "ROW": {
      const row = requireStringField(input.row, `${path}.row`);
      assertEnumValue(row, POSITION_ROWS, `${path}.row`);
      return { kind: "ROW", row };
    }
    case "COLUMN": {
      const column = requireStringField(input.column, `${path}.column`);
      assertEnumValue(column, POSITION_COLUMNS, `${path}.column`);
      return { kind: "COLUMN", column };
    }
    case "SAME_ROW_AS_BASE":
    case "SAME_COLUMN_AS_BASE": {
      let includeBase = false;
      if (input.includeBase !== undefined) {
        assertBoolean(input.includeBase, `${path}.includeBase`);
        includeBase = input.includeBase;
      }
      return { kind: input.kind, includeBase };
    }
  }
}

// ---- TargetSelectorDefinition ----

const TARGET_SELECTOR_KINDS = [
  "SELECT",
  "SELF",
  "TRIGGER_SOURCE",
  "TRIGGER_TARGET",
  "TRIGGER_UNIT",
  "BINDING_DERIVED",
] as const;

/** R-TGT-12: 使用者から見た味方・敵を選ぶ重み。どちらも正の数で、比だけに意味がある。 */
export interface SideWeights {
  readonly ally: number;
  readonly enemy: number;
}

export interface TargetSelectorDefinition {
  readonly kind: (typeof TARGET_SELECTOR_KINDS)[number];
  /** `kind: TRIGGER_UNIT`だけが、必ず持つ。 */
  readonly role?: EventUnitRole;
  readonly side?: Side;
  readonly count?: number | "ALL";
  readonly filters: readonly TargetFilterDefinition[];
  readonly order: readonly TargetOrderEntry[];
  /** R-TGT-12: 指定すると、陣営を重みで選んでからその陣営の1体を抽選する。 */
  readonly sideWeights?: SideWeights;
  readonly area?: AreaDefinition;
  readonly base?: TargetReference;
  readonly fallback?: TargetSelectorDefinition;
  readonly includeDefeated: boolean;
}

export interface TargetSelectorDefinitionInput {
  readonly kind: string;
  readonly role?: string;
  readonly side?: string;
  readonly count?: number | "ALL";
  readonly filters?: readonly TargetFilterDefinitionInput[];
  readonly order?: readonly (string | TargetOrderEntryInput)[];
  readonly sideWeights?: { readonly ally?: number; readonly enemy?: number };
  readonly area?: AreaDefinitionInput;
  readonly base?: TargetReferenceInput;
  readonly fallback?: TargetSelectorDefinitionInput;
  readonly includeDefeated?: boolean;
}

function createTargetOrderEntry(
  input: string | TargetOrderEntryInput,
  path: string,
): TargetOrderEntry {
  if (typeof input === "string") {
    assertEnumValue(input, TARGET_ORDER_KEYS, path);
    return input;
  }
  assertEnumValue(input.kind, TARGET_ORDER_ENTRY_OBJECT_KINDS, `${path}.kind`);
  if (input.kind === "MARKER_COUNT") {
    assertKnownKeys(input, MARKER_COUNT_ORDER_ALLOWED_KEYS, path);
    const markerReference = createMarkerReference(input, path);
    const direction = requireStringField(input.direction, `${path}.direction`);
    assertEnumValue(direction, ORDER_DIRECTIONS, `${path}.direction`);
    return { kind: "MARKER_COUNT", direction, ...markerReference };
  }
  if (input.kind === "ROLE_PRIORITY") {
    assertKnownKeys(input, ROLE_PRIORITY_ORDER_ALLOWED_KEYS, path);
    const role = requireStringField(input.role, `${path}.role`);
    assertEnumValue(role, ROLES, `${path}.role`);
    return { kind: "ROLE_PRIORITY", role };
  }
  assertKnownKeys(input, UNIT_TYPE_PRIORITY_ORDER_ALLOWED_KEYS, path);
  const unitType = requireStringField(input.unitType, `${path}.unitType`);
  assertEnumValue(unitType, UNIT_TYPES, `${path}.unitType`);
  return { kind: "UNIT_TYPE_PRIORITY", unitType };
}

/**
 * `side` and other fields can legitimately co-occur across every
 * `TargetSelectorDefinition` kind (e.g. `side` on `TRIGGER_SOURCE`), so this
 * is a single fixed set rather than a per-kind lookup like `TargetFilterDefinition`.
 */
const TARGET_SELECTOR_ALLOWED_KEYS = [
  "kind",
  "role",
  "side",
  "count",
  "filters",
  "order",
  "sideWeights",
  "area",
  "base",
  "fallback",
  "includeDefeated",
] as const;

function createSelectorCount(count: number | "ALL", path: string): number | "ALL" {
  if (count !== "ALL") {
    assertFinite(count, path);
    if (!Number.isInteger(count) || count < 1) {
      throw new DomainValidationError(path, `must be a positive integer or "ALL", got ${count}`);
    }
  }
  return count;
}

const SIDE_WEIGHTS_ALLOWED_KEYS = ["ally", "enemy"] as const;

function createSideWeights(
  input: NonNullable<TargetSelectorDefinitionInput["sideWeights"]>,
  path: string,
): SideWeights {
  assertKnownKeys(input, SIDE_WEIGHTS_ALLOWED_KEYS, path);
  const weightOf = (key: keyof SideWeights): number => {
    const weight = input[key];
    if (weight === undefined) {
      throw new DomainValidationError(`${path}.${key}`, "is required");
    }
    assertFinite(weight, `${path}.${key}`);
    if (weight <= 0) {
      throw new DomainValidationError(
        `${path}.${key}`,
        `must be positive, got ${weight} (use "side" to draw from one side only)`,
      );
    }
    return weight;
  };
  return { ally: weightOf("ally"), enemy: weightOf("enemy") };
}

export function createTargetSelectorDefinition(
  input: TargetSelectorDefinitionInput,
  path: string,
  scope: TargetBindingScope | undefined,
): TargetSelectorDefinition {
  assertEnumValue(input.kind, TARGET_SELECTOR_KINDS, `${path}.kind`);
  assertKnownKeys(input, TARGET_SELECTOR_ALLOWED_KEYS, path);

  if (input.filters !== undefined) {
    assertArray(input.filters, `${path}.filters`);
  }
  const filters = (input.filters ?? []).map((f, i) =>
    createTargetFilterDefinition(f, `${path}.filters[${i}]`, scope),
  );
  if (input.order !== undefined) {
    assertArray(input.order, `${path}.order`);
  }
  const order = (input.order ?? ["DEFAULT"]).map((entry, i) =>
    createTargetOrderEntry(entry, `${path}.order[${i}]`),
  );

  let includeDefeated = false;
  if (input.includeDefeated !== undefined) {
    assertBoolean(input.includeDefeated, `${path}.includeDefeated`);
    includeDefeated = input.includeDefeated;
  }

  const result: {
    kind: (typeof TARGET_SELECTOR_KINDS)[number];
    role?: EventUnitRole;
    side?: Side;
    count?: number | "ALL";
    filters: readonly TargetFilterDefinition[];
    order: readonly TargetOrderEntry[];
    sideWeights?: SideWeights;
    area?: AreaDefinition;
    base?: TargetReference;
    fallback?: TargetSelectorDefinition;
    includeDefeated: boolean;
  } = {
    kind: input.kind,
    ...createRoleOfKind(input, path),
    filters,
    order,
    includeDefeated,
  };

  if (input.kind === "SELECT") {
    const side = requireStringField(input.side, `${path}.side`);
    assertEnumValue(side, SIDES, `${path}.side`);
    result.side = side;
    if (input.count === undefined) {
      throw new DomainValidationError(`${path}.count`, "is required when kind is SELECT");
    }
    result.count = createSelectorCount(input.count, `${path}.count`);
  } else {
    // R-TGT-04「隣接2体」: 範囲で作った候補から上限数だけ選ぶため、BINDING_DERIVEDは
    // countを任意で持てる（省略時は範囲内の全員）。
    if (input.kind === "BINDING_DERIVED" && input.count !== undefined) {
      result.count = createSelectorCount(input.count, `${path}.count`);
    } else if (input.count !== undefined) {
      throw new DomainValidationError(
        `${path}.count`,
        `must not be set when kind is "${input.kind}" (only valid when kind is SELECT or BINDING_DERIVED)`,
      );
    }
    if (input.side !== undefined) {
      assertEnumValue(input.side, SIDES, `${path}.side`);
      result.side = input.side;
    }
  }

  if (input.kind === "BINDING_DERIVED") {
    if (input.base === undefined) {
      throw new DomainValidationError(`${path}.base`, "is required when kind is BINDING_DERIVED");
    }
    result.base = createTargetReference(input.base, `${path}.base`, scope);
  } else if (input.base !== undefined) {
    throw new DomainValidationError(
      `${path}.base`,
      `must not be set when kind is "${input.kind}" (only valid when kind is BINDING_DERIVED)`,
    );
  }

  if (input.area !== undefined) {
    result.area = createAreaDefinition(input.area, `${path}.area`);
  }

  // `ADJACENT_DIRECTION`は基準対象からの上下左右の向きで並べるため、
  // 隣接範囲で絞った候補にしか意味を持たない。
  if (order.includes("ADJACENT_DIRECTION") && result.area?.kind !== "ADJACENT_ORTHOGONAL") {
    throw new DomainValidationError(
      `${path}.order`,
      'order key "ADJACENT_DIRECTION" requires area "ADJACENT_ORTHOGONAL" (R-TGT-04)',
    );
  }
  // 基準対象自身は上下左右のどの向きにも当たらないため、向き順の中に置き場所がない。
  if (
    order.includes("ADJACENT_DIRECTION") &&
    result.area?.kind === "ADJACENT_ORTHOGONAL" &&
    result.area.includeBase === true
  ) {
    throw new DomainValidationError(
      `${path}.order`,
      'order key "ADJACENT_DIRECTION" cannot be combined with area.includeBase (R-TGT-04)',
    );
  }

  // R-TGT-13: 契機の対象を必ず先頭に置くための並び順なので、他のキーの後ろでは意味が変わる。
  if (order.indexOf("TRIGGER_TARGET_FIRST") > 0) {
    throw new DomainValidationError(
      `${path}.order`,
      'order key "TRIGGER_TARGET_FIRST" must be the first order key (R-TGT-13)',
    );
  }

  // R-TGT-11: 抽選は候補順そのものを決めるため、他の比較キーと併用すると
  // どちらが順位を決めるかが定まらない。また選ぶ数が無いと抽選する意味がない
  // （全件選ぶなら順番は効果に影響しない）。
  if (order.includes("RANDOM")) {
    if (order.length !== 1) {
      throw new DomainValidationError(
        `${path}.order`,
        'order key "RANDOM" must be the only order key (R-TGT-11)',
      );
    }
    if (typeof result.count !== "number") {
      throw new DomainValidationError(
        `${path}.count`,
        'order key "RANDOM" requires a numeric count (R-TGT-11)',
      );
    }
  }

  // R-TGT-12: 陣営は1回の抽選で1つに決まるため、複数体を選ぶ指定や、陣営を絞った指定、
  // 抽選でない並び順とは組み合わせられない。
  if (input.sideWeights !== undefined) {
    if (
      input.kind !== "SELECT" ||
      result.side !== "ALL" ||
      result.count !== 1 ||
      !order.includes("RANDOM")
    ) {
      throw new DomainValidationError(
        `${path}.sideWeights`,
        'requires kind "SELECT", side "ALL", count 1 and order ["RANDOM"] (R-TGT-12)',
      );
    }
    result.sideWeights = createSideWeights(input.sideWeights, `${path}.sideWeights`);
  }

  // R-TGT-12: 抽選の束縛は、解決の開始時に必ず陣営の抽選で決まる前提で、引き受けの範囲と評価の
  // 時点を決めている。fallbackと組み合わせると、抽選したかどうかが盤面で変わってしまう。
  if (
    input.fallback !== undefined &&
    (input.sideWeights !== undefined || input.fallback.sideWeights !== undefined)
  ) {
    throw new DomainValidationError(
      input.sideWeights !== undefined ? `${path}.sideWeights` : `${path}.fallback.sideWeights`,
      "cannot be combined with fallback (R-TGT-12)",
    );
  }

  if (input.fallback !== undefined) {
    result.fallback = createTargetSelectorDefinition(input.fallback, `${path}.fallback`, scope);
  }

  return result;
}
