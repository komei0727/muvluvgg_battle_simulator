import { findEventDefinition } from "../../catalog/definitions/catalog-event-types.js";
import type { EventUnitRole } from "../../catalog/definitions/event-unit-role.js";
import { DomainValidationError } from "../../shared/errors.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { BattleUnit } from "../model/battle-unit.js";

/** 条件が読む契機のpayload。省略値と別名の解釈に種別が要るため、必ず組で受け渡す。 */
export interface TriggerEventPayload {
  readonly eventType: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/**
 * 契機イベントで`role`を務めたユニットのID。読込時に全契機がその役割を持つことを保証しているため、
 * IDの欠損は記録側の不具合であり、条件の不成立や「制限なし」で隠さず整合性違反として止める。
 */
export function eventUnitIdOf(
  event: TriggerEventPayload | undefined,
  role: EventUnitRole,
): BattleUnitId {
  const field =
    event === undefined ? undefined : findEventDefinition(event.eventType)?.unitRoles?.[role];
  const id = field === undefined ? undefined : event?.payload[field];
  if (typeof id !== "string") {
    throw new DomainValidationError(
      `event.payload.${field ?? role}`,
      `the unit in role "${role}" is not recorded on ${event === undefined ? "a resolution without a trigger event" : `"${event.eventType}"`}`,
    );
  }
  return id as BattleUnitId;
}

/** `eventUnitIdOf`のユニットを`allUnits`の最新の状態で返す。戦闘不能のユニットも盤面に残る。 */
export function requireEventUnit(
  event: TriggerEventPayload | undefined,
  role: EventUnitRole,
  allUnits: readonly BattleUnit[],
): BattleUnit {
  const id = eventUnitIdOf(event, role);
  const unit = allUnits.find(({ battleUnitId }) => battleUnitId === id);
  if (unit === undefined) {
    throw new DomainValidationError(
      "event.payload",
      `the unit in role "${role}" ("${id}") is not present in allUnits`,
    );
  }
  return unit;
}
