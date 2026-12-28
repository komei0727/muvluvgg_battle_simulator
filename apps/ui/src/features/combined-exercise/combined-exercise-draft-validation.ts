// docs/ui-design/03_API・データ連携設計.md §5.3・§6（複合戦術演習の送信前検証、UI-AC-084）。
import type { CombinedExerciseDraft } from "./combined-exercise-draft.js";
import { findEncounter } from "./encounter-options.js";
import { validateExerciseExecution } from "../exercise/exercise-draft-validation.js";
import {
  MULTI_FORMATION_VALIDATION_RULES,
  relocateFormationViolations,
  validateDuplicatesInFormation,
} from "../total-war/side-formation-validation.js";
import { FORMATION_INDICES } from "../total-war/total-war-draft.js";
import { validateDraftWithRules } from "../formation/draft-validation.js";
import { MAX_COMBINED_EXERCISE_RUN_COUNT } from "../formation/types.js";
import type { UiViolation } from "../../entities/violation.js";
import type { BattleSimulationCatalogResponse } from "../../shared/api/api-contract.js";

/** 固定編成の違反のpath。サーバーの`DEFINITION_NOT_FOUND`も同じpathで返り、選択欄へ出す。 */
export const ENCOUNTER_VIOLATION_PATH = "/encounterId";

function validateEncounter(
  encounterId: string | undefined,
  catalog: BattleSimulationCatalogResponse,
): readonly UiViolation[] {
  if (findEncounter(catalog, encounterId) !== undefined) {
    return [];
  }
  const available = (catalog.combinedExerciseEncounters ?? []).length > 0;
  return [
    {
      path: ENCOUNTER_VIOLATION_PATH,
      ...(!available
        ? { code: "NO_ENCOUNTER_AVAILABLE", message: "利用できる固定編成がありません。" }
        : encounterId === undefined
          ? { code: "ENCOUNTER_NOT_SELECTED", message: "固定編成を選択してください。" }
          : {
              code: "UNKNOWN_ENCOUNTER",
              message: "選択した固定編成は一覧にありません。選び直してください。",
            }),
      severity: "error",
    },
  ];
}

/**
 * 呼び出し側は、味方の各組へ`withPlayerEnhancement`で手持ちデータを、固定編成へ一覧の既定を
 * 重ねてから渡す。敵の側の違反（0体など）は、固定編成のIDだけを送るモードには当たらない。
 */
export function validateCombinedExerciseDraft(
  draft: CombinedExerciseDraft,
  catalog: BattleSimulationCatalogResponse,
): readonly UiViolation[] {
  return [
    ...validateEncounter(draft.encounterId, catalog),
    ...FORMATION_INDICES.slice(0, draft.formationCount).flatMap((index) => {
      const formation = draft.formations[index];
      return [
        ...relocateFormationViolations(
          validateDraftWithRules(formation, catalog, MULTI_FORMATION_VALIDATION_RULES),
          index,
          (side) => side === "ally",
        ),
        ...validateDuplicatesInFormation(formation, "ally", index),
      ];
    }),
    ...validateExerciseExecution(draft.execution, MAX_COMBINED_EXERCISE_RUN_COUNT),
  ];
}
