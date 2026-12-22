import type { EffectActionDefinitionId } from "./catalog-ids.js";
import type { EffectActionDefinition } from "./effect-action-definition.js";
import type { EffectStepDefinition } from "./effect-sequence.js";
import { collectEffectActionReferences, someEffectStep } from "./effect-step-walk.js";

type EffectActions = ReadonlyMap<string, EffectActionDefinition>;

/**
 * R-ATM-02（`SkillUseStarting.isAttack`）: スキルが攻撃を含むかを、条件評価も乱数消費も
 * 行わずに定義構造だけから決める。`SkillUseStarting`は対象束縛より前に発行されるため、
 * 分岐の成否を待たず`BRANCH`／`RANDOM_BRANCH`／`REPEAT`の内側も「攻撃し得る」とみなす。
 * 対象が`SELF`の`DAMAGE`はHPコスト（自傷）であり攻撃ではないため数えない。
 */
export function containsAttack(
  steps: readonly EffectStepDefinition[],
  effectActions: EffectActions,
): boolean {
  return someEffectStep(
    steps,
    (step) =>
      step.kind === "ACTION" &&
      step.target.kind !== "SELF" &&
      step.actions.some(
        (action) => effectActions.get(action.effectActionDefinitionId)?.kind === "DAMAGE",
      ),
  );
}

interface AttackAnalysis {
  readonly isAttack: boolean;
  readonly referenced: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition | undefined>;
}

const analysisBySteps = new WeakMap<readonly EffectStepDefinition[], AttackAnalysis>();

/**
 * EffectSequence全体の`containsAttack`。カタログ読込時に求めた値を戦闘中も使い、読込時の
 * 整合性検査とイベント生成の判定を一致させる。同じstep列でも参照先の定義が差し替わっていれば
 * 求め直す（カタログの差し替えや、効果定義だけを替えた盤面で古い値を返さないため）。
 */
export function sequenceContainsAttack(
  steps: readonly EffectStepDefinition[],
  effectActions: EffectActions,
): boolean {
  const known = analysisBySteps.get(steps);
  if (
    known !== undefined &&
    [...known.referenced].every(([id, definition]) => effectActions.get(id) === definition)
  ) {
    return known.isAttack;
  }
  const isAttack = containsAttack(steps, effectActions);
  const referenced = new Map(
    collectEffectActionReferences(steps).map(({ effectActionDefinitionId }) => [
      effectActionDefinitionId,
      effectActions.get(effectActionDefinitionId),
    ]),
  );
  analysisBySteps.set(steps, { isAttack, referenced });
  return isAttack;
}
