import type { Brand } from "./brand.js";
import { DomainValidationError } from "./errors.js";

function requireNonEmpty(brandName: string, path: string, value: string): void {
  if (value.length === 0) {
    throw new DomainValidationError(path, `${brandName} must not be empty`);
  }
}

/** `08_ドメインイベント.md`「イベントID」: `${battleId}:${sequence}` 形式で`EventRecorder`が採番する。 */
export type DomainEventId = Brand<string, "DomainEventId">;
export function createDomainEventId(value: string, path = "domainEventId"): DomainEventId {
  requireNonEmpty("DomainEventId", path, value);
  return value as DomainEventId;
}

/** `08_ドメインイベント.md`「resolutionScopeId」: ユニット行動ではActionIdと対応する。`EventRecorder`が採番する。 */
export type ActionId = Brand<string, "ActionId">;
export function createActionId(value: string, path = "actionId"): ActionId {
  requireNonEmpty("ActionId", path, value);
  return value as ActionId;
}

/** `08_ドメインイベント.md`「同じSkillUseIdに属するイベントを関連づける」。`EventRecorder`が採番する。 */
export type SkillUseId = Brand<string, "SkillUseId">;
export function createSkillUseId(value: string, path = "skillUseId"): SkillUseId {
  requireNonEmpty("SkillUseId", path, value);
  return value as SkillUseId;
}

/** `08_ドメインイベント.md`「attackId」: 開始した攻撃1回を、全対象・全ヒットで共通に識別する。`EventRecorder`が採番する。 */
export type AttackId = Brand<string, "AttackId">;
export function createAttackId(value: string, path = "attackId"): AttackId {
  requireNonEmpty("AttackId", path, value);
  return value as AttackId;
}

/** `08_ドメインイベント.md`「resolutionScopeId」: PS発動済み集合と候補スタックを共有する解決スコープ。`EventRecorder`が採番する。 */
export type ResolutionScopeId = Brand<string, "ResolutionScopeId">;
export function createResolutionScopeId(
  value: string,
  path = "resolutionScopeId",
): ResolutionScopeId {
  requireNonEmpty("ResolutionScopeId", path, value);
  return value as ResolutionScopeId;
}

/** `05_ドメインモデル.md`「AppliedEffect」: 付与された個別の効果インスタンスを識別する。`EventRecorder`が採番する（`ActionId`/`SkillUseId`と同じ形）。 */
export type EffectInstanceId = Brand<string, "EffectInstanceId">;
export function createEffectInstanceId(value: string, path = "effectInstanceId"): EffectInstanceId {
  requireNonEmpty("EffectInstanceId", path, value);
  return value as EffectInstanceId;
}

/** `05_ドメインモデル.md`「MarkerState」: 付与された個別のMarkerインスタンスを識別する。`EventRecorder`が採番する（`EffectInstanceId`と同じ形）。 */
export type MarkerInstanceId = Brand<string, "MarkerInstanceId">;
export function createMarkerInstanceId(value: string, path = "markerInstanceId"): MarkerInstanceId {
  requireNonEmpty("MarkerInstanceId", path, value);
  return value as MarkerInstanceId;
}
