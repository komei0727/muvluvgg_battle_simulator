import { eventTypesMatchedTo } from "../../domain/catalog/definitions/catalog-event-types.js";
import {
  createTriggerIndex,
  type SideTriggerIndex,
  type TriggerIndexBuilder,
} from "../../domain/battle/triggering/trigger-index.js";
import type { BattleCatalog } from "../../domain/ports/battle-catalog.js";
import {
  prepareWorkload,
  summarizeTimings,
  type PerformanceWorkload,
  type TimingSummary,
} from "./battle-performance.js";
import {
  recordingTriggerIndex,
  scanAllTriggers,
  type TriggerIndexKind,
  type TriggerIndexUsage,
} from "./trigger-index-variants.js";

export const TRIGGER_INDEX_VARIANTS = { INDEX: createTriggerIndex, SCAN: scanAllTriggers } as const;
export type TriggerIndexVariant = keyof typeof TRIGGER_INDEX_VARIANTS;

const KINDS: readonly TriggerIndexKind[] = ["passives", "memoryEffects", "counterUpdates"];

export interface TriggerIndexCost {
  /** 索引を作った回数と、材料になったユニット・メモリーの数。 */
  readonly builds: number;
  readonly indexedUnits: number;
  readonly indexedMemories: number;
  /** 種類ごとの、索引を引いた回数と照合側へ渡した件数。 */
  readonly lookups: Readonly<Record<TriggerIndexKind, { count: number; listed: number }>>;
  /** 負荷1周ぶんの索引を作り直す時間。 */
  readonly buildTime: TimingSummary;
  /** 負荷1周ぶんの検索を再現し、渡された全件の契機の種別を確かめる時間。条件式の評価は含まない。 */
  readonly lookupTime: TimingSummary;
}

/** 負荷を1周し、索引の構築と検索の件数を記録する。時間の計測とは別に実行する。 */
export function recordTriggerIndexUsage(
  catalog: BattleCatalog,
  workload: PerformanceWorkload,
  build: TriggerIndexBuilder,
): TriggerIndexUsage {
  const usage: TriggerIndexUsage = { sources: [], lookups: [] };
  const triggerIndexBuilder = recordingTriggerIndex(build, usage);
  prepareWorkload(catalog, workload, "SUMMARY", { triggerIndexBuilder }).sweep.forEach((run) =>
    run(),
  );
  return usage;
}

/** 渡された一覧のうち、実際に種別が合う件数。全走査ではこの確認が不一致の件数だけ余計に走る。 */
function countMatchingType(index: SideTriggerIndex, kind: TriggerIndexKind, type: string): number {
  const matches = (declared: string, owner: "UNIT" | "MEMORY") =>
    declared === type || eventTypesMatchedTo(declared, owner).includes(type);
  let count = 0;
  switch (kind) {
    case "passives":
      for (const { skillDefinition } of index.passives(type)) {
        count += skillDefinition.triggers.some((t) => matches(t.eventType, "UNIT")) ? 1 : 0;
      }
      return count;
    case "memoryEffects":
      for (const { triggeredEffect } of index.memoryEffects(type)) {
        count += matches(triggeredEffect.trigger.eventType, "MEMORY") ? 1 : 0;
      }
      return count;
    case "counterUpdates":
      for (const { update } of index.counterUpdates(type)) {
        count += matches(update.trigger.eventType, "UNIT") ? 1 : 0;
      }
      return count;
  }
}

export function measureTriggerIndexCost(
  catalog: BattleCatalog,
  workload: PerformanceWorkload,
  variant: TriggerIndexVariant,
  rounds: number,
  now: () => number = () => performance.now(),
): TriggerIndexCost & { readonly matchingType: number } {
  const build = TRIGGER_INDEX_VARIANTS[variant];
  const { sources, lookups } = recordTriggerIndexUsage(catalog, workload, build);
  const buildSamples: number[] = [];
  const lookupSamples: number[] = [];
  let matchingType = 0;
  // 最初の1周はウォームアップとして捨てる。
  for (let round = 0; round <= rounds; round++) {
    const buildStart = now();
    const indexes = sources.map(build);
    const lookupStart = now();
    matchingType = 0;
    for (const { build: number, kind, eventType } of lookups) {
      matchingType += countMatchingType(indexes[number]!, kind, eventType);
    }
    const end = now();
    if (round > 0) {
      buildSamples.push(lookupStart - buildStart);
      lookupSamples.push(end - lookupStart);
    }
  }
  const totals = (kind: TriggerIndexKind) => {
    const ofKind = lookups.filter((lookup) => lookup.kind === kind);
    return { count: ofKind.length, listed: ofKind.reduce((sum, { listed }) => sum + listed, 0) };
  };
  return {
    builds: sources.length,
    indexedUnits: sources.reduce((sum, { units }) => sum + units.length, 0),
    indexedMemories: sources.reduce((sum, { memories }) => sum + memories.length, 0),
    lookups: Object.fromEntries(
      KINDS.map((kind) => [kind, totals(kind)]),
    ) as TriggerIndexCost["lookups"],
    matchingType,
    buildTime: summarizeTimings(buildSamples),
    lookupTime: summarizeTimings(lookupSamples),
  };
}
