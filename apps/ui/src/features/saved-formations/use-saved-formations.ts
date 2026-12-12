// docs/ui-design/04_コンポーネント・状態管理設計.md §4「保存した編成」:
// `mlgg:saved-formations`とのstorageの読み書きと一覧のstateをこのファイルだけが持つ
// （UI-CMP-050）。形式の変換は`saved-formation-codec.ts`の純関数に任せる。
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { readJsonItem, tryWriteJsonItem } from "../../lib/storage.js";
import {
  applySavedFormationChange,
  parseStoredSavedFormations,
  sortSavedFormationsByUpdatedAt,
  toStoredSavedFormations,
} from "./saved-formation-codec.js";
import type {
  SavedFormationChange,
  SavedFormationContent,
  SavedFormationRejection,
  SavedFormationsState,
} from "./saved-formation-codec.js";

export const SAVED_FORMATIONS_STORAGE_KEY = "mlgg:saved-formations";

/** 一覧の表示用の状態。`loading`は最初の読み出しが終わるまでの間だけ現れる。 */
export type SavedFormationsView = SavedFormationsState | { readonly kind: "loading" };

export type SavedFormationCommitResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason:
        | SavedFormationRejection
        /** 現行より新しい版の保存データがあるため書き込まない。 */
        | "UNREADABLE"
        /** storageへの書き込みが失敗した（容量超過・storage無効など）。 */
        | "WRITE_FAILED";
    };

/** `navigator.locks.request(name, callback)`と同じ形。 */
export type SavedFormationsLock = <T>(name: string, task: () => Promise<T>) => Promise<T>;

export interface SavedFormationsStoreDeps {
  /**
   * 保存値を`unknown`で返す。Promiseも受けるのは、テストで別のタブの「読んでから書くまでの
   * 間に他方が割り込む」交互実行を再現するため。
   */
  readonly read?: () => unknown;
  /** 書き込みの成否を返す。throwしない。 */
  readonly write?: (value: unknown) => boolean;
  readonly lock?: SavedFormationsLock;
  /** ISO 8601。書き込む前に`toISOString()`の形式へ揃える。 */
  readonly now?: () => string;
  readonly newId?: () => string;
}

export interface SavedFormationsStore {
  readonly getSnapshot: () => SavedFormationsView;
  /** 購読している間だけ、他のタブの書き込み（`storage`イベント）で読み直す。 */
  readonly subscribe: (listener: () => void) => () => void;
  readonly reload: () => Promise<void>;
  /** 「読み直す→1件ぶんの変更を当てる→書く」をロックの中で行う。throwしない。 */
  readonly commit: (change: SavedFormationChange) => Promise<SavedFormationCommitResult>;
}

/**
 * Web Locks APIで同じキーへの書き込みをタブ間で直列化する。直列化しないと、同じ一覧を
 * 読んだ2つのタブの追加のうち、後から書いた側が先の追加を消す。APIが無い環境では
 * 排他なしで同じ手順を行う（同じタブの中ではもともと交互に実行されない）。
 */
const defaultLock: SavedFormationsLock = (name, task) => {
  const locks = (globalThis.navigator as Partial<Navigator> | undefined)?.locks;
  return locks === undefined ? task() : locks.request(name, task);
};

/**
 * `crypto.randomUUID`は安全な文脈（HTTPS・localhost）でしか使えない。HTTPのオリジンでも
 * 保存できるよう、`getRandomValues`（安全でない文脈でも使える）、それも無ければ時刻と
 * `Math.random`で作る。端末内で一意であれば足りる（03 §3.3）。
 */
function generateId(): string {
  const source = globalThis.crypto as Partial<Crypto> | undefined;
  if (typeof source?.randomUUID === "function") {
    return source.randomUUID();
  }
  if (typeof source?.getRandomValues === "function") {
    const bytes = source.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * 時計の値を読み手（`saved-formation-codec.ts`）が受け付ける`toISOString()`の形式へ揃える。
 * ミリ秒の無い表記など別の書き方のUTCをそのまま書くと、保存は成功しても再読込で
 * 契約外として読み飛ばされ、保存した編成が消える。日時として読めない値はthrowし、
 * 書き込みの失敗として返る。
 */
function timestampOf(value: string): string {
  const time = Date.parse(value);
  if (Number.isNaN(time)) {
    throw new RangeError(`not a timestamp: ${value}`);
  }
  return new Date(time).toISOString();
}

export function createSavedFormationsStore(
  deps: SavedFormationsStoreDeps = {},
): SavedFormationsStore {
  const read = deps.read ?? (() => readJsonItem(SAVED_FORMATIONS_STORAGE_KEY));
  const write =
    deps.write ?? ((value: unknown) => tryWriteJsonItem(SAVED_FORMATIONS_STORAGE_KEY, value));
  const lock = deps.lock ?? defaultLock;
  const now = deps.now ?? (() => new Date().toISOString());
  const newId = deps.newId ?? generateId;

  let snapshot: SavedFormationsView = { kind: "loading" };
  // 同じstoreの読み直しと書き込みを呼ばれた順に1つずつ行う。Web Locks APIが無い環境でも、
  // 読み取りと書き込みの間の`await`で同じタブの2つの保存が同じ一覧を読むことを防ぎ、
  // 先に読み始めた読み直しが後の書き込みの結果を古い一覧で上書きすることも防ぐ。
  let queue: Promise<unknown> = Promise.resolve();

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  }
  const listeners = new Set<() => void>();

  function publish(state: SavedFormationsState): void {
    snapshot =
      state.kind === "ready"
        ? { kind: "ready", presets: sortSavedFormationsByUpdatedAt(state.presets) }
        : state;
    for (const listener of listeners) {
      listener();
    }
  }

  async function readState(): Promise<SavedFormationsState> {
    return parseStoredSavedFormations(await read());
  }

  function reload(): Promise<void> {
    return enqueue(async () => {
      publish(await readState());
    });
  }

  function commit(change: SavedFormationChange): Promise<SavedFormationCommitResult> {
    return enqueue(() => commitLocked(change)).catch(
      // ロックの取得やIDの生成が失敗しても、ダイアログが扱える失敗として返す。
      () => ({ ok: false, reason: "WRITE_FAILED" }) as const,
    );
  }

  function commitLocked(change: SavedFormationChange): Promise<SavedFormationCommitResult> {
    return lock(SAVED_FORMATIONS_STORAGE_KEY, async () => {
      const current = await readState();
      if (current.kind === "unreadable") {
        publish(current);
        return { ok: false, reason: "UNREADABLE" } as const;
      }
      const applied = applySavedFormationChange(current.presets, change, {
        now: timestampOf(now()),
        newId,
      });
      if (!applied.ok) {
        publish(current);
        return applied;
      }
      if (!write(toStoredSavedFormations(applied.presets))) {
        // 書き込み前に読み直した一覧へ戻す（storageの中身は変わっていない）。
        publish(current);
        return { ok: false, reason: "WRITE_FAILED" } as const;
      }
      publish({ kind: "ready", presets: applied.presets });
      return { ok: true } as const;
    });
  }

  function onStorage(event: StorageEvent): void {
    // `key`が`null`なのは他のタブが`clear()`したとき。
    if (event.key === SAVED_FORMATIONS_STORAGE_KEY || event.key === null) {
      void reload();
    }
  }

  function subscribe(listener: () => void): () => void {
    if (listeners.size === 0) {
      globalThis.addEventListener("storage", onStorage);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        globalThis.removeEventListener("storage", onStorage);
      }
    };
  }

  return { getSnapshot: () => snapshot, subscribe, reload, commit };
}

// 同じタブの中の複数の入口（味方・敵・総力戦の各タブ）が1つの一覧を共有し、一方の
// 書き込みが他方へ食い違わずに映るよう、タブにつき1つのstoreを持つ。
let sharedStore: SavedFormationsStore | undefined;

function defaultStore(): SavedFormationsStore {
  sharedStore ??= createSavedFormationsStore();
  return sharedStore;
}

export interface SavedFormationsHandle {
  readonly view: SavedFormationsView;
  readonly reload: () => Promise<void>;
  readonly save: (
    name: string,
    content: SavedFormationContent,
  ) => Promise<SavedFormationCommitResult>;
  readonly overwrite: (
    id: string,
    content: SavedFormationContent,
  ) => Promise<SavedFormationCommitResult>;
  readonly rename: (id: string, name: string) => Promise<SavedFormationCommitResult>;
  readonly remove: (id: string) => Promise<SavedFormationCommitResult>;
}

/** mountのたび（ダイアログを開くたび）にstorageの最新の一覧を読み直す。 */
export function useSavedFormations(
  store: SavedFormationsStore = defaultStore(),
): SavedFormationsHandle {
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot);

  useEffect(() => {
    void store.reload();
  }, [store]);

  const save = useCallback(
    (name: string, content: SavedFormationContent) =>
      store.commit({ type: "added", name, content }),
    [store],
  );
  const overwrite = useCallback(
    (id: string, content: SavedFormationContent) =>
      store.commit({ type: "overwritten", id, content }),
    [store],
  );
  const rename = useCallback(
    (id: string, name: string) => store.commit({ type: "renamed", id, name }),
    [store],
  );
  const remove = useCallback((id: string) => store.commit({ type: "deleted", id }), [store]);

  return useMemo(
    () => ({ view, reload: store.reload, save, overwrite, rename, remove }),
    [view, store, save, overwrite, rename, remove],
  );
}
