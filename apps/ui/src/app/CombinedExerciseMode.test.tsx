import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GetCatalogOptions, SimulateOptions } from "../shared/api/api-client.js";
import type {
  BattleSimulationCatalogResponse,
  CatalogApiResult,
  CombinedExerciseApiResult,
  CombinedExerciseRequest,
  CombinedExerciseResponse,
  FormationStatPreviewApiResult,
  FormationStatPreviewRequest,
} from "../shared/api/api-contract.js";
import catalogFixture from "../test/fixtures/m4.5-catalog.json";
import successFixture from "../test/fixtures/combined-exercise-success.json";
import { BattleSimulatorPage } from "./BattleSimulatorPage.js";

vi.mock("../features/catalog-selection/definition-image-map.js", () => ({
  unitImageMap: {},
  memoryImageMap: {},
  definitionImageMap: {},
}));

// プレビューは編成の変化に反応して取りに行く。既定では実fetchへ出さずnetwork失敗にする。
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
// 表示中のCatalogと別のrevisionで実行した結果は表示しないため、一覧のfixtureへ揃える。
const SUCCESS = {
  ...successFixture,
  catalogRevision: CATALOG.catalogRevision,
} as unknown as CombinedExerciseResponse;

const ACTIVE_ENCOUNTER = CATALOG.combinedExerciseEncounters!.find((encounter) => encounter.active)!;
const ENDED_ENCOUNTER = CATALOG.combinedExerciseEncounters!.find((encounter) => !encounter.active)!;

function displayNameOf(unitDefinitionId: string): string {
  return CATALOG.units.find((unit) => unit.unitDefinitionId === unitDefinitionId)!.displayName;
}

const ALPHA = displayNameOf("UNIT_UI_FIXTURE_ALLY");
const BETA = displayNameOf("UNIT_UI_FIXTURE_GUARD");

type SimulateFn = (
  request: CombinedExerciseRequest,
  options: SimulateOptions,
) => Promise<CombinedExerciseApiResult>;

function succeedingSimulate() {
  return vi.fn<SimulateFn>(() => Promise.resolve({ ok: true, response: SUCCESS }));
}

function renderPage({
  simulate = succeedingSimulate(),
  catalog = CATALOG,
  preview,
}: {
  readonly simulate?: ReturnType<typeof succeedingSimulate>;
  readonly catalog?: BattleSimulationCatalogResponse;
  readonly preview?: (
    request: FormationStatPreviewRequest,
  ) => Promise<FormationStatPreviewApiResult>;
} = {}) {
  const getCatalogImpl = vi.fn<(options: GetCatalogOptions) => Promise<CatalogApiResult>>(() =>
    Promise.resolve({ ok: true, response: catalog }),
  );
  const result = render(
    <BattleSimulatorPage
      apiBaseUrl="https://api.example.com"
      getCatalogImpl={getCatalogImpl}
      simulateCombinedExerciseImpl={simulate}
      {...(preview !== undefined ? { previewFormationStatsImpl: preview } : {})}
    />,
  );
  return { ...result, simulate, getCatalogImpl };
}

async function openCombinedExercise(user: UserEvent) {
  await user.click(screen.getByRole("tab", { name: "複合戦術演習" }));
  await waitFor(() => {
    expect(screen.getByRole("heading", { name: /ALLY FORMATION/ })).toBeInTheDocument();
  });
}

function allySection() {
  return screen.getByRole("region", { name: /ALLY FORMATION/ });
}

function enemySection() {
  return screen.getByRole("region", { name: /ENEMY FORMATION/ });
}

function allyTabs() {
  return screen.getByRole("tablist", { name: "味方の編成" });
}

function encounterSelect() {
  return screen.getByRole("combobox", { name: "固定編成" });
}

function submitButton() {
  return screen.getByRole("button", { name: "複合戦術演習を開始" });
}

async function placeUnit(user: UserEvent, slotLabel: string, displayName: string) {
  await user.click(within(allySection()).getByRole("button", { name: slotLabel }));
  await user.click(screen.getByRole("button", { name: `${displayName}を選択` }));
}

async function addFormation(user: UserEvent) {
  await user.click(screen.getByRole("button", { name: "編成を追加" }));
}

const FRONT_1 = "前衛1にユニットを追加";
const FRONT_2 = "前衛2にユニットを追加";

describe("CombinedExerciseMode — mode tab (UI-AC-082)", () => {
  it("UI-CT-236: keeps the exercise default, and keeps the combined exercise input and result across the four mode tabs", async () => {
    const user = userEvent.setup();
    renderPage();
    expect(screen.getByRole("tab", { name: "戦術演習" })).toHaveAttribute("aria-selected", "true");

    await openCombinedExercise(user);
    await placeUnit(user, FRONT_1, ALPHA);
    await user.click(submitButton());
    expect(await screen.findByText("複合戦術演習が完了しました。")).toBeInTheDocument();

    for (const mode of ["通常戦闘", "戦術演習", "総力戦"]) {
      await user.click(screen.getByRole("tab", { name: mode }));
      expect(screen.queryByText("複合戦術演習が完了しました。")).not.toBeInTheDocument();
      expect(screen.queryByRole("combobox", { name: "固定編成" })).not.toBeInTheDocument();
      expect(within(allySection()).getByRole("button", { name: FRONT_1 })).toBeInTheDocument();
    }
    await user.click(screen.getByRole("tab", { name: "複合戦術演習" }));

    expect(screen.getByText("複合戦術演習が完了しました。")).toBeInTheDocument();
    expect(
      within(allySection()).getByRole("button", { name: `前衛1: ${ALPHA}を変更` }),
    ).toBeInTheDocument();
  });
});

describe("CombinedExerciseMode — encounter (UI-AC-083)", () => {
  it("UI-CT-237: starts with the active encounter and swaps only the enemy board when another one is chosen", async () => {
    const user = userEvent.setup();
    renderPage();
    await openCombinedExercise(user);
    await placeUnit(user, FRONT_1, ALPHA);

    expect(encounterSelect()).toHaveValue(ACTIVE_ENCOUNTER.encounterId);
    expect(within(enemySection()).getAllByText("ボス")).toHaveLength(1);

    await user.selectOptions(encounterSelect(), ENDED_ENCOUNTER.encounterId);

    expect(encounterSelect()).toHaveValue(ENDED_ENCOUNTER.encounterId);
    expect(within(enemySection()).queryAllByText("空き")).toHaveLength(
      6 - ENDED_ENCOUNTER.units.length,
    );
    expect(
      within(allySection()).getByRole("button", { name: `前衛1: ${ALPHA}を変更` }),
    ).toBeInTheDocument();
  });

  it("UI-CT-238: blocks the submit and says so when the catalog has no encounter", async () => {
    const user = userEvent.setup();
    renderPage({ catalog: { ...CATALOG, combinedExerciseEncounters: [] } });
    await openCombinedExercise(user);
    await placeUnit(user, FRONT_1, ALPHA);

    expect(
      within(enemySection()).getByText("利用できる固定編成がありません。"),
    ).toBeInTheDocument();
    expect(submitButton()).toBeDisabled();
  });
});

describe("CombinedExerciseMode — ally formations (UI-AC-084, UI-AC-085)", () => {
  it("UI-CT-239: marks a non-displayed formation as 要修正 with its number, blocking the submit until fixed", async () => {
    const user = userEvent.setup();
    renderPage();
    await openCombinedExercise(user);
    await placeUnit(user, FRONT_1, ALPHA);
    expect(submitButton()).toBeEnabled();

    await addFormation(user);
    await user.click(within(allyTabs()).getByRole("tab", { name: /編成1/ }));

    expect(within(allyTabs()).getByRole("tab", { name: "編成2 要修正" })).toBeInTheDocument();
    expect(
      screen.getByText("味方の編成2: 味方ユニットを1～5体設定してください。"),
    ).toBeInTheDocument();
    expect(submitButton()).toBeDisabled();

    await user.click(within(allyTabs()).getByRole("tab", { name: "編成2 要修正" }));
    await user.click(screen.getByRole("button", { name: "この編成を削除" }));

    expect(within(allyTabs()).getAllByRole("tab")).toHaveLength(1);
    expect(submitButton()).toBeEnabled();
  });

  it("UI-CT-240: badges the 2nd and 3rd appearance differently without blocking, and recounts after a removal", async () => {
    const user = userEvent.setup();
    renderPage();
    await openCombinedExercise(user);
    await placeUnit(user, FRONT_1, ALPHA);
    await addFormation(user);
    await placeUnit(user, FRONT_1, ALPHA);
    await placeUnit(user, FRONT_2, BETA);
    await addFormation(user);
    await placeUnit(user, FRONT_1, ALPHA);

    expect(within(allySection()).getByText("再登場 −99%")).toBeInTheDocument();
    expect(submitButton()).toBeEnabled();

    await user.click(within(allyTabs()).getByRole("tab", { name: /編成2/ }));
    expect(within(allySection()).getAllByText(/^再登場/)).toHaveLength(1);
    expect(
      within(allySection()).getByRole("button", {
        name: `前衛1: ${ALPHA}を変更、再登場 −50%`,
      }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "この編成を削除" }));

    expect(within(allySection()).getByText("再登場 −50%")).toBeInTheDocument();
    expect(within(allySection()).queryByText("再登場 −99%")).not.toBeInTheDocument();
  });

  it("offers only playable units and flags a copy within one formation", async () => {
    const user = userEvent.setup();
    renderPage();
    await openCombinedExercise(user);
    await placeUnit(user, FRONT_1, ALPHA);
    await user.click(within(allySection()).getByRole("button", { name: FRONT_2 }));

    for (const unit of CATALOG.units) {
      const choice = screen.queryByRole("button", { name: `${unit.displayName}を選択` });
      if ((unit.category ?? "PLAYABLE") === "PLAYABLE") {
        expect(choice).toBeInTheDocument();
      } else {
        expect(choice).not.toBeInTheDocument();
      }
    }
    await user.click(screen.getByRole("button", { name: `${ALPHA}を選択` }));

    expect(
      within(allySection()).getByRole("button", {
        name: `前衛2: ${ALPHA}を変更、入力エラーがあります`,
      }),
    ).toBeInTheDocument();
    expect(submitButton()).toBeDisabled();
  });

  it("loads a saved ally formation into the displayed formation only", async () => {
    const user = userEvent.setup();
    renderPage();
    await openCombinedExercise(user);
    await placeUnit(user, FRONT_1, ALPHA);
    await user.click(within(allySection()).getByRole("button", { name: "保存／呼び出し" }));
    await user.type(screen.getByRole("textbox", { name: "保存する名前" }), "テスト編成");
    await user.click(screen.getByRole("button", { name: "保存" }));
    await user.click(screen.getByRole("button", { name: "閉じる" }));

    await addFormation(user);
    await user.click(within(allySection()).getByRole("button", { name: "保存／呼び出し" }));
    await user.click(screen.getByRole("button", { name: "呼び出し" }));

    expect(
      within(allySection()).getByRole("button", { name: new RegExp(`前衛1: ${ALPHA}を変更`) }),
    ).toBeInTheDocument();
    expect(within(allyTabs()).getByRole("tab", { name: /編成2/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });
});

describe("CombinedExerciseMode — execution", () => {
  it("UI-CT-241: sends the ally formations with the encounter id only, and summarizes the result in one line", async () => {
    const user = userEvent.setup();
    const { simulate } = renderPage();
    await openCombinedExercise(user);
    expect(screen.getByText("1編成5ターン・最大15ターン固定")).toBeInTheDocument();
    expect(screen.getByText("POST /api/v1/combined-exercise-simulations")).toBeInTheDocument();
    expect(screen.queryByLabelText("ログレベル")).not.toBeInTheDocument();

    await placeUnit(user, FRONT_1, ALPHA);
    await addFormation(user);
    await placeUnit(user, FRONT_2, BETA);
    await user.click(submitButton());

    expect(await screen.findByText("複合戦術演習が完了しました。")).toBeInTheDocument();
    expect(simulate.mock.calls[0]?.[0]).toEqual({
      allyFormations: [
        {
          units: [
            { unitDefinitionId: "UNIT_UI_FIXTURE_ALLY", position: { column: 0, row: "FRONT" } },
          ],
          memoryDefinitionIds: [],
        },
        {
          units: [
            { unitDefinitionId: "UNIT_UI_FIXTURE_GUARD", position: { column: 1, row: "FRONT" } },
          ],
          memoryDefinitionIds: [],
        },
      ],
      encounterId: ACTIVE_ENCOUNTER.encounterId,
      options: { logLevel: "DETAILED" },
    });
    expect(
      screen.getByText(
        `総スコア ${SUCCESS.result.totalScore.toLocaleString("ja-JP")} / ブレイク ${String(SUCCESS.result.breakCount)}回 / 最後の編成が5ターン経過 (turn ${String(SUCCESS.result.completedTurn)} / 15)`,
      ),
    ).toBeInTheDocument();
  });

  it("UI-CT-247: shows the summary and the action trace of the run, and hides both for another catalog revision", async () => {
    const user = userEvent.setup();
    const simulate = succeedingSimulate();
    renderPage({ simulate });
    await openCombinedExercise(user);
    await placeUnit(user, FRONT_1, ALPHA);
    await user.click(submitButton());

    expect(await screen.findByRole("heading", { name: /複合戦術演習サマリ/ })).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "編成別の成績" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /行動トレース/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "JSONをダウンロード" })).toBeInTheDocument();

    simulate.mockResolvedValueOnce({
      ok: true,
      response: { ...SUCCESS, catalogRevision: "another-revision" },
    });
    await user.click(submitButton());
    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: /複合戦術演習サマリ/ })).not.toBeInTheDocument();
    });
    expect(screen.queryByRole("heading", { name: /行動トレース/ })).not.toBeInTheDocument();
  });

  it("cancels an in-flight run, and marks a shown result stale after the encounter changes", async () => {
    const user = userEvent.setup();
    const simulate = succeedingSimulate();
    renderPage({ simulate });
    await openCombinedExercise(user);
    await placeUnit(user, FRONT_1, ALPHA);
    await user.click(submitButton());
    expect(await screen.findByText("複合戦術演習が完了しました。")).toBeInTheDocument();

    await user.selectOptions(encounterSelect(), ENDED_ENCOUNTER.encounterId);
    expect(screen.getByText("この結果は変更前の条件です。")).toBeInTheDocument();

    simulate.mockImplementationOnce(
      (_request, { signal }) =>
        new Promise((resolve) => {
          signal?.addEventListener("abort", () => {
            resolve({ ok: false, error: { kind: "CANCELLED", message: "cancelled" } });
          });
        }),
    );
    await user.click(submitButton());
    expect(encounterSelect()).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "キャンセル" }));

    expect(await screen.findByText("前回成功結果を保持しています。")).toBeInTheDocument();
    expect(submitButton()).toBeEnabled();
  });

  it("UI-CT-242: puts a 422 on formation 2 on its slot, and a missing encounter on the selection with a catalog reload", async () => {
    const user = userEvent.setup();
    const failure = (path: string, code: string): CombinedExerciseApiResult => ({
      ok: false,
      error: {
        kind: "VALIDATION",
        status: 422,
        code,
        message: "invalid",
        violations: [{ path, message: "サーバー側の違反" }],
      },
    });
    const simulate = succeedingSimulate()
      .mockResolvedValueOnce(failure("/allyFormations/1/units/0/position", "INVALID_COMMAND"))
      .mockResolvedValueOnce(failure("/encounterId", "DEFINITION_NOT_FOUND"));
    const { getCatalogImpl } = renderPage({ simulate });
    await openCombinedExercise(user);
    await placeUnit(user, FRONT_1, ALPHA);
    await addFormation(user);
    await placeUnit(user, FRONT_2, BETA);
    await user.click(within(allyTabs()).getByRole("tab", { name: /編成1/ }));

    await user.click(submitButton());
    await user.click(await within(allyTabs()).findByRole("tab", { name: "編成2 要修正" }));
    expect(
      within(allySection()).getByRole("button", {
        name: `前衛2: ${BETA}を変更、入力エラーがあります`,
      }),
    ).toBeInTheDocument();

    await user.click(submitButton());
    await waitFor(() => {
      expect(encounterSelect()).toHaveAccessibleDescription("サーバー側の違反");
    });
    expect(getCatalogImpl).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Catalogを再読込" }));
    await waitFor(() => {
      expect(getCatalogImpl).toHaveBeenCalledTimes(2);
    });
  });

  it("requests the stat preview for the displayed ally formation without an enemy", async () => {
    const user = userEvent.setup();
    const preview = vi.fn<
      (request: FormationStatPreviewRequest) => Promise<FormationStatPreviewApiResult>
    >(() => Promise.resolve({ ok: false, error: { kind: "NETWORK", message: "offline" } }));
    renderPage({ preview });
    await openCombinedExercise(user);
    await placeUnit(user, FRONT_1, ALPHA);
    await addFormation(user);
    await placeUnit(user, FRONT_2, BETA);

    await waitFor(() => {
      const request = preview.mock.lastCall?.[0];
      expect(request?.allyFormation.units.map((unit) => unit.unitDefinitionId)).toEqual([
        "UNIT_UI_FIXTURE_GUARD",
      ]);
      expect(request?.enemyFormation.units).toEqual([]);
    });
  });
});

describe("CombinedExerciseMode — persistence (UI-AC-089)", () => {
  it("UI-CT-243: restores the encounter and the ally formations on remount with formation 1 open", async () => {
    const user = userEvent.setup();
    const first = renderPage();
    await openCombinedExercise(user);
    await user.selectOptions(encounterSelect(), ENDED_ENCOUNTER.encounterId);
    await placeUnit(user, FRONT_1, ALPHA);
    await addFormation(user);
    await placeUnit(user, FRONT_2, BETA);
    first.unmount();

    renderPage();
    await openCombinedExercise(user);

    expect(encounterSelect()).toHaveValue(ENDED_ENCOUNTER.encounterId);
    expect(within(allyTabs()).getAllByRole("tab")).toHaveLength(2);
    expect(within(allyTabs()).getByRole("tab", { name: /編成1/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      within(allySection()).getByRole("button", { name: `前衛1: ${ALPHA}を変更` }),
    ).toBeInTheDocument();
  });

  it("falls back to the active encounter and empties unknown slots when stored definitions are gone", async () => {
    const user = userEvent.setup();
    const first = renderPage();
    await openCombinedExercise(user);
    await user.selectOptions(encounterSelect(), ENDED_ENCOUNTER.encounterId);
    await placeUnit(user, FRONT_1, ALPHA);
    await placeUnit(user, FRONT_2, BETA);
    first.unmount();

    renderPage({
      catalog: {
        ...CATALOG,
        units: CATALOG.units.filter((unit) => unit.unitDefinitionId !== "UNIT_UI_FIXTURE_GUARD"),
        combinedExerciseEncounters: [ACTIVE_ENCOUNTER],
      },
    });
    await openCombinedExercise(user);

    expect(encounterSelect()).toHaveValue(ACTIVE_ENCOUNTER.encounterId);
    expect(
      within(allySection()).getByRole("button", { name: `前衛1: ${ALPHA}を変更` }),
    ).toBeInTheDocument();
    expect(within(allySection()).getByRole("button", { name: FRONT_2 })).toBeInTheDocument();
  });

  // 自動で決まった既定を選択として保存すると、開催が入れ替わっても前回の敵のまま開く。
  it("follows the active encounter of the next catalog when the user never chose one", async () => {
    const user = userEvent.setup();
    const first = renderPage();
    await openCombinedExercise(user);
    await placeUnit(user, FRONT_1, ALPHA);
    first.unmount();

    renderPage({
      catalog: {
        ...CATALOG,
        combinedExerciseEncounters: [
          { ...ACTIVE_ENCOUNTER, active: false },
          { ...ENDED_ENCOUNTER, active: true },
        ],
      },
    });
    await openCombinedExercise(user);

    expect(encounterSelect()).toHaveValue(ENDED_ENCOUNTER.encounterId);
  });

  it("clears the allies while keeping the chosen encounter", async () => {
    const user = userEvent.setup();
    renderPage();
    await openCombinedExercise(user);
    await user.selectOptions(encounterSelect(), ENDED_ENCOUNTER.encounterId);
    await placeUnit(user, FRONT_1, ALPHA);
    await addFormation(user);

    await user.click(screen.getByRole("button", { name: "編成をクリア" }));

    expect(within(allyTabs()).getAllByRole("tab")).toHaveLength(1);
    expect(within(allySection()).getByRole("button", { name: FRONT_1 })).toBeInTheDocument();
    expect(encounterSelect()).toHaveValue(ENDED_ENCOUNTER.encounterId);
  });
});
