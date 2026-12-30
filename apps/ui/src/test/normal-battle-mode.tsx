import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { RenderResult } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import type { ReactElement } from "react";
import { expect, vi } from "vitest";
import type { GetCatalogOptions } from "../shared/api/api-client.js";
import type {
  BattleSimulationCatalogResponse,
  BattleSimulationResponse,
  CatalogApiResult,
} from "../shared/api/api-contract.js";

/**
 * 既定モードは戦術演習（`UI-AC-018`）。`NormalBattleMode.*.test.tsx`は通常戦闘モードの挙動
 * だけを見るため、render直後に通常戦闘タブへ切り替える。モードタブはCatalogの取得状態に
 * 関わらず描画されるので、Catalog未取得の状態を見るtestからも同じように呼べる。
 */
export function renderNormalBattleMode(ui: ReactElement): RenderResult {
  const result = render(ui);
  fireEvent.click(screen.getByRole("tab", { name: "通常戦闘" }));
  return result;
}

/**
 * 編成ステータスプレビューはpage自身が編成の変化に反応して取りに行くため、
 * `previewFormationStatsImpl`を渡さないテストでも呼ばれる。実fetchへ出さない
 * よう、既定ではnetwork失敗にしておく（プレビュー失敗は他の表示を変えない）。
 */
export function stubFailingFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
}

export function catalogResponse(): BattleSimulationCatalogResponse {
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
        positionAptitudes: ["FRONT"],
      },
      {
        unitDefinitionId: "UNIT_LOCKED",
        displayName: "ロック",
        characterName: "Locked",
        attribute: "SMART",
        unitType: "ATTACKER",
        role: "TANK",
        positionAptitudes: ["FRONT"],
      },
    ],
    memories: [],
  };
}

export function readyGetCatalogImpl() {
  return vi.fn<(options: GetCatalogOptions) => Promise<CatalogApiResult>>(() =>
    Promise.resolve({ ok: true, response: catalogResponse() }),
  );
}

export function simulationResponse(): BattleSimulationResponse {
  return {
    schemaVersion: 1,
    battleId: "battle-01J",
    catalogRevision: "rev-1",
    result: { outcome: "ALLY_WIN", completionReason: "ENEMY_DEFEATED", completedTurn: 3 },
    initialState: { units: [] },
    finalState: { units: [] },
    unitSummaries: [],
    events: [],
    stateTransitions: [],
  };
}

export async function setUpMinimalFormation(user: UserEvent) {
  await waitFor(() => {
    expect(screen.getByRole("heading", { name: /ALLY FORMATION/ })).toBeInTheDocument();
  });
  await user.click(screen.getAllByRole("button", { name: "前衛1にユニットを追加" })[0]!);
  await user.click(screen.getByRole("button", { name: "アルファを選択" }));
  await user.click(screen.getByRole("button", { name: "前衛1にユニットを追加" }));
  await user.click(screen.getByRole("button", { name: "アルファを選択" }));
}
