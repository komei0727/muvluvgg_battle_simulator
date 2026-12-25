// docs/ui-design/01_UI要求・画面設計.md §7.6 / 03_API・データ連携設計.md §10.2: 複合戦術演習の
// 結果ヘッダー・編成別の成績・ブレイク履歴・取り巻きの撃破・表示用Rosterを応答から作る純関数。
import {
  COMBINED_EXERCISE_FORMATION_TURN_LIMIT,
  combinedExerciseCompletionLabelOf,
  formationEndReasonLabelOf,
  formationTurnTextAt,
} from "../../entities/combined-exercise.js";
import { selectRosterOf } from "../../entities/roster.js";
import type { CombinedExerciseRosterEntry } from "../../entities/roster.js";
import type {
  BattleSimulationCatalogResponse,
  CombinedExerciseResponse,
  CombinedExerciseResultResponse,
  CombinedExerciseStageResponse,
} from "../../shared/api/api-contract.js";

// R-MEM-04: メモリー由来の継続ダメージによるブレイクは発生源ユニットを持たない。
const MEMORY_SOURCE_LABEL = "メモリー効果";

const NO_SHARE = "—";

export interface CombinedExerciseStageRow {
  readonly formationNumber: number;
  /** ボスの回復がダメージを上回ると負になる（R-CEX-06 #8）。 */
  readonly score: number;
  readonly shareText: string;
  readonly breakCount: number;
  /** 戦った通算ターン。「6〜10」、1ターンだけなら「1」。 */
  readonly turns: string;
  readonly turnCount: number;
  readonly endReasonLabel: string;
}

export interface CombinedExerciseBreakRow {
  readonly breakNumber: number;
  /** 「編成2・3ターン目（通算8）」。 */
  readonly when: string;
  readonly overkillDamage: number;
  readonly cumulativeScoreAtBreak: number;
  readonly sourceLabel: string;
}

export interface CombinedExerciseEscortDefeatRow {
  readonly battleUnitId: string;
  readonly displayName: string;
  readonly when: string;
}

export interface CombinedExerciseResultView {
  readonly totalScore: number;
  readonly breakCount: number;
  readonly completedTurn: number;
  readonly turnLimit: number;
  readonly completionReasonLabel: string;
  readonly encounterName: string;
  readonly battleId: string;
  readonly catalogRevision: string;
  readonly stages: readonly CombinedExerciseStageRow[];
  readonly total: {
    readonly score: number;
    /** 負の行があると割合の和が100%にならないため「—」にする。 */
    readonly shareText: string;
    readonly breakCount: number;
    readonly turns: string;
    readonly turnCount: number;
  };
  /** 編成別スコアが負の編成。注記を出すかどうかと、その編成番号に使う。 */
  readonly negativeFormationNumbers: readonly number[];
  readonly breaks: readonly CombinedExerciseBreakRow[];
  readonly escortDefeats: readonly CombinedExerciseEscortDefeatRow[];
}

/**
 * 並びは`unitRoster`の順（味方は編成番号・配置順）を保ち、敵だけボスを先頭に置く。
 * `initialState`は味方の1番目の編成しか含まないため使わない。
 */
export function selectCombinedExerciseRoster(
  response: CombinedExerciseResponse,
  catalog?: BattleSimulationCatalogResponse,
): readonly CombinedExerciseRosterEntry[] {
  const names = selectRosterOf(response.unitRoster, catalog ?? { units: [] });
  const entries = response.unitRoster.map(
    (unit, index): CombinedExerciseRosterEntry => ({
      battleUnitId: unit.battleUnitId,
      unitDefinitionId: unit.unitDefinitionId,
      side: unit.side,
      displayName: names[index]?.displayName ?? unit.unitDefinitionId,
      formationNumber: unit.formationNumber,
      appearanceNumber: unit.appearanceNumber,
      boss: unit.boss,
    }),
  );
  const enemies = entries.filter((entry) => entry.side === "ENEMY");
  return [
    ...entries.filter((entry) => entry.side !== "ENEMY"),
    ...enemies.filter((entry) => entry.boss),
    ...enemies.filter((entry) => !entry.boss),
  ];
}

function turnRange(startTurn: number, endTurn: number): string {
  return startTurn === endTurn ? String(startTurn) : `${String(startTurn)}〜${String(endTurn)}`;
}

function shareTextOf(score: number, totalScore: number): string {
  return score < 0 || totalScore <= 0 ? NO_SHARE : `${((score / totalScore) * 100).toFixed(1)}%`;
}

function stageRow(
  stage: CombinedExerciseStageResponse,
  totalScore: number,
): CombinedExerciseStageRow {
  return {
    formationNumber: stage.formationNumber,
    score: stage.score,
    shareText: shareTextOf(stage.score, totalScore),
    breakCount: stage.breakCount,
    turns: turnRange(stage.startTurn, stage.endTurn),
    turnCount: stage.endTurn - stage.startTurn + 1,
    endReasonLabel: formationEndReasonLabelOf(stage.endReason),
  };
}

function turnLimitOf(result: CombinedExerciseResultResponse): number {
  return result.stages.length * COMBINED_EXERCISE_FORMATION_TURN_LIMIT;
}

/** `SubmissionFeedback`の1行要約。勝敗を持たないためスコアで代える（R-CEX-07 #4）。 */
export function describeCombinedExerciseResult(result: CombinedExerciseResultResponse): string {
  return `総スコア ${result.totalScore.toLocaleString("ja-JP")} / ブレイク ${String(result.breakCount)}回 / ${combinedExerciseCompletionLabelOf(result.completionReason)} (turn ${String(result.completedTurn)} / ${String(turnLimitOf(result))})`;
}

export function selectCombinedExerciseResultView(
  response: CombinedExerciseResponse,
  catalog?: BattleSimulationCatalogResponse,
): CombinedExerciseResultView {
  const { result } = response;
  const nameByDefinitionId = new Map(
    (catalog?.units ?? []).map((unit) => [unit.unitDefinitionId, unit.displayName] as const),
  );
  const nameOf = (unitDefinitionId: string) =>
    nameByDefinitionId.get(unitDefinitionId) ?? unitDefinitionId;
  const whenOf = (turnNumber: number) =>
    formationTurnTextAt(result.stages, turnNumber) ?? `通算${String(turnNumber)}`;
  const firstTurn = result.stages[0]?.startTurn ?? 1;
  const lastTurn = result.stages.at(-1)?.endTurn ?? result.completedTurn;
  const negativeFormationNumbers = result.stages
    .filter((stage) => stage.score < 0)
    .map((stage) => stage.formationNumber);

  return {
    totalScore: result.totalScore,
    breakCount: result.breakCount,
    completedTurn: result.completedTurn,
    turnLimit: turnLimitOf(result),
    completionReasonLabel: combinedExerciseCompletionLabelOf(result.completionReason),
    encounterName:
      catalog?.combinedExerciseEncounters?.find(
        (encounter) => encounter.encounterId === response.encounterId,
      )?.displayName ?? response.encounterId,
    battleId: response.battleId,
    catalogRevision: response.catalogRevision,
    stages: result.stages.map((stage) => stageRow(stage, result.totalScore)),
    total: {
      score: result.totalScore,
      shareText: result.totalScore > 0 && negativeFormationNumbers.length === 0 ? "100%" : NO_SHARE,
      breakCount: result.breakCount,
      turns: turnRange(firstTurn, lastTurn),
      turnCount: lastTurn - firstTurn + 1,
    },
    negativeFormationNumbers,
    breaks: result.breaks
      .map((entry) => ({
        breakNumber: entry.breakNumber,
        when: whenOf(entry.turnNumber),
        overkillDamage: entry.overkillDamage,
        cumulativeScoreAtBreak: entry.cumulativeScoreAtBreak,
        sourceLabel:
          entry.sourceUnitDefinitionId === undefined
            ? MEMORY_SOURCE_LABEL
            : nameOf(entry.sourceUnitDefinitionId),
      }))
      .toSorted((a, b) => a.breakNumber - b.breakNumber),
    escortDefeats: result.escortDefeats.map((entry) => ({
      battleUnitId: entry.battleUnitId,
      displayName: nameOf(entry.unitDefinitionId),
      when: whenOf(entry.turnNumber),
    })),
  };
}
