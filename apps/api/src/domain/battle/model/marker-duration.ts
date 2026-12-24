import type { MarkerState } from "./marker-state.js";
import { changeMarkers, markerTotalChange, type MarkerTotalChange } from "./marker-holdings.js";
import { isWithdrawn, requireUnit, type BattleUnit } from "./battle-unit.js";
import type { ActionId, MarkerInstanceId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import { isSkippedAtGrantTurnEnd } from "./applied-effect-duration.js";

/**
 * `applied-effect-duration.ts`の`resolveTimeLimitOwnerUnitId`と同じ規則を
 * `MarkerState`へ適用する（R-EFF-04/06、R-EFF-10「同じDurationDefinitionを
 * 再利用する」）。
 */
const DEFAULT_TIME_LIMIT_OWNER = "EFFECT_TARGET";

export function resolveMarkerTimeLimitOwnerUnitId(marker: MarkerState): BattleUnitId | "BATTLE" {
  const owner = marker.duration.definition.timeLimit?.owner ?? DEFAULT_TIME_LIMIT_OWNER;
  if (owner === "BATTLE") {
    return "BATTLE";
  }
  // R-MEM-04（M7-008、Issue #176）: Memory由来のMarkerは付与者ユニットを持たない。
  // `catalog-integrity.ts`がMemoryの`timeLimit.owner: EFFECT_SOURCE`宣言自体を
  // 拒否するため通常ここへは到達しないが、`applied-effect-duration.ts`と同じく
  // 「減算契機を持たない」＝`BATTLE`扱いへ決定的にフォールバックする。
  return owner === "EFFECT_SOURCE" ? (marker.sourceUnitId ?? "BATTLE") : marker.targetUnitId;
}

/** `applied-effect-duration.ts`の`EffectDurationChange`と同じ形の`MarkerState`版。 */
export interface MarkerDurationChange {
  readonly battleUnitId: BattleUnitId;
  readonly markerInstanceId: MarkerInstanceId;
  readonly unit: "ACTION" | "TURN";
  readonly before: number;
  readonly after: number;
}

export interface DecrementMarkerDurationsResult {
  readonly units: readonly BattleUnit[];
  readonly changes: readonly MarkerDurationChange[];
}

function decrementDurations(
  units: readonly BattleUnit[],
  unit: "ACTION" | "TURN",
  isEligible: (marker: MarkerState) => boolean,
  wasGrantedInCurrentScope: (marker: MarkerState) => boolean,
): DecrementMarkerDurationsResult {
  const changes: MarkerDurationChange[] = [];
  const nextUnits = units.map((battleUnit) => {
    if (isWithdrawn(battleUnit)) {
      return battleUnit;
    }
    const updated: MarkerState[] = [];
    for (const marker of battleUnit.markers.grants) {
      const timeLimit = marker.duration.definition.timeLimit;
      if (
        timeLimit?.unit !== unit ||
        marker.duration.timeLimitRemaining === undefined ||
        marker.duration.timeLimitRemaining <= 0 ||
        wasGrantedInCurrentScope(marker) ||
        !isEligible(marker)
      ) {
        continue;
      }
      const before = marker.duration.timeLimitRemaining;
      const after = before - 1;
      changes.push({
        battleUnitId: battleUnit.battleUnitId,
        markerInstanceId: marker.markerInstanceId,
        unit,
        before,
        after,
      });
      updated.push({ ...marker, duration: { ...marker.duration, timeLimitRemaining: after } });
    }
    return updated.length > 0
      ? { ...battleUnit, markers: changeMarkers(battleUnit.markers, { updated }) }
      : battleUnit;
  });
  return { units: nextUnits, changes };
}

/** R-EFF-04のMarker版（R-EFF-10）。`decrementActionEffectDurations`と同じ規則。 */
export function decrementActionMarkerDurations(
  units: readonly BattleUnit[],
  actingUnitId: BattleUnitId,
  currentActionId: ActionId,
): DecrementMarkerDurationsResult {
  return decrementDurations(
    units,
    "ACTION",
    (marker) => {
      const owner = resolveMarkerTimeLimitOwnerUnitId(marker);
      return owner === "BATTLE" || owner === actingUnitId;
    },
    (marker) => marker.duration.grantedActionId === currentActionId,
  );
}

/** R-EFF-06のMarker版（R-EFF-10）。`decrementTurnEffectDurations`と同じ規則。 */
export function decrementTurnMarkerDurations(
  units: readonly BattleUnit[],
  currentTurnNumber: number,
): DecrementMarkerDurationsResult {
  return decrementDurations(
    units,
    "TURN",
    () => true,
    (marker) => isSkippedAtGrantTurnEnd(marker.duration, currentTurnNumber),
  );
}

/**
 * `MARKER_STACK_DECAY_OVER_TIME`（Issue #674）: `resolveDecayOwnerUnitId`
 * （`shield-policy.ts`）と同じ規則を`MarkerState.decay`へ適用する。`decay`未宣言の
 * Markerは呼び出し前に除外されるため、ここでは`decay`が存在する前提で読む。
 */
function resolveMarkerStackDecayOwnerUnitId(marker: MarkerState): BattleUnitId | "BATTLE" {
  const owner = marker.decay?.owner ?? "EFFECT_TARGET";
  if (owner === "BATTLE") {
    return "BATTLE";
  }
  return owner === "EFFECT_SOURCE" ? (marker.sourceUnitId ?? "BATTLE") : marker.targetUnitId;
}

function isDecayDue(marker: MarkerState, actingUnitId: BattleUnitId): boolean {
  if (marker.decay === undefined || marker.decayingStackCount <= 0) {
    return false;
  }
  const owner = resolveMarkerStackDecayOwnerUnitId(marker);
  return owner === "BATTLE" || owner === actingUnitId;
}

/** 逓減を始める時点で確定した、1つの付与分が失う予定のスタック数。 */
export interface PlannedMarkerStackDecay {
  readonly battleUnitId: BattleUnitId;
  readonly markerInstanceId: MarkerInstanceId;
  readonly amount: number;
}

/**
 * `MARKER_STACK_DECAY_OVER_TIME`: `decay`を宣言した付与分のうち逓減対象
 * （`decayingStackCount`）だけを、同じ保持者・同じ`markerId`ごとに`decay.amount`スタック分、
 * 付与の古い順に割り当てる — 同じMarkerの`decay`未宣言の付与分（例: スキル側の非逓減
 * スタック）は巻き込まない。1回の逓減量は、対象になる付与分のうち最も新しい付与の
 * `decay.amount`を使う。
 *
 * 対象と予定数をここで固定するのは、逓減の途中で反応したPSが付与分を解除しても、
 * その予定数を残りの付与分へ振り替えないため（R-EFF-10）。
 */
export function planMarkerStackDecay(
  units: readonly BattleUnit[],
  actingUnitId: BattleUnitId,
): readonly PlannedMarkerStackDecay[] {
  return units.flatMap((holder) => {
    if (isWithdrawn(holder)) {
      return [];
    }
    const { battleUnitId, markers } = holder;
    const due = markers.grants.filter((marker) => isDecayDue(marker, actingUnitId));
    const remaining = new Map(due.map((marker) => [marker.markerId, marker.decay!.amount]));
    return due.flatMap((marker) => {
      const budget = remaining.get(marker.markerId)!;
      const amount = Math.min(budget, marker.decayingStackCount, marker.stackCount);
      remaining.set(marker.markerId, budget - amount);
      return amount > 0
        ? [{ battleUnitId, markerInstanceId: marker.markerInstanceId, amount }]
        : [];
    });
  });
}

/**
 * 1つの付与分で実際に起きた逓減。後から付与分が消えたり上書きされたりしても、減らした
 * 時点の連動設定（`before.decay.linkedEffects`）で連動解除できるよう前後を両方持つ。
 */
export interface MarkerStackDecayChange {
  readonly battleUnitId: BattleUnitId;
  readonly before: MarkerState;
  readonly after: MarkerState;
  /** この逓減の前後での、保持者が持つ同じ`markerId`の合計。 */
  readonly total: MarkerTotalChange;
}

/**
 * 予定した1件を最新の盤面へ適用する。同じ付与分が途中で上書きされていれば逓減条件を
 * 確かめ直し、予定数・現在の逓減対象数・現在のスタック数の最小値だけを減らす。付与分が
 * 消えている、または逓減の対象でなくなっていれば`undefined`。
 *
 * 0になった付与分はここでは除去しない（所持判定からは合計表により直ちに外れる）。
 * 呼び出し側が`removeMarkers`へ`reason: "STACK_DECAY"`のseedとして渡す。
 */
export function applyMarkerStackDecay(
  units: readonly BattleUnit[],
  planned: PlannedMarkerStackDecay,
  actingUnitId: BattleUnitId,
): { readonly units: readonly BattleUnit[]; readonly change: MarkerStackDecayChange } | undefined {
  const { battleUnitId } = planned;
  const held = requireUnit(units, battleUnitId).markers;
  const before = held.grants.find((marker) => marker.markerInstanceId === planned.markerInstanceId);
  if (before === undefined || !isDecayDue(before, actingUnitId)) {
    return undefined;
  }
  const amount = Math.min(planned.amount, before.decayingStackCount, before.stackCount);
  if (amount <= 0) {
    return undefined;
  }
  const after: MarkerState = {
    ...before,
    stackCount: before.stackCount - amount,
    decayingStackCount: before.decayingStackCount - amount,
  };
  const markers = changeMarkers(held, { updated: [after] });
  return {
    units: units.map((unit) => (unit.battleUnitId === battleUnitId ? { ...unit, markers } : unit)),
    change: {
      battleUnitId,
      before,
      after,
      total: markerTotalChange(held, markers, before.markerId),
    },
  };
}

/**
 * R-EFF-07相当の消費条件、および特殊失効条件（R-EFF-08相当）は、`DurationDefinition`
 * が型として許容していても現状のproduction Catalogに`APPLY_MARKER`が
 * `consumption`/`expiration`を指定する行が存在しないため、この関数群では扱わない
 * （R-EFF-08が`AppliedEffect`について同じ理由でproduction Catalog検証対象を
 * 持たないのと同じ判断）。利用するproduction定義が現れた時点で
 * `applied-effect-duration.ts`の`consumeEffectDurations`と対称な実装を追加する。
 */
