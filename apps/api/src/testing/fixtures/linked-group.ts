import {
  collectLinkedGroupMembers,
  type HeldGroupMember,
} from "../../domain/battle/model/linked-effect-group.js";
import type { AppliedEffect } from "../../domain/battle/model/applied-effect.js";
import type { BattleUnit } from "../../domain/battle/model/battle-unit.js";
import type { MarkerState } from "../../domain/battle/model/marker-state.js";

export function effectSeeds(...effects: readonly AppliedEffect[]): readonly HeldGroupMember[] {
  return effects.map(({ effectInstanceId, targetUnitId }) => ({
    member: { kind: "EFFECT", effectInstanceId },
    holderUnitId: targetUnitId,
  }));
}

export function markerSeeds(...markers: readonly MarkerState[]): readonly HeldGroupMember[] {
  return markers.map(({ markerInstanceId, targetUnitId }) => ({
    member: { kind: "MARKER", markerInstanceId },
    holderUnitId: targetUnitId,
  }));
}

/** seed自身と、連動で巻き込まれるメンバーのインスタンスID。 */
export function linkedGroupIdsOf(units: readonly BattleUnit[], seeds: readonly HeldGroupMember[]) {
  const collected = collectLinkedGroupMembers(units, seeds);
  const members = [...collected.seeds, ...collected.cascaded].map(({ member }) => member);
  return {
    effectInstanceIds: new Set(
      members.flatMap((member) => (member.kind === "EFFECT" ? [member.effectInstanceId] : [])),
    ),
    markerInstanceIds: new Set(
      members.flatMap((member) => (member.kind === "MARKER" ? [member.markerInstanceId] : [])),
    ),
  };
}
