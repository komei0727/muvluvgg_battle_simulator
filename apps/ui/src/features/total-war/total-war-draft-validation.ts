// docs/ui-design/03_API・データ連携設計.md §6（総力戦の送信前検証、UI-AC-057）と
// 01_UI要求・画面設計.md §5.10「編成内の重複と再登場」。
import {
  MULTI_FORMATION_VALIDATION_RULES,
  relocateFormationViolations,
  validateDuplicatesInFormation,
} from "./side-formation-validation.js";
import { FORMATION_INDICES, usedFormationIndices } from "./total-war-draft.js";
import type { TotalWarDraft } from "./total-war-draft.js";
import { validateDraftWithRules } from "../formation/draft-validation.js";
import type { Side } from "../../entities/battle-draft.js";
import type { UiViolation } from "../../entities/violation.js";
import type { BattleSimulationCatalogResponse } from "../../shared/api/api-contract.js";

const SIDES: readonly Side[] = ["ally", "enemy"];

/**
 * 呼び出し側は味方の各組へ`withPlayerEnhancement`で手持ちデータを重ねてから渡す
 * （04_コンポーネント・状態管理設計.md §4）。編成数（1〜3）は検証しない——追加・削除の
 * 操作が範囲外を作れない構造にしている。
 */
export function validateTotalWarDraft(
  draft: TotalWarDraft,
  catalog: BattleSimulationCatalogResponse,
): readonly UiViolation[] {
  return FORMATION_INDICES.flatMap((index) => {
    const formation = draft.formations[index];
    const usesSide = (side: Side) => usedFormationIndices(draft, side).includes(index);
    return [
      ...relocateFormationViolations(
        validateDraftWithRules(formation, catalog, MULTI_FORMATION_VALIDATION_RULES),
        index,
        usesSide,
      ),
      ...SIDES.filter(usesSide).flatMap((side) =>
        validateDuplicatesInFormation(formation, side, index),
      ),
    ];
  });
}
