import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import catalogFixture from "../../test/fixtures/m4.5-catalog.json";
import successFixture from "../../test/fixtures/combined-exercise-success.json";
import type {
  BattleSimulationCatalogResponse,
  CombinedExerciseResponse,
} from "../../shared/api/api-contract.js";
import { selectCombinedExerciseRoster } from "./combined-exercise-result-projector.js";
import { CombinedExerciseSummarySection } from "./CombinedExerciseSummarySection.js";

const catalog = catalogFixture as unknown as BattleSimulationCatalogResponse;
// 生成fixture: 編成1は全滅、編成2・3は5ターン経過。ボスは3回ブレイクし、取り巻きは1体撃破。
const response = successFixture as unknown as CombinedExerciseResponse;

function renderSection(served: CombinedExerciseResponse = response) {
  return render(
    <CombinedExerciseSummarySection
      response={served}
      roster={selectCombinedExerciseRoster(served, catalog)}
      catalog={catalog}
      imageMap={{}}
    />,
  );
}

function bodyRows(name: string): string[][] {
  const table = screen.getByRole("table", { name });
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      [...within(row).queryAllByRole("rowheader"), ...within(row).queryAllByRole("cell")].map(
        (cell) => cell.textContent,
      ),
    );
}

function unitTable(side: "ALLY" | "ENEMY"): HTMLElement {
  const section = screen.getByText(`${side} UNIT SUMMARY`).closest("section");
  if (section === null) {
    throw new Error(`${side} table not found`);
  }
  return section;
}

function unitRows(table: HTMLElement): HTMLElement[] {
  return within(table)
    .getAllByRole("row")
    .filter((row) => within(row).queryAllByRole("cell").length > 0);
}

describe("CombinedExerciseSummarySection (UI-AC-086)", () => {
  it("UI-CT-244: shows the header, and a per-formation breakdown whose total matches it when a wipe-out and 5-turn endings are mixed", () => {
    renderSection();

    expect(screen.getByLabelText("総スコア")).toHaveTextContent("4,335");
    expect(screen.getByLabelText("ブレイク回数")).toHaveTextContent("3");
    expect(screen.getByText("11 / 15")).toBeInTheDocument();
    expect(screen.getByText("最後の編成が5ターン経過")).toBeInTheDocument();
    expect(screen.getByText("UI Fixture Encounter")).toBeInTheDocument();
    expect(screen.getByText(response.battleId)).toBeInTheDocument();
    expect(screen.getByText(response.catalogRevision)).toBeInTheDocument();
    expect(bodyRows("編成別の成績")).toEqual([
      ["編成1", "990", "22.8%", "1", "1（1ターン）", "全滅"],
      ["編成2", "2,422", "55.9%", "1", "2〜6（5ターン）", "5ターン経過"],
      ["編成3", "923", "21.3%", "1", "7〜11（5ターン）", "5ターン経過"],
      ["合計", "4,335", "100%", "3", "1〜11（11ターン）", ""],
    ]);
    expect(screen.queryByText(/ボスの回復が/)).not.toBeInTheDocument();
  });

  it("notes that the boss recovered more than the formation dealt when its score is negative", () => {
    const [first, second, third] = response.result.stages;
    renderSection({
      ...response,
      result: {
        ...response.result,
        totalScore: 1713,
        stages: [first!, { ...second!, score: -200 }, third!],
      },
    });

    expect(bodyRows("編成別の成績")[1]!.slice(0, 3)).toEqual(["編成2", "-200", "—"]);
    expect(
      screen.getByText(
        "編成2のスコアが負なのは、ボスの回復がその編成のダメージを上回ったためです。",
      ),
    ).toBeInTheDocument();
  });

  it("UI-CT-245: shows the break history with the overkill damage and the defeated escorts", () => {
    renderSection();

    expect(bodyRows("ブレイク履歴")).toEqual([
      ["1", "編成1・1ターン目（通算1）", "90", "990", "UI Fixture Ally"],
      ["2", "編成2・2ターン目（通算3）", "184", "2,254", "UI Fixture Guard"],
      ["3", "編成3・1ターン目（通算7）", "85", "3,599", "UI Fixture Guard"],
    ]);
    expect(bodyRows("取り巻きの撃破")).toEqual([
      ["UI Fixture Combined Exercise Escort", "編成1・1ターン目（通算1）"],
    ]);
  });

  it("says so when nothing broke and no escort fell", () => {
    renderSection({
      ...response,
      result: { ...response.result, breakCount: 0, breaks: [], escortDefeats: [] },
    });

    expect(screen.getByText("ブレイクは発生しませんでした。")).toBeInTheDocument();
    expect(screen.getByText("撃破なし")).toBeInTheDocument();
  });

  it("UI-CT-246: groups allies by formation with the reappearance step, tells a withdrawal from a defeat, and marks the boss first", () => {
    renderSection();

    const ally = unitTable("ALLY");
    for (const heading of ["編成1", "編成2", "編成3"]) {
      expect(within(ally).getByText(heading)).toBeInTheDocument();
    }
    const allyRows = unitRows(ally);
    expect(allyRows).toHaveLength(5);
    expect(allyRows[0]).not.toHaveTextContent("再登場");
    expect(allyRows[1]).toHaveTextContent("再登場 −50%");
    expect(allyRows[3]).toHaveTextContent("再登場 −99%");
    expect(allyRows[2]).toHaveTextContent("撤退");
    expect(allyRows[2]).not.toHaveTextContent("WITHDRAWN");
    expect(allyRows[0]).toHaveTextContent("DEFEATED");

    const enemy = unitTable("ENEMY");
    expect(within(enemy).queryByText("編成1")).not.toBeInTheDocument();
    const enemyRows = unitRows(enemy);
    expect(within(enemyRows[0]!).getByText("ボス")).toBeInTheDocument();
    expect(within(enemyRows[1]!).queryByText("ボス")).not.toBeInTheDocument();
  });
});
