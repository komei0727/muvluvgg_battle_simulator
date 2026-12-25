import { ApplicationError } from "../contracts/application-error.js";
import {
  executeCombinedExerciseToCompletion,
  type CombinedExerciseExecutionDependencies,
} from "./combined-exercise-execution.js";
import {
  validateCombinedExerciseCommandShape,
  type SimulateCombinedExerciseCommand,
} from "./simulate-combined-exercise-command.js";
import type { SimulationExecutionContext } from "./simulation-execution-context.js";
import {
  assembleCombinedExerciseResult,
  type SimulateCombinedExerciseResult,
} from "./simulation-result-assembler.js";
import { isCombinedExerciseBattleResult } from "../../domain/battle/events/state-delta.js";

export type SimulateCombinedExerciseUseCaseDependencies = CombinedExerciseExecutionDependencies;

/**
 * `09_アプリケーション設計.md`「SimulateCombinedExerciseUseCase」（UC-06、R-CEX-01～07）。
 * 総力戦と同じ複数編成の扱いと、戦術演習と同じスコア・ブレイクの扱いを組み合わせ、
 * 戦闘モード`COMBINED_EXERCISE`の`Battle`を生成する。
 */
export class SimulateCombinedExerciseUseCase {
  private readonly dependencies: SimulateCombinedExerciseUseCaseDependencies;

  constructor(dependencies: SimulateCombinedExerciseUseCaseDependencies) {
    this.dependencies = dependencies;
  }

  execute(
    command: SimulateCombinedExerciseCommand,
    context: SimulationExecutionContext,
  ): SimulateCombinedExerciseResult {
    const shapeViolations = validateCombinedExerciseCommandShape(command);
    if (shapeViolations.length > 0) {
      throw new ApplicationError("INVALID_COMMAND", shapeViolations);
    }

    const executed = executeCombinedExerciseToCompletion(command, context, this.dependencies);

    if (!isCombinedExerciseBattleResult(executed.result)) {
      // `COMBINED_EXERCISE`のBattleしか生成しないため到達しない。編成別成績を持たない
      // 他のモードの結果を、この結果として返すことはできない。
      throw new ApplicationError("INTERNAL_INVARIANT_VIOLATION", [
        { reason: "a combined exercise resolved a result of another battle mode" },
      ]);
    }

    return assembleCombinedExerciseResult({
      battleId: executed.battleId,
      catalogRevision: executed.catalogRevision,
      logLevel: command.logLevel,
      result: executed.result,
      encounterId: command.encounterId,
      bossBattleUnitId: executed.bossBattleUnitId,
      appearanceNumbers: executed.appearanceNumbers,
      initialState: executed.initialState,
      finalState: executed.finalState,
      events: executed.events,
      unitRoster: executed.unitRoster,
    });
  }
}
