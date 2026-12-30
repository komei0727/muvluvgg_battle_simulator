import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GetCatalogOptions, SimulateOptions } from "../shared/api/api-client.js";
import type {
  BattleSimulationRequest,
  CatalogApiResult,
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

describe("BattleSimulatorPage — battle execution (UI-UC-002)", () => {
  it("submits the built request and shows the success feedback", async () => {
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

    await user.click(screen.getByRole("button", { name: "戦闘を開始" }));

    expect(simulateImpl).toHaveBeenCalledTimes(1);
    const [sentRequest, options] = simulateImpl.mock.calls[0]!;
    expect(sentRequest.allyFormation.units).toEqual([
      { unitDefinitionId: "UNIT_A", position: { column: 0, row: "FRONT" } },
    ]);
    expect(options.baseUrl).toBe("https://api.example.com");

    await waitFor(() => {
      expect(screen.getByText(/戦闘が完了しました/)).toBeInTheDocument();
    });
    expect(screen.getAllByText(/battle-01J/).length).toBeGreaterThan(0);
  });

  it("shows a failed execution instead of a fabricated success when the response fails contract validation (finalState/roster contract mismatch)", async () => {
    // validateSimulationResponse (response-validator.ts) rejects a 200 body
    // whose finalState is missing a battleUnitId present in initialState
    // before the reducer ever reaches "succeeded" (simulation-response-
    // validator.test.ts covers that rule directly). This test guards the
    // page-level consequence: such a failure must not show a completed
    // battle summary or details section.
    const user = userEvent.setup();
    const simulateImpl = vi.fn<
      (req: BattleSimulationRequest, options: SimulateOptions) => Promise<SimulationApiResult>
    >(() =>
      Promise.resolve({
        ok: false,
        error: {
          kind: "RESPONSE_CONTRACT_MISMATCH",
          message:
            "Simulation response finalState is missing a battleUnitId present in initialState.",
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

    await user.click(screen.getByRole("button", { name: "戦闘を開始" }));

    await waitFor(() => {
      expect(screen.getByText("レスポンスの形式が想定と異なります。")).toBeInTheDocument();
    });
    expect(screen.queryByText(/戦闘が完了しました/)).not.toBeInTheDocument();
    expect(screen.queryByText("ALLY UNIT SUMMARY")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "行動トレース" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "行動トレースの再生" })).not.toBeInTheDocument();
  });

  it("disables the start button while submitting and shows a cancel button", async () => {
    const user = userEvent.setup();
    let resolveSimulate!: (result: SimulationApiResult) => void;
    const simulateImpl = vi.fn<
      (req: BattleSimulationRequest, options: SimulateOptions) => Promise<SimulationApiResult>
    >(
      () =>
        new Promise((resolve) => {
          resolveSimulate = resolve;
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

    await user.click(screen.getByRole("button", { name: "戦闘を開始" }));

    expect(screen.getByRole("button", { name: "実行中…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "キャンセル" })).toBeInTheDocument();

    resolveSimulate({ ok: true, response: simulationResponse() });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "戦闘を開始" })).toBeInTheDocument();
    });
  });

  it("shows a structured error with code and requestId on failure, keeping the request unretried", async () => {
    const user = userEvent.setup();
    const simulateImpl = vi.fn<
      (req: BattleSimulationRequest, options: SimulateOptions) => Promise<SimulationApiResult>
    >(() =>
      Promise.resolve({
        ok: false,
        status: 503,
        requestId: "srv-req-err",
        error: { kind: "CAPACITY", message: "Server busy.", code: "CAPACITY_EXCEEDED" },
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

    await user.click(screen.getByRole("button", { name: "戦闘を開始" }));

    await waitFor(() => {
      expect(screen.getByText(/Server busy\./)).toBeInTheDocument();
    });
    expect(screen.getByText(/CAPACITY_EXCEEDED/)).toBeInTheDocument();
    expect(screen.getByText(/srv-req-err/)).toBeInTheDocument();
    expect(simulateImpl).toHaveBeenCalledTimes(1);
  });

  it("UI-API-027: prompts and performs a catalog reload on a DEFINITION_NOT_FOUND failure", async () => {
    const user = userEvent.setup();
    const getCatalogImpl = vi
      .fn<(options: GetCatalogOptions) => Promise<CatalogApiResult>>()
      .mockResolvedValue({ ok: true, response: catalogResponse() });
    const simulateImpl = vi.fn<
      (req: BattleSimulationRequest, options: SimulateOptions) => Promise<SimulationApiResult>
    >(() =>
      Promise.resolve({
        ok: false,
        status: 422,
        error: {
          kind: "VALIDATION",
          code: "DEFINITION_NOT_FOUND",
          message: "Definition not found.",
          violations: [{ path: "/allyFormation/units/0/unitDefinitionId", message: "gone" }],
        },
      }),
    );
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={getCatalogImpl}
        simulateImpl={simulateImpl}
      />,
    );
    await setUpMinimalFormation(user);

    await user.click(screen.getByRole("button", { name: "戦闘を開始" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Catalogを再読込/ })).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: /Catalogを再読込/ }));

    await waitFor(() => {
      expect(getCatalogImpl).toHaveBeenCalledTimes(2);
    });
  });

  it("blocks the result panels and prompts a catalog reload when the response ran against a different catalog revision (Issue #96 P1)", async () => {
    const user = userEvent.setup();
    const getCatalogImpl = vi
      .fn<(options: GetCatalogOptions) => Promise<CatalogApiResult>>()
      .mockResolvedValue({ ok: true, response: catalogResponse() });
    const simulateImpl = vi.fn<
      (req: BattleSimulationRequest, options: SimulateOptions) => Promise<SimulationApiResult>
    >(() =>
      Promise.resolve({
        ok: true,
        response: { ...simulationResponse(), catalogRevision: "rev-2" },
      }),
    );
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={getCatalogImpl}
        simulateImpl={simulateImpl}
      />,
    );
    await setUpMinimalFormation(user);

    await user.click(screen.getByRole("button", { name: "戦闘を開始" }));

    await waitFor(() => {
      expect(screen.getByText(/Catalogが更新されたため/)).toBeInTheDocument();
    });
    expect(screen.queryByText(/battle-01J/)).not.toBeInTheDocument();
    expect(screen.queryByText("ALLY UNIT SUMMARY")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "行動トレース" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "行動トレースの再生" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Catalogを再読込/ }));
    await waitFor(() => {
      expect(getCatalogImpl).toHaveBeenCalledTimes(2);
    });
  });

  it('keeps the stale mismatched result hidden while the reload it triggered is still pending (PR review: leaving catalog.status !== "ready" must not un-block display)', async () => {
    const user = userEvent.setup();
    let resolveSecondCatalogGet!: (result: CatalogApiResult) => void;
    const getCatalogImpl = vi
      .fn<(options: GetCatalogOptions) => Promise<CatalogApiResult>>()
      .mockResolvedValueOnce({ ok: true, response: catalogResponse() })
      .mockImplementationOnce(
        () =>
          new Promise<CatalogApiResult>((resolve) => {
            resolveSecondCatalogGet = resolve;
          }),
      );
    const simulateImpl = vi.fn<
      (req: BattleSimulationRequest, options: SimulateOptions) => Promise<SimulationApiResult>
    >(() =>
      Promise.resolve({
        ok: true,
        response: { ...simulationResponse(), catalogRevision: "rev-2" },
      }),
    );
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={getCatalogImpl}
        simulateImpl={simulateImpl}
      />,
    );
    await setUpMinimalFormation(user);
    await user.click(screen.getByRole("button", { name: "戦闘を開始" }));
    await waitFor(() => {
      expect(screen.getByText(/Catalogが更新されたため/)).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /Catalogを再読込/ }));
    await waitFor(() => {
      expect(getCatalogImpl).toHaveBeenCalledTimes(2);
    });

    // The second GET is still in flight (catalog.status === "loading"), so the
    // revision cannot yet be confirmed to match. The stale result must stay
    // hidden rather than reappearing just because status left "ready".
    expect(screen.queryByText(/battle-01J/)).not.toBeInTheDocument();
    expect(screen.queryByText("ALLY UNIT SUMMARY")).not.toBeInTheDocument();
    expect(screen.getByText(/Catalogが更新されたため/)).toBeInTheDocument();

    resolveSecondCatalogGet({ ok: true, response: catalogResponse() });
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: /ALLY FORMATION/ })).toBeInTheDocument();
    });
    // Reloaded catalog is still "rev-1" while the stale result ran against
    // "rev-2": still mismatched, still hidden.
    expect(screen.queryByText(/battle-01J/)).not.toBeInTheDocument();
  });

  it("keeps the stale mismatched result hidden after the reload it triggered fails (PR review)", async () => {
    const user = userEvent.setup();
    const getCatalogImpl = vi
      .fn<(options: GetCatalogOptions) => Promise<CatalogApiResult>>()
      .mockResolvedValueOnce({ ok: true, response: catalogResponse() })
      .mockResolvedValueOnce({ ok: false, error: { kind: "SERVER", message: "boom" } });
    const simulateImpl = vi.fn<
      (req: BattleSimulationRequest, options: SimulateOptions) => Promise<SimulationApiResult>
    >(() =>
      Promise.resolve({
        ok: true,
        response: { ...simulationResponse(), catalogRevision: "rev-2" },
      }),
    );
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={getCatalogImpl}
        simulateImpl={simulateImpl}
      />,
    );
    await setUpMinimalFormation(user);
    await user.click(screen.getByRole("button", { name: "戦闘を開始" }));
    await waitFor(() => {
      expect(screen.getByText(/Catalogが更新されたため/)).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /Catalogを再読込/ }));
    await waitFor(() => {
      expect(getCatalogImpl).toHaveBeenCalledTimes(2);
    });

    // The reload failed (catalog.status === "failed"), so the revision is
    // still unconfirmed. The stale result must stay hidden.
    expect(screen.queryByText(/battle-01J/)).not.toBeInTheDocument();
    expect(screen.queryByText("ALLY UNIT SUMMARY")).not.toBeInTheDocument();
  });

  it("cancels an in-flight submission via the cancel button", async () => {
    const user = userEvent.setup();
    let capturedSignal: AbortSignal | undefined;
    const simulateImpl = vi.fn<
      (req: BattleSimulationRequest, options: SimulateOptions) => Promise<SimulationApiResult>
    >((_req, options) => {
      capturedSignal = options.signal;
      return new Promise<SimulationApiResult>((_resolve, reject) => {
        options.signal.addEventListener("abort", () => {
          reject(new DOMException("aborted", "AbortError"));
        });
      }).catch(() => ({ ok: false, error: { kind: "CANCELLED", message: "cancelled" } }));
    });
    render(
      <BattleSimulatorPage
        apiBaseUrl="https://api.example.com"
        getCatalogImpl={readyGetCatalogImpl()}
        simulateImpl={simulateImpl}
      />,
    );
    await setUpMinimalFormation(user);

    await user.click(screen.getByRole("button", { name: "戦闘を開始" }));
    await user.click(screen.getByRole("button", { name: "キャンセル" }));

    // cancel() transitions to cancelled synchronously (P1): no waitFor needed,
    // and this also proves a subsequently-arriving CANCELLED result is a no-op.
    expect(capturedSignal?.aborted).toBe(true);
    expect(screen.getByText(/キャンセルを要求しました/)).toBeInTheDocument();
  });
});
