import type { ReactNode } from "react";
import styles from "./TraceFocus.module.css";

// 01_UI要求・画面設計.md §8.10「注目」/ 04_コンポーネント・状態管理設計.md `UI-CMP-058`。
// 注目カードの枠。効果とスキルは同時に注目せず、どちらか一方を切り替えて中身を描く。

export type TraceFocusMode = "EFFECT" | "SKILL";

export interface TraceFocusProps {
  readonly mode: TraceFocusMode;
  readonly onModeChange: (mode: TraceFocusMode) => void;
  readonly children: ReactNode;
}

const MODES: readonly { readonly mode: TraceFocusMode; readonly label: string }[] = [
  { mode: "EFFECT", label: "効果" },
  { mode: "SKILL", label: "スキル" },
];

export function TraceFocus({ mode, onModeChange, children }: TraceFocusProps) {
  return (
    <section className={styles.card} aria-label="注目">
      <div className={styles.head}>
        <h3 className={styles.title}>注目</h3>
        <div className={styles.modes} role="group" aria-label="注目の種類">
          {MODES.map((option) => (
            <button
              key={option.mode}
              type="button"
              className={styles.mode}
              aria-pressed={mode === option.mode}
              onClick={() => {
                onModeChange(option.mode);
              }}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
      <div className={styles.body}>{children}</div>
    </section>
  );
}
