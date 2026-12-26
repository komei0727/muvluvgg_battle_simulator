/** R-CEX-04 #1: 1編成が戦うターン数の上限。固定で、リクエストにも入力にも現れない。 */
export const COMBINED_EXERCISE_FORMATION_TURN_LIMIT = 5;

/** R-CEX-01 #1: 味方の編成数の上限。`formationNumber`は1からこの値まで。 */
export const COMBINED_EXERCISE_MAX_FORMATIONS = 3;

/**
 * 通算ターンの上限（1編成5ターン×最大3編成）。ACL（`shared/api/response-validator.ts`）が
 * 成功レスポンスの`completedTurn`をこの定数で検証するため、`entities`に置く。
 */
export const COMBINED_EXERCISE_TURN_LIMIT =
  COMBINED_EXERCISE_FORMATION_TURN_LIMIT * COMBINED_EXERCISE_MAX_FORMATIONS;

// 補正率（R-CEX-02 #2）はサーバーが持ち、ここは表示の文言だけを持つ。
const REAPPEARANCE_LABELS: ReadonlyMap<number, string> = new Map([
  [2, "再登場 −50%"],
  [3, "再登場 −99%"],
]);

/** 何回目の登場か（1〜3）から再登場のバッジの文言を引く。初回は`undefined`。 */
export function reappearanceLabelOf(appearanceNumber: number): string | undefined {
  return REAPPEARANCE_LABELS.get(appearanceNumber);
}

// 未知の列挙値はコードのまま出す（01_UI要求・画面設計.md §7.1）。
const END_REASON_LABELS: Readonly<Record<string, string>> = {
  TURN_LIMIT_REACHED: `${String(COMBINED_EXERCISE_FORMATION_TURN_LIMIT)}ターン経過`,
  DEFEATED: "全滅",
};

const COMPLETION_REASON_LABELS: Readonly<Record<string, string>> = {
  TURN_LIMIT_REACHED: `最後の編成が${String(COMBINED_EXERCISE_FORMATION_TURN_LIMIT)}ターン経過`,
  ALLY_DEFEATED: "最後の編成が全滅",
};

/** 編成の終了に伴う解除（R-CEX-05・R-TWR-05 #5、`SOURCE_FORMATION_ENDED`）の文言。 */
export const SOURCE_FORMATION_ENDED_LABEL = "付与者の編成が終了";

/** 1編成の終了の区分（`endReason`）の文言。 */
export function formationEndReasonLabelOf(endReason: string): string {
  return END_REASON_LABELS[endReason] ?? endReason;
}

/** 戦闘全体の終了理由（`completionReason`）の文言。 */
export function combinedExerciseCompletionLabelOf(completionReason: string): string {
  return COMPLETION_REASON_LABELS[completionReason] ?? completionReason;
}

/** 「編成1が終了（5ターン経過・撤退3体）」。全滅では撤退するユニットがいないため体数を添えない。 */
export function formationEndedTextOf(end: {
  readonly formationNumber: number;
  readonly endReason: string;
  readonly withdrawnCount: number;
}): string {
  const withdrawn = end.withdrawnCount > 0 ? `・撤退${String(end.withdrawnCount)}体` : "";
  return `編成${String(end.formationNumber)}が終了（${formationEndReasonLabelOf(end.endReason)}${withdrawn}）`;
}

/** 編成別の成績のうち、通算ターンを編成内のターンへ読み替えるのに要る項目。 */
export interface FormationStage {
  readonly formationNumber: number;
  /** 出撃した通算ターン。 */
  readonly startTurn: number;
  /** 終了した通算ターン。 */
  readonly endTurn: number;
}

export interface FormationTurn {
  readonly formationNumber: number;
  /** R-CEX-03 #2: 出撃したターンを1とする編成内ターン数。 */
  readonly turnInFormation: number;
  /** 通算ターン数。 */
  readonly turnNumber: number;
}

/** 通算ターンに出撃中だった編成と、その編成内ターン数。戦闘開始前（ターン0）は持たない。 */
export function selectFormationTurn(
  stages: readonly FormationStage[],
  turnNumber: number,
): FormationTurn | undefined {
  const stage = stages.find(
    (candidate) => candidate.startTurn <= turnNumber && turnNumber <= candidate.endTurn,
  );
  return stage === undefined
    ? undefined
    : {
        formationNumber: stage.formationNumber,
        turnInFormation: turnNumber - stage.startTurn + 1,
        turnNumber,
      };
}

/** 「編成2・3ターン目（通算8）」。`stages`を持たないモードと戦闘開始前では`undefined`。 */
export function formationTurnTextAt(
  stages: readonly FormationStage[] | undefined,
  turnNumber: number,
): string | undefined {
  const turn = stages === undefined ? undefined : selectFormationTurn(stages, turnNumber);
  return turn === undefined
    ? undefined
    : `編成${String(turn.formationNumber)}・${String(turn.turnInFormation)}ターン目（通算${String(turn.turnNumber)}）`;
}

/** 幅の狭いタイムラインの見出し用に縮めた「2-3（8）」。 */
export function formationTurnShortTextAt(
  stages: readonly FormationStage[] | undefined,
  turnNumber: number,
): string | undefined {
  const turn = stages === undefined ? undefined : selectFormationTurn(stages, turnNumber);
  return turn === undefined
    ? undefined
    : `${String(turn.formationNumber)}-${String(turn.turnInFormation)}（${String(turn.turnNumber)}）`;
}
