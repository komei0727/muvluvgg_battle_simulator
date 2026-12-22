import { battleUnitStateResponseSchema } from "./simulation-schema.js";
import {
  tacticalExerciseRequestDocSchema,
  tacticalExerciseRequestSchema,
} from "./tactical-exercise-schema.js";

/**
 * `POST /api/v1/tactical-exercise-previews`のJSON Schema（`10_API設計.md`「戦術演習の開始時点を
 * プレビューする」）。リクエストは単発の演習と同じschemaを使う——同じ編成JSONが片方でだけ通る
 * 状態を作らないため。`options.logLevel`はログを返さないこのエンドポイントでは使わないが、
 * 単発実行の本文をそのまま送れるよう受け付ける。
 */
export const tacticalExercisePreviewRequestSchema = tacticalExerciseRequestSchema;

export const tacticalExercisePreviewRequestDocSchema = tacticalExerciseRequestDocSchema;

/**
 * 行動トレースの`ACTION_QUEUE_CREATED`の予約と同じ形。`actionSpeed`は丸めない——ラボが詳細ログの
 * 最初の行動キューとそのまま比べるため。
 */
const exercisePreviewActionReservationResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["battleUnitId", "reservedActionKind", "actionSpeed"],
  properties: {
    battleUnitId: { type: "string" },
    reservedActionKind: { type: "string", enum: ["AS", "EX"] },
    actionSpeed: { type: "number" },
  },
} as const;

/** `10_API設計.md`「OpeningTargetSelectionResponse」。 */
const openingTargetSelectionResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["turnNumber", "selectedUnitIds", "candidateUnitIds", "fallbackDepth"],
  properties: {
    turnNumber: { type: "integer", minimum: 0 },
    selectedUnitIds: { type: "array", items: { type: "string" } },
    candidateUnitIds: { type: "array", items: { type: "string" } },
    candidateValues: { type: "array", items: { type: "number" } },
    candidateValueKey: { type: "string" },
    precedingOrderKeys: { type: "array", items: { type: "string" } },
    fallbackDepth: { type: "integer", minimum: 0 },
  },
} as const;

/** `10_API設計.md`「StatTargetResolutionResponse」。 */
const statTargetResolutionResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "ownerKind",
    "side",
    "sequence",
    "targetBindingId",
    "orderKeys",
    "contextDependent",
    "effectActionDefinitionIds",
    "openingSelections",
  ],
  properties: {
    ownerKind: { type: "string", enum: ["UNIT", "MEMORY"] },
    side: { type: "string", enum: ["ALLY", "ENEMY"] },
    battleUnitId: { type: "string" },
    unitDefinitionId: { type: "string" },
    skillDefinitionId: { type: "string" },
    skillType: { type: "string" },
    memoryDefinitionId: { type: "string" },
    memoryIndex: { type: "integer", minimum: 0 },
    sequence: { type: "string", enum: ["RESOLUTION", "CHARGE_RELEASE", "TRIGGERED_EFFECT"] },
    triggeredEffectIndex: { type: "integer", minimum: 0 },
    targetBindingId: { type: "string" },
    orderKeys: { type: "array", items: { type: "string" } },
    contextDependent: { type: "boolean" },
    candidateUnitIds: { type: "array", items: { type: "string" } },
    selectedUnitIds: { type: "array", items: { type: "string" } },
    fallbackDepth: { type: "integer", minimum: 0 },
    candidateValues: { type: "array", items: { type: "number" } },
    candidateValueKey: { type: "string" },
    precedingOrderKeys: { type: "array", items: { type: "string" } },
    effectActionDefinitionIds: { type: "array", items: { type: "string" } },
    openingSelections: { type: "array", items: openingTargetSelectionResponseSchema },
  },
} as const;

/** `10_API設計.md`「TacticalExercisePreviewResponse」。 */
export const tacticalExercisePreviewResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "schemaVersion",
    "catalogRevision",
    "turnNumber",
    "units",
    "actionQueue",
    "targetResolutions",
  ],
  properties: {
    schemaVersion: { type: "integer" },
    catalogRevision: { type: "string" },
    turnNumber: { type: "integer", minimum: 0 },
    units: { type: "array", items: battleUnitStateResponseSchema },
    actionQueue: { type: "array", items: exercisePreviewActionReservationResponseSchema },
    targetResolutions: { type: "array", items: statTargetResolutionResponseSchema },
  },
} as const;
