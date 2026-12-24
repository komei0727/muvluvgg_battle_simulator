import type { MemoryDefinition } from "../definitions/memory-definition.js";
import type { SkillDefinition } from "../definitions/skill-definition.js";
import {
  activationContextNeeds,
  collectSequenceContextReferences,
  collectTriggerContextReferences,
  isEventUnitRole,
  type TriggerContextNeed,
  type TriggerContextReference,
} from "../definitions/trigger-context-needs.js";
import type { TriggerDefinition } from "../definitions/trigger-definition.js";
import type { CatalogIntegrityViolation } from "./catalog-integrity-violation.js";
import type { CatalogReferenceIndex } from "./catalog-reference-index.js";
import { payloadConstraintsOf } from "./condition-branches.js";
import {
  findPayloadReferenceProblems,
  findPayloadShapeProblem,
} from "./event-payload-integrity.js";
import { collectPayloadConditions } from "./trigger-integrity.js";
import { triggerRoutes, type TriggerRoute } from "./trigger-routes.js";

/**
 * 契機ごとの成立し得る経路と、発動後の処理が必要とする情報の解析結果。
 */
export interface TriggerAnalysis {
  /** 発動に必須の情報。候補検出と発動直前確認も、同じ`activationContextNeeds`の値で判定する。 */
  readonly needs: ReadonlySet<TriggerContextNeed>;
  /** 宣言された契機と同じ順の、成立し得る発行経路。メモリーの効果列は契機を1つだけ持つ。 */
  readonly routesByTrigger: readonly (readonly TriggerRoute[])[];
}

function provides(route: TriggerRoute, need: TriggerContextNeed): boolean {
  switch (need) {
    case "SOURCE_UNIT":
      return route.hasSourceUnit;
    case "TARGETS":
      return route.targets.some((count) => count !== "NONE");
    case "SINGLE_TARGET":
      return route.targets.every((count) => count === "ONE");
    case "SKILL_USE":
      return route.skillUse !== "NONE";
    // 元のスキル使用が実際に処理した対象から選ぶため、効果処理が始まる前の契機では得られない。
    case "PRIMARY_TARGET":
    case "SETTLED_SKILL_USE":
      return route.skillUse === "SETTLED" || route.skillUse === "SOMETIMES";
    default:
      return route.unitRoles.includes(need);
  }
}

const UNAVAILABLE_RULES: Readonly<Record<TriggerContextNeed, CatalogIntegrityViolation["rule"]>> = {
  SOURCE_UNIT: "TRIGGER_CONTEXT_UNAVAILABLE",
  TARGETS: "TRIGGER_CONTEXT_UNAVAILABLE",
  PRIMARY_TARGET: "TRIGGER_CONTEXT_UNAVAILABLE",
  SKILL_USE: "TRIGGER_CONTEXT_UNAVAILABLE",
  SINGLE_TARGET: "TRIGGER_TARGET_SINGLE_NOT_GUARANTEED",
  SETTLED_SKILL_USE: "TRIGGER_SKILL_USE_DAMAGE_NEVER_SETTLED",
  TRANSFER_FROM: "EVENT_UNIT_ROLE_NOT_GUARANTEED",
};

/**
 * 参照が必要とする情報を契機が提供できるか。単体対象の参照は複数体から選べず、役割の参照は発生元
 * や対象で代用できないため全経路の保証を求め、それ以外は提供できる経路が1つでもあれば実行時の判定へ委ねる。
 */
function reportUnavailable(
  references: readonly TriggerContextReference[],
  routes: readonly TriggerRoute[],
  triggers: readonly TriggerDefinition[],
  targetId: string,
  violations: CatalogIntegrityViolation[],
): void {
  // 経路が無い契機は、条件やカウンターIDの違反として別に報告している。
  if (routes.length === 0) {
    return;
  }
  const reported = new Set<string>();
  for (const { need, kind, path } of references) {
    const available =
      need === "SINGLE_TARGET" || isEventUnitRole(need)
        ? routes.every((route) => provides(route, need))
        : routes.some((route) => provides(route, need));
    if (available || reported.has(kind)) {
      continue;
    }
    reported.add(kind);
    const events = [...new Set(triggers.map((trigger) => trigger.eventType))].join(", ");
    violations.push({
      targetId,
      rule: UNAVAILABLE_RULES[need],
      message: isEventUnitRole(need)
        ? `${path}: "${kind}" needs every trigger route to carry that unit, which ${events} does not guarantee`
        : need === "SINGLE_TARGET"
          ? `${path}: "${kind}" needs every trigger route to carry exactly one target, which ${events} does not guarantee`
          : need === "SETTLED_SKILL_USE"
            ? `${path}: "${kind}" needs a triggering skill use that has completed or been interrupted by the time this PS activates, but no route of ${events} provides one (R-ATM-01〜03)`
            : `${path}: "${kind}" needs information that no route of ${events} carries`,
    });
  }
}

/** 発動後に評価する条件の`EVENT_PAYLOAD`は、契機のどれかが持つフィールドだけを参照できる。 */
function validateResolutionPayloadConditions(
  value: unknown,
  path: string,
  triggers: readonly TriggerDefinition[],
  targetId: string,
  index: CatalogReferenceIndex,
  violations: CatalogIntegrityViolation[],
): void {
  for (const entry of collectPayloadConditions(value, path)) {
    const { condition } = entry;
    if (condition.kind !== "EVENT_PAYLOAD") {
      continue;
    }
    const problemsByTrigger = triggers.map(({ eventType }) => {
      const shape = findPayloadShapeProblem(condition, entry.path, eventType);
      return shape !== undefined
        ? [shape]
        : findPayloadReferenceProblems(
            condition,
            entry,
            eventType,
            [payloadConstraintsOf(eventType, [])],
            index,
          );
    });
    if (problemsByTrigger.length > 0 && problemsByTrigger.every((found) => found.length > 0)) {
      violations.push(...problemsByTrigger[0]!.map((problem) => ({ targetId, ...problem })));
    }
  }
}

/** PSの全契機と、発動条件・解決内容が参照する契機情報を照合し、解析結果を返す。 */
export function analyzePassiveSkill(
  skill: SkillDefinition,
  index: CatalogReferenceIndex,
  violations: CatalogIntegrityViolation[],
): TriggerAnalysis {
  const { skillDefinitionId: targetId, triggers } = skill;
  const routesByTrigger = triggers.map((trigger) => triggerRoutes(trigger, index, targetId));
  const conditionReferences = triggers.map((trigger, position) =>
    collectTriggerContextReferences(trigger.condition, `triggers[${position}].condition`),
  );
  triggers.forEach((trigger, position) => {
    reportUnavailable(
      conditionReferences[position]!,
      routesByTrigger[position]!,
      [trigger],
      targetId,
      violations,
    );
  });
  const references = [
    ...collectTriggerContextReferences(skill.activationCondition, "activationCondition"),
    ...collectSequenceContextReferences(skill.resolution, "resolution", index.effectActions),
  ];
  reportUnavailable(references, routesByTrigger.flat(), triggers, targetId, violations);
  validateResolutionPayloadConditions(
    {
      activationCondition: skill.activationCondition,
      resolution: { steps: skill.resolution.steps },
    },
    "",
    triggers,
    targetId,
    index,
    violations,
  );
  return {
    needs: activationContextNeeds(skill.resolution, index.effectActions),
    routesByTrigger,
  };
}

/** メモリーの各効果列を、それ自身の契機と照合し、`triggeredEffects`と同じ順の解析結果を返す。 */
export function analyzeMemory(
  memory: MemoryDefinition,
  index: CatalogReferenceIndex,
  violations: CatalogIntegrityViolation[],
): readonly TriggerAnalysis[] {
  return memory.triggeredEffects.map(({ trigger, effectSequence }, position) => {
    const path = `triggeredEffects[${position}]`;
    const targetId = memory.memoryDefinitionId;
    const references = [
      ...collectTriggerContextReferences(trigger.condition, `${path}.trigger.condition`),
      ...collectSequenceContextReferences(
        effectSequence,
        `${path}.effectSequence`,
        index.effectActions,
      ),
    ];
    const routes = triggerRoutes(trigger, index);
    reportUnavailable(references, routes, [trigger], targetId, violations);
    validateResolutionPayloadConditions(
      effectSequence.steps,
      `${path}.effectSequence.steps`,
      [trigger],
      targetId,
      index,
      violations,
    );
    return {
      needs: activationContextNeeds(effectSequence, index.effectActions),
      routesByTrigger: [routes],
    };
  });
}
