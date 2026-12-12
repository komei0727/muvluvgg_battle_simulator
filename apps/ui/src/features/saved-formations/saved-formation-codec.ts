// docs/ui-design/01_UI要求・画面設計.md §5.11 と
// docs/ui-design/03_API・データ連携設計.md §3.3 の写像（`mlgg:saved-formations`）。
//
// ここは純関数だけを置く。storageとの読み書きは`use-saved-formations.ts`だけが持つ
// （UI-CMP-050）。
//
// 自動保存の4キー（`persistence.ts`）とは契約外の値の扱いが異なる。あちらは入力し直せる
// 値なので1項目でも外れれば全体を破棄するが、こちらは利用者が残した資産なので、
// 外れた1件だけを読み飛ばして残りを読む。
import { isRecord, stringOf } from "../../lib/unknown-narrowing.js";
import type { FormationSlotInput, UiColumn, UiRow } from "../../entities/battle-draft.js";

/**
 * `PERSISTENCE_SCHEMA_VERSION`から独立させる（UI-CMP-053）。共有の版に連動させると、
 * 自動保存の形式を変えたときに利用者が残した編成まで破棄されるため。
 */
export const SAVED_FORMATIONS_SCHEMA_VERSION = 1;
export const MAX_SAVED_FORMATIONS = 50;
export const MAX_SAVED_FORMATION_NAME_LENGTH = 40;

const MEMORY_SLOT_COUNT = 6;
const POSITIONS: readonly { readonly row: UiRow; readonly column: UiColumn }[] = (
  ["FRONT", "REAR"] as const
).flatMap((row) => ([0, 1, 2] as const).map((column) => ({ row, column })));

export interface SavedFormationSlot {
  readonly row: UiRow;
  readonly column: UiColumn;
  readonly unitDefinitionId?: string;
}

/** 陣営1つぶんの中身。`slotKey`と強化入力を持たない（読み込み先で作り直す・重ねる）。 */
export interface SavedFormationContent {
  /** 常に6枠、前衛0〜2・後衛0〜2の順。 */
  readonly slots: readonly SavedFormationSlot[];
  /** 常に6枠。空枠は`null`。 */
  readonly memoryDefinitionIds: readonly (string | null)[];
}

export interface SavedFormation extends SavedFormationContent {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * `unreadable`は現行より新しい版の保存データ。一覧を出さず、書き込みもしない
 * （古いUIが新しい版のデータを消さないため）。
 */
export type SavedFormationsState =
  | { readonly kind: "ready"; readonly presets: readonly SavedFormation[] }
  | { readonly kind: "unreadable" };

export type SavedFormationChange =
  | { readonly type: "added"; readonly name: string; readonly content: SavedFormationContent }
  | { readonly type: "overwritten"; readonly id: string; readonly content: SavedFormationContent }
  | { readonly type: "renamed"; readonly id: string; readonly name: string }
  | { readonly type: "deleted"; readonly id: string };

export type SavedFormationRejection =
  | "INVALID_NAME"
  | "EMPTY_FORMATION"
  | "LIMIT_REACHED"
  /** 別のタブが先に削除した保存データを指している。 */
  | "NOT_FOUND";

export type SavedFormationChangeResult =
  | { readonly ok: true; readonly presets: readonly SavedFormation[] }
  | { readonly ok: false; readonly reason: SavedFormationRejection };

export interface SavedFormationChangeContext {
  /** ISO 8601（UTC）。 */
  readonly now: string;
  /**
   * `added`のときだけ呼ぶ。IDを作れない環境でも上書き・名前変更・削除を止めないため、
   * 値ではなく生成器で受け取る。
   */
  readonly newId: () => string;
}

/** 現在の陣営の枠とメモリーから保存する中身を作る。どちらの陣営の枠からでも同じ形になる。 */
export function savedFormationContentOf(
  slots: readonly FormationSlotInput[],
  memoryDefinitionIds: readonly (string | undefined)[],
): SavedFormationContent {
  return {
    slots: POSITIONS.map(({ row, column }) => {
      const unitDefinitionId = slots.find(
        (slot) => slot.row === row && slot.column === column,
      )?.unitDefinitionId;
      return unitDefinitionId === undefined ? { row, column } : { row, column, unitDefinitionId };
    }),
    memoryDefinitionIds: Array.from(
      { length: MEMORY_SLOT_COUNT },
      (_, index) => memoryDefinitionIds[index] ?? null,
    ),
  };
}

export function isEmptySavedFormationContent(content: SavedFormationContent): boolean {
  return (
    content.slots.every((slot) => slot.unitDefinitionId === undefined) &&
    content.memoryDefinitionIds.every((id) => id === null)
  );
}

/** 前後の空白を除いた名前。1〜40文字に収まらなければ`undefined`。 */
export function normalizeSavedFormationName(name: string): string | undefined {
  const trimmed = name.trim();
  // サロゲートペアを1文字と数える（入力欄の見た目の文字数に合わせる）。
  const length = Array.from(trimmed).length;
  return length >= 1 && length <= MAX_SAVED_FORMATION_NAME_LENGTH ? trimmed : undefined;
}

export function toStoredSavedFormations(presets: readonly SavedFormation[]): unknown {
  return {
    schemaVersion: SAVED_FORMATIONS_SCHEMA_VERSION,
    presets: presets.map((preset) => ({
      id: preset.id,
      name: preset.name,
      createdAt: preset.createdAt,
      updatedAt: preset.updatedAt,
      ...contentFields(preset),
    })),
  };
}

const EMPTY_STATE: SavedFormationsState = { kind: "ready", presets: [] };

export function parseStoredSavedFormations(value: unknown): SavedFormationsState {
  if (!isRecord(value)) {
    return EMPTY_STATE;
  }
  const version = value["schemaVersion"];
  if (typeof version !== "number") {
    return EMPTY_STATE;
  }
  if (version > SAVED_FORMATIONS_SCHEMA_VERSION) {
    return { kind: "unreadable" };
  }
  // 版1が最初の版なので、これより古い版は存在しない。版を上げるときは、ここへ
  // 旧版からの移行を足す。
  const entries = value["presets"];
  if (version !== SAVED_FORMATIONS_SCHEMA_VERSION || !Array.isArray(entries)) {
    return EMPTY_STATE;
  }
  const presets: SavedFormation[] = [];
  for (const entry of entries) {
    const preset = presetOf(entry);
    // idで1件を指す操作が曖昧にならないよう、重なったidは先の1件だけを残す。
    if (preset !== undefined && !presets.some((candidate) => candidate.id === preset.id)) {
      presets.push(preset);
    }
  }
  return { kind: "ready", presets };
}

/**
 * 書き手（`Date.prototype.toISOString()`）が出すUTCの形式だけを受け付ける。`Date.parse`が
 * 通るだけの値（`12/01/2026`など）は解釈がブラウザ・タイムゾーンで変わり、並び順を狂わせる。
 * 往復して同じ文字列に戻ることで、形式と実在する日時の両方を確かめる。
 */
function timestampOf(value: unknown): string | undefined {
  const text = stringOf(value);
  if (text === undefined) {
    return undefined;
  }
  const time = Date.parse(text);
  return !Number.isNaN(time) && new Date(time).toISOString() === text ? text : undefined;
}

function presetOf(value: unknown): SavedFormation | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const id = stringOf(value["id"]);
  const name = stringOf(value["name"]);
  const createdAt = timestampOf(value["createdAt"]);
  const updatedAt = timestampOf(value["updatedAt"]);
  const slots = slotsOf(value["slots"]);
  const memoryDefinitionIds = memoryIdsOf(value["memoryDefinitionIds"]);
  if (
    id === undefined ||
    id === "" ||
    name === undefined ||
    normalizeSavedFormationName(name) !== name ||
    createdAt === undefined ||
    updatedAt === undefined ||
    slots === undefined ||
    memoryDefinitionIds === undefined
  ) {
    return undefined;
  }
  return { id, name, createdAt, updatedAt, slots, memoryDefinitionIds };
}

/**
 * `persistence.ts`の`slotsOf`と規約を揃える: 枠数は固定で長さも契約とし、各位置が
 * ちょうど1回ずつ現れることを求める。短い配列を空枠で補って受理しない。
 */
function slotsOf(value: unknown): readonly SavedFormationSlot[] | undefined {
  if (!Array.isArray(value) || value.length !== POSITIONS.length) {
    return undefined;
  }
  const byPosition = new Map<string, string | undefined>();
  for (const entry of value) {
    if (!isRecord(entry)) {
      return undefined;
    }
    const position = POSITIONS.find(
      ({ row, column }) => entry["row"] === row && entry["column"] === column,
    );
    const rawId = entry["unitDefinitionId"];
    const unitDefinitionId = rawId === undefined ? undefined : stringOf(rawId);
    if (
      position === undefined ||
      byPosition.has(positionKey(position)) ||
      (rawId !== undefined && unitDefinitionId === undefined)
    ) {
      return undefined;
    }
    byPosition.set(positionKey(position), unitDefinitionId);
  }
  return POSITIONS.map(({ row, column }) => {
    const unitDefinitionId = byPosition.get(positionKey({ row, column }));
    return unitDefinitionId === undefined ? { row, column } : { row, column, unitDefinitionId };
  });
}

function positionKey(position: { readonly row: UiRow; readonly column: UiColumn }): string {
  return `${position.row}:${String(position.column)}`;
}

/** `persistence.ts`の`memoryIdsOf`と規約を揃える: 長さも契約、空枠は`null`。 */
function memoryIdsOf(value: unknown): readonly (string | null)[] | undefined {
  if (!Array.isArray(value) || value.length !== MEMORY_SLOT_COUNT) {
    return undefined;
  }
  const ids: (string | null)[] = [];
  for (const id of value) {
    if (id === null) {
      ids.push(null);
      continue;
    }
    const text = stringOf(id);
    if (text === undefined) {
      return undefined;
    }
    ids.push(text);
  }
  return ids;
}

/** 1件ぶんの変更を一覧へ当てる。拒否するときは一覧を変えずに理由を返す。 */
export function applySavedFormationChange(
  presets: readonly SavedFormation[],
  change: SavedFormationChange,
  context: SavedFormationChangeContext,
): SavedFormationChangeResult {
  switch (change.type) {
    case "added": {
      const name = normalizeSavedFormationName(change.name);
      if (name === undefined) {
        return { ok: false, reason: "INVALID_NAME" };
      }
      if (isEmptySavedFormationContent(change.content)) {
        return { ok: false, reason: "EMPTY_FORMATION" };
      }
      if (presets.length >= MAX_SAVED_FORMATIONS) {
        return { ok: false, reason: "LIMIT_REACHED" };
      }
      return {
        ok: true,
        presets: [
          {
            id: context.newId(),
            name,
            createdAt: context.now,
            updatedAt: context.now,
            ...contentFields(change.content),
          },
          ...presets,
        ],
      };
    }
    case "overwritten": {
      if (isEmptySavedFormationContent(change.content)) {
        return { ok: false, reason: "EMPTY_FORMATION" };
      }
      return replaced(presets, change.id, (preset) => ({
        ...preset,
        ...contentFields(change.content),
        updatedAt: context.now,
      }));
    }
    case "renamed": {
      const name = normalizeSavedFormationName(change.name);
      if (name === undefined) {
        return { ok: false, reason: "INVALID_NAME" };
      }
      return replaced(presets, change.id, (preset) => ({ ...preset, name }));
    }
    case "deleted": {
      if (!presets.some((preset) => preset.id === change.id)) {
        return { ok: false, reason: "NOT_FOUND" };
      }
      return { ok: true, presets: presets.filter((preset) => preset.id !== change.id) };
    }
  }
}

/**
 * 保存形式の項目だけを取り出す。`slots`は型の上で`FormationSlotInput[]`も受け取れるため、
 * そのまま書くと`slotKey`・`side`・`enhancement`が保存データへ混入する。
 */
function contentFields(content: SavedFormationContent): SavedFormationContent {
  return {
    slots: content.slots.map(({ row, column, unitDefinitionId }) =>
      unitDefinitionId === undefined ? { row, column } : { row, column, unitDefinitionId },
    ),
    memoryDefinitionIds: content.memoryDefinitionIds.map((id) => id ?? null),
  };
}

function replaced(
  presets: readonly SavedFormation[],
  id: string,
  update: (preset: SavedFormation) => SavedFormation,
): SavedFormationChangeResult {
  if (!presets.some((preset) => preset.id === id)) {
    return { ok: false, reason: "NOT_FOUND" };
  }
  return {
    ok: true,
    presets: presets.map((preset) => (preset.id === id ? update(preset) : preset)),
  };
}

/** 一覧の表示順: 更新日時の新しい順。同時刻は保存データ上の順を保つ。 */
export function sortSavedFormationsByUpdatedAt(
  presets: readonly SavedFormation[],
): readonly SavedFormation[] {
  return [...presets].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}
