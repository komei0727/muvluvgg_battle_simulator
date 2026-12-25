// docs/ui-design/03_API・データ連携設計.md §12.3「複合戦術演習」。編成別の成績（`stages`）が
// 渡されたときだけ、他のモードと共有するtypeの文言をここで置き換える。出撃・全滅は味方の編成に
// しか起きないため陣営を省き、ターンは編成内と通算の両方で表す。
import {
  combinedExerciseCompletionLabelOf,
  formationEndedTextOf,
  formationTurnTextAt,
} from "../../entities/combined-exercise.js";
import type { FormationStage } from "../../entities/combined-exercise.js";
import { isRecord } from "../../lib/unknown-narrowing.js";
import type { BattleLogEventResponse } from "../../shared/api/api-contract.js";
import { resolveDisplayName } from "./event-presentation.js";
import type { EventPresentation, EventSeverity, RosterIndex } from "./event-presentation.js";

type CombinedExerciseFormatter = (
  details: Record<string, unknown>,
  roster: RosterIndex,
  stages: readonly FormationStage[],
) => { readonly summary: string; readonly severity: EventSeverity } | undefined;

function turnTextOf(stages: readonly FormationStage[], turnNumber: number): string {
  return formationTurnTextAt(stages, turnNumber) ?? `ターン${String(turnNumber)}`;
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

const FORMATTERS: Readonly<Record<string, CombinedExerciseFormatter>> = {
  FORMATION_DEPLOYED: ({ formationNumber, battleUnitIds }, roster) =>
    typeof formationNumber === "number" && isStringArray(battleUnitIds)
      ? {
          summary: `編成${String(formationNumber)}が出撃: ${battleUnitIds.map((id) => resolveDisplayName(roster, id)).join(", ")}`,
          severity: "neutral",
        }
      : undefined,
  FORMATION_DEFEATED: ({ formationNumber, remainingReserveCount }) =>
    typeof formationNumber === "number" && typeof remainingReserveCount === "number"
      ? {
          summary: `編成${String(formationNumber)}が全滅（控え残り${String(remainingReserveCount)}）`,
          severity: "negative",
        }
      : undefined,
  FORMATION_ENDED: ({ formationNumber, endReason, withdrawnUnitIds }) =>
    typeof formationNumber === "number" &&
    typeof endReason === "string" &&
    isStringArray(withdrawnUnitIds)
      ? {
          summary: formationEndedTextOf({
            formationNumber,
            endReason,
            withdrawnCount: withdrawnUnitIds.length,
          }),
          severity: "neutral",
        }
      : undefined,
  TURN_STARTED: ({ turnNumber }, _roster, stages) =>
    typeof turnNumber === "number"
      ? { summary: `${turnTextOf(stages, turnNumber)}を開始しました。`, severity: "neutral" }
      : undefined,
  UNIT_BROKEN: ({ unitId, breakNumber, turnNumber, totalScore }, roster, stages) =>
    typeof unitId === "string" &&
    typeof breakNumber === "number" &&
    typeof turnNumber === "number" &&
    typeof totalScore === "number"
      ? {
          summary: `${resolveDisplayName(roster, unitId)}をブレイクしました（${String(breakNumber)}回目、${turnTextOf(stages, turnNumber)}、累計スコア ${totalScore.toLocaleString()}）。`,
          severity: "positive",
        }
      : undefined,
  // 勝敗を持たないため（R-CEX-07 #4）、終了理由とスコアで表す。
  BATTLE_COMPLETED: ({ completionReason, totalScore, breakCount }) =>
    typeof completionReason === "string" &&
    typeof totalScore === "number" &&
    typeof breakCount === "number"
      ? {
          summary: `戦闘が終了しました（${combinedExerciseCompletionLabelOf(completionReason)}、総スコア ${totalScore.toLocaleString()}、ブレイク ${String(breakCount)}回）。`,
          severity: "neutral",
        }
      : undefined,
};

/** 複合戦術演習だけの文言。置き換えないtypeと想定外のdetailsでは`undefined`。 */
export function formatCombinedExerciseEvent(
  event: BattleLogEventResponse,
  roster: RosterIndex,
  stages: readonly FormationStage[],
): EventPresentation | undefined {
  const details = event["details"];
  if (!isRecord(details)) {
    return undefined;
  }
  const formatted = FORMATTERS[event.type]?.(details, roster, stages);
  return formatted === undefined ? undefined : { title: event.type, details, ...formatted };
}
