import {
  collectTriggerEntries,
  type SideTriggerIndex,
  type TriggerIndexBuilder,
  type TriggerIndexSource,
} from "../../domain/battle/triggering/trigger-index.js";

/**
 * 種別で絞り込まず、出撃中の編成の全件を照合へ渡す。種別・条件の判定は照合側が行うため、
 * 結果は既定の索引と一致する。索引だけを切り戻して差分の原因を切り分けるときにも使う。
 */
export const scanAllTriggers: TriggerIndexBuilder = (source) => {
  const { passives, memoryEffects, counterUpdates } = collectTriggerEntries(source);
  return {
    passives: () => passives,
    memoryEffects: () => memoryEffects,
    counterUpdates: () => counterUpdates,
  };
};

export type TriggerIndexKind = keyof SideTriggerIndex;

/** 索引を1回引いた記録。`build`は何番目に作った索引か（0始まり）。 */
export interface TriggerIndexLookup {
  readonly build: number;
  readonly kind: TriggerIndexKind;
  readonly eventType: string;
  /** 照合側へ渡した件数。 */
  readonly listed: number;
}

export interface TriggerIndexUsage {
  /** 作った索引の材料。作った順。 */
  readonly sources: TriggerIndexSource[];
  readonly lookups: TriggerIndexLookup[];
}

/** `build`で作る索引の構築と検索を`usage`へ記録する。記録の分だけ遅くなるため時間は測らない。 */
export function recordingTriggerIndex(
  build: TriggerIndexBuilder,
  usage: TriggerIndexUsage,
): TriggerIndexBuilder {
  return (source) => {
    const index = build(source);
    const number = usage.sources.push(source) - 1;
    const recorded =
      <Kind extends TriggerIndexKind>(kind: Kind) =>
      (eventType: string) => {
        const entries = index[kind](eventType);
        usage.lookups.push({ build: number, kind, eventType, listed: entries.length });
        return entries as ReturnType<SideTriggerIndex[Kind]>;
      };
    return {
      passives: recorded("passives"),
      memoryEffects: recorded("memoryEffects"),
      counterUpdates: recorded("counterUpdates"),
    };
  };
}
