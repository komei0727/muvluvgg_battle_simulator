import type { DamagePayload } from "../../catalog/definitions/effect-action-payload.js";
import type { BattleUnit } from "../model/battle-unit.js";
import { markerStackTotal } from "../model/marker-holdings.js";
import type {
  EffectActionApplication,
  ResolvedEffectApplication,
} from "../skill/skill-resolution-service.js";

/**
 * R-SKL-03: 本体のヒット列の後ろへ`DAMAGE.selfMarkerHits`のヒットを足す。足す数は、この
 * DAMAGEの解決を始める時点の使用者（`attacker`）の所持数で決める。同じACTIONの効果はまとめて
 * 計画されるため、計画の時点で決めると、先に解決したDAMAGEの消費を数え損ねる。
 */
export function withSelfMarkerHits(
  application: Pick<EffectActionApplication, "targetUnitId" | "effectActionDefinitionId" | "hits">,
  payload: DamagePayload,
  attacker: BattleUnit,
): readonly ResolvedEffectApplication[] {
  const { targetUnitId, effectActionDefinitionId, hits } = application;
  if (payload.selfMarkerHits === undefined) {
    return hits;
  }
  const { markerId, max } = payload.selfMarkerHits;
  const count = Math.min(markerStackTotal(attacker.markers, markerId) ?? 0, max);
  return [
    ...hits,
    ...Array.from({ length: count }, (_, index) => ({
      targetUnitId,
      effectActionDefinitionId,
      hitIndex: hits.length + index + 1,
      selfMarkerHit: true as const,
    })),
  ];
}
