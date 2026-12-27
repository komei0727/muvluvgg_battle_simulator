import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { toCombinedExerciseResponseBody } from "../../../application/simulation/simulate-combined-exercise-response-mapper.js";
import { SimulationCapacityExceededError } from "../../../application/simulation/simulation-capacity-exceeded-error.js";
import type { SimulationExecutionContext } from "../../../application/simulation/simulation-execution-context.js";
import type { SimulateCombinedExerciseResult } from "../../../application/simulation/simulation-result-assembler.js";
import type { CombinedExerciseRequestBody } from "../../../application/contracts/request.js";
import {
  combinedExerciseRequestSchema,
  combinedExerciseResponseSchema,
} from "../schemas/simulation/combined-exercise-schema.js";
import { getRequestExecutionState } from "../protocol/request-id/request-id.js";
import {
  REPLAYABLE_ERROR_RESPONSES,
  rejectReplayWhenDisabled,
  type ShutdownGatePort,
} from "./simulation-route.js";

export const COMBINED_EXERCISE_SIMULATIONS_PATH = "/api/v1/combined-exercise-simulations";

/**
 * 複合戦術演習（UC-06）向けの最小port。`SimulateTotalWarUseCasePort`と同じ理由で
 * application層の型だけで表現する。本番実装は戦闘POSTと同じ`SimulationWorkerPool`である。
 */
export interface SimulateCombinedExerciseUseCasePort {
  executeCombinedExercise(
    request: CombinedExerciseRequestBody,
    context: SimulationExecutionContext,
  ): Promise<SimulateCombinedExerciseResult>;
}

export interface RegisterCombinedExerciseRouteOptions {
  readonly useCase: SimulateCombinedExerciseUseCasePort;
  readonly shutdownGate: ShutdownGatePort;
  readonly simulationTimeoutMs: number;
  /** 再生指定を受け付けるか。大量試行APIを開いた配備だけで`true`にする。 */
  readonly replayEnabled: boolean;
}

export function registerCombinedExerciseRoute(
  app: FastifyInstance,
  {
    useCase,
    shutdownGate,
    simulationTimeoutMs,
    replayEnabled,
  }: RegisterCombinedExerciseRouteOptions,
): void {
  app.post(
    COMBINED_EXERCISE_SIMULATIONS_PATH,
    {
      preValidation: rejectReplayWhenDisabled(replayEnabled),
      schema: {
        body: combinedExerciseRequestSchema,
        response: { 200: combinedExerciseResponseSchema, ...REPLAYABLE_ERROR_RESPONSES },
      },
    },
    async (request: FastifyRequest<{ Body: CombinedExerciseRequestBody }>, reply: FastifyReply) => {
      // 同じWorker Poolを使うため、戦闘POSTと同じくGraceful Shutdown中は新しい受付を止める。
      if (shutdownGate.isShuttingDown()) {
        throw new SimulationCapacityExceededError();
      }

      // `onRequest`が全リクエストで先に`trackRequestExecution`を登録済みのため、必ず存在する。
      const { requestId, cancellationController } = getRequestExecutionState(request)!;
      const context: SimulationExecutionContext = {
        requestId,
        deadlineEpochMs: Date.now() + simulationTimeoutMs,
        cancellationSignal: cancellationController.signal,
      };
      const result = await useCase.executeCombinedExercise(request.body, context);
      const body = toCombinedExerciseResponseBody(result);
      // `11_インフラストラクチャ設計.md`「ログイベント」戦闘完了行。勝敗の代わりにスコアと
      // 編成数を記録する。
      request.log.info(
        {
          catalogRevision: result.catalogRevision,
          battleId: result.battleId,
          encounterId: result.encounterId,
          completionReason: result.completionReason,
          completedTurn: result.completedTurn,
          totalScore: result.totalScore,
          breakCount: result.breakCount,
          stageCount: result.stages.length,
          eventCount: result.events.length,
          stateTransitionCount: result.stateTransitions.length,
        },
        "combined exercise completed",
      );
      return reply.code(200).send(body);
    },
  );
}
