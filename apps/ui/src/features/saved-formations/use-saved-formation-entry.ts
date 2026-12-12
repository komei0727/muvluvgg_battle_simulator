// docs/ui-design/04_コンポーネント・状態管理設計.md §3「SavedFormationsDialog」の親側の受け持ち:
// どの陣営からダイアログを開いたか・呼び出し（Catalog照合→reducerへ送る）・件数の通知。
// 3モードが同じ手順を持つため、ここへまとめる。
import { useCallback, useEffect, useRef, useState } from "react";
import type { Side } from "../../entities/battle-draft.js";
import type { FormationAction } from "../formation/formation-reducer.js";
import type { FormationIndex } from "../total-war/total-war-draft.js";
import {
  describeLoadNotice,
  formationSignatureOf,
  shiftLoadNoticesOnRemoval,
  visibleLoadNotice,
  withLoadNotice,
} from "./load-notices.js";
import type { LoadNotices } from "./load-notices.js";
import type { SavedFormation } from "./saved-formation-codec.js";
import { prepareSavedFormationLoad } from "./saved-formation-load.js";
import type { SavedFormationLoadCatalog } from "./saved-formation-load.js";

type SideFormationLoaded = Extract<FormationAction, { type: "sideFormationLoaded" }>;

export interface UseSavedFormationEntryOptions {
  readonly dispatch: (action: SideFormationLoaded) => void;
  /**
   * 陣営と編成番号の組の、いまの中身（`formationSignatureOf`）。読み込んだときの中身と
   * 異なれば、その編成は読み込んだ後に編集されたとみなして通知を捨てる。
   */
  readonly signatureOf: (side: Side, formationIndex: FormationIndex) => string;
  /** 読み込み先の編成番号。総力戦では陣営の表示中の組、他のモードは0。 */
  readonly targetIndexOf?: (side: Side) => FormationIndex;
}

export interface SavedFormationEntry {
  /** ダイアログを開いた陣営。閉じているときは`undefined`。 */
  readonly dialogSide: Side | undefined;
  readonly open: (side: Side) => void;
  readonly close: () => void;
  readonly load: (side: Side, preset: SavedFormation, catalog: SavedFormationLoadCatalog) => void;
  /** 表示中の編成への通知。 */
  readonly noticeFor: (side: Side, formationIndex?: FormationIndex) => LoadNoticeView | undefined;
  /** 「編成をクリア」。表示していない編成の分も含めてすべて捨てる。 */
  readonly clearNotices: () => void;
  /** 総力戦の編成の削除。reducerへ`formationRemoved`を送るのと同時に呼ぶ。 */
  readonly shiftNoticesOnRemoval: (side: Side, removedIndex: FormationIndex) => void;
}

/** `FormationEditor`へ渡す通知。`id`は呼び出しごとに変わり、通知の要素の作り直しに使う。 */
export interface LoadNoticeView {
  readonly id: number;
  readonly message: string;
}

/** `FormationEditor`へ渡すprop。`exactOptionalPropertyTypes`のもとで、通知が無いときはpropごと渡さない。 */
export function loadNoticeProps(notice: LoadNoticeView | undefined): {
  readonly loadNotice?: LoadNoticeView;
} {
  return notice === undefined ? {} : { loadNotice: notice };
}

const firstFormation = (): FormationIndex => 0;

export function useSavedFormationEntry({
  dispatch,
  signatureOf,
  targetIndexOf = firstFormation,
}: UseSavedFormationEntryOptions): SavedFormationEntry {
  const [dialogSide, setDialogSide] = useState<Side | undefined>(undefined);
  const [notices, setNotices] = useState<LoadNotices>([]);
  const lastLoadId = useRef(0);

  // 編集された編成の通知を捨てる。表示の判定（`visibleLoadNotice`）だけに任せると、
  // 編集して元へ戻したときに古い通知がまた出てしまう。
  useEffect(() => {
    setNotices((current) => {
      const kept = current.filter(
        (notice) => signatureOf(notice.side, notice.formationIndex) === notice.signature,
      );
      return kept.length === current.length ? current : kept;
    });
  }, [signatureOf]);

  const open = useCallback((side: Side) => {
    setDialogSide(side);
  }, []);
  const close = useCallback(() => {
    setDialogSide(undefined);
  }, []);

  const load = useCallback(
    (side: Side, preset: SavedFormation, catalog: SavedFormationLoadCatalog) => {
      const prepared = prepareSavedFormationLoad(preset, catalog);
      dispatch({
        type: "sideFormationLoaded",
        side,
        slots: prepared.slots,
        memoryDefinitionIds: prepared.memoryDefinitionIds,
      });
      lastLoadId.current += 1;
      const loadId = lastLoadId.current;
      setNotices((current) =>
        withLoadNotice(current, {
          side,
          formationIndex: targetIndexOf(side),
          removedUnitCount: prepared.removedUnitCount,
          removedMemoryCount: prepared.removedMemoryCount,
          loadId,
          signature: formationSignatureOf(prepared.slots, prepared.memoryDefinitionIds),
        }),
      );
      setDialogSide(undefined);
    },
    [dispatch, targetIndexOf],
  );

  const noticeFor = useCallback(
    (side: Side, formationIndex: FormationIndex = 0) => {
      const notice = visibleLoadNotice(
        notices,
        side,
        formationIndex,
        signatureOf(side, formationIndex),
      );
      return notice === undefined
        ? undefined
        : { id: notice.loadId, message: describeLoadNotice(notice) };
    },
    [notices, signatureOf],
  );

  const clearNotices = useCallback(() => {
    setNotices([]);
  }, []);

  const shiftNoticesOnRemoval = useCallback((side: Side, removedIndex: FormationIndex) => {
    setNotices((current) => shiftLoadNoticesOnRemoval(current, side, removedIndex));
  }, []);

  return { dialogSide, open, close, load, noticeFor, clearNotices, shiftNoticesOnRemoval };
}
