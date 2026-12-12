import { describe, expect, it, vi } from "vitest";
import { PERSISTENCE_SCHEMA_VERSION } from "../formation/persistence.js";
import { createInitialDraft, createInitialUnitEnhancement } from "../formation/types.js";
import {
  MAX_SAVED_FORMATIONS,
  SAVED_FORMATIONS_SCHEMA_VERSION,
  applySavedFormationChange,
  parseStoredSavedFormations,
  savedFormationContentOf,
  toStoredSavedFormations,
} from "./saved-formation-codec.js";
import type {
  SavedFormation,
  SavedFormationChange,
  SavedFormationContent,
  SavedFormationsState,
} from "./saved-formation-codec.js";
import type { FormationSlotInput } from "../../entities/battle-draft.js";

const T0 = "2026-12-01T00:00:00.000Z";
const T1 = "2026-12-02T00:00:00.000Z";

function withUnits(
  slots: readonly FormationSlotInput[],
  units: Readonly<Record<string, string>>,
): readonly FormationSlotInput[] {
  return slots.map((slot) => {
    const unitDefinitionId = units[`${slot.row}:${String(slot.column)}`];
    return unitDefinitionId === undefined
      ? slot
      : {
          ...slot,
          unitDefinitionId,
          enhancement: { ...createInitialUnitEnhancement(), level: 300 },
        };
  });
}

const UNITS = { "FRONT:0": "UNIT_A", "REAR:2": "UNIT_B" } as const;
const MEMORIES = ["MEM_A", undefined, undefined, "MEM_B", undefined, undefined] as const;

function contentOf(): SavedFormationContent {
  return savedFormationContentOf(withUnits(createInitialDraft().allySlots, UNITS), MEMORIES);
}

function preset(overrides: Partial<SavedFormation> = {}): SavedFormation {
  return {
    id: "id-1",
    name: "編成A",
    createdAt: T0,
    updatedAt: T0,
    ...contentOf(),
    ...overrides,
  };
}

function readyPresets(state: SavedFormationsState): readonly SavedFormation[] {
  if (state.kind !== "ready") {
    throw new Error(`expected ready, got ${state.kind}`);
  }
  return state.presets;
}

function roundTrip(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

describe("saved-formation-codec", () => {
  // UI-UT-SAV-001
  it("restores positions, empty slots and empty memories after a round trip", () => {
    const saved = preset();

    const restored = readyPresets(
      parseStoredSavedFormations(roundTrip(toStoredSavedFormations([saved]))),
    );

    expect(restored).toStrictEqual([saved]);
    expect(saved.slots).toStrictEqual([
      { row: "FRONT", column: 0, unitDefinitionId: "UNIT_A" },
      { row: "FRONT", column: 1 },
      { row: "FRONT", column: 2 },
      { row: "REAR", column: 0 },
      { row: "REAR", column: 1 },
      { row: "REAR", column: 2, unitDefinitionId: "UNIT_B" },
    ]);
    expect(saved.memoryDefinitionIds).toStrictEqual(["MEM_A", null, null, "MEM_B", null, null]);
  });

  // UI-UT-SAV-001: slotKey・強化入力は保存形式に現れず、陣営に依らず同じ形になる。
  it("drops slotKey and enhancement and yields the same content from either side", () => {
    const draft = createInitialDraft();
    const fromAlly = savedFormationContentOf(withUnits(draft.allySlots, UNITS), MEMORIES);
    const fromEnemy = savedFormationContentOf(withUnits(draft.enemySlots, UNITS), MEMORIES);

    expect(fromEnemy).toStrictEqual(fromAlly);
    const serialized = JSON.stringify(toStoredSavedFormations([preset()]));
    expect(serialized).not.toContain("slotKey");
    expect(serialized).not.toContain("enhancement");
    expect(serialized).not.toContain("side");
    expect(serialized).not.toContain("academyLevels");
  });

  // UI-UT-SAV-001: 入力の枠の並びに依らず、前衛0〜2・後衛0〜2の順で持つ。
  it("orders slots by position regardless of the input order", () => {
    const slots = withUnits(createInitialDraft().allySlots, UNITS);

    expect(savedFormationContentOf([...slots].reverse(), MEMORIES)).toStrictEqual(contentOf());
  });

  // UI-UT-SAV-001: 枠の入力型（slotKey・side・enhancementを持つ）をそのまま渡されても、
  // 保存形式の3項目だけを書く。
  it("serializes only row, column and unitDefinitionId even from slot inputs", () => {
    const slots = withUnits(createInitialDraft().allySlots, UNITS);
    const leaky = { ...preset(), slots, extra: true } as unknown as SavedFormation;

    const serialized = JSON.stringify(toStoredSavedFormations([leaky]));
    const added = applySavedFormationChange(
      [],
      {
        type: "added",
        name: "A",
        content: { slots, memoryDefinitionIds: [...MEMORIES.map((id) => id ?? null)] },
      },
      CONTEXT,
    );

    for (const key of ["slotKey", "side", "enhancement", "extra"]) {
      expect(serialized).not.toContain(key);
      expect(JSON.stringify(added)).not.toContain(key);
    }
    expect(added.ok && added.presets[0]?.slots).toStrictEqual(contentOf().slots);
  });

  // UI-UT-SAV-002
  it.each([
    ["missing", undefined],
    ["not a record", [1, 2]],
    ["presets not an array", { schemaVersion: 1, presets: {} }],
    ["schemaVersion not a number", { schemaVersion: "1", presets: [] }],
    ["schemaVersion missing", { presets: [] }],
  ])("reads an empty list when the whole value is out of contract (%s)", (_label, value) => {
    expect(parseStoredSavedFormations(value)).toStrictEqual({ kind: "ready", presets: [] });
  });

  // UI-UT-SAV-002: 1件だけ契約外ならその1件だけを読み飛ばす。
  it.each<[string, (stored: Record<string, unknown>) => unknown]>([
    ["too few unit slots", (s) => ({ ...s, slots: (s["slots"] as unknown[]).slice(1) })],
    [
      "duplicated position",
      (s) => {
        const slots = [...(s["slots"] as unknown[])];
        slots[1] = slots[0];
        return { ...s, slots };
      },
    ],
    [
      "unknown position",
      (s) => {
        const slots = [...(s["slots"] as unknown[])];
        slots[1] = { row: "MIDDLE", column: 1 };
        return { ...s, slots };
      },
    ],
    [
      "non-string unit id",
      (s) => {
        const slots = [...(s["slots"] as unknown[])];
        slots[1] = { row: "FRONT", column: 1, unitDefinitionId: 3 };
        return { ...s, slots };
      },
    ],
    [
      "too many memory slots",
      (s) => ({ ...s, memoryDefinitionIds: [...(s["memoryDefinitionIds"] as unknown[]), null] }),
    ],
    [
      "non-string memory id",
      (s) => ({ ...s, memoryDefinitionIds: [1, null, null, null, null, null] }),
    ],
    ["empty name", (s) => ({ ...s, name: "" })],
    ["blank name", (s) => ({ ...s, name: "   " })],
    ["41-character name", (s) => ({ ...s, name: "あ".repeat(41) })],
    ["missing id", (s) => ({ ...s, id: undefined })],
    ["missing createdAt", (s) => ({ ...s, createdAt: undefined })],
    ["invalid updatedAt", (s) => ({ ...s, updatedAt: "yesterday" })],
    // 解釈がブラウザ・タイムゾーンで変わる形式は、Date.parseが通っても受け付けない。
    ["locale-style updatedAt", (s) => ({ ...s, updatedAt: "12/01/2026" })],
    ["date-only createdAt", (s) => ({ ...s, createdAt: "2026-12-01" })],
    ["offset updatedAt", (s) => ({ ...s, updatedAt: "2026-12-01T09:00:00.000+09:00" })],
    ["impossible date", (s) => ({ ...s, createdAt: "2026-02-30T00:00:00.000Z" })],
    ["not a record", () => "broken"],
  ])("skips only the preset that is out of contract (%s)", (_label, corrupt) => {
    const first = preset({ id: "id-1", name: "1" });
    const second = preset({ id: "id-2", name: "2" });
    const third = preset({ id: "id-3", name: "3" });
    const stored = roundTrip(toStoredSavedFormations([first, second, third])) as {
      presets: Record<string, unknown>[];
    };
    const presets = [stored.presets[0], corrupt(stored.presets[1] ?? {}), stored.presets[2]];

    expect(readyPresets(parseStoredSavedFormations({ ...stored, presets }))).toStrictEqual([
      first,
      third,
    ]);
  });

  // UI-UT-SAV-002: 同じidが重なったら後ろの1件を読み飛ばす（idで1件を指す操作が曖昧になるため）。
  it("skips a later preset whose id duplicates an earlier one", () => {
    const first = preset({ id: "id-1", name: "1" });
    const duplicate = preset({ id: "id-1", name: "2" });

    expect(
      readyPresets(parseStoredSavedFormations(toStoredSavedFormations([first, duplicate]))),
    ).toStrictEqual([first]);
  });

  // UI-UT-SAV-002
  it("ignores unknown keys", () => {
    const stored = roundTrip(toStoredSavedFormations([preset()])) as {
      presets: Record<string, unknown>[];
    };
    const value = {
      ...stored,
      futureKey: true,
      presets: stored.presets.map((entry) => ({
        ...entry,
        note: "x",
        slots: (entry["slots"] as Record<string, unknown>[]).map((slot) => ({ ...slot, x: 1 })),
      })),
    };

    expect(readyPresets(parseStoredSavedFormations(value))).toStrictEqual([preset()]);
  });

  // UI-UT-SAV-003
  it("reports a newer schema version as unreadable", () => {
    expect(
      parseStoredSavedFormations({
        schemaVersion: SAVED_FORMATIONS_SCHEMA_VERSION + 1,
        presets: [],
      }),
    ).toStrictEqual({ kind: "unreadable" });
  });

  // UI-UT-SAV-003 / UI-CMP-053: 版は自動保存の4キーの版から独立している。
  it("reads its current version even when the draft keys' version changes", async () => {
    vi.resetModules();
    vi.doMock("../formation/persistence.js", async (importOriginal) => ({
      ...(await importOriginal<object>()),
      PERSISTENCE_SCHEMA_VERSION: PERSISTENCE_SCHEMA_VERSION + 1,
    }));
    try {
      const codec = await import("./saved-formation-codec.js");
      const stored = roundTrip(codec.toStoredSavedFormations([preset()]));

      expect(stored).toHaveProperty("schemaVersion", SAVED_FORMATIONS_SCHEMA_VERSION);
      expect(codec.parseStoredSavedFormations(stored)).toStrictEqual({
        kind: "ready",
        presets: [preset()],
      });
    } finally {
      vi.doUnmock("../formation/persistence.js");
      vi.resetModules();
    }
  });

  // UI-UT-SAV-004
  it.each([
    ["", "INVALID_NAME"],
    ["   ", "INVALID_NAME"],
    ["あ".repeat(41), "INVALID_NAME"],
  ] as const)("rejects the name %j", (name, reason) => {
    expect(
      applySavedFormationChange([], { type: "added", name, content: contentOf() }, CONTEXT),
    ).toStrictEqual({ ok: false, reason });
  });

  // UI-UT-SAV-004
  it("trims the name and accepts 1 to 40 characters and duplicates", () => {
    const once = applySavedFormationChange(
      [preset({ name: "編成" })],
      { type: "added", name: `  ${"あ".repeat(40)}  `, content: contentOf() },
      CONTEXT,
    );
    const single = applySavedFormationChange(
      [preset({ name: "編成" })],
      { type: "added", name: " 編成 ", content: contentOf() },
      CONTEXT,
    );

    expect(once.ok && once.presets[0]?.name).toBe("あ".repeat(40));
    expect(single.ok && single.presets.map((entry) => entry.name)).toStrictEqual(["編成", "編成"]);
  });

  // UI-UT-SAV-004
  it("rejects a side with neither units nor memories", () => {
    const empty = savedFormationContentOf(createInitialDraft().allySlots, Array(6).fill(undefined));

    expect(
      applySavedFormationChange([], { type: "added", name: "空", content: empty }, CONTEXT),
    ).toStrictEqual({ ok: false, reason: "EMPTY_FORMATION" });
    expect(
      applySavedFormationChange(
        [preset()],
        { type: "overwritten", id: "id-1", content: empty },
        CONTEXT,
      ),
    ).toStrictEqual({ ok: false, reason: "EMPTY_FORMATION" });
  });

  // UI-UT-SAV-004: メモリーだけ・ユニットだけの陣営は保存できる。
  it("accepts a side with only memories", () => {
    const memoriesOnly = savedFormationContentOf(createInitialDraft().allySlots, MEMORIES);

    expect(
      applySavedFormationChange([], { type: "added", name: "M", content: memoriesOnly }, CONTEXT)
        .ok,
    ).toBe(true);
  });

  // UI-UT-SAV-004
  it("rejects a new preset at the limit but accepts an overwrite", () => {
    const full = Array.from({ length: MAX_SAVED_FORMATIONS }, (_, index) =>
      preset({ id: `id-${String(index)}` }),
    );

    expect(MAX_SAVED_FORMATIONS).toBe(50);
    expect(
      applySavedFormationChange(full, { type: "added", name: "51", content: contentOf() }, CONTEXT),
    ).toStrictEqual({ ok: false, reason: "LIMIT_REACHED" });
    expect(
      applySavedFormationChange(
        full,
        { type: "overwritten", id: "id-3", content: contentOf() },
        CONTEXT,
      ).ok,
    ).toBe(true);
    expect(
      applySavedFormationChange(
        full.slice(1),
        { type: "added", name: "50", content: contentOf() },
        CONTEXT,
      ).ok,
    ).toBe(true);
  });

  // UI-UT-SAV-005
  it("adds a preset with the injected id and clock", () => {
    const result = applySavedFormationChange(
      [preset()],
      { type: "added", name: "新規", content: contentOf() },
      CONTEXT,
    );

    expect(result).toStrictEqual({
      ok: true,
      presets: [
        { id: "id-new", name: "新規", createdAt: T1, updatedAt: T1, ...contentOf() },
        preset(),
      ],
    });
  });

  // IDは新規の保存のときだけ作る（作れない環境で上書き・名前変更・削除を止めない）。
  it("generates an id only for an addition", () => {
    const newId = vi.fn(() => {
      throw new Error("unavailable");
    });
    const context = { now: T1, newId };

    expect(
      applySavedFormationChange([preset()], { type: "renamed", id: "id-1", name: "B" }, context).ok,
    ).toBe(true);
    expect(applySavedFormationChange([preset()], { type: "deleted", id: "id-1" }, context).ok).toBe(
      true,
    );
    expect(
      applySavedFormationChange(
        [preset()],
        { type: "overwritten", id: "id-1", content: contentOf() },
        context,
      ).ok,
    ).toBe(true);
    expect(newId).not.toHaveBeenCalled();
  });

  // UI-UT-SAV-005
  it("overwrites the content and updatedAt but keeps the name and createdAt", () => {
    const next = savedFormationContentOf(
      withUnits(createInitialDraft().allySlots, { "FRONT:1": "UNIT_C" }),
      Array(6).fill(undefined),
    );

    const result = applySavedFormationChange(
      [preset({ id: "id-0" }), preset()],
      { type: "overwritten", id: "id-1", content: next },
      CONTEXT,
    );

    expect(result).toStrictEqual({
      ok: true,
      presets: [
        preset({ id: "id-0" }),
        { id: "id-1", name: "編成A", createdAt: T0, updatedAt: T1, ...next },
      ],
    });
  });

  // UI-UT-SAV-005
  it("renames without changing the content or updatedAt", () => {
    const result = applySavedFormationChange(
      [preset()],
      { type: "renamed", id: "id-1", name: "  別名 " },
      CONTEXT,
    );

    expect(result).toStrictEqual({ ok: true, presets: [preset({ name: "別名" })] });
    expect(
      applySavedFormationChange([preset()], { type: "renamed", id: "id-1", name: "" }, CONTEXT),
    ).toStrictEqual({ ok: false, reason: "INVALID_NAME" });
  });

  // UI-UT-SAV-005
  it("deletes a preset", () => {
    expect(
      applySavedFormationChange(
        [preset({ id: "id-0" }), preset()],
        { type: "deleted", id: "id-0" },
        CONTEXT,
      ),
    ).toStrictEqual({ ok: true, presets: [preset()] });
  });

  // 別のタブが先に削除した保存データを指す操作は、書き込まずに失敗を返す。
  it.each<[string, () => SavedFormationChange]>([
    ["overwritten", () => ({ type: "overwritten", id: "gone", content: contentOf() })],
    ["renamed", () => ({ type: "renamed", id: "gone", name: "x" })],
    ["deleted", () => ({ type: "deleted", id: "gone" })],
  ])("reports a missing preset when %s", (_label, change) => {
    expect(applySavedFormationChange([preset()], change(), CONTEXT)).toStrictEqual({
      ok: false,
      reason: "NOT_FOUND",
    });
  });
});

const CONTEXT = { now: T1, newId: () => "id-new" } as const;
