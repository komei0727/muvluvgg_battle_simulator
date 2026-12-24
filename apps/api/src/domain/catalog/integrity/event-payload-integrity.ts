import { findEventDefinition, resolvePayloadField } from "../definitions/catalog-event-types.js";
import type { ComparisonOperator, SkillType } from "../definitions/catalog-enums.js";
import type { ConditionDefinition } from "../definitions/condition-definition.js";
import type { EventPayloadField } from "../definitions/event-payload-field.js";
import type { SkillDefinition } from "../definitions/skill-definition.js";
import { sequenceContainsAttack } from "../definitions/attack-sequence.js";
import type { CatalogIntegrityViolation } from "./catalog-integrity-violation.js";
import type { CatalogReferenceIndex } from "./catalog-reference-index.js";
import { admits, type PayloadConstraints } from "./condition-branches.js";
import { matchesCounterUpdate } from "./trigger-routes.js";

type Finding = Omit<CatalogIntegrityViolation, "targetId">;
export type PayloadCondition = Extract<
  ConditionDefinition,
  { kind: "EVENT_PAYLOAD" | "DAMAGE_MAX_HP_RATIO" }
>;

export interface PayloadConditionSite {
  readonly condition: PayloadCondition;
  readonly path: string;
  readonly negated: boolean;
}

export function isPayloadCondition(condition: { readonly kind: string }): boolean {
  return condition.kind === "EVENT_PAYLOAD" || condition.kind === "DAMAGE_MAX_HP_RATIO";
}

const EQUALITY_OPERATORS = ["EQ", "NEQ", "IN"] as const;
const OPERATORS_BY_FIELD_KIND: Readonly<
  Record<EventPayloadField["kind"], readonly ComparisonOperator[]>
> = {
  BOOLEAN: ["EQ", "NEQ"],
  NUMBER: ["GT", "GTE", "LT", "LTE", ...EQUALITY_OPERATORS],
  TEXT: EQUALITY_OPERATORS,
  RUNTIME_ID: EQUALITY_OPERATORS,
  CATALOG_ID: EQUALITY_OPERATORS,
  ENUM: EQUALITY_OPERATORS,
  ENUM_LIST: ["CONTAINS"],
  DIAGNOSTIC: [],
  UNCOMPARABLE: [],
};

function acceptedValue(field: EventPayloadField, value: unknown): boolean {
  switch (field.kind) {
    case "BOOLEAN":
      return typeof value === "boolean";
    case "NUMBER":
      return typeof value === "number";
    case "ENUM":
    case "ENUM_LIST":
      return typeof value === "string" && field.values.includes(value);
    case "TEXT":
    case "RUNTIME_ID":
    case "CATALOG_ID":
      return typeof value === "string";
    case "DIAGNOSTIC":
    case "UNCOMPARABLE":
      return false;
  }
}

function describeField(field: EventPayloadField): string {
  return field.kind === "ENUM" || field.kind === "ENUM_LIST"
    ? `${field.kind} of ${field.values.join("/")}`
    : field.kind;
}

/** 条件が、そのイベントのpayloadに在るフィールドを、型と列挙値に合う形で比較しているか。 */
export function findPayloadShapeProblem(
  condition: PayloadCondition,
  path: string,
  eventType: string,
): Finding | undefined {
  const field = resolvePayloadField(eventType, condition.field);
  if (field === undefined) {
    const known = Object.keys(findEventDefinition(eventType)?.payload ?? {});
    return {
      rule: "EVENT_PAYLOAD_UNKNOWN_FIELD",
      message: `${path}: ${condition.kind} reads field "${condition.field}", which eventType "${eventType}" does not carry (available: ${known.join(", ")})`,
    };
  }
  const mismatch = (detail: string): Finding => ({
    rule: "EVENT_PAYLOAD_TYPE_MISMATCH",
    message: `${path}: field "${condition.field}" of eventType "${eventType}" is ${describeField(field.type)}, ${detail}`,
  });
  if (condition.kind === "DAMAGE_MAX_HP_RATIO") {
    return field.type.kind === "NUMBER"
      ? undefined
      : mismatch("but DAMAGE_MAX_HP_RATIO requires a number");
  }
  const operators = OPERATORS_BY_FIELD_KIND[field.type.kind];
  if (!operators.includes(condition.op)) {
    return mismatch(
      `which op "${condition.op}" cannot compare (allowed: ${operators.join("/") || "none"})`,
    );
  }
  const isList = Array.isArray(condition.value);
  if (isList !== (condition.op === "IN")) {
    return mismatch(`and op "${condition.op}" was given ${isList ? "an array" : "a single value"}`);
  }
  const values = comparedValues(condition);
  const invalid = values.filter((value) => !acceptedValue(field.type, value));
  if (values.length === 0 || invalid.length > 0) {
    return mismatch(`but is compared with ${JSON.stringify(values.length === 0 ? [] : invalid)}`);
  }
  return undefined;
}

export function comparedValues(
  condition: Extract<PayloadCondition, { kind: "EVENT_PAYLOAD" }>,
): readonly unknown[] {
  return Array.isArray(condition.value) ? condition.value : [condition.value];
}

/** スキルIDの比較で、`isAttack`として記録される値。チャージは解放側のEffectSequenceが決める。 */
function isAttackOf(skill: SkillDefinition, index: CatalogReferenceIndex): boolean {
  const sequence =
    skill.resolution.kind === "CHARGE" ? skill.resolution.chargeRelease : skill.resolution;
  return sequenceContainsAttack(sequence.steps, index.effectActions);
}

/**
 * 比較値がカタログIDのとき、参照先の存在と、そのイベント・同じ組の他の条件との整合を調べる。
 *
 * `branches`は、この条件を含んで成立し得る組の制約。複数の組に現れる条件は、どの組とも
 * 両立しないときだけ矛盾と断定する（ORの別分岐の制約を混ぜないため）。
 *
 * 誤記の検出のため、参照先の存在はすべての比較値に求める。イベントとの適合は条件が許す値に
 * だけ求める — `NEQ`や`NOT`で除外する値は、発行され得ないものでも条件の成立を妨げない。
 */
export function findPayloadReferenceProblems(
  condition: Extract<PayloadCondition, { kind: "EVENT_PAYLOAD" }>,
  { path, negated }: Omit<PayloadConditionSite, "condition">,
  eventType: string,
  branches: readonly PayloadConstraints[],
  index: CatalogReferenceIndex,
): readonly Finding[] {
  const field = resolvePayloadField(eventType, condition.field)?.type;
  if (field?.kind !== "CATALOG_ID") {
    return [];
  }
  const values = comparedValues(condition) as readonly string[];
  const excludes = (condition.op === "NEQ") !== negated;
  const dangling = (kind: string, exists: (id: string) => boolean): readonly Finding[] =>
    values
      .filter((id) => !exists(id))
      .map((id) => ({
        rule: "DANGLING_REFERENCE",
        message: `${path}: ${condition.field} is compared with "${id}", which is not a ${kind} in this catalog`,
      }));
  const counterRanges: readonly PayloadConstraints[] = excludes ? [new Map()] : branches;
  const admittedValues = excludes
    ? []
    : values.filter((value) =>
        branches.some((constraints) => admits(constraints.get(condition.field), value)),
      );
  switch (field.reference) {
    case "EFFECT_ACTION":
      return dangling("defined EffectAction", (id) => index.effectActions.has(id));
    case "MEMORY":
      return dangling("defined Memory", (id) => index.memories.has(id));
    case "MARKER":
      return dangling("marker granted by any APPLY_MARKER", (id) =>
        index.markerStackLimits.has(id),
      );
    case "COUNTER":
      return values
        .filter(
          (counter) =>
            !counterRanges.some((constraints) =>
              index.counterUpdates.some(
                (declaration) =>
                  declaration.update.counter === counter &&
                  matchesCounterUpdate(
                    declaration,
                    new Map([...constraints].filter(([name]) => name !== "counter")),
                  ),
              ),
            ),
        )
        .map((counter) => ({
          rule: "RUNTIME_COUNTER_UPDATE_NOT_FOUND",
          message: `${path}: no counterUpdates declaration updates counter "${counter}" within ${describeCounterRange(counterRanges)}`,
        }));
    case "SKILL":
      return [
        ...dangling("defined Skill", (id) => index.skills.has(id)),
        ...findSkillProblems(
          admittedValues.flatMap((id) => index.skills.get(id) ?? []),
          path,
          eventType,
          branches,
          index,
        ),
      ];
  }
}

function describeCounterRange(branches: readonly PayloadConstraints[]): string {
  return branches
    .map((constraints) =>
      ["scope", "skillDefinitionId"]
        .map((name) => {
          const included = constraints.get(name)?.included;
          return `${name} ${included === undefined ? "(any)" : [...included].join("/")}`;
        })
        .join(", "),
    )
    .join(" or ");
}

function findSkillProblems(
  skills: readonly SkillDefinition[],
  path: string,
  eventType: string,
  branches: readonly PayloadConstraints[],
  index: CatalogReferenceIndex,
): readonly Finding[] {
  const restriction = findEventDefinition(eventType)?.skills;
  const types: readonly SkillType[] = restriction?.types ?? ["AS", "PS", "EX"];
  const allowedTypes = types.filter((type) =>
    branches.some((constraints) => admits(constraints.get("skillType"), type)),
  );
  const incompatible = skills.flatMap((skill): readonly Finding[] => {
    if (!allowedTypes.includes(skill.skillType)) {
      return [
        {
          rule: "EVENT_PAYLOAD_SKILL_TYPE_MISMATCH",
          message: `${path}: "${skill.skillDefinitionId}" is skillType "${skill.skillType}", but eventType "${eventType}" and the same branch only admit ${allowedTypes.join("/")}`,
        },
      ];
    }
    if (restriction?.resolution !== undefined && restriction.resolution !== skill.resolution.kind) {
      return [
        {
          rule: "EVENT_PAYLOAD_RESOLUTION_KIND_MISMATCH",
          message: `${path}: "${skill.skillDefinitionId}" resolves as ${skill.resolution.kind}, but eventType "${eventType}" is only published by ${restriction.resolution} skills`,
        },
      ];
    }
    return [];
  });
  if (incompatible.length > 0) {
    return incompatible;
  }
  if (skills.length === 0) {
    return [];
  }
  const contradicts = (constraints: PayloadConstraints): boolean => {
    const required = constraints.get("isAttack");
    const named = constraints.get("skillDefinitionId")?.included;
    return (
      required !== undefined &&
      named !== undefined &&
      named.size > 0 &&
      [...named].every((id) => {
        const skill = index.skills.get(id as string);
        return skill !== undefined && !admits(required, isAttackOf(skill, index));
      })
    );
  };
  if (branches.length > 0 && branches.every(contradicts)) {
    const actual = skills.map((skill) => `${skill.skillDefinitionId}=${isAttackOf(skill, index)}`);
    const required = [...(branches[0]!.get("isAttack")?.included ?? [])].join("/");
    return [
      {
        rule: "EVENT_PAYLOAD_IS_ATTACK_CONTRADICTION",
        message: `${path}: the same branch requires isAttack ${required}, but every named skill contradicts it (${actual.join(", ")})`,
      },
    ];
  }
  return [];
}
