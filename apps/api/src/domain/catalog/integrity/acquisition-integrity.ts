import type { UnitDefinitionId } from "../definitions/catalog-ids.js";
import type { MemoryDefinition } from "../definitions/memory-definition.js";
import type { UnitDefinition } from "../definitions/unit-definition.js";
import type { CatalogIntegrityViolation } from "./catalog-integrity-violation.js";

/** 親愛度を上げる相手は、所持できるユニット（`PLAYABLE`）の中に居なければならない。 */
export function validateMemoryAcquisition(
  memory: MemoryDefinition,
  units: ReadonlyMap<UnitDefinitionId, UnitDefinition>,
  violations: CatalogIntegrityViolation[],
): void {
  const required = memory.metadata.acquisition?.requiredAffection;
  if (required === undefined) {
    return;
  }
  const exists = [...units.values()].some(
    (unit) =>
      unit.category === "PLAYABLE" &&
      (unit.unitDefinitionId === required.unitDefinitionId ||
        (required.affiliationId !== undefined &&
          unit.metadata.affiliations.includes(required.affiliationId))),
  );
  if (!exists) {
    violations.push({
      targetId: memory.memoryDefinitionId,
      rule: "DANGLING_REFERENCE",
      message: `metadata.acquisition.requiredAffection references "${required.unitDefinitionId ?? required.affiliationId ?? ""}", which no playable unit satisfies`,
    });
  }
}
