import {
  formationPositionResponseSchema,
  formationRequestSchema,
  globalCoordinateResponseSchema,
  simulationOptionsRequestDocSchema,
  simulationOptionsRequestSchema,
  simulationReplayRequestDocSchema,
  simulationReplayRequestSchema,
  stateTransitionResponseSchema,
  unitBattleSummaryResponseSchema,
} from "./simulation-schema.js";
import {
  exerciseBattleStateDeltaResponseSchema,
  exerciseBreakResponseSchema,
} from "./tactical-exercise-schema.js";
import {
  formationListRequestDocSchema,
  formationNumberSchema,
  totalWarBattleStateDeltaResponseSchema,
  totalWarBattleStateResponseSchema,
  totalWarBattleUnitStateResponseSchema,
} from "./total-war-schema.js";
import {
  battleLogEventResponseSchema,
  combinedExerciseBattleLogEventResponseDocSchema,
  combinedExerciseStageResponseSchema,
} from "../battle-log/battle-log-schema.js";

/**
 * `POST /api/v1/combined-exercise-simulations`のJSON Schema（`10_API設計.md`
 * 「複合戦術演習をシミュレーションする」）。
 *
 * 編成数の1～3件（R-CEX-01 #1）を実行時schemaで絞らない理由は`total-war-schema.ts`と同じで、
 * 件数の違反はアプリケーション検証の`422 INVALID_COMMAND`が返す。敵の編成とターン数は
 * 受け取らず（R-CEX-01 #4・#6）、未定義のプロパティとして`400`で拒否する。
 */
export const combinedExerciseRequestSchema = {
  type: "object",
  additionalProperties: false,
  required: ["allyFormations", "encounterId"],
  properties: {
    allyFormations: { type: "array", items: formationRequestSchema },
    encounterId: { type: "string" },
    options: simulationOptionsRequestSchema,
    replay: simulationReplayRequestSchema,
  },
} as const;

export const combinedExerciseRequestDocSchema = {
  type: "object",
  additionalProperties: false,
  required: ["allyFormations", "encounterId"],
  properties: {
    allyFormations: formationListRequestDocSchema,
    encounterId: { type: "string" },
    options: simulationOptionsRequestDocSchema,
    replay: simulationReplayRequestDocSchema,
  },
} as const;

/**
 * 撤退（R-CEX-04 #5）を加えた戦闘状態。複合戦術演習だけで起こるため、既存エンドポイントの
 * 列挙へは足さない。
 */
export const combinedExerciseCombatStatusSchema = {
  type: "string",
  enum: ["ACTIVE", "DEFEATED", "WITHDRAWN"],
} as const;

/** 通算ターン（1編成5ターン×最大3編成）。 */
export const turnNumberSchema = { type: "integer", minimum: 1, maximum: 15 } as const;

/** R-CEX-02 #1: 登場回数。敵は常に1。 */
export const appearanceNumberSchema = { type: "integer", minimum: 1, maximum: 3 } as const;

const combinedExerciseBattleUnitStateResponseSchema = {
  ...totalWarBattleUnitStateResponseSchema,
  properties: {
    ...totalWarBattleUnitStateResponseSchema.properties,
    combatStatus: combinedExerciseCombatStatusSchema,
  },
} as const;

const combinedExerciseBattleStateResponseSchema = {
  ...totalWarBattleStateResponseSchema,
  properties: {
    ...totalWarBattleStateResponseSchema.properties,
    units: { type: "array", items: combinedExerciseBattleUnitStateResponseSchema },
  },
} as const;

/** 戦術演習の差分（`exercise`／`baseCombatStats`）と総力戦の差分（`addedUnits`／`formations`）の両方を持つ。 */
const combinedExerciseStateTransitionResponseSchema = {
  ...stateTransitionResponseSchema,
  properties: {
    ...stateTransitionResponseSchema.properties,
    delta: {
      ...exerciseBattleStateDeltaResponseSchema,
      properties: {
        ...exerciseBattleStateDeltaResponseSchema.properties,
        addedUnits: { type: "array", items: combinedExerciseBattleUnitStateResponseSchema },
        formations: totalWarBattleStateDeltaResponseSchema.properties.formations,
      },
    },
  },
} as const;

/** 全編成が必ず出撃するため、総力戦の`deployed`は持たない。 */
const combinedExerciseUnitBattleSummaryResponseSchema = {
  ...unitBattleSummaryResponseSchema,
  required: [...unitBattleSummaryResponseSchema.required, "formationNumber"],
  properties: {
    ...unitBattleSummaryResponseSchema.properties,
    combatStatus: combinedExerciseCombatStatusSchema,
    formationNumber: formationNumberSchema,
  },
} as const;

/** `10_API設計.md`「CombinedExerciseUnitRosterResponse」。 */
const combinedExerciseUnitRosterResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "battleUnitId",
    "unitDefinitionId",
    "side",
    "formationNumber",
    "formationPosition",
    "coordinate",
    "appearanceNumber",
    "boss",
  ],
  properties: {
    battleUnitId: { type: "string" },
    unitDefinitionId: { type: "string" },
    side: { type: "string", enum: ["ALLY", "ENEMY"] },
    formationNumber: formationNumberSchema,
    formationPosition: formationPositionResponseSchema,
    coordinate: globalCoordinateResponseSchema,
    appearanceNumber: appearanceNumberSchema,
    boss: { type: "boolean" },
  },
} as const;

/** `10_API設計.md`「CombinedExerciseBreakResponse」（R-CEX-07 #5）。 */
const combinedExerciseBreakResponseSchema = {
  ...exerciseBreakResponseSchema,
  required: [...exerciseBreakResponseSchema.required, "formationNumber", "overkillDamage"],
  properties: {
    ...exerciseBreakResponseSchema.properties,
    turnNumber: turnNumberSchema,
    formationNumber: formationNumberSchema,
    overkillDamage: { type: "integer", minimum: 0 },
  },
} as const;

/** `10_API設計.md`「CombinedExerciseResultResponse」の`escortDefeats`の要素（R-CEX-07 #7）。 */
const escortDefeatResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: ["battleUnitId", "unitDefinitionId", "turnNumber", "formationNumber"],
  properties: {
    battleUnitId: { type: "string" },
    unitDefinitionId: { type: "string" },
    turnNumber: turnNumberSchema,
    formationNumber: formationNumberSchema,
  },
} as const;

/** `10_API設計.md`「CombinedExerciseResultResponse」。勝敗を持たない（R-CEX-07 #4）。 */
const combinedExerciseResultResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "completionReason",
    "completedTurn",
    "totalScore",
    "breakCount",
    "breaks",
    "stages",
    "escortDefeats",
  ],
  properties: {
    completionReason: { type: "string", enum: ["TURN_LIMIT_REACHED", "ALLY_DEFEATED"] },
    completedTurn: turnNumberSchema,
    totalScore: { type: "integer", minimum: 0 },
    breakCount: { type: "integer", minimum: 0 },
    breaks: { type: "array", items: combinedExerciseBreakResponseSchema },
    stages: { type: "array", items: combinedExerciseStageResponseSchema },
    escortDefeats: { type: "array", items: escortDefeatResponseSchema },
  },
} as const;

/** `200 OK`成功レスポンスbody schema（`10_API設計.md`「CombinedExerciseResponse」）。 */
export const combinedExerciseResponseSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "schemaVersion",
    "battleId",
    "catalogRevision",
    "encounterId",
    "result",
    "initialState",
    "unitRoster",
    "unitSummaries",
    "events",
    "stateTransitions",
  ],
  properties: {
    schemaVersion: { type: "integer" },
    battleId: { type: "string" },
    catalogRevision: { type: "string" },
    encounterId: { type: "string" },
    result: combinedExerciseResultResponseSchema,
    initialState: combinedExerciseBattleStateResponseSchema,
    finalState: combinedExerciseBattleStateResponseSchema,
    unitRoster: { type: "array", items: combinedExerciseUnitRosterResponseSchema },
    unitSummaries: { type: "array", items: combinedExerciseUnitBattleSummaryResponseSchema },
    events: { type: "array", items: battleLogEventResponseSchema },
    stateTransitions: { type: "array", items: combinedExerciseStateTransitionResponseSchema },
  },
} as const;

/** OpenAPI公開専用の`200`成功レスポンスschema。実行時schemaとの違いは`events[].details`だけ。 */
export const combinedExerciseResponseDocSchema = {
  ...combinedExerciseResponseSchema,
  properties: {
    ...combinedExerciseResponseSchema.properties,
    events: { type: "array", items: combinedExerciseBattleLogEventResponseDocSchema },
  },
} as const;
