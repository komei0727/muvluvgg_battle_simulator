import type { MarkerState } from "./marker-state.js";
import type { MarkerInstanceId } from "../../shared/event-ids.js";
import type { MarkerId } from "../../catalog/definitions/catalog-ids.js";
import type { MarkerCountCondition } from "../../catalog/definitions/marker-count-condition.js";
import {
  referencedMarkerIds,
  type MarkerReference,
} from "../../catalog/definitions/marker-reference.js";
import {
  compareNumbers,
  isComparisonSettled,
} from "../../catalog/definitions/numeric-comparison.js";

declare const inSync: unique symbol;

/**
 * R-EFF-10: 1ユニットが保持するマーカー。付与分の一覧が正本で、合計はそこから導いた値。
 * 片方だけを差し替えると所持判定が実際の付与分とずれるため、このモジュールの外では
 * 組み立てられないよう`inSync`で封じ、変更は必ず`changeMarkers`を通す。
 */
export interface MarkerHoldings {
  readonly [inSync]: true;
  /** 付与の古い順。逓減で0になり除去を待つ付与分も含む。 */
  readonly grants: readonly MarkerState[];
  /** `markerId`ごとのスタック数の合計。合計0は未所持なので載せない。 */
  readonly totals: ReadonlyMap<MarkerId, number>;
}

/** 付与分への変更。更新・除去の対象は`markerInstanceId`で特定し、無ければ無視する。 */
export interface MarkerChanges {
  readonly added?: readonly MarkerState[];
  readonly updated?: readonly MarkerState[];
  readonly removed?: readonly MarkerInstanceId[];
}

function holdings(
  grants: readonly MarkerState[],
  totals: ReadonlyMap<MarkerId, number>,
): MarkerHoldings {
  return { grants, totals } as MarkerHoldings;
}

export const NO_MARKERS: MarkerHoldings = holdings([], new Map());

/**
 * 変更を一覧へ適用し、実際に増減したスタック数だけ合計へ反映する。元の値は書き換えない
 * — PS連鎖で盤面が進んでも、変更前の盤面から読む合計を保つため。期間だけの更新のように
 * スタック数が変わらなければ合計表を使い回す。
 */
export function changeMarkers(current: MarkerHoldings, changes: MarkerChanges): MarkerHoldings {
  const updated = new Map(changes.updated?.map((marker) => [marker.markerInstanceId, marker]));
  const removed = new Set(changes.removed);
  const grants: MarkerState[] = [];
  let totals: Map<MarkerId, number> | undefined;
  const shift = (markerId: MarkerId, difference: number): void => {
    if (difference === 0) {
      return;
    }
    totals ??= new Map(current.totals);
    const total = (totals.get(markerId) ?? 0) + difference;
    if (total === 0) {
      totals.delete(markerId);
    } else {
      totals.set(markerId, total);
    }
  };
  for (const before of current.grants) {
    if (removed.has(before.markerInstanceId)) {
      shift(before.markerId, -before.stackCount);
      continue;
    }
    const after = updated.get(before.markerInstanceId) ?? before;
    shift(before.markerId, after.stackCount - before.stackCount);
    grants.push(after);
  }
  for (const marker of changes.added ?? []) {
    shift(marker.markerId, marker.stackCount);
    grants.push(marker);
  }
  return holdings(grants, totals ?? current.totals);
}

export function markerHoldingsOf(grants: readonly MarkerState[]): MarkerHoldings {
  return changeMarkers(NO_MARKERS, { added: grants });
}

/** `markerId`のスタック数の合計。未所持なら`undefined`（所持していれば必ず1以上）。 */
export function markerStackTotal(held: MarkerHoldings, markerId: MarkerId): number | undefined {
  return held.totals.get(markerId);
}

/** 1回の変更の前後で見た、同じ保持者・同じ`markerId`のスタック数の合計。未所持は0とする。 */
export interface MarkerTotalChange {
  readonly totalStackBefore: number;
  readonly totalStackAfter: number;
  /** `totalStackAfter - totalStackBefore`。期間だけの更新では0になる。 */
  readonly stackDelta: number;
}

export function markerTotalChange(
  before: MarkerHoldings,
  after: MarkerHoldings,
  markerId: MarkerId,
): MarkerTotalChange {
  const totalStackBefore = before.totals.get(markerId) ?? 0;
  const totalStackAfter = after.totals.get(markerId) ?? 0;
  return { totalStackBefore, totalStackAfter, stackDelta: totalStackAfter - totalStackBefore };
}

/** 参照マーカー（単一または`markerIds`による複数）の合計。未所持は0として数える。 */
export function referencedMarkerStacks(held: MarkerHoldings, reference: MarkerReference): number {
  let total = 0;
  for (const markerId of referencedMarkerIds(reference)) {
    total += held.totals.get(markerId) ?? 0;
  }
  return total;
}

/**
 * マーカー所持条件。参照マーカーを1つも所持しなければ、`countCondition`が「2未満」
 * のような比較でも不成立とする。結果が決まった時点で残りの参照マーカーは読まない。
 */
export function satisfiesMarkerCondition(
  held: MarkerHoldings,
  condition: MarkerReference & { readonly countCondition?: MarkerCountCondition },
): boolean {
  const { countCondition } = condition;
  let total = 0;
  for (const markerId of referencedMarkerIds(condition)) {
    total += held.totals.get(markerId) ?? 0;
    if (
      total > 0 &&
      (countCondition === undefined ||
        isComparisonSettled(total, countCondition.op, countCondition.value))
    ) {
      break;
    }
  }
  return (
    total > 0 &&
    (countCondition === undefined || compareNumbers(total, countCondition.op, countCondition.value))
  );
}
