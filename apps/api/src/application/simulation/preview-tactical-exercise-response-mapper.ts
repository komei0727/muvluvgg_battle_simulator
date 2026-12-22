import type { PreviewTacticalExerciseResult } from "./preview-tactical-exercise-use-case.js";
import { SCHEMA_VERSION, toBattleStateResponseBody } from "./simulate-battle-response-mapper.js";
import type {
  StatTargetResolutionResponseBody,
  TacticalExercisePreviewResponseBody,
} from "../contracts/response.js";
import type { StatTargetResolution } from "../../domain/battle/targeting/stat-target-preview.js";

/**
 * `10_API設計.md`「TacticalExercisePreviewResponse」: Resultを公開JSON契約へ変換する。
 * ユニットは戦闘状態レスポンスと同じ変換を通し、単発実行の`BattleUnitStateResponse`と同じ値を
 * 同じ単位で返す。行動予約は行動トレースの`ACTION_QUEUE_CREATED`と同じ形のまま返す——
 * ラボが詳細ログの最初の行動キューとそのまま比べられるようにするため。
 */
export function toTacticalExercisePreviewResponseBody(
  result: PreviewTacticalExerciseResult,
): TacticalExercisePreviewResponseBody {
  // ユニットだけを使うため、状態の版数は意味を持たない。
  const state = toBattleStateResponseBody(0, result.state, result.unitRoster);
  return {
    schemaVersion: SCHEMA_VERSION,
    catalogRevision: result.catalogRevision,
    turnNumber: state.turnNumber,
    units: state.units,
    actionQueue: result.actionQueue.map((entry) => ({
      battleUnitId: entry.battleUnitId,
      reservedActionKind: entry.reservedActionKind,
      actionSpeed: entry.actionSpeed,
    })),
    targetResolutions: result.targetResolutions.map(toStatTargetResolutionResponseBody),
  };
}

function toStatTargetResolutionResponseBody(
  resolution: StatTargetResolution,
): StatTargetResolutionResponseBody {
  return {
    ownerKind: resolution.ownerKind,
    side: resolution.side,
    ...(resolution.battleUnitId !== undefined ? { battleUnitId: resolution.battleUnitId } : {}),
    ...(resolution.unitDefinitionId !== undefined
      ? { unitDefinitionId: resolution.unitDefinitionId }
      : {}),
    ...(resolution.skillDefinitionId !== undefined
      ? { skillDefinitionId: resolution.skillDefinitionId }
      : {}),
    ...(resolution.skillType !== undefined ? { skillType: resolution.skillType } : {}),
    ...(resolution.memoryDefinitionId !== undefined
      ? { memoryDefinitionId: resolution.memoryDefinitionId }
      : {}),
    ...(resolution.memoryIndex !== undefined ? { memoryIndex: resolution.memoryIndex } : {}),
    sequence: resolution.sequence,
    ...(resolution.triggeredEffectIndex !== undefined
      ? { triggeredEffectIndex: resolution.triggeredEffectIndex }
      : {}),
    targetBindingId: resolution.targetBindingId,
    orderKeys: [...resolution.orderKeys],
    contextDependent: resolution.contextDependent,
    ...(resolution.candidateUnitIds !== undefined
      ? { candidateUnitIds: [...resolution.candidateUnitIds] }
      : {}),
    ...(resolution.selectedUnitIds !== undefined
      ? { selectedUnitIds: [...resolution.selectedUnitIds] }
      : {}),
    ...(resolution.fallbackDepth !== undefined ? { fallbackDepth: resolution.fallbackDepth } : {}),
    ...candidateValuesBody(resolution),
    effectActionDefinitionIds: [...resolution.effectActionDefinitionIds],
    // プレビューは開始時の選択を必ず観測するため、無いのは発動しなかった束縛だけである。
    openingSelections: (resolution.openingSelections ?? []).map((selection) => ({
      turnNumber: selection.turnNumber,
      selectedUnitIds: [...selection.selectedUnitIds],
      candidateUnitIds: [...selection.candidateUnitIds],
      ...candidateValuesBody(selection),
      fallbackDepth: selection.fallbackDepth,
    })),
  };
}

/** 候補の値と、それを比べたキー・先行するキー。3つは揃って持つか、揃って持たない。 */
function candidateValuesBody(source: {
  readonly candidateValues?: readonly number[];
  readonly candidateValueKey?: string;
  readonly precedingOrderKeys?: readonly string[];
}): Pick<
  StatTargetResolutionResponseBody,
  "candidateValues" | "candidateValueKey" | "precedingOrderKeys"
> {
  return source.candidateValues !== undefined &&
    source.candidateValueKey !== undefined &&
    source.precedingOrderKeys !== undefined
    ? {
        candidateValues: [...source.candidateValues],
        candidateValueKey: source.candidateValueKey,
        precedingOrderKeys: [...source.precedingOrderKeys],
      }
    : {};
}
