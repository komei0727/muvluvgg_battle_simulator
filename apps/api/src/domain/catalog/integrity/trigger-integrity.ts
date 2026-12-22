import { conditionContainsKind } from "./condition-inspection.js";
import {
  capturesTargetMaximumHp,
  findEventDefinition,
  resolvePayloadField,
  type EventDefinition,
  type TriggerOwnerKind,
} from "../definitions/catalog-event-types.js";
import type { TriggerDefinition } from "../definitions/trigger-definition.js";
import type { CatalogIntegrityViolation } from "./catalog-integrity-violation.js";
import type { CatalogReferenceIndex, CounterUpdateDeclaration } from "./catalog-reference-index.js";
import {
  expandConditionBranches,
  isSatisfiable,
  payloadConstraintsOf,
} from "./condition-branches.js";
import {
  findPayloadReferenceProblems,
  findPayloadShapeProblem,
  isPayloadCondition,
  type PayloadCondition,
  type PayloadConditionSite,
} from "./event-payload-integrity.js";
import { walkDefinition } from "../definitions/definition-walk.js";

/** R-PS-01: payloadに`hpBefore`/`hpAfter`を持ち、HPが減る向きにだけ発行されるイベント。 */
const HP_RATIO_CROSSED_EVENT_TYPES: ReadonlySet<string> = new Set([
  "HitPointReduced",
  "ContinuousDamageApplied",
]);

const FORBIDDEN_REASONS = {
  OBSERVATION_ONLY: "is recorded for observation only",
  INTERNAL_TIMING: "is emitted inside the effect processing phase (R-ATM-04)",
  MATCHED_VIA_OTHER_EVENT: "is matched through another eventType",
  RETIRING: "duplicates ResourceChanged/EffectMissed and is being retired",
} as const;

/** 1つの契機宣言を検査するための、宣言された場所の情報。 */
export interface TriggerSite {
  readonly targetId: string;
  readonly path: string;
  readonly owner: TriggerOwnerKind;
}

/**
 * 契機の宣言1件を、イベント定義表（`catalog-event-types.ts`）とカタログ全体の参照索引へ照合する。
 * 違反には宣言の位置を含める。形の誤りがある条件では、後続の矛盾検査が同じ誤りを言い換えた
 * 違反を出すだけなので、先に見つかった段階で止める。
 */
export function validateTrigger(
  trigger: TriggerDefinition,
  site: TriggerSite,
  index: CatalogReferenceIndex,
  violations: CatalogIntegrityViolation[],
): void {
  const { targetId, path, owner } = site;
  const report = (rule: CatalogIntegrityViolation["rule"], message: string): void => {
    violations.push({ targetId, rule, message });
  };
  const definition = findEventDefinition(trigger.eventType);
  if (definition === undefined || definition.category === "DIAGNOSTIC") {
    report(
      "UNKNOWN_EVENT_TYPE",
      definition === undefined
        ? `${path}: references unknown eventType "${trigger.eventType}"`
        : `${path}: references DIAGNOSTIC-only eventType "${trigger.eventType}", which cannot be a Trigger target`,
    );
    return;
  }
  if (definition.trigger.kind === "FORBIDDEN") {
    const { reason, matchedAs } = definition.trigger;
    report(
      reason === "INTERNAL_TIMING"
        ? "EFFECT_PROCESSING_TIMING_EVENT_TRIGGER"
        : "EVENT_NOT_TRIGGERABLE",
      `${path}: eventType "${trigger.eventType}" cannot be a Trigger target because it ${FORBIDDEN_REASONS[reason]}${matchedAs === undefined ? "" : ` — declare "${matchedAs.eventType}" instead`}`,
    );
    return;
  }
  if (definition.category !== trigger.category) {
    report(
      "EVENT_CATEGORY_MISMATCH",
      `${path}: eventType "${trigger.eventType}" is documented as category "${definition.category}", but declares category "${trigger.category}"`,
    );
  }
  // R-PS-01: `HP_RATIO_CROSSED`は契機イベントpayloadの`hpBefore`/`hpAfter`を読む。
  // それを持たないイベントでは決して成立しないため、黙って発動しないPSを作らせない。
  if (
    conditionContainsKind(trigger.condition, "HP_RATIO_CROSSED") &&
    !HP_RATIO_CROSSED_EVENT_TYPES.has(trigger.eventType)
  ) {
    report(
      "HP_RATIO_CROSSED_UNSUPPORTED_EVENT",
      `${path}: an HP_RATIO_CROSSED condition reads hpBefore/hpAfter, which eventType "${trigger.eventType}" does not carry (supported: ${[...HP_RATIO_CROSSED_EVENT_TYPES].join(", ")})`,
    );
  }
  // 分母の被弾時最大HPは、発生時点の値を保持するイベントにしか無い。
  if (
    conditionContainsKind(trigger.condition, "DAMAGE_MAX_HP_RATIO") &&
    !capturesTargetMaximumHp(trigger.eventType)
  ) {
    report(
      "DAMAGE_MAX_HP_RATIO_UNSUPPORTED_EVENT",
      `${path}: a DAMAGE_MAX_HP_RATIO condition reads the maximum HP of the target at the time of the hit, which eventType "${trigger.eventType}" does not record`,
    );
  }
  for (const role of ["SOURCE", "TARGET"] as const) {
    const selector = role === "SOURCE" ? trigger.sourceSelector : trigger.targetSelector;
    if (!canSelectorMatch(definition, role, selector, owner)) {
      report(
        "EVENT_SELECTOR_UNMATCHABLE",
        `${path}.${role === "SOURCE" ? "sourceSelector" : "targetSelector"}: "${selector}" can never match eventType "${trigger.eventType}" for a ${owner === "MEMORY" ? "Memory" : "Skill"} trigger (source: ${definition.source.join("/")}, targets: ${definition.targets.join("/")})`,
      );
    }
  }
  validateTriggerCondition(trigger, site, index, violations);
}

/** 選択子が、そのイベントの発生元・対象の持ち方で成立し得るか。 */
function canSelectorMatch(
  definition: EventDefinition,
  role: "SOURCE" | "TARGET",
  selector: TriggerDefinition["sourceSelector"],
  owner: TriggerOwnerKind,
): boolean {
  if (selector === "ANY") {
    return true;
  }
  if (selector === "EFFECT_OWNER" || (selector === "OTHER_ALLY" && owner === "MEMORY")) {
    return false;
  }
  const hasUnit =
    role === "SOURCE"
      ? definition.source.includes("UNIT")
      : definition.targets.some((count) => count !== "NONE");
  if (selector === "SELF") {
    const withoutUnit =
      role === "SOURCE" ? definition.selfWithoutSource : definition.selfWithoutTarget;
    // メモリーは所有ユニットを持たないため、「自身」と一致するユニットは存在しない（R-MEM-04）。
    return (hasUnit && owner === "UNIT") || withoutUnit?.includes(owner) === true;
  }
  const hasSide = role === "SOURCE" && definition.source.includes("SIDE");
  return hasUnit || (hasSide && selector !== "OTHER_ALLY");
}

/**
 * 条件木の`EVENT_PAYLOAD`・`DAMAGE_MAX_HP_RATIO`を、定義内の位置とともに集める。
 * `negated`は、奇数個の`NOT`の内側にあり、条件の成立にはその比較の不成立が要ることを表す。
 */
export function collectPayloadConditions(
  value: unknown,
  path: string,
): readonly PayloadConditionSite[] {
  const found: PayloadConditionSite[] = [];
  const negationPaths: string[] = [];
  walkDefinition(value, path, (node, nodePath) => {
    if (node["kind"] === "NOT") {
      negationPaths.push(`${nodePath}.condition`);
    }
    if (isPayloadCondition(node as { kind: string })) {
      found.push({
        condition: node as unknown as PayloadCondition,
        path: nodePath,
        negated: negationPaths.filter((inner) => nodePath.startsWith(inner)).length % 2 === 1,
      });
    }
  });
  return found;
}

function validateTriggerCondition(
  trigger: TriggerDefinition,
  { targetId, path }: TriggerSite,
  index: CatalogReferenceIndex,
  violations: CatalogIntegrityViolation[],
): void {
  const { eventType, condition } = trigger;
  const conditionPath = `${path}.condition`;
  const payloadConditions = collectPayloadConditions(condition, conditionPath);
  const problems = payloadConditions.flatMap(
    (entry) => findPayloadShapeProblem(entry.condition, entry.path, eventType) ?? [],
  );
  if (problems.length > 0) {
    violations.push(...problems.map((problem) => ({ targetId, ...problem })));
    return;
  }
  const branches = (expandConditionBranches(condition, conditionPath) ?? [[]]).map((branch) => ({
    paths: new Set(branch.map((literal) => literal.path)),
    constraints: payloadConstraintsOf(eventType, branch),
  }));
  const satisfiable = branches.filter(({ constraints }) => isSatisfiable(constraints));
  const undecided = [payloadConstraintsOf(eventType, [])];
  const references = payloadConditions.flatMap((entry) => {
    if (entry.condition.kind !== "EVENT_PAYLOAD") {
      return [];
    }
    const containing = satisfiable.filter(({ paths }) => paths.has(entry.path));
    return findPayloadReferenceProblems(
      entry.condition,
      entry,
      eventType,
      containing.length > 0 ? containing.map(({ constraints }) => constraints) : undecided,
      index,
    );
  });
  if (references.length > 0) {
    violations.push(...references.map((problem) => ({ targetId, ...problem })));
    return;
  }
  if (satisfiable.length === 0) {
    violations.push({
      targetId,
      rule: "TRIGGER_NEVER_SATISFIED",
      message: `${conditionPath}: every branch requires payload values that eventType "${eventType}" cannot carry together, so the trigger can never match`,
    });
  }
}

/** 累計ダメージの更新は、契機のpayloadから実HP減少量を読む（R-EFF-11）。 */
export function validateCounterUpdate(
  { update, path, targetId }: CounterUpdateDeclaration,
  index: CatalogReferenceIndex,
  violations: CatalogIntegrityViolation[],
): void {
  const site: TriggerSite = { targetId, path: `${path}.trigger`, owner: "UNIT" };
  const before = violations.length;
  validateTrigger(update.trigger, site, index, violations);
  if (
    update.kind === "CUMULATIVE_DAMAGE_THRESHOLD" &&
    violations.length === before &&
    resolvePayloadField(update.trigger.eventType, "hitPointDamage") === undefined
  ) {
    violations.push({
      targetId,
      rule: "EVENT_PAYLOAD_UNKNOWN_FIELD",
      message: `${site.path}: CUMULATIVE_DAMAGE_THRESHOLD accumulates hitPointDamage, which eventType "${update.trigger.eventType}" does not carry`,
    });
  }
}
