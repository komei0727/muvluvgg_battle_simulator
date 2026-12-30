import { isDefeated, type BattleUnit } from "../model/battle-unit.js";
import type { AppliedEffect } from "../model/applied-effect.js";
import type { EffectInstanceId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { Side } from "../../shared/side.js";

/** 1回分を消費する誘引のインスタンス。 */
export interface AttractionConsumption {
  readonly battleUnitId: BattleUnitId;
  readonly effectInstanceId: EffectInstanceId;
}

/**
 * R-TGT-14: 1回のスキル使用での誘引の成否。1回のスキル使用が消費するのは1回までなので、
 * 対象指定ごとではなくスキル使用ごとに持ち、定義順に次の指定へ引き継ぐ。
 *
 * - `UNDECIDED`: まだどの指定でも誘引の所持者が候補に現れていない。
 * - `INACTIVE`: このスキル使用では働かない。所持者が元から第一優先の対象だった場合と、
 *   引き付けられない発生源（宣言したスキル・メモリー）の場合。
 * - `ATTRACTED`: この所持者が1回分を消費して引き付けた。残りの指定も同じ1回で引き付ける。
 */
export type AttractionState =
  | { readonly kind: "UNDECIDED" }
  | { readonly kind: "INACTIVE" }
  | ({ readonly kind: "ATTRACTED" } & AttractionConsumption);

export const UNDECIDED_ATTRACTION: AttractionState = { kind: "UNDECIDED" };
export const INACTIVE_ATTRACTION: AttractionState = { kind: "INACTIVE" };

/** スキル使用を始めるときの成否。引き付けられないと宣言した効果列では最初から働かない。 */
export function initialAttraction(sequence: {
  readonly ignoresAttraction?: true;
}): AttractionState {
  return sequence.ignoresAttraction === true ? INACTIVE_ATTRACTION : UNDECIDED_ATTRACTION;
}

/** スキルを引き付けられる誘引。残りが0で失効を待っているものは、ほかのスキルを引き付けない。 */
export function availableAttractionOf(unit: BattleUnit): AppliedEffect | undefined {
  return isDefeated(unit)
    ? undefined
    : unit.appliedEffects.find(
        (effect) =>
          effect.statusKind === "ATTRACTION" && (effect.duration.consumptionRemaining ?? 0) > 0,
      );
}

/** 優先順に並べた候補`ordered`から、このスキル使用での誘引の成否を決める。 */
export function decideAttraction(
  ordered: readonly BattleUnit[],
  sourceSide: Side,
  state: AttractionState,
): AttractionState {
  const [first] = ordered;
  // 先頭が使用者側なら、その指定は相手陣営を狙っていない（陣営を抽選で選ぶ指定など）。
  if (state.kind !== "UNDECIDED" || first === undefined || first.side === sourceSide) {
    return state;
  }
  const holder = ordered.find(
    (unit) => unit.side !== sourceSide && availableAttractionOf(unit) !== undefined,
  );
  if (holder === undefined) {
    return state;
  }
  return holder === first
    ? INACTIVE_ATTRACTION
    : {
        kind: "ATTRACTED",
        battleUnitId: holder.battleUnitId,
        effectInstanceId: availableAttractionOf(holder)!.effectInstanceId,
      };
}

/**
 * 引き付けた所持者を、並べ替えの対象`units`の先頭へ移す。元の並び`ordered`で既に先頭なら
 * 引き付ける必要が無く、所持者自身のステルス（R-TGT-08）だけが通常どおり働く。
 */
export function moveAttractorToFront(
  units: readonly BattleUnit[],
  ordered: readonly BattleUnit[],
  sourceSide: Side,
  state: AttractionState,
): readonly BattleUnit[] {
  if (state.kind !== "ATTRACTED" || ordered[0] === undefined || ordered[0].side === sourceSide) {
    return units;
  }
  const holder = units.find((unit) => unit.battleUnitId === state.battleUnitId);
  return holder === undefined || ordered[0] === holder
    ? units
    : [holder, ...units.filter((unit) => unit !== holder)];
}

/**
 * 契機の相手を対象にする指定で、契機の相手`ordered[0]`を、契機の相手でない所持者へ置き換える。
 * `outsiders`は、同じ絞り込み条件に合う相手陣営のほかのユニット。引き付けた所持者がその中に
 * いなければ`undefined`を返す。
 */
export function replaceTriggeredTarget(
  units: readonly BattleUnit[],
  ordered: readonly BattleUnit[],
  outsiders: readonly BattleUnit[],
  state: AttractionState,
): { readonly units: readonly BattleUnit[]; readonly replaced: BattleUnitId } | undefined {
  const holder =
    state.kind === "ATTRACTED"
      ? outsiders.find((unit) => unit.battleUnitId === state.battleUnitId)
      : undefined;
  const [first] = ordered;
  return holder === undefined || first === undefined
    ? undefined
    : {
        units: [holder, ...units.filter((unit) => unit !== first)],
        replaced: first.battleUnitId,
      };
}

/** `before`から`after`へ進む間に新しく消費した1回分。 */
export function newAttractionConsumption(
  before: AttractionState,
  after: AttractionState,
): AttractionConsumption | undefined {
  return before.kind !== "ATTRACTED" && after.kind === "ATTRACTED"
    ? { battleUnitId: after.battleUnitId, effectInstanceId: after.effectInstanceId }
    : undefined;
}
