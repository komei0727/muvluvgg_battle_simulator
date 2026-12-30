import type { EffectActionDefinitionId } from "../definitions/catalog-ids.js";
import { walkDefinition } from "../definitions/definition-walk.js";
import type { EffectActionDefinition } from "../definitions/effect-action-definition.js";
import type { MemoryDefinition } from "../definitions/memory-definition.js";
import type { SkillDefinition } from "../definitions/skill-definition.js";
import {
  collectSequenceContextReferences,
  eventUnitRoleOf,
  isEventUnitRole,
} from "../definitions/trigger-context-needs.js";
import type { CatalogIntegrityViolation } from "./catalog-integrity-violation.js";

/**
 * 契機イベントの役割（`TRIGGER_UNIT`・`EVENT_UNIT`）を置ける場所の検査。契機のイベントを読めるのは、
 * PS・メモリーの発動判定と、その発動による効果処理の間だけなので、別のイベントで評価する場所・
 * 契機を持たないスキルでは読込時に拒否する。契機がその役割を持つかは契機の検査が見る。
 */

type EffectActions = ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>;

interface EventUnitReferencePath {
  readonly kind: "TRIGGER_UNIT" | "EVENT_UNIT";
  readonly path: string;
}

function collectEventUnitReferences(
  value: unknown,
  path: string,
): readonly EventUnitReferencePath[] {
  const found: EventUnitReferencePath[] = [];
  walkDefinition(value, path, (node, nodePath) => {
    if (eventUnitRoleOf(node) !== undefined) {
      found.push({ kind: node["kind"] as EventUnitReferencePath["kind"], path: nodePath });
    }
  });
  return found;
}

function reportUnsupported(
  references: readonly EventUnitReferencePath[],
  targetId: string,
  reason: string,
  violations: CatalogIntegrityViolation[],
): void {
  for (const { kind, path } of references) {
    violations.push({
      targetId,
      rule: "EVENT_UNIT_REFERENCE_UNSUPPORTED",
      message: `${path}: "${kind}" cannot be used here — ${reason}`,
    });
  }
}

const ANOTHER_EVENT = "it is evaluated for another event than the one that activated the effect";

/** 発動条件では、状態・所持を調べる条件の対象と付与者だけが役割を指せる。 */
function outsideActivationCheck({ kind, path }: EventUnitReferencePath): boolean {
  return kind === "TRIGGER_UNIT" && !/\.(target|grantedBy)$/u.test(path);
}

/**
 * 効果処理では対象・範囲の基準・計算式だけが役割を指せる。所有者との関係は発動時に判定済みで、
 * 付与者の絞り込みは`GRANTED_BY_OUTSIDE_TRIGGER`が別に拒否する。
 */
function outsideResolution({ kind, path }: EventUnitReferencePath): boolean {
  return kind === "EVENT_UNIT" || /(^|\.)counterUpdates\[\d+\]/u.test(path);
}

export function validateSkillEventUnits(
  skill: SkillDefinition,
  effectActions: EffectActions,
  violations: CatalogIntegrityViolation[],
): void {
  const { skillDefinitionId: targetId, resolution } = skill;
  const triggered = skill.skillType === "PS";
  reportUnsupported(
    collectEventUnitReferences(skill.counterUpdates, "counterUpdates"),
    targetId,
    ANOTHER_EVENT,
    violations,
  );
  if (triggered) {
    reportUnsupported(
      [
        ...collectEventUnitReferences(skill.triggers, "triggers"),
        ...collectEventUnitReferences(skill.activationCondition, "activationCondition"),
      ].filter(outsideActivationCheck),
      targetId,
      "an activation check resolves only condition targets and grantedBy to that unit",
      violations,
    );
    reportUnsupported(
      collectEventUnitReferences(resolution, "resolution").filter(outsideResolution),
      targetId,
      "resolution steps resolve that unit only as a target, an area base or a formula source",
      violations,
    );
    return;
  }
  const sequences =
    resolution.kind === "CHARGE"
      ? ([
          [resolution, "resolution"],
          [resolution.chargeRelease, "resolution.chargeRelease"],
        ] as const)
      : ([[resolution, "resolution"]] as const);
  const inSequences = sequences.flatMap(([sequence, path]) =>
    collectSequenceContextReferences(
      { targetBindings: sequence.targetBindings, steps: sequence.steps },
      path,
      effectActions,
    )
      .filter(({ need }) => isEventUnitRole(need))
      .map((reference) => ({
        kind: reference.kind.split(" ")[0] as EventUnitReferencePath["kind"],
        path: reference.path,
      })),
  );
  reportUnsupported(
    [
      ...collectEventUnitReferences(skill.activationCondition, "activationCondition"),
      ...inSequences,
    ],
    targetId,
    `${skill.skillType} skills are not activated by an event`,
    violations,
  );
}

/** メモリーが判定できない所有者との関係は、使用者の無い条件の検査（R-MEM-04）が拒否する。 */
export function validateMemoryEventUnits(
  memory: MemoryDefinition,
  violations: CatalogIntegrityViolation[],
): void {
  memory.triggeredEffects.forEach(({ trigger, effectSequence }, position) => {
    const path = `triggeredEffects[${position}]`;
    reportUnsupported(
      [
        ...collectEventUnitReferences(trigger, `${path}.trigger`).filter(outsideActivationCheck),
        ...collectEventUnitReferences(effectSequence, `${path}.effectSequence`).filter(
          outsideResolution,
        ),
      ],
      memory.memoryDefinitionId,
      "a Memory resolves that unit only in its trigger condition, targets and formulas",
      violations,
    );
  });
}

/** 発動による効果処理の間に評価が終わる計算式。ここに無い式は、付与後に別のイベントで評価する。 */
function formulaPathsEvaluatedOnResolution(
  effectAction: EffectActionDefinition,
): RegExp | undefined {
  switch (effectAction.kind) {
    case "DAMAGE":
      return /^payload\.(formula|damageModifiers|damageCap|selfMarkerHits\.formula)\b/u;
    case "HEAL":
    case "MODIFY_RESOURCE":
    case "MODIFY_RESOURCE_CAPACITY":
    case "APPLY_STAT_MOD":
    case "APPLY_DAMAGE_MOD":
    case "APPLY_HEALING_MOD":
    case "APPLY_SHIELD_DAMAGE_MOD":
    case "APPLY_ATTACK_DAMAGE_BONUS":
    case "APPLY_SHIELD":
      return /^payload\.formula\b/u;
    case "APPLY_RESOURCE_GAIN_MOD":
    case "APPLY_SKILL_POWER_MOD":
      return /^payload\.rateDelta\b/u;
    case "APPLY_SKILL_POWER_BONUS":
      return /^payload\.powerDelta\b/u;
    case "APPLY_SUBUNIT":
      return /^payload\.durability\.formula\b/u;
    case "APPLY_FOLLOW_UP_ATTACK":
      return /^payload\.damage\.formula\b/u;
    case "APPLY_CONTINUOUS_HEAL":
      return effectAction.payload.evaluation === "ON_APPLY" ? /^payload\.formula\b/u : undefined;
    default:
      return undefined;
  }
}

/** 付与後の攻撃で初めて付与する効果。元の発動の契機は、その時点では読めない。 */
function effectsGrantedLater(
  effectAction: EffectActionDefinition,
): readonly EffectActionDefinitionId[] {
  switch (effectAction.kind) {
    case "APPLY_FOLLOW_UP_ATTACK":
      return (effectAction.payload.onHitEffects ?? []).map(
        ({ effectActionDefinitionId }) => effectActionDefinitionId,
      );
    case "APPLY_SUBUNIT": {
      const { debuff } = effectAction.payload.additionalDamage;
      return debuff === undefined ? [] : [debuff.effectActionDefinitionId];
    }
    default:
      return [];
  }
}

export function validateEffectActionEventUnits(
  effectAction: EffectActionDefinition,
  effectActions: EffectActions,
  violations: CatalogIntegrityViolation[],
): void {
  const evaluatedOnResolution = formulaPathsEvaluatedOnResolution(effectAction);
  const ownReferences = collectEventUnitReferences(effectAction.payload, "payload").filter(
    ({ path }) => evaluatedOnResolution?.test(path) !== true,
  );
  const grantedLater = effectsGrantedLater(effectAction).flatMap((id) =>
    collectEventUnitReferences(effectActions.get(id)?.payload, `${id}.payload`),
  );
  reportUnsupported(
    [...ownReferences, ...grantedLater],
    effectAction.effectActionDefinitionId,
    ANOTHER_EVENT,
    violations,
  );
}
