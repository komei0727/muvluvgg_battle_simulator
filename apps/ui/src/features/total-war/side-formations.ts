// docs/ui-design/04_コンポーネント・状態管理設計.md §4「複合戦術演習の編成draft」（UI-CMP-059）。
//
// 陣営1つぶんの複数編成の操作。総力戦は両陣営に、複合戦術演習は味方だけに使う。
// 総力戦のreducerをそのまま使わせないのは、敵側の3組という複合戦術演習に無い状態を
// 持ち込ませないためである。
import { FORMATION_INDICES } from "./total-war-draft.js";
import type { FormationCount, FormationIndex, TotalWarFormations } from "./total-war-draft.js";
import { formationReducer } from "../formation/formation-reducer.js";
import type { FormationAction } from "../formation/formation-reducer.js";
import { createInitialDraft } from "../formation/types.js";
import { TOTAL_WAR_MAX_FORMATIONS } from "../../entities/total-war.js";
import type { BattleDraft, Side } from "../../entities/battle-draft.js";

/** 1つの陣営から見た3組のdraft。相手陣営の側も同じ組に載るが、ここの操作は触れない。 */
export interface SideFormations {
  readonly formations: TotalWarFormations;
  readonly count: FormationCount;
  /** 表示中の編成。 */
  readonly active: FormationIndex;
}

function sideOfSlotKey(slotKey: string): Side | undefined {
  const prefix = slotKey.split(":")[0];
  return prefix === "ally" || prefix === "enemy" ? prefix : undefined;
}

/**
 * 編成へ送る操作が向く陣営。陣営を持たない操作と、陣営を読み取れない`slotKey`は
 * `undefined`を返し、複数編成のモードは無視する。`slotKey`は組の間で同じ文字列になるため、
 * 組を区別しない`unknownDefinitionsCleared`も送らない。
 */
export function sideOfFormationAction(action: FormationAction): Side | undefined {
  switch (action.type) {
    case "unitSelected":
    case "unitRemoved":
    case "unitEnhancementLevelChanged":
    case "unitEnhancementRankChanged":
    case "unitEnhancementGearChanged":
    case "unitEnhancementModuleChanged":
    case "unitLinkExclusionChanged":
      return sideOfSlotKey(action.slotKey);
    // 編成を跨ぐ移動は持たない。陣営を跨ぐ指定は`formationReducer`が無視する。
    case "unitMoved":
      return sideOfSlotKey(action.fromSlotKey);
    case "memorySelected":
    case "memoryRemoved":
    case "sideFormationLoaded":
    case "enhancementToggled":
    case "academyLevelChanged":
    case "levelLinkToggled":
    case "levelLinkLevelChanged":
      return action.side;
    case "turnLimitChanged":
    case "logLevelChanged":
    case "exerciseExecutionModeChanged":
    case "exerciseRunCountChanged":
    case "exerciseSeedChanged":
    case "unknownDefinitionsCleared":
    case "draftReset":
      return undefined;
  }
}

function mapFormations(
  formations: TotalWarFormations,
  map: (draft: BattleDraft, index: FormationIndex) => BattleDraft,
): TotalWarFormations {
  return [map(formations[0], 0), map(formations[1], 1), map(formations[2], 2)];
}

function delegate(draft: BattleDraft, action: FormationAction): BattleDraft {
  return formationReducer({ draft }, action).draft;
}

/** 陣営の強化入力の操作か。3組で共通の1組とする（01_UI要求・画面設計.md §5.10）。 */
function targetsSideEnhancement(action: FormationAction): boolean {
  return (
    action.type === "enhancementToggled" ||
    action.type === "academyLevelChanged" ||
    action.type === "levelLinkToggled" ||
    action.type === "levelLinkLevelChanged"
  );
}

/**
 * 陣営の強化入力は3組すべてへ、それ以外（保存した編成の呼び出しを含む）は表示中の組へ送る。
 * 3組すべてへ送ることで、リクエスト生成・検証・プレビューがどの組からでも同じ値を読める。
 * 何も変わらなければ同一参照を返す。
 */
export function delegateToSide(state: SideFormations, action: FormationAction): SideFormations {
  if (targetsSideEnhancement(action)) {
    return {
      ...state,
      formations: mapFormations(state.formations, (draft) => delegate(draft, action)),
    };
  }
  const current = state.formations[state.active];
  const next = delegate(current, action);
  if (next === current) {
    return state;
  }
  return {
    ...state,
    formations: mapFormations(state.formations, (draft, index) =>
      index === state.active ? next : draft,
    ),
  };
}

/** 組の陣営側（ユニット枠とメモリー枠）を`source`の値へ差し替える。陣営強化は組の間で等しい。 */
function withSideContents(draft: BattleDraft, side: Side, source: BattleDraft): BattleDraft {
  return side === "ally"
    ? {
        ...draft,
        allySlots: source.allySlots,
        allyMemoryDefinitionIds: source.allyMemoryDefinitionIds,
      }
    : {
        ...draft,
        enemySlots: source.enemySlots,
        enemyMemoryDefinitionIds: source.enemyMemoryDefinitionIds,
      };
}

function withSideEnhancementOf(draft: BattleDraft, side: Side, source: BattleDraft): BattleDraft {
  return side === "ally"
    ? { ...draft, allyEnhancement: source.allyEnhancement }
    : { ...draft, enemyEnhancement: source.enemyEnhancement };
}

/** 空の編成を末尾へ足して表示する。上限に達していれば何もしない。 */
export function addSideFormation(state: SideFormations, side: Side): SideFormations {
  if (state.count >= TOTAL_WAR_MAX_FORMATIONS) {
    return state;
  }
  const added = state.count as FormationIndex;
  const empty = createInitialDraft();
  const reference = state.formations[0];
  return {
    // 空にしたうえで陣営強化を既存の組に揃える。追加した編成だけ強化が初期値へ戻ると
    // 「3組の陣営強化は等しい」不変条件が崩れる。
    formations: mapFormations(state.formations, (draft, index) =>
      index === added
        ? withSideEnhancementOf(withSideContents(draft, side, empty), side, reference)
        : draft,
    ),
    count: (state.count + 1) as FormationCount,
    active: added,
  };
}

/** 表示中の編成を削除する。最後の1編成は削除しない。 */
export function removeSideFormation(state: SideFormations, side: Side): SideFormations {
  const { formations: current, count, active: removed } = state;
  if (count <= 1) {
    return state;
  }
  const empty = createInitialDraft();
  const nextCount = (count - 1) as FormationCount;
  return {
    // 後ろの編成を1つずつ前へ詰めて出撃順を保ち、末尾を空にする。相手陣営の側は動かさない。
    formations: mapFormations(current, (draft, index) => {
      if (index < removed || index >= count) {
        return draft;
      }
      const next = FORMATION_INDICES[index + 1];
      return withSideContents(
        draft,
        side,
        index === count - 1 || next === undefined ? empty : current[next],
      );
    }),
    count: nextCount,
    active: Math.min(removed, nextCount - 1) as FormationIndex,
  };
}

export function activateSideFormation(
  state: SideFormations,
  index: FormationIndex,
): SideFormations {
  return index < state.count ? { ...state, active: index } : state;
}

/** 編成ごとに分けた`slotKey`の枠だけを空にする（Catalogから消えた定義の掃除）。 */
export function clearUnknownDefinitions(
  formations: TotalWarFormations,
  slotKeysByFormation: Readonly<Record<FormationIndex, readonly string[]>>,
): TotalWarFormations {
  return mapFormations(formations, (draft, index) => {
    const slotKeys = slotKeysByFormation[index];
    return slotKeys.length === 0
      ? draft
      : delegate(draft, { type: "unknownDefinitionsCleared", slotKeys });
  });
}
