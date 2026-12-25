// docs/ui-design/03_API・データ連携設計.md §3.4（複合戦術演習の入力モデル、UI-ADR-017）。
//
// 味方は総力戦と同じ3組の形で持ち、敵は固定編成のIDだけを持つ。固定編成の中身
// （ユニット・配置・ボス）は写さず一覧APIの応答から引く（UI-CMP-060）。写しを持つと、
// Catalogの更新後に古い敵を表示したまま新しい敵と戦うことになるため。
import type { FormationCount, TotalWarFormations } from "../total-war/total-war-draft.js";
import { createInitialDraft, createInitialExerciseExecution } from "../formation/types.js";
import type { ExerciseExecutionInput } from "../../entities/battle-draft.js";

export interface CombinedExerciseDraft {
  /**
   * 利用者が選んだ固定編成。未選択は`undefined`のまま保存し、画面は一覧の既定
   * （`selectDefaultEncounterId`）で補う。自動で決まった既定を選択として保存すると、
   * 開催が入れ替わった後も前回の固定編成のまま開いてしまう。
   */
  readonly encounterId: string | undefined;
  /** 常に3組で、味方の側だけを使う。敵の側は初期値のまま触れない。 */
  readonly formations: TotalWarFormations;
  readonly formationCount: FormationCount;
  readonly execution: ExerciseExecutionInput;
}

export function createInitialCombinedExerciseDraft(): CombinedExerciseDraft {
  return {
    encounterId: undefined,
    formations: [createInitialDraft(), createInitialDraft(), createInitialDraft()],
    formationCount: 1,
    execution: createInitialExerciseExecution(),
  };
}
