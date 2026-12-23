import type { BattleUnitId } from "../../shared/ids.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type {
  TriggeredMemoryCandidate,
  TriggeredPassiveCandidate,
} from "./activation-opportunity.js";
import { MEMORY_SIDE_ORDER } from "./memory-trigger-matcher.js";
import { comparePassiveCandidates } from "./passive-candidate-order.js";

/** 候補診断が有効な戦闘だけが渡す、重複として外した候補の通知先。 */
export type DuplicateCandidateObserver = (
  duplicate: TriggeredPassiveCandidate,
  kept: TriggeredPassiveCandidate,
) => void;

/**
 * R-PS-02 / R-ATM-03: 1つの発動機会へ集めたPS候補から重複を除き、発動順に並べる。
 * 同じ`BattleUnitId + SkillDefinitionId`が複数のイベントに一致した場合は、発行連番が
 * 最小のイベントの候補だけを、その検出時点の情報とともに残す。カウンター更新への反応は
 * 原因より先に検出するため、検出順では決められない。
 *
 * 複数のイベントの候補はR-PS-02/R-PS-08の順に並べ直す。検出の間に行動速度が変わると候補ごとに
 * スナップショットの速度が異なり、同じユニットのPSが定義順にならないため、並びは
 * 集約を終えた時点の盤面で決める。
 */
export function aggregatePassiveCandidates(
  candidates: readonly TriggeredPassiveCandidate[],
  getCurrentUnit: (battleUnitId: BattleUnitId) => BattleUnit,
  onDuplicate?: DuplicateCandidateObserver,
): readonly TriggeredPassiveCandidate[] {
  if (!hasMultipleTriggers(candidates)) {
    return candidates;
  }
  const kept = new Map<string, TriggeredPassiveCandidate>();
  for (const candidate of candidates) {
    const key = `${candidate.unit.battleUnitId}::${candidate.skillDefinition.skillDefinitionId}`;
    const current = kept.get(key);
    if (current === undefined || isEarlier(candidate, current)) {
      kept.set(key, candidate);
    }
  }
  if (onDuplicate !== undefined) {
    for (const candidate of candidates) {
      const key = `${candidate.unit.battleUnitId}::${candidate.skillDefinition.skillDefinitionId}`;
      const first = kept.get(key);
      if (first !== undefined && first !== candidate) {
        onDuplicate(candidate, first);
      }
    }
  }
  return [...kept.values()]
    .map((candidate) => ({
      candidate,
      orderKey: { ...candidate, unit: getCurrentUnit(candidate.unit.battleUnitId) },
    }))
    .sort((a, b) => comparePassiveCandidates(a.orderKey, b.orderKey))
    .map(({ candidate }) => candidate);
}

/**
 * R-MEM-02: 1つの発動機会のMemory候補を、陣営 → 装備順 → 効果定義順に並べる。同じ効果が
 * 複数のイベントに一致した場合はそれぞれを残し、発行順に解決する（決定A6-3補足②）。
 */
export function aggregateMemoryCandidates(
  candidates: readonly TriggeredMemoryCandidate[],
): readonly TriggeredMemoryCandidate[] {
  if (!hasMultipleTriggers(candidates)) {
    return candidates;
  }
  return [...candidates].sort(
    (a, b) =>
      MEMORY_SIDE_ORDER.indexOf(a.side) - MEMORY_SIDE_ORDER.indexOf(b.side) ||
      a.memoryIndex - b.memoryIndex ||
      a.triggeredEffectIndex - b.triggeredEffectIndex ||
      a.triggerEvent.sequence - b.triggerEvent.sequence,
  );
}

function isEarlier(a: TriggeredPassiveCandidate, b: TriggeredPassiveCandidate): boolean {
  return a.triggerEvent.sequence < b.triggerEvent.sequence;
}

/** 1つのイベントの候補は検出の時点で並んでおり重複もないため、そのまま使える。 */
function hasMultipleTriggers(
  candidates: readonly { readonly triggerEvent: TriggeredPassiveCandidate["triggerEvent"] }[],
): boolean {
  const first = candidates[0];
  return (
    first !== undefined &&
    candidates.some((candidate) => candidate.triggerEvent !== first.triggerEvent)
  );
}
