import type { Violation } from "../contracts/application-error.js";
import { validateFormationSequence } from "./formation-sequence-validation.js";
import { validateLogLevel, type FormationInput, type LogLevel } from "./simulate-battle-command.js";
import { TOTAL_WAR_TURN_LIMIT } from "../../domain/battle/model/total-war-formations.js";

/**
 * R-TWR-01 #5: 総力戦の規定ターン数はリクエストで指定できず、常にこの定数を使う。値の正本は
 * 集約の生成時不変条件（`createTotalWarBattle`）が参照するDomain側に置く。
 */
export { TOTAL_WAR_TURN_LIMIT };

/**
 * `09_アプリケーション設計.md`「SimulateTotalWarCommand」。各陣営の編成を出撃順に持つ。
 * 規定ターン数は固定のため`turnLimit`を持たない。
 */
export interface SimulateTotalWarCommand {
  readonly allyFormations: readonly FormationInput[];
  readonly enemyFormations: readonly FormationInput[];
  readonly logLevel: LogLevel;
}

/**
 * `09_アプリケーション設計.md`「SimulateTotalWarCommand」のCommand検証。各編成へ通常戦闘と
 * 同じ編成検証（R-FRM-01～05、R-ENH-01）を適用し、編成数（R-TWR-01 #1）と1編成内の重複
 * （同 #3・#4）を加える。違反はまとめて返し、Catalogへはアクセスしない。
 */
export function validateTotalWarCommandShape(command: SimulateTotalWarCommand): Violation[] {
  const violations: Violation[] = [
    ...validateFormationSequence(command.allyFormations, "allyFormations", "R-TWR-01"),
    ...validateFormationSequence(command.enemyFormations, "enemyFormations", "R-TWR-01"),
  ];

  validateLogLevel(command.logLevel, violations);

  return violations;
}
