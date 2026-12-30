import { damageGrantedEffects } from "./damage-granted-effects.js";
import type { EffectActionDefinition } from "./effect-action-definition.js";
import type { EffectSequence } from "./effect-sequence.js";
import { collectEffectActionReferences } from "./effect-step-walk.js";
import { walkDefinition, type DefinitionNode } from "./definition-walk.js";
import type { TargetOrderKey } from "./target-selector-definition.js";
import { EVENT_UNIT_ROLES, type EventUnitRole } from "./event-unit-role.js";

/** 契機から得られる情報のうち、定義が参照しているもの。 */
export type TriggerContextNeed =
  | "SOURCE_UNIT"
  | "TARGETS"
  | "SINGLE_TARGET"
  | "PRIMARY_TARGET"
  | "SKILL_USE"
  | "SETTLED_SKILL_USE"
  /** 契機イベントで特定の役割を務めたユニット。役割名をそのまま必要情報の名前にする。 */
  | EventUnitRole;

export function isEventUnitRole(need: TriggerContextNeed): need is EventUnitRole {
  return EVENT_UNIT_ROLES.some((role) => role === need);
}

/** 契機イベントの役割を指すノード（参照`TRIGGER_UNIT`・条件`EVENT_UNIT`）なら、その役割。 */
export function eventUnitRoleOf(node: DefinitionNode): EventUnitRole | undefined {
  return node["kind"] === "TRIGGER_UNIT" || node["kind"] === "EVENT_UNIT"
    ? (node["role"] as EventUnitRole)
    : undefined;
}

const NEED_BY_KIND: Readonly<Record<string, TriggerContextNeed>> = {
  TRIGGER_SOURCE: "SOURCE_UNIT",
  TRIGGER_TARGET: "TARGETS",
  TRIGGER_PRIMARY_TARGET: "PRIMARY_TARGET",
  TRIGGER_TARGET_SINGLE: "SINGLE_TARGET",
  TRIGGER_SKILL_USE_HIT: "SKILL_USE",
  TRIGGER_SKILL_USE_TARGET: "SKILL_USE",
  TRIGGER_SKILL_USE_DAMAGE: "SETTLED_SKILL_USE",
};

/** `kind`を持つ参照ではなく、対象選択の並び順として契機の対象を読む。 */
export const TRIGGER_TARGET_ORDER: TargetOrderKey = "TRIGGER_TARGET_FIRST";

export interface TriggerContextReference {
  readonly need: TriggerContextNeed;
  readonly kind: string;
  readonly path: string;
}

/**
 * 契機の情報を参照する箇所を集める。効果が付与された後の事象を契機にする部分
 * （`counterUpdates`、効果の`duration`、反射先）は、別のイベントの発生元・対象を指すため除く。
 */
export function collectTriggerContextReferences(
  value: unknown,
  path: string,
): readonly TriggerContextReference[] {
  const found: TriggerContextReference[] = [];
  walkDefinition(value, path, (node, nodePath) => {
    if (/(^|\.)(counterUpdates\[\d+\]|duration|reflectTo)$/u.test(nodePath)) {
      return false;
    }
    const { kind, sourceResult } = node;
    if (typeof kind === "string" && Object.hasOwn(NEED_BY_KIND, kind)) {
      found.push({ need: NEED_BY_KIND[kind]!, kind, path: nodePath });
    }
    if (Array.isArray(node["order"]) && node["order"].includes(TRIGGER_TARGET_ORDER)) {
      found.push({ need: "TARGETS", kind: TRIGGER_TARGET_ORDER, path: `${nodePath}.order` });
    }
    const role = eventUnitRoleOf(node);
    if (role !== undefined) {
      found.push({ need: role, kind: `${String(kind)} ${role}`, path: nodePath });
    }
    if (typeof sourceResult === "string" && sourceResult.startsWith("TRIGGER_SKILL_USE_DAMAGE_")) {
      found.push({ need: "SETTLED_SKILL_USE", kind: sourceResult, path: nodePath });
    }
    return undefined;
  });
  return found;
}

type EffectActions = ReadonlyMap<string, EffectActionDefinition>;

/** EffectSequenceが参照する効果定義（DAMAGEが命中した対象へ付与する効果を含む）。無い定義は`undefined`で残す。 */
function reachableEffectActions(
  sequence: EffectSequence,
  effectActions: EffectActions,
): ReadonlyMap<string, EffectActionDefinition | undefined> {
  const reached = new Map<string, EffectActionDefinition | undefined>();
  const visit = (id: string): void => {
    if (reached.has(id)) {
      return;
    }
    const action = effectActions.get(id);
    reached.set(id, action);
    if (action?.kind === "DAMAGE") {
      damageGrantedEffects(action.payload).forEach((effect) =>
        visit(effect.effectActionDefinitionId),
      );
    }
  };
  collectEffectActionReferences(sequence.steps).forEach((reference) =>
    visit(reference.effectActionDefinitionId),
  );
  return reached;
}

function collectFrom(
  sequence: EffectSequence,
  path: string,
  reached: ReadonlyMap<string, EffectActionDefinition | undefined>,
): readonly TriggerContextReference[] {
  return [
    ...collectTriggerContextReferences(sequence, path),
    ...[...reached].flatMap(([id, action]) =>
      collectTriggerContextReferences(action?.payload, `${id}.payload`),
    ),
  ];
}

/** EffectSequenceと、そこから参照する効果定義の参照箇所。 */
export function collectSequenceContextReferences(
  sequence: EffectSequence,
  path: string,
  effectActions: EffectActions,
): readonly TriggerContextReference[] {
  return collectFrom(sequence, path, reachableEffectActions(sequence, effectActions));
}

interface ActivationNeeds {
  readonly needs: ReadonlySet<TriggerContextNeed>;
  readonly reached: ReadonlyMap<string, EffectActionDefinition | undefined>;
}

const needsBySequence = new WeakMap<EffectSequence, ActivationNeeds>();

/**
 * 発動に必須の契機情報（決定B27）: EffectSequenceの解決が、契機から得られなければ
 * 完了できない情報。契機の条件と`activationCondition`の参照は、得られなければその条件が
 * 成立しないだけなので含めない。
 *
 * カタログ読込時に求めた値を戦闘中も使う。同じ列でも参照先の定義が差し替わっていれば求め直す
 * （カタログの差し替えや、効果定義だけを替えた盤面で古い値を返さないため）。
 */
export function activationContextNeeds(
  sequence: EffectSequence,
  effectActions: EffectActions,
): ReadonlySet<TriggerContextNeed> {
  const known = needsBySequence.get(sequence);
  if (
    known !== undefined &&
    [...known.reached].every(([id, definition]) => effectActions.get(id) === definition)
  ) {
    return known.needs;
  }
  const reached = reachableEffectActions(sequence, effectActions);
  const needs = new Set(collectFrom(sequence, "", reached).map(({ need }) => need));
  needsBySequence.set(sequence, { needs, reached });
  return needs;
}
