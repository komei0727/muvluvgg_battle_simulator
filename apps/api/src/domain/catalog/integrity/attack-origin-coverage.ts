import type { AttackOrigin } from "../definitions/attack-definition.js";
import type { EffectSequence, EffectStepDefinition } from "../definitions/effect-sequence.js";
import { EFFECT_STEP_ROOT_PATH, effectStepChildSteps } from "../definitions/effect-step-walk.js";
import type { TargetSelectorDefinition } from "../definitions/target-selector-definition.js";
import type { TriggerDefinition } from "../definitions/trigger-definition.js";
import type { TargetReference } from "../definitions/references.js";
import type { ConditionDefinition } from "../definitions/condition-definition.js";
import { expandConditionBranches } from "./condition-branches.js";
import { buildBindingSelectors, selectorTreeSome } from "./target-reference-cardinality.js";

type Side = TargetSelectorDefinition["side"];

/**
 * 参照1件の選択と起点の関係。`MISSES_ORIGIN`は、起点を含むと定義だけでは保証できない選択も含む。
 */
export type OriginCoverage = "ORIGIN_ONLY" | "INCLUDES_ORIGIN" | "MISSES_ORIGIN";

export const everyInSelectorTree = (
  selector: TargetSelectorDefinition,
  predicate: (candidate: TargetSelectorDefinition) => boolean,
): boolean => !selectorTreeSome(selector, (candidate) => !predicate(candidate));

/** 宣言された全契機で同じ陣営に決まるときだけ、契機が指す1体の陣営が分かる。 */
function triggerSide(
  triggers: readonly TriggerDefinition[],
  field: "sourceSelector" | "targetSelector",
): Side {
  const sides = triggers.map((trigger): Side => {
    switch (trigger[field]) {
      case "SELF":
      case "ALLY":
      case "OTHER_ALLY":
        return "ALLY";
      case "ENEMY":
        return "ENEMY";
      default:
        return undefined;
    }
  });
  return sides.every((side) => side === sides[0]) ? sides[0] : undefined;
}

/**
 * 起点を選んだ条件と、範囲を選ぶ条件を比べる。起点が解決までに戦闘不能になる場合は盤面で
 * 決まるため、ここでは扱わない。
 */
export function createOriginInclusion(
  { targetBindings }: EffectSequence,
  triggers: readonly TriggerDefinition[],
  origin: AttackOrigin,
): (targetBindingId: string) => boolean {
  const selectors = buildBindingSelectors(targetBindings);
  const evaluatedLate = new Set<string>(
    targetBindings
      .filter(({ evaluation }) => evaluation === "ON_FIRST_REFERENCE")
      .map(({ targetBindingId }) => targetBindingId),
  );
  const sideOfReference = (reference: Pick<TargetReference, "kind" | "targetBindingId">): Side => {
    switch (reference.kind) {
      case "SELF":
        return "ALLY";
      case "BINDING": {
        const selector = selectors.get(reference.targetBindingId ?? "");
        return selector === undefined ? undefined : sideOfSelector(selector);
      }
      case "TRIGGER_SOURCE":
        return triggerSide(triggers, "sourceSelector");
      case "TRIGGER_TARGET":
      case "TRIGGER_TARGET_SINGLE":
        return triggerSide(triggers, "targetSelector");
      default:
        return undefined;
    }
  };
  // 範囲は基準と同じ陣営の盤面から選ぶ（R-TGT-04〜06）。
  const ownSideOf = (selector: TargetSelectorDefinition): Side => {
    if (selector.side !== undefined && selector.side !== "ALL") {
      return selector.side;
    }
    switch (selector.kind) {
      case "SELECT":
        return undefined;
      case "BINDING_DERIVED":
        return selector.base === undefined ? undefined : sideOfReference(selector.base);
      default:
        return sideOfReference({ kind: selector.kind });
    }
  };
  const sideOfSelector = (selector: TargetSelectorDefinition): Side => {
    const side = ownSideOf(selector);
    return everyInSelectorTree(selector, (candidate) => ownSideOf(candidate) === side)
      ? side
      : undefined;
  };

  const originBindingId = "targetBindingId" in origin ? origin.targetBindingId : undefined;
  const originSelector = selectors.get(originBindingId ?? "");
  const originSide =
    origin.kind === "FIRST_OF_BINDING"
      ? undefined
      : sideOfReference(
          origin.kind === "BINDING"
            ? { kind: "BINDING", targetBindingId: origin.targetBindingId }
            : { kind: origin.kind },
        );
  const everyOriginSelection = (
    predicate: (candidate: TargetSelectorDefinition) => boolean,
  ): boolean => originSelector !== undefined && everyInSelectorTree(originSelector, predicate);

  return (targetBindingId) => {
    const selector = selectors.get(targetBindingId);
    // 同じ条件でも、選ぶ時点が違えば結果が変わり得る。
    const selectedTogether =
      !evaluatedLate.has(targetBindingId) && !evaluatedLate.has(originBindingId ?? "");
    return (
      selector !== undefined &&
      everyInSelectorTree(
        selector,
        ({ side, count, area, filters, includeDefeated }) =>
          (count === undefined || count === "ALL") &&
          (area === undefined || ("includeBase" in area && area.includeBase === true)) &&
          (side === undefined || side === "ALL" || side === originSide) &&
          (includeDefeated ||
            originSelector === undefined ||
            everyOriginSelection((candidate) => !candidate.includeDefeated)) &&
          filters.every((filter) => {
            const condition = JSON.stringify(filter);
            return (
              selectedTogether &&
              everyOriginSelection((candidate) =>
                candidate.filters.some((other) => JSON.stringify(other) === condition),
              )
            );
          }),
      )
    );
  };
}

/** 実行経路の集まり。攻撃しない経路と、起点を含まずに攻撃する経路（最初の参照の位置）が残るか。 */
interface RouteOutcomes {
  readonly canSkip: boolean;
  readonly missing: string | undefined;
}

const SKIPPED: RouteOutcomes = { canSkip: true, missing: undefined };

const either = (left: RouteOutcomes, right: RouteOutcomes): RouteOutcomes => ({
  canSkip: left.canSkip || right.canSkip,
  missing: left.missing ?? right.missing,
});

/** 定数だけで決まる条件では、成立・不成立の一方が起こり得ない。 */
function canBe(condition: ConditionDefinition, result: boolean): boolean {
  return expandConditionBranches(condition, "condition", !result)?.length !== 0;
}

/** 前後の一方でも起点を攻撃すれば、その経路は起点を含む。 */
function inOrder(left: RouteOutcomes, right: RouteOutcomes): RouteOutcomes {
  const leftOnly = right.canSkip || right.missing !== undefined ? left.missing : undefined;
  const rightOnly = left.canSkip ? right.missing : undefined;
  return { canSkip: left.canSkip && right.canSkip, missing: leftOnly ?? rightOnly };
}

/**
 * 起点を攻撃せずに他の対象だけを攻撃し得る経路があれば、その経路の参照の位置を返す。
 * 定数の条件と0・1の確率で実行されないと決まる経路は除く。条件どうしの相関は見ず、それぞれ独立に成否が変わるものとして扱う。
 */
export function findRouteMissingOrigin(
  steps: readonly EffectStepDefinition[],
  coverageByPath: ReadonlyMap<string, OriginCoverage>,
): string | undefined {
  const outcomesOf = (list: readonly EffectStepDefinition[], listPath: string): RouteOutcomes =>
    list.map((step, index) => stepOutcomes(step, `${listPath}[${index}]`)).reduce(inOrder, SKIPPED);

  const stepOutcomes = (step: EffectStepDefinition, path: string): RouteOutcomes => {
    if (step.kind === "ACTION") {
      if (!canBe(step.stepCondition, true) || !canBe(step.targetCondition, true)) {
        return SKIPPED;
      }
      const outcomes = step.actions
        .map((action, position): RouteOutcomes => {
          const actionPath = `${path}.actions[${position}]`;
          const coverage = coverageByPath.get(actionPath);
          if (coverage === undefined) {
            return SKIPPED;
          }
          // 対象ごとの条件は、起点だけを外して残りの対象を攻撃させ得る。
          const filtered = canBe(step.targetCondition, false) || action.hitCondition !== undefined;
          const misses =
            coverage === "MISSES_ORIGIN" || (coverage === "INCLUDES_ORIGIN" && filtered);
          return { canSkip: filtered, missing: misses ? actionPath : undefined };
        })
        .reduce(inOrder, SKIPPED);
      return canBe(step.stepCondition, false) ? either(outcomes, SKIPPED) : outcomes;
    }
    const children = effectStepChildSteps(step).map((child) =>
      outcomesOf(child.steps, `${path}.${child.pathSegment}`),
    );
    switch (step.kind) {
      case "REPEAT":
        return children.reduce(inOrder, SKIPPED);
      case "BRANCH":
        return children.filter((_, arm) => canBe(step.condition, arm === 0)).reduce(either);
      case "RANDOM_BRANCH":
        return step.mode === "WEIGHTED_ONE"
          ? children.filter((_, arm) => step.branches[arm]?.weight !== 0).reduce(either)
          : children
              .map((child, arm) => {
                const probability = step.branches[arm]?.probability;
                if (probability === 0) {
                  return SKIPPED;
                }
                return probability === 1 ? child : either(child, SKIPPED);
              })
              .reduce(inOrder, SKIPPED);
    }
  };

  return outcomesOf(steps, EFFECT_STEP_ROOT_PATH).missing;
}
