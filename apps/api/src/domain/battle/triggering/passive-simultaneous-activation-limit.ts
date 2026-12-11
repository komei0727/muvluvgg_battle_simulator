import type { PassiveCandidate } from "./passive-candidate.js";

/**
 * R-PS-03: 候補が属する同時発動制限グループ。`simultaneousActivationLimited`は1つの
 * 暗黙グループ、`exclusiveActivationGroupId`は値ごとに独立したグループになる。
 * 同じ契機（攻撃前は1回のスキル使用の発動機会）で発動を開始した候補がこれらの
 * グループを占有し、同じグループに属する後続候補を除外する。
 */
export function simultaneousActivationLimitGroupsOf(
  candidate: PassiveCandidate,
): readonly string[] {
  const groups: string[] = [];
  if (candidate.skillDefinition.traits.simultaneousActivationLimited) {
    groups.push("SIMULTANEOUS");
  }
  const exclusiveGroupId = candidate.skillDefinition.traits.exclusiveActivationGroupId;
  if (exclusiveGroupId !== null) {
    groups.push(`EXCLUSIVE:${exclusiveGroupId}`);
  }
  return groups;
}
