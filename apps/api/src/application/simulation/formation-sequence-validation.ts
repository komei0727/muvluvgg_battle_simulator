import type { Violation } from "../contracts/application-error.js";
import { validateFormationShape, type FormationInput } from "./simulate-battle-command.js";
import type {
  MemoryDefinitionId,
  UnitDefinitionId,
} from "../../domain/catalog/definitions/catalog-ids.js";

const MIN_FORMATIONS = 1;
const MAX_FORMATIONS = 3;

/**
 * 出撃順の編成列1つ分のCommand検証。各編成へ通常戦闘と同じ編成検証（R-FRM-01～05、R-ENH-01）を
 * 適用し、編成数と1編成内の重複を加える。総力戦（R-TWR-01 #1・#3・#4）と複合戦術演習
 * （R-CEX-01 #1～#3）で規則は同じで、重複の違反に付ける`ruleId`だけがモードごとに異なる。
 *
 * Domainの`validateTotalWarFormations`は最初の違反で例外を投げ、メモリーIDの存在確認に
 * Catalogを要するため、ここでは同じ規則を違反の収集として持つ。Domain側の検証は
 * 集約の生成直前に不変条件として改めて通す。
 */
export function validateFormationSequence(
  formations: readonly FormationInput[],
  path: string,
  ruleId: string,
): Violation[] {
  const violations: Violation[] = [];
  if (formations.length < MIN_FORMATIONS || formations.length > MAX_FORMATIONS) {
    violations.push({
      path,
      reason: `must contain between ${MIN_FORMATIONS} and ${MAX_FORMATIONS} formations, got ${formations.length}`,
    });
  }

  formations.forEach((formation, formationIndex) => {
    const formationPath = `${path}[${formationIndex}]`;
    violations.push(...validateFormationShape(formation, formationPath));
    violations.push(...findDuplicateUnits(formation, formationPath, ruleId));
    violations.push(...findDuplicateMemories(formation, formationPath, ruleId));
  });

  return violations;
}

/** 同じキャラクターの衣装違いは別の`UnitDefinitionId`なので重複に数えない。 */
function findDuplicateUnits(formation: FormationInput, path: string, ruleId: string): Violation[] {
  const seen = new Set<UnitDefinitionId>();
  const violations: Violation[] = [];
  formation.slots.forEach((slot, slotIndex) => {
    if (seen.has(slot.unitDefinitionId)) {
      violations.push({
        path: `${path}.slots[${slotIndex}].unitDefinitionId`,
        definitionId: slot.unitDefinitionId,
        ruleId,
        reason: `duplicates a UnitDefinitionId already placed in this formation: "${slot.unitDefinitionId}"`,
      });
    }
    seen.add(slot.unitDefinitionId);
  });
  return violations;
}

function findDuplicateMemories(
  formation: FormationInput,
  path: string,
  ruleId: string,
): Violation[] {
  const seen = new Set<MemoryDefinitionId>();
  const violations: Violation[] = [];
  formation.memoryDefinitionIds.forEach((memoryDefinitionId, memoryIndex) => {
    if (seen.has(memoryDefinitionId)) {
      violations.push({
        path: `${path}.memoryDefinitionIds[${memoryIndex}]`,
        definitionId: memoryDefinitionId,
        ruleId,
        reason: `duplicates a MemoryDefinitionId already assigned to this formation: "${memoryDefinitionId}"`,
      });
    }
    seen.add(memoryDefinitionId);
  });
  return violations;
}
