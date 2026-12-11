import type { EffectActionDefinitionId } from "../definitions/catalog-ids.js";
import type { ConditionDefinition } from "../definitions/condition-definition.js";
import type { EffectActionDefinition } from "../definitions/effect-action-definition.js";
import type {
  EffectActionHitCondition,
  EffectSequence,
  EffectStepDefinition,
} from "../definitions/effect-sequence.js";
import {
  collectEffectActionReferences,
  collectEffectSteps,
  EFFECT_STEP_ROOT_PATH,
  effectStepChildSteps,
} from "../definitions/effect-step-walk.js";
import type { CatalogIntegrityViolation } from "./catalog-integrity-violation.js";
import { durationOf } from "./effect-action-inspection.js";
import { conditionUsesGrantedBy } from "./condition-inspection.js";
import {
  collectBranchNegatedIsAlivePaths,
  collectBranchTargetStateUnboundedReferencePaths,
  collectMixedStepTargetSetConditionPaths,
  stepsUseGrantedBy,
} from "./effect-step-inspection.js";
import {
  buildBindingSelectors,
  targetReferenceIsSingleUnit,
} from "./target-reference-cardinality.js";

/**
 * 1つの`EffectSequence`（Skillの`resolution`/`chargeRelease`、Memoryの
 * `triggeredEffects[].effectSequence`）に対して同じ規則で行う検証。Skill側と
 * Memory側の双方から呼ばれる。
 */

export function validateEffectActionReferences(
  steps: readonly EffectStepDefinition[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  targetId: string,
  violations: CatalogIntegrityViolation[],
): void {
  for (const ref of collectEffectActionReferences(steps)) {
    if (!effectActions.has(ref.effectActionDefinitionId)) {
      violations.push({
        targetId,
        rule: "DANGLING_REFERENCE",
        message: `references undefined EffectActionDefinition "${ref.effectActionDefinitionId}"`,
      });
    }
  }
}

/**
 * `TARGET_HAS_EFFECT.effectActionDefinitionIds`が実在の`EffectActionDefinition`を
 * 指しているかを、条件を置けるすべての位置（Skillの`triggers[]`／
 * `counterUpdates[].trigger`／`activationCondition`／EffectSequence内のstep条件、
 * Memoryの`trigger`／EffectSequence、`DurationDefinition`の`expiration.conditions`と
 * `counterUpdates[].trigger.condition`）で検証する。存在しないIDを指す条件は実行時に
 * 一切一致しないsilent no-opになるため、`EFFECT_IMMUNITY`/`REMOVE_EFFECTS`の
 * payload参照と同じ`DANGLING_REFERENCE`で拒否する。
 */
/**
 * R-SKL-06 #4a: `actions[].hitCondition.effectActionDefinitionIds`は、同じ
 * EffectSequenceの定義順（先行順走査）でその参照より前に現れるDAMAGEを指さなければ
 * ならない。後ろにしか無いDAMAGEや非DAMAGEを指す条件は実行時に常に不成立となり、
 * 付与が黙って消えるため、ロード時点で拒否する。BRANCHの別枝のように実際には
 * 先行しない経路でも、定義順で前にあれば受理する（どの枝のDAMAGEかを列挙するのは
 * 定義側の責務で、実行時は解決済みの命中履歴だけを見る）。
 */
export function validateHitConditionReferences(
  steps: readonly EffectStepDefinition[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  ownerId: string,
  violations: CatalogIntegrityViolation[],
  options: { readonly hasTriggeringSkillUse: boolean },
): void {
  const preceding = new Set<EffectActionDefinitionId>();
  for (const ref of collectEffectActionReferences(steps)) {
    // `TRIGGER_SKILL_USE`は契機となったスキル使用の命中を参照するため、契機を持たない
    // AS／EX／Memoryでは常に不成立になり、付与が黙って消える。ロード時点で拒否する。
    if (
      ref.hitCondition !== undefined &&
      "scope" in ref.hitCondition &&
      !options.hasTriggeringSkillUse
    ) {
      violations.push({
        targetId: ownerId,
        rule: "UNSUPPORTED_HIT_CONDITION_SCOPE",
        message: `hitCondition.scope "${ref.hitCondition.scope}" of "${ref.effectActionDefinitionId}" is only supported in a PS`,
      });
    }
    for (const referencedId of hitConditionDamageIds(ref.hitCondition)) {
      const referenced = effectActions.get(referencedId);
      if (referenced === undefined) {
        violations.push({
          targetId: ownerId,
          rule: "DANGLING_REFERENCE",
          message: `hitCondition.effectActionDefinitionIds references undefined EffectActionDefinition "${referencedId}"`,
        });
      } else if (referenced.kind !== "DAMAGE") {
        violations.push({
          targetId: ownerId,
          rule: "TYPE_MISMATCH",
          message: `hitCondition.effectActionDefinitionIds must reference DAMAGE, but "${referencedId}" is a ${referenced.kind}`,
        });
      } else if (!preceding.has(referencedId)) {
        violations.push({
          targetId: ownerId,
          rule: "HIT_CONDITION_WITHOUT_PRECEDING_DAMAGE",
          message: `hitCondition of "${ref.effectActionDefinitionId}" references DAMAGE "${referencedId}", which is not resolved before it in definition order`,
        });
      }
    }
    preceding.add(ref.effectActionDefinitionId);
  }
  validateHitConditionDistribution(steps, effectActions, ownerId, violations);
}

/**
 * R-SKL-06 #4a: 総量を対象数で等分する適用（`HEAL.distribution: EVEN`／
 * `MODIFY_RESOURCE.operation: DISTRIBUTE`）は、最初の対象へ配る時点で分母を確定する。
 * 同じACTIONのDAMAGEを命中条件にすると、後続対象の命中がまだ確定しておらず分母を
 * 決められないため拒否する（先行するACTIONのDAMAGEなら確定済みで受理する）。
 */
function validateHitConditionDistribution(
  steps: readonly EffectStepDefinition[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  ownerId: string,
  violations: CatalogIntegrityViolation[],
): void {
  for (const step of collectEffectSteps(steps, (candidate) =>
    candidate.kind === "ACTION" ? [candidate] : [],
  )) {
    const sameStepIds = new Set(step.actions.map((action) => action.effectActionDefinitionId));
    for (const action of step.actions) {
      const definition = effectActions.get(action.effectActionDefinitionId);
      const distributes =
        (definition?.kind === "HEAL" && definition.payload.distribution === "EVEN") ||
        (definition?.kind === "MODIFY_RESOURCE" && definition.payload.operation === "DISTRIBUTE");
      if (
        distributes &&
        hitConditionDamageIds(action.hitCondition).some((id) => sameStepIds.has(id))
      ) {
        violations.push({
          targetId: ownerId,
          rule: "UNSUPPORTED_HIT_CONDITION_DISTRIBUTION",
          message: `distributed "${action.effectActionDefinitionId}" cannot take a hitCondition on a DAMAGE in the same ACTION step; move it to a later ACTION step`,
        });
      }
    }
  }
}

function hitConditionDamageIds(
  hitCondition: EffectActionHitCondition | undefined,
): readonly EffectActionDefinitionId[] {
  return hitCondition !== undefined && "effectActionDefinitionIds" in hitCondition
    ? hitCondition.effectActionDefinitionIds
    : [];
}

export function validateConditionEffectActionReferences(
  references: readonly EffectActionDefinitionId[],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  ownerId: string,
  violations: CatalogIntegrityViolation[],
): void {
  for (const referencedId of references) {
    if (!effectActions.has(referencedId)) {
      violations.push({
        targetId: ownerId,
        rule: "DANGLING_REFERENCE",
        message: `TARGET_HAS_EFFECT.effectActionDefinitionIds references undefined EffectActionDefinition "${referencedId}"`,
      });
    }
  }
}

export function validateMixedStepTargetSetCondition(
  steps: readonly EffectStepDefinition[],
  ownerId: string,
  violations: CatalogIntegrityViolation[],
): void {
  for (const path of collectMixedStepTargetSetConditionPaths(steps, EFFECT_STEP_ROOT_PATH)) {
    violations.push({
      targetId: ownerId,
      rule: "MIXED_STEP_TARGET_SET_CONDITION",
      message: `${path} combines TARGET_SET_COUNT with a TARGET_STATE/TARGET_HAS_MARKER/TARGET_HAS_EFFECT/TARGET_EFFECT_COUNT (regardless of which TargetReference it references) — per-target and step-wide condition scopes cannot be mixed in the same condition tree (RES-004集合条件, Issue #227, TARGET_EFFECT_COUNT added by Issue #649)`,
    });
  }
}

/**
 * R-TEX-03 #9（Issue #948）: スキル内の「この攻撃で倒した場合」は`IS_DEFEATED`で書く。
 * `IS_ALIVE`の偽判定は、戦術演習でブレイクを保留中の敵を生存と見る（R-TEX-06 #4.3）ため
 * 演習で一度も成立せず、Catalogロードは通るのに分岐が黙って死ぬ。
 */
export function validateBranchNegatedIsAlive(
  steps: readonly EffectStepDefinition[],
  ownerId: string,
  violations: CatalogIntegrityViolation[],
): void {
  for (const path of collectBranchNegatedIsAlivePaths(steps, EFFECT_STEP_ROOT_PATH)) {
    violations.push({
      targetId: ownerId,
      rule: "BRANCH_NEGATED_IS_ALIVE",
      message: `${path}: BRANCH's condition tests TARGET_STATE IS_ALIVE for false, which never holds in a tactical exercise because an enemy whose break is pending is observed as alive (R-TEX-06 #4.3) — express "defeated by this attack" with IS_DEFEATED EQ true, which also holds for a pending break (R-TEX-03 #9, Issue #948)`,
    });
  }
}

export function validateBranchTargetStateUnboundedReference(
  sequence: EffectSequence,
  ownerId: string,
  violations: CatalogIntegrityViolation[],
): void {
  for (const path of collectBranchTargetStateUnboundedReferencePaths(
    sequence.steps,
    EFFECT_STEP_ROOT_PATH,
    buildBindingSelectors(sequence.targetBindings),
  )) {
    violations.push({
      targetId: ownerId,
      rule: "BRANCH_TARGET_STATE_UNBOUNDED_REFERENCE",
      message: `${path}: BRANCH's condition evaluates TARGET_STATE/TARGET_HAS_MARKER/TARGET_HAS_EFFECT/TARGET_EFFECT_COUNT against a TargetReference that is not guaranteed to resolve to at most one unit (only SELF, TRIGGER_SOURCE, or a BINDING whose selector has kind SELECT and count 1 are supported — BRANCH has no per-target evaluation context to quantify over multiple units, Issue #230, TARGET_EFFECT_COUNT added by Issue #649)`,
    });
  }
}

/**
 * R-LNK-01/02（DMG-007、Issue #187）: `APPLY_DAMAGE_LINK.linkTo`が`BINDING`の場合、
 * その`targetBindingId`は**この効果アクションを使うEffectSequence**が宣言していなければ
 * ならない。`EffectActionDefinition`はSkillから独立した定義であり自分の使われ方を
 * 知らないため、Factoryの`createTargetReference`にはbinding scopeを渡せない
 * （`APPLY_REFLECT`等と同じ制約）。宣言のないbindingを指すリンクは付与時点で
 * 解決先が引けず、`EffectApplied`は成功するのにリンクが一度も作用しない
 * silent no-opになるためロード時に拒否する。
 *
 * 解決先は単一ユニット（`AppliedEffect.damageLink.linkToUnitId`）であるため、
 * `selectorGuaranteesAtMostOneUnit`を満たすbindingだけを許す — 複数体へ解決する
 * bindingを指すと「どの1体をリンク先にしたか」が定義から読めなくなる。
 */
export function validateDamageLinkBindingReferences(
  sequence: EffectSequence,
  ownerId: string,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  violations: CatalogIntegrityViolation[],
): void {
  const bindingSelectors = buildBindingSelectors(sequence.targetBindings);
  for (const ref of collectEffectActionReferences(sequence.steps)) {
    const effectAction = effectActions.get(ref.effectActionDefinitionId);
    if (effectAction?.kind !== "APPLY_DAMAGE_LINK") {
      continue;
    }
    const linkTo = effectAction.payload.linkTo;
    if (linkTo.kind !== "BINDING") {
      continue;
    }
    if (!targetReferenceIsSingleUnit(linkTo, bindingSelectors)) {
      violations.push({
        targetId: ownerId,
        rule: "DAMAGE_LINK_UNBOUNDED_BINDING",
        message: `references APPLY_DAMAGE_LINK "${ref.effectActionDefinitionId}" whose linkTo BINDING "${linkTo.targetBindingId ?? ""}" is not a targetBinding of this EffectSequence that resolves to at most one unit (a damage link burns a single linkToUnitId at grant time, R-LNK-01/02, DMG-007)`,
      });
    }
  }
}

/**
 * R-EFF-09: `SKILL_USE_ANY_HOLDER`範囲のグループは`[groupId, SkillUseId]`だけで識別し、
 * 付与分ごとのアンカーを持たない。1回のスキル使用・Memory発動が同じグループの`PARENT`を
 * 2つ以上付与すると、どちらか一方の失効が他方の`PARENT`とその子まで巻き込むため、
 * `PARENT`の付与は1スキル使用につき高々1体・1回でなければならない。参照が2つ以上ある、
 * REPEATの中にある、対象が複数体へ解決し得る、のいずれかを拒否する。BRANCHの別枝に
 * 置いた参照も定義上2つと数える（実行時にどちらが選ばれたかで連動の意味を変えないため）。
 */
export function validateSkillUseAnyHolderParents(
  sequence: EffectSequence,
  ownerId: string,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  violations: CatalogIntegrityViolation[],
): void {
  const bindingSelectors = buildBindingSelectors(sequence.targetBindings);
  const parentCounts = new Map<string, number>();
  const reject = (groupId: string, reason: string): void => {
    violations.push({
      targetId: ownerId,
      rule: "AMBIGUOUS_SKILL_USE_ANY_HOLDER_PARENT",
      message: `linkedEffectGroupId "${groupId}" (linkedEffectGroupScope "SKILL_USE_ANY_HOLDER") ${reason}: one skill use may grant its PARENT to at most one unit once, since members are keyed only by the SkillUseId (R-EFF-09)`,
    });
  };
  const visit = (steps: readonly EffectStepDefinition[], inRepeat: boolean): void => {
    for (const step of steps) {
      if (step.kind === "ACTION") {
        for (const ref of step.actions) {
          const effectAction = effectActions.get(ref.effectActionDefinitionId);
          const duration = effectAction !== undefined ? durationOf(effectAction) : undefined;
          const groupId = duration?.linkedEffectGroupId;
          if (
            duration?.linkedEffectGroupScope !== "SKILL_USE_ANY_HOLDER" ||
            duration.linkedEffectGroupRole !== "PARENT" ||
            groupId === undefined ||
            groupId === null
          ) {
            continue;
          }
          const count = (parentCounts.get(groupId) ?? 0) + 1;
          parentCounts.set(groupId, count);
          if (count === 2) {
            reject(groupId, "has its PARENT referenced more than once");
          }
          if (inRepeat) {
            reject(groupId, `has its PARENT "${ref.effectActionDefinitionId}" inside a REPEAT`);
          }
          if (!targetReferenceIsSingleUnit(step.target, bindingSelectors)) {
            reject(
              groupId,
              `grants its PARENT "${ref.effectActionDefinitionId}" to a target that may resolve to more than one unit`,
            );
          }
        }
      }
      for (const child of effectStepChildSteps(step)) {
        visit(child.steps, inRepeat || step.kind === "REPEAT");
      }
    }
  };
  visit(sequence.steps, false);
}

/**
 * `TARGET_HAS_EFFECT.grantedBy`はSkillのtrigger条件（`triggers[]`／
 * `counterUpdates[].trigger`）の中でしか評価できない。EffectSequence内の条件
 * （`stepCondition`/`targetCondition`/BRANCHの`condition`）と`activationCondition`の
 * evaluatorは評価元ユニットを受け取らないため、そこへ書くと「一致しようのない条件」
 * として黙って常に偽になる（DMG-007、Issue #187）。
 */
export function validateGrantedByScope(
  sequence: EffectSequence,
  activationCondition: ConditionDefinition | undefined,
  ownerId: string,
  violations: CatalogIntegrityViolation[],
): void {
  if (
    !stepsUseGrantedBy(sequence.steps) &&
    (activationCondition === undefined || !conditionUsesGrantedBy(activationCondition))
  ) {
    return;
  }
  violations.push({
    targetId: ownerId,
    rule: "GRANTED_BY_OUTSIDE_TRIGGER",
    message:
      'TARGET_HAS_EFFECT.grantedBy is only evaluable inside a Skill trigger condition (triggers[]/counterUpdates[].trigger), where the evaluating unit is known; an EffectSequence or activationCondition evaluator has no "self" to compare AppliedEffect.sourceUnitId against and the condition would silently never match (DMG-007, Issue #187)',
  });
}
