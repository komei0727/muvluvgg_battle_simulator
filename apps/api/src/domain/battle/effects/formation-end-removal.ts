import type { DurationDefinition } from "../../catalog/definitions/duration-definition.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { LinkedGroupRemovalSeed } from "./linked-group-cascade.js";

/**
 * R-CEX-05 #1: 付与者が盤面を離れると進まない・意味を失う期間か。付与者の行動で数える期間は
 * 減る機会が二度と来ず、付与者の戦闘不能で解除する宣言は、付与者の退場にも同じく当てはまる。
 * ターンで数える期間は付与者がいなくても進むため、`owner`によらず残す。
 */
function endsWithSourceFormation(duration: DurationDefinition): boolean {
  const { timeLimit, removeOnSourceDefeated } = duration;
  return (
    removeOnSourceDefeated === true ||
    (timeLimit?.owner === "EFFECT_SOURCE" &&
      (timeLimit.unit === "ACTION" || timeLimit.unit === "SKILL_USE"))
  );
}

/**
 * R-CEX-05: 終了した編成のユニット`sourceUnitIds`（先に倒れていた者も含む）が付与し、敵が保持する
 * 効果・Markerのうち、編成の終了とともに解除するもの。メモリー由来の付与は付与者ユニットを
 * 持たないため、当てはまらない。解除できるかどうか（`dispellable`）は問わない。
 */
export function formationEndRemovalSeeds(
  enemyUnits: readonly BattleUnit[],
  sourceUnitIds: ReadonlySet<BattleUnitId>,
): readonly LinkedGroupRemovalSeed[] {
  const endsNow = (grant: {
    readonly sourceUnitId?: BattleUnitId;
    readonly duration: { readonly definition: DurationDefinition };
  }): boolean =>
    grant.sourceUnitId !== undefined &&
    sourceUnitIds.has(grant.sourceUnitId) &&
    endsWithSourceFormation(grant.duration.definition);

  return enemyUnits.flatMap((holder): readonly LinkedGroupRemovalSeed[] => [
    ...holder.appliedEffects.filter(endsNow).map((effect) => ({
      holderUnitId: holder.battleUnitId,
      member: { kind: "EFFECT" as const, effectInstanceId: effect.effectInstanceId },
      reason: "SOURCE_FORMATION_ENDED" as const,
    })),
    ...holder.markers.grants.filter(endsNow).map((marker) => ({
      holderUnitId: holder.battleUnitId,
      member: { kind: "MARKER" as const, markerInstanceId: marker.markerInstanceId },
      reason: "SOURCE_FORMATION_ENDED" as const,
    })),
  ]);
}
