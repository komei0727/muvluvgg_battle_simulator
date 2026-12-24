import { DomainValidationError } from "../../shared/errors.js";
import { assertEnumValue } from "../../shared/validate.js";

/**
 * 契機イベントに関わるユニットのうち、発生元・対象のどちらでもない役割。役割を持つイベントと
 * payloadの対応は、イベント定義表（`EventDefinition.unitRoles`）だけが持つ。
 *
 * `TRANSFER_FROM`: 回復リンクの転送元（リンク保持者）。リンクを付与したユニットではない。
 */
export const EVENT_UNIT_ROLES = ["TRANSFER_FROM"] as const;
export type EventUnitRole = (typeof EVENT_UNIT_ROLES)[number];

/** 契機イベントで`role`を務めたユニット1体を指す参照。 */
export interface EventUnitReference {
  readonly kind: "TRIGGER_UNIT";
  readonly role: EventUnitRole;
}

export function createEventUnitRole(value: string | undefined, path: string): EventUnitRole {
  if (value === undefined) {
    throw new DomainValidationError(path, "is required");
  }
  assertEnumValue(value, EVENT_UNIT_ROLES, path);
  return value;
}

/** `kind`が`TRIGGER_UNIT`のときだけ`role`を持つ、参照の部分オブジェクト。 */
export function createRoleOfKind(
  input: { readonly kind: string; readonly role?: string },
  path: string,
): { readonly role?: EventUnitRole } {
  if (input.kind === "TRIGGER_UNIT") {
    return { role: createEventUnitRole(input.role, `${path}.role`) };
  }
  if (input.role !== undefined) {
    throw new DomainValidationError(
      `${path}.role`,
      `must not be set when kind is "${input.kind}" (only valid when kind is TRIGGER_UNIT)`,
    );
  }
  return {};
}
