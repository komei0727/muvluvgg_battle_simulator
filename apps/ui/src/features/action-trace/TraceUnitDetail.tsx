import { useEffect, useRef, type PointerEventHandler } from "react";
import type {
  TraceChargeStatus,
  TraceChipKind,
  TraceEffectRowView,
  TraceStatContributionView,
  TraceStatField,
  TraceStatView,
  TraceUnitDetailView,
} from "./trace-board-view.js";
import styles from "./TraceUnitDetail.module.css";

// 01_UI要求・画面設計.md §8.10「ユニットの詳細」/ 04_コンポーネント・状態管理設計.md §3
// 「TraceUnitDetail」。値は`projectTraceUnitDetail`が作り終えたものを読むだけで、部品が
// 持つのは数値の書式（桁区切り・パーセント・符号）だけである。位置は陣営から決まるclassで
// 反対陣営の半分へ重ね、座標を計算しない（CSPの`style-src 'self'`）。

export interface TraceUnitDetailProps {
  readonly id: string;
  readonly detail: TraceUnitDetailView;
  /** 時点の表記（例: T3・行動5の後）。 */
  readonly timeLabel?: string;
  readonly pinned: boolean;
  readonly onClose: () => void;
  readonly onPointerEnter: PointerEventHandler<HTMLElement>;
  readonly onPointerLeave: PointerEventHandler<HTMLElement>;
}

const SIDE_LABEL = { ALLY: "味方", ENEMY: "敵" } as const;
const ROW_LABEL = { FRONT: "前衛", REAR: "後衛" } as const;

const STAT_LABEL: Readonly<Record<TraceStatField, string>> = {
  attack: "攻撃力",
  defense: "防御力",
  criticalRate: "会心率",
  actionSpeed: "行動速度",
  affinityBonus: "属性ボーナス",
  criticalDamageBonus: "会心ダメージ",
  maximumHp: "最大HP",
};

const PERCENT_FIELDS: ReadonlySet<TraceStatField> = new Set([
  "criticalRate",
  "affinityBonus",
  "criticalDamageBonus",
]);

const KIND_LABEL: Readonly<Record<TraceChipKind, string>> = {
  BUFF: "バフ",
  DEBUFF: "デバフ",
  STATUS_ABNORMALITY: "状態異常",
  MARKER: "マーカー",
  CHARGE: "チャージ",
  OTHER: "効果",
};

const KIND_CLASS: Readonly<Record<TraceChipKind, string | undefined>> = {
  BUFF: styles.kindBuff,
  DEBUFF: styles.kindDebuff,
  STATUS_ABNORMALITY: styles.kindStatus,
  MARKER: styles.kindMarker,
  CHARGE: styles.kindCharge,
  OTHER: styles.kindOther,
};

const CHARGE_STATUS_LABEL: Readonly<Record<TraceChargeStatus, string>> = {
  CHARGING: "チャージ中",
  RELEASE_READY: "解放待ち",
  HELD_BY_FREEZE: "凍結で保持",
};

function classNames(...names: readonly (string | false | undefined)[]): string {
  return names.filter((name): name is string => typeof name === "string" && name !== "").join(" ");
}

function formatInteger(value: number): string {
  return Math.round(value).toLocaleString("ja-JP");
}

/** 戦闘中のステータスは小数を取り得るため、確認できる桁まで残す（浮動小数の誤差は落とす）。 */
const MAX_FRACTION_DIGITS = 4;

function formatValue(field: TraceStatField, value: number): string {
  if (PERCENT_FIELDS.has(field)) {
    return `${value.toLocaleString("ja-JP", {
      minimumFractionDigits: 1,
      maximumFractionDigits: MAX_FRACTION_DIGITS,
      useGrouping: false,
    })}%`;
  }
  return value.toLocaleString("ja-JP", { maximumFractionDigits: MAX_FRACTION_DIGITS });
}

function formatSigned(field: TraceStatField, value: number): string {
  // 表示する桁で0になる差（浮動小数の誤差）は増減なしとして扱う
  if (Math.abs(value) < 0.5 * 10 ** -MAX_FRACTION_DIGITS) {
    return "±0";
  }
  return `${value > 0 ? "+" : "−"}${formatValue(field, Math.abs(value))}`;
}

/** 表示名を【二つ名】と名前の2段に分ける。【】で始まらなければ1段。 */
function splitDisplayName(displayName: string): { readonly title?: string; readonly name: string } {
  const match = /^(【[^】]*】)(.+)$/.exec(displayName);
  return match?.[1] !== undefined && match[2] !== undefined
    ? { title: match[1], name: match[2] }
    : { name: displayName };
}

function contributionLabel(contribution: TraceStatContributionView): string {
  switch (contribution.kind) {
    case "EFFECT":
      return contribution.label;
    case "BREAK_ENHANCEMENT":
      return "ブレイク強化";
    case "OTHER":
      return contribution.reason !== undefined ? `その他（${contribution.reason}）` : "その他";
  }
}

function StatRows({ stat }: { readonly stat: TraceStatView }) {
  const label = STAT_LABEL[stat.field];
  const delta = stat.breakdownUnknown
    ? "不明"
    : stat.delta !== undefined
      ? formatSigned(stat.field, stat.delta)
      : "—";
  return (
    <>
      <tr aria-label={label} className={styles.statRow}>
        <th scope="row">{label}</th>
        <td>{stat.base !== undefined ? formatValue(stat.field, stat.base) : "—"}</td>
        <td
          className={classNames(
            stat.breakdownUnknown && styles.unknown,
            !stat.breakdownUnknown && (stat.delta ?? 0) > 0 && styles.increase,
            !stat.breakdownUnknown && (stat.delta ?? 0) < 0 && styles.decrease,
          )}
        >
          {delta}
        </td>
        <td className={styles.effective}>
          {stat.effective !== undefined ? formatValue(stat.field, stat.effective) : "—"}
        </td>
      </tr>
      {stat.contributions.map((contribution) => {
        const name = contributionLabel(contribution);
        const amount = formatSigned(stat.field, contribution.amount);
        return (
          <tr
            key={contribution.key}
            aria-label={`${name} ${amount}`}
            className={classNames(
              styles.contribution,
              contribution.kind === "BREAK_ENHANCEMENT" && styles.breakContribution,
            )}
          >
            <th scope="row" colSpan={2}>
              <span
                className={styles.contributionName}
                {...(contribution.kind === "EFFECT" && contribution.logicalName !== undefined
                  ? { title: contribution.logicalName }
                  : {})}
              >
                {name}
              </span>
            </th>
            <td className={contribution.amount > 0 ? styles.increase : styles.decrease} colSpan={2}>
              {amount}
            </td>
          </tr>
        );
      })}
    </>
  );
}

function EffectRow({ effect }: { readonly effect: TraceEffectRowView }) {
  return (
    <li
      className={classNames(
        styles.effect,
        KIND_CLASS[effect.kind],
        effect.ineffective && styles.ineffective,
      )}
    >
      <span className={styles.kind}>{KIND_LABEL[effect.kind]}</span>
      <span
        className={styles.effectName}
        {...(effect.logicalName !== undefined ? { title: effect.logicalName } : {})}
      >
        {effect.label}
      </span>
      {effect.source !== undefined ? (
        <span className={styles.meta}>付与元 {effect.source}</span>
      ) : null}
      {effect.remaining !== undefined ? (
        <span className={styles.meta}>
          {effect.kind === "MARKER" ? effect.remaining : `残り${effect.remaining}`}
        </span>
      ) : null}
      {effect.chargeStatus !== undefined ? (
        <span className={styles.meta}>{CHARGE_STATUS_LABEL[effect.chargeStatus]}</span>
      ) : null}
      {effect.ineffective ? <span className={styles.note}>次点</span> : null}
      {effect.nonStat ? <span className={styles.note}>ステータス以外の効果</span> : null}
    </li>
  );
}

export function TraceUnitDetail({
  id,
  detail,
  timeLabel,
  pinned,
  onClose,
  onPointerEnter,
  onPointerLeave,
}: TraceUnitDetailProps) {
  const { title, name } = splitDisplayName(detail.displayName);
  const position = `${SIDE_LABEL[detail.side]} ${ROW_LABEL[detail.row]}${(detail.column + 1).toString()}`;
  const unknown = detail.stats.some((stat) => stat.breakdownUnknown);
  const panel = useRef<HTMLDivElement>(null);
  // 反対陣営の半分は狭い画面では画面の外にあり得るため、固定したら見える所までだけ送る。
  // ホバーで開いただけではページを動かさない
  useEffect(() => {
    if (pinned) {
      panel.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [pinned, detail.battleUnitId]);
  return (
    <div
      ref={panel}
      id={id}
      role="dialog"
      aria-modal="false"
      aria-label={`${detail.displayName}の詳細`}
      className={classNames(
        styles.panel,
        detail.side === "ALLY" ? styles.overEnemy : styles.overAlly,
        detail.side === "ALLY" ? styles.ally : styles.enemy,
      )}
      data-trace-detail={detail.battleUnitId}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <header className={styles.header}>
        <div className={styles.names}>
          {title !== undefined ? <span className={styles.title}>{title}</span> : null}
          <span className={styles.name}>{name}</span>
        </div>
        <button type="button" className={styles.close} onClick={onClose}>
          閉じる
        </button>
        <div className={styles.facts}>
          <span>{position}</span>
          <span>{`HP ${formatInteger(detail.hp.current)} / ${formatInteger(detail.hp.maximum)}`}</span>
          {detail.shield > 0 ? <span>{`シールド ${formatInteger(detail.shield)}`}</span> : null}
          {timeLabel !== undefined ? <span className={styles.time}>{timeLabel}</span> : null}
          {detail.breakCount !== undefined ? (
            <span className={styles.breakBadge}>{`ブレイク ${detail.breakCount.toString()}`}</span>
          ) : null}
        </div>
      </header>
      {/* 固定中だけTabでスクロール領域へ入れる（04 §3「TraceUnitDetail」） */}
      <section className={styles.body} aria-label="詳細の内容" {...(pinned ? { tabIndex: 0 } : {})}>
        <table className={styles.stats} aria-label="ステータス">
          <thead>
            <tr>
              <th scope="col">項目</th>
              <th scope="col">基本</th>
              <th scope="col">増減</th>
              <th scope="col">実効</th>
            </tr>
          </thead>
          <tbody>
            {detail.stats.map((stat) => (
              <StatRows key={stat.field} stat={stat} />
            ))}
          </tbody>
        </table>
        {unknown ? (
          <p className={styles.notice}>
            内訳を求められない時点のため、「不明」の項目は増減と内訳を出していません。
          </p>
        ) : null}
        <h4 className={styles.effectsTitle}>{`効果（${detail.effects.length.toString()}）`}</h4>
        {detail.effects.length > 0 ? (
          <ul className={styles.effects} aria-label="効果">
            {detail.effects.map((effect) => (
              <EffectRow key={effect.key} effect={effect} />
            ))}
          </ul>
        ) : (
          <p className={styles.empty}>付いている効果はありません</p>
        )}
      </section>
    </div>
  );
}
