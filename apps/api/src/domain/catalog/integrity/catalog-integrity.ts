import {
  validateEffectActionEventUnits,
  validateMemoryEventUnits,
  validateSkillEventUnits,
} from "./event-unit-integrity.js";
import { collectAttackStartEffectActionIds } from "./attack-start-usage.js";
import { sequenceContainsAttack } from "../definitions/attack-sequence.js";
import type {
  EffectActionDefinitionId,
  EncounterId,
  MemoryDefinitionId,
  SkillDefinitionId,
  UnitDefinitionId,
} from "../definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../definitions/effect-action-definition.js";
import { collectEffectActionReferences } from "../definitions/effect-step-walk.js";
import type { EncounterDefinition } from "../definitions/encounter-definition.js";
import type { MemoryDefinition } from "../definitions/memory-definition.js";
import { activationContextNeeds } from "../definitions/trigger-context-needs.js";
import { toReadonlyMap } from "../../shared/readonly-map.js";
import type { SkillDefinition } from "../definitions/skill-definition.js";
import type { UnitDefinition } from "../definitions/unit-definition.js";
import { validateSequenceAttacks } from "./attack-integrity.js";
import {
  CatalogIntegrityError,
  type CatalogIntegrityViolation,
} from "./catalog-integrity-violation.js";
import {
  validateEffectAction,
  validateEffectKindKeyGroups,
  validateLinkedEffectGroupScopes,
  validateMarkerStackPolicies,
  validateEffectImmunities,
  validateSpecificEffectRemovals,
} from "./effect-action-integrity.js";
import {
  buildCatalogReferenceIndex,
  type CatalogReferenceIndex,
} from "./catalog-reference-index.js";
import { validateMemoryAcquisition } from "./acquisition-integrity.js";
import { validateEncounter } from "./encounter-integrity.js";
import { validateMemory } from "./memory-integrity.js";
import { validateIdentifierReferences } from "./identifier-reference-integrity.js";
import { validateSkill } from "./skill-integrity.js";
import { validateMemoryContext, validatePassiveSkillContext } from "./trigger-context-integrity.js";
import { validateCounterUpdate, validateTrigger } from "./trigger-integrity.js";
import type { TriggerRoute } from "./trigger-routes.js";
import { validateUnit } from "./unit-integrity.js";

/**
 * Whole-Catalog structural/semantic validation (`11_インフラストラクチャ設計.md`
 * の読み込み段階: Resolve → Semantic). Operates on already Shape-and-Domain
 * validated per-item Definitions (`catalog-definition-mapper.ts`); this module
 * only checks invariants that require seeing every file at once — ID
 * uniqueness across a whole file, Unit→Skill / Skill・Memory→EffectAction
 * reference existence, EX skill cost agreement, and the
 * `TriggerDefinition.eventType` closed list that
 * `trigger-definition.ts` explicitly defers here (issue #7).
 *
 * このmoduleは索引の構築と定義種別ごとの検証moduleの呼び出しだけを持ち、規則そのものは
 * 次のmoduleが持つ。Catalogの利用側はこのmoduleをfacadeとして参照する。
 *
 * - 走査基盤: `definitions/effect-step-walk.ts`（EffectStepツリーの唯一の降下経路）／
 *   `condition-inspection.ts`／`effect-step-inspection.ts`／
 *   `target-reference-cardinality.ts`／`effect-action-inspection.ts`
 * - 規則: `effect-sequence-integrity.ts`（EffectSequence共通）／
 *   `last-result-data-flow.ts`／`trigger-integrity.ts`／`effect-action-integrity.ts`／`skill-integrity.ts`／
 *   `unit-integrity.ts`／`memory-integrity.ts`／`encounter-integrity.ts`
 */

export {
  CatalogIntegrityError,
  VIOLATION_RULES,
  type CatalogIntegrityRule,
  type CatalogIntegrityViolation,
} from "./catalog-integrity-violation.js";
export { collectEffectActionReferences };

export interface CatalogDefinitions {
  readonly units: readonly UnitDefinition[];
  readonly skills: readonly SkillDefinition[];
  readonly effectActions: readonly EffectActionDefinition[];
  readonly memories: readonly MemoryDefinition[];
  /** 複合戦術演習の固定編成（R-CEX-01）。省略は0件と同じ。 */
  readonly encounters?: readonly EncounterDefinition[];
}

export interface CatalogIndex {
  readonly units: ReadonlyMap<UnitDefinitionId, UnitDefinition>;
  readonly skills: ReadonlyMap<SkillDefinitionId, SkillDefinition>;
  readonly effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>;
  readonly memories: ReadonlyMap<MemoryDefinitionId, MemoryDefinition>;
  readonly encounters: ReadonlyMap<EncounterId, EncounterDefinition>;
  /** 攻撃開始時のHP割合を読む効果。1つも使わない戦闘は、その記録を省ける。 */
  readonly attackStartEffectActionIds: ReadonlySet<EffectActionDefinitionId>;
}

function indexById<Id extends string, Def>(
  definitions: readonly Def[],
  idOf: (def: Def) => Id,
  typeName: string,
  violations: CatalogIntegrityViolation[],
): Map<Id, Def> {
  const map = new Map<Id, Def>();
  for (const def of definitions) {
    const id = idOf(def);
    if (map.has(id)) {
      violations.push({
        targetId: id,
        rule: "DUPLICATE_ID",
        message: `duplicate ${typeName} id "${id}"`,
      });
      continue;
    }
    map.set(id, def);
  }
  return map;
}

export function buildCatalogIndex(definitions: CatalogDefinitions): CatalogIndex {
  const violations: CatalogIntegrityViolation[] = [];

  const effectActions = indexById(
    definitions.effectActions,
    (e) => e.effectActionDefinitionId,
    "EffectAction",
    violations,
  );
  const skills = indexById(definitions.skills, (s) => s.skillDefinitionId, "Skill", violations);
  const units = indexById(definitions.units, (u) => u.unitDefinitionId, "Unit", violations);
  const memories = indexById(
    definitions.memories,
    (m) => m.memoryDefinitionId,
    "Memory",
    violations,
  );
  const encounters = indexById(
    definitions.encounters ?? [],
    (e) => e.encounterId,
    "Encounter",
    violations,
  );

  for (const effectAction of effectActions.values()) {
    validateEffectAction(effectAction, effectActions, skills, violations);
    validateEffectActionEventUnits(effectAction, effectActions, violations);
  }
  // Issue #519: 同種グループの一貫性だけは定義1件では判定できないため、全定義を
  // 見終えてから一度だけ検証する。
  validateEffectKindKeyGroups(effectActions, violations);
  validateLinkedEffectGroupScopes(effectActions, violations);
  validateMarkerStackPolicies(effectActions, violations);
  validateSpecificEffectRemovals(effectActions, violations);
  validateEffectImmunities(effectActions, violations);
  for (const skill of skills.values()) {
    validateSkill(skill, effectActions, violations);
    validateSkillEventUnits(skill, effectActions, violations);
  }
  for (const unit of units.values()) {
    validateUnit(unit, skills, effectActions, violations);
  }
  for (const memory of memories.values()) {
    validateMemory(memory, effectActions, violations);
    validateMemoryEventUnits(memory, violations);
    validateMemoryAcquisition(memory, units, violations);
  }
  for (const encounter of encounters.values()) {
    validateEncounter(encounter, units, violations);
  }

  const passiveRoutes = validateTriggerContracts(
    buildCatalogReferenceIndex({ units, skills, effectActions, memories }),
    violations,
  );

  validateAttacks(skills, memories, effectActions, passiveRoutes, violations);

  if (violations.length > 0) {
    throw new CatalogIntegrityError(violations);
  }

  return {
    units: toReadonlyMap(units),
    skills: toReadonlyMap(skills),
    effectActions: toReadonlyMap(effectActions),
    memories: toReadonlyMap(memories),
    encounters: toReadonlyMap(encounters),
    attackStartEffectActionIds: collectAttackStartEffectActionIds(effectActions.values()),
  };
}

/** 全EffectSequenceの攻撃定義をDAMAGE参照と照合する。起点が1体かは契機の経路に依存する。 */
function validateAttacks(
  skills: ReadonlyMap<SkillDefinitionId, SkillDefinition>,
  memories: ReadonlyMap<MemoryDefinitionId, MemoryDefinition>,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  passiveRoutes: ReadonlyMap<SkillDefinitionId, readonly TriggerRoute[]>,
  violations: CatalogIntegrityViolation[],
): void {
  for (const { skillDefinitionId, resolution, triggers } of skills.values()) {
    const [sequence, path] =
      resolution.kind === "CHARGE"
        ? [resolution.chargeRelease, "resolution.chargeRelease"]
        : [resolution, "resolution"];
    const routes = passiveRoutes.get(skillDefinitionId) ?? [];
    validateSequenceAttacks(
      sequence,
      path,
      skillDefinitionId,
      effectActions,
      triggers,
      routes,
      violations,
    );
  }
  // メモリーは攻撃しない（DAMAGEを使用できない）ため、攻撃定義があれば必ず違反になる。
  for (const { memoryDefinitionId, triggeredEffects } of memories.values()) {
    triggeredEffects.forEach(({ effectSequence }, position) =>
      validateSequenceAttacks(
        effectSequence,
        `triggeredEffects[${position}].effectSequence`,
        memoryDefinitionId,
        effectActions,
        [],
        [],
        violations,
      ),
    );
  }
}

/**
 * 全契機の宣言と、契機の情報・IDへの参照を検査し、PSごとに成立し得る発行経路を返す。索引が
 * 全定義を必要とするため最後に行う。
 */
function validateTriggerContracts(
  index: CatalogReferenceIndex,
  violations: CatalogIntegrityViolation[],
): ReadonlyMap<SkillDefinitionId, readonly TriggerRoute[]> {
  const passiveRoutes = new Map<SkillDefinitionId, readonly TriggerRoute[]>();
  for (const counterUpdate of index.counterUpdates) {
    validateCounterUpdate(counterUpdate, index, violations);
  }
  for (const effectAction of index.effectActions.values()) {
    validateIdentifierReferences(
      effectAction,
      {
        targetId: effectAction.effectActionDefinitionId,
        isSkill: false,
        ...(effectAction.kind === "APPLY_MARKER" ? { grantingPath: "payload" } : {}),
      },
      index,
      violations,
    );
  }
  for (const skill of index.skills.values()) {
    const targetId = skill.skillDefinitionId;
    validateIdentifierReferences(skill, { targetId, isSkill: true }, index, violations);
    skill.triggers.forEach((trigger, position) =>
      validateTrigger(
        trigger,
        { targetId, path: `triggers[${position}]`, owner: "UNIT" },
        index,
        violations,
      ),
    );
    // 攻撃を含むかの判定を読込時に確定させ、戦闘中は同じ結果を読むだけにする。
    sequenceContainsAttack(skill.resolution.steps, index.effectActions);
    if (skill.resolution.kind === "CHARGE") {
      sequenceContainsAttack(skill.resolution.chargeRelease.steps, index.effectActions);
    }
    if (skill.skillType === "PS") {
      passiveRoutes.set(targetId, validatePassiveSkillContext(skill, index, violations));
      // 解決に必須の契機情報も読込時に確定させる。
      activationContextNeeds(skill.resolution, index.effectActions);
    }
  }
  for (const memory of index.memories.values()) {
    const targetId = memory.memoryDefinitionId;
    validateIdentifierReferences(memory, { targetId, isSkill: false }, index, violations);
    memory.triggeredEffects.forEach(({ trigger }, position) =>
      validateTrigger(
        trigger,
        { targetId, path: `triggeredEffects[${position}].trigger`, owner: "MEMORY" },
        index,
        violations,
      ),
    );
    validateMemoryContext(memory, index, violations);
    for (const { effectSequence } of memory.triggeredEffects) {
      activationContextNeeds(effectSequence, index.effectActions);
    }
  }
  return passiveRoutes;
}
