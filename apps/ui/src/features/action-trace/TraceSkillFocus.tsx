import {
  isSkillFocusFiltered,
  type SkillFocusFilter,
  type SkillFocusOptions,
  type SkillFocusRow,
  type SkillFocusView,
} from "./skill-focus-projector.js";
import type { TraceStepPosition } from "./trace-sequence-locator.js";
import { interruptIndentOf } from "./trace-step-projector.js";
import styles from "./TraceFocus.module.css";

// 01_UI要求・画面設計.md §8.10「注目（スキル）」/ 04_コンポーネント・状態管理設計.md `UI-CMP-058`。
// ユニットとスキルをチェックボックスで複数選んで絞ったスキルの発動を開始順に並べ、行から発動開始の時点へ移る。
// 投影もreducerも知らず、表示用の値と移動の口だけを受け取る。カードの枠は`TraceFocus`が持つ。

export interface TraceSkillFocusProps {
  readonly options: SkillFocusOptions;
  readonly filter: SkillFocusFilter;
  readonly view: SkillFocusView;
  readonly isCurrent: (position: TraceStepPosition) => boolean;
  readonly onFilterChange: (filter: SkillFocusFilter) => void;
  /** ユニットとスキルの選択を一括で外し、「全員」「全部」へ戻す。 */
  readonly onReset: () => void;
  readonly onJump: (position: TraceStepPosition) => void;
}

function toggled(ids: readonly string[], id: string, checked: boolean): readonly string[] {
  return checked ? [...ids, id] : ids.filter((selected) => selected !== id);
}

function countLabel(selected: number, total: number, none: string): string {
  return selected === 0 ? none : `${selected.toString()}／${total.toString()}`;
}

function depthClass(depth: number): string | undefined {
  const indent = interruptIndentOf(depth);
  return indent > 0 ? styles[`depth${indent.toString()}`] : undefined;
}

function rowLabel(row: SkillFocusRow): string {
  return [
    row.when,
    row.label,
    ...(row.interruptDepth > 0 ? ["割り込み"] : []),
    ...(row.kindLabel !== undefined ? [row.kindLabel] : []),
    row.outcomeLabel,
  ].join(" ");
}

export function TraceSkillFocus({
  options,
  filter,
  view,
  isCurrent,
  onFilterChange,
  onReset,
  onJump,
}: TraceSkillFocusProps) {
  if (options.units.length === 0) {
    return <p className={styles.hint}>スキルの発動は記録されていません。</p>;
  }
  const filtered = isSkillFocusFiltered(filter);
  return (
    <>
      <div className={styles.filters}>
        <fieldset className={styles.checkGroup}>
          <legend className={styles.field}>
            ユニット（{countLabel(filter.actorUnitIds.length, options.units.length, "全員")}）
          </legend>
          <ul className={styles.checkList}>
            {options.units.map((unit) => (
              <li key={unit.id}>
                <label className={styles.check}>
                  <input
                    type="checkbox"
                    checked={filter.actorUnitIds.includes(unit.id)}
                    onChange={(event) => {
                      onFilterChange({
                        ...filter,
                        actorUnitIds: toggled(filter.actorUnitIds, unit.id, event.target.checked),
                      });
                    }}
                  />
                  {unit.label}
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
        <fieldset className={styles.checkGroup}>
          <legend className={styles.field}>
            スキル（{countLabel(filter.skillDefinitionIds.length, options.skills.length, "全部")}）
          </legend>
          <ul className={styles.checkList}>
            {options.skills.map((skill) => (
              <li key={skill.id}>
                <label className={styles.check} title={skill.logicalName}>
                  <input
                    type="checkbox"
                    checked={filter.skillDefinitionIds.includes(skill.id)}
                    onChange={(event) => {
                      onFilterChange({
                        ...filter,
                        skillDefinitionIds: toggled(
                          filter.skillDefinitionIds,
                          skill.id,
                          event.target.checked,
                        ),
                      });
                    }}
                  />
                  {skill.label}
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
        {/* disabledにすると押した直後にフォーカスがbodyへ落ち、行動トレースのキー操作が
            効かなくなるため、aria-disabledで押せないことを示してフォーカスは残す */}
        <button
          type="button"
          className={styles.reset}
          aria-disabled={filtered ? undefined : true}
          onClick={() => {
            if (filtered) {
              onReset();
            }
          }}
        >
          リセット
        </button>
      </div>
      <p className={styles.legend}>
        {filtered ? (
          <span>
            絞り込み中: タイムラインの <b aria-hidden="true">◆</b> が発動した区間
          </span>
        ) : (
          <span>全スキルの発動順（PSの割り込みを含む）。絞り込むとタイムラインに印が付きます</span>
        )}
        <span>行を押すとその時点へ移動</span>
      </p>
      {view.rows.length === 0 ? (
        <p className={styles.hint}>選択したユニット・スキルの発動はありません。</p>
      ) : (
        <div className={styles.scroll}>
          <ol className={styles.skillList} aria-label="スキルの発動">
            {view.rows.map((row) => {
              const position = row.position;
              const current = position !== undefined && isCurrent(position);
              return (
                <li key={row.key}>
                  <button
                    type="button"
                    className={`${styles.row} ${styles.skillRow}`}
                    aria-label={rowLabel(row)}
                    aria-current={current ? "step" : undefined}
                    aria-disabled={position === undefined ? true : undefined}
                    onClick={() => {
                      if (position !== undefined) {
                        onJump(position);
                      }
                    }}
                  >
                    <span className={styles.when} aria-hidden="true">
                      {row.when}
                    </span>
                    <span
                      className={[styles.skillName, depthClass(row.interruptDepth)]
                        .filter((name) => name !== undefined)
                        .join(" ")}
                      aria-hidden="true"
                    >
                      {row.interruptDepth > 0 ? <span className={styles.interrupt}>↳ </span> : null}
                      <span title={row.logicalName}>{row.label}</span>
                    </span>
                    <span className={styles.kind} aria-hidden="true">
                      {row.kindLabel ?? "-"}
                    </span>
                    <span
                      className={styles.skillOutcome}
                      data-outcome={row.outcome}
                      aria-hidden="true"
                    >
                      {row.outcomeLabel}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </>
  );
}
