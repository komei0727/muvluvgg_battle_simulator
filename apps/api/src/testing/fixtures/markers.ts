import { createMarkerId } from "../../domain/catalog/definitions/catalog-ids.js";
import { createMarkerInstanceId } from "../../domain/shared/event-ids.js";
import {
  applyMarker,
  type ApplyMarkerResult,
} from "../../domain/battle/effects/marker-apply-service.js";
import type { BattleUnit } from "../../domain/battle/model/battle-unit.js";
import type { MarkerState } from "../../domain/battle/model/marker-state.js";

export interface TestMarkerOverrides {
  readonly stackCount?: number;
  /** 同一ユニットへ複数のMarkerを置く場合、instance IDの衝突を避けるために指定する。 */
  readonly markerInstanceId?: string;
}

/**
 * 自分自身を発生源・対象とする最小のMarker保持状態。`applyMarker` の実経路を
 * 通さずに「既にマーカーを持っている」前提を作るためのもので、期限は
 * 「解除可能・連動グループなし・時間制限なし」に固定する。
 */
export function testMarker(
  unit: BattleUnit,
  markerIdValue: string,
  overrides: TestMarkerOverrides = {},
): MarkerState {
  return {
    markerInstanceId: createMarkerInstanceId(overrides.markerInstanceId ?? "MARKER_INSTANCE_1"),
    markerId: createMarkerId(markerIdValue),
    sourceUnitId: unit.battleUnitId,
    targetUnitId: unit.battleUnitId,
    stackCount: overrides.stackCount ?? 1,
    stackMax: null,
    duration: { definition: { dispellable: true, linkedEffectGroupId: null } },
    decayingStackCount: 0,
  };
}

/** `applyMarker`で付与または更新が成立する前提の準備・検証用。見送られたら失敗させる。 */
export function grantMarker(
  ...args: Parameters<typeof applyMarker>
): Extract<ApplyMarkerResult, { resultKind: "APPLIED" }> {
  const result = applyMarker(...args);
  if (result.resultKind !== "APPLIED") {
    throw new Error(
      `expected marker "${args[2].markerId}" to be granted, got ${result.resultKind}`,
    );
  }
  return result;
}
