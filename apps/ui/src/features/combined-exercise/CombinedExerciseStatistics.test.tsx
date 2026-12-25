import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CombinedExerciseStatistics } from "./CombinedExerciseStatistics.js";
import type { CombinedExerciseAggregate } from "./use-combined-exercise-statistics-run.js";
import { buildScoreSampleReport } from "../exercise-stats/statistics-report.js";

function aggregate(): CombinedExerciseAggregate {
  const scores = [100, 300, 200, 500];
  const stage = (formationNumber: number, score: number, defeated: boolean) => ({
    formationNumber,
    startTurn: formationNumber === 1 ? 1 : 6,
    endTurn: formationNumber === 1 ? 5 : defeated ? 7 : 10,
    endReason: defeated ? ("DEFEATED" as const) : ("TURN_LIMIT_REACHED" as const),
    score,
    breakCount: 1,
  });
  return {
    sentRuns: 5,
    completedRuns: 4,
    catalogRevision: "rev-1",
    engineRevision: "engine-1",
    seedDerivationVersion: "V1",
    incompleteRunIndices: [3],
    chunkSize: 5,
    runs: [0, 1, 2, 4].map((runIndex) => ({ runIndex, chunkIndex: 0 })),
    sample: {
      scores,
      breakCounts: [2, 2, 2, 2],
      completedTurns: [10, 10, 10, 7],
      completionReasons: [
        "TURN_LIMIT_REACHED",
        "TURN_LIMIT_REACHED",
        "TURN_LIMIT_REACHED",
        "ALLY_DEFEATED",
      ],
      allyUnitDamageTotals: scores.map((score) => [score, 10]),
      allyUnitBreakCounts: scores.map(() => [1, 1]),
    },
    stages: scores.map((score, index) => [stage(1, score, false), stage(2, 0, index === 3)]),
  };
}

function renderStatistics(replayDisabled = false) {
  const onReplay = vi.fn();
  const evaluation = aggregate();
  render(
    <CombinedExerciseStatistics
      aggregate={evaluation}
      score={buildScoreSampleReport(evaluation, { seed: "study", requestedRuns: 5 })}
      replayDisabled={replayDisabled}
      onReplay={onReplay}
    />,
  );
  return onReplay;
}

describe("CombinedExerciseStatistics (UI-AC-088)", () => {
  it("UI-CT-252: adds a row per formation to the score statistics, without any daily best metric", () => {
    renderStatistics();

    const table = screen.getByRole("table", { name: "編成別の統計" });
    const [, first, second] = within(table).getAllByRole("row");
    expect(first).toHaveTextContent("編成1");
    // 平均・中央値・標準偏差・P05/P95・平均ブレイク・全滅率・平均終了ターン。
    expect(
      within(first!)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual(["275", "250", "171", "115 / 470", "1.00", "0.0%", "5.00"]);
    expect(second).toHaveTextContent("25.0%");

    expect(screen.getByText("最後の編成が全滅 25.0%")).toBeInTheDocument();
    expect(screen.queryByText(/日次ベスト/)).not.toBeInTheDocument();
    expect(screen.queryByText(/保証ライン/)).not.toBeInTheDocument();
  });

  it("UI-CT-253: replays the highest, median and lowest runs, or a run chosen by its number", async () => {
    const user = userEvent.setup();
    const onReplay = renderStatistics();

    await user.click(screen.getByRole("button", { name: "最高の試行4を再生" }));
    await user.click(screen.getByRole("button", { name: "中央の試行2を再生" }));
    await user.click(screen.getByRole("button", { name: "最低の試行0を再生" }));
    await user.type(screen.getByRole("spinbutton", { name: "試行番号" }), "1{Enter}");

    expect(onReplay.mock.calls).toEqual([[4], [2], [0], [1]]);
  });

  it("refuses a run that is not in the aggregate and says so at the input", async () => {
    const user = userEvent.setup();
    const onReplay = renderStatistics();
    const input = screen.getByRole("spinbutton", { name: "試行番号" });

    // 3は期限までに完了しなかった試行。
    await user.type(input, "3{Enter}");

    expect(onReplay).not.toHaveBeenCalled();
    expect(input).toHaveAccessibleDescription("集計に入った試行の番号（0〜4）を入力してください。");
    expect(input).toBeInvalid();

    await user.clear(input);
    expect(input).toBeValid();
  });

  it("disables every replay while another run is in flight", () => {
    renderStatistics(true);

    for (const button of screen.getAllByRole("button", { name: /再生/ })) {
      expect(button).toBeDisabled();
    }
  });
});
