import type { Violation } from "../contracts/application-error.js";
import {
  prefixViolationPaths,
  validateEvaluationRequestShape,
  type EvaluationRequestLimits,
  type EvaluationRequestShape,
} from "./evaluation-command.js";
import type { EvaluationCasePlan } from "./evaluation-runner.js";
import type { FormationInput } from "./simulate-battle-command.js";
import { validateCombinedExerciseCommandShape } from "./simulate-combined-exercise-command.js";
import type { EncounterId } from "../../domain/catalog/definitions/catalog-ids.js";

/**
 * 複合戦術演習の大量試行の1ケース。味方の編成を出撃順に持ち、敵は固定編成のIDだけで指定する。
 * 敵の編成とターン数は変更できないため、受け取る項目を持たない（R-CEX-01 #1・R-CEX-03 #1）。
 */
export interface CombinedExerciseEvaluationCaseInput extends EvaluationCasePlan {
  readonly allyFormations: readonly FormationInput[];
  readonly encounterId: EncounterId;
}

/** `09_アプリケーション設計.md`「EvaluateBattlesUseCase／EvaluateTotalWarsUseCase」の複合戦術演習版。 */
export interface EvaluateCombinedExercisesCommand extends EvaluationRequestShape {
  readonly cases: readonly CombinedExerciseEvaluationCaseInput[];
}

/**
 * 既定の要求量上限。最大構成（味方3編成×5体×6メモリー、通算15ターン完走）の1試行は約0.45秒で、
 * 上限いっぱいの要求が本番の`SIMULATION_TIMEOUT_MS=30秒`の7割に収まる回数にした
 * （`11_インフラストラクチャ設計.md`「評価リクエストの上限」、`LOAD-CEXEVAL-001`）。
 */
export const DEFAULT_COMBINED_EXERCISE_EVALUATION_LIMITS: EvaluationRequestLimits = {
  maxCases: 32,
  maxTotalRuns: 40,
};

/**
 * 共通の検証に、各ケースへ単発の複合戦術演習と同じCommand検証（編成数1～3、R-FRM-01～05、
 * R-ENH-01、R-CEX-01 #3の1編成内の重複）を加える。
 */
export function validateEvaluateCombinedExercisesCommandShape(
  command: EvaluateCombinedExercisesCommand,
  limits: EvaluationRequestLimits,
): Violation[] {
  return [
    ...validateEvaluationRequestShape(command, limits),
    ...command.cases.flatMap((caseInput, caseIndex) =>
      prefixViolationPaths(
        validateCombinedExerciseCommandShape({
          allyFormations: caseInput.allyFormations,
          encounterId: caseInput.encounterId,
          logLevel: "SUMMARY",
        }),
        `cases[${caseIndex}]`,
      ),
    ),
  ];
}
