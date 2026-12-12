import { useId } from "react";
import type {
  SkillFocusFilter,
  SkillFocusOptions,
  SkillFocusRow,
  SkillFocusView,
} from "./skill-focus-projector.js";
import type { TraceStepPosition } from "./trace-sequence-locator.js";
import { interruptIndentOf } from "./trace-step-projector.js";
import styles from "./TraceFocus.module.css";

// 01_UI要求・画面設計.md §8.10「注目（スキル）」/ 04_コンポーネント・状態管理設計.md `UI-CMP-058`。
// ユニットとスキルで絞ったスキルの発動を開始順に並べ、行から発動開始の時点へ移る。
// 投影もreducerも知らず、表示用の値と移動の口だけを受け取る。カードの枠は`TraceFocus`が持つ。

export interface TraceSkillFocusProps {
  readonly options: SkillFocusOptions;
  readonly filter: SkillFocusFilter;
  readonly view: SkillFocusView;
  readonly isCurrent: (position: TraceStepPosition) => boolean;
  readonly onFilterChange: (filter: SkillFocusFilter) => void;
  readonly onJump: (position: TraceStepPosition) => void;
}

const ALL = "";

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
  onJump,
}: TraceSkillFocusProps) {
  const unitSelectId = useId();
  const skillSelectId = useId();
  if (options.units.length === 0) {
    return <p className={styles.hint}>スキルの発動は記録されていません。</p>;
  }
  const filtered = filter.actorUnitId !== undefined || filter.skillDefinitionId !== undefined;
  return (
    <>
      <div className={styles.filters}>
        <div className={styles.filter}>
          <label className={styles.field} htmlFor={unitSelectId}>
            ユニット
          </label>
          <select
            id={unitSelectId}
            className={styles.select}
            value={filter.actorUnitId ?? ALL}
            onChange={(event) => {
              const actorUnitId = event.target.value === ALL ? undefined : event.target.value;
              onFilterChange({
                ...(actorUnitId !== undefined ? { actorUnitId } : {}),
                ...(filter.skillDefinitionId !== undefined
                  ? { skillDefinitionId: filter.skillDefinitionId }
                  : {}),
              });
            }}
          >
            <option value={ALL}>全員</option>
            {options.units.map((unit) => (
              <option key={unit.id} value={unit.id}>
                {unit.label}
              </option>
            ))}
          </select>
        </div>
        <div className={styles.filter}>
          <label className={styles.field} htmlFor={skillSelectId}>
            スキル
          </label>
          <select
            id={skillSelectId}
            className={styles.select}
            value={filter.skillDefinitionId ?? ALL}
            onChange={(event) => {
              const skillDefinitionId = event.target.value === ALL ? undefined : event.target.value;
              onFilterChange({
                ...(filter.actorUnitId !== undefined ? { actorUnitId: filter.actorUnitId } : {}),
                ...(skillDefinitionId !== undefined ? { skillDefinitionId } : {}),
              });
            }}
          >
            <option value={ALL}>全部</option>
            {options.skills.map((skill) => (
              <option key={skill.id} value={skill.id} title={skill.logicalName}>
                {skill.label}
              </option>
            ))}
          </select>
        </div>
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
