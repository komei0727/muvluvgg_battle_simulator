import { ApplicationError } from "../contracts/application-error.js";
import {
  prepareBattle,
  toExecutionApplicationError,
  type BattleExecutionDependencies,
} from "./battle-execution.js";
import {
  EXERCISE_TURN_LIMIT,
  validateTacticalExerciseCommandShape,
  type SimulateTacticalExerciseCommand,
} from "./simulate-tactical-exercise-command.js";
import type { SimulationExecutionContext } from "./simulation-execution-context.js";
import { advanceToFirstAction } from "../../domain/battle/lifecycle/battle.js";
import {
  captureBattleState,
  captureUnitRoster,
  type BattleStateSnapshot,
  type BattleUnitRosterEntry,
} from "../../domain/battle/lifecycle/battle-state-snapshot.js";
import { EventRecorder } from "../../domain/battle/events/event-recorder.js";
import type { ActionReservationEntry } from "../../domain/battle/events/domain-event.js";
import {
  previewStatTargetResolutions,
  type ObservedTargetSelection,
  type StatTargetResolution,
} from "../../domain/battle/targeting/stat-target-preview.js";

export type PreviewTacticalExerciseUseCaseDependencies = BattleExecutionDependencies;

/** `09_アプリケーション設計.md`「PreviewTacticalExerciseUseCase」の結果。 */
export interface PreviewTacticalExerciseResult {
  readonly catalogRevision: string;
  /** 最初の行動を取る直前の状態。 */
  readonly state: BattleStateSnapshot;
  /** `10_API設計.md`「BattleUnitStateResponse」の静的項目。 */
  readonly unitRoster: readonly BattleUnitRosterEntry[];
  /** 1ターン目の最初の行動キュー（単発実行の最初の`ActionQueueCreated`と同じ内容）。 */
  readonly actionQueue: readonly ActionReservationEntry[];
  /**
   * 能力値の順位で対象を選ぶ束縛を、この時点で解決した結果。開始時の処理でエンジンが実際に
   * 解決した選択（`openingSelections`）も添える。
   */
  readonly targetResolutions: readonly StatTargetResolution[];
}

/**
 * `09_アプリケーション設計.md`「PreviewTacticalExerciseUseCase」: 単発の戦術演習と同じ入力・
 * 同じ乱数源で戦闘を開始し、戦闘開始時と1ターン目開始時の処理を終えて最初の行動の直前で止める。
 * 能力値・行動キュー・付与先の正本をエンジンの1か所に保つため、ラボで式を作り直さずに済むよう
 * その時点の状態を返す。
 */
export class PreviewTacticalExerciseUseCase {
  private readonly dependencies: PreviewTacticalExerciseUseCaseDependencies;

  constructor(dependencies: PreviewTacticalExerciseUseCaseDependencies) {
    this.dependencies = dependencies;
  }

  execute(
    command: SimulateTacticalExerciseCommand,
    context: SimulationExecutionContext,
  ): PreviewTacticalExerciseResult {
    const shapeViolations = validateTacticalExerciseCommandShape(command);
    if (shapeViolations.length > 0) {
      // R-TEX-01 #3: 単発の演習と同じく、Catalogへアクセスせずに拒否する。
      throw new ApplicationError("INVALID_COMMAND", shapeViolations);
    }

    const prepared = prepareBattle(command, this.dependencies, {
      mode: "TACTICAL_EXERCISE",
      turnLimit: EXERCISE_TURN_LIMIT,
    });
    this.assertWithinDeadline(context, "before the battle starts");
    try {
      const unitRoster = captureUnitRoster(prepared.battle);
      // 単発実行と同じく、このBattle専用の乱数源と記録器を1つずつ生成する。
      const random = this.dependencies.randomSourceFactory.create();
      const recorder = new EventRecorder(
        prepared.battle.battleId,
        prepared.executionLimits.maxTotalEvents,
      );
      // 開始時に発動したPS・メモリーの付与先は、効果が乗った後の盤面で選び直すと実際と
      // 食い違うため、エンジンが確定させた時点の選択を記録して返す。
      const observed: ObservedTargetSelection[] = [];
      const opening = advanceToFirstAction(prepared.battle, random, recorder, {
        record: (selection) => observed.push(selection),
      });
      // 開始時のPS・メモリーの連鎖と対象解決は盤面しだいで長くなる。単発の演習と同じく、
      // 期限を過ぎた計算の結果は返さない。
      this.assertWithinDeadline(context, "after the opening turn-start processing");
      const units = [...opening.battle.allyUnits, ...opening.battle.enemyUnits];
      const targetResolutions = previewStatTargetResolutions(
        units,
        opening.battle.resolutionInputs,
        observed,
      );
      this.assertWithinDeadline(context, "after resolving the stat-ordered targets");
      return {
        catalogRevision: prepared.catalogRevision,
        state: captureBattleState(opening.battle),
        unitRoster,
        actionQueue: opening.actionQueue,
        targetResolutions,
      };
    } catch (error) {
      throw toExecutionApplicationError(error);
    }
  }

  private assertWithinDeadline(context: SimulationExecutionContext, stage: string): void {
    if (this.dependencies.clock.now() >= context.deadlineEpochMs) {
      throw new ApplicationError("EXECUTION_TIMEOUT", [
        {
          reason: `preview exceeded its deadline ${stage} (deadlineEpochMs=${context.deadlineEpochMs})`,
        },
      ]);
    }
  }
}
