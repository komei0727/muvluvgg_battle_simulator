import { isStackLimitReached } from "../../effects/effect-grant-service.js";
import { isMarkerGrantSkipped } from "../../effects/marker-apply-service.js";
import { isBurnStackLimitReached } from "../continuous-damage-service.js";
import type { EffectActionDefinition } from "../../../catalog/definitions/effect-action-definition.js";
import type { BattleUnit } from "../../model/battle-unit.js";

/**
 * R-EFF-03: 対象が既に保持している効果のために成立しない付与か（能力値補正の重複上限
 * R-EFF-05、マーカーの上限・既存維持 R-EFF-10、炎上の上限 R-DOT-03）。
 *
 * 付与を行う全ての経路は、効果量の計算と免疫の判定より前にこれを確かめる。成立しない付与が
 * 免疫の回数を減らさないようにするためである。毒の統合（R-DOT-04）は効果量を比べるまで
 * 結果が決まらないため、ここでは扱わず免疫の判定後に行う。
 */
export function isGrantSkipped(target: BattleUnit, definition: EffectActionDefinition): boolean {
  switch (definition.kind) {
    case "APPLY_STAT_MOD":
      return isStackLimitReached(target, definition, definition.payload.stacking.max);
    case "APPLY_MARKER":
      return isMarkerGrantSkipped(target, {
        markerId: definition.payload.markerId,
        stackPolicy: definition.payload.stack.policy,
        stackMax: definition.payload.stack.max,
      });
    case "APPLY_CONTINUOUS_DAMAGE":
      return definition.payload.continuousDamageKind === "BURN" && isBurnStackLimitReached(target);
    default:
      return false;
  }
}
