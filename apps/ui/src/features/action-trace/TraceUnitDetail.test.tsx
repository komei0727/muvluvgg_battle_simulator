import { cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { TraceStatView, TraceUnitCardView, TraceUnitDetailView } from "./trace-board-view.js";
import { TraceBoard } from "./TraceBoard.js";

// 01_UI要求・画面設計.md §8.10「ユニットの詳細」。表示する値は投影済みのものを読むだけで、
// 部品は数値の書式だけを持つ。

function stat(
  field: TraceStatView["field"],
  overrides: Partial<TraceStatView> = {},
): TraceStatView {
  return {
    field,
    base: 100,
    effective: 100,
    breakdownUnknown: false,
    delta: 0,
    contributions: [],
    ...overrides,
  };
}

const STATS: readonly TraceStatView[] = [
  stat("attack", {
    base: 1000,
    effective: 1250,
    delta: 250,
    contributions: [
      {
        kind: "EFFECT",
        key: "effect-1",
        label: "攻撃力アップ",
        logicalName: "EFF_ATTACK_UP",
        amount: 300,
      },
      { kind: "EFFECT", key: "effect-2", label: "EFF_ATTACK_DOWN", amount: -50 },
    ],
  }),
  stat("defense", { base: 500, effective: 500 }),
  stat("criticalRate", { base: 40, effective: 40 }),
  stat("actionSpeed", { base: 120, effective: 120 }),
  stat("affinityBonus", { base: 20, effective: 20 }),
  stat("criticalDamageBonus", { base: 50, effective: 50 }),
  stat("maximumHp", { base: 5000, effective: 5000 }),
];

function detail(overrides: Partial<TraceUnitDetailView> = {}): TraceUnitDetailView {
  return {
    battleUnitId: "ally:1",
    displayName: "【先駆】味方A",
    side: "ALLY",
    column: 0,
    row: "FRONT",
    hp: { current: 3500, maximum: 5000 },
    shield: 300,
    stats: STATS,
    effects: [],
    ...overrides,
  };
}

function card(view: TraceUnitDetailView): TraceUnitCardView {
  return {
    battleUnitId: view.battleUnitId,
    side: view.side,
    column: view.column,
    row: view.row,
    displayName: view.displayName,
    name: view.displayName.replace(/^【[^】]*】/, ""),
    hp: { before: view.hp.current, after: view.hp.current, maximum: view.hp.maximum },
    shield: { before: view.shield, after: view.shield },
    chips: [],
    roles: { actor: false, activator: false, target: false },
    defeated: false,
    detail: view,
  };
}

async function openDetail(view: TraceUnitDetailView) {
  const user = userEvent.setup();
  render(<TraceBoard view={{ units: [card(view)], arrows: [] }} timeLabel="T3・行動5の後" />);
  await user.hover(screen.getByRole("group", { name: new RegExp(`^${view.displayName}`) }));
  return screen.getByRole("dialog", { name: new RegExp(view.displayName) });
}

function statRow(panel: HTMLElement, name: string): HTMLElement {
  return within(panel).getByRole("row", { name });
}

describe("TraceUnitDetail", () => {
  it("shows fractional combat values and deltas without rounding them to integers", async () => {
    const panel = await openDetail(
      detail({
        stats: [
          stat("attack", {
            base: 100,
            effective: 100.4,
            delta: 100.4 - 100,
            contributions: [
              { kind: "EFFECT", key: "effect-1", label: "攻撃力アップ", amount: 0.4 },
            ],
          }),
          stat("criticalRate", { base: 40, effective: 40.25, delta: 0.25 }),
        ],
      }),
    );
    expect(
      within(statRow(panel, "攻撃力"))
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["100", "+0.4", "100.4"]);
    expect(within(panel).getByRole("row", { name: "攻撃力アップ +0.4" })).toBeInTheDocument();
    expect(
      within(statRow(panel, "会心率"))
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["40.0%", "+0.25%", "40.25%"]);
  });

  it("UI-CT-206: カードにホバーすると詳細パネルが開き、ヘッダー・7項目のステータス（基本／増減／実効と展開済みの内訳）・効果の欄がこの順で出る", async () => {
    const panel = await openDetail(
      detail({
        effects: [
          {
            key: "effect-1",
            kind: "BUFF",
            label: "攻撃力アップ",
            ineffective: false,
            nonStat: false,
          },
        ],
      }),
    );
    // ヘッダー: 表示名の全文（2段）、陣営と位置、HP・シールド、時点
    expect(within(panel).getByText("【先駆】")).toBeInTheDocument();
    expect(within(panel).getByText("味方A")).toBeInTheDocument();
    expect(within(panel).getByText("味方 前衛1")).toBeInTheDocument();
    expect(within(panel).getByText("HP 3,500 / 5,000")).toBeInTheDocument();
    expect(within(panel).getByText("シールド 300")).toBeInTheDocument();
    expect(within(panel).getByText("T3・行動5の後")).toBeInTheDocument();

    const table = within(panel).getByRole("table", { name: "ステータス" });
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((header) => header.textContent);
    expect(headers).toEqual(["項目", "基本", "増減", "実効"]);
    const rows = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.getAttribute("aria-label") ?? row.textContent);
    expect(rows).toEqual([
      "攻撃力",
      "攻撃力アップ +300",
      "EFF_ATTACK_DOWN −50",
      "防御力",
      "会心率",
      "行動速度",
      "属性ボーナス",
      "会心ダメージ",
      "最大HP",
    ]);
    const attack = statRow(table, "攻撃力");
    expect(
      within(attack)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["1,000", "+250", "1,250"]);
    // 論理名はツールチップにだけ残す
    const contribution = within(table).getByRole("row", { name: "攻撃力アップ +300" });
    expect(within(contribution).getByText("攻撃力アップ")).toHaveAttribute(
      "title",
      "EFF_ATTACK_UP",
    );
    // パーセントの項目は小数1桁のパーセント、増減の無い項目は±0
    expect(
      within(statRow(table, "会心率"))
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["40.0%", "±0", "40.0%"]);

    const effects = within(panel).getByRole("list", { name: "効果" });
    expect(table.compareDocumentPosition(effects) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(panel).getByText("効果（1）")).toBeInTheDocument();
  });

  it("UI-CT-207: 戦術演習の敵ではブレイク数とブレイク強化の内訳が出て、0回でも「ブレイク 0」が出る。通常戦闘ではブレイク数が出ず、内訳不明の項目は増減が「不明」になり注記が出る", async () => {
    const enemy = detail({
      battleUnitId: "enemy:1",
      displayName: "【演習】敵C",
      side: "ENEMY",
      breakCount: 3,
      stats: [
        stat("attack", {
          base: 1000,
          effective: 1300,
          delta: 300,
          contributions: [
            { kind: "BREAK_ENHANCEMENT", key: "break", amount: 200 },
            { kind: "EFFECT", key: "effect-1", label: "攻撃力アップ", amount: 100 },
          ],
        }),
        stat("maximumHp", {
          base: 5000,
          effective: 6000,
          breakdownUnknown: true,
          contributions: [],
        }),
      ],
    });
    const panel = await openDetail(enemy);
    expect(within(panel).getByText("ブレイク 3")).toBeInTheDocument();
    const breakRow = within(panel).getByRole("row", { name: "ブレイク強化 +200" });
    const effectRow = within(panel).getByRole("row", { name: "攻撃力アップ +100" });
    expect(breakRow.className).not.toBe(effectRow.className);
    expect(
      within(statRow(panel, "最大HP"))
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["5,000", "不明", "6,000"]);
    expect(within(panel).getByText(/内訳を求められない/)).toBeInTheDocument();
    cleanup();

    // 一度もブレイクしていない演習の敵
    const fresh = await openDetail(
      detail({ battleUnitId: "enemy:1", displayName: "【演習】敵C", side: "ENEMY", breakCount: 0 }),
    );
    expect(within(fresh).getByText("ブレイク 0")).toBeInTheDocument();
    expect(within(fresh).queryByText(/内訳を求められない/)).toBeNull();
    cleanup();

    // 通常戦闘
    const normal = await openDetail(detail());
    expect(within(normal).queryByText(/ブレイク/)).toBeNull();
  });

  it("UI-CT-208: 効果の欄が効果・マーカー・チャージの名前を省略せずに区分・付与元・残り時間やスタック数・チャージの状態とともに出し、次点と「ステータス以外の効果」を注記する", async () => {
    const panel = await openDetail(
      detail({
        effects: [
          {
            key: "effect-1",
            kind: "BUFF",
            label: "とても長い名前の攻撃力アップ効果（重複なし）",
            logicalName: "EFF_LONG_ATTACK_UP",
            source: "【先駆】味方A",
            remaining: "2T",
            ineffective: false,
            nonStat: false,
          },
          {
            key: "effect-2",
            kind: "DEBUFF",
            label: "被ダメージ増加",
            source: "メモリー（敵）",
            ineffective: false,
            nonStat: true,
          },
          {
            key: "effect-3",
            kind: "BUFF",
            label: "弱い攻撃力アップ",
            source: "【先駆】味方A",
            remaining: "1T",
            ineffective: true,
            nonStat: false,
          },
          {
            key: "marker-1",
            kind: "MARKER",
            label: "MARKER_FOCUS",
            source: "【演習】敵C",
            remaining: "×3",
            ineffective: false,
            nonStat: false,
          },
          {
            key: "charge-1",
            kind: "CHARGE",
            label: "チャージ攻撃",
            logicalName: "SKL_CHARGE",
            chargeStatus: "RELEASE_READY",
            ineffective: false,
            nonStat: false,
          },
        ],
      }),
    );
    const list = within(panel).getByRole("list", { name: "効果" });
    const items = within(list).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "バフとても長い名前の攻撃力アップ効果（重複なし）付与元 【先駆】味方A残り2T",
      "デバフ被ダメージ増加付与元 メモリー（敵）ステータス以外の効果",
      "バフ弱い攻撃力アップ付与元 【先駆】味方A残り1T次点",
      "マーカーMARKER_FOCUS付与元 【演習】敵C×3",
      "チャージチャージ攻撃解放待ち",
    ]);
    expect(within(items[0]!).getByText(/^とても長い名前/)).toHaveAttribute(
      "title",
      "EFF_LONG_ATTACK_UP",
    );
    expect(within(items[4]!).getByText("チャージ攻撃")).toHaveAttribute("title", "SKL_CHARGE");
    expect(items[2]!.className).toMatch(/ineffective/);
    expect(within(panel).getByText("効果（5）")).toBeInTheDocument();
    cleanup();

    const empty = await openDetail(detail());
    expect(within(empty).getByText("付いている効果はありません")).toBeInTheDocument();
    expect(within(empty).getByText("効果（0）")).toBeInTheDocument();
  });
});
