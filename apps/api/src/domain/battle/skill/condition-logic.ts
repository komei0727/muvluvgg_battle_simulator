import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";

/**
 * 条件の評価結果。`UNKNOWN`は、省略されたpayloadのように真偽を決める情報が無いことを表す。
 * 途中で`FALSE`へ丸めると`NOT`の内側で真になってしまうため、最終結果まで保持する。
 */
export type ConditionTruth = "TRUE" | "FALSE" | "UNKNOWN";

export type LeafConditionDefinition = Exclude<
  ConditionDefinition,
  { kind: "TRUE" | "AND" | "OR" | "NOT" }
>;

export function truthOf(satisfied: boolean): ConditionTruth {
  return satisfied ? "TRUE" : "FALSE";
}

/**
 * 複合条件を三値論理で評価する。`AND`は`FALSE`、`OR`は`TRUE`が出た時点で残りを評価しない。
 * 個別条件の判定は、参照できる情報が呼び出し箇所ごとに違うため`evaluateLeaf`として受け取る。
 */
export function evaluateConditionLogic(
  condition: ConditionDefinition,
  evaluateLeaf: (leaf: LeafConditionDefinition) => ConditionTruth,
): ConditionTruth {
  switch (condition.kind) {
    case "TRUE":
      return "TRUE";
    case "NOT": {
      const inner = evaluateConditionLogic(condition.condition, evaluateLeaf);
      return inner === "UNKNOWN" ? "UNKNOWN" : truthOf(inner === "FALSE");
    }
    case "AND":
    case "OR": {
      const decisive = condition.kind === "AND" ? "FALSE" : "TRUE";
      let result: ConditionTruth = condition.kind === "AND" ? "TRUE" : "FALSE";
      for (const child of condition.conditions) {
        const truth = evaluateConditionLogic(child, evaluateLeaf);
        if (truth === decisive) {
          return decisive;
        }
        if (truth === "UNKNOWN") {
          result = "UNKNOWN";
        }
      }
      return result;
    }
    default:
      return evaluateLeaf(condition);
  }
}
