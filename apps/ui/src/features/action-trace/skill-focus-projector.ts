import type { EffectLabeler } from "../../lib/effect-display-label.js";
import { labelerFor, resolveDisplayName, type RosterIndex } from "../details/event-presentation.js";
import type {
  SkillActivationInstance,
  SkillActivationKind,
  SkillActivationOutcome,
  SkillTimelineView,
} from "./skill-timeline-projector.js";
import { sideLabelOf } from "./trace-segment-label.js";
import {
  focusWhenOf,
  type FocusSegment,
  type SequenceLocator,
  type TraceStepPosition,
  type TurnTextOf,
} from "./trace-sequence-locator.js";

// 01_UI要求・画面設計.md §8.10「注目（スキル）」/ 04_コンポーネント・状態管理設計.md `UI-CMP-057`。
// スキルの発動（AS・PS・EX・チャージの解放）を、行動トレースの一覧の行とタイムラインの印へ写す。
// 発動の束ね方・発動者・結果はスキルの発動の投影（`projectSkillTimeline`）に任せ、
// ここは絞り込み・位置・時点・文言を足すだけにする。

export type SkillFocusMarkKind = "ACTIVATED";

/** 同じ側の中はどれかに一致（OR）、ユニットとスキルの間はAND。 */
export interface SkillFocusFilter {
  /** 空は「全員」。 */
  readonly actorUnitIds: readonly string[];
  /** 空は「全部」。 */
  readonly skillDefinitionIds: readonly string[];
}

export const NO_SKILL_FOCUS_FILTER: SkillFocusFilter = {
  actorUnitIds: [],
  skillDefinitionIds: [],
};

export function isSkillFocusFiltered(filter: SkillFocusFilter): boolean {
  return filter.actorUnitIds.length > 0 || filter.skillDefinitionIds.length > 0;
}

export interface SkillFocusRow {
  readonly key: string;
  readonly skillUseId: string;
  readonly sequence: number;
  /** 「T2・行動3」「T2・システム」。位置が引けなければ発動開始のターンだけ。 */
  readonly when: string;
  /** 発動開始の移動先。ログにイベントが1件も無い場合だけ持たない。 */
  readonly position?: TraceStepPosition;
  /** `キャラ正式名-スキル種別番号`。 */
  readonly label: string;
  readonly logicalName: string;
  /** 「AS」「PS」「EX」「チャージ」。イベントから読めなければ持たない。 */
  readonly kindLabel?: string;
  readonly outcome: SkillActivationOutcome;
  readonly outcomeLabel: string;
  /** 割り込みの深さ（処理の一覧の字下げと同じ`interruptDepth`）。 */
  readonly interruptDepth: number;
}

export interface SkillFocusView {
  readonly rows: readonly SkillFocusRow[];
  /** 区間の位置 → 印。絞り込んでいないときは空（全区間に付いて意味がないため）。 */
  readonly marksBySegment: ReadonlyMap<number, readonly SkillFocusMarkKind[]>;
}

export interface SkillFocusUnitOption {
  readonly id: string;
  /** 「味方 {表示名}」「敵 {表示名}」。 */
  readonly label: string;
}

export interface SkillFocusSkillOption {
  readonly id: string;
  readonly label: string;
  readonly logicalName: string;
}

export interface SkillFocusOptions {
  readonly units: readonly SkillFocusUnitOption[];
  readonly skills: readonly SkillFocusSkillOption[];
}

interface DepthStep {
  readonly skillUseId?: string;
  readonly interruptDepth: number;
}

export interface SkillFocusInput {
  readonly timeline: SkillTimelineView;
  readonly filter: SkillFocusFilter;
  readonly locate: SequenceLocator;
  readonly segments: readonly FocusSegment[];
  readonly stepsBySegment: readonly (readonly DepthStep[])[];
  readonly roster: RosterIndex;
  readonly labeler?: EffectLabeler;
  /** ターンの表記。省略時は「T2」の形で出す。 */
  readonly turnTextOf?: TurnTextOf;
}

export const SKILL_ACTIVATION_OUTCOME_LABELS: Readonly<Record<SkillActivationOutcome, string>> = {
  COMPLETED: "完了",
  INTERRUPTED: "中断",
  IN_PROGRESS: "解決中",
};

const KIND_LABELS: Readonly<Record<SkillActivationKind, string>> = {
  AS: "AS",
  PS: "PS",
  EX: "EX",
  CHARGE: "チャージ",
};

const ACTIVATED_MARKS: readonly SkillFocusMarkKind[] = ["ACTIVATED"];

function matches(instance: SkillActivationInstance, filter: SkillFocusFilter): boolean {
  return (
    (filter.actorUnitIds.length === 0 || filter.actorUnitIds.includes(instance.actorUnitId)) &&
    (filter.skillDefinitionIds.length === 0 ||
      filter.skillDefinitionIds.includes(instance.skillDefinitionId))
  );
}

/**
 * ユニットの選択を変えた後、選んだユニットの誰も発動していないスキルだけを選択から外す
 * （§8.10「注目（スキル）」のカスケード）。選択肢から消えたスキルが選ばれたまま残ると、
 * 外せないまま一覧を空にし続けるため。
 */
export function reconcileSkillFocusFilter(
  timeline: SkillTimelineView,
  filter: SkillFocusFilter,
): SkillFocusFilter {
  if (filter.actorUnitIds.length === 0) {
    return filter;
  }
  const activated = new Set(
    timeline.instances
      .filter((instance) => filter.actorUnitIds.includes(instance.actorUnitId))
      .map((instance) => instance.skillDefinitionId),
  );
  return {
    actorUnitIds: filter.actorUnitIds,
    skillDefinitionIds: filter.skillDefinitionIds.filter((id) => activated.has(id)),
  };
}

/** Rosterの順（味方→敵）。Rosterに居ない発動者は初出順で後ろへ付ける。 */
function orderedActorUnitIds(timeline: SkillTimelineView, roster: RosterIndex): readonly string[] {
  const actors = new Set(timeline.actorUnitIds);
  const inRoster = [...roster.keys()].filter((id) => actors.has(id));
  return [...inRoster, ...timeline.actorUnitIds.filter((id) => !roster.has(id))];
}

export function projectSkillFocusOptions(input: {
  readonly timeline: SkillTimelineView;
  readonly roster: RosterIndex;
  readonly labeler?: EffectLabeler;
  /** 絞り込み中のユニット。スキルの選択肢をそのどれかが発動したものへ絞る（§8.10「注目（スキル）」のカスケード）。空なら絞らない。 */
  readonly actorUnitIds?: readonly string[];
}): SkillFocusOptions {
  const { timeline, roster } = input;
  const actorUnitIds = input.actorUnitIds ?? [];
  const labeler = labelerFor(roster, input.labeler);
  const actorOrder = orderedActorUnitIds(timeline, roster);
  const units = actorOrder.map((id) => ({
    id,
    label: `${sideLabelOf(roster.get(id)?.side)} ${resolveDisplayName(roster, id)}`,
  }));

  const actorsBySkill = new Map<string, string[]>();
  for (const instance of timeline.instances) {
    if (actorUnitIds.length > 0 && !actorUnitIds.includes(instance.actorUnitId)) {
      continue;
    }
    const actors = actorsBySkill.get(instance.skillDefinitionId) ?? [];
    actors.push(instance.actorUnitId);
    actorsBySkill.set(instance.skillDefinitionId, actors);
  }
  const rankOf = (actors: readonly string[]) =>
    Math.min(...actors.map((id) => actorOrder.indexOf(id)));
  const skills = [...actorsBySkill]
    .map(([id, actors]) => ({
      id,
      label: labeler.skillDefinitionLabel(id, actors),
      logicalName: id,
      rank: rankOf(actors),
    }))
    .sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label, "ja"))
    .map(({ id, label, logicalName }) => ({ id, label, logicalName }));

  return { units, skills };
}

function depthOf(
  stepsBySegment: SkillFocusInput["stepsBySegment"],
  position: TraceStepPosition | undefined,
  skillUseId: string,
): number {
  if (position === undefined) {
    return 0;
  }
  // 発動開始のイベント（コスト消費等）が別のステップに束ねられても、その発動を起点にした
  // ステップの深さを採る
  const steps = stepsBySegment[position.segmentIndex] ?? [];
  const own = steps.find((step) => step.skillUseId === skillUseId);
  return (own ?? steps[position.stepIndex])?.interruptDepth ?? 0;
}

export function projectSkillFocus(input: SkillFocusInput): SkillFocusView {
  const { timeline, filter, locate, segments, stepsBySegment, roster } = input;
  const labeler = labelerFor(roster, input.labeler);
  const filtered = isSkillFocusFiltered(filter);
  const marks = new Map<number, readonly SkillFocusMarkKind[]>();

  const rows = timeline.instances
    .filter((instance) => matches(instance, filter))
    .map((instance): SkillFocusRow => {
      const position = locate(instance.startSequence);
      if (filtered && position !== undefined) {
        marks.set(position.segmentIndex, ACTIVATED_MARKS);
      }
      return {
        key: instance.skillUseId,
        skillUseId: instance.skillUseId,
        sequence: instance.startSequence,
        when: focusWhenOf(segments, position, instance.turnNumber, input.turnTextOf),
        ...(position !== undefined ? { position } : {}),
        label: labeler.skillLabel(instance.actorUnitId, instance.skillDefinitionId),
        logicalName: instance.skillDefinitionId,
        ...(instance.activationKind !== undefined
          ? { kindLabel: KIND_LABELS[instance.activationKind] }
          : {}),
        outcome: instance.outcome,
        outcomeLabel: SKILL_ACTIVATION_OUTCOME_LABELS[instance.outcome],
        interruptDepth: depthOf(stepsBySegment, position, instance.skillUseId),
      };
    });

  return { rows, marksBySegment: marks };
}
