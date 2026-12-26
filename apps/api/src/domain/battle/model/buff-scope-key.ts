import {
  RESOURCE_GAIN_SOURCES,
  type DamageModConditionDefinition,
  type ResourceGainSource,
} from "../../catalog/definitions/effect-action-payload.js";
import type { ComparisonOperator } from "../../catalog/definitions/catalog-enums.js";

/**
 * R-STA-03: 重複なしのバフの適用範囲を、同種かどうかを比べるための鍵にする。
 *
 * 同じ範囲は書き方が違っても同じ鍵にならなければならない。鍵が分かれると、最強の1件だけが
 * 効くはずのバフが両方加算される。そろえるのは、常に成立する条件・入れ子・並び順・重複・
 * 二重の否定・比較の左右・段数を指定しないマーカー条件の書き方である。比較の否定と逆向きの
 * 比較のように、評価の意味まで解かなければ同じと分からない書き方はそろえない。
 */

/** 無条件。{@link damageModConditionKey}が返す。 */
const ALWAYS: DamageModConditionDefinition = { kind: "TRUE" };
/** 決して成立しない条件。 */
const NEVER: DamageModConditionDefinition = { kind: "NOT", condition: ALWAYS };
const ALWAYS_KEY = JSON.stringify(ALWAYS);
const NEVER_KEY = JSON.stringify(NEVER);

/** 与ダメージ・被ダメージ補正の条件の鍵。無条件（省略を含む）なら`undefined`。 */
export function damageModConditionKey(
  condition: DamageModConditionDefinition | undefined,
): string | undefined {
  // 条件のキー順はCatalogのfactoryが固定するため、正規化した後は文字列の一致で比べられる。
  const key = JSON.stringify(normalizeCondition(condition ?? ALWAYS));
  return key === ALWAYS_KEY ? undefined : key;
}

/** EXゲージ獲得経路の鍵。全経路（省略を含む）なら`undefined`。 */
export function resourceGainSourcesKey(
  sources: readonly ResourceGainSource[] | undefined,
): string | undefined {
  if (sources === undefined || RESOURCE_GAIN_SOURCES.every((source) => sources.includes(source))) {
    return undefined;
  }
  return [...sources].sort().join("+");
}

function normalizeCondition(condition: DamageModConditionDefinition): DamageModConditionDefinition {
  switch (condition.kind) {
    case "TRUE":
    case "UNIT_STATE":
      return condition;
    case "AND":
    case "OR":
      return normalizeComposite(condition.kind, condition.conditions);
    case "NOT": {
      const inner = normalizeCondition(condition.condition);
      return inner.kind === "NOT" ? inner.condition : { kind: "NOT", condition: inner };
    }
    case "UNIT_HAS_MARKER": {
      // 段数を指定しない条件は「1段以上」と同じである。
      const { countCondition, ...anyCount } = condition;
      return countCondition?.op === "GTE" && countCondition.value === 1 ? anyCount : condition;
    }
    case "HP_RATIO_COMPARISON": {
      const mirrored = MIRRORED_OPERATORS[condition.op];
      return condition.left <= condition.right || mirrored === undefined
        ? condition
        : { ...condition, left: condition.right, op: mirrored, right: condition.left };
    }
  }
}

/** 左右を入れ替えたときに同じ結果になる比較演算子。`IN`・`CONTAINS`は入れ替えられない。 */
const MIRRORED_OPERATORS: Readonly<Partial<Record<ComparisonOperator, ComparisonOperator>>> = {
  EQ: "EQ",
  NEQ: "NEQ",
  GT: "LT",
  GTE: "LTE",
  LT: "GT",
  LTE: "GTE",
};

function normalizeComposite(
  kind: "AND" | "OR",
  conditions: readonly DamageModConditionDefinition[],
): DamageModConditionDefinition {
  // ANDでは常に成立する条件、ORでは決して成立しない条件が結果に影響しない。逆は全体を決める。
  const [neutral, neutralKey, decisive, decisiveKey] =
    kind === "AND"
      ? [ALWAYS, ALWAYS_KEY, NEVER, NEVER_KEY]
      : [NEVER, NEVER_KEY, ALWAYS, ALWAYS_KEY];
  const children = new Map<string, DamageModConditionDefinition>();
  for (const condition of conditions) {
    const normalized = normalizeCondition(condition);
    for (const child of normalized.kind === kind ? normalized.conditions : [normalized]) {
      children.set(JSON.stringify(child), child);
    }
  }
  if (children.has(decisiveKey)) {
    return decisive;
  }
  children.delete(neutralKey);
  const sorted = [...children.keys()].sort().map((key) => children.get(key)!);
  if (sorted.length <= 1) {
    return sorted[0] ?? neutral;
  }
  return { kind, conditions: sorted };
}
