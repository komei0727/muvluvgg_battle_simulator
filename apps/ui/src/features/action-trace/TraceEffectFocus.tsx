import { useId } from "react";
import type {
  EffectFocusMarkKind,
  EffectFocusOptionGroup,
  EffectFocusView,
} from "./effect-focus-projector.js";
import type { TraceStepPosition } from "./trace-sequence-locator.js";
import styles from "./TraceEffectFocus.module.css";

// 01_UI要求・画面設計.md §8.10「注目」/ 04_コンポーネント・状態管理設計.md `UI-CMP-056`。
// 注目する効果を選ぶと、その効果の一生（付与→消費→終了）を行で並べ、行から時点へ移る。
// 投影もreducerも知らず、表示用の値と移動の口だけを受け取る。

export interface TraceEffectFocusProps {
  readonly options: readonly EffectFocusOptionGroup[];
  /** 注目中の効果定義ID。注目なしでは持たない。 */
  readonly selectedId?: string;
  readonly view?: EffectFocusView;
  readonly isCurrent: (position: TraceStepPosition) => boolean;
  readonly onSelect: (effectActionDefinitionId: string | undefined) => void;
  readonly onJump: (position: TraceStepPosition) => void;
}

const ROW_ICON: Readonly<Record<EffectFocusMarkKind, string>> = {
  APPLIED: "＋",
  CONSUMED: "●",
  ENDED: "×",
};

export function TraceEffectFocus({
  options,
  selectedId,
  view,
  isCurrent,
  onSelect,
  onJump,
}: TraceEffectFocusProps) {
  const selectId = useId();
  return (
    <section className={styles.card} aria-label="注目">
      <h3 className={styles.title}>注目</h3>
      <div className={styles.body}>
        {options.length === 0 ? (
          <p className={styles.hint}>効果の付与は記録されていません。</p>
        ) : (
          <>
            <label className={styles.field} htmlFor={selectId}>
              注目する効果
            </label>
            <select
              id={selectId}
              className={styles.select}
              value={selectedId ?? ""}
              onChange={(event) => {
                onSelect(event.target.value === "" ? undefined : event.target.value);
              }}
            >
              <option value="">注目なし</option>
              {options.map((group) => (
                <optgroup key={group.label} label={`付与元 ${group.label}`}>
                  {group.options.map((option) => (
                    <option key={option.id} value={option.id} title={option.id}>
                      {option.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            {view === undefined ? (
              <p className={styles.hint}>
                効果を選ぶと、付与・消費・終了の時点を一覧とタイムラインに出します。
              </p>
            ) : (
              <>
                <p className={styles.legend}>
                  <span>
                    <b aria-hidden="true">＋</b> 付与
                  </span>
                  <span>
                    <b aria-hidden="true">●</b> 消費
                  </span>
                  <span>
                    <b aria-hidden="true">×</b> 終了
                  </span>
                  <span>行を押すとその時点へ移動</span>
                </p>
                <div className={styles.scroll}>
                  {view.instances.map((instance, number) => (
                    <section
                      key={instance.effectInstanceId}
                      className={styles.instance}
                      aria-label={`${(number + 1).toString()}件目 ${instance.label}`}
                    >
                      <div className={styles.instanceHead}>
                        <span className={styles.instanceName} title={instance.logicalName}>
                          #{number + 1} {instance.label}
                        </span>
                        <span className={styles.outcome}>{instance.outcomeLabel}</span>
                      </div>
                      <p className={styles.instanceMeta}>
                        保持 {instance.holder} · 付与元 {instance.origin}
                      </p>
                      <ol className={styles.rows}>
                        {instance.rows.map((row) => {
                          const position = row.position;
                          const current = position !== undefined && isCurrent(position);
                          return (
                            <li key={`${row.kind}:${row.sequence.toString()}`}>
                              <button
                                type="button"
                                className={styles.row}
                                aria-label={`${row.when} ${row.text}`}
                                aria-current={current ? "step" : undefined}
                                aria-disabled={position === undefined ? true : undefined}
                                title={row.reason}
                                onClick={() => {
                                  if (position !== undefined) {
                                    onJump(position);
                                  }
                                }}
                              >
                                <span className={styles.icon} aria-hidden="true">
                                  {ROW_ICON[row.kind]}
                                </span>
                                <span className={styles.when} aria-hidden="true">
                                  {row.when}
                                </span>
                                <span aria-hidden="true">{row.text}</span>
                              </button>
                            </li>
                          );
                        })}
                      </ol>
                    </section>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
