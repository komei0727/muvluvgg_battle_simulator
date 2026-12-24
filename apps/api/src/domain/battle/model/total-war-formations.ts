import { isDefeated, type BattleUnit } from "./battle-unit.js";
import type { MemoryDefinition } from "../../catalog/definitions/memory-definition.js";
import type { Side } from "../../shared/side.js";
import type { CombinedExerciseProgress } from "./combined-exercise-stages.js";
import type { TotalWarStageRecord } from "./total-war-stages.js";

/**
 * R-TWR-01 #5: 総力戦の規定ターン数は15で固定であり、リクエストでは指定できない。
 * `09_アプリケーション設計.md`の`TOTAL_WAR_TURN_LIMIT`と同じ値を、集約の生成時不変条件
 * （`createTotalWarBattle`）が参照できるようDomain側の正本として持つ。
 */
export const TOTAL_WAR_TURN_LIMIT = 15;

/** R-TWR-03 #2: 出撃前の編成。そのユニットは盤面（`Battle.allyUnits`／`enemyUnits`）に置かない。 */
export interface TotalWarReserveFormation {
  readonly formationNumber: number;
  readonly units: readonly BattleUnit[];
}

/**
 * `05_ドメインモデル.md`「編成状態」の陣営1つ分。総力戦と、複合戦術演習の味方が使う。
 *
 * 出撃中の編成が終わった（交代を待つ）かどうかは、終わった編成数（全滅＋撤退）が
 * `activeFormationNumber` に追いついたかで表す。編成は出撃順にしか終わらないため、追いついた
 * 時点で出撃中の編成は終わっており、次の出撃（`activeFormationNumber` の更新）で再び下回る。
 */
export interface TotalWarSideFormations {
  readonly formationCount: number;
  readonly activeFormationNumber: number;
  readonly defeatedCount: number;
  /** 複合戦術演習だけが持つ、撤退で終わった編成数。全滅ではないため`defeatedCount`に数えない。 */
  readonly withdrawnCount?: number;
  /** 控えの編成を出撃順に並べたもの。先頭が次に出撃する。 */
  readonly reserves: readonly TotalWarReserveFormation[];
  /**
   * R-TWR-05 #1: 編成ごとのメモリー（添字＝編成番号−1）。並びはAPI指定順のまま保つ
   * （R-MEM-02 #1）。候補化の対象は `Battle` が出撃中の編成のものに絞る。
   */
  readonly memoriesByFormation: readonly (readonly MemoryDefinition[])[];
}

/** `05_ドメインモデル.md`「編成状態」: 陣営ごとの編成状態と、モードごとの経過。 */
export interface TotalWarFormations {
  readonly ALLY: TotalWarSideFormations;
  readonly ENEMY: TotalWarSideFormations;
  /**
   * R-TWR-06 #4: 戦闘履歴の正本。出撃と全滅の検出に合わせて組み合わせごとに積む。
   * 複合戦術演習では使わず空のままにする。
   */
  readonly stages: readonly TotalWarStageRecord[];
  /** 複合戦術演習だけが持つ経過。この有無で2つのモードを見分ける。 */
  readonly combinedExercise?: CombinedExerciseProgress;
}

/** 判定タイミングで味方、敵の順に評価する（R-TWR-03 #7・R-TWR-04 #3）。 */
export const TOTAL_WAR_SIDE_ORDER: readonly Side[] = ["ALLY", "ENEMY"];

/** R-TWR-03 #3・R-CEX-04: 出撃中の編成の全滅を検出したか撤退を終え、交代を待っている。 */
export function isAwaitingDeployment(side: TotalWarSideFormations): boolean {
  return side.defeatedCount + (side.withdrawnCount ?? 0) >= side.activeFormationNumber;
}

/**
 * R-TWR-03 #3: 出撃中の編成のユニットが全員戦闘不能か。全滅した過去の編成のユニットは
 * 戦闘不能のまま同じ一覧に残るため（R-TWR-03 #8）、編成番号で出撃中の編成だけに絞る。
 */
export function isActiveFormationWiped(
  side: TotalWarSideFormations,
  sideUnits: readonly BattleUnit[],
): boolean {
  return sideUnits
    .filter((unit) => unit.formationNumber === side.activeFormationNumber)
    .every(isDefeated);
}

/**
 * 出撃中の編成の編成番号。全滅を検出して交代を待つ陣営は`undefined`（出撃なし）とする —
 * 次の編成が出撃するまで編成番号は変わらないため、番号だけでは全滅の確定を区別できない。
 */
export function deployedFormationNumber(side: TotalWarSideFormations): number | undefined {
  return isAwaitingDeployment(side) ? undefined : side.activeFormationNumber;
}

/** R-TWR-05 #1: `formationNumber`番目の編成のメモリー。 */
export function formationMemories(
  side: TotalWarSideFormations,
  formationNumber: number,
): readonly MemoryDefinition[] {
  return side.memoriesByFormation[formationNumber - 1] ?? [];
}
