import type { UnitDefinitionId } from "../definitions/catalog-ids.js";
import type { EncounterDefinition } from "../definitions/encounter-definition.js";
import type { UnitDefinition } from "../definitions/unit-definition.js";
import type { CatalogIntegrityViolation } from "./catalog-integrity-violation.js";

/** R-CEX-01 #4・#5: 固定編成のユニットの存在とカテゴリ、ボスの数、配置の重複を検証する。 */
export function validateEncounter(
  encounter: EncounterDefinition,
  units: ReadonlyMap<UnitDefinitionId, UnitDefinition>,
  violations: CatalogIntegrityViolation[],
): void {
  const targetId = encounter.encounterId;
  const occupied = new Set<string>();
  encounter.units.forEach(({ unitDefinitionId, position }, index) => {
    const unit = units.get(unitDefinitionId);
    if (unit === undefined) {
      violations.push({
        targetId,
        rule: "DANGLING_REFERENCE",
        message: `units[${index}] references undefined UnitDefinition "${unitDefinitionId}"`,
      });
    } else if (unit.category !== "COMBINED_EXERCISE_ENEMY") {
      violations.push({
        targetId,
        rule: "ENCOUNTER_UNIT_CATEGORY_MISMATCH",
        message: `units[${index}] references Unit "${unitDefinitionId}" with category "${unit.category}", expected "COMBINED_EXERCISE_ENEMY"`,
      });
    }

    const key = `${position.column}:${position.row}`;
    if (occupied.has(key)) {
      violations.push({
        targetId,
        rule: "ENCOUNTER_POSITION_OVERLAP",
        message: `units[${index}] is placed at ${key}, which another unit already occupies`,
      });
    }
    occupied.add(key);
  });

  const bossCount = encounter.units.filter((unit) => unit.boss).length;
  if (bossCount !== 1) {
    violations.push({
      targetId,
      rule: "ENCOUNTER_BOSS_NOT_SINGLE",
      message: `must have exactly one unit with boss: true, got ${bossCount}`,
    });
  }
}
