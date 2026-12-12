import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Button } from "../../components/Button.js";
import { DefinitionImage } from "../../components/DefinitionImage.js";
import { Dialog } from "../../components/Dialog.js";
import type { FormationSlotInput, Side } from "../../entities/battle-draft.js";
import type { BattleSimulationCatalogResponse } from "../../shared/api/api-contract.js";
import {
  MAX_SAVED_FORMATIONS,
  MAX_SAVED_FORMATION_NAME_LENGTH,
  isEmptySavedFormationContent,
  normalizeSavedFormationName,
  savedFormationContentOf,
} from "./saved-formation-codec.js";
import type { SavedFormation } from "./saved-formation-codec.js";
import { useSavedFormations } from "./use-saved-formations.js";
import type { SavedFormationCommitResult, SavedFormationsStore } from "./use-saved-formations.js";
import styles from "./SavedFormationsDialog.module.css";

export interface SavedFormationsDialogProps {
  /** 開いた陣営。保存元と読み込み先を兼ねる。 */
  readonly side: Side;
  /** 開いた陣営の現在のユニット6枠とメモリー6枠。保存・上書きに使う。 */
  readonly slots: readonly FormationSlotInput[];
  readonly memoryDefinitionIds: readonly (string | undefined)[];
  readonly catalog: BattleSimulationCatalogResponse;
  readonly imageMap?: Readonly<Record<string, string>>;
  readonly disabled: boolean;
  /** 読み込む保存データ1件。陣営への当て方はモードが決める。 */
  readonly onLoad: (preset: SavedFormation) => void;
  readonly onClose: () => void;
  /** テストで一覧の読み書きを差し替える。省略時はタブで共有するstore。 */
  readonly store?: SavedFormationsStore;
}

const UNREADABLE_MESSAGE = "新しい版で保存されたため、このページでは読めません";

type Failure = Extract<SavedFormationCommitResult, { ok: false }>["reason"];

const FAILURE_MESSAGES: Readonly<Record<Failure, string>> = {
  INVALID_NAME: `名前は1〜${String(MAX_SAVED_FORMATION_NAME_LENGTH)}文字にしてください`,
  EMPTY_FORMATION: "ユニットかメモリーを1つ以上置くと保存できます",
  LIMIT_REACHED: `保存できるのは${String(MAX_SAVED_FORMATIONS)}件までです`,
  NOT_FOUND: "この編成は別のタブで削除されました",
  UNREADABLE: UNREADABLE_MESSAGE,
  WRITE_FAILED: "保存できませんでした",
};

type Feedback =
  | { readonly kind: "success"; readonly message: string }
  | { readonly kind: "error"; readonly message: string };

/** 行の中で開いている操作。上書き・削除は確認を挟み、名前の変更はその行の中で編集する。 */
type RowMode =
  | { readonly kind: "overwrite"; readonly id: string }
  | { readonly kind: "delete"; readonly id: string }
  | { readonly kind: "rename"; readonly id: string; readonly name: string };

function nameProblem(name: string): string | undefined {
  if (name.trim().length === 0) {
    return "名前を入力してください";
  }
  return normalizeSavedFormationName(name) === undefined
    ? `名前は${String(MAX_SAVED_FORMATION_NAME_LENGTH)}文字以内にしてください`
    : undefined;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** 端末のタイムゾーンで「2026/12/10 18:30」の形にする。 */
function formatUpdatedAt(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getFullYear())}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/**
 * 01_UI要求・画面設計.md §5.11 のダイアログ。storageには`useSavedFormations`を通してだけ
 * 触れ、reducerを知らない（UI-CMP-050）。読み込みは`onLoad`で親へ渡す。
 */
export function SavedFormationsDialog({
  side,
  slots,
  memoryDefinitionIds,
  catalog,
  imageMap,
  disabled,
  onLoad,
  onClose,
  store,
}: SavedFormationsDialogProps) {
  const titleId = useId();
  const reasonId = useId();
  const listHeadingId = useId();
  const saved = useSavedFormations(store);
  const [name, setName] = useState("");
  const [rowMode, setRowMode] = useState<RowMode | undefined>(undefined);
  const [feedback, setFeedback] = useState<Feedback | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);

  const content = useMemo(
    () => savedFormationContentOf(slots, memoryDefinitionIds),
    [slots, memoryDefinitionIds],
  );
  const emptySide = isEmptySavedFormationContent(content);
  const view = saved.view;
  const presets = view.kind === "ready" ? view.presets : [];
  const writable = view.kind === "ready" && !disabled && !busy;

  const saveReason =
    view.kind === "unreadable"
      ? UNREADABLE_MESSAGE
      : emptySide
        ? FAILURE_MESSAGES.EMPTY_FORMATION
        : presets.length >= MAX_SAVED_FORMATIONS
          ? `${FAILURE_MESSAGES.LIMIT_REACHED}。不要な編成を削除するか、上書きしてください`
          : nameProblem(name);
  const canSave = writable && saveReason === undefined;

  async function run(
    action: () => Promise<SavedFormationCommitResult>,
    successMessage: string,
  ): Promise<boolean> {
    setBusy(true);
    setFeedback(undefined);
    try {
      const result = await action();
      setFeedback(
        result.ok
          ? { kind: "success", message: successMessage }
          : { kind: "error", message: FAILURE_MESSAGES[result.reason] },
      );
      return result.ok;
    } finally {
      setBusy(false);
    }
  }

  function handleSave(event: FormEvent) {
    event.preventDefault();
    const normalized = normalizeSavedFormationName(name);
    if (!canSave || normalized === undefined) {
      return;
    }
    void run(() => saved.save(normalized, content), `「${normalized}」を保存しました`).then(
      (ok) => {
        if (ok) {
          setName("");
        }
      },
    );
  }

  function finishRow(action: () => Promise<SavedFormationCommitResult>, message: string) {
    // 確定したボタンは行の表示切り替えで消え、行のボタンは書き込み中は無効になるため、
    // 常に操作できる名前入力へフォーカスを移す。
    nameInputRef.current?.focus();
    setRowMode(undefined);
    void run(action, message);
  }

  const sideLabel = side === "ally" ? "味方" : "敵";

  return (
    <Dialog titleId={titleId} title={`${sideLabel}の編成を保存・呼び出し`} onClose={onClose}>
      <form className={styles["saveForm"]} onSubmit={handleSave}>
        <input
          ref={nameInputRef}
          type="text"
          className={styles["nameInput"]}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
          placeholder={`いまの${sideLabel}の編成に名前を付けて保存`}
          aria-label="保存する名前"
          aria-describedby={saveReason !== undefined ? reasonId : undefined}
        />
        <Button type="submit" disabled={!canSave}>
          保存
        </Button>
        {saveReason !== undefined && view.kind !== "loading" ? (
          <p id={reasonId} className={styles["reason"]}>
            {saveReason}
          </p>
        ) : null}
      </form>

      {feedback?.kind === "error" ? (
        <p role="alert" className={styles["error"]}>
          {feedback.message}
        </p>
      ) : null}
      {/* 領域を隠すと出た時点の変化が読み上げられないため、領域は常に置く。 */}
      <div role="status">
        {feedback?.kind === "success" ? (
          <p className={styles["status"]}>{feedback.message}</p>
        ) : null}
      </div>

      {view.kind === "loading" ? <p className={styles["empty"]}>読込中…</p> : null}

      {view.kind === "ready" ? (
        <>
          <h3 id={listHeadingId} className={styles["listHeading"]}>
            保存した編成 {presets.length} / {MAX_SAVED_FORMATIONS}
          </h3>
          {presets.length === 0 ? (
            <p className={styles["empty"]}>保存した編成はまだありません。</p>
          ) : null}
          <ul className={styles["list"]} aria-label="保存した編成">
            {presets.map((preset) => (
              <PresetRow
                key={preset.id}
                preset={preset}
                catalog={catalog}
                {...(imageMap !== undefined ? { imageMap } : {})}
                mode={rowMode?.id === preset.id ? rowMode : undefined}
                loadDisabled={disabled || busy}
                writeDisabled={!writable}
                overwriteDisabled={!writable || emptySide}
                onLoad={() => {
                  onLoad(preset);
                }}
                onModeChange={setRowMode}
                onConfirmOverwrite={() => {
                  finishRow(
                    () => saved.overwrite(preset.id, content),
                    `「${preset.name}」を上書きしました`,
                  );
                }}
                onConfirmDelete={() => {
                  finishRow(() => saved.remove(preset.id), `「${preset.name}」を削除しました`);
                }}
                onConfirmRename={(nextName) => {
                  finishRow(
                    () => saved.rename(preset.id, nextName),
                    `名前を「${nextName.trim()}」に変更しました`,
                  );
                }}
              />
            ))}
          </ul>
        </>
      ) : null}
    </Dialog>
  );
}

interface PresetRowProps {
  readonly preset: SavedFormation;
  readonly catalog: BattleSimulationCatalogResponse;
  readonly imageMap?: Readonly<Record<string, string>>;
  readonly mode: RowMode | undefined;
  readonly loadDisabled: boolean;
  readonly writeDisabled: boolean;
  readonly overwriteDisabled: boolean;
  readonly onLoad: () => void;
  readonly onModeChange: (mode: RowMode | undefined) => void;
  readonly onConfirmOverwrite: () => void;
  readonly onConfirmDelete: () => void;
  readonly onConfirmRename: (name: string) => void;
}

function PresetRow({
  preset,
  catalog,
  imageMap,
  mode,
  loadDisabled,
  writeDisabled,
  overwriteDisabled,
  onLoad,
  onModeChange,
  onConfirmOverwrite,
  onConfirmDelete,
  onConfirmRename,
}: PresetRowProps) {
  const nameId = useId();
  const confirmCancelRef = useRef<HTMLButtonElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const triggerRefs = useRef<Partial<Record<RowMode["kind"], HTMLButtonElement | null>>>({});
  // 取り消しで閉じた操作。閉じた後の描画で、その操作を開いたボタンへフォーカスを戻す。
  const cancelledKind = useRef<RowMode["kind"] | undefined>(undefined);
  const modeKind = mode?.kind;

  // 行内の確認・名前入力は、開いたボタンと入れ替わって描画される。フォーカスを移さないと
  // 消えたボタンと一緒にダイアログの外（body）へ落ちる。
  useEffect(() => {
    if (modeKind === "overwrite" || modeKind === "delete") {
      confirmCancelRef.current?.focus();
    } else if (modeKind === "rename") {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    } else if (cancelledKind.current !== undefined) {
      triggerRefs.current[cancelledKind.current]?.focus();
      cancelledKind.current = undefined;
    }
  }, [modeKind]);

  const cancel = () => {
    cancelledKind.current = modeKind;
    onModeChange(undefined);
  };
  const renameProblem = mode?.kind === "rename" ? nameProblem(mode.name) : undefined;

  return (
    <li className={styles["row"]} aria-labelledby={nameId}>
      <div className={styles["rowHeader"]}>
        {mode?.kind === "rename" ? (
          <form
            className={styles["renameForm"]}
            onSubmit={(event) => {
              event.preventDefault();
              if (renameProblem === undefined && !writeDisabled) {
                onConfirmRename(mode.name);
              }
            }}
          >
            <input
              ref={renameInputRef}
              type="text"
              className={styles["nameInput"]}
              value={mode.name}
              onChange={(event) => {
                onModeChange({ ...mode, name: event.target.value });
              }}
              aria-label="新しい名前"
            />
            <Button
              type="submit"
              variant="secondary"
              disabled={writeDisabled || renameProblem !== undefined}
            >
              変更する
            </Button>
            <Button variant="ghost" onClick={cancel}>
              キャンセル
            </Button>
            {renameProblem !== undefined ? (
              <p className={styles["reason"]}>{renameProblem}</p>
            ) : null}
          </form>
        ) : null}
        <p id={nameId} className={styles["rowName"]} hidden={mode?.kind === "rename"}>
          {preset.name}
        </p>
        <time className={styles["updatedAt"]} dateTime={preset.updatedAt}>
          {formatUpdatedAt(preset.updatedAt)}
        </time>
      </div>

      <div className={styles["thumbnails"]}>
        <div className={styles["unitGrid"]} role="group" aria-label="ユニット配置">
          {preset.slots.map((slot) => (
            <Thumbnail
              key={`${slot.row}:${String(slot.column)}`}
              kind="unit"
              definitionId={slot.unitDefinitionId}
              catalog={catalog}
              {...(imageMap !== undefined ? { imageMap } : {})}
            />
          ))}
        </div>
        <div className={styles["memoryGrid"]} role="group" aria-label="メモリー">
          {preset.memoryDefinitionIds.map((memoryDefinitionId, index) => (
            <Thumbnail
              key={index}
              kind="memory"
              definitionId={memoryDefinitionId ?? undefined}
              catalog={catalog}
              {...(imageMap !== undefined ? { imageMap } : {})}
            />
          ))}
        </div>
      </div>

      {mode?.kind === "overwrite" || mode?.kind === "delete" ? (
        <div className={styles["confirm"]}>
          <p className={styles["confirmText"]}>
            {mode.kind === "overwrite"
              ? `「${preset.name}」を今の編成で上書きしますか？`
              : `「${preset.name}」を削除しますか？`}
          </p>
          <Button
            variant={mode.kind === "delete" ? "secondary" : "primary"}
            disabled={mode.kind === "overwrite" ? overwriteDisabled : writeDisabled}
            onClick={mode.kind === "overwrite" ? onConfirmOverwrite : onConfirmDelete}
          >
            {mode.kind === "overwrite" ? "上書きする" : "削除する"}
          </Button>
          <Button ref={confirmCancelRef} variant="ghost" onClick={cancel}>
            キャンセル
          </Button>
        </div>
      ) : (
        <div className={styles["actions"]}>
          <Button variant="primary" disabled={loadDisabled} onClick={onLoad}>
            呼び出し
          </Button>
          <Button
            ref={(element) => {
              triggerRefs.current.overwrite = element;
            }}
            variant="secondary"
            disabled={overwriteDisabled}
            onClick={() => {
              onModeChange({ kind: "overwrite", id: preset.id });
            }}
          >
            上書き
          </Button>
          <Button
            ref={(element) => {
              triggerRefs.current.rename = element;
            }}
            variant="ghost"
            disabled={writeDisabled}
            onClick={() => {
              onModeChange({ kind: "rename", id: preset.id, name: preset.name });
            }}
          >
            名前を変更
          </Button>
          <Button
            ref={(element) => {
              triggerRefs.current.delete = element;
            }}
            variant="ghost"
            disabled={writeDisabled}
            onClick={() => {
              onModeChange({ kind: "delete", id: preset.id });
            }}
          >
            削除
          </Button>
        </div>
      )}
    </li>
  );
}

interface ThumbnailProps {
  readonly kind: "unit" | "memory";
  readonly definitionId: string | undefined;
  readonly catalog: BattleSimulationCatalogResponse;
  readonly imageMap?: Readonly<Record<string, string>>;
}

function Thumbnail({ kind, definitionId, catalog, imageMap }: ThumbnailProps) {
  const className = `${styles["thumbnail"] ?? ""} ${styles[kind] ?? ""}`;
  if (definitionId === undefined) {
    return (
      <div role="img" aria-label="空き" className={`${className} ${styles["vacant"] ?? ""}`} />
    );
  }
  const displayName =
    kind === "unit"
      ? catalog.units.find((unit) => unit.unitDefinitionId === definitionId)?.displayName
      : catalog.memories.find((memory) => memory.memoryDefinitionId === definitionId)?.displayName;
  if (displayName === undefined) {
    const label = kind === "unit" ? "Catalogに無いユニット" : "Catalogに無いメモリー";
    return (
      <div
        role="img"
        aria-label={label}
        title={definitionId}
        className={`${className} ${styles["missing"] ?? ""}`}
      >
        <span aria-hidden="true">{label}</span>
      </div>
    );
  }
  return (
    <div className={className}>
      <DefinitionImage
        definitionId={definitionId}
        displayName={displayName}
        kind={kind}
        {...(imageMap !== undefined ? { imageMap } : {})}
      />
    </div>
  );
}
