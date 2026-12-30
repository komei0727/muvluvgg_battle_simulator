import type { AttackDefinition, AttackOrigin } from "../definitions/attack-definition.js";
import {
  attackReferences,
  locateActionReferences,
  type LocatedActionReference,
} from "../definitions/attack-references.js";
import type { EffectActionDefinitionId } from "../definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../definitions/effect-action-definition.js";
import type { EffectSequence } from "../definitions/effect-sequence.js";
import type { TargetReference } from "../definitions/references.js";
import type { TargetSelectorDefinition } from "../definitions/target-selector-definition.js";
import type { TriggerDefinition } from "../definitions/trigger-definition.js";
import {
  createOriginInclusion,
  everyInSelectorTree,
  findRouteMissingOrigin,
  type OriginCoverage,
} from "./attack-origin-coverage.js";
import type { CatalogIntegrityViolation } from "./catalog-integrity-violation.js";
import {
  buildBindingSelectors,
  selectorGuaranteesAtMostOneUnit,
} from "./target-reference-cardinality.js";
import type { TriggerRoute } from "./trigger-routes.js";

type BindingSelectors = ReadonlyMap<string, TargetSelectorDefinition>;

/**
 * 契機の対象は、宣言された全経路で1体のときだけ1体とみなせる。経路の無い契機は別の違反として
 * 報告しているため、ここでは重ねて報告しない。
 */
function triggerAlwaysHasOneTarget(routes: readonly TriggerRoute[]): boolean {
  return routes.every((route) => route.targets.every((count) => count === "ONE"));
}

const includesBase = (area: TargetSelectorDefinition["area"]): boolean =>
  area !== undefined && "includeBase" in area && area.includeBase;

/** 起点が参照する束縛が、盤面によらず高々1体に決まるか。 */
function selectsOneUnit(
  selector: TargetSelectorDefinition | undefined,
  selectors: BindingSelectors,
  routes: readonly TriggerRoute[],
): boolean {
  if (selector === undefined) {
    return false;
  }
  if (selectorGuaranteesAtMostOneUnit(selector)) {
    return true;
  }
  if (selector.fallback !== undefined && !selectsOneUnit(selector.fallback, selectors, routes)) {
    return false;
  }
  if (selector.kind === "TRIGGER_TARGET") {
    return triggerAlwaysHasOneTarget(routes);
  }
  if (selector.kind !== "BINDING_DERIVED") {
    return selector.count === 1;
  }
  if (selector.count === 1) {
    return true;
  }
  const { area, base } = selector;
  const baseIsOne =
    base?.kind === "BINDING"
      ? selectsOneUnit(selectors.get(base.targetBindingId ?? ""), selectors, routes)
      : base?.kind !== "TRIGGER_TARGET" || triggerAlwaysHasOneTarget(routes);
  // 盤面は2行なので、基準と同じ列・基準の前後に居るのは基準自身を除いて高々1体。
  const areaHasOneOther =
    area?.kind === "SAME_COLUMN_AS_BASE" ||
    area?.kind === "DIRECTLY_AHEAD_OF_BASE" ||
    area?.kind === "BEHIND_BASE";
  return baseIsOne && areaHasOneOther && !includesBase(area);
}

/** 起点と対象参照が同じ1体（または同じ束縛）を指すか。 */
function pointsAt(origin: AttackOrigin, reference: TargetReference): boolean {
  switch (origin.kind) {
    case "BINDING":
    case "FIRST_OF_BINDING":
      return reference.kind === "BINDING" && reference.targetBindingId === origin.targetBindingId;
    case "TRIGGER_TARGET_SINGLE":
      return reference.kind === origin.kind || reference.kind === "TRIGGER_TARGET";
    default:
      return reference.kind === origin.kind;
  }
}

/** 人数に上限の無い範囲（全体、または基準を含まない周囲）で、選択順の先頭を起点にできるか。 */
const hasLeadingOrigin = (selector: TargetSelectorDefinition): boolean =>
  everyInSelectorTree(
    selector,
    ({ kind, count, area }) =>
      (kind === "SELECT" && count === "ALL") ||
      (kind === "BINDING_DERIVED" && count === undefined && !includesBase(area)),
  );

/** 参照1件が、起点に対してどういう対象を選ぶか。`undefined`は起点と無関係な選択。 */
function coverageOf(
  { attackType, origin }: AttackDefinition,
  target: TargetReference,
  selectors: BindingSelectors,
  includesOrigin: (targetBindingId: string) => boolean,
): OriginCoverage | undefined {
  const selector = selectors.get(target.targetBindingId ?? "");
  if (pointsAt(origin, target)) {
    if (origin.kind !== "FIRST_OF_BINDING") {
      return "ORIGIN_ONLY";
    }
    return attackType !== "RANGE" || (selector !== undefined && hasLeadingOrigin(selector))
      ? "INCLUDES_ORIGIN"
      : undefined;
  }
  if (selector === undefined || attackType !== "RANGE" || origin.kind === "FIRST_OF_BINDING") {
    return undefined;
  }
  const isRange = everyInSelectorTree(selector, ({ kind, base, count }) =>
    kind === "BINDING_DERIVED"
      ? base !== undefined && pointsAt(origin, base)
      : kind === "SELECT" && count === "ALL",
  );
  if (!isRange) {
    return undefined;
  }
  return includesOrigin(target.targetBindingId ?? "") ? "INCLUDES_ORIGIN" : "MISSES_ORIGIN";
}

const describeOrigin = (origin: AttackOrigin): string =>
  "targetBindingId" in origin ? `${origin.kind} "${origin.targetBindingId}"` : origin.kind;

const describeTarget = ({ target }: LocatedActionReference): string =>
  target.targetBindingId === undefined ? target.kind : `"${target.targetBindingId}"`;

/** 起点・種別と、所属する参照の対象の矛盾を1件だけ返す（後続の矛盾は最初の誤りの言い換えになるため）。 */
function findTargetProblem(
  attack: AttackDefinition,
  references: readonly LocatedActionReference[],
  sequence: EffectSequence,
  triggers: readonly TriggerDefinition[],
  selectors: BindingSelectors,
  routes: readonly TriggerRoute[],
  at: (reference: LocatedActionReference) => string,
): Omit<CatalogIntegrityViolation, "targetId"> | undefined {
  const { attackType, origin } = attack;
  const mismatch = (message: string) => ({ rule: "ATTACK_TARGET_MISMATCH" as const, message });
  if (
    origin.kind === "BINDING" &&
    !selectsOneUnit(selectors.get(origin.targetBindingId), selectors, routes)
  ) {
    return {
      rule: "ATTACK_ORIGIN_NOT_SINGLE",
      message: `origin ${describeOrigin(origin)} does not always select one unit`,
    };
  }
  if (attackType === "MULTIPLE" && origin.kind !== "FIRST_OF_BINDING") {
    return mismatch("a MULTIPLE attack needs the first unit of its own selection as origin");
  }
  if (attackType === "SINGLE" && origin.kind === "FIRST_OF_BINDING") {
    return mismatch("a SINGLE attack cannot take its origin from a selection of several units");
  }
  const originSelector =
    origin.kind === "FIRST_OF_BINDING" ? selectors.get(origin.targetBindingId) : undefined;
  const includesOrigin = createOriginInclusion(sequence, triggers, origin);
  const coverageByPath = new Map<string, OriginCoverage>();
  for (const reference of references) {
    const coverage = coverageOf(attack, reference.target, selectors, includesOrigin);
    if (coverage === undefined) {
      return mismatch(
        `${at(reference)} targets ${describeTarget(reference)}, which does not fit a ${attackType} attack with the origin ${describeOrigin(origin)}`,
      );
    }
    coverageByPath.set(reference.path, coverage);
  }
  if (
    attackType === "MULTIPLE" &&
    originSelector !== undefined &&
    !everyInSelectorTree(originSelector, ({ count }) => typeof count === "number" && count >= 2)
  ) {
    return mismatch(
      `${describeOrigin(origin)} does not select a fixed number of two or more units`,
    );
  }
  if (attackType === "RANGE" && [...coverageByPath.values()].every((c) => c === "ORIGIN_ONLY")) {
    return mismatch("a RANGE attack needs at least one reference that targets a range");
  }
  const missing = findRouteMissingOrigin(sequence.steps, coverageByPath);
  const missingReference = references.find((reference) => reference.path === missing);
  return missingReference === undefined
    ? undefined
    : {
        rule: "ATTACK_ORIGIN_NOT_ATTACKED",
        message: `the origin ${describeOrigin(origin)} is not guaranteed to be attacked on the route through ${at(missingReference)}`,
      };
}

/**
 * 攻撃定義とDAMAGE参照を照合する。`path`は定義内での
 * EffectSequenceの位置、`triggers`と`routes`は宣言された契機と、その成立し得る経路（契機の無いスキルでは空）。
 */
export function validateSequenceAttacks(
  sequence: EffectSequence,
  path: string,
  targetId: string,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  triggers: readonly TriggerDefinition[],
  routes: readonly TriggerRoute[],
  violations: CatalogIntegrityViolation[],
): void {
  const at = (reference: LocatedActionReference): string => `${path}.${reference.path}`;
  const singleAttackKeys = new Set(
    (sequence.attacks ?? [])
      .filter(({ attackType }) => attackType === "SINGLE")
      .map((attack) => attack.attackKey),
  );
  for (const located of locateActionReferences(sequence.steps)) {
    const { effectActionDefinitionId, attackKey } = located.reference;
    const effectAction = effectActions.get(effectActionDefinitionId);
    // R-SKL-03: 足すヒット数は対象ごとに使用者の所持数から決めるため、対象が複数いると
    // 所持数より多くのヒットが足される。
    if (
      effectAction?.kind === "DAMAGE" &&
      effectAction.payload.selfMarkerHits !== undefined &&
      (attackKey === undefined || !singleAttackKeys.has(attackKey))
    ) {
      violations.push({
        targetId,
        rule: "SELF_MARKER_HITS_ON_MULTIPLE_TARGETS",
        message: `${at(located)}: DAMAGE "${effectActionDefinitionId}" declares selfMarkerHits, which only an attack of attackType SINGLE can use`,
      });
    }
    // 対象が`SELF`のDAMAGEはHPコストであり、攻撃ではない（R-ATM-02）。
    const isAttack = effectAction?.kind === "DAMAGE" && located.target.kind !== "SELF";
    if (isAttack && attackKey === undefined) {
      violations.push({
        targetId,
        rule: "DAMAGE_WITHOUT_ATTACK_KEY",
        message: `${at(located)}: DAMAGE "${effectActionDefinitionId}" does not name the attack it belongs to (attackKey)`,
      });
    }
    if (!isAttack && attackKey !== undefined) {
      violations.push({
        targetId,
        rule: "ATTACK_KEY_ON_NON_ATTACK",
        message: `${at(located)}: attackKey "${attackKey}" is set on "${effectActionDefinitionId}", which is not a DAMAGE against a target`,
      });
    }
  }

  const selectors = buildBindingSelectors(sequence.targetBindings);
  const byKey = attackReferences(sequence.steps);
  for (const attack of sequence.attacks ?? []) {
    const label = `${path}.attacks "${attack.attackKey}"`;
    const references = byKey.get(attack.attackKey) ?? [];
    if (references.length === 0) {
      violations.push({
        targetId,
        rule: "UNUSED_ATTACK_DEFINITION",
        message: `${label}: no DAMAGE reference belongs to this attack`,
      });
      continue;
    }
    // 攻撃でない参照は上で報告済みなので、対象の矛盾としては数えない。
    const damages = references.filter(({ target }) => target.kind !== "SELF");
    const repeatsOf = ({ enclosing }: LocatedActionReference): string =>
      enclosing
        .filter(({ kind }) => kind === "REPEAT")
        .map((repeat) => repeat.path)
        .join(" > ");
    if (new Set(damages.map(repeatsOf)).size > 1) {
      violations.push({
        targetId,
        rule: "ATTACK_CROSSES_REPEAT_BOUNDARY",
        message: `${label}: its references sit in different REPEAT steps (${damages.map(at).join(", ")})`,
      });
    }
    for (const [key, members] of Map.groupBy(damages, (d) => d.reference.blindnessGroupKey)) {
      if (key !== undefined && members.length === 1) {
        violations.push({
          targetId,
          rule: "BLINDNESS_GROUP_NOT_SHARED",
          message: `${label}: blindnessGroupKey "${key}" is set only on ${at(members[0]!)}, so no other reference shares its blindness result`,
        });
      }
    }
    const problem = findTargetProblem(attack, damages, sequence, triggers, selectors, routes, at);
    if (problem !== undefined) {
      violations.push({
        targetId,
        rule: problem.rule,
        message: `${label}: ${problem.message}`,
      });
    }
  }
}
