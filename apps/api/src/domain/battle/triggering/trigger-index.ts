import type { SkillDefinitionId, UnitDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import { eventTypesMatchedTo } from "../../catalog/definitions/catalog-event-types.js";
import type { MemoryDefinition } from "../../catalog/definitions/memory-definition.js";
import type { RuntimeCounterUpdateDefinition } from "../../catalog/definitions/runtime-counter-update-definition.js";
import type { SkillDefinition } from "../../catalog/definitions/skill-definition.js";
import type { UnitDefinition } from "../../catalog/definitions/unit-definition.js";
import { DomainValidationError } from "../../shared/errors.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { Side } from "../../shared/side.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { MemoryCandidate } from "./memory-candidate.js";

/** 照合対象のPS1つ。発動可否や盤面の値は持たず、照合のたびに最新の盤面から判定する。 */
export interface PassiveTriggerEntry {
  readonly ownerUnitId: BattleUnitId;
  readonly skillDefinition: SkillDefinition;
  /** 所有者の`passiveSkillDefinitionIds`内の位置（R-PS-08の比較キー）。 */
  readonly definitionIndex: number;
}

/** 照合対象の`SKILL_RUNTIME`スコープのカウンター更新1件（決定B18）。 */
export interface SkillCounterUpdateEntry {
  readonly ownerUnitId: BattleUnitId;
  readonly skillDefinitionId: SkillDefinitionId;
  /** 定義オブジェクト自身を識別子として使う。同じcounterへの複数`counterUpdates`定義でも、配列上の別エントリとして区別できる。 */
  readonly update: RuntimeCounterUpdateDefinition;
}

/**
 * 1陣営の出撃中の編成について、発生したイベントの種別から照合対象の定義を引く索引
 * （決定B17・B18）。返すのは照合の候補であり、種別・分類・条件の判定は照合側が行う。
 * そのため、種別を絞らずに全件を返す実装へ差し替えても結果は変わらない。
 */
export interface SideTriggerIndex {
  /** ユニット順・PS定義順。同じPSは種別ごとに1回だけ現れる（決定B64）。 */
  passives(eventType: string): readonly PassiveTriggerEntry[];
  /** 装備順・効果定義順（R-MEM-02）。候補と同じ単位で1効果ずつ並ぶ（決定B65）。 */
  memoryEffects(eventType: string): readonly MemoryCandidate[];
  /** ユニット順・PS定義順・更新定義順（決定B13補足①）。 */
  counterUpdates(eventType: string): readonly SkillCounterUpdateEntry[];
}

/** 陣営別の索引。結合した一覧は持たず、{@link SIDE_LOOKUP_ORDER}の順に引く（決定B68）。 */
export type TriggerIndexes = Readonly<Record<Side, SideTriggerIndex>>;

/**
 * 陣営別の索引を引く順。R-MEM-02はメモリー候補の順にPSのような速度・配置の比較を
 * 持ち込まないため、両陣営のメモリーの順序はAPIリクエストの並び（`allyFormation` →
 * `enemyFormation`、`10_API設計.md`）と同じこの順で決まる。
 */
export const SIDE_LOOKUP_ORDER: readonly Side[] = ["ALLY", "ENEMY"];

export interface TriggerIndexSource {
  readonly side: Side;
  /** 出撃中の編成のユニット。控えと全滅した編成は含めない。 */
  readonly units: readonly BattleUnit[];
  readonly unitDefinitions: ReadonlyMap<UnitDefinitionId, UnitDefinition>;
  readonly skillDefinitions: ReadonlyMap<SkillDefinitionId, SkillDefinition>;
  /** 出撃中の編成のメモリー（API指定順）。 */
  readonly memories: readonly MemoryDefinition[];
}

export type TriggerIndexBuilder = (source: TriggerIndexSource) => SideTriggerIndex;

/** 種別で絞り込む前の全照合対象。索引と同じ順に並ぶ。 */
export interface TriggerEntries {
  readonly passives: readonly PassiveTriggerEntry[];
  readonly memoryEffects: readonly MemoryCandidate[];
  readonly counterUpdates: readonly SkillCounterUpdateEntry[];
}

export function collectTriggerEntries(source: TriggerIndexSource): TriggerEntries {
  const { side, units, unitDefinitions, skillDefinitions, memories } = source;
  const passives: PassiveTriggerEntry[] = [];
  const counterUpdates: SkillCounterUpdateEntry[] = [];
  for (const { battleUnitId: ownerUnitId, unitDefinitionId } of units) {
    const unitDefinition = unitDefinitions.get(unitDefinitionId);
    if (unitDefinition === undefined) {
      throw new DomainValidationError(
        "unitDefinitions",
        `no UnitDefinition found for unitDefinitionId "${unitDefinitionId}" (battleUnitId "${ownerUnitId}")`,
      );
    }
    unitDefinition.passiveSkillDefinitionIds.forEach((skillDefinitionId, definitionIndex) => {
      const skillDefinition = skillDefinitions.get(skillDefinitionId);
      if (skillDefinition === undefined) {
        throw new DomainValidationError(
          "skillDefinitions",
          `no SkillDefinition found for skillDefinitionId "${skillDefinitionId}"`,
        );
      }
      passives.push({ ownerUnitId, skillDefinition, definitionIndex });
      for (const update of skillDefinition.counterUpdates) {
        // Catalogの読込が拒否するスコープだが、Catalogを経由しない定義でも未対応のまま進めない。
        if (update.scope !== "SKILL_RUNTIME") {
          throw new DomainValidationError(
            "counterUpdates.scope",
            `scope "${update.scope}" is not supported on a SkillDefinition (only SKILL_RUNTIME is)`,
          );
        }
        counterUpdates.push({ ownerUnitId, skillDefinitionId, update });
      }
    });
  }
  const memoryEffects = memories.flatMap(({ memoryDefinitionId, triggeredEffects }, memoryIndex) =>
    triggeredEffects.map((triggeredEffect, triggeredEffectIndex) => ({
      side,
      memoryDefinitionId,
      memoryIndex,
      triggeredEffectIndex,
      triggeredEffect,
    })),
  );
  return { passives, memoryEffects, counterUpdates };
}

export const createTriggerIndex: TriggerIndexBuilder = (source) => {
  const { passives, memoryEffects, counterUpdates } = collectTriggerEntries(source);
  const passivesByType = groupByMatchedEventType(passives, "UNIT", ({ skillDefinition }) =>
    skillDefinition.triggers.map(({ eventType }) => eventType),
  );
  const memoryEffectsByType = groupByMatchedEventType(
    memoryEffects,
    "MEMORY",
    ({ triggeredEffect }) => [triggeredEffect.trigger.eventType],
  );
  const counterUpdatesByType = groupByMatchedEventType(counterUpdates, "UNIT", ({ update }) => [
    update.trigger.eventType,
  ]);
  return {
    passives: (eventType) => passivesByType.get(eventType) ?? NONE,
    memoryEffects: (eventType) => memoryEffectsByType.get(eventType) ?? NONE,
    counterUpdates: (eventType) => counterUpdatesByType.get(eventType) ?? NONE,
  };
};

const NONE: readonly never[] = [];

/** 出撃中の編成が無い陣営の索引（決定B67）。 */
export const EMPTY_TRIGGER_INDEX: SideTriggerIndex = {
  passives: () => NONE,
  memoryEffects: () => NONE,
  counterUpdates: () => NONE,
};

/**
 * 宣言した契機に照合され得る、実際に発生するイベントの種別ごとに並べる。ブレイクの撃破への
 * 読み替え（R-TEX-03 #2）と出撃の戦闘開始への読み替え（R-TWR-05 #2）は、索引を引く時ではなく
 * ここで解く。引く時に2種別の一覧を合わせると、PSの重複の除去と並べ直しが毎回要る。
 */
function groupByMatchedEventType<Entry>(
  entries: readonly Entry[],
  owner: Parameters<typeof eventTypesMatchedTo>[1],
  declaredEventTypes: (entry: Entry) => readonly string[],
): ReadonlyMap<string, readonly Entry[]> {
  const byType = new Map<string, Entry[]>();
  for (const entry of entries) {
    const matched = new Set(
      declaredEventTypes(entry).flatMap((declared) => eventTypesMatchedTo(declared, owner)),
    );
    for (const eventType of matched) {
      const listed = byType.get(eventType);
      if (listed === undefined) {
        byType.set(eventType, [entry]);
      } else {
        listed.push(entry);
      }
    }
  }
  return byType;
}
