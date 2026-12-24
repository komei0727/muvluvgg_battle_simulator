import type { FormationInput } from "../battle/model/formation-input.js";
import { resolveReappearanceMultipliers } from "./total-war-formation-policy.js";

/** R-CEX-02 #2: 2回目の登場でHP・攻撃力・防御力の基本値に掛ける係数（−50%）。 */
export const SECOND_APPEARANCE_BASE_STAT_MULTIPLIER = 0.5;

/** R-CEX-02 #2: 3回目の登場で掛ける係数（−99%）。2回目の係数とは累積しない。 */
export const THIRD_APPEARANCE_BASE_STAT_MULTIPLIER = 0.01;

/**
 * R-CEX-02: 味方の編成列（出撃順）について、参加枠ごとの基礎値係数を返す。総力戦との違いは
 * 登場回数ごとの係数だけで、再登場の数え方は`resolveReappearanceMultipliers`と共有する。
 */
export function resolveCombinedExerciseReappearanceMultipliers(
  allyFormations: readonly FormationInput[],
): readonly (readonly number[])[] {
  return resolveReappearanceMultipliers(allyFormations, (appearanceNumber) =>
    appearanceNumber === 2
      ? SECOND_APPEARANCE_BASE_STAT_MULTIPLIER
      : THIRD_APPEARANCE_BASE_STAT_MULTIPLIER,
  );
}
