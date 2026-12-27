import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { toCombinedExerciseEvaluationResponseBody } from "../../../application/simulation/evaluate-combined-exercises-mapper.js";
import type { EvaluateCombinedExercisesResult } from "../../../application/simulation/evaluate-combined-exercises-use-case.js";
import { SimulationCapacityExceededError } from "../../../application/simulation/simulation-capacity-exceeded-error.js";
import type { SimulationExecutionContext } from "../../../application/simulation/simulation-execution-context.js";
import type { CombinedExerciseEvaluationRequestBody } from "../../../application/contracts/request.js";
import {
  combinedExerciseEvaluationRequestSchema,
  combinedExerciseEvaluationResponseSchema,
} from "../schemas/simulation/combined-exercise-evaluation-schema.js";
import {
  EVALUATION_ERROR_RESPONSES,
  evaluationContextFor,
  type RegisterEvaluationRouteOptions,
} from "./battle-evaluation-route.js";

export const COMBINED_EXERCISE_EVALUATIONS_PATH = "/api/v1/combined-exercise-evaluations";

/** 複合戦術演習の大量試行向けの最小port。単発と同じWorker Poolが実装する。 */
export interface EvaluateCombinedExercisesUseCasePort {
  executeCombinedExerciseEvaluation(
    request: CombinedExerciseEvaluationRequestBody,
    context: SimulationExecutionContext,
  ): Promise<EvaluateCombinedExercisesResult>;
}

export function registerCombinedExerciseEvaluationRoute(
  app: FastifyInstance,
  {
    useCase,
    shutdownGate,
    simulationTimeoutMs,
  }: RegisterEvaluationRouteOptions<EvaluateCombinedExercisesUseCasePort>,
): void {
  app.post(
    COMBINED_EXERCISE_EVALUATIONS_PATH,
    {
      schema: {
        body: combinedExerciseEvaluationRequestSchema,
        response: { 200: combinedExerciseEvaluationResponseSchema, ...EVALUATION_ERROR_RESPONSES },
      },
    },
    async (
      request: FastifyRequest<{ Body: CombinedExerciseEvaluationRequestBody }>,
      reply: FastifyReply,
    ) => {
      if (shutdownGate.isShuttingDown()) {
        throw new SimulationCapacityExceededError();
      }
      const result = await useCase.executeCombinedExerciseEvaluation(
        request.body,
        evaluationContextFor(request, simulationTimeoutMs),
      );
      request.log.info(
        {
          catalogRevision: result.catalogRevision,
          engineRevision: result.engineRevision,
          seed: result.seed,
          caseCount: result.cases.length,
          requestedRuns: result.requestedRuns,
          completedRuns: result.completedRuns,
          partial: result.partial,
        },
        "combined exercise evaluation completed",
      );
      return reply.code(200).send(toCombinedExerciseEvaluationResponseBody(result));
    },
  );
}
