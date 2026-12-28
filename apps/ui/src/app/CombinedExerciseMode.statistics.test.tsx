import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SimulateOptions } from "../shared/api/api-client.js";
import type {
  BattleSimulationCatalogResponse,
  CombinedExerciseApiResult,
  CombinedExerciseEvaluationApiResult,
  CombinedExerciseEvaluationRequest,
  CombinedExerciseRequest,
  CombinedExerciseResponse,
} from "../shared/api/api-contract.js";
import catalogFixture from "../test/fixtures/m4.5-catalog.json";
import successFixture from "../test/fixtures/combined-exercise-success.json";
import { combinedEvaluationResponseFor } from "../test/combined-evaluation-response.js";
import { BattleSimulatorPage } from "./BattleSimulatorPage.js";

vi.mock("../features/catalog-selection/definition-image-map.js", () => ({
  unitImageMap: {},
  memoryImageMap: {},
  definitionImageMap: {},
}));

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const CATALOG = catalogFixture as unknown as BattleSimulationCatalogResponse;
const SUCCESS = {
  ...successFixture,
  catalogRevision: CATALOG.catalogRevision,
} as unknown as CombinedExerciseResponse;

function displayNameOf(unitDefinitionId: string): string {
  return CATALOG.units.find((unit) => unit.unitDefinitionId === unitDefinitionId)!.displayName;
}

const ALPHA = displayNameOf("UNIT_UI_FIXTURE_ALLY");
const BETA = displayNameOf("UNIT_UI_FIXTURE_GUARD");

type SimulateFn = (
  request: CombinedExerciseRequest,
  options: SimulateOptions,
) => Promise<CombinedExerciseApiResult>;

type EvaluateFn = (
  request: CombinedExerciseEvaluationRequest,
  options: SimulateOptions,
) => Promise<CombinedExerciseEvaluationApiResult>;

function succeedingEvaluate() {
  return vi.fn<EvaluateFn>((request) =>
    Promise.resolve({
      ok: true,
      response: combinedEvaluationResponseFor(request, {
        catalogRevision: CATALOG.catalogRevision,
      }),
    }),
  );
}

function renderPage({
  evaluate = succeedingEvaluate(),
  simulate = vi.fn<SimulateFn>(() => Promise.resolve({ ok: true, response: SUCCESS })),
}: {
  readonly evaluate?: ReturnType<typeof succeedingEvaluate>;
  readonly simulate?: ReturnType<typeof vi.fn<SimulateFn>>;
} = {}) {
  render(
    <BattleSimulatorPage
      apiBaseUrl="https://api.example.com"
      getCatalogImpl={() => Promise.resolve({ ok: true, response: CATALOG })}
      simulateCombinedExerciseImpl={simulate}
      evaluateCombinedExerciseImpl={evaluate}
    />,
  );
  return { evaluate, simulate };
}

function allySection() {
  return screen.getByRole("region", { name: /ALLY FORMATION/ });
}

async function placeUnit(user: UserEvent, slotLabel: string, displayName: string) {
  await user.click(within(allySection()).getByRole("button", { name: slotLabel }));
  await user.click(screen.getByRole("button", { name: `${displayName}を選択` }));
}

function submitButton() {
  return screen.getByRole("button", { name: "複合戦術演習を開始" });
}

/** 編成1にALPHAとBETA、編成2にALPHAを置き、統計実行を選んだ状態にする。 */
async function setUpStatistics(user: UserEvent, runCount: string) {
  await user.click(screen.getByRole("tab", { name: "複合戦術演習" }));
  await waitFor(() => {
    expect(allySection()).toBeInTheDocument();
  });
  await placeUnit(user, "前衛1にユニットを追加", ALPHA);
  await placeUnit(user, "前衛2にユニットを追加", BETA);
  await user.click(screen.getByRole("button", { name: "編成を追加" }));
  await placeUnit(user, "前衛1にユニットを追加", ALPHA);
  await user.selectOptions(screen.getByRole("combobox", { name: "実行モード" }), "STATISTICS");
  const input = screen.getByRole("spinbutton", { name: "実行回数" });
  await user.clear(input);
  await user.type(input, runCount);
}

async function runStatistics(user: UserEvent, runCount = "3") {
  await setUpStatistics(user, runCount);
  await user.click(submitButton());
  expect(await screen.findByText("統計実行が完了しました。")).toBeInTheDocument();
}

function stageStatistics() {
  return screen.queryByRole("table", { name: "編成別の統計" });
}

describe("CombinedExerciseMode — statistics run (UI-AC-088)", () => {
  it("does not send more than 100 trials", async () => {
    const user = userEvent.setup();
    const { evaluate } = renderPage();
    await setUpStatistics(user, "101");

    const input = screen.getByRole("spinbutton", { name: "実行回数" });
    expect(input).toHaveAttribute("max", "100");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getAllByText(/実行回数は1～100の整数/).length).toBeGreaterThan(0);
    expect(submitButton()).toBeDisabled();
    expect(evaluate).not.toHaveBeenCalled();
  });

  it("UI-CT-254: runs the requested trials and shows the formation statistics and the units under formation headings", async () => {
    const user = userEvent.setup();
    const { evaluate, simulate } = renderPage();
    await runStatistics(user, "7");

    expect(evaluate.mock.calls.map(([request]) => request.cases[0]?.runIndices)).toEqual([
      [0, 1, 2, 3, 4],
      [5, 6],
    ]);
    expect(simulate).not.toHaveBeenCalled();
    expect(within(stageStatistics()!).getAllByRole("row")).toHaveLength(3);
    expect(screen.queryByText(/日次ベスト/)).not.toBeInTheDocument();

    const damage = screen.getByRole("table", { name: "キャラ別与ダメージ" });
    expect(
      within(damage)
        .getAllByRole("rowheader")
        .map((header) => header.textContent),
    ).toEqual(["編成1", ALPHA, BETA, "編成2", ALPHA]);
    expect(
      within(damage).getByRole("img", { name: new RegExp(`^編成2 ${ALPHA}の与ダメージ分布`) }),
    ).toBeInTheDocument();
    // 総ブレイク数の目安は戦術演習のもので、複合戦術演習の桁とは合わない。
    expect(screen.queryByText(/1試行あたりの総ブレイクは20〜30回/)).not.toBeInTheDocument();
  });

  it("validates the run count before sending", async () => {
    const user = userEvent.setup();
    const { evaluate } = renderPage();
    await setUpStatistics(user, "0");

    expect(screen.getByRole("spinbutton", { name: "実行回数" })).toBeInvalid();
    expect(submitButton()).toBeDisabled();
    expect(evaluate).not.toHaveBeenCalled();
  });

  it("maps a 422 of the evaluation API to the slot and the tab of the submitted formation", async () => {
    const user = userEvent.setup();
    const evaluate = vi.fn<EvaluateFn>(() =>
      Promise.resolve({
        ok: false,
        error: {
          kind: "VALIDATION",
          message: "invalid",
          violations: [
            { path: "/cases/0/allyFormations/0/units/1/unitDefinitionId", message: "無効です" },
          ],
        },
      }),
    );
    renderPage({ evaluate });
    await setUpStatistics(user, "3");
    await user.click(submitButton());

    expect(await screen.findByRole("tab", { name: "編成1 要修正" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "編成1 要修正" }));
    expect(
      within(allySection()).getByRole("button", {
        name: `前衛2: ${BETA}を変更、入力エラーがあります`,
      }),
    ).toBeInTheDocument();
  });

  it("marks the statistics as another formation's once the formation is edited", async () => {
    const user = userEvent.setup();
    renderPage();
    await runStatistics(user);
    expect(screen.queryByText("この結果は変更前の条件です。")).not.toBeInTheDocument();

    await placeUnit(user, "前衛2にユニットを追加", BETA);

    expect(screen.getByText("この結果は変更前の条件です。")).toBeInTheDocument();
    expect(stageStatistics()).toBeInTheDocument();
  });
});

describe("CombinedExerciseMode — replay (UI-AC-088)", () => {
  it("UI-CT-255: replays one run with the submitted formations on the single run screen, and returns to the same statistics", async () => {
    const user = userEvent.setup();
    const { evaluate, simulate } = renderPage();
    await runStatistics(user);
    const submitted = evaluate.mock.calls[0]![0];
    // 実行後の編集は再生へ混ざらない。
    await placeUnit(user, "前衛2にユニットを追加", BETA);

    await user.click(screen.getByRole("button", { name: "最高の試行2を再生" }));

    expect(await screen.findByText("試行2の再生が完了しました。")).toBeInTheDocument();
    expect(simulate.mock.calls.map(([request]) => request)).toEqual([
      {
        allyFormations: submitted.cases[0]!.allyFormations,
        encounterId: submitted.cases[0]!.encounterId,
        options: { logLevel: "DETAILED" },
        replay: {
          seed: submitted.seed,
          runIndex: 2,
          expectedCatalogRevision: CATALOG.catalogRevision,
          expectedEngineRevision: "engine-1",
          expectedSeedDerivationVersion: "MULBERRY32_FNV1A_SPLITMIX32_V1",
        },
      },
    ]);
    expect(screen.getByRole("table", { name: "編成別の成績" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "行動トレース" })).toBeInTheDocument();
    expect(stageStatistics()).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "試行の再生" })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "統計の結果へ戻る" }));

    expect(stageStatistics()).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "編成別の成績" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "統計の結果" })).toHaveFocus();
    expect(evaluate).toHaveBeenCalledTimes(1);
  });

  it("UI-CT-256: explains a revision mismatch as unable to replay, and still returns to the statistics", async () => {
    const user = userEvent.setup();
    const simulate = vi.fn<SimulateFn>(() =>
      Promise.resolve({
        ok: false,
        error: {
          kind: "VALIDATION",
          message: "The command is invalid.",
          violations: [{ path: "/replay/expectedEngineRevision", message: "does not match" }],
        },
      }),
    );
    renderPage({ simulate });
    await runStatistics(user);

    await user.click(screen.getByRole("button", { name: "中央の試行1を再生" }));

    expect(
      await screen.findByText("統計を実行したときと版が違うため再生できません。"),
    ).toBeInTheDocument();
    expect(screen.queryByText("入力内容を確認してください。")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "統計の結果へ戻る" }));
    expect(stageStatistics()).toBeInTheDocument();
  });

  it("UI-CT-257: keeps the single run result apart from the replay, and drops the replay when the statistics run again", async () => {
    const user = userEvent.setup();
    renderPage();
    await runStatistics(user);
    await user.click(screen.getByRole("button", { name: "最低の試行0を再生" }));
    expect(await screen.findByText("試行0の再生が完了しました。")).toBeInTheDocument();

    const mode = screen.getByRole("combobox", { name: "実行モード" });
    await user.selectOptions(mode, "SINGLE");
    expect(screen.queryByText("試行0の再生が完了しました。")).not.toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "編成別の成績" })).not.toBeInTheDocument();

    await user.selectOptions(mode, "STATISTICS");
    expect(screen.getByText("試行0の再生が完了しました。")).toBeInTheDocument();
    await user.click(submitButton());

    expect(await screen.findByText("統計実行が完了しました。")).toBeInTheDocument();
    expect(stageStatistics()).toBeInTheDocument();
  });

  it("aborts a replay in flight when returning to the statistics, so another run can be replayed at once", async () => {
    const user = userEvent.setup();
    const signals: (AbortSignal | undefined)[] = [];
    const simulate = vi.fn<SimulateFn>((_request, options) => {
      signals.push(options.signal);
      return new Promise(() => undefined);
    });
    renderPage({ simulate });
    await runStatistics(user);
    await user.click(screen.getByRole("button", { name: "最低の試行0を再生" }));

    await user.click(screen.getByRole("button", { name: "統計の結果へ戻る" }));

    expect(signals[0]?.aborted).toBe(true);
    expect(screen.getByRole("button", { name: "最高の試行2を再生" })).toBeEnabled();
  });
});
