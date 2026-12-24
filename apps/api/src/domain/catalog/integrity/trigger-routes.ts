import {
  findEventDefinition,
  type EventTargetCount,
  type TriggerSkillUseState,
} from "../definitions/catalog-event-types.js";
import type { EventUnitRole } from "../definitions/event-unit-role.js";
import type { TriggerDefinition } from "../definitions/trigger-definition.js";
import type { CatalogReferenceIndex, CounterUpdateDeclaration } from "./catalog-reference-index.js";
import {
  admits,
  expandConditionBranches,
  isSatisfiable,
  payloadConstraintsOf,
  type PayloadConstraints,
} from "./condition-branches.js";

/** 契機が成立し得る1つの発行経路と、そこから解決中のスキルが参照できる情報。 */
export interface TriggerRoute {
  readonly hasSourceUnit: boolean;
  readonly targets: readonly EventTargetCount[];
  readonly skillUse: TriggerSkillUseState;
  /** 契機イベント自身が持つ役割。カウンター更新を挟むと、原因イベントのpayloadは届かない。 */
  readonly unitRoles: readonly EventUnitRole[];
}

/**
 * 契機の条件を満たし得る組ごとの、payloadの取り得る値。展開できない条件では絞り込まず、
 * イベント定義だけの1組を返す。
 */
export function satisfiableConstraints(trigger: TriggerDefinition): readonly PayloadConstraints[] {
  return (expandConditionBranches(trigger.condition, "condition") ?? [[]])
    .map((branch) => payloadConstraintsOf(trigger.eventType, branch))
    .filter(isSatisfiable);
}

/** `RuntimeCounterChanged`の契機が監視し得る更新定義か。 */
export function matchesCounterUpdate(
  { update, skillDefinitionId }: CounterUpdateDeclaration,
  constraints: PayloadConstraints,
): boolean {
  const skillConstraint = constraints.get("skillDefinitionId");
  return (
    admits(constraints.get("counter"), update.counter) &&
    admits(constraints.get("scope"), update.scope) &&
    (skillDefinitionId === undefined
      ? skillConstraint === undefined
      : admits(skillConstraint, skillDefinitionId))
  );
}

/**
 * `sourceSelector: SELF`なら更新の所有者は契機を宣言するスキルの所有者に限られる。効果の
 * 寿命が持つ更新は、どのユニットが付与した効果でも所有者になり得るため絞り込まない。
 */
function isOwnedByDeclarer(
  { skillDefinitionId }: CounterUpdateDeclaration,
  trigger: TriggerDefinition,
  declaringSkillId: string | undefined,
  index: CatalogReferenceIndex,
): boolean {
  if (
    trigger.sourceSelector !== "SELF" ||
    skillDefinitionId === undefined ||
    declaringSkillId === undefined
  ) {
    return true;
  }
  return index.skillsOfSameOwner.get(declaringSkillId)?.has(skillDefinitionId) ?? true;
}

/**
 * 契機が成立し得る発行経路を列挙する。`RuntimeCounterChanged`は対象とスキル使用を更新の原因
 * イベントから引き継ぐため、該当する全更新定義の契機をさかのぼって求める。
 */
export function triggerRoutes(
  trigger: TriggerDefinition,
  index: CatalogReferenceIndex,
  declaringSkillId?: string,
  visited: ReadonlySet<CounterUpdateDeclaration> = new Set(),
): readonly TriggerRoute[] {
  const definition = findEventDefinition(trigger.eventType);
  if (definition === undefined || definition.trigger.kind !== "ALLOWED") {
    return [];
  }
  const branches = satisfiableConstraints(trigger);
  if (trigger.eventType === "RuntimeCounterChanged") {
    const matching = index.counterUpdates.filter(
      (declaration) =>
        !visited.has(declaration) &&
        isOwnedByDeclarer(declaration, trigger, declaringSkillId, index) &&
        branches.some((constraints) => matchesCounterUpdate(declaration, constraints)),
    );
    return matching.flatMap((declaration) =>
      counterUpdateRoutes(declaration, index, new Set([...visited, declaration])),
    );
  }
  const common = {
    hasSourceUnit: definition.source.includes("UNIT"),
    targets: definition.targets,
    unitRoles: Object.keys(definition.unitRoles ?? {}) as EventUnitRole[],
  };
  const { routes } = definition.trigger;
  if (routes === undefined) {
    return branches.length === 0 ? [] : [{ ...common, skillUse: definition.skillUse }];
  }
  return Object.entries(routes.skillUseByValue)
    .filter(([value]) => branches.some((branch) => admits(branch.get(routes.field), value)))
    .map(([, skillUse]) => ({ ...common, skillUse }));
}

function counterUpdateRoutes(
  { update, skillDefinitionId }: CounterUpdateDeclaration,
  index: CatalogReferenceIndex,
  visited: ReadonlySet<CounterUpdateDeclaration>,
): readonly TriggerRoute[] {
  const causes = triggerRoutes(update.trigger, index, skillDefinitionId, visited);
  const common = { hasSourceUnit: true, unitRoles: [] };
  switch (update.scope) {
    case "SKILL_RUNTIME":
      return causes.map(({ targets, skillUse }) => ({ ...common, targets, skillUse }));
    case "EFFECT_SEQUENCE":
      // 更新の所有者自身のスキル使用に属し、その効果処理の中でだけ発行される。
      return causes.map(() => ({ ...common, targets: ["NONE"], skillUse: "SETTLED" }));
    default:
      return causes.map(({ skillUse }) => ({ ...common, targets: ["NONE"], skillUse }));
  }
}
