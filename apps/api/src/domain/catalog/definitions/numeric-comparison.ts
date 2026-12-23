/** 数値どうしにだけ意味を持つ比較演算子。`IN`・`CONTAINS`は配列用のため含めない。 */
export const NUMERIC_COMPARISON_OPERATORS = ["GT", "GTE", "LT", "LTE", "EQ", "NEQ"] as const;
export type NumericComparisonOperator = (typeof NUMERIC_COMPARISON_OPERATORS)[number];

export function compareNumbers(
  actual: number,
  op: NumericComparisonOperator,
  expected: number,
): boolean {
  switch (op) {
    case "GT":
      return actual > expected;
    case "GTE":
      return actual >= expected;
    case "LT":
      return actual < expected;
    case "LTE":
      return actual <= expected;
    case "EQ":
      return actual === expected;
    case "NEQ":
      return actual !== expected;
  }
}

/**
 * 途中まで数えた`partial`が、この先いくら増えても比較結果を変えないか。数える値が
 * 減らない（0以上を足していく）場合だけ使える。`EQ`は一致した時点では確定しない
 * — 後から超えると不成立に変わる。
 */
export function isComparisonSettled(
  partial: number,
  op: NumericComparisonOperator,
  expected: number,
): boolean {
  return op === "GTE" || op === "LT" ? partial >= expected : partial > expected;
}
