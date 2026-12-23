import {
  NUMERIC_COMPARISON_OPERATORS,
  compareNumbers,
  type NumericComparisonOperator,
} from "./numeric-comparison.js";
import { DomainValidationError } from "../../shared/errors.js";
import { assertEnumValue, assertKnownKeys } from "../../shared/validate.js";

const ALLOWED_KEYS = ["op", "value"] as const;

/**
 * マーカー所持条件（`TARGET_HAS_MARKER`・`HAS_MARKER`・`UNIT_HAS_MARKER`）が共有する
 * スタック数の比較。所持が前提で、未所持なら比較によらず不成立になる（R-EFF-10）。
 */
export interface MarkerCountCondition {
  readonly op: NumericComparisonOperator;
  readonly value: number;
}

/**
 * 所持時のスタック数（1以上`maxStacks`以下の整数）のどれかで成立し得るか。比較結果が
 * 切り替わるのは両端と比較値だけなので、その3点を調べれば足りる。
 */
export function isMarkerCountSatisfiable(
  { op, value }: MarkerCountCondition,
  maxStacks: number,
): boolean {
  return [1, maxStacks, value].some(
    (stacks) => stacks >= 1 && stacks <= maxStacks && compareNumbers(stacks, op, value),
  );
}

export function createMarkerCountCondition(
  input: { readonly op?: unknown; readonly value?: unknown },
  path: string,
): MarkerCountCondition {
  assertKnownKeys(input, ALLOWED_KEYS, path);
  const { op, value } = input;
  if (typeof op !== "string") {
    throw new DomainValidationError(`${path}.op`, "is required");
  }
  assertEnumValue(op, NUMERIC_COMPARISON_OPERATORS, `${path}.op`);
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new DomainValidationError(
      `${path}.value`,
      `must be a non-negative integer, got ${String(value)}`,
    );
  }
  const condition = { op, value };
  if (!isMarkerCountSatisfiable(condition, Number.POSITIVE_INFINITY)) {
    throw new DomainValidationError(
      path,
      `"${op} ${value}" can never hold: the condition requires holding the marker, so the stack count is always at least 1`,
    );
  }
  return condition;
}
