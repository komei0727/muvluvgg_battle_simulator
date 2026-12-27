import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { toTacticalExercisePreviewResponseBody } from "../../../application/simulation/preview-tactical-exercise-response-mapper.js";
import type { PreviewTacticalExerciseResult } from "../../../application/simulation/preview-tactical-exercise-use-case.js";
import { SimulationCapacityExceededError } from "../../../application/simulation/simulation-capacity-exceeded-error.js";
import type { SimulationExecutionContext } from "../../../application/simulation/simulation-execution-context.js";
import type { TacticalExerciseRequestBody } from "../../../application/contracts/request.js";
import {
  tacticalExercisePreviewRequestSchema,
  tacticalExercisePreviewResponseSchema,
} from "../schemas/simulation/tactical-exercise-preview-schema.js";
import {
  EVALUATION_ERROR_RESPONSES,
  evaluationContextFor,
  type RegisterEvaluationRouteOptions,
} from "./battle-evaluation-route.js";

export const TACTICAL_EXERCISE_PREVIEWS_PATH = "/api/v1/tactical-exercise-previews";

/**
 * 戦術演習の開始時点プレビュー向けの最小port。単発の演習と同じWorker Poolが実装し、
 * 同じタイムアウト・容量制御・Catalogリビジョン検査を共有する。
 */
export interface PreviewTacticalExerciseUseCasePort {
  executeTacticalExercisePreview(
    request: TacticalExerciseRequestBody,
    context: SimulationExecutionContext,
  ): Promise<PreviewTacticalExerciseResult>;
}

/**
 * 大量試行APIと同じ配備設定（`EVALUATION_ENDPOINT_ENABLED`）で開閉する。分析用の入口であり、
 * 無効な配備では`ENDPOINT_DISABLED`（404）を返す。
 */
export function registerTacticalExercisePreviewRoute(
  app: FastifyInstance,
  {
    useCase,
    shutdownGate,
    simulationTimeoutMs,
  }: RegisterEvaluationRouteOptions<PreviewTacticalExerciseUseCasePort>,
): void {
  app.post(
    TACTICAL_EXERCISE_PREVIEWS_PATH,
    {
      schema: {
        body: tacticalExercisePreviewRequestSchema,
        response: { 200: tacticalExercisePreviewResponseSchema, ...EVALUATION_ERROR_RESPONSES },
      },
    },
    async (request: FastifyRequest<{ Body: TacticalExerciseRequestBody }>, reply: FastifyReply) => {
      if (shutdownGate.isShuttingDown()) {
        throw new SimulationCapacityExceededError();
      }
      const result = await useCase.executeTacticalExercisePreview(
        request.body,
        evaluationContextFor(request, simulationTimeoutMs),
      );
      request.log.info(
        {
          catalogRevision: result.catalogRevision,
          replayed: request.body.replay !== undefined,
          targetResolutionCount: result.targetResolutions.length,
        },
        "tactical exercise preview completed",
      );
      return reply.code(200).send(toTacticalExercisePreviewResponseBody(result));
    },
  );
}
