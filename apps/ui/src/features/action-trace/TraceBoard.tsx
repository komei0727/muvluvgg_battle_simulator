import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { TraceArrows } from "./TraceArrows.js";
import type {
  TraceArrowKind,
  TraceBoardRow,
  TraceBoardSide,
  TraceBoardView,
  TraceUnitCardView,
} from "./trace-board-view.js";
import { TraceUnitDetail } from "./TraceUnitDetail.js";
import { UnitTraceCard, type UnitTraceCardDetailControl } from "./UnitTraceCard.js";
import styles from "./TraceBoard.module.css";

// 01_UI要求・画面設計.md §8.10「盤面」。敵を上・味方を下に置き、前衛どうしが向き合うよう
// 敵は後衛→前衛、味方は前衛→後衛の順に並べる。狭い画面でも3列のまま縮める。

export interface TraceBoardProps {
  readonly view: TraceBoardView;
  /** 詳細パネルのヘッダーに出す時点の表記（例: T3・行動5の後）。 */
  readonly timeLabel?: string;
  /**
   * 応答が変わると別の値になる鍵。変わったら詳細パネルを閉じた状態へ戻す
   * （再実行中も盤面はunmountされないため。UI-CMP-048）。
   */
  readonly resetKey?: unknown;
  /**
   * 詳細パネルを描く差し込み口（右の列の先頭。1列の幅では盤面の下）。パネルをカードや処理の
   * 一覧に重ねず、通常の要素として置くため。渡されなければ盤面の中に描く。
   */
  readonly detailSlot?: HTMLElement | null;
  /**
   * ポインタがある間はプレビューを閉じない領域（右の列）。閉じると差し込み口が消えて処理の
   * 一覧が上へずれ、ポインタの下の行が入れ替わるため。
   */
  readonly detailHoldArea?: HTMLElement | null;
}

/** ポインタがカードの間を横切る間に、切り替えを待つ時間。 */
const POINTER_GRACE_MS = 150;
/**
 * ポインタが盤面・パネルを離れてから閉じるまでの時間。盤面とパネルの間（行動順など）を
 * 通る間に閉じないようにする。
 */
const LEAVE_GRACE_MS = 400;

/** 開いているユニットはIDだけを持ち、投影の結果を複製しない（UI-CMP-001・UI-CMP-048）。 */
interface DetailState {
  readonly resetKey: unknown;
  readonly pinned?: string;
  readonly hovered?: string;
  readonly focused?: string;
  /** hoveredがポインタではなく、外れたフォーカスから引き継いだものなら、そのユニットID。 */
  readonly heldFromFocus?: string;
}

/** ポインタによるホバー。フォーカスから引き継いだ印は消す。 */
function hover(state: DetailState, id: string): DetailState {
  return { ...without(state, "heldFromFocus"), hovered: id };
}

function without<K extends "pinned" | "hovered" | "focused" | "heldFromFocus">(
  state: DetailState,
  key: K,
  id?: string,
): DetailState {
  if (state[key] === undefined || (id !== undefined && state[key] !== id)) {
    return state;
  }
  const next: { -readonly [P in keyof DetailState]: DetailState[P] } = { ...state };
  delete next[key];
  return next;
}

const COLUMNS = [0, 1, 2] as const;
const ROW_LABEL: Readonly<Record<TraceBoardRow, string>> = { FRONT: "前衛", REAR: "後衛" };
const SIDE_LABEL: Readonly<Record<TraceBoardSide, string>> = { ALLY: "味方", ENEMY: "敵" };
const ARROW_LABEL: Readonly<Record<TraceArrowKind, string>> = {
  attack: "攻撃",
  passive: "PS発動",
  heal: "回復",
};

function SideRows({
  side,
  rows,
  units,
  controlOf,
}: {
  readonly side: TraceBoardSide;
  readonly rows: readonly TraceBoardRow[];
  readonly units: readonly TraceUnitCardView[];
  readonly controlOf: (unit: TraceUnitCardView) => UnitTraceCardDetailControl | undefined;
}) {
  return (
    <section className={styles.side} aria-label={`${SIDE_LABEL[side]}の盤面`}>
      <h3 className={side === "ALLY" ? styles.sideLabelAlly : styles.sideLabelEnemy}>
        {SIDE_LABEL[side]}
      </h3>
      <div className={styles.rows} role="table" aria-label={`${SIDE_LABEL[side]}の配置`}>
        {rows.map((row) => (
          <div key={row} className={styles.row} role="row" aria-label={ROW_LABEL[row]}>
            <span className={styles.rowLabel} aria-hidden="true">
              {ROW_LABEL[row]}
            </span>
            {COLUMNS.map((column) => {
              const unit = units.find(
                (candidate) =>
                  candidate.side === side && candidate.row === row && candidate.column === column,
              );
              return (
                <div key={column} className={styles.cell} role="cell">
                  {unit !== undefined ? (
                    <UnitTraceCard card={unit} {...optionalControl(controlOf(unit))} />
                  ) : (
                    <div className={styles.empty} aria-hidden="true" />
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}

function withSlot(slot: HTMLElement | null | undefined, element: ReactElement): ReactNode {
  return slot !== undefined && slot !== null ? createPortal(element, slot) : element;
}

function optionalControl(control: UnitTraceCardDetailControl | undefined) {
  return control !== undefined ? { detailControl: control } : {};
}

export function TraceBoard({
  view,
  timeLabel,
  resetKey,
  detailSlot,
  detailHoldArea,
}: TraceBoardProps) {
  // 子のlayout effectは親のref付与より先に走るため、refではなくstateで要素を渡す
  const [board, setBoard] = useState<HTMLDivElement | null>(null);
  const panelId = `${useId()}-unit-detail`;
  const [detailState, setDetailState] = useState<DetailState>({ resetKey });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pointerInHoldArea = useRef(false);
  /** 右の列にポインタがあるため閉じるのを保留している。 */
  const closeDeferred = useRef(false);
  // 閉じた後に操作要素へフォーカスを戻す間だけ立てる。このフォーカスでは開かない
  const restoringFocus = useRef(false);

  const clearTimer = useCallback(() => {
    closeDeferred.current = false;
    if (timer.current !== undefined) {
      clearTimeout(timer.current);
      timer.current = undefined;
    }
  }, []);
  useEffect(() => clearTimer, [clearTimer]);
  const later = (update: (state: DetailState) => DetailState, delay = POINTER_GRACE_MS) => {
    clearTimer();
    timer.current = setTimeout(() => {
      timer.current = undefined;
      setDetailState(update);
    }, delay);
  };
  // ポインタが右の列にある間は、閉じる時刻が来ても閉じずに保留し、列を離れたときに閉じる
  const closeHoverLater = useCallback(() => {
    clearTimer();
    timer.current = setTimeout(() => {
      timer.current = undefined;
      if (pointerInHoldArea.current) {
        closeDeferred.current = true;
        return;
      }
      setDetailState((state) => without(state, "hovered"));
    }, LEAVE_GRACE_MS);
  }, [clearTimer]);
  useEffect(() => {
    if (detailHoldArea === undefined || detailHoldArea === null) {
      return undefined;
    }
    const enter = () => {
      pointerInHoldArea.current = true;
    };
    const leave = () => {
      pointerInHoldArea.current = false;
      if (closeDeferred.current) {
        closeDeferred.current = false;
        closeHoverLater();
      }
    };
    detailHoldArea.addEventListener("pointerenter", enter);
    detailHoldArea.addEventListener("pointerleave", leave);
    return () => {
      detailHoldArea.removeEventListener("pointerenter", enter);
      detailHoldArea.removeEventListener("pointerleave", leave);
      pointerInHoldArea.current = false;
    };
  }, [detailHoldArea, closeHoverLater]);

  const present = (id: string | undefined) =>
    id !== undefined && view.units.some((unit) => unit.battleUnitId === id && unit.detail);
  // 応答が変わったら閉じた状態へ、固定したユニットが盤面に居なくなったら閉じる
  // （描画中に調整し、閉じたパネルを1フレームも残さない）
  let current = detailState;
  if (current.resetKey !== resetKey) {
    current = { resetKey };
  } else if (current.pinned !== undefined && !present(current.pinned)) {
    current = { resetKey };
  }
  if (current !== detailState) {
    clearTimer();
    setDetailState(current);
  }
  const shownId = [current.pinned, current.hovered, current.focused].find(present);
  const shown = view.units.find((unit) => unit.battleUnitId === shownId)?.detail;

  const close = () => {
    clearTimer();
    setDetailState({ resetKey });
    const button =
      shownId !== undefined
        ? [...(board?.querySelectorAll<HTMLButtonElement>("[data-trace-detail-for]") ?? [])].find(
            (element) => element.dataset["traceDetailFor"] === shownId,
          )
        : undefined;
    if (button !== undefined && document.activeElement !== button) {
      restoringFocus.current = true;
      try {
        button.focus();
      } finally {
        restoringFocus.current = false;
      }
    }
  };

  const onBoardKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // 開いた直後はフォーカスがカードの操作要素に残り、パネルは別の枝にあるため盤面で受ける
    if (event.key !== "Escape" || shown === undefined || event.defaultPrevented) {
      return;
    }
    event.preventDefault();
    close();
  };

  const controlOf = (unit: TraceUnitCardView): UnitTraceCardDetailControl | undefined => {
    if (unit.detail === undefined) {
      return undefined;
    }
    const id = unit.battleUnitId;
    return {
      panelId,
      expanded: shownId === id,
      pinned: current.pinned === id,
      onToggle: () => {
        if (current.pinned === id) {
          close();
        } else {
          clearTimer();
          setDetailState((state) => ({ ...state, pinned: id }));
        }
      },
      onFocus: () => {
        if (restoringFocus.current) {
          return;
        }
        // 処理の行を押す間だけ保った前のカードの詳細より、新しくフォーカスしたカードを優先する
        setDetailState((state) => {
          const held = state.heldFromFocus;
          const base =
            held !== undefined ? without(without(state, "hovered", held), "heldFromFocus") : state;
          return { ...base, focused: id };
        });
      },
      onBlur: (nextFocus) => {
        // フォーカスが右の列の中へ移る（処理の行を押した）か、移り先が無い（フォーカスできない所を
        // 押した）ときだけ引き継ぐ。別のカードへTabで移ったときはそのカードの詳細へ切り替える
        const intoHoldArea =
          nextFocus === null ||
          (detailHoldArea !== undefined &&
            detailHoldArea !== null &&
            detailHoldArea.contains(nextFocus));
        if (pointerInHoldArea.current && intoHoldArea) {
          // 処理の行を押した時点でフォーカスが外れる。ここで閉じると押している間に一覧が上へ
          // ずれ、押下が別の行に変わる。ホバー中として引き継ぎ、右の列を離れたときに閉じる
          closeDeferred.current = true;
          setDetailState((state) =>
            state.focused !== id
              ? state
              : state.hovered !== undefined
                ? without(state, "focused", id)
                : { ...without(state, "focused", id), hovered: id, heldFromFocus: id },
          );
          return;
        }
        setDetailState((state) => without(state, "focused", id));
      },
      onPointerEnter: () => {
        if (shownId === undefined || shownId === id) {
          clearTimer();
          setDetailState((state) => hover(state, id));
        } else {
          // ポインタがカードの間を横切るたびにパネルが入れ替わらないよう、少し待って切り替える
          later((state) => hover(state, id));
        }
      },
      onPointerLeave: () => {
        // 横切っただけのカードへの切り替えを取り消す。ポインタが盤面の上（空き枠・境界線）に
        // ある間はプレビューを保ち、パネルへ向かう途中で閉じない。閉じるのは盤面を離れたとき
        clearTimer();
      },
    };
  };
  const nameOf = (id: string) =>
    view.units.find((unit) => unit.battleUnitId === id)?.displayName ?? id;
  // カードの高さは印・ダメージ表示の有無で変わるため、盤面の中身が変わったら測り直す
  const layoutKey = view.units
    .map(
      (unit) =>
        `${unit.battleUnitId}:${unit.chips.length.toString()}:${unit.damage !== undefined ? "d" : ""}`,
    )
    .join("|");
  return (
    // Escだけを受ける。操作要素とパネルの共通の親で受けないと開いた直後のEscが届かない
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      ref={setBoard}
      className={styles.board}
      data-trace-board=""
      onKeyDown={onBoardKeyDown}
      onPointerEnter={clearTimer}
      onPointerLeave={closeHoverLater}
    >
      <SideRows side="ENEMY" rows={["REAR", "FRONT"]} units={view.units} controlOf={controlOf} />
      <div className={styles.frontline} aria-hidden="true">
        FRONT LINE
      </div>
      <SideRows side="ALLY" rows={["FRONT", "REAR"]} units={view.units} controlOf={controlOf} />
      {view.arrows.length > 0 ? (
        <ul className={styles.visuallyHidden} aria-label="矢印">
          {view.arrows.map((arrow) => (
            <li key={`${arrow.fromUnitId}>${arrow.toUnitId}>${arrow.kind}`}>
              {`${nameOf(arrow.fromUnitId)} → ${nameOf(arrow.toUnitId)}（${ARROW_LABEL[arrow.kind]}）`}
            </li>
          ))}
        </ul>
      ) : null}
      <TraceArrows board={board} arrows={view.arrows} layoutKey={layoutKey} />
      {shown !== undefined
        ? // 差し込み口へはportalで描く。React上は盤面の子のままなので、パネルの中のEscも
          // 盤面のkeydownへ届く
          withSlot(
            detailSlot,
            <TraceUnitDetail
              id={panelId}
              detail={shown}
              {...(timeLabel !== undefined ? { timeLabel } : {})}
              pinned={current.pinned === shownId}
              onClose={close}
              onPointerEnter={() => {
                clearTimer();
                setDetailState((state) => ({ ...state, hovered: shown.battleUnitId }));
              }}
              onPointerLeave={closeHoverLater}
            />,
          )
        : null}
    </div>
  );
}
