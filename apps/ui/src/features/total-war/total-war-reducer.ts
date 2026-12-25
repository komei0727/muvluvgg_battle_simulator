// docs/ui-design/04_コンポーネント・状態管理設計.md §4「総力戦の編成draft」・§5「総力戦の操作」。
//
// 3組の`BattleDraft`を包み、操作を該当する組へ振り分けて処理そのものは既存の
// `formationReducer`へ任せる。組の中身の規則（上限5体・移動・強化入力の編集）を
// ここで二重に持たないため。
import {
  activateSideFormation,
  addSideFormation,
  clearUnknownDefinitions,
  delegateToSide,
  removeSideFormation,
  sideOfFormationAction,
} from "./side-formations.js";
import type { SideFormations } from "./side-formations.js";
import { createInitialTotalWarDraft } from "./total-war-draft.js";
import type { FormationIndex, TotalWarDraft } from "./total-war-draft.js";
import type { FormationAction } from "../formation/formation-reducer.js";
import type { Side } from "../../entities/battle-draft.js";

export interface TotalWarState {
  readonly draft: TotalWarDraft;
  /** 陣営ごとに表示中の編成。見え方なので保存しない（復元時は0）。 */
  readonly activeFormation: { readonly ally: FormationIndex; readonly enemy: FormationIndex };
}

export type TotalWarAction =
  // 振り分けて委譲する。`turnLimitChanged`・`exercise*`・`unknownDefinitionsCleared`は無視する。
  | FormationAction
  | { readonly type: "formationAdded"; readonly side: Side }
  // 表示中の編成を削除する。
  | { readonly type: "formationRemoved"; readonly side: Side }
  | { readonly type: "formationActivated"; readonly side: Side; readonly index: FormationIndex }
  | {
      readonly type: "unknownDefinitionsClearedByFormation";
      readonly slotKeys: Readonly<Record<FormationIndex, readonly string[]>>;
    };

/** `draft`は`mlgg:last-draft:total-war`から復元した値（`total-war-persistence.ts`）。 */
export function createInitialTotalWarState(draft?: TotalWarDraft): TotalWarState {
  return { draft: draft ?? createInitialTotalWarDraft(), activeFormation: { ally: 0, enemy: 0 } };
}

/** 1陣営ぶんの操作を当てる。操作が何も変えなければ同一参照のstateを返す。 */
function updateSide(
  state: TotalWarState,
  side: Side,
  update: (current: SideFormations) => SideFormations,
): TotalWarState {
  const current: SideFormations = {
    formations: state.draft.formations,
    count: state.draft.formationCounts[side],
    active: state.activeFormation[side],
  };
  const next = update(current);
  if (next === current) {
    return state;
  }
  return {
    draft:
      next.formations === current.formations && next.count === current.count
        ? state.draft
        : {
            ...state.draft,
            formations: next.formations,
            formationCounts:
              next.count === current.count
                ? state.draft.formationCounts
                : { ...state.draft.formationCounts, [side]: next.count },
          },
    activeFormation:
      next.active === current.active
        ? state.activeFormation
        : { ...state.activeFormation, [side]: next.active },
  };
}

export function totalWarReducer(state: TotalWarState, action: TotalWarAction): TotalWarState {
  switch (action.type) {
    case "formationAdded":
      return updateSide(state, action.side, (current) => addSideFormation(current, action.side));
    case "formationRemoved":
      return updateSide(state, action.side, (current) => removeSideFormation(current, action.side));
    case "formationActivated":
      return updateSide(state, action.side, (current) =>
        activateSideFormation(current, action.index),
      );
    case "unknownDefinitionsClearedByFormation":
      return {
        ...state,
        draft: {
          ...state.draft,
          formations: clearUnknownDefinitions(state.draft.formations, action.slotKeys),
        },
      };
    case "logLevelChanged":
      return { ...state, draft: { ...state.draft, logLevel: action.value } };
    case "draftReset":
      return createInitialTotalWarState();
    // 残りは1編成ぶんの操作。規定ターン数は15固定で、演習の実行指定も総力戦には無いため、
    // 陣営を持たない操作は無視する。
    default: {
      const side = sideOfFormationAction(action);
      return side === undefined
        ? state
        : updateSide(state, side, (current) => delegateToSide(current, action));
    }
  }
}
