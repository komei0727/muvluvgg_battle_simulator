import { CATALOG_REVISION } from "../fixtures/catalog.js";

export interface CombinedEvaluationRequestBody {
  readonly seed: string;
  readonly cases: readonly {
    readonly caseId: string;
    readonly allyFormations: readonly {
      readonly units: readonly { readonly unitDefinitionId: string }[];
    }[];
    readonly runIndices: readonly number[];
  }[];
}

/**
 * 1試行の記録。戦術演習版のmockと同じく、観測値は試行番号だけから決める。4の倍数の試行では
 * 最後の編成が3ターンで全滅し、全滅率が編成ごとに異なる標本になる。
 */
function runRecord(runIndex: number, formations: readonly (readonly string[])[]) {
  const stages = formations.map((_units, index) => {
    const defeated = index === formations.length - 1 && runIndex % 4 === 0;
    const startTurn = index * 5 + 1;
    return {
      formationNumber: index + 1,
      startTurn,
      endTurn: startTurn + (defeated ? 2 : 4),
      endReason: defeated ? "DEFEATED" : "TURN_LIMIT_REACHED",
      score: 20_000 - index * 8_000 + ((runIndex * 7) % 40) * 100,
      breakCount: 4 - index + (runIndex % 3),
    };
  });
  const slots = formations.flatMap((units, index) =>
    units.map((unitDefinitionId, unitIndex) => ({
      formationNumber: index + 1,
      unitIndex,
      unitDefinitionId,
    })),
  );
  const lastStage = stages.at(-1);
  return {
    runIndex,
    totalScore: stages.reduce((total, stage) => total + stage.score, 0),
    breakCount: stages.reduce((total, stage) => total + stage.breakCount, 0),
    completionReason: lastStage?.endReason === "DEFEATED" ? "ALLY_DEFEATED" : "TURN_LIMIT_REACHED",
    completedTurn: lastStage?.endTurn ?? 0,
    stages,
    units: slots.map((slot) => ({
      ...slot,
      side: "ALLY",
      damageDealt: (stages[slot.formationNumber - 1]?.score ?? 0) + slot.unitIndex,
      damageTaken: 0,
      healingDone: 0,
      finalHp: 100,
      maximumHp: 100,
      combatStatus: "ACTIVE",
      appearanceNumber: slot.formationNumber,
    })),
    // ブレイクはすべて各編成の先頭の枠が起こす。
    allyUnitBreaks: slots.map((slot) => ({
      ...slot,
      breakCount: slot.unitIndex === 0 ? (stages[slot.formationNumber - 1]?.breakCount ?? 0) : 0,
    })),
  };
}

/** 要求された試行をすべて完了した応答。 */
export function combinedEvaluationResponse(request: CombinedEvaluationRequestBody) {
  const requestedRuns = request.cases.reduce(
    (total, { runIndices }) => total + runIndices.length,
    0,
  );
  return {
    schemaVersion: 1,
    seed: request.seed,
    seedDerivationVersion: "MULBERRY32_FNV1A_SPLITMIX32_V1",
    catalogRevision: CATALOG_REVISION,
    engineRevision: "e2e-engine",
    requestedRuns,
    completedRuns: requestedRuns,
    partial: false,
    cases: request.cases.map(({ caseId, allyFormations, runIndices }) => {
      const formations = allyFormations.map(({ units }) =>
        units.map((unit) => unit.unitDefinitionId),
      );
      return {
        caseId,
        runs: runIndices.map((runIndex) => runRecord(runIndex, formations)),
        incompleteRunIndices: [],
      };
    }),
  };
}
