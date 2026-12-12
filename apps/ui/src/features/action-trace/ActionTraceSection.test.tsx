import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createActionTraceResponse, TRACE_ROSTER } from "../../test/action-trace-response.js";
import { buildRosterIndex } from "../details/event-presentation.js";
import { ActionTraceSection } from "./ActionTraceSection.js";
import type { TraceBoardView, TraceUnitCardView } from "./trace-board-view.js";
import { TraceBoard } from "./TraceBoard.js";
import { createEffectLabeler } from "../../lib/effect-display-label.js";

const ROSTER = buildRosterIndex(TRACE_ROSTER);

function renderSection(response = createActionTraceResponse()) {
  return render(<ActionTraceSection response={response} roster={ROSTER} />);
}

function position(): string {
  return screen.getByRole("status", { name: "現在位置" }).textContent ?? "";
}

function stepList() {
  return screen.getByRole("list", { name: "処理の一覧" });
}

function stepRows() {
  return within(stepList()).getAllByRole("button");
}

function skillRowLabels(focus: HTMLElement): readonly (string | null)[] {
  return within(within(focus).getByRole("list", { name: "スキルの発動" }))
    .getAllByRole("button")
    .map((row) => row.getAttribute("aria-label"));
}

function card(name: RegExp) {
  return screen.getByRole("group", { name });
}

async function goToSegment(user: ReturnType<typeof userEvent.setup>, index: number) {
  for (let count = 0; count < index; count += 1) {
    await user.click(screen.getByRole("button", { name: "1単位進む" }));
  }
}

afterEach(() => {
  vi.useRealTimers();
});

describe("ActionTraceSection", () => {
  it("UI-CT-177: ヒットのある行動で行動者に「行動中」、対象に「対象」が付き、対象にダメージ合計と会心・シールド吸収、HPバーに減った分が残る", async () => {
    const user = userEvent.setup();
    renderSection();
    await goToSegment(user, 2);

    expect(position()).toMatch(/ターン 1/);
    expect(position()).toMatch(/行動 3 \/ 8/);
    expect(card(/^【先駆】味方A.*行動中/)).toBeInTheDocument();
    const target = card(/^敵C.*対象/);
    expect(within(target).getByText("−1,800")).toBeInTheDocument();
    expect(within(target).getByText("会心")).toBeInTheDocument();
    expect(within(target).getByText(/盾 −300/)).toBeInTheDocument();
    expect(within(target).getByRole("img", { name: /HP 3,500 \/ 5,000/ })).toBeInTheDocument();
  });

  it("UI-CT-178: 回復・効果の付与と解除・撃破・AP/PPの消費が区別して示される", async () => {
    const user = userEvent.setup();
    renderSection();
    await goToSegment(user, 3);

    const healed = card(/^敵C/);
    expect(within(healed).getByText("+500")).toBeInTheDocument();
    const removed = within(healed).getByRole("listitem", { name: /EFF_GUARD/ });
    expect(removed.getAttribute("aria-label")).toMatch(/解除/);

    await user.click(screen.getByRole("button", { name: "1単位戻る" }));
    const applied = within(card(/^敵C/)).getByRole("listitem", { name: /EFF_GUARD/ });
    expect(applied.getAttribute("aria-label")).toMatch(/付与/);
    expect(
      within(card(/^敵D/)).getByRole("img", { name: /PP 1 \/ 3（1消費）/ }),
    ).toBeInTheDocument();
    expect(
      within(card(/^【先駆】味方A/)).getByRole("img", { name: /AP 1 \/ 3（2消費）/ }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "末尾へ" }));
    await user.click(screen.getByRole("button", { name: "1単位戻る" }));
    expect(card(/^敵C.*撃破/)).toBeInTheDocument();
  });

  it("UI-CT-179: 割り込みPSの行が字下げされ「割り込み」と示され、PS発動者に「PS発動」が付く。メモリー発動はメモリー（陣営）と出る", async () => {
    const user = userEvent.setup();
    renderSection();
    await goToSegment(user, 2);

    const interrupt = stepRows().find((row) => /PASSIVE_ACTIVATED/.test(row.textContent ?? ""));
    expect(interrupt).toBeDefined();
    expect(within(interrupt!).getByText("割り込み")).toBeInTheDocument();
    expect(interrupt!.closest("li")?.className).toMatch(/depth1/);
    expect(card(/^敵D.*PS発動/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "1単位進む" }));
    const memory = stepRows().find((row) => /MEMORY_TRIGGERED/.test(row.textContent ?? ""));
    expect(within(memory!).getByText("メモリー（味方）")).toBeInTheDocument();
    expect(within(memory!).getByText("割り込み")).toBeInTheDocument();
  });

  it("UI-CT-180: ヒットの行に計算過程の項目とシールド吸収・HPダメージの内訳が出て、payloadに無い項目は出ない", async () => {
    const user = userEvent.setup();
    renderSection();
    await goToSegment(user, 2);

    const hit = stepRows().find((row) => /HIT_CONFIRMED/.test(row.textContent ?? ""))!;
    const terms = within(hit).getByRole("list", { name: "計算過程" });
    expect(
      within(terms)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["攻撃力1,000", "実効防御200", "スキル威力1.5", "会心倍率1.5", "計算ダメージ1,800"]);
    const breakdown = within(hit).getByRole("list", { name: "内訳" });
    expect(
      within(breakdown)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["シールド吸収 300", "HPダメージ 1,500"]);
    expect(within(hit).queryByText(/属性倍率/)).toBeNull();
    expect(within(hit).queryByText(/サブユニット/)).toBeNull();
  });

  it("UI-CT-181: 進む・戻る・N単位・先頭・末尾で位置表示・盤面・処理の一覧が切り替わり、端のボタンが無効になる。処理単位では現在の行が強調され、まだ起きていない行が薄く出る", async () => {
    const user = userEvent.setup();
    renderSection();

    expect(position()).toMatch(/行動 1 \/ 8/);
    expect(screen.getByRole("button", { name: "先頭へ" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "1単位戻る" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("button", { name: "5単位戻る" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "5単位進む" }));
    expect(position()).toMatch(/行動 6 \/ 8/);
    expect(position()).toMatch(/ターン 2/);

    await user.click(screen.getByRole("button", { name: "末尾へ" }));
    expect(position()).toMatch(/行動 8 \/ 8/);
    expect(screen.getByRole("button", { name: "1単位進む" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    // 無効のボタンは押しても動かない
    await user.click(screen.getByRole("button", { name: "1単位進む" }));
    expect(position()).toMatch(/行動 8 \/ 8/);

    await user.click(screen.getByRole("button", { name: "先頭へ" }));
    expect(position()).toMatch(/行動 1 \/ 8/);
    await goToSegment(user, 2);

    await user.click(screen.getByRole("button", { name: "処理" }));
    expect(screen.getByRole("button", { name: "処理" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "先頭へ" }));
    await goToSegment(user, 4);
    // 区間0・1は1ステップずつなので、4回進むと区間2（味方Aの行動）の3ステップ目
    expect(position()).toMatch(/行動 3 \/ 8/);
    expect(position()).toMatch(/処理 3 \//);
    const rows = within(stepList()).getAllByRole("listitem");
    expect(rows[2]).toHaveAttribute("aria-current", "step");
    expect(rows[2]?.className).toMatch(/current/);
    expect(rows[3]?.className).toMatch(/upcoming/);
    expect(rows[0]?.className).not.toMatch(/upcoming/);

    await user.click(screen.getByRole("button", { name: "ターン" }));
    await user.click(screen.getByRole("button", { name: "1単位進む" }));
    expect(position()).toMatch(/ターン 2/);
    expect(position()).toMatch(/行動 6 \/ 8/);
  });

  it("keeps 先頭へ／末尾へ enabled until the real edges even where a single unit cannot move", async () => {
    const user = userEvent.setup();
    renderSection();

    await user.click(screen.getByRole("button", { name: "ターン" }));
    await user.click(screen.getByRole("button", { name: "1単位進む" }));
    await user.click(screen.getByRole("button", { name: "1単位進む" }));
    expect(position()).toMatch(/行動 6 \/ 8/);
    expect(screen.getByRole("button", { name: "1単位進む" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("button", { name: "末尾へ" })).not.toHaveAttribute("aria-disabled");
    await user.click(screen.getByRole("button", { name: "末尾へ" }));
    expect(position()).toMatch(/行動 8 \/ 8/);

    await user.click(screen.getByRole("button", { name: "行動" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "追跡" }), "ALLY");
    await user.click(screen.getByRole("button", { name: "先頭へ" }));
    await user.click(screen.getByRole("button", { name: "1単位進む" }));
    expect(position()).toMatch(/行動 3 \/ 8/);
    expect(screen.getByRole("button", { name: "1単位戻る" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("button", { name: "先頭へ" })).not.toHaveAttribute("aria-disabled");
    await user.click(screen.getByRole("button", { name: "先頭へ" }));
    expect(position()).toMatch(/行動 1 \/ 8/);
  });

  it("UI-CT-182: 領域の中のキー操作で移動・再生でき、selectにフォーカスがある間はキーを奪わない", async () => {
    const user = userEvent.setup();
    renderSection();
    const forward = screen.getByRole("button", { name: "1単位進む" });
    forward.focus();

    await user.keyboard("{ArrowRight}");
    expect(position()).toMatch(/行動 2 \/ 8/);
    await user.keyboard("{Shift>}{ArrowRight}{/Shift}");
    expect(position()).toMatch(/行動 7 \/ 8/);
    await user.keyboard("{ArrowLeft}");
    expect(position()).toMatch(/行動 6 \/ 8/);
    await user.keyboard("{End}");
    expect(position()).toMatch(/行動 8 \/ 8/);
    await user.keyboard("{Home}");
    expect(position()).toMatch(/行動 1 \/ 8/);

    // ボタンにフォーカスがある間、Spaceはボタン自身のもの。領域の他の場所ではSpaceで再生する
    const region = screen.getByRole("region", { name: "行動トレースの再生" });
    fireEvent.keyDown(region, { key: " " });
    expect(screen.getByRole("button", { name: "停止" })).toBeInTheDocument();
    fireEvent.keyDown(region, { key: " " });
    expect(screen.getByRole("button", { name: "再生" })).toBeInTheDocument();

    const follow = screen.getByRole("combobox", { name: "追跡" });
    follow.focus();
    await user.keyboard("{ArrowRight}");
    expect(position()).toMatch(/行動 1 \/ 8/);
  });

  it("UI-CT-183: 再生で一定間隔ごとに1単位進み、末尾で止まる。他の操作で再生が止まる", () => {
    vi.useFakeTimers();
    renderSection();

    fireEvent.click(screen.getByRole("button", { name: "再生" }));
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(position()).toMatch(/行動 2 \/ 8/);
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(position()).toMatch(/行動 4 \/ 8/);

    fireEvent.click(screen.getByRole("button", { name: "1単位戻る" }));
    expect(screen.getByRole("button", { name: "再生" })).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(position()).toMatch(/行動 3 \/ 8/);

    fireEvent.click(screen.getByRole("button", { name: "再生" }));
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(position()).toMatch(/行動 8 \/ 8/);
    expect(screen.getByRole("button", { name: "再生" })).toBeInTheDocument();
  });

  it("UI-CT-184: タイムライン・行動順・処理の一覧の行を押すとその時点へ移り、追跡で除外される区間が薄く出る", async () => {
    const user = userEvent.setup();
    renderSection();
    const timeline = screen.getByRole("navigation", { name: "タイムライン" });

    await user.click(within(timeline).getByRole("button", { name: /ターン2 【先駆】味方A/ }));
    expect(position()).toMatch(/行動 7 \/ 8/);
    expect(within(timeline).getByRole("button", { name: /ターン2 【先駆】味方A/ })).toHaveAttribute(
      "aria-current",
      "step",
    );
    expect(
      within(timeline).getByRole("button", { name: /ターン2 【先駆】味方A.*撃破あり/ }),
    ).toBeInTheDocument();

    await user.click(within(timeline).getByRole("button", { name: /ターン1 敵D/ }));
    const order = screen.getByRole("navigation", { name: "行動順" });
    expect(
      within(order)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([expect.stringMatching(/味方A/), expect.stringMatching(/敵D/)]);
    await user.click(within(order).getByRole("button", { name: /味方A/ }));
    expect(position()).toMatch(/行動 3 \/ 8/);

    const hit = stepRows().find((row) => /HIT_CONFIRMED/.test(row.textContent ?? ""))!;
    await user.click(hit);
    expect(screen.getByRole("button", { name: "処理" })).toHaveAttribute("aria-pressed", "true");
    expect(position()).toMatch(/処理 4 \//);

    await user.selectOptions(screen.getByRole("combobox", { name: "追跡" }), "ALLY");
    const enemyTick = within(timeline).getByRole("button", { name: /ターン1 敵D/ });
    expect(enemyTick.className).toMatch(/dim/);
    expect(
      within(timeline).getByRole("button", { name: /ターン1 【先駆】味方A/ }).className,
    ).not.toMatch(/dim/);
  });

  it("UI-CT-185: 変化の表に範囲内で変化したユニットだけが出て、変化が無い範囲ではその旨を出す", async () => {
    const user = userEvent.setup();
    renderSection();
    await goToSegment(user, 2);

    const table = screen.getByRole("table", { name: "変化の表" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((row) => within(row).getAllByRole("cell")[0]?.textContent)).toEqual([
      "【先駆】味方A",
      "敵C",
      "敵D",
    ]);
    expect(within(rows[1]!).getByText(/5,000 → 3,500/)).toBeInTheDocument();
    expect(within(rows[1]!).getByText(/シールド 300 → 0/)).toBeInTheDocument();
    expect(within(rows[1]!).getByText(/\+EFF_GUARD/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "先頭へ" }));
    expect(screen.queryByRole("table", { name: "変化の表" })).toBeNull();
    expect(screen.getByText("この範囲では状態が変化しません。")).toBeInTheDocument();
  });

  it("UI-CT-187: 再実行で応答が変わると、位置が先頭・再生が停止に戻る", async () => {
    const user = userEvent.setup();
    const { rerender } = renderSection(createActionTraceResponse("battle-1"));
    await goToSegment(user, 3);
    await user.click(screen.getByRole("button", { name: "再生" }));
    expect(position()).toMatch(/行動 4 \/ 8/);

    rerender(
      <ActionTraceSection response={createActionTraceResponse("battle-2")} roster={ROSTER} />,
    );
    expect(position()).toMatch(/行動 1 \/ 8/);
    expect(screen.getByRole("button", { name: "再生" })).toBeInTheDocument();
  });

  it("UI-CT-219: 効果を選ぶと注目の一覧に付与・終了の行が時点つきで出て、その区間のタイムラインの目盛りに印が付き、盤面の注目中の効果の印が強調される。注目なしでは印も行も出ない", async () => {
    const user = userEvent.setup();
    renderSection();
    const focus = screen.getByRole("region", { name: "注目" });
    const timeline = screen.getByRole("navigation", { name: "タイムライン" });
    const select = within(focus).getByRole("combobox", { name: "注目する効果" });
    expect(select).toHaveValue("");
    expect(within(focus).queryAllByRole("button", { name: /^T\d/ })).toEqual([]);
    expect(within(timeline).queryByRole("button", { name: /注目/ })).toBeNull();

    expect(
      within(select)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["注目なし", "EFF_GUARD"]);
    expect(within(select).getByRole("group", { name: "付与元 敵D" })).toBeInTheDocument();
    await user.selectOptions(select, "EFF_GUARD");

    expect(within(focus).getByText(/保持 敵C/)).toBeInTheDocument();
    expect(within(focus).getByText(/付与元 敵D/)).toBeInTheDocument();
    expect(
      within(focus)
        .getAllByRole("button", { name: /^T\d/ })
        .map((row) => row.getAttribute("aria-label")),
    ).toEqual(["T1・行動1 付与", "T1・行動2 失効・解除"]);
    expect(
      within(timeline).getByRole("button", { name: /ターン1 【先駆】味方A.*注目: 付与/ }),
    ).toBeInTheDocument();
    expect(
      within(timeline).getByRole("button", { name: /ターン1 敵D.*注目: 終了/ }),
    ).toBeInTheDocument();

    await goToSegment(user, 2);
    expect(within(card(/敵C/)).getByLabelText(/EFF_GUARD.*注目中/)).toBeInTheDocument();
  });

  it("UI-CT-220: 注目の一覧の行を押すと処理単位でその時点へ移り、今いる位置の行だけがaria-currentを持つ", async () => {
    const user = userEvent.setup();
    renderSection();
    const focus = screen.getByRole("region", { name: "注目" });
    await user.selectOptions(
      within(focus).getByRole("combobox", { name: "注目する効果" }),
      "EFF_GUARD",
    );

    await user.click(within(focus).getByRole("button", { name: "T1・行動2 失効・解除" }));
    expect(position()).toMatch(/行動 4 \/ 8/);
    expect(screen.getByRole("button", { name: "処理" })).toHaveAttribute("aria-pressed", "true");
    const current = within(stepList())
      .getAllByRole("listitem")
      .find((row) => row.getAttribute("aria-current") === "step");
    expect(current?.textContent).toMatch(/EFFECT_REMOVED.*#17/);
    expect(within(focus).getByRole("button", { name: "T1・行動2 失効・解除" })).toHaveAttribute(
      "aria-current",
      "step",
    );
    expect(within(focus).getByRole("button", { name: "T1・行動1 付与" })).not.toHaveAttribute(
      "aria-current",
    );
  });

  it("UI-CT-221: 再実行で応答が変わると注目が解除され、注目する効果のselect上の←→では時点が動かない", async () => {
    const user = userEvent.setup();
    const { rerender } = renderSection(createActionTraceResponse("battle-1"));
    const select = screen.getByRole("combobox", { name: "注目する効果" });
    await user.selectOptions(select, "EFF_GUARD");
    fireEvent.keyDown(select, { key: "ArrowRight" });
    expect(position()).toMatch(/行動 1 \/ 8/);

    rerender(
      <ActionTraceSection response={createActionTraceResponse("battle-2")} roster={ROSTER} />,
    );
    expect(screen.getByRole("combobox", { name: "注目する効果" })).toHaveValue("");
    expect(
      within(screen.getByRole("navigation", { name: "タイムライン" })).queryByRole("button", {
        name: /注目/,
      }),
    ).toBeNull();
  });

  it("UI-CT-223: 注目カードを効果からスキルへ切り替えると、全員・全部でメモリーを除く全ての発動が開始順に並び、効果の印と盤面の強調が消える。効果へ戻すと選んでいた効果の注目に戻る", async () => {
    const user = userEvent.setup();
    renderSection();
    const focus = screen.getByRole("region", { name: "注目" });
    const timeline = screen.getByRole("navigation", { name: "タイムライン" });
    const effectMode = within(focus).getByRole("button", { name: "効果" });
    const skillMode = within(focus).getByRole("button", { name: "スキル" });
    expect(effectMode).toHaveAttribute("aria-pressed", "true");
    expect(skillMode).toHaveAttribute("aria-pressed", "false");
    await user.selectOptions(
      within(focus).getByRole("combobox", { name: "注目する効果" }),
      "EFF_GUARD",
    );
    await goToSegment(user, 2);
    expect(within(card(/敵C/)).getByLabelText(/EFF_GUARD.*注目中/)).toBeInTheDocument();

    await user.click(skillMode);
    expect(skillMode).toHaveAttribute("aria-pressed", "true");
    expect(within(focus).queryByRole("combobox", { name: "注目する効果" })).toBeNull();
    expect(within(focus).getByRole("group", { name: "ユニット（全員）" })).toBeInTheDocument();
    expect(within(focus).getByRole("group", { name: "スキル（全部）" })).toBeInTheDocument();
    expect(within(focus).queryAllByRole("checkbox", { checked: true })).toEqual([]);
    expect(skillRowLabels(focus)).toEqual([
      "T1・行動1 【先駆】味方A-SKL_ALLY_AS 解決中",
      "T1・行動1 敵D-SKL_ENEMY_PS 割り込み PS 解決中",
      "T1・行動2 敵D-SKL_ENEMY_HEAL 解決中",
      "T2・行動1 【先駆】味方A-SKL_ALLY_AS 解決中",
    ]);
    expect(within(timeline).queryByRole("button", { name: /注目/ })).toBeNull();
    expect(within(card(/敵C/)).queryByLabelText(/注目中/)).toBeNull();

    await user.click(effectMode);
    expect(within(focus).getByRole("combobox", { name: "注目する効果" })).toHaveValue("EFF_GUARD");
    expect(within(timeline).getAllByRole("button", { name: /注目: / })).toHaveLength(2);
  });

  it("UI-CT-224: ユニット・スキルを複数選ぶと同じ側の中はどれか・ユニットとスキルの間はANDで一覧とタイムラインの印が変わり、スキルの選択肢は選んだユニットのどれかが発動したものだけになる。ユニットを外すとそのユニットだけが発動したスキルの選択が外れる。再実行で応答が変わると絞り込みが解除される", async () => {
    const user = userEvent.setup();
    const { rerender } = renderSection(createActionTraceResponse("battle-1"));
    const focus = screen.getByRole("region", { name: "注目" });
    const timeline = screen.getByRole("navigation", { name: "タイムライン" });
    await user.click(within(focus).getByRole("button", { name: "スキル" }));
    const units = () => within(focus).getByRole("group", { name: /^ユニット/ });
    const skills = () => within(focus).getByRole("group", { name: /^スキル/ });
    const names = (group: HTMLElement) =>
      within(group)
        .getAllByRole("checkbox")
        .map((checkbox) => checkbox.closest("label")?.textContent);
    expect(names(units())).toEqual(["味方 【先駆】味方A", "敵 敵D"]);

    await user.click(within(units()).getByRole("checkbox", { name: "敵 敵D" }));
    expect(units()).toHaveAccessibleName("ユニット（1／2）");
    expect(names(skills())).toEqual(["敵D-SKL_ENEMY_HEAL", "敵D-SKL_ENEMY_PS"]);
    expect(skillRowLabels(focus)).toEqual([
      "T1・行動1 敵D-SKL_ENEMY_PS 割り込み PS 解決中",
      "T1・行動2 敵D-SKL_ENEMY_HEAL 解決中",
    ]);
    expect(within(timeline).getAllByRole("button", { name: /注目: 発動/ })).toHaveLength(2);
    expect(
      within(timeline).getByRole("button", { name: /ターン1 【先駆】味方A.*注目: 発動/ }),
    ).toBeInTheDocument();

    await user.click(within(skills()).getByRole("checkbox", { name: "敵D-SKL_ENEMY_PS" }));
    expect(skills()).toHaveAccessibleName("スキル（1／2）");
    expect(skillRowLabels(focus)).toEqual(["T1・行動1 敵D-SKL_ENEMY_PS 割り込み PS 解決中"]);
    expect(within(timeline).getAllByRole("button", { name: /注目: 発動/ })).toHaveLength(1);

    // 2体目のユニットを足しても、スキルとの間はANDのまま
    await user.click(within(units()).getByRole("checkbox", { name: "味方 【先駆】味方A" }));
    expect(names(skills())).toEqual([
      "【先駆】味方A-SKL_ALLY_AS",
      "敵D-SKL_ENEMY_HEAL",
      "敵D-SKL_ENEMY_PS",
    ]);
    expect(skillRowLabels(focus)).toEqual(["T1・行動1 敵D-SKL_ENEMY_PS 割り込み PS 解決中"]);
    expect(within(timeline).getAllByRole("button", { name: /注目: 発動/ })).toHaveLength(1);

    await user.click(within(skills()).getByRole("checkbox", { name: "【先駆】味方A-SKL_ALLY_AS" }));
    expect(skillRowLabels(focus)).toEqual([
      "T1・行動1 【先駆】味方A-SKL_ALLY_AS 解決中",
      "T1・行動1 敵D-SKL_ENEMY_PS 割り込み PS 解決中",
      "T2・行動1 【先駆】味方A-SKL_ALLY_AS 解決中",
    ]);
    // 印は一致した発動のある区間（ターン1・ターン2の味方Aの行動）にだけ付き、敵Dの行動の区間には付かない
    const marked = within(timeline).getAllByRole("button", { name: /注目: 発動/ });
    expect(marked).toHaveLength(2);
    expect(marked[0]).toHaveAccessibleName(/ターン1 【先駆】味方A/);
    expect(marked[1]).toHaveAccessibleName(/ターン2 【先駆】味方A/);
    expect(within(timeline).getByRole("button", { name: /ターン1 敵D/ })).not.toHaveAccessibleName(
      /注目/,
    );

    // 敵Dを外すと、敵Dだけが発動したスキルの選択だけが外れる
    await user.click(within(units()).getByRole("checkbox", { name: "敵 敵D" }));
    expect(names(skills())).toEqual(["【先駆】味方A-SKL_ALLY_AS"]);
    expect(
      within(skills()).getByRole("checkbox", { name: "【先駆】味方A-SKL_ALLY_AS" }),
    ).toBeChecked();
    expect(skillRowLabels(focus)).toHaveLength(2);

    rerender(
      <ActionTraceSection response={createActionTraceResponse("battle-2")} roster={ROSTER} />,
    );
    expect(units()).toHaveAccessibleName("ユニット（全員）");
    expect(within(focus).queryAllByRole("checkbox", { checked: true })).toEqual([]);
    expect(skillRowLabels(focus)).toHaveLength(4);
    expect(within(timeline).queryByRole("button", { name: /注目/ })).toBeNull();
  });

  it("UI-CT-230: リセットでユニットとスキルの選択を一括で外し、全員・全部の一覧へ戻って印が消える。何も選んでいないときリセットは押しても何も起きず、キーボードで押した後もフォーカスがリセットに残って←→で時点を動かせる", async () => {
    const user = userEvent.setup();
    renderSection();
    const focus = screen.getByRole("region", { name: "注目" });
    const timeline = screen.getByRole("navigation", { name: "タイムライン" });
    await user.click(within(focus).getByRole("button", { name: "スキル" }));
    const reset = within(focus).getByRole("button", { name: "リセット" });
    expect(reset).toHaveAttribute("aria-disabled", "true");

    await user.click(within(focus).getByRole("checkbox", { name: "敵 敵D" }));
    await user.click(within(focus).getByRole("checkbox", { name: "敵D-SKL_ENEMY_HEAL" }));
    expect(skillRowLabels(focus)).toHaveLength(1);
    expect(reset).not.toHaveAttribute("aria-disabled");

    reset.focus();
    await user.keyboard("{Enter}");
    expect(within(focus).queryAllByRole("checkbox", { checked: true })).toEqual([]);
    expect(within(focus).getByRole("group", { name: "ユニット（全員）" })).toBeInTheDocument();
    expect(within(focus).getByRole("group", { name: "スキル（全部）" })).toBeInTheDocument();
    expect(skillRowLabels(focus)).toHaveLength(4);
    expect(within(timeline).queryByRole("button", { name: /注目/ })).toBeNull();
    expect(reset).toHaveAttribute("aria-disabled", "true");
    // 押せなくなったリセットからフォーカスがbodyへ落ちると、行動トレースのキー操作が効かなくなる
    expect(reset).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(position()).toMatch(/行動 2 \/ 8/);

    await user.click(reset);
    expect(skillRowLabels(focus)).toHaveLength(4);
  });

  it("UI-CT-231: スキルの注目のチェックボックス上では、Spaceはチェックの切り替えだけに使われて再生が始まらず、←→で時点が動かない", async () => {
    const user = userEvent.setup();
    renderSection();
    const focus = screen.getByRole("region", { name: "注目" });
    await user.click(within(focus).getByRole("button", { name: "スキル" }));
    const enemy = within(focus).getByRole("checkbox", { name: "敵 敵D" });
    enemy.focus();

    await user.keyboard(" ");
    expect(enemy).toBeChecked();
    expect(screen.getByRole("button", { name: "再生" })).toBeInTheDocument();
    await user.keyboard("{ArrowRight}");
    expect(position()).toMatch(/行動 1 \/ 8/);
  });

  it("UI-CT-225: スキルの注目の行を押すと処理単位で発動開始の時点へ移り、今いる位置の行だけがaria-currentを持つ", async () => {
    const user = userEvent.setup();
    renderSection();
    const focus = screen.getByRole("region", { name: "注目" });
    await user.click(within(focus).getByRole("button", { name: "スキル" }));

    const heal = within(focus).getByRole("button", { name: "T1・行動2 敵D-SKL_ENEMY_HEAL 解決中" });
    await user.click(heal);
    expect(position()).toMatch(/行動 4 \/ 8/);
    expect(screen.getByRole("button", { name: "処理" })).toHaveAttribute("aria-pressed", "true");
    const current = within(stepList())
      .getAllByRole("listitem")
      .find((row) => row.getAttribute("aria-current") === "step");
    expect(current?.textContent).toMatch(/#14/);
    expect(heal).toHaveAttribute("aria-current", "step");
    expect(
      within(focus).getByRole("button", { name: "T2・行動1 【先駆】味方A-SKL_ALLY_AS 解決中" }),
    ).not.toHaveAttribute("aria-current");
  });

  it("UI-CT-226: スキルの注目の選択肢と行がキャラ正式名-スキル種別番号で表され、論理名はツールチップでだけ読める", async () => {
    const user = userEvent.setup();
    const response = createActionTraceResponse();
    const labeler = createEffectLabeler(
      {
        skills: [
          { skillDefinitionId: "SKL_ALLY_AS", slotLabel: "AS1" },
          { skillDefinitionId: "SKL_ENEMY_PS", slotLabel: "PS1" },
          { skillDefinitionId: "SKL_ENEMY_HEAL", slotLabel: "AS2" },
        ],
      },
      ROSTER,
      response.events,
    );
    render(<ActionTraceSection response={response} roster={ROSTER} labeler={labeler} />);
    const focus = screen.getByRole("region", { name: "注目" });
    await user.click(within(focus).getByRole("button", { name: "スキル" }));

    const option = within(within(focus).getByRole("group", { name: /^スキル/ })).getByRole(
      "checkbox",
      { name: "敵D-PS1" },
    );
    expect(option.closest("label")).toHaveAttribute("title", "SKL_ENEMY_PS");
    const row = within(focus).getByRole("button", { name: /敵D-PS1 割り込み/ });
    expect(within(row).getByText("敵D-PS1")).toHaveAttribute("title", "SKL_ENEMY_PS");
    expect(focus).not.toHaveTextContent("SKL_");
  });

  it("UI-CT-202: 区間見出しと処理の一覧がスキルをキャラ正式名-スキル種別番号で表し、論理名をツールチップでだけ読める", async () => {
    const user = userEvent.setup();
    const response = createActionTraceResponse();
    const labeler = createEffectLabeler(
      {
        skills: [
          { skillDefinitionId: "SKL_ALLY_AS", slotLabel: "AS1" },
          { skillDefinitionId: "SKL_ENEMY_PS", slotLabel: "PS1" },
        ],
      },
      ROSTER,
      response.events,
    );
    render(<ActionTraceSection response={response} roster={ROSTER} labeler={labeler} />);
    await goToSegment(user, 2);

    const heading = screen.getByRole("heading", { name: /【先駆】味方A/ });
    expect(within(heading).getByText("【先駆】味方A-AS1")).toHaveAttribute("title", "SKL_ALLY_AS");
    expect(stepList()).not.toHaveTextContent("SKL_ENEMY_PS");
    expect(within(stepList()).getByText(/パッシブスキル「敵D-PS1」/)).toHaveAttribute(
      "title",
      "SKL_ENEMY_PS",
    );
  });

  it("UI-CT-210: 固定中に時点を移すとパネルの値がその時点へ切り替わり、←→・Home／Endの移動が効く。再実行で応答が変わると閉じ、盤面に居なくなったユニットのパネルは閉じる", async () => {
    const user = userEvent.setup();
    const { rerender, unmount } = renderSection(createActionTraceResponse("battle-1"));
    await goToSegment(user, 1);
    await user.click(screen.getByRole("button", { name: "敵Cの詳細" }));
    const panel = () => screen.getByRole("dialog", { name: /敵C/ });
    expect(within(panel()).getByText("HP 5,000 / 5,000")).toBeInTheDocument();
    expect(within(panel()).getByText(/行動2の後/)).toBeInTheDocument();

    // 操作要素にフォーカスがあっても←→で移り、開いたパネルが新しい時点の値へ切り替わる
    await user.keyboard("{ArrowRight}");
    expect(position()).toMatch(/行動 3 \/ 8/);
    expect(within(panel()).getByText("HP 3,500 / 5,000")).toBeInTheDocument();
    expect(within(panel()).getByText(/行動3の後/)).toBeInTheDocument();
    await user.keyboard("{Shift>}{ArrowLeft}{/Shift}");
    expect(position()).toMatch(/行動 1 \/ 8/);
    expect(within(panel()).getByText("HP 5,000 / 5,000")).toBeInTheDocument();
    await user.keyboard("{End}");
    expect(position()).toMatch(/行動 8 \/ 8/);
    await user.keyboard("{Home}");
    expect(position()).toMatch(/行動 1 \/ 8/);
    expect(panel()).toBeInTheDocument();

    rerender(
      <ActionTraceSection response={createActionTraceResponse("battle-2")} roster={ROSTER} />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "敵Cの詳細" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    unmount();

    // 固定したユニットが盤面に居なくなると閉じ、戻ってきても開き直さない
    const unit = (id: string, column: number): TraceUnitCardView => ({
      battleUnitId: id,
      side: "ALLY",
      column,
      row: "FRONT",
      displayName: id,
      name: id,
      hp: { before: 100, after: 100, maximum: 100 },
      shield: { before: 0, after: 0 },
      chips: [],
      roles: { actor: false, activator: false, target: false },
      defeated: false,
      detail: {
        battleUnitId: id,
        displayName: id,
        side: "ALLY",
        column,
        row: "FRONT",
        hp: { current: 100, maximum: 100 },
        shield: 0,
        stats: [],
        effects: [],
      },
    });
    const both: TraceBoardView = { units: [unit("U1", 0), unit("U2", 1)], arrows: [] };
    const board = render(<TraceBoard view={both} />);
    await user.click(screen.getByRole("button", { name: "U1の詳細" }));
    expect(screen.getByRole("dialog", { name: /U1/ })).toBeInTheDocument();
    board.rerender(<TraceBoard view={{ units: [unit("U2", 1)], arrows: [] }} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    board.rerender(<TraceBoard view={both} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows a notice instead of the trace when the log has no events", () => {
    renderSection({ ...createActionTraceResponse(), events: [], stateTransitions: [] });
    expect(screen.getByText("行動トレースに表示するイベントがありません。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "再生" })).toBeNull();
  });
});
