// docs/ui-design/04_コンポーネント・状態管理設計.md §4「保存した編成」の呼び出し時のCatalog照合。
//
// storageにもCatalog取得にも触れない純関数（UI-CMP-050）。reducerはCatalogを読まないため
// （`sideFormationLoaded`）、消えた定義を除く処理と件数の算出は呼び出し側がここで済ませる。
import type { SavedFormationContent, SavedFormationSlot } from "./saved-formation-codec.js";

/** 照合に使うCatalogの部分。Catalog応答そのものを渡せる。 */
export interface SavedFormationLoadCatalog {
  readonly units: readonly { readonly unitDefinitionId: string }[];
  readonly memories: readonly { readonly memoryDefinitionId: string }[];
}

export interface PreparedSavedFormationLoad {
  /** 常に6枠。`sideFormationLoaded`の`slots`へそのまま渡せる。 */
  readonly slots: readonly SavedFormationSlot[];
  /** 常に6枠。空枠は`undefined`（draftの表現）。 */
  readonly memoryDefinitionIds: readonly (string | undefined)[];
  /** Catalogに無く空にしたユニットの枠数。 */
  readonly removedUnitCount: number;
  /** Catalogに無く空にしたメモリーの枠数。 */
  readonly removedMemoryCount: number;
}

export function prepareSavedFormationLoad(
  content: SavedFormationContent,
  catalog: SavedFormationLoadCatalog,
): PreparedSavedFormationLoad {
  const unitIds = new Set(catalog.units.map((unit) => unit.unitDefinitionId));
  const memoryIds = new Set(catalog.memories.map((memory) => memory.memoryDefinitionId));
  let removedUnitCount = 0;
  let removedMemoryCount = 0;
  const slots = content.slots.map(({ row, column, unitDefinitionId }) => {
    if (unitDefinitionId === undefined) {
      return { row, column };
    }
    if (!unitIds.has(unitDefinitionId)) {
      removedUnitCount += 1;
      return { row, column };
    }
    return { row, column, unitDefinitionId };
  });
  const memoryDefinitionIds = content.memoryDefinitionIds.map((id) => {
    if (id === null) {
      return undefined;
    }
    if (!memoryIds.has(id)) {
      removedMemoryCount += 1;
      return undefined;
    }
    return id;
  });
  return { slots, memoryDefinitionIds, removedUnitCount, removedMemoryCount };
}
