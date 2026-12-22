import {
  isDebuffInfliction,
  substituteTriggerEventType,
} from "../../catalog/definitions/catalog-event-types.js";
import type { Side } from "../../shared/side.js";
import type { TriggerCandidateEvent } from "./trigger-event.js";

type MatchedEvent = Pick<
  TriggerCandidateEvent,
  "eventType" | "payload" | "sourceUnitId" | "sourceSide"
>;

/**
 * R-PS-01 #2（決定A7-1）: メモリーが直接の付与元であるデバフ・状態異常の付与は成立するが、
 * それ自体を契機とするPS・メモリーの候補もカウンター更新も作らない。付与から派生した
 * 再計算・失効・解除は別のイベントとして、それぞれの発生元で照合する。
 */
function isMemoryDebuffInfliction(event: MatchedEvent): boolean {
  return (
    event.sourceUnitId === undefined && event.sourceSide !== undefined && isDebuffInfliction(event)
  );
}

/**
 * `08_ドメインイベント.md`「戦術演習イベント」／R-TEX-03 #2: ブレイクは撃破として扱う。
 * `eventType: "UnitDefeated"` を宣言した既存の `TriggerDefinition`（「敵撃破時」契機の
 * PS・メモリー効果・RuntimeCounter更新）は、**Catalog定義を変更することなく**
 * `UnitBroken` にも照合する。
 *
 * 読み替えの組はイベント定義表（`catalog-event-types.ts`）が持つ。
 *
 * 対応は一方向である。`UnitBroken` を明示的に宣言したtriggerは `UnitDefeated` では
 * 発動しない — 「撃破として扱う」のはブレイク側であり、通常戦闘の撃破が演習固有の
 * 契機を満たすわけではないためである。
 *
 * `TriggerDefinition.eventType` を実際のイベント種別と突き合わせる箇所は、この関数
 * だけを使うこと。素の `===` が1か所でも残ると、その照合器でだけブレイクが撃破として
 * 扱われないという食い違いになる。メモリーによるデバフ付与の除外も、全照合器へ同じに
 * 効かせるためここで行う。
 */
export function matchesTriggerEventType(declaredEventType: string, event: MatchedEvent): boolean {
  return (
    (declaredEventType === event.eventType ||
      declaredEventType === substituteTriggerEventType(event.eventType, "UNIT")) &&
    !isMemoryDebuffInfliction(event)
  );
}

/**
 * R-TWR-05 #2: 総力戦の2番目以降の編成は、戦闘開始時Memory（`eventType: BattleStarted`）を
 * **Catalog定義を変更することなく**その編成自身の `FormationDeployed` へ照合する。
 * 出撃した陣営（`payload.side`）のMemoryだけが対象で、相手陣営の出撃では照合しない —
 * 勝ち残った編成の戦闘開始時Memoryは再び候補化しない（同 #3）。
 *
 * 照合対象のMemoryは呼び出し側が出撃中の編成のものへ絞り込み済みであるため（同 #1）、
 * 出撃した陣営の出撃中の編成はちょうど今出撃した編成である。PSには適用しない —
 * 出撃したユニットの戦闘開始時PSを出撃時に発動させる規則は無い。
 */
export function matchesMemoryTriggerEventType(
  declaredEventType: string,
  event: MatchedEvent,
  memorySide: Side,
): boolean {
  if (declaredEventType === event.eventType) {
    return !isMemoryDebuffInfliction(event);
  }
  return (
    declaredEventType === substituteTriggerEventType(event.eventType, "MEMORY") &&
    (event.eventType !== "FormationDeployed" || event.payload["side"] === memorySide)
  );
}
