import { resolvePayloadField } from "../../catalog/definitions/catalog-event-types.js";
import type { ConditionDefinition } from "../../catalog/definitions/condition-definition.js";
import type { TriggerEventPayload } from "../targeting/target-selection-policy.js";
import { compareWithOperator } from "./comparison-operator.js";
import { truthOf, type ConditionTruth } from "./condition-logic.js";

/**
 * `EVENT_PAYLOAD`を評価する。フィールドの別名（`UnitBeingAttacked`の`damageType`）と省略時の
 * 意味はイベント定義表に従い、意味の定まらない省略は`UNKNOWN`とする。`NEQ`でも真にしない。
 */
export function evaluateEventPayloadCondition(
  condition: Extract<ConditionDefinition, { kind: "EVENT_PAYLOAD" }>,
  event: TriggerEventPayload,
): ConditionTruth {
  const field = resolvePayloadField(event.eventType, condition.field);
  const actual = event.payload[field?.name ?? condition.field] ?? field?.type.valueWhenAbsent;
  if (actual === undefined) {
    return "UNKNOWN";
  }
  const compare = (value: unknown): boolean =>
    compareWithOperator(value, condition.op, condition.value);
  return truthOf(
    field?.anyElement === true ? Array.isArray(actual) && actual.some(compare) : compare(actual),
  );
}
