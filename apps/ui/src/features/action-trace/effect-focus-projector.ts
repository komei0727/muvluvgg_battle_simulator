import type { EffectLabeler } from "../../lib/effect-display-label.js";
import { resolveDisplayName, type RosterIndex } from "../details/event-presentation.js";
import {
  EFFECT_TRACE_OUTCOME_LABELS,
  type EffectTraceInstance,
  type EffectTraceOutcome,
  type EffectTraceView,
} from "../effect-trace/effect-trace-projector.js";
import { sideLabelOf } from "./trace-segment-label.js";
import type { SequenceLocator, TraceStepPosition } from "./trace-sequence-locator.js";

// 01_UI要求・画面設計.md §8.10「注目」/ 04_コンポーネント・状態管理設計.md `UI-CMP-055`。
// 注目した効果の一生（付与→消費→終了）を、行動トレースの一覧の行とタイムラインの印へ写す。
// 一生の組み立てと終了の分類は効果トレースの投影（`projectEffectTrace`、§8.6）に任せ、
// ここは位置・時点・文言を足すだけにする。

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
  readonly effectInstanceId: string;
  /** インスタンスの表示名（付与時点の量）。解決器が無ければ論理名。 */
  readonly label: string;
  readonly logicalName: string;
  readonly holder: string;
  readonly origin: string;
  readonly outcome: EffectTraceOutcome;
  readonly outcomeLabel: string;
  readonly rows: readonly EffectFocusRow[];
}

export interface EffectFocusView {
  readonly instances: readonly EffectFocusInstance[];
  /** 区間の位置 → その区間で起きたこと（付与・消費・終了の順、重複なし）。 */
  readonly marksBySegment: ReadonlyMap<number, readonly EffectFocusMarkKind[]>;
  /** 盤面で強調するインスタンス。 */
  readonly effectInstanceIds: ReadonlySet<string>;
}

export interface EffectFocusOptionGroup {
  /** 付与元のキャラの表示名、「メモリー（陣営）」、または「複数の付与元」。 */
  readonly label: string;
  readonly options: readonly { readonly id: string; readonly label: string }[];
}

type FocusSegment =
  | { readonly kind: "ACTION"; readonly turnNumber: number; readonly actionOrderInTurn: number }
  | { readonly kind: "SYSTEM"; readonly turnNumber: number };

export interface EffectFocusInput {
  readonly trace: EffectTraceView;
  readonly effectActionDefinitionId: string;
  readonly locate: SequenceLocator;
  readonly segments: readonly FocusSegment[];
  readonly roster: RosterIndex;
  readonly labeler?: EffectLabeler;
}

const MULTIPLE_ORIGINS = "複数の付与元";

function originOf(roster: RosterIndex, instance: EffectTraceInstance): string {
  if (instance.originUnitId !== undefined) {
    return resolveDisplayName(roster, instance.originUnitId);
  }
  return `メモリー（${sideLabelOf(instance.originSide)}）`;
}

export function projectEffectFocusOptions(
  trace: EffectTraceView,
  roster: RosterIndex,
  labeler?: EffectLabeler,
): readonly EffectFocusOptionGroup[] {
  const groups = new Map<string, { id: string; label: string }[]>();
  // 付与順に見るので、まとまりの並びは各まとまりの最初の付与の順になる
  const firstInstances = new Map<string, EffectTraceInstance>();
  for (const instance of trace.instances) {
    if (!firstInstances.has(instance.effectActionDefinitionId)) {
      firstInstances.set(instance.effectActionDefinitionId, instance);
    }
  }
  for (const [definitionId] of firstInstances) {
    const grants = trace.instances.filter(
      (instance) => instance.effectActionDefinitionId === definitionId,
    );
    const origins = new Set(grants.map((instance) => originOf(roster, instance)));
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

function whenOf(
  segments: readonly FocusSegment[],
  position: TraceStepPosition | undefined,
  turnNumber: number,
): string {
  const segment = position === undefined ? undefined : segments[position.segmentIndex];
  if (segment === undefined) {
    return `T${turnNumber.toString()}`;
  }
  return segment.kind === "ACTION"
    ? `T${segment.turnNumber.toString()}・行動${segment.actionOrderInTurn.toString()}`
    : `T${segment.turnNumber.toString()}・システム`;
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
      when: whenOf(segments, position, turnNumber),
      ...(position !== undefined ? { position } : {}),
      text,
      ...(reason !== undefined ? { reason } : {}),
    };
  }

  const instances = trace.instances
    .filter((instance) => instance.effectActionDefinitionId === effectActionDefinitionId)
    .map((instance): EffectFocusInstance => {
      const rows: EffectFocusRow[] = [
        row("APPLIED", instance.appliedSequence, instance.appliedTurnNumber, "付与"),
      ];
      instance.consumptions.forEach((consumption, position) => {
        // 上限が読めない付与は分母を決め打たない（§8.6「消費の数を出す」）
        const count =
          instance.consumptionMaxCount === undefined
            ? "消費"
            : `消費 ${(position + 1).toString()}/${instance.consumptionMaxCount.toString()}`;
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
      });
      if (instance.endedSequence !== undefined) {
        rows.push(
          row(
            "ENDED",
            instance.endedSequence,
            instance.endedTurnNumber ?? instance.appliedTurnNumber,
            EFFECT_TRACE_OUTCOME_LABELS[instance.outcome],
            instance.endReason,
          ),
        );
      }
      return {
        effectInstanceId: instance.effectInstanceId,
        label: labeler?.grantLabel(instance) ?? instance.effectActionDefinitionId,
        logicalName: instance.effectActionDefinitionId,
        holder: resolveDisplayName(roster, instance.holderUnitId),
        origin: originOf(roster, instance),
        outcome: instance.outcome,
        outcomeLabel: EFFECT_TRACE_OUTCOME_LABELS[instance.outcome],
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
    effectInstanceIds: new Set(instances.map((instance) => instance.effectInstanceId)),
  };
}
