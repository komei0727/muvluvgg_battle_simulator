import type { EffectActionDefinition } from "../definitions/effect-action-definition.js";
import type { EffectSequence } from "../definitions/effect-sequence.js";
import { collectEffectActionReferences } from "../definitions/effect-step-walk.js";
import type { MemoryDefinition } from "../definitions/memory-definition.js";
import type { SkillDefinition } from "../definitions/skill-definition.js";
import type { TriggerDefinition } from "../definitions/trigger-definition.js";
import type { CatalogIntegrityViolation } from "./catalog-integrity-violation.js";
import type { CatalogReferenceIndex } from "./catalog-reference-index.js";
import { payloadConstraintsOf } from "./condition-branches.js";
import { walkDefinition } from "./definition-walk.js";
import {
  findPayloadReferenceProblems,
  findPayloadShapeProblem,
} from "./event-payload-integrity.js";
import { collectPayloadConditions } from "./trigger-integrity.js";
import { triggerRoutes, type TriggerRoute } from "./trigger-routes.js";

/** 契機から得られる情報のうち、定義が参照しているもの。 */
export type TriggerContextNeed =
  | "SOURCE_UNIT"
  | "TARGETS"
  | "SINGLE_TARGET"
  | "PRIMARY_TARGET"
  | "SKILL_USE"
  | "SETTLED_SKILL_USE";

const NEED_BY_KIND: Readonly<Record<string, TriggerContextNeed>> = {
  TRIGGER_SOURCE: "SOURCE_UNIT",
  TRIGGER_TARGET: "TARGETS",
  TRIGGER_PRIMARY_TARGET: "PRIMARY_TARGET",
  TRIGGER_TARGET_SINGLE: "SINGLE_TARGET",
  TRIGGER_SKILL_USE_HIT: "SKILL_USE",
  TRIGGER_SKILL_USE_TARGET: "SKILL_USE",
  TRIGGER_SKILL_USE_DAMAGE: "SETTLED_SKILL_USE",
};

interface ContextReference {
  readonly need: TriggerContextNeed;
  readonly kind: string;
  readonly path: string;
}

/**
 * 契機ごとの成立し得る経路と、発動後の処理が必要とする情報の解析結果。候補検出と
 * 発動直前確認が、実際の経路を同じ要件で判定するために保持する。
 */
export interface TriggerAnalysis {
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
  }
}

/**
 * 契機の情報を参照する箇所を集める。効果が付与された後の事象を契機にする部分
 * （`counterUpdates`、効果の`duration`、反射先）は、別のイベントの発生元・対象を指すため除く。
 */
function collectContextReferences(value: unknown, path: string): readonly ContextReference[] {
  const found: ContextReference[] = [];
  walkDefinition(value, path, (node, nodePath) => {
    if (/(^|\.)(counterUpdates\[\d+\]|duration|reflectTo)$/u.test(nodePath)) {
      return false;
    }
    const { kind, sourceResult } = node;
    if (typeof kind === "string" && Object.hasOwn(NEED_BY_KIND, kind)) {
      found.push({ need: NEED_BY_KIND[kind]!, kind, path: nodePath });
    }
    if (typeof sourceResult === "string" && sourceResult.startsWith("TRIGGER_SKILL_USE_DAMAGE_")) {
      found.push({ need: "SETTLED_SKILL_USE", kind: sourceResult, path: nodePath });
    }
    return undefined;
  });
  return found;
}

interface EffectActionSource {
  readonly effectActions: ReadonlyMap<string, EffectActionDefinition>;
}

/** EffectSequenceと、そこから参照する効果定義（`hitConfirmedEffects`を含む）の参照箇所。 */
function collectSequenceReferences(
  sequence: EffectSequence,
  path: string,
  index: EffectActionSource,
): readonly ContextReference[] {
  const actions = new Map<string, EffectActionDefinition>();
  const visit = (id: string): void => {
    const action = index.effectActions.get(id);
    if (action === undefined || actions.has(id)) {
      return;
    }
    actions.set(id, action);
    if (action.kind === "DAMAGE") {
      action.payload.hitConfirmedEffects?.forEach((effect) =>
        visit(effect.effectActionDefinitionId),
      );
    }
  };
  collectEffectActionReferences(sequence.steps).forEach((reference) =>
    visit(reference.effectActionDefinitionId),
  );
  return [
    ...collectContextReferences(sequence, path),
    ...[...actions].flatMap(([id, action]) =>
      collectContextReferences(action.payload, `${id}.payload`),
    ),
  ];
}

const UNAVAILABLE_RULES: Readonly<Record<TriggerContextNeed, CatalogIntegrityViolation["rule"]>> = {
  SOURCE_UNIT: "TRIGGER_CONTEXT_UNAVAILABLE",
  TARGETS: "TRIGGER_CONTEXT_UNAVAILABLE",
  PRIMARY_TARGET: "TRIGGER_CONTEXT_UNAVAILABLE",
  SKILL_USE: "TRIGGER_CONTEXT_UNAVAILABLE",
  SINGLE_TARGET: "TRIGGER_TARGET_SINGLE_NOT_GUARANTEED",
  SETTLED_SKILL_USE: "TRIGGER_SKILL_USE_DAMAGE_NEVER_SETTLED",
};

/**
 * 参照が必要とする情報を契機が提供できるか。単体対象の参照は複数体から選べないため全経路の
 * 保証を求め、それ以外は提供できる経路が1つでもあれば実行時の判定へ委ねる。
 */
function reportUnavailable(
  references: readonly ContextReference[],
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
      need === "SINGLE_TARGET"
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
      message:
        need === "SINGLE_TARGET"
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

/** PSの契機ごとの条件と、どの契機でも評価する発動条件・解決内容の参照箇所。 */
function passiveReferences(skill: SkillDefinition, index: EffectActionSource) {
  return {
    byTrigger: skill.triggers.map((trigger, position) =>
      collectContextReferences(trigger.condition, `triggers[${position}].condition`),
    ),
    shared: [
      ...collectContextReferences(skill.activationCondition, "activationCondition"),
      ...collectSequenceReferences(skill.resolution, "resolution", index),
    ],
  };
}

/**
 * 各契機で発動するときに必要な契機情報。他の契機の条件だけが参照する情報は含めない。戦闘側が、
 * 読込時の検査と同じ規則で実際の契機を判定するために使う。
 */
export function passiveContextNeeds(
  skill: SkillDefinition,
  effectActions: EffectActionSource["effectActions"],
): ReadonlyMap<TriggerDefinition, ReadonlySet<TriggerContextNeed>> {
  const { byTrigger, shared } = passiveReferences(skill, { effectActions });
  return new Map(
    skill.triggers.map((trigger, position) => [
      trigger,
      new Set([...byTrigger[position]!, ...shared].map(({ need }) => need)),
    ]),
  );
}

/** PSの全契機と、発動条件・解決内容が参照する契機情報を照合し、解析結果を返す。 */
export function analyzePassiveSkill(
  skill: SkillDefinition,
  index: CatalogReferenceIndex,
  violations: CatalogIntegrityViolation[],
): TriggerAnalysis {
  const { skillDefinitionId: targetId, triggers } = skill;
  const routesByTrigger = triggers.map((trigger) => triggerRoutes(trigger, index, targetId));
  const { byTrigger: conditionReferences, shared: references } = passiveReferences(skill, index);
  triggers.forEach((trigger, position) => {
    reportUnavailable(
      conditionReferences[position]!,
      routesByTrigger[position]!,
      [trigger],
      targetId,
      violations,
    );
  });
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
    needs: new Set([...conditionReferences.flat(), ...references].map(({ need }) => need)),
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
      ...collectContextReferences(trigger.condition, `${path}.trigger.condition`),
      ...collectSequenceReferences(effectSequence, `${path}.effectSequence`, index),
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
    return { needs: new Set(references.map(({ need }) => need)), routesByTrigger: [routes] };
  });
}
