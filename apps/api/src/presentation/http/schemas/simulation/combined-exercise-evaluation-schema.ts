import {
  caseIdDocSchema,
  evaluationCaseResponseSchema,
  evaluationRequestCommonDocProperties,
  evaluationRequestCommonProperties,
  evaluationResponseHeaderDocProperties,
  evaluationResponseHeaderProperties,
  evaluationResponseHeaderRequired,
  evaluationUnitRecordResponseSchema,
  runIndicesDocSchema,
} from "./battle-evaluation-schema.js";
import {
  appearanceNumberSchema,
  combinedExerciseCombatStatusSchema,
  turnNumberSchema,
} from "./combined-exercise-schema.js";
import { formationRequestSchema } from "./simulation-schema.js";
import { allyUnitBreakCountResponseSchema } from "./tactical-exercise-evaluation-schema.js";
import { formationListRequestDocSchema, formationNumberSchema } from "./total-war-schema.js";
import { combinedExerciseStageResponseSchema } from "../battle-log/battle-log-schema.js";

/**
 * `POST /api/v1/combined-exercise-evaluations`のJSON Schema（`10_API設計.md`「複合戦術演習を
 * 大量試行する」）。編成数1～3件・試行番号の範囲などは単発と同じく`422`で返すため実行時schemaでは
 * 絞らない。敵の編成とターン数は受け取らず（R-CEX-01 #1・R-CEX-03 #1）、
 * `additionalProperties: false`が構造違反として拒否する。
 */
const combinedExerciseEvaluationCaseRequestSchema = {
  type: "object",
  additionalProperties: false,
  required: ["caseId", "allyFormations", "encounterId", "runIndices"],
  properties: {
    caseId: { type: "string" },
    allyFormations: { type: "array", items: formationRequestSchema },
    encounterId: { type: "string" },
    runIndices: { type: "array", items: { type: "integer" } },
  },
} as const;

export const combinedExerciseEvaluationRequestSchema = {
  type: "object",
  additionalProperties: false,
  required: ["seed", "cases"],
  properties: {
    ...evaluationRequestCommonProperties,
    cases: { type: "array", items: combinedExerciseEvaluationCaseRequestSchema },
  },
} as const;

export const combinedExerciseEvaluationRequestDocSchema = {
  ...combinedExerciseEvaluationRequestSchema,
  properties: {
    ...evaluationRequestCommonDocProperties,
    cases: {
      type: "array",
      minItems: 1,
      items: {
        ...combinedExerciseEvaluationCaseRequestSchema,
        properties: {
          caseId: caseIdDocSchema,
          allyFormations: formationListRequestDocSchema,
          encounterId: { type: "string" },
          runIndices: runIndicesDocSchema,
        },
      },
    },
  },
} as const;

/** 全編成が必ず出撃し、補正率は登場回数で決まるため、総力戦の`deployed`・`reappearance`は持たない。 */
const {
  deployed: _deployed,
  reappearance: _reappearance,
  ...unitRecordProperties
} = evaluationUnitRecordResponseSchema.properties;

const combinedExerciseEvaluationUnitRecordResponseSchema = {
  ...evaluationUnitRecordResponseSchema,
  required: [...evaluationUnitRecordResponseSchema.required, "formationNumber", "appearanceNumber"],
  properties: {
    ...unitRecordProperties,
    combatStatus: combinedExerciseCombatStatusSchema,
    appearanceNumber: appearanceNumberSchema,
  },
} as const;

const combinedExerciseAllyUnitBreakCountResponseSchema = {
  ...allyUnitBreakCountResponseSchema,
  required: [...allyUnitBreakCountResponseSchema.required, "formationNumber"],
  properties: {
    ...allyUnitBreakCountResponseSchema.properties,
    formationNumber: formationNumberSchema,
  },
} as const;

/** `10_API設計.md`「CombinedExerciseEvaluationRunResponse」。勝敗を持たない（R-CEX-07 #4）。 */
const combinedExerciseEvaluationRunResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "runIndex",
    "totalScore",
    "breakCount",
    "completionReason",
    "completedTurn",
    "stages",
    "units",
    "allyUnitBreaks",
  ],
  properties: {
    runIndex: { type: "integer", minimum: 0 },
    totalScore: { type: "integer", minimum: 0 },
    breakCount: { type: "integer", minimum: 0 },
    completionReason: { type: "string", enum: ["ALLY_DEFEATED", "TURN_LIMIT_REACHED"] },
    completedTurn: turnNumberSchema,
    stages: { type: "array", items: combinedExerciseStageResponseSchema },
    units: { type: "array", items: combinedExerciseEvaluationUnitRecordResponseSchema },
    allyUnitBreaks: { type: "array", items: combinedExerciseAllyUnitBreakCountResponseSchema },
  },
} as const;

export const combinedExerciseEvaluationResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: evaluationResponseHeaderRequired,
  properties: {
    ...evaluationResponseHeaderProperties,
    cases: {
      type: "array",
      items: evaluationCaseResponseSchema(combinedExerciseEvaluationRunResponseSchema),
    },
  },
} as const;

const combinedExerciseEvaluationRunResponseDocSchema = {
  ...combinedExerciseEvaluationRunResponseSchema,
  properties: {
    ...combinedExerciseEvaluationRunResponseSchema.properties,
    units: {
      ...combinedExerciseEvaluationRunResponseSchema.properties.units,
      description:
        "One entry per slot, identified by (side, formationNumber, unitIndex). For enemies, unitIndex is the position in the encounter's units and formationNumber is always 1. Totals cover the whole battle.",
    },
    allyUnitBreaks: {
      ...combinedExerciseEvaluationRunResponseSchema.properties.allyUnitBreaks,
      description:
        "Breaks caused by each ally slot, one entry per requested unit (formationNumber, unitIndex). Only breaks whose source is an ally slot are counted, so the entries sum to at most breakCount.",
    },
  },
} as const;

export const combinedExerciseEvaluationResponseDocSchema = {
  ...combinedExerciseEvaluationResponseSchema,
  properties: {
    ...evaluationResponseHeaderDocProperties,
    cases: {
      type: "array",
      items: evaluationCaseResponseSchema(combinedExerciseEvaluationRunResponseDocSchema),
    },
  },
} as const;
