import type { FastifyInstance, FastifyReply } from "fastify";
import type { EvaluationEnvironment } from "../../../application/simulation/evaluation-runtime-info.js";
import { errorResponseSchema } from "../schemas/error/error-schema.js";
import { evaluationEnvironmentResponseSchema } from "../schemas/simulation/evaluation-environment-schema.js";

export const EVALUATION_ENVIRONMENT_PATH = "/api/v1/evaluation-environment";

/** 起動時に確定した識別情報を返すだけの同期port。戦闘もWorkerも使わない。 */
export interface GetEvaluationEnvironmentUseCasePort {
  execute(): EvaluationEnvironment;
}

/**
 * body検証が無いため、アクセスキー（401）・提供可否（404）・`Accept`（406）・予期しない
 * 例外（500）だけを文書化する。
 */
const EVALUATION_ENVIRONMENT_ERROR_RESPONSES = {
  401: errorResponseSchema,
  404: errorResponseSchema,
  406: errorResponseSchema,
  500: errorResponseSchema,
} as const;

/**
 * 大量試行APIと同じ配備設定（`EVALUATION_ENDPOINT_ENABLED`）で開閉する。再生指定を組み立てる
 * ためだけにあり、無効な配備では`ENDPOINT_DISABLED`（404）を返す。
 */
export function registerEvaluationEnvironmentRoute(
  app: FastifyInstance,
  useCase: GetEvaluationEnvironmentUseCasePort,
): void {
  app.get(
    EVALUATION_ENVIRONMENT_PATH,
    {
      schema: {
        response: {
          200: evaluationEnvironmentResponseSchema,
          ...EVALUATION_ENVIRONMENT_ERROR_RESPONSES,
        },
      },
    },
    (_request, reply: FastifyReply) => {
      void reply.code(200).send(useCase.execute());
    },
  );
}
