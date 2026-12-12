import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { FormationSlotInput } from "../../entities/battle-draft.js";
import type { BattleSimulationCatalogResponse } from "../../shared/api/api-contract.js";
import { createInitialDraft } from "../formation/types.js";
import {
  MAX_SAVED_FORMATIONS,
  SAVED_FORMATIONS_SCHEMA_VERSION,
  savedFormationContentOf,
  toStoredSavedFormations,
} from "./saved-formation-codec.js";
import type { SavedFormation } from "./saved-formation-codec.js";
import { SavedFormationsDialog } from "./SavedFormationsDialog.js";
import type { SavedFormationsDialogProps } from "./SavedFormationsDialog.js";
import { createSavedFormationsStore } from "./use-saved-formations.js";
import type { SavedFormationsStore, SavedFormationsStoreDeps } from "./use-saved-formations.js";

const CATALOG: BattleSimulationCatalogResponse = {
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
      unitDefinitionId: "UNIT_B",
      displayName: "【二つ名】ベータ",
      characterName: "Beta",
      attribute: "SMART",
      unitType: "DEFENDER",
      role: "TANK",
      positionAptitudes: ["FRONT"],
    },
  ],
  memories: [{ memoryDefinitionId: "MEM_A", displayName: "メモリーA" }],
};

const IMAGE_MAP = { UNIT_A: "/assets/unit-a.webp" };

/** 前衛左にUNIT_A・後衛右にUNIT_B・メモリー1枠目にMEM_Aを置いた味方。 */
function allySlots(units: Readonly<Record<number, string>> = { 0: "UNIT_A", 5: "UNIT_B" }) {
  return createInitialDraft().allySlots.map((slot, index): FormationSlotInput => {
    const unitDefinitionId = units[index];
    return unitDefinitionId === undefined ? slot : { ...slot, unitDefinitionId };
  });
}
const ALLY_MEMORIES = ["MEM_A", undefined, undefined, undefined, undefined, undefined];
const NO_MEMORIES = Array<string | undefined>(6).fill(undefined);

function preset(id: string, name: string, updatedAt: string, unit = "UNIT_A"): SavedFormation {
  return {
    id,
    name,
    createdAt: updatedAt,
    updatedAt,
    ...savedFormationContentOf(allySlots({ 0: unit }), NO_MEMORIES),
  };
}

interface MemoryStorage {
  value: unknown;
  writes: number;
  failWrites: boolean;
}

function memoryStore(initial: unknown = undefined, overrides: SavedFormationsStoreDeps = {}) {
  const storage: MemoryStorage = { value: initial, writes: 0, failWrites: false };
  let day = 10;
  let id = 0;
  const store = createSavedFormationsStore({
    read: () => storage.value,
    write: (value) => {
      if (storage.failWrites) {
        return false;
      }
      storage.writes += 1;
      storage.value = value;
      return true;
    },
    lock: (_name, task) => task(),
    now: () => `2026-12-${String(day++)}T09:30:00.000Z`,
    newId: () => `new-${String(id++)}`,
    ...overrides,
  });
  return { store, storage };
}

function renderDialog(
  store: SavedFormationsStore,
  props: Partial<SavedFormationsDialogProps> = {},
) {
  const onLoad = vi.fn();
  const onClose = vi.fn();
  render(
    <SavedFormationsDialog
      side="ally"
      slots={allySlots()}
      memoryDefinitionIds={ALLY_MEMORIES}
      catalog={CATALOG}
      imageMap={IMAGE_MAP}
      disabled={false}
      onLoad={onLoad}
      onClose={onClose}
      store={store}
      {...props}
    />,
  );
  return { onLoad, onClose };
}

function stored(presets: readonly SavedFormation[]): unknown {
  return toStoredSavedFormations(presets);
}

async function rows(): Promise<HTMLElement[]> {
  const list = await screen.findByRole("list", { name: "保存した編成" });
  return within(list).queryAllByRole("listitem");
}

describe("SavedFormationsDialog", () => {
  it("UI-CT-212: moves the initial focus to the name input", async () => {
    const { store } = memoryStore();
    renderDialog(store);

    expect(screen.getByRole("dialog", { name: "味方の編成を保存・呼び出し" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "保存する名前" })).toHaveFocus();
    await rows();
  });

  describe("UI-CT-213: saving (UI-AC-075)", () => {
    it("UI-CT-213: saves the side with a name and lists it first with unit and memory thumbnails", async () => {
      const user = userEvent.setup();
      const { store, storage } = memoryStore(
        stored([preset("old", "前の編成", "2026-12-01T00:00:00.000Z")]),
      );
      renderDialog(store);
      await waitFor(async () => {
        expect(await rows()).toHaveLength(1);
      });

      await user.type(screen.getByRole("textbox", { name: "保存する名前" }), "  主力  ");
      await user.click(screen.getByRole("button", { name: "保存" }));

      await waitFor(async () => {
        expect(await rows()).toHaveLength(2);
      });
      const [first] = await rows();
      expect(within(first!).getByText("主力")).toBeInTheDocument();
      expect(first!.querySelector("time")).toHaveAttribute("datetime", "2026-12-10T09:30:00.000Z");
      const units = within(
        within(first!).getByRole("group", { name: "ユニット配置" }),
      ).getAllByRole("img");
      expect(
        units.map((image) => image.getAttribute("aria-label") ?? image.getAttribute("alt")),
      ).toEqual(["アルファ", "空き", "空き", "空き", "空き", "【二つ名】ベータ"]);
      // 画像の無いユニットは表示名のフォールバックで出る。
      expect(units[5]).toHaveAttribute("data-fallback");
      const memories = within(within(first!).getByRole("group", { name: "メモリー" })).getAllByRole(
        "img",
      );
      expect(memories.map((image) => image.getAttribute("aria-label"))).toEqual([
        "メモリーA",
        "空き",
        "空き",
        "空き",
        "空き",
        "空き",
      ]);
      expect(screen.getByRole("textbox", { name: "保存する名前" })).toHaveValue("");
      expect(storage.writes).toBe(1);
    });

    it("shows definitions missing from the Catalog as such", async () => {
      const missing: SavedFormation = {
        ...preset("gone", "消えた編成", "2026-12-01T00:00:00.000Z", "UNIT_GONE"),
        memoryDefinitionIds: ["MEM_GONE", null, null, null, null, null],
      };
      const { store } = memoryStore(stored([missing]));
      renderDialog(store);

      const [row] = await rows();
      expect(within(row!).getByRole("img", { name: "Catalogに無いユニット" })).toBeInTheDocument();
      expect(within(row!).getByRole("img", { name: "Catalogに無いメモリー" })).toBeInTheDocument();
    });

    it("refuses an empty or too long name with a reason", async () => {
      const user = userEvent.setup();
      const { store } = memoryStore();
      renderDialog(store);
      await rows();
      const save = screen.getByRole("button", { name: "保存" });
      expect(save).toBeDisabled();
      expect(screen.getByText("名前を入力してください")).toBeInTheDocument();

      await user.type(screen.getByRole("textbox", { name: "保存する名前" }), "あ".repeat(41));
      expect(save).toBeDisabled();
      expect(screen.getByText("名前は40文字以内にしてください")).toBeInTheDocument();
    });

    it("refuses a side without units or memories", async () => {
      const user = userEvent.setup();
      const { store } = memoryStore();
      renderDialog(store, {
        slots: createInitialDraft().allySlots,
        memoryDefinitionIds: NO_MEMORIES,
      });
      await rows();

      await user.type(screen.getByRole("textbox", { name: "保存する名前" }), "空");
      expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
      expect(screen.getByText("ユニットかメモリーを1つ以上置くと保存できます")).toBeInTheDocument();
    });

    it("refuses a new save once the list is full but still allows overwriting", async () => {
      const user = userEvent.setup();
      const full = Array.from({ length: MAX_SAVED_FORMATIONS }, (_, index) =>
        preset(`p-${String(index)}`, `編成${String(index)}`, "2026-12-01T00:00:00.000Z"),
      );
      const { store } = memoryStore(stored(full));
      renderDialog(store);
      await waitFor(async () => {
        expect(await rows()).toHaveLength(MAX_SAVED_FORMATIONS);
      });

      await user.type(screen.getByRole("textbox", { name: "保存する名前" }), "51件目");
      expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
      expect(screen.getByText(/保存できるのは50件までです/)).toBeInTheDocument();
      const [first] = await rows();
      expect(within(first!).getByRole("button", { name: "上書き" })).toBeEnabled();
    });
  });

  it("calls onLoad with the preset without asking for confirmation", async () => {
    const user = userEvent.setup();
    const saved = preset("p", "呼び出す編成", "2026-12-01T00:00:00.000Z");
    const { store } = memoryStore(stored([saved]));
    const { onLoad } = renderDialog(store);

    const [row] = await rows();
    await user.click(within(row!).getByRole("button", { name: "呼び出し" }));

    expect(onLoad).toHaveBeenCalledWith(saved);
  });

  describe("UI-CT-217: overwriting, deleting and renaming (UI-AC-077)", () => {
    it("UI-CT-217: confirms before overwriting and cancelling leaves the preset unchanged", async () => {
      const user = userEvent.setup();
      const saved = preset("p", "上書きする編成", "2026-12-01T00:00:00.000Z", "UNIT_B");
      const { store, storage } = memoryStore(stored([saved]));
      renderDialog(store);
      let [row] = await rows();

      await user.click(within(row!).getByRole("button", { name: "上書き" }));
      await user.click(within(row!).getByRole("button", { name: "キャンセル" }));
      expect(storage.writes).toBe(0);
      expect(within(row!).queryByRole("button", { name: "上書きする" })).not.toBeInTheDocument();

      await user.click(within(row!).getByRole("button", { name: "上書き" }));
      expect(
        within(row!).getByText("「上書きする編成」を今の編成で上書きしますか？"),
      ).toBeInTheDocument();
      await user.click(within(row!).getByRole("button", { name: "上書きする" }));

      await waitFor(() => {
        expect(storage.writes).toBe(1);
      });
      [row] = await rows();
      expect(within(row!).getByText("上書きする編成")).toBeInTheDocument();
      const units = within(within(row!).getByRole("group", { name: "ユニット配置" })).getAllByRole(
        "img",
      );
      expect(units[0]).toHaveAttribute("alt", "アルファ");
      expect(units[5]).toHaveAttribute("aria-label", "【二つ名】ベータ");
    });

    it("confirms before deleting and cancelling keeps the preset", async () => {
      const user = userEvent.setup();
      const { store, storage } = memoryStore(
        stored([preset("p", "消す編成", "2026-12-01T00:00:00.000Z")]),
      );
      renderDialog(store);
      const [row] = await rows();

      await user.click(within(row!).getByRole("button", { name: "削除" }));
      await user.click(within(row!).getByRole("button", { name: "キャンセル" }));
      expect(await rows()).toHaveLength(1);

      await user.click(within(row!).getByRole("button", { name: "削除" }));
      expect(within(row!).getByText("「消す編成」を削除しますか？")).toBeInTheDocument();
      await user.click(within(row!).getByRole("button", { name: "削除する" }));

      await waitFor(async () => {
        expect(await rows()).toHaveLength(0);
      });
      expect(storage.writes).toBe(1);
    });

    it("keeps the keyboard focus inside the dialog while confirming in a row", async () => {
      const user = userEvent.setup();
      const { store } = memoryStore(
        stored([
          preset("p", "消す編成", "2026-12-01T00:00:00.000Z"),
          preset("q", "残す編成", "2026-11-30T00:00:00.000Z"),
        ]),
      );
      renderDialog(store);
      const [row] = await rows();

      within(row!).getByRole("button", { name: "削除" }).focus();
      await user.keyboard("{Enter}");
      const cancel = within(row!).getByRole("button", { name: "キャンセル" });
      expect(cancel).toHaveFocus();
      await user.tab({ shift: true });
      expect(within(row!).getByRole("button", { name: "削除する" })).toHaveFocus();

      await user.click(cancel);
      expect(within(row!).getByRole("button", { name: "削除" })).toHaveFocus();

      await user.click(within(row!).getByRole("button", { name: "上書き" }));
      expect(within(row!).getByRole("button", { name: "キャンセル" })).toHaveFocus();
      await user.keyboard("{Enter}");
      expect(within(row!).getByRole("button", { name: "上書き" })).toHaveFocus();

      await user.click(within(row!).getByRole("button", { name: "名前を変更" }));
      expect(within(row!).getByRole("textbox", { name: "新しい名前" })).toHaveFocus();
      await user.click(within(row!).getByRole("button", { name: "キャンセル" }));
      expect(within(row!).getByRole("button", { name: "名前を変更" })).toHaveFocus();

      await user.click(within(row!).getByRole("button", { name: "削除" }));
      await user.click(within(row!).getByRole("button", { name: "削除する" }));
      expect(screen.getByRole("textbox", { name: "保存する名前" })).toHaveFocus();
      await waitFor(async () => {
        expect(await rows()).toHaveLength(1);
      });
      expect(screen.getByRole("textbox", { name: "保存する名前" })).toHaveFocus();
    });

    it("renames in place without changing the contents or the update time", async () => {
      const user = userEvent.setup();
      const saved = preset("p", "旧名", "2026-12-01T00:00:00.000Z", "UNIT_B");
      const { store, storage } = memoryStore(stored([saved]));
      renderDialog(store);
      const [row] = await rows();

      await user.click(within(row!).getByRole("button", { name: "名前を変更" }));
      const input = within(row!).getByRole("textbox", { name: "新しい名前" });
      expect(input).toHaveValue("旧名");
      await user.clear(input);
      await user.type(input, "新名");
      await user.click(within(row!).getByRole("button", { name: "変更する" }));

      await waitFor(() => {
        expect(storage.writes).toBe(1);
      });
      const [renamed] = await rows();
      expect(within(renamed!).getByText("新名")).toBeInTheDocument();
      expect(storage.value).toEqual(stored([{ ...saved, name: "新名" }]));
    });
  });

  describe("UI-CT-218: write failures and stored versions (UI-AC-078)", () => {
    it("UI-CT-218: reports a failed write and keeps the list as it was", async () => {
      const user = userEvent.setup();
      const { store, storage } = memoryStore(
        stored([preset("p", "残る編成", "2026-12-01T00:00:00.000Z")]),
      );
      storage.failWrites = true;
      renderDialog(store);
      await rows();

      await user.type(screen.getByRole("textbox", { name: "保存する名前" }), "新しい編成");
      await user.click(screen.getByRole("button", { name: "保存" }));

      expect(await screen.findByRole("alert")).toHaveTextContent("保存できませんでした");
      const listed = await rows();
      expect(listed).toHaveLength(1);
      expect(within(listed[0]!).getByText("残る編成")).toBeInTheDocument();
    });

    it("disables every write with a reason when a newer version is stored", async () => {
      const { store } = memoryStore({
        schemaVersion: SAVED_FORMATIONS_SCHEMA_VERSION + 1,
        presets: [],
      });
      renderDialog(store);

      expect(
        await screen.findByText("新しい版で保存されたため、このページでは読めません"),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
      expect(screen.queryByRole("list", { name: "保存した編成" })).not.toBeInTheDocument();
    });

    it("reads the latest list from storage each time it opens", async () => {
      const { store, storage } = memoryStore(
        stored([preset("p", "最初", "2026-12-01T00:00:00.000Z")]),
      );
      const { unmount } = render(
        <SavedFormationsDialog
          side="enemy"
          slots={allySlots()}
          memoryDefinitionIds={ALLY_MEMORIES}
          catalog={CATALOG}
          disabled={false}
          onLoad={vi.fn()}
          onClose={vi.fn()}
          store={store}
        />,
      );
      await screen.findByText("最初");
      unmount();

      storage.value = stored([
        preset("p", "最初", "2026-12-01T00:00:00.000Z"),
        preset("q", "別のタブ", "2026-12-02T00:00:00.000Z"),
      ]);
      renderDialog(store, { side: "enemy" });

      expect(await screen.findByText("別のタブ")).toBeInTheDocument();
      expect(screen.getByRole("dialog", { name: "敵の編成を保存・呼び出し" })).toBeInTheDocument();
    });
  });

  it("disables loading and writing while the formation is locked", async () => {
    const user = userEvent.setup();
    const { store } = memoryStore(stored([preset("p", "編成", "2026-12-01T00:00:00.000Z")]));
    renderDialog(store, { disabled: true });
    const [row] = await rows();

    await user.type(screen.getByRole("textbox", { name: "保存する名前" }), "名前");
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    for (const name of ["呼び出し", "上書き", "名前を変更", "削除"]) {
      expect(within(row!).getByRole("button", { name })).toBeDisabled();
    }
  });
});
