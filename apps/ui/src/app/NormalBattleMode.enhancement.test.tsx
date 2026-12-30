import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SimulateOptions } from "../shared/api/api-client.js";
import type {
  BattleSimulationRequest,
  FormationStatPreviewApiResult,
  FormationStatPreviewRequest,
  SimulationApiResult,
} from "../shared/api/api-contract.js";
import {
  catalogResponse,
  readyGetCatalogImpl,
  setUpMinimalFormation,
  simulationResponse,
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

describe("BattleSimulatorPage — 強化指定 (M11, UI-AC-023〜026)", () => {
  async function submitWith(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: "戦闘を開始" }));
  }

  it("UI-CT-033: a submit with the enhancement toggle off (default) sends no enhancement property at all", async () => {
    const user = userEvent.setup();
    const simulateImpl = vi.fn<
      (req: BattleSimulationRequest, options: SimulateOptions) => Promise<SimulationApiResult>
    >(() => Promise.resolve({ ok: true, response: simulationResponse() }));
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
        simulateImpl={simulateImpl}
      />,
    );
    await setUpMinimalFormation(user);

    await submitWith(user);

    const [sentRequest] = simulateImpl.mock.calls[0]!;
    expect(sentRequest.allyFormation).not.toHaveProperty("enhancement");
    expect(sentRequest.enemyFormation).not.toHaveProperty("enhancement");
    expect(sentRequest.allyFormation.units[0]).not.toHaveProperty("enhancement");
    expect(JSON.stringify(sentRequest)).not.toContain("enhancement");
  });

  it("UI-CT-034: turning the toggle on sends the nine academy levels, and a blank level blocks the submit with a field error", async () => {
    const user = userEvent.setup();
    const simulateImpl = vi.fn<
      (req: BattleSimulationRequest, options: SimulateOptions) => Promise<SimulationApiResult>
    >(() => Promise.resolve({ ok: true, response: simulationResponse() }));
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
        simulateImpl={simulateImpl}
      />,
    );
    await setUpMinimalFormation(user);

    const allyToggle = screen.getAllByRole("checkbox", { name: /強化/ })[0]!;
    await user.click(allyToggle);
    const physical = screen.getAllByLabelText("物理")[0]!;
    await user.clear(physical);

    expect(screen.getByRole("button", { name: "戦闘を開始" })).toBeDisabled();
    expect(
      screen.getAllByText("学園レベルは1以上の整数で入力してください。").length,
    ).toBeGreaterThan(0);

    await user.type(physical, "50");
    await submitWith(user);

    const [sentRequest] = simulateImpl.mock.calls[0]!;
    expect(sentRequest.allyFormation.enhancement).toEqual({
      academyLevels: {
        unitTypes: { PHYSICAL: 50, ENERGY: 1, AGILE: 1 },
        attributes: { AGGRESSIVE: 1, SHY: 1, CUTE: 1, SMART: 1, COMICAL: 1, CLEVER: 1 },
      },
    });
    expect(sentRequest.enemyFormation).not.toHaveProperty("enhancement");
  });

  it("UI-CT-036: the unit enhancement dialog stays closed while the side's toggle is off, and the screen says to turn it on", async () => {
    const user = userEvent.setup();
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
      />,
    );
    await setUpMinimalFormation(user);

    const enhancementButton = screen.getAllByRole("button", { name: /の強化を編集/ })[0]!;
    expect(enhancementButton).toBeDisabled();
    await user.click(enhancementButton);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.getAllByText("強化をONにすると、ユニットごとのレベル・ギアを編集できます。").length,
    ).toBeGreaterThan(0);
  });

  it("UI-CT-035: with the toggle on, the dialog edits the level and a gear, and the submit carries them", async () => {
    const user = userEvent.setup();
    const simulateImpl = vi.fn<
      (req: BattleSimulationRequest, options: SimulateOptions) => Promise<SimulationApiResult>
    >(() => Promise.resolve({ ok: true, response: simulationResponse() }));
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
        simulateImpl={simulateImpl}
      />,
    );
    await setUpMinimalFormation(user);

    await user.click(screen.getAllByRole("checkbox", { name: /強化/ })[0]!);
    await user.click(screen.getAllByRole("button", { name: /の強化を編集/ })[0]!);

    const level = screen.getByLabelText("現在レベル");
    await user.clear(level);
    await user.type(level, "220");
    await user.selectOptions(screen.getByLabelText("ギア3 の対象ステータス"), "ATTACK");
    await user.selectOptions(screen.getByLabelText("ギア3 の種別"), "III");
    await user.selectOptions(screen.getByLabelText("ギア3 のランク"), "S");
    await user.click(screen.getByRole("button", { name: "閉じる" }));

    await submitWith(user);

    const [sentRequest] = simulateImpl.mock.calls[0]!;
    expect(sentRequest.allyFormation.units[0]?.enhancement).toEqual({
      level: 220,
      rank: 5,
      gears: [{ stat: "ATTACK", tier: "III", grade: "S" }],
    });
  });

  it("UI-CT-264: 強化ダイアログで属性ダメージギアを変えると、サブ属性の有利属性ボーナスが取り直した値に変わる（R-ATR-03）", async () => {
    const user = userEvent.setup();
    const catalog = catalogResponse();
    const [unitA, ...others] = catalog.units;
    // ギア1個につき+2%ptとして、送られたギアの数から応答を作る。
    const preview = (request: FormationStatPreviewRequest) => {
      const unitsOf = (side: "ALLY" | "ENEMY", formation: typeof request.allyFormation) =>
        formation.units.map((unit) => ({
          side,
          unitDefinitionId: unit.unitDefinitionId,
          formationPosition: unit.position,
          maximumHp: 1000,
          combatStats: {
            attack: 100,
            defense: 100,
            criticalRate: 10,
            actionSpeed: 10,
            affinityBonus: 25,
            criticalDamageBonus: 50,
            subAffinityBonus:
              (side === "ALLY" ? 15 : 90) +
              2 *
                (unit.enhancement?.gears ?? []).filter(({ stat }) => stat === "AFFINITY_BONUS")
                  .length,
          },
        }));
      return Promise.resolve<FormationStatPreviewApiResult>({
        ok: true,
        response: {
          schemaVersion: 1,
          catalogRevision: "rev-1",
          units: [
            ...unitsOf("ALLY", request.allyFormation),
            ...unitsOf("ENEMY", request.enemyFormation),
          ],
        },
      });
    };
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={() =>
          Promise.resolve({
            ok: true,
            response: {
              ...catalog,
              units: [{ ...unitA!, subAttribute: "AGGRESSIVE" }, ...others],
            },
          })
        }
        previewFormationStatsImpl={preview}
      />,
    );
    await setUpMinimalFormation(user);
    await user.click(screen.getAllByRole("checkbox", { name: /強化/ })[0]!);
    await user.click(screen.getAllByRole("button", { name: /の強化を編集/ })[0]!);
    const dialog = within(screen.getByRole("dialog"));
    expect(await dialog.findByText("サブ属性有利属性 15%")).toBeInTheDocument();

    await user.selectOptions(dialog.getByLabelText("ギア1 の対象ステータス"), "AFFINITY_BONUS");
    await user.selectOptions(dialog.getByLabelText("ギア1 の種別"), "III");
    await user.selectOptions(dialog.getByLabelText("ギア1 のランク"), "S");

    expect(await dialog.findByText("サブ属性有利属性 17%")).toBeInTheDocument();
  });

  it("UI-CT-037: a 422 violation under enhancement is shown on the input it came from", async () => {
    const user = userEvent.setup();
    const simulateImpl = vi.fn<
      (req: BattleSimulationRequest, options: SimulateOptions) => Promise<SimulationApiResult>
    >(() =>
      Promise.resolve({
        ok: false,
        status: 422,
        error: {
          kind: "VALIDATION",
          code: "INVALID_COMMAND",
          message: "リクエストに不備があります。",
          violations: [
            {
              path: "/allyFormation/units/0/enhancement/level",
              message: 'must be 200 because "UNIT_A" declares no levelGrowth, got 220',
            },
            {
              path: "/allyFormation/enhancement/academyLevels/unitTypes/PHYSICAL",
              message: "must be an integer of at least 1, got 0",
            },
          ],
        },
      }),
    );
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
        simulateImpl={simulateImpl}
      />,
    );
    await setUpMinimalFormation(user);

    await user.click(screen.getAllByRole("checkbox", { name: /強化/ })[0]!);
    await user.click(screen.getAllByRole("button", { name: /の強化を編集/ })[0]!);
    const level = screen.getByLabelText("現在レベル");
    await user.clear(level);
    await user.type(level, "220");
    await user.click(screen.getByRole("button", { name: "閉じる" }));
    await submitWith(user);

    await waitFor(() => {
      expect(screen.getAllByLabelText("物理")[0]).toHaveAttribute("aria-invalid", "true");
    });

    // 成長値を持たないユニットのレベル違反はダイアログ内の該当入力へ表示する。
    await user.click(screen.getAllByRole("button", { name: /の強化を編集/ })[0]!);
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByLabelText("現在レベル")).toHaveAttribute("aria-invalid", "true");
    expect(dialog.getByText(/declares no levelGrowth/)).toBeInTheDocument();
  });

  it("UI-CT-115/UI-CMP-030: turning the toggle back off after editing a unit level keeps the submit available and sends no enhancement", async () => {
    const user = userEvent.setup();
    const simulateImpl = vi.fn<
      (req: BattleSimulationRequest, options: SimulateOptions) => Promise<SimulationApiResult>
    >(() => Promise.resolve({ ok: true, response: simulationResponse() }));
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
        simulateImpl={simulateImpl}
      />,
    );
    await setUpMinimalFormation(user);

    const allyToggle = screen.getAllByRole("checkbox", { name: /強化/ })[0]!;
    await user.click(allyToggle);
    await user.click(screen.getAllByRole("button", { name: /の強化を編集/ })[0]!);
    const level = screen.getByLabelText("現在レベル");
    await user.clear(level);
    await user.type(level, "220");
    await user.click(screen.getByRole("button", { name: "閉じる" }));

    // draftへ残ったLv220は、トグルOFFでは送信対象から外れるだけで送信を妨げない。
    await user.click(allyToggle);

    expect(
      screen.queryByText("ユニット強化は陣営の強化をONにしてから設定してください。"),
    ).not.toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "戦闘を開始" });
    expect(submit).toBeEnabled();
    await user.click(submit);

    const [sentRequest] = simulateImpl.mock.calls[0]!;
    expect(JSON.stringify(sentRequest)).not.toContain("enhancement");
  });
});

// docs/ui-design/01_UI要求・画面設計.md §5.6・§5.7（UI-AC-035〜039）
describe("BattleSimulatorPage — レベルリンク (UI-CT-075〜081)", () => {
  function allySection() {
    return screen.getByRole("region", { name: /ALLY FORMATION/ });
  }

  async function enableAllyLink(user: UserEvent, level: string) {
    await user.click(within(allySection()).getByRole("checkbox", { name: /強化/ }));
    await user.click(within(allySection()).getByRole("checkbox", { name: "レベルリンク" }));
    const linkLevel = within(allySection()).getByLabelText("リンクレベル");
    await user.clear(linkLevel);
    await user.type(linkLevel, level);
  }

  function successImpl() {
    return vi.fn<
      (req: BattleSimulationRequest, options: SimulateOptions) => Promise<SimulationApiResult>
    >(() => Promise.resolve({ ok: true, response: simulationResponse() }));
  }

  // UI-CT-075
  it("sends the link level for every ally unit, including a slot whose dialog was never opened", async () => {
    const user = userEvent.setup();
    const simulateImpl = successImpl();
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
        simulateImpl={simulateImpl}
      />,
    );
    await setUpMinimalFormation(user);
    await user.click(within(allySection()).getByRole("button", { name: "前衛2にユニットを追加" }));
    await user.click(screen.getByRole("button", { name: "アルファを選択" }));

    await enableAllyLink(user, "260");
    await user.click(screen.getByRole("button", { name: "戦闘を開始" }));

    const [sentRequest] = simulateImpl.mock.calls[0]!;
    expect(sentRequest.allyFormation.units.map((unit) => unit.enhancement?.level)).toEqual([
      260, 260,
    ]);
    expect(JSON.stringify(sentRequest)).not.toContain("levelLink");
    // 敵陣営はトグルOFFのままなので独立して従来どおり。
    expect(sentRequest.enemyFormation).not.toHaveProperty("enhancement");
  });

  // UI-CT-077
  it("keeps an excluded slot on its own level, seeded from the link level", async () => {
    const user = userEvent.setup();
    const simulateImpl = successImpl();
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
        simulateImpl={simulateImpl}
      />,
    );
    await setUpMinimalFormation(user);
    await enableAllyLink(user, "260");

    await user.click(within(allySection()).getByRole("button", { name: /の強化を編集/ }));
    await user.click(screen.getByRole("checkbox", { name: "レベルリンクから外す" }));
    // 外した瞬間はリンクレベルがシードされる（跳ね戻りを見せない。UI-AC-036）。
    const level = screen.getByLabelText("現在レベル");
    expect(level).toHaveValue(260);
    await user.clear(level);
    await user.type(level, "180");
    await user.click(screen.getByRole("button", { name: "閉じる" }));

    await user.click(screen.getByRole("button", { name: "戦闘を開始" }));

    const [sentRequest] = simulateImpl.mock.calls[0]!;
    expect(sentRequest.allyFormation.units[0]?.enhancement?.level).toBe(180);
  });

  // UI-CT-078
  it("blocks the submit on an unusable link level, but not on a blank level of a linked slot", async () => {
    const user = userEvent.setup();
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
      />,
    );
    await setUpMinimalFormation(user);
    await enableAllyLink(user, "260");

    // リンクON前に打ちかけた`""`は、リンク中は送信に使われないので送信を止めない。
    await user.click(within(allySection()).getByRole("button", { name: /の強化を編集/ }));
    await user.click(screen.getByRole("checkbox", { name: "レベルリンクから外す" }));
    await user.clear(screen.getByLabelText("現在レベル"));
    await user.click(screen.getByRole("checkbox", { name: "レベルリンクから外す" }));
    await user.click(screen.getByRole("button", { name: "閉じる" }));

    expect(screen.getByRole("button", { name: "戦闘を開始" })).toBeEnabled();

    await user.clear(within(allySection()).getByLabelText("リンクレベル"));

    expect(screen.getByRole("button", { name: "戦闘を開始" })).toBeDisabled();
    expect(
      screen.getAllByText("リンクレベルは1以上の整数で入力してください。").length,
    ).toBeGreaterThan(0);
  });

  // UI-CT-079: R-ENH-05 #5 の422はリンク中でも該当入力へ出す（UI-API-019の維持）。
  it("maps a levelGrowth 422 onto the read-only level input of the linked slot", async () => {
    const user = userEvent.setup();
    const simulateImpl = vi.fn<
      (req: BattleSimulationRequest, options: SimulateOptions) => Promise<SimulationApiResult>
    >(() =>
      Promise.resolve({
        ok: false,
        status: 422,
        error: {
          kind: "VALIDATION",
          code: "INVALID_COMMAND",
          message: "リクエストに不備があります。",
          violations: [
            {
              path: "/allyFormation/units/0/enhancement/level",
              message: 'must be 200 because "UNIT_A" declares no levelGrowth, got 260',
            },
          ],
        },
      }),
    );
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
        simulateImpl={simulateImpl}
      />,
    );
    await setUpMinimalFormation(user);
    await enableAllyLink(user, "260");
    await user.click(screen.getByRole("button", { name: "戦闘を開始" }));

    await waitFor(() => {
      expect(screen.getByText(/リクエストに不備があります。/)).toBeInTheDocument();
    });
    await user.click(within(allySection()).getByRole("button", { name: /の強化を編集/ }));

    const dialog = within(screen.getByRole("dialog"));
    const level = dialog.getByLabelText("現在レベル");
    expect(level).toHaveAttribute("readonly");
    expect(level).toHaveAttribute("aria-invalid", "true");
    expect(dialog.getByText(/declares no levelGrowth/)).toBeInTheDocument();
    expect(dialog.getByText(/レベルを200に戻してください/)).toBeInTheDocument();
  });

  // UI-CT-081
  it("keeps the link controls disabled while the side enhancement toggle is off", async () => {
    const user = userEvent.setup();
    const simulateImpl = successImpl();
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
        simulateImpl={simulateImpl}
      />,
    );
    await setUpMinimalFormation(user);

    expect(within(allySection()).getByRole("checkbox", { name: "レベルリンク" })).toBeDisabled();
    expect(within(allySection()).getByLabelText("リンクレベル")).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "戦闘を開始" }));

    const [sentRequest] = simulateImpl.mock.calls[0]!;
    expect(JSON.stringify(sentRequest)).not.toContain("enhancement");
  });
});
