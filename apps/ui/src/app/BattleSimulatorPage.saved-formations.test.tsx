import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GetCatalogOptions } from "../shared/api/api-client.js";
import type {
  BattleSimulationCatalogResponse,
  CatalogApiResult,
  SimulationApiResult,
} from "../shared/api/api-contract.js";
import { toStoredSavedFormations } from "../features/saved-formations/saved-formation-codec.js";
import type { SavedFormation } from "../features/saved-formations/saved-formation-codec.js";
import { SAVED_FORMATIONS_STORAGE_KEY } from "../features/saved-formations/use-saved-formations.js";
import { BattleSimulatorPage } from "./BattleSimulatorPage.js";

vi.mock("../features/catalog-selection/definition-image-map.js", () => ({
  unitImageMap: {},
  memoryImageMap: {},
  definitionImageMap: {},
}));

// プレビューはpage自身が編成の変化に反応して取りに行く。実fetchへ出さない。
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function catalogResponse(): BattleSimulationCatalogResponse {
  return {
    schemaVersion: 1,
    catalogRevision: "rev-1",
    units: [
      {
        unitDefinitionId: "UNIT_A",
        displayName: "アルファ",
        characterName: "Alpha",
        attribute: "CUTE",
        unitType: "ATTACKER",
        role: "PHYSICAL_ATTACKER",
        positionAptitudes: ["FRONT", "BACK"],
      },
      {
        unitDefinitionId: "UNIT_B",
        displayName: "ベータ",
        characterName: "Beta",
        attribute: "SMART",
        unitType: "DEFENDER",
        role: "TANK",
        positionAptitudes: ["FRONT", "BACK"],
      },
      {
        unitDefinitionId: "UNIT_EX",
        displayName: "エクサ",
        characterName: "Exa",
        category: "EXERCISE_ENEMY",
        exerciseActive: true,
        attribute: "COOL",
        unitType: "ATTACKER",
        role: "TANK",
        positionAptitudes: ["FRONT"],
      },
    ],
    memories: [{ memoryDefinitionId: "MEM_A", displayName: "メモリーA" }],
  };
}

function renderPage(
  overrides: {
    getCatalogImpl?: (options: GetCatalogOptions) => Promise<CatalogApiResult>;
    simulateImpl?: () => Promise<SimulationApiResult>;
  } = {},
) {
  return render(
    <BattleSimulatorPage
      apiBaseUrl="https://api.example.com"
      getCatalogImpl={
        overrides.getCatalogImpl ??
        (() => Promise.resolve({ ok: true, response: catalogResponse() }))
      }
      {...(overrides.simulateImpl !== undefined ? { simulateImpl: overrides.simulateImpl } : {})}
    />,
  );
}

async function openMode(user: UserEvent, label: "通常戦闘" | "戦術演習" | "総力戦") {
  await user.click(screen.getByRole("tab", { name: label }));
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

function entryButton(section: HTMLElement) {
  return within(section).getByRole("button", { name: "保存／呼び出し" });
}

async function placeUnit(user: UserEvent, section: HTMLElement, slot: string, name: string) {
  await user.click(within(section).getByRole("button", { name: `${slot}にユニットを追加` }));
  await user.click(screen.getByRole("button", { name: `${name}を選択` }));
}

async function placeMemory(user: UserEvent, section: HTMLElement, index: number, name: string) {
  await user.click(within(section).getByRole("button", { name: `メモリー${String(index)}を追加` }));
  await user.click(screen.getByRole("button", { name: `${name}を選択` }));
}

async function setUnitLevel(user: UserEvent, section: HTMLElement, level: string) {
  await user.click(within(section).getByRole("button", { name: /の強化を編集/ }));
  const input = screen.getByLabelText("現在レベル");
  await user.clear(input);
  await user.type(input, level);
  await user.click(screen.getByRole("button", { name: "閉じる" }));
}

async function unitLevelIn(user: UserEvent, section: HTMLElement): Promise<unknown> {
  await user.click(within(section).getByRole("button", { name: /の強化を編集/ }));
  const value = screen.getByLabelText<HTMLInputElement>("現在レベル").valueAsNumber;
  await user.click(screen.getByRole("button", { name: "閉じる" }));
  return value;
}

function savedDialog() {
  return screen.getByRole("dialog", { name: /の編成を保存・呼び出し/ });
}

async function saveAs(user: UserEvent, section: HTMLElement, name: string) {
  await user.click(entryButton(section));
  await user.type(within(savedDialog()).getByRole("textbox", { name: "保存する名前" }), name);
  await user.click(within(savedDialog()).getByRole("button", { name: "保存" }));
  await within(savedDialog()).findByText(`「${name}」を保存しました`);
  await user.click(within(savedDialog()).getByRole("button", { name: "閉じる" }));
}

async function loadInto(user: UserEvent, section: HTMLElement, name: string) {
  await user.click(entryButton(section));
  const list = await within(savedDialog()).findByRole("list", { name: "保存した編成" });
  const row = await within(list).findByRole("listitem", { name });
  await user.click(within(row).getByRole("button", { name: "呼び出し" }));
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
}

function preset(
  name: string,
  units: Readonly<Record<string, string>>,
  memoryDefinitionIds: readonly (string | null)[] = [null, null, null, null, null, null],
): SavedFormation {
  return {
    id: `id-${name}`,
    name,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    slots: (["FRONT", "REAR"] as const).flatMap((row) =>
      ([0, 1, 2] as const).map((column) => {
        const unitDefinitionId = units[`${row}:${String(column)}`];
        return unitDefinitionId === undefined ? { row, column } : { row, column, unitDefinitionId };
      }),
    ),
    memoryDefinitionIds,
  };
}

function seed(...presets: SavedFormation[]) {
  window.localStorage.setItem(
    SAVED_FORMATIONS_STORAGE_KEY,
    JSON.stringify(toStoredSavedFormations(presets)),
  );
}

const MISSING = preset("消えた定義", { "FRONT:0": "UNIT_GONE", "FRONT:1": "UNIT_A" }, [
  "MEM_GONE",
  "MEM_A",
  null,
  null,
  null,
  null,
]);
const NOTICE = "Catalogに無いユニット1体・メモリー1件を空にしました";

describe("BattleSimulatorPage — saved formations entry (UI-CT-212)", () => {
  it("offers the entry on both sides of the battle and total war modes and only on the exercise ally", async () => {
    const user = userEvent.setup();
    renderPage();

    await openMode(user, "通常戦闘");
    expect(entryButton(allySection())).toBeEnabled();
    expect(entryButton(enemySection())).toBeEnabled();

    await openMode(user, "戦術演習");
    expect(entryButton(allySection())).toBeEnabled();
    expect(
      within(enemySection()).queryByRole("button", { name: "保存／呼び出し" }),
    ).not.toBeInTheDocument();

    await openMode(user, "総力戦");
    expect(entryButton(allySection())).toBeEnabled();
    expect(entryButton(enemySection())).toBeEnabled();
  });

  it("has no entry until the Catalog is ready", () => {
    renderPage({ getCatalogImpl: () => new Promise<CatalogApiResult>(() => undefined) });
    expect(screen.queryByRole("button", { name: "保存／呼び出し" })).not.toBeInTheDocument();
  });

  it("disables the entry while a run is in flight", async () => {
    const user = userEvent.setup();
    renderPage({ simulateImpl: () => new Promise<SimulationApiResult>(() => undefined) });
    await openMode(user, "通常戦闘");
    await placeUnit(user, allySection(), "前衛1", "アルファ");
    await placeUnit(user, enemySection(), "前衛1", "ベータ");

    await user.click(screen.getByRole("button", { name: "戦闘を開始" }));

    expect(entryButton(allySection())).toBeDisabled();
    expect(entryButton(enemySection())).toBeDisabled();
  });

  it("focuses the name input and returns focus to the entry when closed with Escape", async () => {
    const user = userEvent.setup();
    renderPage();
    await openMode(user, "通常戦闘");

    await user.click(entryButton(enemySection()));
    expect(screen.getByRole("dialog", { name: "敵の編成を保存・呼び出し" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "保存する名前" })).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(entryButton(enemySection())).toHaveFocus();
  });
});

describe("BattleSimulatorPage — loading a saved formation (UI-CT-214)", () => {
  it("restores the saved side with the ally's own levels and leaves the toggle and the other side alone", async () => {
    const user = userEvent.setup();
    renderPage();
    await openMode(user, "通常戦闘");
    await user.click(within(allySection()).getByRole("checkbox", { name: /強化/ }));
    await placeUnit(user, allySection(), "後衛3", "アルファ");
    await placeMemory(user, allySection(), 2, "メモリーA");
    await setUnitLevel(user, allySection(), "220");
    await saveAs(user, allySection(), "主力");

    await user.click(screen.getByRole("button", { name: "編成をクリア" }));
    await placeUnit(user, enemySection(), "前衛1", "ベータ");
    await user.click(within(allySection()).getByRole("checkbox", { name: /強化/ }));
    expect(within(allySection()).getByRole("checkbox", { name: /強化/ })).toBeChecked();
    await loadInto(user, allySection(), "主力");

    expect(
      within(allySection()).getByRole("button", { name: /後衛3: アルファを変更/ }),
    ).toBeInTheDocument();
    expect(
      within(allySection()).getByRole("button", { name: /メモリー2: メモリーA/ }),
    ).toBeInTheDocument();
    expect(within(allySection()).getByRole("checkbox", { name: /強化/ })).toBeChecked();
    expect(entryButton(allySection())).toHaveFocus();
    expect(await unitLevelIn(user, allySection())).toBe(220);
    expect(
      within(enemySection()).getByRole("button", { name: /前衛1: ベータを変更/ }),
    ).toBeInTheDocument();
  });

  it("loads an ally preset into the enemy with default enhancement instead of the previous input", async () => {
    const user = userEvent.setup();
    seed(preset("味方の編成", { "FRONT:0": "UNIT_A" }));
    renderPage();
    await openMode(user, "通常戦闘");
    await user.click(within(enemySection()).getByRole("checkbox", { name: /強化/ }));
    await placeUnit(user, enemySection(), "前衛1", "アルファ");
    await setUnitLevel(user, enemySection(), "250");

    await loadInto(user, enemySection(), "味方の編成");

    expect(within(enemySection()).getByRole("checkbox", { name: /強化/ })).toBeChecked();
    expect(await unitLevelIn(user, enemySection())).toBe(200);
  });
});

describe("BattleSimulatorPage — loading in the total war mode (UI-CT-215)", () => {
  it("changes only the displayed formation of the side", async () => {
    const user = userEvent.setup();
    seed(preset("二番手", { "FRONT:0": "UNIT_B" }));
    renderPage();
    await openMode(user, "総力戦");
    await placeUnit(user, allySection(), "前衛1", "アルファ");
    const allyPanel = allySection().closest("[data-formation-side='ally']") as HTMLElement;
    await user.click(within(allyPanel).getByRole("button", { name: "編成を追加" }));
    await user.click(within(allyPanel).getByRole("button", { name: "編成を追加" }));
    await user.click(
      within(screen.getByRole("tablist", { name: "味方の編成" })).getByRole("tab", {
        name: /編成2/,
      }),
    );

    await loadInto(user, allySection(), "二番手");

    const tabs = within(screen.getByRole("tablist", { name: "味方の編成" }));
    expect(tabs.getAllByRole("tab")).toHaveLength(3);
    expect(
      within(allySection()).getByRole("button", { name: /前衛1: ベータを変更/ }),
    ).toBeInTheDocument();
    await user.click(tabs.getByRole("tab", { name: /編成1/ }));
    expect(
      within(allySection()).getByRole("button", { name: /前衛1: アルファを変更/ }),
    ).toBeInTheDocument();
    await user.click(tabs.getByRole("tab", { name: /編成3/ }));
    expect(
      within(allySection()).getByRole("button", { name: "前衛1にユニットを追加" }),
    ).toBeInTheDocument();
  });
});

describe("BattleSimulatorPage — definitions missing from the Catalog (UI-CT-216)", () => {
  it("empties only the missing slots, notifies under the heading and clears the notice on the next edit", async () => {
    const user = userEvent.setup();
    seed(MISSING);
    renderPage();
    await openMode(user, "通常戦闘");

    await loadInto(user, allySection(), "消えた定義");

    expect(within(allySection()).getByRole("status")).toHaveTextContent(NOTICE);
    expect(
      within(allySection()).getByRole("button", { name: "前衛1にユニットを追加" }),
    ).toBeInTheDocument();
    expect(
      within(allySection()).getByRole("button", { name: /前衛2: アルファを変更/ }),
    ).toBeInTheDocument();
    expect(within(enemySection()).queryByText(NOTICE)).not.toBeInTheDocument();
    expect(window.localStorage.getItem(SAVED_FORMATIONS_STORAGE_KEY)).toContain("UNIT_GONE");

    await placeUnit(user, allySection(), "前衛1", "ベータ");
    expect(within(allySection()).queryByText(NOTICE)).not.toBeInTheDocument();
  });

  it("renews the notice on every load even when the counts are the same", async () => {
    const user = userEvent.setup();
    seed(
      MISSING,
      preset("別の消えた定義", { "REAR:0": "UNIT_GONE", "REAR:1": "UNIT_A" }, [
        "MEM_GONE",
        "MEM_A",
        null,
        null,
        null,
        null,
      ]),
    );
    renderPage();
    await openMode(user, "通常戦闘");

    await loadInto(user, allySection(), "消えた定義");
    const first = within(allySection()).getByText(NOTICE);
    await loadInto(user, allySection(), "別の消えた定義");

    const second = within(allySection()).getByText(NOTICE);
    expect(within(allySection()).getByRole("status")).toContainElement(second);
    // 読み上げ領域の中のDOMが変わらないと、同じ文言の2回目の結果は読み上げられない。
    expect(second).not.toBe(first);
    expect(first).not.toBeInTheDocument();
  });

  it("clears the notice when a unit's enhancement of the loaded side is edited", async () => {
    const user = userEvent.setup();
    seed(MISSING);
    renderPage();
    await openMode(user, "通常戦闘");
    await user.click(within(enemySection()).getByRole("checkbox", { name: /強化/ }));

    await loadInto(user, enemySection(), "消えた定義");
    expect(within(enemySection()).getByRole("status")).toHaveTextContent(NOTICE);

    await setUnitLevel(user, enemySection(), "230");
    expect(within(enemySection()).queryByText(NOTICE)).not.toBeInTheDocument();
  });

  it("clears the notice with 編成をクリア in the battle and exercise modes", async () => {
    const user = userEvent.setup();
    seed(MISSING);
    renderPage();
    for (const mode of ["通常戦闘", "戦術演習"] as const) {
      await openMode(user, mode);
      await loadInto(user, allySection(), "消えた定義");
      expect(within(allySection()).getByRole("status")).toHaveTextContent(NOTICE);

      await user.click(screen.getByRole("button", { name: "編成をクリア" }));
      expect(within(allySection()).queryByText(NOTICE)).not.toBeInTheDocument();
    }
  });

  it("ties the notice to the formation in the total war mode, follows removals and is dropped by 編成をクリア", async () => {
    const user = userEvent.setup();
    seed(MISSING);
    renderPage();
    await openMode(user, "総力戦");
    const allyPanel = () => allySection().closest("[data-formation-side='ally']") as HTMLElement;
    const tabs = () => within(screen.getByRole("tablist", { name: "味方の編成" }));
    const status = () => within(allySection()).getByRole("status");
    await placeUnit(user, allySection(), "前衛1", "ベータ");
    await user.click(within(allyPanel()).getByRole("button", { name: "編成を追加" }));
    await user.click(within(allyPanel()).getByRole("button", { name: "編成を追加" }));
    await user.click(tabs().getByRole("tab", { name: /編成2/ }));
    await loadInto(user, allySection(), "消えた定義");
    expect(status()).toHaveTextContent(NOTICE);

    await user.click(tabs().getByRole("tab", { name: /編成1/ }));
    expect(within(allySection()).queryByText(NOTICE)).not.toBeInTheDocument();
    await user.click(tabs().getByRole("tab", { name: /編成2/ }));
    expect(status()).toHaveTextContent(NOTICE);

    // 編成1を消すと、通知は繰り上がった旧編成2（新しい編成1）に出て、旧編成3には出ない。
    await user.click(tabs().getByRole("tab", { name: /編成1/ }));
    await user.click(within(allyPanel()).getByRole("button", { name: "この編成を削除" }));
    expect(tabs().getAllByRole("tab")).toHaveLength(2);
    expect(
      within(allySection()).getByRole("button", { name: /前衛2: アルファを変更/ }),
    ).toBeInTheDocument();
    expect(status()).toHaveTextContent(NOTICE);
    await user.click(tabs().getByRole("tab", { name: /編成2/ }));
    expect(within(allySection()).queryByText(NOTICE)).not.toBeInTheDocument();

    // 通知の出た編成そのものを消すと通知も消える。
    await user.click(tabs().getByRole("tab", { name: /編成1/ }));
    await user.click(within(allyPanel()).getByRole("button", { name: "この編成を削除" }));
    expect(tabs().getAllByRole("tab")).toHaveLength(1);
    expect(within(allySection()).queryByText(NOTICE)).not.toBeInTheDocument();

    // 「編成をクリア」は表示していない編成の通知も捨てる。
    await user.click(within(allyPanel()).getByRole("button", { name: "編成を追加" }));
    await loadInto(user, allySection(), "消えた定義");
    await user.click(tabs().getByRole("tab", { name: /編成1/ }));
    await user.click(screen.getByRole("button", { name: "編成をクリア" }));
    await user.click(within(allyPanel()).getByRole("button", { name: "編成を追加" }));
    expect(tabs().getByRole("tab", { name: /編成2/ })).toHaveAttribute("aria-selected", "true");
    expect(within(allySection()).queryByText(NOTICE)).not.toBeInTheDocument();
  });

  it("loads a duplicate unit into a total war formation and leaves it to the pre-submit validation", async () => {
    const user = userEvent.setup();
    seed(preset("重複", { "FRONT:0": "UNIT_A", "FRONT:1": "UNIT_A" }));
    renderPage();
    await openMode(user, "総力戦");
    await placeUnit(user, enemySection(), "前衛1", "ベータ");

    await loadInto(user, allySection(), "重複");

    expect(
      screen.getByText(
        "味方の編成1: 1つの編成に同じユニットは1体までです。別の編成へ移してください。",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "総力戦を開始" })).toBeDisabled();
  });
});
