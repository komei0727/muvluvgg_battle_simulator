import {
  toEvaluationResponseHeaderBody,
  toEvaluationUnitRecordResponseBody,
} from "./evaluate-battles-mapper.js";
import type { EvaluateCombinedExercisesCommand } from "./evaluate-combined-exercises-command.js";
import type { EvaluateCombinedExercisesResult } from "./evaluate-combined-exercises-use-case.js";
import { toFormationInput } from "./simulate-battle-request-mapper.js";
import type { CombinedExerciseEvaluationRequestBody } from "../contracts/request.js";
import type { CombinedExerciseEvaluationResponseBody } from "../contracts/response.js";
import type { EncounterId } from "../../domain/catalog/definitions/catalog-ids.js";

/**
 * 複合戦術演習版の`toEvaluateBattlesCommand`。編成は出撃順のまま渡し、並べ替えない。固定編成の
 * IDは形を検査せずに渡し、登録の有無は事前検証の`DEFINITION_NOT_FOUND`（R-CEX-01 #7）へ委ねる。
 */
export function toEvaluateCombinedExercisesCommand(
  body: CombinedExerciseEvaluationRequestBody,
): EvaluateCombinedExercisesCommand {
  return {
    seed: body.seed,
    cases: body.cases.map((caseBody) => ({
      caseId: caseBody.caseId,
      allyFormations: caseBody.allyFormations.map(toFormationInput),
      encounterId: caseBody.encounterId as EncounterId,
      runIndices: [...caseBody.runIndices],
    })),
    ...(body.expectedCatalogRevision !== undefined
      ? { expectedCatalogRevision: body.expectedCatalogRevision }
      : {}),
    ...(body.expectedEngineRevision !== undefined
      ? { expectedEngineRevision: body.expectedEngineRevision }
      : {}),
  };
}

/** `10_API設計.md`「CombinedExerciseEvaluationResponse」への変換。統計量は算出しない。 */
export function toCombinedExerciseEvaluationResponseBody(
  result: EvaluateCombinedExercisesResult,
): CombinedExerciseEvaluationResponseBody {
  return {
    ...toEvaluationResponseHeaderBody(result),
    cases: result.cases.map((caseOutcome) => ({
      caseId: caseOutcome.caseId,
      runs: caseOutcome.runs.map(({ runIndex, result: run }) => ({
        runIndex,
        totalScore: run.totalScore,
        breakCount: run.breakCount,
        completionReason: run.completionReason,
        completedTurn: run.completedTurn,
        stages: run.stages.map((stage) => ({
          formationNumber: stage.formationNumber,
          startTurn: stage.startTurn,
          endTurn: stage.endTurn,
          endReason: stage.endReason,
          score: stage.score,
          breakCount: stage.breakCount,
        })),
        units: run.units.map(toEvaluationUnitRecordResponseBody),
        allyUnitBreaks: run.allyUnitBreaks.map((entry) => ({
          ...(entry.formationNumber !== undefined
            ? { formationNumber: entry.formationNumber }
            : {}),
          unitIndex: entry.unitIndex,
          unitDefinitionId: entry.unitDefinitionId,
          breakCount: entry.breakCount,
        })),
      })),
      incompleteRunIndices: [...caseOutcome.incompleteRunIndices],
    })),
  };
}
