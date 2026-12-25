// docs/ui-design/04_コンポーネント・状態管理設計.md §4「複合戦術演習の編成draft」・§5。
//
// 味方の3組への振り分けは総力戦と同じ純関数（`side-formations.ts`）を使う。
import { createInitialCombinedExerciseDraft } from "./combined-exercise-draft.js";
import type { CombinedExerciseDraft } from "./combined-exercise-draft.js";
import {
  activateSideFormation,
  addSideFormation,
  clearUnknownDefinitions,
  delegateToSide,
  removeSideFormation,
  sideOfFormationAction,
} from "../total-war/side-formations.js";
import type { SideFormations } from "../total-war/side-formations.js";
import type { FormationIndex } from "../total-war/total-war-draft.js";
import type { FormationAction } from "../formation/formation-reducer.js";
import type { ExerciseExecutionInput } from "../../entities/battle-draft.js";

export interface CombinedExerciseState {
  readonly draft: CombinedExerciseDraft;
  /** 表示中の味方の編成。見え方なので保存しない（復元時は0）。 */
  readonly activeFormation: FormationIndex;
}

export type CombinedExerciseAction =
  // 味方の操作だけを振り分けて委譲する。敵へ向いた操作と、`turnLimitChanged`・
  // `logLevelChanged`・`unknownDefinitionsCleared`は無視する。
  | FormationAction
  | { readonly type: "formationAdded" }
  // 表示中の編成を削除する。
  | { readonly type: "formationRemoved" }
  | { readonly type: "formationActivated"; readonly index: FormationIndex }
  // `undefined`は「選んでいない」へ戻し、一覧の既定に任せる。
  | { readonly type: "encounterSelected"; readonly encounterId: string | undefined }
  | {
      readonly type: "unknownDefinitionsClearedByFormation";
      readonly slotKeys: Readonly<Record<FormationIndex, readonly string[]>>;
    };

export function createInitialCombinedExerciseState(
  draft?: CombinedExerciseDraft,
): CombinedExerciseState {
  return { draft: draft ?? createInitialCombinedExerciseDraft(), activeFormation: 0 };
}

function updateAlly(
  state: CombinedExerciseState,
  update: (current: SideFormations) => SideFormations,
): CombinedExerciseState {
  const current: SideFormations = {
    formations: state.draft.formations,
    count: state.draft.formationCount,
    active: state.activeFormation,
  };
  const next = update(current);
  if (next === current) {
    return state;
  }
  return {
    draft:
      next.formations === current.formations && next.count === current.count
        ? state.draft
        : { ...state.draft, formations: next.formations, formationCount: next.count },
    activeFormation: next.active,
  };
}

function withExecution(
  state: CombinedExerciseState,
  patch: Partial<ExerciseExecutionInput>,
): CombinedExerciseState {
  return {
    ...state,
    draft: { ...state.draft, execution: { ...state.draft.execution, ...patch } },
  };
}

export function combinedExerciseReducer(
  state: CombinedExerciseState,
  action: CombinedExerciseAction,
): CombinedExerciseState {
  switch (action.type) {
    case "formationAdded":
      return updateAlly(state, (current) => addSideFormation(current, "ally"));
    case "formationRemoved":
      return updateAlly(state, (current) => removeSideFormation(current, "ally"));
    case "formationActivated":
      return updateAlly(state, (current) => activateSideFormation(current, action.index));
    case "encounterSelected":
      return { ...state, draft: { ...state.draft, encounterId: action.encounterId } };
    case "exerciseExecutionModeChanged":
      return withExecution(state, { mode: action.value });
    case "exerciseRunCountChanged":
      return withExecution(state, { runCount: action.value });
    case "exerciseSeedChanged":
      return withExecution(state, { seed: action.value });
    case "unknownDefinitionsClearedByFormation":
      return {
        ...state,
        draft: {
          ...state.draft,
          formations: clearUnknownDefinitions(state.draft.formations, action.slotKeys),
        },
      };
    // 味方と実行指定を初期値へ戻す。どの敵と戦うかは編成ではないため残す。
    case "draftReset":
      return createInitialCombinedExerciseState({
        ...createInitialCombinedExerciseDraft(),
        encounterId: state.draft.encounterId,
      });
    default:
      return sideOfFormationAction(action) === "ally"
        ? updateAlly(state, (current) => delegateToSide(current, action))
        : state;
  }
}
