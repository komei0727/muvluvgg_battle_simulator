import type {
  CombinedExerciseEvaluationRequest,
  CombinedExerciseEvaluationResponse,
  CombinedExerciseEvaluationRunResponse,
} from "../shared/api/api-contract.js";

export interface CombinedEvaluationStageValues {
  readonly score: number;
  readonly breakCount: number;
  /** 編成内の終了ターン（1〜5）。5未満は全滅として扱う。 */
  readonly turns: number;
}

export interface CombinedEvaluationResponseOptions {
  readonly catalogRevision?: string;
  readonly completed?: number;
  /** 編成ごとの成績。長さは要求の編成数に合わせる。 */
  readonly stages?: (runIndex: number) => readonly CombinedEvaluationStageValues[];
}

function defaultStages(formationCount: number, runIndex: number) {
  return Array.from({ length: formationCount }, (_value, index) => ({
    score: 1000 * (index + 1) + runIndex,
    breakCount: index + 1,
    turns: 5,
  }));
}

function runRecord(
  runIndex: number,
  formations: readonly (readonly string[])[],
  stageValues: readonly CombinedEvaluationStageValues[],
): CombinedExerciseEvaluationRunResponse {
  let startTurn = 1;
  const stages = stageValues.map(({ score, breakCount, turns }, index) => {
    const stage = {
      formationNumber: index + 1,
      startTurn,
      endTurn: startTurn + turns - 1,
      endReason: turns < 5 ? ("DEFEATED" as const) : ("TURN_LIMIT_REACHED" as const),
      score,
      breakCount,
    };
    startTurn += turns;
    return stage;
  });
  const slots = formations.flatMap((units, index) =>
    units.map((unitDefinitionId, unitIndex) => ({
      formationNumber: index + 1,
      unitIndex,
      unitDefinitionId,
    })),
  );
  return {
    runIndex,
    totalScore: stages.reduce((total, stage) => total + stage.score, 0),
    breakCount: stages.reduce((total, stage) => total + stage.breakCount, 0),
    completionReason:
      stages.at(-1)?.endReason === "DEFEATED" ? "ALLY_DEFEATED" : "TURN_LIMIT_REACHED",
    completedTurn: startTurn - 1,
    stages,
    units: slots.map((slot) => ({
      ...slot,
      side: "ALLY" as const,
      damageDealt: 100 * slot.formationNumber + slot.unitIndex,
      damageTaken: 0,
      healingDone: 0,
      finalHp: 100,
      maximumHp: 100,
      combatStatus: "ACTIVE" as const,
      appearanceNumber: 1,
    })),
    // ブレイクはすべて各編成の先頭の枠が起こす。
    allyUnitBreaks: slots.map((slot) => ({
      ...slot,
      breakCount: slot.unitIndex === 0 ? (stages[slot.formationNumber - 1]?.breakCount ?? 0) : 0,
    })),
  };
}

/** 複合戦術演習版の`evaluationResponseFor`。要求の編成・試行番号をそのまま映す。 */
export function combinedEvaluationResponseFor(
  request: CombinedExerciseEvaluationRequest,
  options: CombinedEvaluationResponseOptions = {},
): CombinedExerciseEvaluationResponse {
  const cases = request.cases.map((caseRequest) => {
    const formations = caseRequest.allyFormations.map((formation) =>
      formation.units.map((unit) => unit.unitDefinitionId),
    );
    const completed = options.completed ?? caseRequest.runIndices.length;
    return {
      caseId: caseRequest.caseId,
      runs: caseRequest.runIndices
        .slice(0, completed)
        .map((runIndex) =>
          runRecord(
            runIndex,
            formations,
            options.stages?.(runIndex) ?? defaultStages(formations.length, runIndex),
          ),
        ),
      incompleteRunIndices: caseRequest.runIndices.slice(completed),
    };
  });
  const requestedRuns = request.cases.reduce((total, c) => total + c.runIndices.length, 0);
  const completedRuns = cases.reduce((total, c) => total + c.runs.length, 0);
  return {
    schemaVersion: 1,
    seed: request.seed,
    seedDerivationVersion: "MULBERRY32_FNV1A_SPLITMIX32_V1",
    catalogRevision: options.catalogRevision ?? "rev-1",
    engineRevision: "engine-1",
    requestedRuns,
    completedRuns,
    partial: completedRuns < requestedRuns,
    cases,
  };
}
