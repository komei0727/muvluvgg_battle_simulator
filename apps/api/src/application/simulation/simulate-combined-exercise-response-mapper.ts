import {
  SCHEMA_VERSION,
  toBattleLogEventResponseBody,
  toBattleStateResponseBody,
  toFormationPositionResponseBody,
  toStateTransitionResponseBody,
  toUnitBattleSummaryResponseBody,
} from "./simulate-battle-response-mapper.js";
import type {
  CombinedExerciseBreak,
  CombinedExerciseUnitRosterEntry,
  SimulateCombinedExerciseResult,
} from "./simulation-result-assembler.js";
import type {
  CombinedExerciseBreakResponseBody,
  CombinedExerciseResponseBody,
  CombinedExerciseUnitRosterResponseBody,
} from "../contracts/response.js";

function toBreakResponseBody(entry: CombinedExerciseBreak): CombinedExerciseBreakResponseBody {
  return {
    breakNumber: entry.breakNumber,
    turnNumber: entry.turnNumber,
    cumulativeScoreAtBreak: entry.cumulativeScoreAtBreak,
    ...(entry.sourceUnitDefinitionId !== undefined
      ? { sourceUnitDefinitionId: entry.sourceUnitDefinitionId }
      : {}),
    formationNumber: entry.formationNumber,
    overkillDamage: entry.overkillDamage,
  };
}

function toUnitRosterResponseBody(
  entry: CombinedExerciseUnitRosterEntry,
): CombinedExerciseUnitRosterResponseBody {
  return {
    battleUnitId: entry.battleUnitId,
    unitDefinitionId: entry.unitDefinitionId,
    side: entry.side,
    formationNumber: entry.formationNumber,
    formationPosition: toFormationPositionResponseBody(entry.position),
    coordinate: { x: entry.globalCoordinate.x, y: entry.globalCoordinate.y },
    appearanceNumber: entry.appearanceNumber,
    boss: entry.boss,
  };
}

/**
 * `09_アプリケーション設計.md`のApplication Result（`SimulateCombinedExerciseResult`）を
 * `10_API設計.md`「CombinedExerciseResponse」へ変換する。
 *
 * 状態・イベント・状態差分の変換は他のモードと同じ関数を使う。総力戦由来の差分
 * （`addedUnits`／`formations`）と戦術演習由来の差分（`exercise`／`baseCombatStats`）は、
 * どちらも共有側が有無だけで写す。
 */
export function toCombinedExerciseResponseBody(
  result: SimulateCombinedExerciseResult,
): CombinedExerciseResponseBody {
  const stateTransitions = result.stateTransitions.map((transition) =>
    toStateTransitionResponseBody(transition, result.unitRoster),
  );

  return {
    schemaVersion: SCHEMA_VERSION,
    battleId: result.battleId,
    catalogRevision: result.catalogRevision,
    encounterId: result.encounterId,
    result: {
      completionReason: result.completionReason,
      completedTurn: result.completedTurn,
      totalScore: result.totalScore,
      breakCount: result.breakCount,
      breaks: result.breaks.map(toBreakResponseBody),
      stages: result.stages.map((stage) => ({
        formationNumber: stage.formationNumber,
        startTurn: stage.startTurn,
        endTurn: stage.endTurn,
        endReason: stage.endReason,
        score: stage.score,
        breakCount: stage.breakCount,
      })),
      escortDefeats: result.escortDefeats.map((defeat) => ({
        battleUnitId: defeat.battleUnitId,
        unitDefinitionId: defeat.unitDefinitionId,
        turnNumber: defeat.turnNumber,
        formationNumber: defeat.formationNumber,
      })),
    },
    initialState: toBattleStateResponseBody(0, result.initialState, result.unitRoster),
    ...(result.finalState !== undefined
      ? {
          finalState: toBattleStateResponseBody(
            stateTransitions.at(-1)?.stateVersionAfter ?? 0,
            result.finalState,
            result.unitRoster,
          ),
        }
      : {}),
    unitRoster: result.unitRoster.map(toUnitRosterResponseBody),
    unitSummaries: result.unitSummaries.map(toUnitBattleSummaryResponseBody),
    events: result.events.map(toBattleLogEventResponseBody),
    stateTransitions,
  };
}
