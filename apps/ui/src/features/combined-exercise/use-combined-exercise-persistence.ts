// docs/ui-design/04_コンポーネント・状態管理設計.md §4「永続化」の複合戦術演習の項。
import { useEffect, useRef } from "react";
import type { CombinedExerciseDraft } from "./combined-exercise-draft.js";
import {
  COMBINED_EXERCISE_DRAFT_STORAGE_KEY,
  parseStoredCombinedExerciseDraft,
  toStoredCombinedExerciseDraft,
} from "./combined-exercise-persistence.js";
import { createInitialCombinedExerciseState } from "./combined-exercise-reducer.js";
import type { CombinedExerciseAction, CombinedExerciseState } from "./combined-exercise-reducer.js";
import { findEncounter } from "./encounter-options.js";
import { unknownSlotKeysByFormation } from "../total-war/use-total-war-persistence.js";
import type { CatalogLoadState } from "../catalog-selection/catalog-loader.js";
import { readJsonItem, writeJsonItem } from "../../lib/storage.js";
import type { UiViolation } from "../../entities/violation.js";

/** `useReducer`のlazy initializer。表示中の編成は保存しないため編成1から開く。 */
export function createPersistedCombinedExerciseState(): CombinedExerciseState {
  return createInitialCombinedExerciseState(
    parseStoredCombinedExerciseDraft(readJsonItem(COMBINED_EXERCISE_DRAFT_STORAGE_KEY)),
  );
}

export interface UseCombinedExercisePersistenceInput {
  /** 一覧の既定を重ねる前のdraft。自動で決まった固定編成を選択として保存しない。 */
  readonly draft: CombinedExerciseDraft;
  readonly catalog: CatalogLoadState;
  /** 送信前検証の結果（`formationIndex`付き）。孤児IDの特定に使う。 */
  readonly violations: readonly UiViolation[];
  readonly dispatch: (action: CombinedExerciseAction) => void;
}

/**
 * draftを`mlgg:last-draft:combined-exercise`へ同期し、mount後の最初のCatalog readyで
 * 1回だけ、Catalogから消えた定義の枠と固定編成の選択を外す。以後の再読込では黙って
 * 変えず、送信前検証の違反として出す（他モードと同じ規約）。
 */
export function useCombinedExercisePersistence({
  draft,
  catalog,
  violations,
  dispatch,
}: UseCombinedExercisePersistenceInput): void {
  const catalogRevision = catalog.status === "ready" ? catalog.response.catalogRevision : undefined;

  useEffect(() => {
    writeJsonItem(
      COMBINED_EXERCISE_DRAFT_STORAGE_KEY,
      toStoredCombinedExerciseDraft(draft, catalogRevision),
    );
  }, [draft, catalogRevision]);

  const prunedRef = useRef(false);
  useEffect(() => {
    if (prunedRef.current || catalog.status !== "ready") {
      return;
    }
    prunedRef.current = true;
    if (
      draft.encounterId !== undefined &&
      findEncounter(catalog.response, draft.encounterId) === undefined
    ) {
      dispatch({ type: "encounterSelected", encounterId: undefined });
    }
    const slotKeys = unknownSlotKeysByFormation(violations);
    if (slotKeys !== undefined) {
      dispatch({ type: "unknownDefinitionsClearedByFormation", slotKeys });
    }
  }, [catalog, draft.encounterId, violations, dispatch]);
}
