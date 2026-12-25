import { render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import catalogFixture from "../../test/fixtures/m4.5-catalog.json";
import successFixture from "../../test/fixtures/combined-exercise-success.json";
import { selectCombinedExerciseRoster } from "../combined-exercise/combined-exercise-result-projector.js";
import type {
  BattleSimulationCatalogResponse,
  CombinedExerciseResponse,
} from "../../shared/api/api-contract.js";
import { BattleDetailsSection } from "./BattleDetailsSection.js";

const catalog = catalogFixture as unknown as BattleSimulationCatalogResponse;
// 生成fixture: 編成1は1ターン目に全滅、編成2（通算2〜6）・編成3（通算7〜11）は5ターン経過。
const response = successFixture as unknown as CombinedExerciseResponse;

function renderTrace(served: CombinedExerciseResponse = response): HTMLElement {
  render(
    <BattleDetailsSection
      response={served}
      catalog={catalog}
      logLevel="DETAILED"
      roster={selectCombinedExerciseRoster(served, catalog)}
      formationStages={served.result.stages}
    />,
  );
  return screen.getByRole("region", { name: "行動トレースの再生" });
}

function tick(trace: HTMLElement, name: string) {
  return within(within(trace).getByRole("navigation", { name: "タイムライン" })).getByRole(
    "button",
    { name },
  );
}

describe("BattleDetailsSection with a combined exercise Roster (UI-AC-087)", () => {
  it("UI-CT-248: separates the deployment, the wipe-out and the withdrawal of the formations, with the turn within the formation and the overall one", async () => {
    const user = userEvent.setup();
    const trace = renderTrace();
    const steps = () => within(trace).getByRole("list", { name: "処理の一覧" });

    await user.click(tick(trace, "編成1・1ターン目（通算1） 編成1が終了（全滅）"));
    expect(within(steps()).getByText("編成1が終了（全滅）")).toBeInTheDocument();

    await user.click(tick(trace, "編成2・1ターン目（通算2） 編成2が出撃"));
    expect(
      within(steps()).getByText("編成2が出撃: UI Fixture Ally, UI Fixture Guard"),
    ).toBeInTheDocument();
    expect(
      within(steps()).getByText("編成2・1ターン目（通算2）を開始しました。"),
    ).toBeInTheDocument();
    expect(within(trace).getByRole("status", { name: "現在位置" })).toHaveTextContent(
      "編成2・1ターン目（通算2）",
    );

    await user.click(tick(trace, "編成2・5ターン目（通算6） 編成2が終了（5ターン経過・撤退1体）"));
    expect(within(steps()).getByText("編成2が終了（5ターン経過・撤退1体）")).toBeInTheDocument();

    const heading = within(trace).getByRole("group", { name: "編成2・3ターン目（通算4）" });
    expect(within(heading).getByText("2-3（4）")).toBeInTheDocument();
    expect(trace).not.toHaveTextContent(/TURN [1-9]/);
  });

  it("keeps the turn's end and the result after the last formation is wiped out within a turn", () => {
    // 最後の編成の全滅は編成の終了イベントを伴わない。編成1だけで終わった戦闘として読む。
    const lastSequence = response.events.find((event) => event.type === "FORMATION_ENDED")![
      "sequence"
    ] as number;
    const events = response.events.filter((event) => (event["sequence"] as number) < lastSequence);
    const trace = renderTrace({
      ...response,
      events,
      result: { ...response.result, stages: response.result.stages.slice(0, 1) },
    });

    const names = within(within(trace).getByRole("navigation", { name: "タイムライン" }))
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));
    expect(names.at(-2)).toMatch(/編成1が全滅$/);
    expect(names.at(-1)).toBe("編成1・1ターン目（通算1） 編成1・1ターン目（通算1）終了");
  });

  it("marks the action that wiped a formation out, which is the only sign of the last formation's end", () => {
    const trace = renderTrace();

    const wiped = within(trace).getAllByRole("button", { name: /^編成1・.*編成1が全滅/ });
    expect(wiped).toHaveLength(1);
    expect(wiped[0]).toHaveTextContent("全滅");
  });

  it("UI-CT-249: gives the reason for the removals at a formation's end, and tells a withdrawal from a defeat", async () => {
    const user = userEvent.setup();
    const trace = renderTrace();
    await user.click(tick(trace, "編成2・5ターン目（通算6） 編成2が終了（5ターン経過・撤退1体）"));

    const steps = within(trace).getByRole("list", { name: "処理の一覧" });
    expect(
      within(steps).getAllByText(/^UI Fixture Combined Exercise Bossの効果.*付与者の編成が終了/),
    ).toHaveLength(2);
    expect(within(steps).getAllByText(/マーカー.*付与者の編成が終了/)).toHaveLength(3);

    await user.click(within(trace).getByRole("button", { name: "行動" }));
    const changes = within(trace).getByRole("table", { name: "変化の表" });
    const withdrawn = within(changes).getByRole("row", { name: /^UI Fixture Guard/ });
    expect(withdrawn).toHaveTextContent("撤退");
    expect(withdrawn).not.toHaveTextContent("撃破");
    const allyBoard = within(trace).getByRole("region", { name: "味方の盤面" });
    expect(
      within(allyBoard).getByRole("group", { name: /^UI Fixture Guard/ }),
    ).not.toHaveAccessibleName(/撃破/);

    // 次の編成が出撃すると、撤退したユニットは盤面から消える。
    await user.click(tick(trace, "編成3・1ターン目（通算7） 編成3が出撃"));
    expect(
      within(allyBoard)
        .getAllByRole("group", { name: /^UI Fixture/ })
        .map((card) => card.getAttribute("data-trace-unit")),
    ).toEqual(expect.arrayContaining(["ally:4", "ally:5"]));
    expect(allyBoard.querySelector('[data-trace-unit="ally:3"]')).toBeNull();
  });

  it("UI-CT-250: marks the boss with its break count at that time, only on the boss", async () => {
    const user = userEvent.setup();
    const trace = renderTrace();
    const board = within(trace).getByRole("region", { name: "敵の盤面" });
    const boss = () =>
      within(board).getByRole("group", { name: /^UI Fixture Combined Exercise Boss/ });

    expect(within(boss()).getByText("ボス・ブレイク0回")).toBeInTheDocument();
    await user.click(within(trace).getByRole("button", { name: "末尾へ" }));
    expect(within(boss()).getByText("ボス・ブレイク3回")).toBeInTheDocument();
    expect(boss()).toHaveAccessibleName(/ボス・ブレイク3回/);
    const escort = within(board).getByRole("group", {
      name: /^UI Fixture Combined Exercise Escort/,
    });
    expect(within(escort).queryByText(/^ボス・ブレイク/)).not.toBeInTheDocument();

    // 詳細パネルのブレイク数もボスだけが持つ。
    await user.click(
      within(boss()).getByRole("button", { name: "UI Fixture Combined Exercise Bossの詳細" }),
    );
    expect(within(trace).getByText("ブレイク 3")).toBeInTheDocument();
    await user.click(
      within(escort).getByRole("button", { name: "UI Fixture Combined Exercise Escortの詳細" }),
    );
    expect(within(trace).queryByText(/^ブレイク \d/)).not.toBeInTheDocument();
  });

  it("UI-CT-251: uses the same turn and reason wording in the effect focus", async () => {
    const user = userEvent.setup();
    const trace = renderTrace();
    const focus = within(trace).getByRole("region", { name: "注目" });
    const select = within(focus).getByRole("combobox");
    const option = within(select)
      .getAllByRole<HTMLOptionElement>("option")
      .find((candidate) => candidate.value === "ACT_UI_FIXTURE_GUARD_DEBUFF")!;
    await user.selectOptions(select, option);

    expect(within(focus).getAllByText("付与者の編成が終了").length).toBeGreaterThan(0);
    expect(focus).toHaveTextContent("編成2・5ターン目（通算6）・システム");
  });
});
