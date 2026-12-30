import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SimulateOptions } from "../shared/api/api-client.js";
import type {
  FormationStatPreviewApiResult,
  FormationStatPreviewRequest,
  FormationStatPreviewUnit,
} from "../shared/api/api-contract.js";
import {
  readyGetCatalogImpl,
  setUpMinimalFormation,
  stubFailingFetch,
  renderNormalBattleMode as render,
} from "../test/normal-battle-mode.js";
import { BattleSimulatorPage } from "./BattleSimulatorPage.js";

// The real definition-image-map.ts globs locally-synced, gitignored assets
// (apps/ui/scripts/sync-character-images.mjs) that are absent in CI. Mock it
// with a fixed map so the top-level imageMap wiring itself can be asserted
// deterministically, independent of what's synced on the machine running
// this test.
vi.mock("../features/catalog-selection/definition-image-map.js", () => ({
  unitImageMap: { UNIT_A: "/assets/unit-a.webp" },
  memoryImageMap: {},
  definitionImageMap: { UNIT_A: "/assets/unit-a.webp" },
}));

beforeEach(stubFailingFetch);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("BattleSimulatorPage — formation editing once the catalog is ready", () => {
  it("renders both formation editors and an initial validation error for empty formations", async () => {
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: /ALLY FORMATION/ })).toBeInTheDocument();
    });
    expect(screen.getByRole("heading", { name: /ENEMY FORMATION/ })).toBeInTheDocument();
    expect(screen.getByText("味方ユニットを1～5体設定してください。")).toBeInTheDocument();
    expect(screen.getByText("敵ユニットを1～5体設定してください。")).toBeInTheDocument();
  });

  it("UI-CT-003: opens the unit selection dialog from an empty slot, focused on the search input", async () => {
    const user = userEvent.setup();
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: /ALLY FORMATION/ })).toBeInTheDocument();
    });

    await user.click(screen.getAllByRole("button", { name: "前衛1にユニットを追加" })[0]!);

    expect(screen.getByRole("dialog", { name: "ユニットを選択" })).toBeInTheDocument();
    expect(screen.getByLabelText("ユニットを検索")).toHaveFocus();
  });

  it("UI-CT-113: selects a unit into the slot, closes the dialog, and returns focus to the slot", async () => {
    const user = userEvent.setup();
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: /ALLY FORMATION/ })).toBeInTheDocument();
    });

    const slotButton = screen.getAllByRole("button", { name: "前衛1にユニットを追加" })[0]!;
    await user.click(slotButton);
    await user.click(screen.getByRole("button", { name: "アルファを選択" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /前衛1: アルファを変更/ })).toHaveFocus();
  });

  it("renders the mapped image for a unit once selected into a formation slot", async () => {
    const user = userEvent.setup();
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: /ALLY FORMATION/ })).toBeInTheDocument();
    });

    await user.click(screen.getAllByRole("button", { name: "前衛1にユニットを追加" })[0]!);
    await user.click(screen.getByRole("button", { name: "アルファを選択" }));

    const images = screen.getAllByRole("img", { name: "アルファ" });
    expect(images.length).toBeGreaterThan(0);
    for (const image of images) {
      expect(image.tagName).toBe("IMG");
      expect(image.getAttribute("src")).toBe("/assets/unit-a.webp");
    }
  });

  it("UI-CT-007: blocks a 6th ally unit selection with a capacity notice instead of a state change", async () => {
    const user = userEvent.setup();
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: /ALLY FORMATION/ })).toBeInTheDocument();
    });

    const emptySlotLabels = [
      "前衛1にユニットを追加",
      "前衛2にユニットを追加",
      "前衛3にユニットを追加",
      "後衛1にユニットを追加",
      "後衛2にユニットを追加",
    ];
    for (const label of emptySlotLabels) {
      await user.click(screen.getAllByRole("button", { name: label })[0]!);
      await user.click(screen.getByRole("button", { name: "アルファを選択" }));
    }

    await user.click(screen.getAllByRole("button", { name: "後衛3にユニットを追加" })[0]!);

    expect(screen.getByText("1陣営に設定できるユニットは5体までです。")).toBeInTheDocument();
  });
});

describe("BattleSimulatorPage — 編成ステータスプレビュー (UI-AC-027)", () => {
  function previewUnit(side: "ALLY" | "ENEMY", maximumHp: number): FormationStatPreviewUnit {
    return {
      side,
      unitDefinitionId: "UNIT_A",
      formationPosition: { column: 0, row: "FRONT" },
      maximumHp,
      combatStats: {
        attack: 100,
        defense: 50,
        criticalRate: 12.5,
        actionSpeed: 12,
        affinityBonus: 25,
        criticalDamageBonus: 50,
      },
      // 補正前は補正後と別の値にして、切替が実際に効いていることを観測できるようにする。
      enhancedBaseStats: {
        maximumHp: maximumHp - 100,
        attack: 80,
        defense: 40,
        criticalRate: 10,
        actionSpeed: 12,
        affinityBonus: 25,
        criticalDamageBonus: 50,
      },
    };
  }

  /**
   * 応答は要求された枠数と同じ件数を返す（UI側の対応づけは並び順のため）。
   * 味方の最大HPは強化指定の有無で変え、「強化を変えると表示が追随する」ことを
   * 呼び出し回数に依存せず観測できるようにする。
   */
  function previewImplFor(allyEnhancedMaximumHp: number, allyPlainMaximumHp: number) {
    return vi.fn<
      (
        request: FormationStatPreviewRequest,
        options: SimulateOptions,
      ) => Promise<FormationStatPreviewApiResult>
    >((request) =>
      Promise.resolve({
        ok: true,
        response: {
          schemaVersion: 1,
          catalogRevision: "rev-1",
          units: [
            ...request.allyFormation.units.map(() =>
              previewUnit(
                "ALLY",
                request.allyFormation.enhancement === undefined
                  ? allyPlainMaximumHp
                  : allyEnhancedMaximumHp,
              ),
            ),
            ...request.enemyFormation.units.map(() => previewUnit("ENEMY", 999)),
          ],
        },
      }),
    );
  }

  function allyRegion() {
    return screen.getByRole("region", { name: /ALLY FORMATION/ });
  }

  it("UI-CT-039: refetches the preview when the enhancement changes, and the hovered slot shows the new values", async () => {
    const user = userEvent.setup();
    const previewFormationStatsImpl = previewImplFor(2500, 1000);
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
        previewFormationStatsImpl={previewFormationStatsImpl}
      />,
    );

    await setUpMinimalFormation(user);
    await waitFor(() => {
      expect(previewFormationStatsImpl).toHaveBeenCalled();
    });
    // 強化トグルOFFの陣営は強化なしの値を見ている。
    const [firstRequest] = previewFormationStatsImpl.mock.calls[0]!;
    expect(JSON.stringify(firstRequest)).not.toContain("enhancement");

    const allySlot = within(allyRegion()).getByRole("button", { name: /前衛1: アルファを変更/ });
    await user.hover(allySlot);
    await waitFor(() => {
      expect(within(allyRegion()).getByText("1,000")).toBeInTheDocument();
    });
    await user.unhover(allySlot);

    const callsBeforeToggle = previewFormationStatsImpl.mock.calls.length;
    await user.click(within(allyRegion()).getByRole("checkbox", { name: "強化を有効にする" }));

    await waitFor(() => {
      expect(previewFormationStatsImpl.mock.calls.length).toBeGreaterThan(callsBeforeToggle);
    });
    const [lastRequest] = previewFormationStatsImpl.mock.calls.at(-1)!;
    expect(lastRequest.allyFormation.enhancement).toBeDefined();
    expect(lastRequest.enemyFormation.enhancement).toBeUndefined();

    await user.hover(within(allyRegion()).getByRole("button", { name: /前衛1: アルファを変更/ }));
    await waitFor(() => {
      expect(within(allyRegion()).getByText("2,500")).toBeInTheDocument();
    });
  });

  it("UI-CT-072: one toggle switches every slot of both sides between the corrected and the pre-correction stats", async () => {
    const user = userEvent.setup();
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
        previewFormationStatsImpl={previewImplFor(2500, 1000)}
      />,
    );

    await setUpMinimalFormation(user);

    const allySlot = () =>
      within(allyRegion()).getByRole("button", { name: /前衛1: アルファを変更/ });
    await user.hover(allySlot());
    await waitFor(() => {
      expect(within(allyRegion()).getByText("1,000")).toBeInTheDocument();
    });
    await user.unhover(allySlot());

    await user.click(screen.getByRole("checkbox", { name: "補正前のステータスを表示" }));

    await user.hover(allySlot());
    await waitFor(() => {
      expect(within(allyRegion()).getByText("補正前ステータス")).toBeInTheDocument();
    });
    expect(within(allyRegion()).getByText("900")).toBeInTheDocument();
    expect(within(allyRegion()).queryByText("1,000")).not.toBeInTheDocument();
    await user.unhover(allySlot());

    // 同じトグルが敵側の枠にも効く（枠ごとの状態ではない）。
    const enemyRegion = screen.getByRole("region", { name: /ENEMY FORMATION/ });
    const enemySlot = within(enemyRegion).getByRole("button", { name: /前衛1: アルファを変更/ });
    await user.hover(enemySlot);
    await waitFor(() => {
      expect(within(enemyRegion).getByText("補正前ステータス")).toBeInTheDocument();
    });
    expect(within(enemyRegion).getByText("899")).toBeInTheDocument();
  });

  it("UI-CT-073: an API response without enhancedBaseStats keeps the corrected preview working and says the pre-correction stats are unavailable", async () => {
    const user = userEvent.setup();
    const previewFormationStatsImpl = vi.fn<
      (
        request: FormationStatPreviewRequest,
        options: SimulateOptions,
      ) => Promise<FormationStatPreviewApiResult>
    >((request) =>
      Promise.resolve({
        ok: true,
        response: {
          schemaVersion: 1,
          catalogRevision: "rev-1",
          units: [
            ...request.allyFormation.units.map(() => {
              const { enhancedBaseStats: _dropped, ...withoutBase } = previewUnit("ALLY", 1000);
              return withoutBase;
            }),
            ...request.enemyFormation.units.map(() => previewUnit("ENEMY", 999)),
          ],
        },
      }),
    );
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
        previewFormationStatsImpl={previewFormationStatsImpl}
      />,
    );

    await setUpMinimalFormation(user);

    const allySlot = () =>
      within(allyRegion()).getByRole("button", { name: /前衛1: アルファを変更/ });
    // 補正後は従来どおり表示される（プレビュー全体を契約違反で落とさない）。
    await user.hover(allySlot());
    await waitFor(() => {
      expect(within(allyRegion()).getByText("1,000")).toBeInTheDocument();
    });
    await user.unhover(allySlot());

    await user.click(screen.getByRole("checkbox", { name: "補正前のステータスを表示" }));

    await user.hover(allySlot());
    await waitFor(() => {
      expect(
        within(allyRegion()).getByText("補正前ステータスは取得できませんでした"),
      ).toBeInTheDocument();
    });
    // 補正後の値が補正前として出てはならない。
    expect(within(allyRegion()).queryByText("1,000")).not.toBeInTheDocument();
  });

  it("UI-CT-040: keeps the battle submittable when the preview request fails", async () => {
    const user = userEvent.setup();
    const previewFormationStatsImpl = vi.fn<
      (
        request: FormationStatPreviewRequest,
        options: SimulateOptions,
      ) => Promise<FormationStatPreviewApiResult>
    >(() =>
      Promise.resolve({
        ok: false,
        status: 500,
        error: { kind: "SERVER", message: "boom" },
      }),
    );
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
        previewFormationStatsImpl={previewFormationStatsImpl}
      />,
    );

    await setUpMinimalFormation(user);
    await waitFor(() => {
      expect(previewFormationStatsImpl).toHaveBeenCalled();
    });

    expect(screen.getByRole("button", { name: "戦闘を開始" })).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await user.hover(within(allyRegion()).getByRole("button", { name: /前衛1: アルファを変更/ }));
    expect(within(allyRegion()).getByText("ステータスを取得できませんでした")).toBeInTheDocument();
  });
});
