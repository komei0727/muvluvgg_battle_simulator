import type {
  EffectActionDefinitionId,
  EncounterId,
  MemoryDefinitionId,
  SkillDefinitionId,
  UnitDefinitionId,
} from "../catalog/definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../catalog/definitions/effect-action-definition.js";
import type { EncounterDefinition } from "../catalog/definitions/encounter-definition.js";
import type { MemoryDefinition } from "../catalog/definitions/memory-definition.js";
import type { SkillDefinition } from "../catalog/definitions/skill-definition.js";
import type { UnitDefinition } from "../catalog/definitions/unit-definition.js";

/**
 * Requested Units/Memories plus their transitive Skill/EffectAction
 * closure (`09_アプリケーション設計.md` の定義グラフ). Requested IDs absent
 * from the underlying Catalog are simply missing from `units`/`memories` —
 * callers detect gaps with `.has(id)` rather than the port throwing, so a
 * caller can report every unknown ID rather than just the first.
 */
export interface BattleCatalogSnapshot {
  readonly catalogRevision: string;
  readonly units: ReadonlyMap<UnitDefinitionId, UnitDefinition>;
  readonly skills: ReadonlyMap<SkillDefinitionId, SkillDefinition>;
  readonly effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>;
  readonly memories: ReadonlyMap<MemoryDefinitionId, MemoryDefinition>;
  /**
   * 同じCatalog全体の解析結果のうち、攻撃開始時のHP割合を読む効果のID。解析を経ない
   * スナップショットでは省略し、戦闘は記録が要るものとして扱う。
   */
  readonly attackStartEffectActionIds?: ReadonlySet<EffectActionDefinitionId>;
}

/**
 * Domain Port for Catalog access (`09_アプリケーション設計.md` の
 * `BattleCatalog`). A whole Battle only ever calls `loadSnapshot` once; the
 * adapter is expected to hold an already-validated, immutable Catalog in
 * memory so this never re-reads files per request (`11_インフラストラクチャ
 * 設計.md` 「リクエストごとのファイル再読み込みを不要にする」).
 */
export interface BattleCatalog {
  loadSnapshot(
    unitDefinitionIds: readonly UnitDefinitionId[],
    memoryDefinitionIds: readonly MemoryDefinitionId[],
  ): BattleCatalogSnapshot;
}

/**
 * 複合戦術演習の固定編成（R-CEX-01）を引くPort。固定編成を使うのは1モードだけなので、
 * 他のモードの`BattleCatalog`へは要求しない。見つからないIDは`loadSnapshot`と同じく
 * 例外にせず、呼び出し側が他の未解決の参照とまとめて報告できるようにする。
 */
export interface EncounterCatalog {
  findEncounter(encounterId: EncounterId): EncounterDefinition | undefined;
}
