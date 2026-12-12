import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readJsonItem, writeJsonItem } from "../../lib/storage.js";
import { createInitialDraft } from "../formation/types.js";
import {
  SAVED_FORMATIONS_SCHEMA_VERSION,
  parseStoredSavedFormations,
  savedFormationContentOf,
  toStoredSavedFormations,
} from "./saved-formation-codec.js";
import {
  SAVED_FORMATIONS_STORAGE_KEY,
  createSavedFormationsStore,
  useSavedFormations,
} from "./use-saved-formations.js";
import type { SavedFormation, SavedFormationContent } from "./saved-formation-codec.js";
import type {
  SavedFormationsLock,
  SavedFormationsStoreDeps,
  SavedFormationsView,
} from "./use-saved-formations.js";

const KEY = SAVED_FORMATIONS_STORAGE_KEY;

function contentWith(unitDefinitionId: string): SavedFormationContent {
  return savedFormationContentOf(
    createInitialDraft().allySlots.map((slot, index) =>
      index === 0 ? { ...slot, unitDefinitionId } : slot,
    ),
    Array(6).fill(undefined),
  );
}

function sequence(prefix: string): () => string {
  let next = 0;
  return () => `${prefix}-${String(next++)}`;
}

/** 1回呼ぶたびに1日進む時計。 */
function clock(): () => string {
  let day = 1;
  return () => `2026-12-${String(day++).padStart(2, "0")}T00:00:00.000Z`;
}

function deps(overrides: Partial<SavedFormationsStoreDeps> = {}): SavedFormationsStoreDeps {
  return { now: clock(), newId: sequence("id"), lock: passthroughLock, ...overrides };
}

const passthroughLock: SavedFormationsLock = (_name, task) => task();

/** 同名のロックを先着順に1つずつ実行する（Web Locks APIの排他モードと同じ順序）。 */
function serialLock(): { lock: SavedFormationsLock; names: string[] } {
  let tail: Promise<unknown> = Promise.resolve();
  const names: string[] = [];
  const lock: SavedFormationsLock = (name, task) => {
    names.push(name);
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
  return { lock, names };
}

/** 別のタブを模す: 読んだ値は呼んだ時点のものだが、結果は次のマイクロタスク以降に届く。 */
function deferredRead(): unknown {
  return Promise.resolve(readJsonItem(KEY));
}

/** jsdomはWeb Locks APIを持たないため、テストの間だけ`navigator.locks`を置く。 */
function stubLocks(value: unknown): void {
  Object.defineProperty(navigator, "locks", { configurable: true, value });
}

function storedPresets(): readonly SavedFormation[] {
  const state = parseStoredSavedFormations(readJsonItem(KEY));
  return state.kind === "ready" ? state.presets : [];
}

function namesOf(view: SavedFormationsView): readonly string[] {
  return view.kind === "ready" ? view.presets.map((preset) => preset.name) : [];
}

describe("use-saved-formations", () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, "locks");
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  // UI-UT-SAV-005
  it("adds, overwrites, renames and deletes deterministically, newest first", async () => {
    const store = createSavedFormationsStore(deps());
    await store.reload();

    await store.commit({ type: "added", name: "A", content: contentWith("UNIT_A") });
    await store.commit({ type: "added", name: "B", content: contentWith("UNIT_B") });
    expect(namesOf(store.getSnapshot())).toStrictEqual(["B", "A"]);

    await store.commit({ type: "overwritten", id: "id-0", content: contentWith("UNIT_C") });
    expect(namesOf(store.getSnapshot())).toStrictEqual(["A", "B"]);
    expect(store.getSnapshot()).toStrictEqual({
      kind: "ready",
      presets: [
        {
          id: "id-0",
          name: "A",
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-03T00:00:00.000Z",
          ...contentWith("UNIT_C"),
        },
        {
          id: "id-1",
          name: "B",
          createdAt: "2026-12-02T00:00:00.000Z",
          updatedAt: "2026-12-02T00:00:00.000Z",
          ...contentWith("UNIT_B"),
        },
      ],
    });

    await store.commit({ type: "renamed", id: "id-1", name: "B2" });
    expect(namesOf(store.getSnapshot())).toStrictEqual(["A", "B2"]);

    await store.commit({ type: "deleted", id: "id-0" });
    expect(namesOf(store.getSnapshot())).toStrictEqual(["B2"]);
    expect(storedPresets().map((preset) => preset.name)).toStrictEqual(["B2"]);
  });

  // UI-UT-SAV-006: 書き込みは直前に読み直した一覧へ当てる。
  it("keeps a preset another tab added after this tab last read", async () => {
    const store = createSavedFormationsStore(deps({ newId: sequence("mine") }));
    await store.reload();
    const other = createSavedFormationsStore(deps({ newId: sequence("other") }));
    await other.commit({ type: "added", name: "他のタブ", content: contentWith("UNIT_A") });

    const result = await store.commit({
      type: "added",
      name: "このタブ",
      content: contentWith("UNIT_B"),
    });

    expect(result).toStrictEqual({ ok: true });
    expect(
      storedPresets()
        .map((preset) => preset.name)
        .sort(),
    ).toStrictEqual(["このタブ", "他のタブ"]);
  });

  // UI-UT-SAV-006: 同じ一覧を読んだ2つのタブの追加が、ロックで直列化されて両方残る。
  it("serializes concurrent additions from two tabs through the lock", async () => {
    const { lock, names } = serialLock();
    const tabA = createSavedFormationsStore(
      deps({ lock, read: deferredRead, newId: sequence("a") }),
    );
    const tabB = createSavedFormationsStore(
      deps({ lock, read: deferredRead, newId: sequence("b") }),
    );
    await Promise.all([tabA.reload(), tabB.reload()]);

    const results = await Promise.all([
      tabA.commit({ type: "added", name: "A", content: contentWith("UNIT_A") }),
      tabB.commit({ type: "added", name: "B", content: contentWith("UNIT_B") }),
    ]);

    expect(results).toStrictEqual([{ ok: true }, { ok: true }]);
    expect(
      storedPresets()
        .map((preset) => preset.name)
        .sort(),
    ).toStrictEqual(["A", "B"]);
    expect(names).toStrictEqual([KEY, KEY]);
  });

  // UI-UT-SAV-006: ロックなしで交互に実行すると後の書き込みが先の追加を消す
  // （上のテストがロックの効果を確かめていることを示す）。
  it("loses an addition when two tabs interleave without the lock", async () => {
    const tabA = createSavedFormationsStore(deps({ read: deferredRead, newId: sequence("a") }));
    const tabB = createSavedFormationsStore(deps({ read: deferredRead, newId: sequence("b") }));

    await Promise.all([
      tabA.commit({ type: "added", name: "A", content: contentWith("UNIT_A") }),
      tabB.commit({ type: "added", name: "B", content: contentWith("UNIT_B") }),
    ]);

    expect(storedPresets().map((preset) => preset.name)).toStrictEqual(["B"]);
  });

  // UI-UT-SAV-006: Web Locks APIがあれば保存キーの名前でロックを取る。
  it("uses navigator.locks when it exists", async () => {
    const request = vi.fn((_name: string, task: () => Promise<unknown>) => task());
    stubLocks({ request });
    const store = createSavedFormationsStore({ now: clock(), newId: sequence("id") });

    const result = await store.commit({ type: "added", name: "A", content: contentWith("U") });

    expect(result).toStrictEqual({ ok: true });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[0]).toBe(KEY);
  });

  // UI-UT-SAV-006: Web Locks APIが無い環境でも排他なしで書き込める。
  it("writes without exclusion when the Web Locks API is absent", async () => {
    stubLocks(undefined);
    const store = createSavedFormationsStore({ now: clock(), newId: sequence("id") });

    const result = await store.commit({ type: "added", name: "A", content: contentWith("U") });

    expect(result).toStrictEqual({ ok: true });
    expect(storedPresets().map((preset) => preset.name)).toStrictEqual(["A"]);
  });

  // 時計がミリ秒なしなど別表記のUTCを返しても、読み手が受け付ける形式で書き、再読込で残す。
  it("normalizes the clock to the toISOString format so the preset survives a reload", async () => {
    const store = createSavedFormationsStore(deps({ now: () => "2026-12-12T00:00:00Z" }));

    const result = await store.commit({ type: "added", name: "A", content: contentWith("U") });
    await store.reload();

    expect(result).toStrictEqual({ ok: true });
    expect(store.getSnapshot()).toMatchObject({
      kind: "ready",
      presets: [
        { name: "A", createdAt: "2026-12-12T00:00:00.000Z", updatedAt: "2026-12-12T00:00:00.000Z" },
      ],
    });
  });

  // 日時として読めない値を返す時計では書き込まず、失敗として返す。
  it("refuses to write when the clock returns an unparsable value", async () => {
    const store = createSavedFormationsStore(deps({ now: () => "yesterday" }));

    expect(
      await store.commit({ type: "added", name: "A", content: contentWith("U") }),
    ).toStrictEqual({ ok: false, reason: "WRITE_FAILED" });
    expect(readJsonItem(KEY)).toBeUndefined();
  });

  // UI-UT-SAV-006: 同じタブの中でも、読み取りから書き込み・一覧の更新までを順序付ける。
  it("keeps both additions made concurrently through the same store without locks", async () => {
    const store = createSavedFormationsStore(deps());

    const results = await Promise.all([
      store.commit({ type: "added", name: "A", content: contentWith("UNIT_A") }),
      store.commit({ type: "added", name: "B", content: contentWith("UNIT_B") }),
    ]);

    expect(results).toStrictEqual([{ ok: true }, { ok: true }]);
    expect(storedPresets().map((preset) => preset.name)).toStrictEqual(["B", "A"]);
    expect(namesOf(store.getSnapshot())).toStrictEqual(["B", "A"]);
  });

  // 保存と読み直しが重なっても、保存直後の一覧が古い内容へ戻らない。
  it("does not let an overlapping reload revert the list after a commit", async () => {
    const store = createSavedFormationsStore(deps());
    await store.reload();

    await Promise.all([
      store.commit({ type: "added", name: "A", content: contentWith("UNIT_A") }),
      store.reload(),
    ]);

    expect(namesOf(store.getSnapshot())).toStrictEqual(["A"]);
  });

  // HTTPのオリジンなど安全でない文脈ではWeb Locks APIも`crypto.randomUUID`も無い。
  it("saves and deletes in a context without Web Locks or crypto.randomUUID", async () => {
    stubLocks(undefined);
    Object.defineProperty(crypto, "randomUUID", { configurable: true, value: undefined });
    try {
      const store = createSavedFormationsStore();

      const first = await store.commit({ type: "added", name: "A", content: contentWith("U") });
      const second = await store.commit({ type: "added", name: "B", content: contentWith("U") });
      const ids = storedPresets().map((preset) => preset.id);

      expect([first, second]).toStrictEqual([{ ok: true }, { ok: true }]);
      expect(new Set(ids).size).toBe(2);
      expect(await store.commit({ type: "deleted", id: ids[0] ?? "" })).toStrictEqual({
        ok: true,
      });
      expect(storedPresets()).toHaveLength(1);
    } finally {
      Reflect.deleteProperty(crypto, "randomUUID");
    }
  });

  // ロックやIDの生成が失敗しても、rejectせずダイアログが扱える失敗として返す。
  it("returns a failure instead of rejecting when the lock or the id generator throws", async () => {
    const failingLock: SavedFormationsLock = () => Promise.reject(new Error("SecurityError"));
    const lockStore = createSavedFormationsStore(deps({ lock: failingLock }));
    const idStore = createSavedFormationsStore(
      deps({
        newId: () => {
          throw new Error("no id");
        },
      }),
    );

    await expect(
      lockStore.commit({ type: "added", name: "A", content: contentWith("U") }),
    ).resolves.toStrictEqual({ ok: false, reason: "WRITE_FAILED" });
    await expect(
      idStore.commit({ type: "added", name: "A", content: contentWith("U") }),
    ).resolves.toStrictEqual({ ok: false, reason: "WRITE_FAILED" });
    expect(readJsonItem(KEY)).toBeUndefined();
    // 失敗の後も同じstoreで書き込める。
    await expect(
      lockStore.reload().then(() => idStore.commit({ type: "deleted", id: "none" })),
    ).resolves.toStrictEqual({ ok: false, reason: "NOT_FOUND" });
  });

  // UI-UT-SAV-006: 書き込みに失敗したら失敗を返し、一覧は書き込み前のまま残る。
  it("reports a failed write and keeps the list as it was", async () => {
    writeJsonItem(
      KEY,
      toStoredSavedFormations([
        {
          id: "kept",
          name: "既存",
          createdAt: "2026-11-01T00:00:00.000Z",
          updatedAt: "2026-11-01T00:00:00.000Z",
          ...contentWith("UNIT_A"),
        },
      ]),
    );
    const store = createSavedFormationsStore(deps({ write: () => false }));
    await store.reload();

    const result = await store.commit({ type: "added", name: "新規", content: contentWith("B") });

    expect(result).toStrictEqual({ ok: false, reason: "WRITE_FAILED" });
    expect(namesOf(store.getSnapshot())).toStrictEqual(["既存"]);
    expect(storedPresets().map((preset) => preset.name)).toStrictEqual(["既存"]);
  });

  // UI-UT-SAV-003 / UI-UT-SAV-006: 新しい版の保存データがあれば書き込まない。
  it("refuses every change while the stored data is unreadable", async () => {
    const newer = { schemaVersion: SAVED_FORMATIONS_SCHEMA_VERSION + 1, presets: [{ x: 1 }] };
    writeJsonItem(KEY, newer);
    const write = vi.fn(() => true);
    const store = createSavedFormationsStore(deps({ write }));
    await store.reload();
    expect(store.getSnapshot()).toStrictEqual({ kind: "unreadable" });

    const results = await Promise.all([
      store.commit({ type: "added", name: "A", content: contentWith("U") }),
      store.commit({ type: "overwritten", id: "x", content: contentWith("U") }),
      store.commit({ type: "renamed", id: "x", name: "B" }),
      store.commit({ type: "deleted", id: "x" }),
    ]);

    expect(results).toStrictEqual(Array(4).fill({ ok: false, reason: "UNREADABLE" }));
    expect(write).not.toHaveBeenCalled();
    expect(readJsonItem(KEY)).toStrictEqual(newer);
  });

  // UI-UT-SAV-004: 拒否された変更は書き込まない。
  it("does not write a rejected change", async () => {
    const write = vi.fn(() => true);
    const store = createSavedFormationsStore(deps({ write }));

    const result = await store.commit({ type: "added", name: " ", content: contentWith("U") });

    expect(result).toStrictEqual({ ok: false, reason: "INVALID_NAME" });
    expect(write).not.toHaveBeenCalled();
  });

  // 開いているダイアログは別タブの書き込み（storageイベント）で一覧を読み直す。
  it("reloads on a storage event for its key while subscribed", async () => {
    const store = createSavedFormationsStore(deps());
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    await store.reload();
    const other = createSavedFormationsStore(deps());
    await other.commit({ type: "added", name: "他のタブ", content: contentWith("U") });
    listener.mockClear();

    window.dispatchEvent(new StorageEvent("storage", { key: "mlgg:player-data" }));
    await Promise.resolve();
    expect(listener).not.toHaveBeenCalled();

    window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    await waitFor(() => {
      expect(namesOf(store.getSnapshot())).toStrictEqual(["他のタブ"]);
    });
    unsubscribe();
  });

  // 同じ画面の複数箇所（味方・敵・総力戦の各タブ）から開いても一覧が食い違わない。
  it("shares the list between hook instances of the same store", async () => {
    const store = createSavedFormationsStore(deps());
    const ally = renderHook(() => useSavedFormations(store));
    const enemy = renderHook(() => useSavedFormations(store));
    await waitFor(() => {
      expect(ally.result.current.view).toStrictEqual({ kind: "ready", presets: [] });
    });

    await act(async () => {
      await ally.result.current.save("味方から", contentWith("UNIT_A"));
    });

    expect(namesOf(enemy.result.current.view)).toStrictEqual(["味方から"]);
    await act(async () => {
      await enemy.result.current.rename(
        enemy.result.current.view.kind === "ready"
          ? (enemy.result.current.view.presets[0]?.id ?? "")
          : "",
        "改名",
      );
    });
    expect(namesOf(ally.result.current.view)).toStrictEqual(["改名"]);
  });

  // ダイアログを開くたび（hookのmountごと）にstorageの最新の一覧を読み直す。
  it("reads the latest list when a hook mounts", async () => {
    const store = createSavedFormationsStore(deps());
    const first = renderHook(() => useSavedFormations(store));
    await waitFor(() => {
      expect(first.result.current.view.kind).toBe("ready");
    });
    first.unmount();
    await createSavedFormationsStore(deps()).commit({
      type: "added",
      name: "後から",
      content: contentWith("U"),
    });

    const second = renderHook(() => useSavedFormations(store));

    await waitFor(() => {
      expect(namesOf(second.result.current.view)).toStrictEqual(["後から"]);
    });
  });

  it("starts in the loading state before the first read", () => {
    const store = createSavedFormationsStore(deps());

    expect(store.getSnapshot()).toStrictEqual({ kind: "loading" });
  });
});
