/** `GET /api/v1/evaluation-environment`の成功レスポンス。 */
export const evaluationEnvironmentResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["catalogRevision", "engineRevision", "seedDerivationVersion"],
  properties: {
    catalogRevision: { type: "string" },
    engineRevision: {
      type: "string",
      description: "Identifies the battle implementation, fixed at server start.",
    },
    seedDerivationVersion: { type: "string" },
  },
} as const;
