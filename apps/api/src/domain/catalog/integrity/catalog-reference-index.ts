import type { EffectActionDefinition } from "../definitions/effect-action-definition.js";
import type { MemoryDefinition } from "../definitions/memory-definition.js";
import type { RuntimeCounterUpdateDefinition } from "../definitions/runtime-counter-update-definition.js";
import type { SkillDefinition } from "../definitions/skill-definition.js";
import type { TriggerDefinition } from "../definitions/trigger-definition.js";
import type { UnitDefinition } from "../definitions/unit-definition.js";
import { durationOf } from "./effect-action-inspection.js";

export interface CounterUpdateDeclaration {
  readonly update: RuntimeCounterUpdateDefinition;
  readonly path: string;
  /** 更新を宣言する定義。効果の寿命が持つ更新は効果定義、それ以外はスキル。 */
  readonly targetId: string;
  /** `RuntimeCounterChanged.skillDefinitionId`になる値。効果の寿命が持つ更新には無い。 */
  readonly skillDefinitionId?: string;
}

export interface TriggerDeclaration {
  readonly trigger: TriggerDefinition;
  readonly path: string;
}

/** 条件・対象参照の検査が必要とする、カタログ全体を見て初めて決まる情報。 */
export interface CatalogReferenceIndex {
  readonly skills: ReadonlyMap<string, SkillDefinition>;
  readonly effectActions: ReadonlyMap<string, EffectActionDefinition>;
  readonly memories: ReadonlyMap<string, MemoryDefinition>;
  /**
   * `APPLY_MARKER`の付与定義があるマーカーと、1体が保持し得るスタック数の上限。
   * 上限の無い`ADD`が1つでもあれば`Infinity`。
   */
  readonly markerStackLimits: ReadonlyMap<string, number>;
  readonly counterUpdates: readonly CounterUpdateDeclaration[];
  /** スキルと同じユニットが持つ全スキル（自身を含む）。所有ユニットの無いスキルは載らない。 */
  readonly skillsOfSameOwner: ReadonlyMap<string, ReadonlySet<string>>;
}

export function skillCounterUpdates(skill: SkillDefinition): readonly CounterUpdateDeclaration[] {
  const { skillDefinitionId } = skill;
  const declare = (updates: readonly RuntimeCounterUpdateDefinition[] | undefined, path: string) =>
    (updates ?? []).map((update, index) => ({
      update,
      path: `${path}[${index}]`,
      targetId: skillDefinitionId,
      skillDefinitionId,
    }));
  return [
    ...declare(skill.counterUpdates, "counterUpdates"),
    ...declare(skill.resolution.counterUpdates, "resolution.counterUpdates"),
    ...(skill.resolution.kind === "CHARGE"
      ? declare(
          skill.resolution.chargeRelease.counterUpdates,
          "resolution.chargeRelease.counterUpdates",
        )
      : []),
  ];
}

export function effectCounterUpdates(
  effectAction: EffectActionDefinition,
): readonly CounterUpdateDeclaration[] {
  return (durationOf(effectAction)?.counterUpdates ?? []).map((update, index) => ({
    update,
    path: `payload.duration.counterUpdates[${index}]`,
    targetId: effectAction.effectActionDefinitionId,
  }));
}

/** `ADD`以外の付与方法は1スタックの付与分を1つだけ保持するため、上限は1になる。 */
function markerStackLimitsOf(
  effectActions: Iterable<EffectActionDefinition>,
): ReadonlyMap<string, number> {
  const limits = new Map<string, number>();
  for (const action of effectActions) {
    if (action.kind !== "APPLY_MARKER") {
      continue;
    }
    const { markerId, stack } = action.payload;
    const limit = stack.policy === "ADD" ? (stack.max ?? Number.POSITIVE_INFINITY) : 1;
    limits.set(markerId, Math.max(limits.get(markerId) ?? 1, limit));
  }
  return limits;
}

export function buildCatalogReferenceIndex(definitions: {
  readonly units: ReadonlyMap<string, UnitDefinition>;
  readonly skills: ReadonlyMap<string, SkillDefinition>;
  readonly effectActions: ReadonlyMap<string, EffectActionDefinition>;
  readonly memories: ReadonlyMap<string, MemoryDefinition>;
}): CatalogReferenceIndex {
  const { units, skills, effectActions, memories } = definitions;
  const skillsOfSameOwner = new Map<string, Set<string>>();
  for (const unit of units.values()) {
    const owned = [
      ...unit.activeSkillDefinitionIds,
      ...unit.passiveSkillDefinitionIds,
      unit.extraSkillDefinitionId,
    ];
    for (const id of owned) {
      const known = skillsOfSameOwner.get(id) ?? new Set<string>();
      owned.forEach((other) => known.add(other));
      skillsOfSameOwner.set(id, known);
    }
  }
  return {
    skills,
    effectActions,
    memories,
    markerStackLimits: markerStackLimitsOf(effectActions.values()),
    counterUpdates: [
      ...[...skills.values()].flatMap(skillCounterUpdates),
      ...[...effectActions.values()].flatMap(effectCounterUpdates),
    ],
    skillsOfSameOwner,
  };
}
