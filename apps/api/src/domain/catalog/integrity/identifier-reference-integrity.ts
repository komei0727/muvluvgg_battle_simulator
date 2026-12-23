import type { CatalogIntegrityViolation } from "./catalog-integrity-violation.js";
import type { CatalogReferenceIndex } from "./catalog-reference-index.js";
import { walkDefinition, type DefinitionNode } from "../definitions/definition-walk.js";
import {
  isMarkerCountSatisfiable,
  type MarkerCountCondition,
} from "../definitions/marker-count-condition.js";

/** `SELF_MEMORY_EQUIPPED`を評価できる唯一の位置。他の経路は装備メモリーを受け取らない。 */
const SKILL_COUNTER_UPDATE_PATH = /^counterUpdates\[\d+\]\.trigger\.condition/u;

/**
 * 定義がどこかで直接指定するマーカーと装備メモリーのIDを、カタログ内の定義と照合する。
 * 付与元が出撃編成に居るかは問わない。`granting`は付与定義自身が宣言するマーカーの位置で、
 * 参照ではないため照合しない。
 */
export function validateIdentifierReferences(
  definition: unknown,
  site: {
    readonly targetId: string;
    readonly isSkill: boolean;
    readonly grantingPath?: string;
  },
  index: CatalogReferenceIndex,
  violations: CatalogIntegrityViolation[],
): void {
  const { targetId, isSkill, grantingPath } = site;
  walkDefinition(definition, "", (node, path) => {
    if (path !== grantingPath) {
      for (const [field, markerId] of markerReferences(node)) {
        if (!index.markerStackLimits.has(markerId)) {
          violations.push({
            targetId,
            rule: "DANGLING_REFERENCE",
            message: `${path}.${field}: references marker "${markerId}", which no APPLY_MARKER in this catalog grants`,
          });
        }
      }
    }
    validateMarkerCountLimit(node, path, targetId, index, violations);
    if (node["kind"] !== "SELF_MEMORY_EQUIPPED") {
      return;
    }
    const memoryDefinitionId = String(node["memoryDefinitionId"]);
    if (!isSkill || !SKILL_COUNTER_UPDATE_PATH.test(path)) {
      violations.push({
        targetId,
        rule: "SELF_MEMORY_EQUIPPED_OUTSIDE_COUNTER_UPDATE",
        message: `${path}: SELF_MEMORY_EQUIPPED is only evaluable in a Skill's counterUpdates[].trigger.condition`,
      });
    } else if (!index.memories.has(memoryDefinitionId)) {
      violations.push({
        targetId,
        rule: "DANGLING_REFERENCE",
        message: `${path}: references memoryDefinitionId "${memoryDefinitionId}", which does not exist`,
      });
    }
  });
}

/**
 * 付与定義の上限から、所持していても決して成立しない所持数の比較を拒否する。上限は
 * カタログ全体の付与定義だけから求め、編成や発動回数による到達可否は推定しない。
 * 付与定義の無いマーカーは`DANGLING_REFERENCE`が報告するため、ここでは判定しない。
 */
function validateMarkerCountLimit(
  node: DefinitionNode,
  path: string,
  targetId: string,
  index: CatalogReferenceIndex,
  violations: CatalogIntegrityViolation[],
): void {
  const countCondition = node["countCondition"] as MarkerCountCondition | undefined;
  if (countCondition === undefined) {
    return;
  }
  const markerIds = markerReferences(node).map(([, markerId]) => markerId);
  let maxStacks = 0;
  for (const markerId of markerIds) {
    const limit = index.markerStackLimits.get(markerId);
    if (limit === undefined) {
      return;
    }
    maxStacks += limit;
  }
  if (!isMarkerCountSatisfiable(countCondition, maxStacks)) {
    violations.push({
      targetId,
      rule: "MARKER_COUNT_CONDITION_NEVER_SATISFIED",
      message: `${path}.countCondition: "${countCondition.op} ${countCondition.value}" can never hold, because this catalog grants at most ${maxStacks} stack(s) of ${markerIds.map((id) => `"${id}"`).join(" + ")} per unit`,
    });
  }
}

function markerReferences({
  markerId,
  markerIds,
}: DefinitionNode): readonly (readonly [string, string])[] {
  const single: readonly (readonly [string, string])[] =
    typeof markerId === "string" ? [["markerId", markerId]] : [];
  return Array.isArray(markerIds)
    ? [...single, ...markerIds.map((id, index) => [`markerIds[${index}]`, String(id)] as const)]
    : single;
}
