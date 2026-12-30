import type { EffectGrantLabelInput, EffectLabeler } from "../../lib/effect-display-label.js";
import { resolveDisplayName, type RosterIndex } from "../details/event-presentation.js";
import {
  EFFECT_TRACE_OUTCOME_LABELS,
  type EffectTraceInstance,
  type EffectTraceOutcome,
  type EffectTraceView,
} from "./effect-trace-projector.js";
import { sideLabelOf } from "./trace-segment-label.js";
import {
  focusWhenOf,
  type FocusSegment,
  type SequenceLocator,
  type TraceStepPosition,
  type TurnTextOf,
} from "./trace-sequence-locator.js";

// 01_UI要求・画面設計.md §8.10「注目」/ 04_コンポーネント・状態管理設計.md `UI-CMP-055`。
// 注目した効果の一生（付与→消費→終了）を、行動トレースの一覧の行とタイムラインの印へ写す。
// 一生の組み立てと終了の分類は効果の一生の投影（`projectEffectTrace`）に任せ、
// ここは位置・時点・文言を足すだけにする。
//
// 毒の統合（R-DOT-04）で新しい付与が採られると、同じインスタンスのまま定義・付与元が入れ替わる。
// 注目は効果定義で選ぶので、インスタンスを「定義が同じ期間」に分けて扱う。入れ替わった側の期間は
// 「統合で入れ替え」で終わり、採用された側の期間は「統合で採用」から始まる。

export type EffectFocusMarkKind = "APPLIED" | "CONSUMED" | "ENDED";

const MARK_ORDER: readonly EffectFocusMarkKind[] = ["APPLIED", "CONSUMED", "ENDED"];

export interface EffectFocusRow {
  readonly kind: EffectFocusMarkKind;
  readonly sequence: number;
  /** 「T2・行動3」「T2・システム」。位置が引けなければイベントのターンだけ。 */
  readonly when: string;
  /** 移動先。ログにイベントが1件も無い場合だけ持たない。 */
  readonly position?: TraceStepPosition;
  readonly text: string;
  /** 終了の行の`EffectExpired.reason`／`EffectRemoved.reason`。ツールチップに出す。 */
  readonly reason?: string;
}

export interface EffectFocusInstance {
  /**
   * 一覧の行の識別子（インスタンスID＋期間の開始`sequence`）。毒の統合で同じインスタンスの期間が
   * 複数並ぶため、インスタンスIDだけでは一意にならない。
   */
  readonly key: string;
  readonly effectInstanceId: string;
  /** インスタンスの表示名（付与時点の量）。解決器が無ければ論理名。 */
  readonly label: string;
  readonly logicalName: string;
  readonly holder: string;
  readonly origin: string;
  /** 統合で別の定義へ入れ替わって終わった期間は`MERGED_AWAY`。 */
  readonly outcome: EffectTraceOutcome | "MERGED_AWAY";
  readonly outcomeLabel: string;
  readonly rows: readonly EffectFocusRow[];
}

export interface EffectFocusView {
  readonly instances: readonly EffectFocusInstance[];
  /** 区間の位置 → その区間で起きたこと（付与・消費・終了の順、重複なし）。 */
  readonly marksBySegment: ReadonlyMap<number, readonly EffectFocusMarkKind[]>;
}

export interface EffectFocusOptionGroup {
  /** 付与元のキャラの表示名、「メモリー（陣営）」、または「複数の付与元」。 */
  readonly label: string;
  readonly options: readonly { readonly id: string; readonly label: string }[];
}

export interface EffectFocusInput {
  readonly trace: EffectTraceView;
  readonly effectActionDefinitionId: string;
  readonly locate: SequenceLocator;
  readonly segments: readonly FocusSegment[];
  readonly roster: RosterIndex;
  readonly labeler?: EffectLabeler;
  /** ターンの表記。省略時は「T2」の形で出す。 */
  readonly turnTextOf?: TurnTextOf;
}

const MULTIPLE_ORIGINS = "複数の付与元";
const MERGED_AWAY_LABEL = "統合で入れ替え";

/** インスタンスのうち、同じ定義・付与元だった期間。 */
interface DefinitionPeriod {
  readonly instance: EffectTraceInstance;
  readonly grant: EffectGrantLabelInput;
  readonly startSequence: number;
  readonly startTurnNumber: number;
  /** 統合で採用されて始まった期間。 */
  readonly startedByMerge: boolean;
  /** 統合で入れ替わって終わった期間の、その統合。 */
  readonly replacedAt?: {
    readonly sequence: number;
    readonly turnNumber: number;
    readonly reason?: string;
  };
}

function periodsOf(instance: EffectTraceInstance): readonly DefinitionPeriod[] {
  const first: EffectGrantLabelInput = {
    effectActionDefinitionId: instance.effectActionDefinitionId,
    ...(instance.originUnitId !== undefined ? { originUnitId: instance.originUnitId } : {}),
    ...(instance.originSide !== undefined ? { originSide: instance.originSide } : {}),
    ...(instance.skillUseId !== undefined ? { skillUseId: instance.skillUseId } : {}),
    ...(instance.magnitude !== undefined ? { magnitude: instance.magnitude } : {}),
  };
  const starts = [
    {
      grant: first,
      sequence: instance.appliedSequence,
      turnNumber: instance.appliedTurnNumber,
      merge: false,
    },
    ...(instance.adoptions ?? []).map((adoption) => ({
      grant: adoption.grant,
      sequence: adoption.sequence,
      turnNumber: adoption.turnNumber,
      merge: true,
      ...(adoption.reason !== undefined ? { reason: adoption.reason } : {}),
    })),
  ];
  return starts.map((start, position) => {
    const next = starts[position + 1];
    return {
      instance,
      grant: start.grant,
      startSequence: start.sequence,
      startTurnNumber: start.turnNumber,
      startedByMerge: start.merge,
      ...(next !== undefined
        ? {
            replacedAt: {
              sequence: next.sequence,
              turnNumber: next.turnNumber,
              ...("reason" in next && next.reason !== undefined ? { reason: next.reason } : {}),
            },
          }
        : {}),
    };
  });
}

function originOf(roster: RosterIndex, grant: EffectGrantLabelInput): string {
  if (grant.originUnitId !== undefined) {
    return resolveDisplayName(roster, grant.originUnitId);
  }
  return `メモリー（${sideLabelOf(grant.originSide)}）`;
}

function allPeriods(trace: EffectTraceView): readonly DefinitionPeriod[] {
  return trace.instances.flatMap(periodsOf).sort((a, b) => a.startSequence - b.startSequence);
}

export function projectEffectFocusOptions(
  trace: EffectTraceView,
  roster: RosterIndex,
  labeler?: EffectLabeler,
): readonly EffectFocusOptionGroup[] {
  const groups = new Map<string, { id: string; label: string }[]>();
  const periods = allPeriods(trace);
  // 期間の始まりの順に見るので、まとまりの並びは各まとまりの最初の付与の順になる
  const definitionIds = [
    ...new Set(periods.map((period) => period.grant.effectActionDefinitionId)),
  ];
  for (const definitionId of definitionIds) {
    const grants = periods
      .filter((period) => period.grant.effectActionDefinitionId === definitionId)
      .map((period) => period.grant);
    const origins = new Set(grants.map((grant) => originOf(roster, grant)));
    const groupLabel = origins.size === 1 ? [...origins][0]! : MULTIPLE_ORIGINS;
    const option = {
      id: definitionId,
      label: labeler?.definitionLabel(definitionId, grants) ?? definitionId,
    };
    const group = groups.get(groupLabel);
    if (group === undefined) {
      groups.set(groupLabel, [option]);
    } else {
      group.push(option);
    }
  }
  return [...groups].map(([label, options]) => ({
    label,
    options: options.sort((a, b) => a.label.localeCompare(b.label, "ja")),
  }));
}

export function projectEffectFocus(input: EffectFocusInput): EffectFocusView {
  const { trace, effectActionDefinitionId, locate, segments, roster, labeler } = input;
  const marks = new Map<number, Set<EffectFocusMarkKind>>();

  function row(
    kind: EffectFocusMarkKind,
    sequence: number,
    turnNumber: number,
    text: string,
    reason?: string,
  ): EffectFocusRow {
    const position = locate(sequence);
    if (position !== undefined) {
      const kinds = marks.get(position.segmentIndex) ?? new Set();
      kinds.add(kind);
      marks.set(position.segmentIndex, kinds);
    }
    return {
      kind,
      sequence,
      when: focusWhenOf(segments, position, turnNumber, input.turnTextOf),
      ...(position !== undefined ? { position } : {}),
      text,
      ...(reason !== undefined ? { reason } : {}),
    };
  }

  const instances = allPeriods(trace)
    .filter((period) => period.grant.effectActionDefinitionId === effectActionDefinitionId)
    .map((period): EffectFocusInstance => {
      const { instance, replacedAt } = period;
      const endSequence = replacedAt?.sequence ?? Number.POSITIVE_INFINITY;
      const rows: EffectFocusRow[] = [
        row(
          "APPLIED",
          period.startSequence,
          period.startTurnNumber,
          period.startedByMerge ? "統合で採用" : "付与",
        ),
      ];
      for (const consumption of instance.consumptions) {
        if (consumption.sequence < period.startSequence || consumption.sequence >= endSequence) {
          continue;
        }
        // 上限が読めない付与は分母を決め打たない（§8.10「注目」の「消費の数」）。付け直しで残りが
        // 戻ると通算の消費回数は上限を超え得るため、何回目かは残り回数から求める
        const count =
          instance.consumptionMaxCount === undefined
            ? "消費"
            : `消費 ${(instance.consumptionMaxCount - consumption.after).toString()}/${instance.consumptionMaxCount.toString()}`;
        const consumer =
          consumption.consumerUnitId === undefined
            ? "-"
            : resolveDisplayName(roster, consumption.consumerUnitId);
        rows.push(
          row(
            "CONSUMED",
            consumption.sequence,
            consumption.turnNumber,
            `${count} · 消費者 ${consumer}`,
          ),
        );
      }
      for (const refill of instance.refills ?? []) {
        if (refill.sequence >= period.startSequence && refill.sequence < endSequence) {
          rows.push(
            row(
              "APPLIED",
              refill.sequence,
              refill.turnNumber,
              `付け直し · 残り ${refill.before.toString()} → ${refill.after.toString()}`,
            ),
          );
        }
      }
      rows.sort((a, b) => a.sequence - b.sequence);
      if (replacedAt !== undefined) {
        rows.push(
          row(
            "ENDED",
            replacedAt.sequence,
            replacedAt.turnNumber,
            MERGED_AWAY_LABEL,
            replacedAt.reason,
          ),
        );
      } else if (instance.endedSequence !== undefined) {
        rows.push(
          row(
            "ENDED",
            instance.endedSequence,
            instance.endedTurnNumber ?? period.startTurnNumber,
            EFFECT_TRACE_OUTCOME_LABELS[instance.outcome],
            instance.endReason,
          ),
        );
      }
      return {
        key: `${instance.effectInstanceId}:${period.startSequence.toString()}`,
        effectInstanceId: instance.effectInstanceId,
        label: labeler?.grantLabel(period.grant) ?? effectActionDefinitionId,
        logicalName: effectActionDefinitionId,
        holder: resolveDisplayName(roster, instance.holderUnitId),
        origin: originOf(roster, period.grant),
        outcome: replacedAt !== undefined ? "MERGED_AWAY" : instance.outcome,
        outcomeLabel:
          replacedAt !== undefined
            ? MERGED_AWAY_LABEL
            : EFFECT_TRACE_OUTCOME_LABELS[instance.outcome],
        rows,
      };
    });

  return {
    instances,
    marksBySegment: new Map(
      [...marks].map(([segmentIndex, kinds]) => [
        segmentIndex,
        MARK_ORDER.filter((kind) => kinds.has(kind)),
      ]),
    ),
  };
}
