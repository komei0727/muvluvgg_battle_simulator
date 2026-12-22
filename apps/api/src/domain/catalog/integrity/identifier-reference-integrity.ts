import type { CatalogIntegrityViolation } from "./catalog-integrity-violation.js";
import type { CatalogReferenceIndex } from "./catalog-reference-index.js";
import { walkDefinition, type DefinitionNode } from "../definitions/definition-walk.js";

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
        if (!index.grantedMarkerIds.has(markerId)) {
          violations.push({
            targetId,
            rule: "DANGLING_REFERENCE",
            message: `${path}.${field}: references marker "${markerId}", which no APPLY_MARKER in this catalog grants`,
          });
        }
      }
    }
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
