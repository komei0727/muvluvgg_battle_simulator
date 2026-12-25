import { ApplicationError } from "../contracts/application-error.js";
import { projectAllyUnitBreaks, type AllyUnitBreakCount } from "./ally-unit-run-metrics.js";
import type { SimulationExecutionLimits } from "./battle-execution.js";
import type { EvaluationResultHeader } from "./evaluate-battles-use-case.js";
import {
  validateEvaluateCombinedExercisesCommandShape,
  type CombinedExerciseEvaluationCaseInput,
  type EvaluateCombinedExercisesCommand,
} from "./evaluate-combined-exercises-command.js";
import {
  collectFormationReferences,
  runCasesPreflight,
  type EvaluationRequestLimits,
} from "./evaluation-command.js";
import { runEvaluationSchedule, type EvaluationCaseOutcome } from "./evaluation-runner.js";
import {
  validateExpectedRevisions,
  type EvaluationRuntimeInfo,
} from "./evaluation-runtime-info.js";
import { projectEvaluationUnits, type EvaluationUnitRecord } from "./evaluation-unit-records.js";
import type { FormationInput } from "./simulate-battle-command.js";
import { SimulateCombinedExerciseUseCase } from "./simulate-combined-exercise-use-case.js";
import type { SimulationExecutionContext } from "./simulation-execution-context.js";
import { runCombinedExercisePreflight } from "./simulation-preflight-validator.js";
import type { CombinedExerciseStage } from "../../domain/battle/model/combined-exercise-stages.js";
import type { ExerciseCompletionReason } from "../../domain/battle/outcome/exercise-end-policy.js";
import type { BattleCatalog, EncounterCatalog } from "../../domain/ports/battle-catalog.js";
import type { BattleIdGenerator } from "../../domain/ports/battle-id-generator.js";
import type { Clock } from "../../domain/ports/clock.js";
import type { SeededRandomSourceProvider } from "../../domain/ports/seeded-random-source-provider.js";

export interface EvaluateCombinedExercisesUseCaseDependencies {
  readonly battleCatalog: BattleCatalog & EncounterCatalog;
  readonly battleIdGenerator: BattleIdGenerator;
  readonly clock: Clock;
  readonly seededRandomSourceProvider: SeededRandomSourceProvider;
  readonly runtimeInfo: EvaluationRuntimeInfo;
  readonly limits: EvaluationRequestLimits;
  readonly executionLimits?: SimulationExecutionLimits;
}

/**
 * 複合戦術演習（全編成の戦闘全体）1回の観測結果。戦術演習と同じく勝敗を持たず、編成ごとの
 * スコアと終了理由は`stages`が持つ。
 */
export interface CombinedExerciseEvaluationRun {
  readonly totalScore: number;
  readonly breakCount: number;
  readonly completionReason: ExerciseCompletionReason;
  /** 通算ターン。 */
  readonly completedTurn: number;
  readonly stages: readonly CombinedExerciseStage[];
  /** 味方の全編成と、固定編成の敵の全参加枠。集計は戦闘全体の値である。 */
  readonly units: readonly EvaluationUnitRecord[];
  /** 意味は`TacticalExerciseEvaluationRun.allyUnitBreaks`と同じで、枠を編成番号も合わせて指す。 */
  readonly allyUnitBreaks: readonly AllyUnitBreakCount[];
}

export interface EvaluateCombinedExercisesResult extends EvaluationResultHeader {
  readonly cases: readonly EvaluationCaseOutcome<CombinedExerciseEvaluationRun>[];
}

/** 固定編成を引き終えたケース。敵の枠の対応づけに、固定編成の`units`の並びが要る。 */
interface ResolvedCase extends CombinedExerciseEvaluationCaseInput {
  readonly enemyFormation: FormationInput;
}

/**
 * `09_アプリケーション設計.md`「EvaluateBattlesUseCase／EvaluateTotalWarsUseCase」の複合戦術演習版。
 * 1試行は全編成の戦闘全体であり、乱数源を注入した`SimulateCombinedExerciseUseCase`で全体を
 * 1回実行する。編成の交代ごとに乱数を初期化しない。
 */
export class EvaluateCombinedExercisesUseCase {
  private readonly dependencies: EvaluateCombinedExercisesUseCaseDependencies;

  constructor(dependencies: EvaluateCombinedExercisesUseCaseDependencies) {
    this.dependencies = dependencies;
  }

  execute(
    command: EvaluateCombinedExercisesCommand,
    context: SimulationExecutionContext,
  ): EvaluateCombinedExercisesResult {
    const { battleCatalog, clock, limits, runtimeInfo, seededRandomSourceProvider } =
      this.dependencies;

    const shapeViolations = validateEvaluateCombinedExercisesCommandShape(command, limits);
    if (shapeViolations.length > 0) {
      throw new ApplicationError("INVALID_COMMAND", shapeViolations);
    }

    // 敵のユニットは固定編成の側でCatalogが検証済みのため、味方の参照だけを引く。
    const referenced = collectFormationReferences(
      command.cases.flatMap((caseInput) => caseInput.allyFormations),
    );
    const snapshot = battleCatalog.loadSnapshot(
      referenced.unitDefinitionIds,
      referenced.memoryDefinitionIds,
    );
    const revisionViolations = validateExpectedRevisions(command, {
      catalogRevision: snapshot.catalogRevision,
      engineRevision: runtimeInfo.engineRevision,
    });
    if (revisionViolations.length > 0) {
      throw new ApplicationError("INVALID_COMMAND", revisionViolations);
    }

    const resolvedCases: ResolvedCase[] = [];
    runCasesPreflight(command.cases, (caseInput) => {
      const encounter = runCombinedExercisePreflight(
        caseInput,
        battleCatalog.findEncounter(caseInput.encounterId),
        snapshot,
      );
      resolvedCases.push({
        ...caseInput,
        enemyFormation: { slots: encounter.units, memoryDefinitionIds: [] },
      });
    });

    const schedule = runEvaluationSchedule(resolvedCases, {
      clock,
      deadlineEpochMs: context.deadlineEpochMs,
      runTrial: (caseInput, runIndex) => this.runOnce(caseInput, command.seed, runIndex, context),
    });

    return {
      seed: command.seed,
      seedDerivationVersion: seededRandomSourceProvider.derivationVersion,
      catalogRevision: snapshot.catalogRevision,
      engineRevision: runtimeInfo.engineRevision,
      requestedRuns: schedule.requestedRuns,
      completedRuns: schedule.completedRuns,
      partial: schedule.partial,
      cases: schedule.cases,
    };
  }

  private runOnce(
    caseInput: ResolvedCase,
    seed: string,
    runIndex: number,
    context: SimulationExecutionContext,
  ): CombinedExerciseEvaluationRun {
    const { battleCatalog, battleIdGenerator, clock, seededRandomSourceProvider, executionLimits } =
      this.dependencies;

    const result = new SimulateCombinedExerciseUseCase({
      battleCatalog,
      battleIdGenerator,
      clock,
      randomSourceFactory: seededRandomSourceProvider.forRun(seed, runIndex),
      ...(executionLimits !== undefined ? { executionLimits } : {}),
    }).execute(
      {
        allyFormations: caseInput.allyFormations,
        encounterId: caseInput.encounterId,
        logLevel: "SUMMARY",
      },
      context,
    );

    return {
      totalScore: result.totalScore,
      breakCount: result.breakCount,
      completionReason: result.completionReason,
      completedTurn: result.completedTurn,
      stages: result.stages,
      units: projectEvaluationUnits(result.unitRoster, result.unitSummaries, {
        ALLY: caseInput.allyFormations,
        ENEMY: [caseInput.enemyFormation],
      }),
      allyUnitBreaks: projectAllyUnitBreaks(result),
    };
  }
}
