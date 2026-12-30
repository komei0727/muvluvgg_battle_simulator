import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EncounterPanel } from "./EncounterPanel.js";
import type { BattleSimulationCatalogResponse } from "../../shared/api/api-contract.js";

function enemy(
  unitDefinitionId: string,
  displayName: string,
): BattleSimulationCatalogResponse["units"][number] {
  return {
    unitDefinitionId,
    displayName,
    characterName: displayName,
    attribute: "SMART",
    unitType: "DEFENDER",
    role: "TANK",
    positionAptitudes: ["FRONT"],
    category: "COMBINED_EXERCISE_ENEMY",
  };
}

const CATALOG: BattleSimulationCatalogResponse = {
  schemaVersion: 1,
  catalogRevision: "rev-1",
  units: [enemy("UNIT_BOSS", "大型ボス"), enemy("UNIT_ESCORT", "取り巻き")],
  memories: [],
  combinedExerciseEncounters: [
    {
      encounterId: "ENC_ENDED",
      displayName: "前回の固定編成",
      active: false,
      units: [{ unitDefinitionId: "UNIT_BOSS", position: { column: 0, row: "REAR" }, boss: true }],
    },
    {
      encounterId: "ENC_ACTIVE",
      displayName: "今回の固定編成",
      active: true,
      units: [
        { unitDefinitionId: "UNIT_ESCORT", position: { column: 0, row: "FRONT" }, boss: false },
        { unitDefinitionId: "UNIT_BOSS", position: { column: 1, row: "FRONT" }, boss: true },
        { unitDefinitionId: "UNIT_ESCORT", position: { column: 2, row: "FRONT" }, boss: false },
        { unitDefinitionId: "UNIT_GONE", position: { column: 1, row: "REAR" }, boss: false },
      ],
    },
  ],
};

function renderPanel(overrides: Partial<Parameters<typeof EncounterPanel>[0]> = {}) {
  return render(
    <EncounterPanel
      catalog={CATALOG}
      encounterId="ENC_ACTIVE"
      violations={[]}
      disabled={false}
      onSelectEncounter={vi.fn()}
      {...overrides}
    />,
  );
}

function slot(label: string) {
  return screen.getByRole("listitem", { name: label });
}

// UI-AC-083 / UI-CMP-060。
describe("EncounterPanel", () => {
  it("UI-CT-234: shows the encounter as a read-only board with a textual boss mark and no editing controls", () => {
    renderPanel();

    expect(screen.getAllByRole("listitem")).toHaveLength(6);
    expect(slot("前衛1")).toHaveTextContent("取り巻き");
    expect(slot("前衛2")).toHaveTextContent("大型ボス");
    expect(within(slot("前衛2")).getByText("ボス")).toBeInTheDocument();
    expect(within(slot("前衛1")).queryByText("ボス")).not.toBeInTheDocument();
    expect(within(slot("後衛1")).getByText("空き")).toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(screen.queryAllByRole("spinbutton")).toHaveLength(0);
  });

  it("UI-CT-261: 固定編成のユニットにもサブ属性を併記する（R-ATR-03）", () => {
    const [boss, escort] = CATALOG.units;
    renderPanel({
      catalog: { ...CATALOG, units: [{ ...boss!, subAttribute: "AGGRESSIVE" }, escort!] },
    });

    expect(within(slot("前衛2")).getByText("SMART（AGGRESSIVE）")).toBeInTheDocument();
    expect(within(slot("前衛1")).getByText("SMART")).toBeInTheDocument();
  });

  it("falls back to the definition id for a unit missing from the catalog", () => {
    renderPanel();

    expect(slot("後衛2")).toHaveTextContent("UNIT_GONE");
  });

  it("UI-CT-235: lists active encounters first with a textual mark, and reports the chosen one", async () => {
    const user = userEvent.setup();
    const onSelectEncounter = vi.fn<(encounterId: string) => void>();
    renderPanel({ onSelectEncounter });

    const select = screen.getByRole("combobox", { name: "固定編成" });
    expect(select).toHaveValue("ENC_ACTIVE");
    expect(
      within(select)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["【開催中】今回の固定編成", "前回の固定編成"]);

    await user.selectOptions(select, "ENC_ENDED");

    expect(onSelectEncounter).toHaveBeenCalledWith("ENC_ENDED");
  });

  it("asks to choose again when the selected encounter is no longer listed, with the violation on the field", () => {
    renderPanel({
      encounterId: "ENC_GONE",
      violations: [
        {
          path: "/encounterId",
          code: "UNKNOWN_ENCOUNTER",
          message: "選び直してください。",
          severity: "error",
        },
      ],
    });

    const select = screen.getByRole("combobox", { name: "固定編成" });
    expect(select).toHaveDisplayValue("固定編成を選択");
    expect(select).toHaveAttribute("aria-invalid", "true");
    expect(select).toHaveAccessibleDescription("選び直してください。");
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  });

  it("disables the selection while the form is disabled", () => {
    renderPanel({ disabled: true });

    expect(screen.getByRole("combobox", { name: "固定編成" })).toBeDisabled();
  });

  it("says that no encounter is available instead of an empty select", () => {
    renderPanel({
      catalog: { ...CATALOG, combinedExerciseEncounters: [] },
      encounterId: undefined,
    });

    expect(screen.getByText("利用できる固定編成がありません。")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });
});
