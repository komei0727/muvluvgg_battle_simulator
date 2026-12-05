import { act, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import totalWarSuccessFixture from "../../test/fixtures/total-war-success.json";
import { createBattleStateReplay } from "../../entities/battle-state-replay.js";
import type { RosterEntry } from "../../entities/roster.js";
import type { BattleLogEventResponse, BattleStateResponse } from "../../shared/api/api-contract.js";
import { buildRosterIndex } from "../details/event-presentation.js";
import { projectActionSegments } from "./action-segment-projector.js";
import { projectTraceBoard } from "./trace-board-projector.js";
import type { TraceBoardView, TraceUnitCardView } from "./trace-board-view.js";
import { TraceBoard } from "./TraceBoard.js";

function card(
  id: string,
  side: "ALLY" | "ENEMY",
  column: number,
  row: "FRONT" | "REAR",
  overrides: Partial<TraceUnitCardView> = {},
): TraceUnitCardView {
  return {
    battleUnitId: id,
    side,
    column,
    row,
    displayName: id === "ally:1" ? "味方A" : id === "enemy:1" ? "敵C" : id,
    name: id === "ally:1" ? "味方A" : id === "enemy:1" ? "敵C" : id,
    hp: { before: 1000, after: 1000, maximum: 1000 },
    shield: { before: 0, after: 0 },
    chips: [],
    roles: { actor: false, activator: false, target: false },
    defeated: false,
    ...overrides,
  };
}

const VIEW: TraceBoardView = {
  units: [
    card("ally:1", "ALLY", 0, "FRONT", {
      roles: { actor: true, activator: false, target: false },
      ap: { before: 3, after: 1, maximum: 4 },
      extraGauge: { before: 0, after: 20, maximum: 100 },
    }),
    card("ally:2", "ALLY", 2, "REAR", { heal: { total: 30 } }),
    card("enemy:1", "ENEMY", 1, "FRONT", {
      hp: { before: 1000, after: 0, maximum: 1000 },
      shield: { before: 50, after: 10 },
      damage: { total: 1050, hits: 1, critical: true, shieldAbsorbed: 50 },
      roles: { actor: false, activator: false, target: true },
      defeated: true,
      chips: [
        { key: "effect:E", label: "EFF_X", kind: "DEBUFF", change: "added", ineffective: false },
        { key: "effect:F", label: "EFF_Y", kind: "BUFF", change: "removed", ineffective: false },
      ],
    }),
    card("enemy:2", "ENEMY", 0, "REAR", {
      roles: { actor: false, activator: true, target: false },
    }),
  ],
  arrows: [
    { fromUnitId: "ally:1", toUnitId: "enemy:1", kind: "attack", side: "ALLY" },
    { fromUnitId: "enemy:2", toUnitId: "ally:1", kind: "passive", side: "ENEMY" },
    { fromUnitId: "ally:1", toUnitId: "ally:2", kind: "heal", side: "ALLY" },
  ],
};

type Rect = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

let rects: Record<string, Rect> = {};
let resizeCallbacks: (() => void)[] = [];

function domRect(rect: Rect): DOMRect {
  return {
    ...rect,
    x: rect.left,
    y: rect.top,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    toJSON: () => rect,
  };
}

beforeEach(() => {
  rects = {
    board: { left: 0, top: 0, width: 600, height: 400 },
    "ally:1": { left: 0, top: 200, width: 100, height: 100 },
    "ally:2": { left: 400, top: 300, width: 100, height: 100 },
    "enemy:1": { left: 200, top: 100, width: 100, height: 100 },
    "enemy:2": { left: 0, top: 0, width: 100, height: 100 },
  };
  resizeCallbacks = [];
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const key =
      this.dataset["traceUnit"] ?? (this.dataset["traceBoard"] !== undefined ? "board" : "");
    return domRect(rects[key] ?? { left: 0, top: 0, width: 0, height: 0 });
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resizeCallbacks.push(callback);
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function cardGroups(region: HTMLElement): readonly string[] {
  return within(region)
    .getAllByRole("group")
    .map((group) => group.getAttribute("data-trace-unit") ?? "");
}

describe("TraceBoard", () => {
  it("UI-CT-194: 敵を上・味方を下に、前衛どうしが向き合う3列×前衛／後衛へカードを置き、空き枠を残す", () => {
    render(<TraceBoard view={VIEW} />);
    const enemy = screen.getByRole("region", { name: "敵の盤面" });
    const ally = screen.getByRole("region", { name: "味方の盤面" });
    expect(enemy.compareDocumentPosition(ally) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 敵は後衛→前衛、味方は前衛→後衛の順に並べ、前衛どうしを境界線の側に寄せる
    const enemyRows = within(enemy).getAllByRole("row");
    expect(enemyRows.map((row) => row.getAttribute("aria-label"))).toEqual(["後衛", "前衛"]);
    const allyRows = within(ally).getAllByRole("row");
    expect(allyRows.map((row) => row.getAttribute("aria-label"))).toEqual(["前衛", "後衛"]);
    expect(cardGroups(enemyRows[0]!)).toEqual(["enemy:2"]);
    expect(cardGroups(enemyRows[1]!)).toEqual(["enemy:1"]);
    expect(within(enemyRows[1]!).getAllByRole("cell")).toHaveLength(3);
    expect(within(enemyRows[1]!).getAllByRole("cell")[1]).toContainElement(
      screen.getByRole("group", { name: /^敵C/ }),
    );
    expect(cardGroups(allyRows[0]!)).toEqual(["ally:1"]);
    expect(cardGroups(allyRows[1]!)).toEqual(["ally:2"]);
    expect(within(allyRows[1]!).getAllByRole("cell")[2]).toContainElement(
      screen.getByRole("group", { name: /^ally:2/ }),
    );
  });

  it("UI-CT-195: 発動者から対象へ、攻撃は陣営色・PSは破線・回復は回復の色の矢印を測った位置へ引き、矢印の内容を文字でも読める。大きさが変わると引き直す", () => {
    render(<TraceBoard view={VIEW} />);
    const svg = document.querySelector("svg[data-trace-arrows]");
    expect(svg).not.toBeNull();
    expect(svg).toHaveAttribute("viewBox", "0 0 600 400");
    const paths = [...svg!.querySelectorAll("path[data-arrow]")];
    expect(paths.map((path) => path.getAttribute("data-arrow"))).toEqual([
      "ally:1>enemy:1",
      "enemy:2>ally:1",
      "ally:1>ally:2",
    ]);
    expect(paths[0]?.getAttribute("class")).toMatch(/arrowAttackAlly/);
    expect(paths[1]?.getAttribute("class")).toMatch(/arrowPassive/);
    expect(paths[1]).toHaveAttribute("stroke-dasharray");
    expect(paths[2]?.getAttribute("class")).toMatch(/arrowHeal/);
    // 始点は発動者のカード中心(50,250)から、終点は対象のカード中心(250,150)から内側へ寄せる
    const first = paths[0]!.getAttribute("d")!;
    expect(first).toMatch(/^M\d+(\.\d+)? \d+(\.\d+)? Q/);
    const [, x1, y1] = /^M(\S+) (\S+)/.exec(first)!.map(Number);
    expect(x1).toBeGreaterThan(50);
    expect(y1).toBeLessThan(250);

    const list = screen.getByRole("list", { name: "矢印" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["味方A → 敵C（攻撃）", "enemy:2 → 味方A（PS発動）", "味方A → ally:2（回復）"]);

    rects = { ...rects, board: { left: 0, top: 0, width: 800, height: 500 } };
    act(() => {
      for (const callback of resizeCallbacks) {
        callback();
      }
    });
    expect(svg).toHaveAttribute("viewBox", "0 0 800 500");
  });

  it("UI-CT-188: 盤面のバー・ゲージ・矢印がinline styleを持たない", () => {
    const { container } = render(<TraceBoard view={VIEW} />);
    expect(container.querySelectorAll("rect").length).toBeGreaterThan(0);
    expect(container.querySelectorAll("path[data-arrow]").length).toBeGreaterThan(0);
    expect(container.querySelectorAll("[style]")).toHaveLength(0);
  });

  it("draws the arrows once from the first layout without ResizeObserver", () => {
    vi.unstubAllGlobals();
    vi.stubGlobal("ResizeObserver", undefined);
    render(<TraceBoard view={VIEW} />);
    // 計測は描画後に1回だけ行い、ResizeObserverが無い環境でも落ちない
    expect(document.querySelectorAll("path[data-arrow]")).toHaveLength(3);
  });
});

describe("TraceBoard with a replayed total war", () => {
  it("UI-CT-186: 総力戦で途中から出撃したユニットが、出撃前の時点では盤面に無く、出撃後の時点では名前で盤面に出る", () => {
    const fixture = totalWarSuccessFixture as unknown as {
      initialState: BattleStateResponse;
      stateTransitions: readonly Record<string, unknown>[];
      events: readonly BattleLogEventResponse[];
      unitRoster: readonly Omit<RosterEntry, "displayName">[];
    };
    const roster = buildRosterIndex(
      fixture.unitRoster.map((entry) => ({
        ...entry,
        displayName: `【第二陣】${entry.battleUnitId}`,
      })),
    );
    const segments = projectActionSegments(fixture.events, fixture.unitRoster);
    const replay = createBattleStateReplay(
      fixture.initialState,
      fixture.stateTransitions,
      segments.map((s) => s.stateVersionBefore),
    );
    const deployed = segments.find(
      (s) => s.kind === "SYSTEM" && s.headline.kind === "FORMATION_DEPLOYED",
    )!;
    const viewAt = (version: number) =>
      projectTraceBoard({
        before: replay.stateAt(deployed.stateVersionBefore),
        after: replay.stateAt(version),
        segment: deployed,
        steps: [],
        roster,
        actionOrders: new Map(),
      });
    const newcomer = fixture.unitRoster.find(
      (entry) =>
        !fixture.initialState.units.some((u) => u.battleUnitId === entry.battleUnitId) &&
        viewAt(deployed.stateVersionAfter).units.some((u) => u.battleUnitId === entry.battleUnitId),
    );
    expect(newcomer).toBeDefined();
    const name = `【第二陣】${newcomer!.battleUnitId}`;

    const { rerender } = render(<TraceBoard view={viewAt(deployed.stateVersionBefore)} />);
    expect(screen.queryByRole("group", { name: new RegExp(`^${name}`) })).toBeNull();

    rerender(<TraceBoard view={viewAt(deployed.stateVersionAfter)} />);
    const group = screen.getByRole("group", { name: new RegExp(`^${name}`) });
    expect(within(group).getByText(newcomer!.battleUnitId)).toBeInTheDocument();
  });
});

function withDetail(unit: TraceUnitCardView): TraceUnitCardView {
  return {
    ...unit,
    detail: {
      battleUnitId: unit.battleUnitId,
      displayName: unit.displayName,
      side: unit.side,
      column: unit.column,
      row: unit.row,
      hp: { current: unit.hp.after, maximum: unit.hp.maximum },
      shield: unit.shield.after,
      stats: [],
      effects: [],
    },
  };
}

const DETAIL_VIEW: TraceBoardView = {
  units: [
    withDetail(card("ally:1", "ALLY", 0, "FRONT")),
    withDetail(card("ally:2", "ALLY", 2, "REAR")),
    withDetail(card("enemy:1", "ENEMY", 1, "FRONT")),
  ],
  arrows: [],
};

function detailButton(name: string) {
  return screen.getByRole("button", { name: `${name}の詳細` });
}

function openPanel() {
  return screen.queryByRole("dialog");
}

describe("TraceBoard unit detail", () => {
  it("UI-CT-209: フォーカス・ホバーで開き、クリック・Enterで固定、もう一度押す・閉じるボタン・Escで閉じてフォーカスが戻り、戻ったフォーカスと残ったポインタでは再び開かない", async () => {
    const user = userEvent.setup();
    render(<TraceBoard view={DETAIL_VIEW} />);
    const button = detailButton("味方A");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(openPanel()).toBeNull();

    // フォーカスで開き、操作要素がパネルを指す（敵の行が先に並ぶ）
    await user.tab();
    expect(screen.getByRole("dialog", { name: /敵C/ })).toBeInTheDocument();
    await user.tab();
    expect(button).toHaveFocus();
    const panel = screen.getByRole("dialog", { name: /味方A/ });
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(button).toHaveAttribute("aria-controls", panel.id);
    expect(panel).not.toHaveAttribute("aria-modal", "true");

    // 開いた直後（フォーカスは操作要素）のEscで閉じ、フォーカスは操作要素に残って開かない
    await user.keyboard("{Escape}");
    expect(openPanel()).toBeNull();
    expect(button).toHaveFocus();
    // Esc → Tabで次のカードの詳細が開く
    await user.tab();
    expect(screen.getByRole("dialog", { name: /ally:2/ })).toBeInTheDocument();
    await user.tab({ shift: true });
    expect(screen.getByRole("dialog", { name: /味方A/ })).toBeInTheDocument();

    // Enterで固定。フォーカスが離れても閉じない
    await user.keyboard("{Enter}");
    expect(button).toHaveAttribute("aria-pressed", "true");
    await user.tab();
    expect(screen.getByRole("dialog", { name: /味方A/ })).toBeInTheDocument();
    // 固定中に別のカードへホバーしても切り替わらず、同時に開くのは1枚だけ
    await user.hover(screen.getByRole("group", { name: /^ally:2/ }));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("dialog", { name: /味方A/ })).toBeInTheDocument();
    await user.unhover(screen.getByRole("group", { name: /^ally:2/ }));

    // パネルの中へフォーカスを移してEscで閉じ、操作要素へ戻ったフォーカスでは開かない
    await user.click(
      within(screen.getByRole("dialog")).getByRole("region", { name: "詳細の内容" }),
    );
    expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard("{Escape}");
    expect(openPanel()).toBeNull();
    expect(button).toHaveFocus();

    // クリックで固定、閉じるボタンで閉じる。カードの上に残ったポインタでは開かない
    await user.click(button);
    expect(screen.getByRole("dialog", { name: /味方A/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "閉じる" }));
    expect(openPanel()).toBeNull();
    expect(button).toHaveFocus();

    // もう一度押すと閉じる
    await user.click(button);
    expect(button).toHaveAttribute("aria-pressed", "true");
    await user.click(button);
    expect(openPanel()).toBeNull();
    expect(button).toHaveAttribute("aria-pressed", "false");

    // 新たにカードへ入れば通常どおり開く
    await user.unhover(screen.getByRole("group", { name: /^味方A/ }));
    await user.hover(screen.getByRole("group", { name: /^味方A/ }));
    expect(screen.getByRole("dialog", { name: /味方A/ })).toBeInTheDocument();
  });

  it("keeps the preview while the pointer stays on the board outside the cards, and closes it after leaving the board", async () => {
    const user = userEvent.setup();
    const { container } = render(<TraceBoard view={DETAIL_VIEW} />);
    const group = screen.getByRole("group", { name: /^味方A/ });
    await user.hover(group);
    expect(screen.getByRole("dialog", { name: /味方A/ })).toBeInTheDocument();
    // カードを離れて空き枠の上を通る間（パネルへ向かう途中）は閉じない
    const emptyCell = container.querySelector(
      "[data-trace-board] [aria-hidden='true'][class*='empty']",
    )!;
    await user.hover(emptyCell);
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    expect(screen.getByRole("dialog", { name: /味方A/ })).toBeInTheDocument();
    // 盤面からもパネルからも離れたら閉じる
    await user.unhover(container.querySelector("[data-trace-board]")!);
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    expect(openPanel()).toBeNull();
  });

  it("keeps the preview while the pointer is in the hold area (the column holding the panel and the step list), and closes it after leaving", async () => {
    const user = userEvent.setup();
    // 右の列（差し込み口と処理の一覧）を模す
    const holdArea = document.createElement("div");
    const slot = document.createElement("div");
    const stepRow = document.createElement("button");
    stepRow.textContent = "処理1";
    holdArea.append(slot, stepRow);
    document.body.append(holdArea);
    try {
      render(<TraceBoard view={DETAIL_VIEW} detailSlot={slot} detailHoldArea={holdArea} />);
      const group = screen.getByRole("group", { name: /^味方A/ });
      await user.hover(group);
      expect(screen.getByRole("dialog", { name: /味方A/ })).toBeInTheDocument();
      // 盤面を離れて処理の行へ移り、とどまっても閉じない（閉じると一覧がずれて押す行が変わる）
      await user.unhover(group);
      await user.hover(stepRow);
      await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
      expect(screen.getByRole("dialog", { name: /味方A/ })).toBeInTheDocument();
      // 右の列からも離れたら閉じる
      await user.unhover(holdArea);
      await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
      expect(openPanel()).toBeNull();
    } finally {
      holdArea.remove();
    }
  });

  it("keeps a focus-opened preview when focus moves to a step row in the hold area, and closes it after the pointer leaves", async () => {
    const user = userEvent.setup();
    const holdArea = document.createElement("div");
    const slot = document.createElement("div");
    const stepRow = document.createElement("button");
    stepRow.textContent = "処理1";
    let clicked = 0;
    stepRow.addEventListener("click", () => {
      clicked += 1;
    });
    holdArea.append(slot, stepRow);
    document.body.append(holdArea);
    try {
      render(<TraceBoard view={DETAIL_VIEW} detailSlot={slot} detailHoldArea={holdArea} />);
      // 操作要素へのフォーカスで開く
      act(() => {
        detailButton("敵C").focus();
      });
      expect(screen.getByRole("dialog", { name: /敵C/ })).toBeInTheDocument();
      // 固定せずに処理の行を押す。押した時点でカードのフォーカスが外れても閉じず、押下が成立する
      await user.click(stepRow);
      expect(clicked).toBe(1);
      expect(screen.getByRole("dialog", { name: /敵C/ })).toBeInTheDocument();
      // 右の列を離れたら閉じる
      await user.unhover(holdArea);
      await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
      expect(openPanel()).toBeNull();
    } finally {
      holdArea.remove();
    }
  });

  it("switches to the next card's detail when Tab moves focus there while the pointer rests in the hold area", async () => {
    const user = userEvent.setup();
    const holdArea = document.createElement("div");
    const slot = document.createElement("div");
    const stepRow = document.createElement("button");
    stepRow.textContent = "処理1";
    holdArea.append(slot, stepRow);
    document.body.append(holdArea);
    try {
      render(<TraceBoard view={DETAIL_VIEW} detailSlot={slot} detailHoldArea={holdArea} />);
      act(() => {
        detailButton("敵C").focus();
      });
      expect(screen.getByRole("dialog", { name: /敵C/ })).toBeInTheDocument();
      // ポインタを処理の一覧に置いたまま、Tabで次のカードへ移る
      await user.hover(stepRow);
      await user.tab();
      expect(detailButton("味方A")).toHaveFocus();
      expect(screen.getByRole("dialog", { name: /味方A/ })).toBeInTheDocument();
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
    } finally {
      holdArea.remove();
    }
  });

  it("switches to a newly focused card after a step-row click kept the previous card's preview", async () => {
    const user = userEvent.setup();
    const holdArea = document.createElement("div");
    const slot = document.createElement("div");
    const stepRow = document.createElement("button");
    stepRow.textContent = "処理1";
    holdArea.append(slot, stepRow);
    document.body.append(holdArea);
    try {
      render(<TraceBoard view={DETAIL_VIEW} detailSlot={slot} detailHoldArea={holdArea} />);
      act(() => {
        detailButton("敵C").focus();
      });
      // 固定せずに処理の行を押す。押下中は敵Cの詳細を保つ
      await user.click(stepRow);
      expect(screen.getByRole("dialog", { name: /敵C/ })).toBeInTheDocument();
      // ポインタを処理の一覧に置いたまま、別のカードへフォーカスを戻す
      act(() => {
        detailButton("味方A").focus();
      });
      expect(screen.getByRole("dialog", { name: /味方A/ })).toBeInTheDocument();
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
    } finally {
      holdArea.remove();
    }
  });

  it("keeps the preview open while the pointer moves onto it, and switches directly to another card by hover", async () => {
    const user = userEvent.setup();
    render(<TraceBoard view={DETAIL_VIEW} />);
    const enemy = screen.getByRole("group", { name: /^敵C/ });
    await user.hover(enemy);
    const preview = screen.getByRole("dialog", { name: /敵C/ });
    // 表示された内容へポインタを移しても同じプレビューを読める（WCAG 1.4.13）
    await user.unhover(enemy);
    await user.hover(within(preview).getByText("敵C"));
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(screen.getByRole("dialog", { name: /敵C/ })).toBeInTheDocument();
    // パネルはカードを覆わないため、別のカードへそのままホバーして切り替えられる
    await user.unhover(preview);
    await user.hover(screen.getByRole("group", { name: /^味方A/ }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(screen.getByRole("dialog", { name: /味方A/ })).toBeInTheDocument();
  });

  it("closes the preview when the pointer crosses another card quickly and leaves the board", async () => {
    const user = userEvent.setup();
    render(<TraceBoard view={DETAIL_VIEW} />);
    const first = screen.getByRole("group", { name: /^味方A/ });
    const second = screen.getByRole("group", { name: /^ally:2/ });
    await user.hover(first);
    expect(screen.getByRole("dialog", { name: /味方A/ })).toBeInTheDocument();
    // 猶予（150ms）より短くBを横切り、盤面の外へ出る
    await user.unhover(first);
    await user.hover(second);
    await user.unhover(second);
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    expect(openPanel()).toBeNull();
  });

  it("UI-CT-211: 差し込み口を渡すとパネルがその中に通常の要素として描かれ（盤面の子でない）、列・陣営で置き場所を変えず、Escはパネルの中からも効き、style属性を持つ要素が無い", async () => {
    const user = userEvent.setup();
    // 右の列の先頭の差し込み口（ActionTraceSectionが用意する）を模す
    const slot = document.createElement("div");
    document.body.append(slot);
    try {
      const { container } = render(<TraceBoard view={DETAIL_VIEW} detailSlot={slot} />);
      const board = container.querySelector("[data-trace-board]")!;

      for (const name of ["味方A", "ally:2", "敵C"]) {
        await user.click(detailButton(name));
        const panel = screen.getByRole("dialog");
        expect(panel.parentElement).toBe(slot);
        expect(board).not.toContainElement(panel);
        expect(panel.className).not.toMatch(/over(Enemy|Ally)|place(Left|Right)/);
        expect(container.querySelectorAll("[style]")).toHaveLength(0);
        expect(slot.querySelectorAll("[style]")).toHaveLength(0);
        await user.click(detailButton(name));
      }

      // パネルの中にフォーカスがあってもEscで閉じ、操作要素へ戻る
      await user.click(detailButton("味方A"));
      await user.click(
        within(screen.getByRole("dialog")).getByRole("region", { name: "詳細の内容" }),
      );
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(detailButton("味方A")).toHaveFocus();
    } finally {
      slot.remove();
    }
  });
});
