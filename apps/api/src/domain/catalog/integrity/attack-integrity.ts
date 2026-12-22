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
import type { CatalogIntegrityViolation } from "./catalog-integrity-violation.js";
import {
  buildBindingSelectors,
  selectorGuaranteesAtMostOneUnit,
} from "./target-reference-cardinality.js";
import type { TriggerRoute } from "./trigger-routes.js";

type BindingSelectors = ReadonlyMap<string, TargetSelectorDefinition>;

/** 所属する攻撃が指定されていないDAMAGE参照。旧定義の読込を続けるため、違反ではなく一覧で返す。 */
export interface UnattributedDamageReference {
  readonly path: string;
  readonly effectActionDefinitionId: EffectActionDefinitionId;
}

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

function everyInTree(
  selector: TargetSelectorDefinition,
  predicate: (candidate: TargetSelectorDefinition) => boolean,
): boolean {
  return (
    predicate(selector) &&
    (selector.fallback === undefined || everyInTree(selector.fallback, predicate))
  );
}

/** 人数に上限の無い範囲（全体、または基準を含まない周囲）で、選択順の先頭を起点にできるか。 */
const hasLeadingOrigin = (selector: TargetSelectorDefinition): boolean =>
  everyInTree(
    selector,
    ({ kind, count, area }) =>
      (kind === "SELECT" && count === "ALL") ||
      (kind === "BINDING_DERIVED" && count === undefined && !includesBase(area)),
  );

/** 範囲攻撃の参照1件が、起点に対してどういう対象を選ぶか。`undefined`は起点と無関係な選択。 */
function rangeCoverage(
  origin: AttackOrigin,
  target: TargetReference,
  selectors: BindingSelectors,
): { readonly isRange: boolean; readonly hasOrigin: boolean } | undefined {
  const selector =
    target.kind === "BINDING" ? selectors.get(target.targetBindingId ?? "") : undefined;
  if (pointsAt(origin, target)) {
    if (origin.kind !== "FIRST_OF_BINDING") {
      return { isRange: false, hasOrigin: true };
    }
    return selector !== undefined && hasLeadingOrigin(selector)
      ? { isRange: true, hasOrigin: true }
      : undefined;
  }
  if (selector === undefined || origin.kind === "FIRST_OF_BINDING") {
    return undefined;
  }
  if (selector.kind === "BINDING_DERIVED") {
    return selector.base !== undefined && pointsAt(origin, selector.base)
      ? { isRange: true, hasOrigin: includesBase(selector.area) }
      : undefined;
  }
  if (selector.kind !== "SELECT" || selector.count !== "ALL") {
    return undefined;
  }
  const excludesOrigin = selector.filters.some(
    (filter) => filter.kind === "EXCLUDE_RESOLVED_UNIT" && pointsAt(origin, filter.reference),
  );
  return { isRange: true, hasOrigin: !excludesOrigin };
}

const describeOrigin = (origin: AttackOrigin): string =>
  "targetBindingId" in origin ? `${origin.kind} "${origin.targetBindingId}"` : origin.kind;

const describeTarget = ({ target }: LocatedActionReference): string =>
  target.targetBindingId === undefined ? target.kind : `"${target.targetBindingId}"`;

/** 起点・種別と、所属する参照の対象の矛盾を1件だけ返す（後続の矛盾は最初の誤りの言い換えになるため）。 */
function findTargetProblem(
  { attackType, origin }: AttackDefinition,
  references: readonly LocatedActionReference[],
  selectors: BindingSelectors,
  routes: readonly TriggerRoute[],
  at: (reference: LocatedActionReference) => string,
): Omit<CatalogIntegrityViolation, "targetId"> | undefined {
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
  if (attackType !== "RANGE") {
    const stray = references.find(({ target }) => !pointsAt(origin, target));
    if (stray !== undefined) {
      return mismatch(
        `${at(stray)} targets ${describeTarget(stray)}, not the origin ${describeOrigin(origin)} of this ${attackType} attack`,
      );
    }
    const selector =
      origin.kind === "FIRST_OF_BINDING" ? selectors.get(origin.targetBindingId) : undefined;
    return selector !== undefined &&
      !everyInTree(selector, ({ count }) => typeof count === "number" && count >= 2)
      ? mismatch(`${describeOrigin(origin)} does not select a fixed number of two or more units`)
      : undefined;
  }
  let hasRange = false;
  let hasOrigin = false;
  for (const reference of references) {
    const coverage = rangeCoverage(origin, reference.target, selectors);
    if (coverage === undefined) {
      return mismatch(
        `${at(reference)} targets ${describeTarget(reference)}, which is not a range around the origin ${describeOrigin(origin)}`,
      );
    }
    hasRange ||= coverage.isRange;
    hasOrigin ||= coverage.hasOrigin;
  }
  if (!hasRange) {
    return mismatch("a RANGE attack needs at least one reference that targets a range");
  }
  return hasOrigin
    ? undefined
    : {
        rule: "ATTACK_ORIGIN_NOT_ATTACKED",
        message: `the origin ${describeOrigin(origin)} is not targeted by any reference of this attack`,
      };
}

/**
 * 攻撃定義とDAMAGE参照を照合し、所属の無いDAMAGE参照を返す。`path`は定義内での
 * EffectSequenceの位置、`routes`は契機の成立し得る経路（契機の無いスキルでは空）。
 */
export function validateSequenceAttacks(
  sequence: EffectSequence,
  path: string,
  targetId: string,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  routes: readonly TriggerRoute[],
  violations: CatalogIntegrityViolation[],
): readonly UnattributedDamageReference[] {
  const at = (reference: LocatedActionReference): string => `${path}.${reference.path}`;
  const unattributed: UnattributedDamageReference[] = [];
  for (const located of locateActionReferences(sequence.steps)) {
    const { effectActionDefinitionId, attackKey } = located.reference;
    // 対象が`SELF`のDAMAGEはHPコストであり、攻撃ではない（R-ATM-02）。
    const isAttack =
      effectActions.get(effectActionDefinitionId)?.kind === "DAMAGE" &&
      located.target.kind !== "SELF";
    if (isAttack && attackKey === undefined) {
      unattributed.push({ path: at(located), effectActionDefinitionId });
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
    const problem = findTargetProblem(attack, damages, selectors, routes, at);
    if (problem !== undefined) {
      violations.push({
        targetId,
        rule: problem.rule,
        message: `${label}: ${problem.message}`,
      });
    }
  }
  return unattributed;
}
