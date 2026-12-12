// docs/ui-design/04_コンポーネント・状態管理設計.md §3「SavedFormationsDialog」:
// 呼び出しでCatalogから消えた定義を空にした件数の通知。draftにも保存対象にも入れず、
// 読み込んだ先（陣営と編成番号の組）を鍵にしたモードのlocal stateで持つ。
import type {
  BattleDraft,
  Side,
  UiColumn,
  UiRow,
  UnitEnhancementInput,
} from "../../entities/battle-draft.js";
import { memorySlotsForSide, slotsForSide } from "../formation/types.js";
import type { FormationIndex } from "../total-war/total-war-draft.js";

const MEMORY_SLOT_COUNT = 6;
const POSITIONS: readonly { readonly row: UiRow; readonly column: UiColumn }[] = (
  ["FRONT", "REAR"] as const
).flatMap((row) => ([0, 1, 2] as const).map((column) => ({ row, column })));

export interface LoadNotice {
  readonly side: Side;
  /** 総力戦の編成番号。通常戦闘・戦術演習は常に0。 */
  readonly formationIndex: FormationIndex;
  readonly removedUnitCount: number;
  readonly removedMemoryCount: number;
  /**
   * 呼び出しごとに振る通し番号。件数が同じ呼び出しが続いても通知の要素を作り直し、
   * 読み上げ領域の中のDOMを変えて2回目の結果も読み上げさせる。
   */
  readonly loadId: number;
  /**
   * 読み込んだ直後の陣営の中身（`formationSignatureOf`）。中身がこれと異なれば、その
   * 編成は読み込んだ後に編集されたとみなし、通知を出さない。
   */
  readonly signature: string;
}

export type LoadNotices = readonly LoadNotice[];

/**
 * ユニットの位置と定義・枠ごとの強化入力・メモリー6枠を比べられる文字列にする。空枠の
 * 書き方の違いを吸収する。強化入力も含めるのは、レベルなどの編集も「その編成の編集」として
 * 通知を消すため。呼び出しは強化入力を持たない枠を置くので、読み込んだ直後は常に`null`になる。
 */
export function formationSignatureOf(
  slots: readonly {
    readonly row: UiRow;
    readonly column: UiColumn;
    readonly unitDefinitionId?: string;
    readonly enhancement?: UnitEnhancementInput;
  }[],
  memoryDefinitionIds: readonly (string | null | undefined)[],
): string {
  return JSON.stringify([
    POSITIONS.map(({ row, column }) => {
      const slot = slots.find((candidate) => candidate.row === row && candidate.column === column);
      return [slot?.unitDefinitionId ?? null, slot?.enhancement ?? null];
    }),
    Array.from({ length: MEMORY_SLOT_COUNT }, (_, index) => memoryDefinitionIds[index] ?? null),
  ]);
}

/** draftの陣営の中身の`formationSignatureOf`。 */
export function sideSignatureOf(draft: BattleDraft, side: Side): string {
  return formationSignatureOf(slotsForSide(draft, side), memorySlotsForSide(draft, side));
}

function sameTarget(notice: LoadNotice, side: Side, formationIndex: FormationIndex): boolean {
  return notice.side === side && notice.formationIndex === formationIndex;
}

/** 同じ編成の通知を置き換える。何も空にしなかった呼び出しは、前の通知を消すだけにする。 */
export function withLoadNotice(notices: LoadNotices, notice: LoadNotice): LoadNotices {
  const others = notices.filter((n) => !sameTarget(n, notice.side, notice.formationIndex));
  return notice.removedUnitCount === 0 && notice.removedMemoryCount === 0
    ? others
    : [...others, notice];
}

/** 表示中の編成の通知。読み込んだ後に編集されていれば出さない。 */
export function visibleLoadNotice(
  notices: LoadNotices,
  side: Side,
  formationIndex: FormationIndex,
  currentSignature: string,
): LoadNotice | undefined {
  return notices.find(
    (n) => sameTarget(n, side, formationIndex) && n.signature === currentSignature,
  );
}

/**
 * 総力戦の編成の削除（`formationRemoved`）に合わせて通知を繰り上げる。`totalWarReducer`は
 * 削除した編成より後ろを1つずつ前へ詰めるため、通知も同じ規則で動かさないと、繰り上がって
 * きた別の編成に通知が出る。削除した編成の通知は捨て、相手陣営の通知は変えない。
 */
export function shiftLoadNoticesOnRemoval(
  notices: LoadNotices,
  side: Side,
  removedIndex: FormationIndex,
): LoadNotices {
  return notices.flatMap((notice): LoadNotice[] => {
    if (notice.side !== side || notice.formationIndex < removedIndex) {
      return [notice];
    }
    if (notice.formationIndex === removedIndex) {
      return [];
    }
    return [{ ...notice, formationIndex: (notice.formationIndex - 1) as FormationIndex }];
  });
}

export function describeLoadNotice(notice: LoadNotice): string {
  const parts = [
    ...(notice.removedUnitCount > 0 ? [`ユニット${String(notice.removedUnitCount)}体`] : []),
    ...(notice.removedMemoryCount > 0 ? [`メモリー${String(notice.removedMemoryCount)}件`] : []),
  ];
  return `Catalogに無い${parts.join("・")}を空にしました`;
}
