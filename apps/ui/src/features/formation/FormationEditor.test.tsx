import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { BattleSimulationCatalogResponse } from "../../shared/api/api-contract.js";
import { FormationEditor } from "./FormationEditor.js";
import { createInitialDraft, slotKeyOf } from "./types.js";

function catalog(): BattleSimulationCatalogResponse {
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
    ],
    memories: [],
  };
}

describe("FormationEditor", () => {
  it("renders a side heading and 6 unit slots + 6 memory slots", () => {
    const draft = createInitialDraft();
    render(
      <FormationEditor
        side="ally"
        slots={draft.allySlots}
        memoryDefinitionIds={draft.allyMemoryDefinitionIds}
        catalog={catalog()}
        violations={[]}
        disabled={false}
        enhancement={createInitialDraft().allyEnhancement}
        onOpenUnitSelection={vi.fn()}
        onOpenMemorySelection={vi.fn()}
        onOpenUnitEnhancement={vi.fn()}
        onEnhancementToggle={vi.fn()}
        onAcademyLevelChange={vi.fn()}
        onLevelLinkToggle={vi.fn()}
        onLevelLinkChange={vi.fn()}
        onMoveUnit={vi.fn()}
      />,
    );

    expect(screen.getByRole("heading", { name: /ALLY FORMATION/ })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /にユニットを追加/ })).toHaveLength(6);
    expect(screen.getAllByRole("button", { name: /メモリー\d+を追加/ })).toHaveLength(6);
  });

  // FRONT/REAR was only distinguishable via each slot's
  // accessible name, not visually. docs/ui-design/01_UI要求・画面設計.md §5.1
  // requires a visible "FRONT / 前衛" / "REAR / 後衛" row heading.
  it("shows a visible FRONT/REAR row heading, not just accessible names", () => {
    const draft = createInitialDraft();
    render(
      <FormationEditor
        side="ally"
        slots={draft.allySlots}
        memoryDefinitionIds={draft.allyMemoryDefinitionIds}
        catalog={catalog()}
        violations={[]}
        disabled={false}
        enhancement={createInitialDraft().allyEnhancement}
        onOpenUnitSelection={vi.fn()}
        onOpenMemorySelection={vi.fn()}
        onOpenUnitEnhancement={vi.fn()}
        onEnhancementToggle={vi.fn()}
        onAcademyLevelChange={vi.fn()}
        onLevelLinkToggle={vi.fn()}
        onLevelLinkChange={vi.fn()}
        onMoveUnit={vi.fn()}
      />,
    );

    expect(screen.getByText("FRONT / 前衛")).toBeInTheDocument();
    expect(screen.getByText("REAR / 後衛")).toBeInTheDocument();
  });

  it("resolves the catalog unit for a filled slot and shows its display name", () => {
    const draft = createInitialDraft();
    const slotKey = slotKeyOf("ally", "FRONT", 0);
    const slots = draft.allySlots.map((slot) =>
      slot.slotKey === slotKey ? { ...slot, unitDefinitionId: "UNIT_A" } : slot,
    );

    render(
      <FormationEditor
        side="ally"
        slots={slots}
        memoryDefinitionIds={draft.allyMemoryDefinitionIds}
        catalog={catalog()}
        violations={[]}
        disabled={false}
        enhancement={createInitialDraft().allyEnhancement}
        onOpenUnitSelection={vi.fn()}
        onOpenMemorySelection={vi.fn()}
        onOpenUnitEnhancement={vi.fn()}
        onEnhancementToggle={vi.fn()}
        onAcademyLevelChange={vi.fn()}
        onLevelLinkToggle={vi.fn()}
        onLevelLinkChange={vi.fn()}
        onMoveUnit={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "前衛1: アルファを変更" })).toBeInTheDocument();
  });

  it("calls onOpenUnitSelection with the slotKey when an empty unit slot is activated", async () => {
    const user = userEvent.setup();
    const draft = createInitialDraft();
    const onOpenUnitSelection = vi.fn();
    render(
      <FormationEditor
        side="ally"
        slots={draft.allySlots}
        memoryDefinitionIds={draft.allyMemoryDefinitionIds}
        catalog={catalog()}
        violations={[]}
        disabled={false}
        onOpenUnitSelection={onOpenUnitSelection}
        onOpenMemorySelection={vi.fn()}
        enhancement={createInitialDraft().allyEnhancement}
        onOpenUnitEnhancement={vi.fn()}
        onEnhancementToggle={vi.fn()}
        onAcademyLevelChange={vi.fn()}
        onLevelLinkToggle={vi.fn()}
        onLevelLinkChange={vi.fn()}
        onMoveUnit={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "前衛1にユニットを追加" }));

    expect(onOpenUnitSelection).toHaveBeenCalledWith(slotKeyOf("ally", "FRONT", 0));
  });

  it("calls onOpenMemorySelection with the side and index when a memory slot is activated", async () => {
    const user = userEvent.setup();
    const draft = createInitialDraft();
    const onOpenMemorySelection = vi.fn();
    render(
      <FormationEditor
        side="enemy"
        slots={draft.enemySlots}
        memoryDefinitionIds={draft.enemyMemoryDefinitionIds}
        catalog={catalog()}
        violations={[]}
        disabled={false}
        onOpenUnitSelection={vi.fn()}
        onOpenMemorySelection={onOpenMemorySelection}
        enhancement={createInitialDraft().allyEnhancement}
        onOpenUnitEnhancement={vi.fn()}
        onEnhancementToggle={vi.fn()}
        onAcademyLevelChange={vi.fn()}
        onLevelLinkToggle={vi.fn()}
        onLevelLinkChange={vi.fn()}
        onMoveUnit={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "メモリー1を追加" }));

    expect(onOpenMemorySelection).toHaveBeenCalledWith("enemy", 0);
  });

  it("disables every slot when disabled is true", () => {
    const draft = createInitialDraft();
    render(
      <FormationEditor
        side="ally"
        slots={draft.allySlots}
        memoryDefinitionIds={draft.allyMemoryDefinitionIds}
        catalog={catalog()}
        violations={[]}
        disabled={true}
        enhancement={createInitialDraft().allyEnhancement}
        onOpenUnitSelection={vi.fn()}
        onOpenMemorySelection={vi.fn()}
        onOpenUnitEnhancement={vi.fn()}
        onEnhancementToggle={vi.fn()}
        onAcademyLevelChange={vi.fn()}
        onLevelLinkToggle={vi.fn()}
        onLevelLinkChange={vi.fn()}
        onMoveUnit={vi.fn()}
      />,
    );

    for (const button of screen.getAllByRole("button")) {
      expect(button).toBeDisabled();
    }
  });

  it("shows an off-aptitude warning badge only for the slot with an APTITUDE_MISMATCH violation", () => {
    const draft = createInitialDraft();
    const slotKey = slotKeyOf("ally", "REAR", 0);
    const slots = draft.allySlots.map((slot) =>
      slot.slotKey === slotKey ? { ...slot, unitDefinitionId: "UNIT_A" } : slot,
    );

    render(
      <FormationEditor
        side="ally"
        slots={slots}
        memoryDefinitionIds={draft.allyMemoryDefinitionIds}
        catalog={catalog()}
        violations={[
          {
            path: "/allyFormation/units",
            slotKey,
            code: "APTITUDE_MISMATCH",
            message: "適性外の配置です。",
            severity: "warning",
          },
        ]}
        disabled={false}
        enhancement={createInitialDraft().allyEnhancement}
        onOpenUnitSelection={vi.fn()}
        onOpenMemorySelection={vi.fn()}
        onOpenUnitEnhancement={vi.fn()}
        onEnhancementToggle={vi.fn()}
        onAcademyLevelChange={vi.fn()}
        onLevelLinkToggle={vi.fn()}
        onLevelLinkChange={vi.fn()}
        onMoveUnit={vi.fn()}
      />,
    );

    expect(screen.getByText("適性外")).toBeInTheDocument();
  });
});

describe("FormationEditor — ユニット移動 (UI-CT-050/051/052)", () => {
  function dataTransferStub() {
    return { setData: vi.fn(), effectAllowed: "", dropEffect: "" };
  }

  function renderWithFilledFront(
    overrides: Partial<Parameters<typeof FormationEditor>[0]> = {},
  ): ReturnType<typeof render> {
    const draft = createInitialDraft();
    const slotKey = slotKeyOf("ally", "FRONT", 0);
    const slots = draft.allySlots.map((slot) =>
      slot.slotKey === slotKey ? { ...slot, unitDefinitionId: "UNIT_A" } : slot,
    );
    return render(
      <FormationEditor
        side="ally"
        slots={slots}
        memoryDefinitionIds={draft.allyMemoryDefinitionIds}
        catalog={catalog()}
        violations={[]}
        disabled={false}
        enhancement={createInitialDraft().allyEnhancement}
        onOpenUnitSelection={vi.fn()}
        onOpenMemorySelection={vi.fn()}
        onOpenUnitEnhancement={vi.fn()}
        onEnhancementToggle={vi.fn()}
        onAcademyLevelChange={vi.fn()}
        onLevelLinkToggle={vi.fn()}
        onLevelLinkChange={vi.fn()}
        onMoveUnit={vi.fn()}
        {...overrides}
      />,
    );
  }

  it("emits onMoveUnit for a pointer drag from a filled slot onto another slot", () => {
    const onMoveUnit = vi.fn();
    renderWithFilledFront({ onMoveUnit });
    const source = screen.getByRole("button", { name: "前衛1: アルファを変更" });
    const target = screen.getByRole("button", { name: "後衛2にユニットを追加" });

    fireEvent.dragStart(source, { dataTransfer: dataTransferStub() });
    fireEvent.dragOver(target, { dataTransfer: dataTransferStub() });
    fireEvent.drop(target, { dataTransfer: dataTransferStub() });
    fireEvent.dragEnd(source, { dataTransfer: dataTransferStub() });

    expect(onMoveUnit).toHaveBeenCalledTimes(1);
    expect(onMoveUnit).toHaveBeenCalledWith(
      slotKeyOf("ally", "FRONT", 0),
      slotKeyOf("ally", "REAR", 1),
    );
  });

  it("completes a keyboard move: move button → announcement → target slot places the unit", async () => {
    const user = userEvent.setup();
    const onMoveUnit = vi.fn();
    const onOpenUnitSelection = vi.fn();
    renderWithFilledFront({ onMoveUnit, onOpenUnitSelection });

    await user.click(screen.getByRole("button", { name: "前衛1: アルファを移動" }));
    expect(screen.getByText(/前衛1のアルファを移動中/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "後衛2にユニットを追加" }));

    expect(onMoveUnit).toHaveBeenCalledTimes(1);
    expect(onMoveUnit).toHaveBeenCalledWith(
      slotKeyOf("ally", "FRONT", 0),
      slotKeyOf("ally", "REAR", 1),
    );
    expect(onOpenUnitSelection).not.toHaveBeenCalled();
    expect(screen.queryByText(/移動中/)).not.toBeInTheDocument();

    // モード終了後は通常のダイアログ起動に戻る。
    await user.click(screen.getByRole("button", { name: "後衛3にユニットを追加" }));
    expect(onOpenUnitSelection).toHaveBeenCalledWith(slotKeyOf("ally", "REAR", 2));
  });

  it("cancels a keyboard move with Escape without emitting onMoveUnit", async () => {
    const user = userEvent.setup();
    const onMoveUnit = vi.fn();
    renderWithFilledFront({ onMoveUnit });

    await user.click(screen.getByRole("button", { name: "前衛1: アルファを移動" }));
    await user.keyboard("{Escape}");

    expect(onMoveUnit).not.toHaveBeenCalled();
    expect(screen.queryByText(/移動中/)).not.toBeInTheDocument();
  });

  it("cancels with Escape even after focus leaves the unit slots (document-level capture)", async () => {
    const user = userEvent.setup();
    const onMoveUnit = vi.fn();
    renderWithFilledFront({ onMoveUnit });

    await user.click(screen.getByRole("button", { name: "前衛1: アルファを移動" }));
    expect(screen.getByText(/前衛1のアルファを移動中/)).toBeInTheDocument();

    // メモリー枠（ユニット枠外）へフォーカスを移してもEscapeが効く。
    await user.click(screen.getByRole("button", { name: "メモリー1を追加" }));
    await user.keyboard("{Escape}");

    expect(onMoveUnit).not.toHaveBeenCalled();
    expect(screen.queryByText(/移動中/)).not.toBeInTheDocument();
  });

  it("treats activating the source slot as a cancel, not a dialog open nor a self-move", async () => {
    const user = userEvent.setup();
    const onMoveUnit = vi.fn();
    const onOpenUnitSelection = vi.fn();
    renderWithFilledFront({ onMoveUnit, onOpenUnitSelection });

    await user.click(screen.getByRole("button", { name: "前衛1: アルファを移動" }));
    await user.click(screen.getByRole("button", { name: "前衛1: アルファを変更" }));

    expect(onMoveUnit).not.toHaveBeenCalled();
    expect(onOpenUnitSelection).not.toHaveBeenCalled();
    expect(screen.queryByText(/移動中/)).not.toBeInTheDocument();
  });

  it("announces the move progress through a polite live region", async () => {
    const user = userEvent.setup();
    renderWithFilledFront();

    await user.click(screen.getByRole("button", { name: "前衛1: アルファを移動" }));

    const status = screen.getByText(/前衛1のアルファを移動中/);
    expect(status.closest('[aria-live="polite"]')).not.toBeNull();
  });

  describe("saved formations entry (01_UI要求・画面設計.md §5.11)", () => {
    function renderEditor(props: {
      onOpenSavedFormations?: () => void;
      loadNotice?: { readonly id: number; readonly message: string };
      disabled?: boolean;
    }) {
      const draft = createInitialDraft();
      render(
        <FormationEditor
          side="ally"
          slots={draft.allySlots}
          memoryDefinitionIds={draft.allyMemoryDefinitionIds}
          catalog={catalog()}
          violations={[]}
          disabled={props.disabled ?? false}
          enhancement={draft.allyEnhancement}
          onOpenUnitSelection={vi.fn()}
          onOpenMemorySelection={vi.fn()}
          onOpenUnitEnhancement={vi.fn()}
          onEnhancementToggle={vi.fn()}
          onAcademyLevelChange={vi.fn()}
          onLevelLinkToggle={vi.fn()}
          onLevelLinkChange={vi.fn()}
          onMoveUnit={vi.fn()}
          {...(props.onOpenSavedFormations !== undefined
            ? { onOpenSavedFormations: props.onOpenSavedFormations }
            : {})}
          {...(props.loadNotice !== undefined ? { loadNotice: props.loadNotice } : {})}
        />,
      );
    }

    it("shows the entry button only when a handler is given", async () => {
      const onOpen = vi.fn();
      renderEditor({ onOpenSavedFormations: onOpen });
      await userEvent.click(screen.getByRole("button", { name: "保存／呼び出し" }));
      expect(onOpen).toHaveBeenCalledOnce();
    });

    it("has no entry button without a handler (the exercise enemy)", () => {
      renderEditor({});
      expect(screen.queryByRole("button", { name: "保存／呼び出し" })).not.toBeInTheDocument();
    });

    it("disables the entry button while the formation is locked", () => {
      renderEditor({ onOpenSavedFormations: vi.fn(), disabled: true });
      expect(screen.getByRole("button", { name: "保存／呼び出し" })).toBeDisabled();
    });

    it("keeps an empty status region before any notice so that a later notice is announced", () => {
      renderEditor({});
      expect(screen.getByRole("status")).toBeEmptyDOMElement();
    });

    it("announces the load notice under the heading", () => {
      renderEditor({ loadNotice: { id: 1, message: "Catalogに無いユニット1体を空にしました" } });
      expect(screen.getByRole("status")).toHaveTextContent(
        "Catalogに無いユニット1体を空にしました",
      );
    });
  });
});
