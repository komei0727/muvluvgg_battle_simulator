import type { ExerciseStateSnapshot } from "./exercise-runtime.js";

/** R-CEX-03: 1編成が出撃していられるターン数。出撃したターンを1ターン目と数える。 */
export const COMBINED_EXERCISE_FORMATION_TURN_LIMIT = 5;

/** R-CEX-01: 味方が出撃させる編成数の上限。 */
export const COMBINED_EXERCISE_MAXIMUM_FORMATIONS = 3;

/** R-CEX-04 #1: 編成が終了した区分。全滅（`DEFEATED`）か、規定ターンの経過（`TURN_LIMIT_REACHED`）。 */
export type FormationEndReason = "DEFEATED" | "TURN_LIMIT_REACHED";

/** R-CEX-07 #6: 編成別成績の1要素。`score`は、ボスの回復が上回った編成で負になる（R-CEX-06 #8）。 */
export interface CombinedExerciseStage {
  readonly formationNumber: number;
  /** 出撃したターンと終了したターン（いずれも通算）。 */
  readonly startTurn: number;
  readonly endTurn: number;
  readonly endReason: FormationEndReason;
  readonly score: number;
  readonly breakCount: number;
}

/**
 * 複合戦術演習だけが持つ、出撃中の編成の進み具合と、終了した編成の成績。編成別の成績は累計の
 * 変化量で求める（R-CEX-06 #7）ため、出撃した時点の累計を控えておく。
 */
export interface CombinedExerciseProgress {
  readonly startTurn: number;
  readonly atDeployment: ExerciseStateSnapshot;
  readonly stages: readonly CombinedExerciseStage[];
}

/** 1番目の編成は、1ターン目から戦う。 */
export function startCombinedExerciseProgress(): CombinedExerciseProgress {
  return { startTurn: 1, atDeployment: { totalScore: 0, breakCount: 0 }, stages: [] };
}

/** 出撃中の編成を`endTurn`で終え、その成績を加える。 */
export function closeCombinedExerciseStage(
  progress: CombinedExerciseProgress,
  formationNumber: number,
  endTurn: number,
  endReason: FormationEndReason,
  current: ExerciseStateSnapshot,
): CombinedExerciseProgress {
  return {
    ...progress,
    stages: [
      ...progress.stages,
      {
        formationNumber,
        startTurn: progress.startTurn,
        endTurn,
        endReason,
        score: current.totalScore - progress.atDeployment.totalScore,
        breakCount: current.breakCount - progress.atDeployment.breakCount,
      },
    ],
  };
}

/** 次の編成が`startTurn`に出撃する。以後のスコアとブレイクはその編成の成績になる。 */
export function openCombinedExerciseStage(
  progress: CombinedExerciseProgress,
  startTurn: number,
  current: ExerciseStateSnapshot,
): CombinedExerciseProgress {
  return { ...progress, startTurn, atDeployment: current };
}
