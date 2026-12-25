import type { EffectFocusMarkKind } from "./effect-focus-projector.js";
import type { SkillFocusMarkKind } from "./skill-focus-projector.js";
import type { TraceFollow } from "./trace-cursor-reducer.js";
import styles from "./ActionTraceSection.module.css";

// 01_UI要求・画面設計.md §8.10「タイムライン」。ターンごとに区間の目盛りを並べ、陣営を色と
// 文言（accessible name）で分ける。処理単位の進み具合はSVGの属性で描く（CSPの
// `style-src 'self'`のためinline styleで幅を与えない）。

export interface TraceTimelineTick {
  readonly segmentIndex: number;
  readonly turnNumber: number;
  /**
   * 通算のターン番号だけでは足りないモードの表記。見出しは幅が狭いため`short`を出し、
   * `full`は見出しと目盛りのaccessible nameに使う。
   */
  readonly turnText?: { readonly full: string; readonly short: string };
  /** 行動者の陣営。システム区間では持たない。 */
  readonly side?: string;
  readonly system: boolean;
  readonly title: string;
  readonly short: string;
  readonly skill?: string;
  readonly containsDefeat: boolean;
  /** この区間で全滅した編成の番号。撃破の印に代えて「全滅」と示す。 */
  readonly wipedFormation?: number;
  /**
   * 注目中の効果がこの区間で付与・消費・終了したこと、または絞り込んだスキルがこの区間で
   * 発動したこと（§8.10「注目」）。
   */
  readonly focusMarks?: readonly TraceFocusMarkKind[];
}

export type TraceFocusMarkKind = EffectFocusMarkKind | SkillFocusMarkKind;

const FOCUS_MARK_GLYPH: Readonly<Record<TraceFocusMarkKind, string>> = {
  APPLIED: "＋",
  CONSUMED: "●",
  ENDED: "×",
  ACTIVATED: "◆",
};

const FOCUS_MARK_TEXT: Readonly<Record<TraceFocusMarkKind, string>> = {
  APPLIED: "付与",
  CONSUMED: "消費",
  ENDED: "終了",
  ACTIVATED: "発動",
};

export interface TraceTimelineProps {
  readonly ticks: readonly TraceTimelineTick[];
  readonly currentSegmentIndex: number;
  readonly follow: TraceFollow;
  /** 処理単位のときの現在の区間の進み具合（0〜1）。 */
  readonly progress?: number;
  readonly onJump: (segmentIndex: number) => void;
}

function sideClass(tick: TraceTimelineTick): string | undefined {
  if (tick.system) {
    return styles.tickSystem;
  }
  return tick.side === "ALLY"
    ? styles.tickAlly
    : tick.side === "ENEMY"
      ? styles.tickEnemy
      : undefined;
}

function isFollowed(tick: TraceTimelineTick, follow: TraceFollow): boolean {
  return follow === "all" || (!tick.system && tick.side === follow);
}

function groupByTurn(
  ticks: readonly TraceTimelineTick[],
): readonly { readonly turnNumber: number; readonly ticks: readonly TraceTimelineTick[] }[] {
  const groups: { turnNumber: number; ticks: TraceTimelineTick[] }[] = [];
  for (const tick of ticks) {
    const last = groups.at(-1);
    if (last?.turnNumber === tick.turnNumber) {
      last.ticks.push(tick);
    } else {
      groups.push({ turnNumber: tick.turnNumber, ticks: [tick] });
    }
  }
  return groups;
}

export function TraceTimeline({
  ticks,
  currentSegmentIndex,
  follow,
  progress,
  onJump,
}: TraceTimelineProps) {
  return (
    <nav className={styles.timeline} aria-label="タイムライン">
      {groupByTurn(ticks).map((group) => {
        const turnText = group.ticks[0]?.turnText;
        return (
          <div
            key={`${group.turnNumber.toString()}:${group.ticks[0]?.segmentIndex.toString() ?? ""}`}
            className={styles.timelineTurn}
            {...(turnText !== undefined ? { role: "group", "aria-label": turnText.full } : {})}
          >
            {turnText !== undefined ? (
              <span className={styles.timelineTurnLabel} title={turnText.full}>
                {turnText.short}
              </span>
            ) : (
              <span className={styles.timelineTurnLabel}>TURN {group.turnNumber}</span>
            )}
            <div className={styles.timelineTicks}>
              {group.ticks.map((tick) => {
                const state =
                  tick.segmentIndex < currentSegmentIndex
                    ? styles.tickDone
                    : tick.segmentIndex === currentSegmentIndex
                      ? styles.tickCurrent
                      : undefined;
                const current = tick.segmentIndex === currentSegmentIndex;
                const focusMarks = tick.focusMarks ?? [];
                const label = [
                  turnText?.full ?? `ターン${tick.turnNumber.toString()}`,
                  tick.title,
                  ...(tick.skill !== undefined ? [tick.skill] : []),
                  ...(tick.wipedFormation !== undefined
                    ? [`編成${tick.wipedFormation.toString()}が全滅`]
                    : tick.containsDefeat
                      ? ["撃破あり"]
                      : []),
                  ...(focusMarks.length > 0
                    ? [`注目: ${focusMarks.map((mark) => FOCUS_MARK_TEXT[mark]).join("・")}`]
                    : []),
                ].join(" ");
                return (
                  <button
                    key={tick.segmentIndex}
                    type="button"
                    className={[
                      styles.tick,
                      sideClass(tick),
                      state,
                      isFollowed(tick, follow) ? undefined : styles.dim,
                      focusMarks.length > 0 ? styles.tickFocused : undefined,
                    ]
                      .filter((name) => name !== undefined)
                      .join(" ")}
                    aria-label={label}
                    aria-current={current ? "step" : undefined}
                    title={label}
                    onClick={() => {
                      onJump(tick.segmentIndex);
                    }}
                  >
                    <span className={styles.tickLabel} aria-hidden="true">
                      {tick.short}
                    </span>
                    {focusMarks.length > 0 ? (
                      <span className={styles.focusMark} aria-hidden="true">
                        {focusMarks.map((mark) => FOCUS_MARK_GLYPH[mark]).join("")}
                      </span>
                    ) : null}
                    {tick.wipedFormation !== undefined || tick.containsDefeat ? (
                      <span className={styles.defeatMark} aria-hidden="true">
                        {tick.wipedFormation !== undefined ? "全滅" : "KO"}
                      </span>
                    ) : null}
                    {current && progress !== undefined ? (
                      <svg
                        className={styles.tickProgress}
                        viewBox="0 0 100 3"
                        preserveAspectRatio="none"
                        aria-hidden="true"
                      >
                        <rect width={Math.round(progress * 100)} height="3" />
                      </svg>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </nav>
  );
}
