import { findEventDefinition } from "../../catalog/definitions/catalog-event-types.js";
import { DomainValidationError } from "../../shared/errors.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { Side } from "../../shared/side.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { TriggerCandidateEvent } from "./trigger-event.js";

export type EventSource =
  | {
      readonly kind: "UNIT";
      readonly unitId: BattleUnitId;
      /** 盤面から既に外れたユニットで、イベントも陣営を持たない場合は分からない。 */
      readonly side: Side | undefined;
    }
  | { readonly kind: "SIDE"; readonly side: Side }
  | { readonly kind: "SYSTEM" };

/**
 * イベントの発生元をユニット・陣営・システムのどれかへ確定する。
 *
 * 発生元の無い記録を「システム発生」とみなすと、発生元の記録漏れが`SELF`指定の契機を誤って
 * 成立させる。システム発生と定義されたイベント以外で欠けている場合は、整合性違反として止める。
 */
export function resolveEventSource(
  event: Pick<TriggerCandidateEvent, "eventType" | "sourceUnitId" | "sourceSide">,
  unitsById: ReadonlyMap<BattleUnitId, BattleUnit>,
): EventSource {
  if (event.sourceUnitId !== undefined) {
    return {
      kind: "UNIT",
      unitId: event.sourceUnitId,
      side: unitsById.get(event.sourceUnitId)?.side ?? event.sourceSide,
    };
  }
  if (event.sourceSide !== undefined) {
    return { kind: "SIDE", side: event.sourceSide };
  }
  if (findEventDefinition(event.eventType)?.source.includes("SYSTEM") === true) {
    return { kind: "SYSTEM" };
  }
  throw new DomainValidationError(
    "event.sourceUnitId",
    `"${event.eventType}" carries neither a source unit nor a source side, but only system events may omit both`,
  );
}
