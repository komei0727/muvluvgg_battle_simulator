import type { ExerciseCompletionReason } from "./exercise-end-policy.js";
import {
  COMBINED_EXERCISE_FORMATION_TURN_LIMIT,
  type FormationEndReason,
} from "../model/combined-exercise-stages.js";

export interface CombinedExerciseTurnEndInput {
  readonly formationWiped: boolean;
  /** 出撃中の編成にとって何ターン目が終わったか（R-CEX-03 #1）。 */
  readonly formationTurnNumber: number;
  readonly hasReserve: boolean;
}

/** ターン終了処理後の判定の結果。`undefined`は同じ編成のまま続けることを表す。 */
export type CombinedExerciseTurnEnd =
  | {
      readonly kind: "BATTLE_ENDED";
      readonly endReason: FormationEndReason;
      readonly completionReason: ExerciseCompletionReason;
    }
  | { readonly kind: "FORMATION_ENDED"; readonly endReason: FormationEndReason };

/**
 * `CombinedExerciseEndPolicy`（`05_ドメインモデル.md`）。編成の終了と戦闘の終了は、ターン終了処理を
 * 終えた後のこの判定だけが決める（R-CEX-07 #1）— 行動フェーズの途中で全滅しても、そのターンの
 * 終了処理は行う（R-CEX-04 #2）。規定ターンで全滅した編成は、撤退ではなく全滅として扱う（同 #2）。
 */
export function resolveCombinedExerciseTurnEnd(
  input: CombinedExerciseTurnEndInput,
): CombinedExerciseTurnEnd | undefined {
  if (!input.formationWiped && input.formationTurnNumber < COMBINED_EXERCISE_FORMATION_TURN_LIMIT) {
    return undefined;
  }
  const endReason = input.formationWiped ? "DEFEATED" : "TURN_LIMIT_REACHED";
  if (input.hasReserve) {
    return { kind: "FORMATION_ENDED", endReason };
  }
  return {
    kind: "BATTLE_ENDED",
    endReason,
    completionReason: input.formationWiped ? "ALLY_DEFEATED" : "TURN_LIMIT_REACHED",
  };
}
