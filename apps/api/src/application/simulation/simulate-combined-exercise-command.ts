import type { Violation } from "../contracts/application-error.js";
import { validateFormationSequence } from "./formation-sequence-validation.js";
import { validateLogLevel, type FormationInput, type LogLevel } from "./simulate-battle-command.js";
import type { EncounterId } from "../../domain/catalog/definitions/catalog-ids.js";

/**
 * `09_アプリケーション設計.md`「SimulateCombinedExerciseCommand」。味方の編成を出撃順に持ち、
 * 敵は固定編成のIDだけで指定する。敵の編成とターン数は変更できない（R-CEX-01 #1・R-CEX-03 #1）
 * ため、受け取る項目を持たない。
 */
export interface SimulateCombinedExerciseCommand {
  readonly allyFormations: readonly FormationInput[];
  readonly encounterId: EncounterId;
  readonly logLevel: LogLevel;
}

/**
 * 複合戦術演習のCommand検証。違反はまとめて返し、Catalogへはアクセスしない。固定編成の存在は
 * Catalogを要するため、参照検証（`runCombinedExercisePreflight`）が扱う。
 */
export function validateCombinedExerciseCommandShape(
  command: SimulateCombinedExerciseCommand,
): Violation[] {
  const violations = validateFormationSequence(
    command.allyFormations,
    "allyFormations",
    "R-CEX-01",
  );

  validateLogLevel(command.logLevel, violations);

  return violations;
}
