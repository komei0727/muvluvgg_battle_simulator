import type { DurationDefinition } from "../../catalog/definitions/duration-definition.js";
import type { AppliedEffect } from "../model/applied-effect.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { Side } from "../../shared/side.js";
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

/** 解除するかどうかを決めるために読む、効果・Markerに共通の項目。 */
type Grant = Pick<AppliedEffect, "sourceUnitId" | "sourceSide" | "duration">;

/**
 * 終了した編成のメモリーが付けたものか（R-CEX-05 #1.3・R-TWR-05 #5）。メモリー由来の付与は
 * 陣営しか持たないが、陣営ごとに出撃中の編成は1つで、そのメモリーだけが発動し、編成が終わるたびに
 * 相手への付与をすべて解除する。そのため相手が保持する分は、必ず今終わった編成のものになる。
 */
function isGrantedByMemoryOf(side: Side): (grant: Grant) => boolean {
  return (grant) => grant.sourceUnitId === undefined && grant.sourceSide === side;
}

/**
 * R-CEX-05: 終了した味方編成のユニット`sourceUnitIds`（先に倒れていた者も含む）とメモリーが付与し、
 * 敵が保持する効果・Markerのうち、編成の終了とともに解除するもの。解除できるかどうか
 * （`dispellable`）は問わない。
 */
export function formationEndRemovalSeeds(
  units: readonly BattleUnit[],
  sourceUnitIds: ReadonlySet<BattleUnitId>,
): readonly LinkedGroupRemovalSeed[] {
  const isGrantedByMemory = isGrantedByMemoryOf("ALLY");
  return seedsHeldBy(
    units.filter((unit) => unit.side === "ENEMY"),
    (grant) =>
      isGrantedByMemory(grant) ||
      (grant.sourceUnitId !== undefined &&
        sourceUnitIds.has(grant.sourceUnitId) &&
        endsWithSourceFormation(grant.duration.definition)),
  );
}

/**
 * R-TWR-05 #5: 総力戦で編成が全滅した陣営`endedSides`のメモリーが付与し、相手陣営が保持する
 * 効果・Marker。ユニットが付与したものは、総力戦では編成が全滅しても解除しない。
 */
export function wipedFormationMemorySeeds(
  units: readonly BattleUnit[],
  endedSides: readonly Side[],
): readonly LinkedGroupRemovalSeed[] {
  return endedSides.flatMap((side) =>
    seedsHeldBy(
      units.filter((unit) => unit.side !== side),
      isGrantedByMemoryOf(side),
    ),
  );
}

function seedsHeldBy(
  holders: readonly BattleUnit[],
  endsNow: (grant: Grant) => boolean,
): readonly LinkedGroupRemovalSeed[] {
  return holders.flatMap((holder): readonly LinkedGroupRemovalSeed[] => [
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
