import type { EncounterId } from "../catalog/definitions/catalog-ids.js";
import type { EncounterDefinition } from "../catalog/definitions/encounter-definition.js";
import type { BattleCatalogSnapshot } from "./battle-catalog.js";

/** Catalog全体の一覧。戦闘用のスナップショットに、固定編成（R-CEX-01）の一覧を加える。 */
export interface BattleCatalogDirectorySnapshot extends BattleCatalogSnapshot {
  readonly encounters: ReadonlyMap<EncounterId, EncounterDefinition>;
}

/**
 * Domain Port for whole-Catalog listing (`09_アプリケーション設計.md` の
 * `BattleCatalogDirectory`). Returns every Unit/Memory plus their Skill/
 * EffectAction closure, separate
 * from `BattleCatalog.loadSnapshot`'s requested-ID closure — an adapter may
 * implement both ports from the same validated, immutable Catalog index.
 */
export interface BattleCatalogDirectory {
  loadSnapshot(): BattleCatalogDirectorySnapshot;
}
