import type { ExerciseBreak } from "./simulation-result-assembler.js";
import type { UnitDefinitionId } from "../../domain/catalog/definitions/catalog-ids.js";
import type { BattleUnitId } from "../../domain/shared/ids.js";
import type { Side } from "../../domain/shared/side.js";

/**
 * 味方の参加枠1つ分のブレイク回数。枠はリクエストの編成の`units`の添字で指し、複合戦術演習では
 * 編成番号も合わせて指す。
 */
export interface AllyUnitBreakCount {
  /** 複合戦術演習のみ。リクエストの`allyFormations`の1始まりの番号。 */
  readonly formationNumber?: number;
  readonly unitIndex: number;
  readonly unitDefinitionId: UnitDefinitionId;
  readonly breakCount: number;
}

/** 単発の演習結果のロースターのうち、この投影が読む部分だけ。 */
export interface AllyUnitBreaksRosterEntry {
  readonly battleUnitId: BattleUnitId;
  readonly unitDefinitionId: UnitDefinitionId;
  readonly side: Side;
  /** 複合戦術演習のみ。 */
  readonly formationNumber?: number;
}

/** `SimulateTacticalExerciseResult`・`SimulateCombinedExerciseResult`のうち、この投影が読む部分だけ。 */
export interface AllyUnitBreaksInput {
  readonly unitRoster: readonly AllyUnitBreaksRosterEntry[];
  readonly breaks: readonly ExerciseBreak[];
}

/**
 * 演習1試行のブレイクを、それを起こした味方の参加枠ごとに数える。ロースターは陣営・編成ごとに
 * 配置順（リクエストの`units`の順）に並ぶため、編成の中で何番目かがそのまま`unitIndex`になる
 * — 対応の正しさは同じ試行の`projectEvaluationUnits`が定義IDと数で確かめている。
 *
 * ブレイクは参加枠（`BattleUnitId`）で帰属させる。R-FRM-03により同じ`UnitDefinitionId`を
 * 同一陣営へ複数指定できるため、定義IDでは枠を特定できない。数えるのは味方の枠が起こした
 * ブレイクだけで、発生源を持たないブレイク（メモリー由来の継続ダメージ、R-MEM-04）も、
 * 敵の枠自身が起こしたブレイク（混乱による自傷など、R-CFS-01）もどの枠へも数えない
 * — 利用側は`breakCount`との残差としてまとめて把握する。
 */
export function projectAllyUnitBreaks(run: AllyUnitBreaksInput): AllyUnitBreakCount[] {
  const breaksByUnitId = new Map<BattleUnitId, number>();
  for (const exerciseBreak of run.breaks) {
    const sourceUnitId = exerciseBreak.sourceUnitId;
    if (sourceUnitId === undefined) {
      continue;
    }
    breaksByUnitId.set(sourceUnitId, (breaksByUnitId.get(sourceUnitId) ?? 0) + 1);
  }

  const nextUnitIndex = new Map<number | undefined, number>();
  // 敵の枠が起こしたブレイクは、味方の枠を引いた時点で落ちる。
  return run.unitRoster
    .filter((entry) => entry.side === "ALLY")
    .map((entry) => {
      const unitIndex = nextUnitIndex.get(entry.formationNumber) ?? 0;
      nextUnitIndex.set(entry.formationNumber, unitIndex + 1);
      return {
        ...(entry.formationNumber !== undefined ? { formationNumber: entry.formationNumber } : {}),
        unitIndex,
        unitDefinitionId: entry.unitDefinitionId,
        breakCount: breaksByUnitId.get(entry.battleUnitId) ?? 0,
      };
    });
}
