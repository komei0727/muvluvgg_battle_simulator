import type { AttackKey } from "./catalog-ids.js";
import type { EffectActionReference, EffectStepDefinition } from "./effect-sequence.js";
import { EFFECT_STEP_ROOT_PATH, effectStepChildSteps } from "./effect-step-walk.js";
import type { TargetReference } from "./references.js";

/** 参照を囲む分岐・繰り返し。`childPath`は、その中のどの腕・どの列に居るかを示す。 */
export interface EnclosingStep {
  readonly kind: Exclude<EffectStepDefinition["kind"], "ACTION">;
  readonly path: string;
  readonly childPath: string;
}

/** 効果参照1件の定義内の位置。同じ効果定義IDを複数回参照していても、`path`で区別できる。 */
export interface LocatedActionReference {
  readonly path: string;
  readonly target: TargetReference;
  readonly reference: EffectActionReference;
  /** 外側から順。 */
  readonly enclosing: readonly EnclosingStep[];
}

export function locateActionReferences(
  steps: readonly EffectStepDefinition[],
): readonly LocatedActionReference[] {
  const located: LocatedActionReference[] = [];
  const visit = (
    list: readonly EffectStepDefinition[],
    listPath: string,
    enclosing: readonly EnclosingStep[],
  ): void => {
    list.forEach((step, index) => {
      const path = `${listPath}[${index}]`;
      if (step.kind === "ACTION") {
        step.actions.forEach((reference, position) => {
          located.push({
            path: `${path}.actions[${position}]`,
            target: step.target,
            reference,
            enclosing,
          });
        });
        return;
      }
      for (const child of effectStepChildSteps(step)) {
        const childPath = `${path}.${child.pathSegment}`;
        visit(child.steps, childPath, [...enclosing, { kind: step.kind, path, childPath }]);
      }
    });
  };
  visit(steps, EFFECT_STEP_ROOT_PATH, []);
  return located;
}

const referencesBySteps = new WeakMap<
  readonly EffectStepDefinition[],
  ReadonlyMap<AttackKey, readonly LocatedActionReference[]>
>();

/**
 * 攻撃ごとのDAMAGE参照の位置と、それを囲む分岐・繰り返し。定義だけで決まるため、
 * カタログ読込時の検証で一度求めた結果を戦闘中も読み取り専用で使う。
 */
export function attackReferences(
  steps: readonly EffectStepDefinition[],
): ReadonlyMap<AttackKey, readonly LocatedActionReference[]> {
  const known = referencesBySteps.get(steps);
  if (known !== undefined) {
    return known;
  }
  const byKey = new Map<AttackKey, LocatedActionReference[]>();
  for (const located of locateActionReferences(steps)) {
    const { attackKey } = located.reference;
    if (attackKey !== undefined) {
      byKey.set(attackKey, [...(byKey.get(attackKey) ?? []), located]);
    }
  }
  referencesBySteps.set(steps, byKey);
  return byKey;
}
