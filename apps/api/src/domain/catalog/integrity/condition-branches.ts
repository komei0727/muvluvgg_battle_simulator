import { resolvePayloadField, findEventDefinition } from "../definitions/catalog-event-types.js";
import type { ConditionDefinition } from "../definitions/condition-definition.js";

export type LeafCondition = Exclude<ConditionDefinition, { kind: "AND" | "OR" | "NOT" }>;

export interface ConditionLiteral {
  readonly condition: LeafCondition;
  readonly negated: boolean;
  readonly path: string;
}

/** すべてが同時に成立するときに条件全体が成立する、個別条件の組。 */
export type ConditionBranch = readonly ConditionLiteral[];

/** 展開が膨らむ条件は矛盾を断定できないものとして扱う。 */
const MAXIMUM_BRANCHES = 256;

/**
 * 条件を「いずれかの組が成立すれば成立する」形へ展開する。ORの別分岐の制約を混ぜずに
 * 矛盾を調べるために使う。組の数が上限を超える場合は`undefined`を返す。
 */
export function expandConditionBranches(
  condition: ConditionDefinition,
  path: string,
  negated = false,
): readonly ConditionBranch[] | undefined {
  switch (condition.kind) {
    case "TRUE":
      return negated ? [] : [[]];
    case "NOT":
      return expandConditionBranches(condition.condition, `${path}.condition`, !negated);
    case "AND":
    case "OR": {
      const conjunctive = (condition.kind === "AND") !== negated;
      let branches: readonly ConditionBranch[] = conjunctive ? [[]] : [];
      for (const [index, child] of condition.conditions.entries()) {
        const expanded = expandConditionBranches(child, `${path}.conditions[${index}]`, negated);
        if (expanded === undefined) {
          return undefined;
        }
        branches = conjunctive
          ? branches.flatMap((left) => expanded.map((right) => [...left, ...right]))
          : [...branches, ...expanded];
        if (branches.length > MAXIMUM_BRANCHES) {
          return undefined;
        }
      }
      return branches;
    }
    default:
      return [[{ condition, negated, path }]];
  }
}

export interface PayloadConstraint {
  /** この値のどれかであること。未指定なら`excluded`以外のどの値でもよい。 */
  readonly included: ReadonlySet<unknown> | undefined;
  readonly excluded: ReadonlySet<unknown>;
}

/** 1つの組が、イベントのpayloadの各フィールドに要求する値。 */
export type PayloadConstraints = ReadonlyMap<string, PayloadConstraint>;

const NOTHING: ReadonlySet<unknown> = new Set();

/** イベント定義だけから決まる、フィールドの取り得る値。 */
function eventConstraints(eventType: string): Map<string, PayloadConstraint> {
  const definition = findEventDefinition(eventType);
  const constraints = new Map<string, PayloadConstraint>();
  for (const [name, field] of Object.entries(definition?.payload ?? {})) {
    if (field.kind === "ENUM") {
      constraints.set(name, { included: new Set(field.values), excluded: NOTHING });
    } else if (field.kind === "BOOLEAN") {
      constraints.set(name, { included: new Set([true, false]), excluded: NOTHING });
    }
  }
  if (definition?.skills?.types !== undefined && constraints.has("skillType")) {
    constraints.set("skillType", {
      included: new Set(definition.skills.types),
      excluded: NOTHING,
    });
  }
  if (definition?.trigger.kind === "ALLOWED" && definition.trigger.routes !== undefined) {
    const { field, skillUseByValue } = definition.trigger.routes;
    constraints.set(field, {
      included: new Set(Object.keys(skillUseByValue)),
      excluded: NOTHING,
    });
  }
  return constraints;
}

function narrow(
  current: PayloadConstraint | undefined,
  values: readonly unknown[],
  requires: boolean,
): PayloadConstraint {
  const included = current?.included;
  const excluded = current?.excluded ?? NOTHING;
  if (requires) {
    const allowed = values.filter(
      (value) => !excluded.has(value) && (included === undefined || included.has(value)),
    );
    return { included: new Set(allowed), excluded };
  }
  const nextExcluded = new Set([...excluded, ...values]);
  return {
    included:
      included === undefined
        ? undefined
        : new Set([...included].filter((value) => !nextExcluded.has(value))),
    excluded: nextExcluded,
  };
}

/** `EQ`・`NEQ`・`IN`だけを、イベント定義の取り得る値へ重ねる。数値の範囲や配列は断定しない。 */
export function payloadConstraintsOf(
  eventType: string,
  branch: ConditionBranch,
): PayloadConstraints {
  const constraints = eventConstraints(eventType);
  for (const { condition, negated } of branch) {
    if (condition.kind !== "EVENT_PAYLOAD") {
      continue;
    }
    const field = resolvePayloadField(eventType, condition.field);
    if (field === undefined || field.anyElement) {
      continue;
    }
    if (condition.op === "EQ" || condition.op === "NEQ" || condition.op === "IN") {
      const values: readonly unknown[] = Array.isArray(condition.value)
        ? condition.value
        : [condition.value];
      constraints.set(
        field.name,
        narrow(constraints.get(field.name), values, (condition.op !== "NEQ") !== negated),
      );
    }
  }
  return constraints;
}

export function isSatisfiable(constraints: PayloadConstraints): boolean {
  return [...constraints.values()].every(({ included }) => included?.size !== 0);
}

export function admits(constraint: PayloadConstraint | undefined, value: unknown): boolean {
  return (
    constraint === undefined ||
    ((constraint.included === undefined || constraint.included.has(value)) &&
      !constraint.excluded.has(value))
  );
}
