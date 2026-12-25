// docs/ui-design/04_コンポーネント・状態管理設計.md §4「永続化」の複合戦術演習の項と
// 01_UI要求・画面設計.md §5.12「保存とリセット」の写像。
//
// 3組は総力戦と同じ形で直列化し、同じ読み手で読む。固定編成の中身と表示中の編成は保存しない。
import type { CombinedExerciseDraft } from "./combined-exercise-draft.js";
import { isFormationCount } from "../total-war/total-war-draft.js";
import type { TotalWarFormations } from "../total-war/total-war-draft.js";
import { parseStoredFormations } from "../total-war/total-war-persistence.js";
import {
  PERSISTENCE_SCHEMA_VERSION,
  parseStoredExerciseExecution,
} from "../formation/persistence.js";
import { createInitialDraft } from "../formation/types.js";
import { isRecord } from "../../lib/unknown-narrowing.js";
import type { BattleDraft } from "../../entities/battle-draft.js";

/** 他モードと互いに現れないよう、モードごとに別キーへ分ける（01_UI要求・画面設計.md §5.9）。 */
export const COMBINED_EXERCISE_DRAFT_STORAGE_KEY = "mlgg:last-draft:combined-exercise";

/** `catalogRevision`は診断用で、復元条件にはしない。 */
export function toStoredCombinedExerciseDraft(
  draft: CombinedExerciseDraft,
  catalogRevision?: string,
): unknown {
  return {
    schemaVersion: PERSISTENCE_SCHEMA_VERSION,
    ...(catalogRevision === undefined ? {} : { catalogRevision }),
    ...(draft.encounterId === undefined ? {} : { encounterId: draft.encounterId }),
    formations: draft.formations,
    formationCount: draft.formationCount,
    execution: draft.execution,
  };
}

/** このモードのdraftは敵の編成を持たない。保存データに敵が居ても読み込まない。 */
function withoutEnemy(draft: BattleDraft): BattleDraft {
  const { enemySlots, enemyMemoryDefinitionIds, enemyEnhancement } = createInitialDraft();
  return { ...draft, enemySlots, enemyMemoryDefinitionIds, enemyEnhancement };
}

/**
 * 1項目でも契約から外れれば保存データ全体を破棄する（`undefined`を返す）。`encounterId`が
 * 一覧に無いことはここでは分からず、破棄の理由にもしない（一覧の既定へ選び直す）。
 */
export function parseStoredCombinedExerciseDraft(
  value: unknown,
): CombinedExerciseDraft | undefined {
  if (!isRecord(value) || value["schemaVersion"] !== PERSISTENCE_SCHEMA_VERSION) {
    return undefined;
  }
  const encounterId = value["encounterId"];
  const formations = parseStoredFormations(value["formations"]);
  const formationCount = value["formationCount"];
  const execution = parseStoredExerciseExecution(value["execution"]);
  if (
    (encounterId !== undefined && typeof encounterId !== "string") ||
    formations === undefined ||
    !isFormationCount(formationCount) ||
    execution === undefined
  ) {
    return undefined;
  }
  const [first, second, third] = formations;
  return {
    encounterId,
    formations: [
      withoutEnemy(first),
      withoutEnemy(second),
      withoutEnemy(third),
    ] satisfies TotalWarFormations,
    formationCount,
    execution,
  };
}
