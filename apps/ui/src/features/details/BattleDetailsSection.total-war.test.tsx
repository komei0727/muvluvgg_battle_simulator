import { render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import catalogFixture from "../../test/fixtures/m4.5-catalog.json";
import totalWarSuccessFixture from "../../test/fixtures/total-war-success.json";
import { selectTotalWarRoster } from "../total-war/total-war-result-projector.js";
import type {
  BattleSimulationCatalogResponse,
  TotalWarResponse,
} from "../../shared/api/api-contract.js";
import { BattleDetailsSection } from "./BattleDetailsSection.js";

const catalog = catalogFixture as BattleSimulationCatalogResponse;
// 生成fixture（TW-010b）: 敵の編成2（enemy:2）が2ターン目に途中から出撃し、
// 味方の編成2（ally:2）は控えのまま終わる。
const response = totalWarSuccessFixture as TotalWarResponse;

function renderDetails() {
  return render(
    <BattleDetailsSection
      response={response}
      catalog={catalog}
      logLevel="DETAILED"
      roster={selectTotalWarRoster(response, catalog)}
    />,
  );
}

describe("BattleDetailsSection with a total war Roster (UI-AC-064 / UI-CMP-040)", () => {
  it("shows a mid-battle deployment as its own segment and summarizes it by name in the step list", async () => {
    const user = userEvent.setup();
    renderDetails();

    const trace = screen.getByRole("region", { name: "行動トレースの再生" });
    await user.click(within(trace).getByRole("button", { name: "ターン2 敵の編成2出撃" }));

    const steps = within(trace).getByRole("list", { name: "処理の一覧" });
    expect(within(steps).getByText(/敵の編成2が出撃: UI Fixture Enemy/)).toBeInTheDocument();
    expect(trace).not.toHaveTextContent(/enemy:2/);
  });

  it("shows a mid-battle deployment on the final board by name", async () => {
    const user = userEvent.setup();
    renderDetails();

    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    const trace = screen.getByRole("region", { name: "行動トレースの再生" });
    await user.click(within(trace).getByRole("button", { name: "末尾へ" }));

    const enemyBoard = within(trace).getByRole("region", { name: "敵の盤面" });
    expect(
      within(enemyBoard).getByRole("group", { name: /^UI Fixture Enemy/ }),
    ).toBeInTheDocument();
    expect(trace).not.toHaveTextContent(/enemy:2/);
  });
});
