import type { DamagePayload, GrantedEffectReferences } from "./effect-action-payload.js";

/** DAMAGEのpayloadのうち、命中した対象へ付与する効果を参照するフィールド。 */
export const DAMAGE_GRANTED_EFFECT_FIELDS = {
  hitConfirmedEffects: (payload) => payload.hitConfirmedEffects ?? [],
  "selfMarkerHits.precedingEffects": (payload) => payload.selfMarkerHits?.precedingEffects ?? [],
} as const satisfies Readonly<Record<string, (payload: DamagePayload) => GrantedEffectReferences>>;

/**
 * DAMAGEが命中した対象へ付与する効果のすべて。これらはスキルのstepからは参照されず、DAMAGEの
 * payloadからだけ指されるため、stepの参照を起点に定義をたどる処理は必ずこの関数で続きをたどる。
 */
export function damageGrantedEffects(payload: DamagePayload): GrantedEffectReferences {
  return Object.values(DAMAGE_GRANTED_EFFECT_FIELDS).flatMap((read) => read(payload));
}
