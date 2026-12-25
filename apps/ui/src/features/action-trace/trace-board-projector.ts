// docs/ui-design/01_UI要求・画面設計.md §8.10「画面構成」の盤面 / 04_コンポーネント・状態管理設計.md
// §3「TraceBoard／UnitTraceCard」。
//
// 範囲の前後の状態（`initialState`へ`stateTransitions`を適用して組み立て直したもの）と範囲に
// 入る処理ステップから、盤面の部品へ渡す表示用の値を作る純関数。盤面の値は状態だけから
// 読み、イベントのdetailsから状態を作らない（UI-ADR-014）。ダメージ・回復の内訳と役割・
// 矢印だけは処理ステップ（投影がpayloadをそのまま読んだ値）から作り、再計算しない。
import { isRecord, numberOf, stringOf } from "../../lib/unknown-narrowing.js";
import { isCombinedExerciseRosterEntry } from "../../entities/roster.js";
import { splitDisplayName } from "../../components/display-name.js";
import type { BattleStateResponse } from "../../shared/api/api-contract.js";
import type { RosterIndex } from "../details/event-presentation.js";
import type { EffectLabeler } from "../../lib/effect-display-label.js";
import { chipEntriesOf, shieldTotal, type ChipEntry } from "./trace-chip-source.js";
import {
  projectTraceUnitDetail,
  type TraceUnitDetailSource,
} from "./trace-unit-detail-projector.js";
import type { ActionSegment } from "./action-segment-projector.js";
import type {
  TraceArrowKind,
  TraceArrowView,
  TraceBoardRow,
  TraceBoardSide,
  TraceBoardView,
  TraceChipView,
  TraceDamageView,
  TraceGaugeView,
  TraceHealView,
  TraceUnitCardView,
} from "./trace-board-view.js";
import type { TraceStep, TraceStepKind } from "./trace-step-projector.js";

export interface TraceBoardInput {
  readonly before: BattleStateResponse;
  readonly after: BattleStateResponse;
  readonly segment: ActionSegment;
  /** 範囲に入る処理ステップ（`selectTraceRange`の`steps`）。 */
  readonly steps: readonly TraceStep[];
  readonly roster: RosterIndex;
  /** ユニットごとのそのターンの行動順（`selectActionOrders`）。 */
  readonly actionOrders: ReadonlyMap<string, number>;
  /** 効果・チャージの印を表示名で表すための解決器。省略時は定義IDのまま出す。 */
  readonly labeler?: EffectLabeler;
  /**
   * ユニットの詳細の値の出所と範囲の後の版。渡したときだけ、盤面の各ユニットへ詳細を付ける
   * （01_UI要求・画面設計.md §8.10「ユニットの詳細」）。
   */
  readonly detail?: {
    readonly source: TraceUnitDetailSource;
    readonly stateVersion: number;
  };
  /**
   * 注目中の効果定義（§8.10「注目」）。状態がこの定義を持つ効果の印だけを強調する。インスタンスで
   * 照合しないのは、毒の統合（R-DOT-04）で同じインスタンスの定義が入れ替わるため。
   */
  readonly focusedEffectDefinitionId?: string;
  /** 複合戦術演習のボスに添える、範囲の後のブレイク回数。他のモードでは渡さない。 */
  readonly bossBreakCount?: number;
}

type UnitRecord = Readonly<Record<string, unknown>>;

/** 対象のタグを付ける処理の種類。システム処理（リソース回復など）は全員を対象に持つため除く。 */
const TARGETING_KINDS = new Set<TraceStepKind>([
  "TARGETS_SELECTED",
  "HIT",
  "SPECIAL_DAMAGE",
  "HEAL",
  "EFFECT",
]);

/** 攻撃の矢印を引く処理の種類。 */
const ATTACK_KINDS = new Set<TraceStepKind>(["TARGETS_SELECTED", "HIT", "SPECIAL_DAMAGE"]);

function sideOf(unit: UnitRecord): TraceBoardSide | undefined {
  const side = unit["side"];
  return side === "ALLY" || side === "ENEMY" ? side : undefined;
}

function positionOf(
  unit: UnitRecord,
): { readonly column: number; readonly row: TraceBoardRow } | undefined {
  const position = unit["formationPosition"];
  if (!isRecord(position)) {
    return undefined;
  }
  const column = numberOf(position["column"]);
  const row = position["row"];
  if (column === undefined || (row !== "FRONT" && row !== "REAR")) {
    return undefined;
  }
  return { column, row };
}

export function currentMaximum(
  value: unknown,
): { readonly current: number; readonly maximum: number } | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const current = numberOf(value["current"]);
  const maximum = numberOf(value["maximum"]);
  return current === undefined || maximum === undefined ? undefined : { current, maximum };
}

function gauge(after: unknown, before: unknown): TraceGaugeView | undefined {
  const a = currentMaximum(after);
  if (a === undefined) {
    return undefined;
  }
  const b = currentMaximum(before);
  return { before: b?.current ?? a.current, after: a.current, maximum: a.maximum };
}

export function resourceOf(unit: UnitRecord | undefined, key: string): unknown {
  const resources = unit?.["resources"];
  return isRecord(resources) ? resources[key] : undefined;
}

/** 総力戦では出撃中の編成番号。通常戦闘・戦術演習（`formations`を持たない）では`undefined`。 */
function activeFormationOf(state: BattleStateResponse, side: TraceBoardSide): number | undefined {
  const formations = state["formations"];
  if (!isRecord(formations)) {
    return undefined;
  }
  const entry = formations[side === "ALLY" ? "ally" : "enemy"];
  return isRecord(entry) ? numberOf(entry["activeFormationNumber"]) : undefined;
}

function isOnBoard(state: BattleStateResponse, unit: UnitRecord, side: TraceBoardSide): boolean {
  const active = activeFormationOf(state, side);
  const formationNumber = numberOf(unit["formationNumber"]);
  return active === undefined || formationNumber === undefined || formationNumber === active;
}

function isBossOf(roster: RosterIndex, battleUnitId: string): boolean {
  const entry = roster.get(battleUnitId);
  return entry !== undefined && isCombinedExerciseRosterEntry(entry) && entry.boss;
}

/** 範囲の後の印（付いた・続いている）の後に、範囲の中で外れた印を並べる。 */
function chipsOf(
  after: UnitRecord,
  before: UnitRecord | undefined,
  labeler: EffectLabeler | undefined,
  focusedEffectDefinitionId: string | undefined,
): readonly TraceChipView[] {
  const afterEntries = chipEntriesOf(after, labeler);
  // 範囲の中で出撃したユニットは、範囲の前に付いていた印を持たない
  const beforeEntries = before === undefined ? afterEntries : chipEntriesOf(before, labeler);
  const beforeKeys = new Set(beforeEntries.map((entry) => entry.chip.key));
  const afterKeys = new Set(afterEntries.map((entry) => entry.chip.key));
  // 外れた印は範囲の前、それ以外は範囲の後の状態の定義で決める（マーカー・チャージは定義を持たない）
  const focus = (entry: ChipEntry) =>
    focusedEffectDefinitionId !== undefined &&
    entry.record["effectDefinitionId"] === focusedEffectDefinitionId
      ? { focused: true as const }
      : {};
  return [
    ...afterEntries.map((entry) => ({
      ...entry.chip,
      change: beforeKeys.has(entry.chip.key) ? ("kept" as const) : ("added" as const),
      ...focus(entry),
    })),
    ...beforeEntries
      .filter((entry) => !afterKeys.has(entry.chip.key))
      .map((entry) => ({ ...entry.chip, change: "removed" as const, ...focus(entry) })),
  ];
}

interface MutableDamage {
  total: number;
  hits: number;
  critical: boolean;
  shieldAbsorbed: number;
}

/** `DAMAGE_APPLIED`・`CONTINUOUS_DAMAGE_APPLIED`に共通の適用結果の内訳。 */
interface DamageBreakdown {
  readonly typedShieldAbsorbed?: number;
  readonly untypedShieldAbsorbed?: number;
  readonly subUnitAbsorbed?: number;
  readonly hitPointDamage?: number;
}

/** 特殊ダメージの区間で、適用結果を持つイベント。反射・リンクは続く`DAMAGE_APPLIED`が持つ。 */
const SPECIAL_DAMAGE_APPLICATION_TYPES = new Set(["CONTINUOUS_DAMAGE_APPLIED", "DAMAGE_APPLIED"]);

function addDamage(
  byUnit: Map<string, MutableDamage>,
  target: string,
  breakdown: DamageBreakdown,
  critical: boolean,
): void {
  // シールドとサブユニットはAPI上も別の吸収源なので、「盾」の表示にはシールドの分だけを出す
  const shieldAbsorbed =
    (breakdown.typedShieldAbsorbed ?? 0) + (breakdown.untypedShieldAbsorbed ?? 0);
  const entry = byUnit.get(target) ?? { total: 0, hits: 0, critical: false, shieldAbsorbed: 0 };
  entry.total +=
    (breakdown.hitPointDamage ?? 0) + shieldAbsorbed + (breakdown.subUnitAbsorbed ?? 0);
  entry.hits += 1;
  entry.critical ||= critical;
  entry.shieldAbsorbed += shieldAbsorbed;
  byUnit.set(target, entry);
}

function specialDamageOf(
  event: TraceStep["events"][number],
): { readonly target: string; readonly breakdown: DamageBreakdown } | undefined {
  const details = isRecord(event["details"]) ? event["details"] : {};
  const targetUnitIds = event["targetUnitIds"];
  const target =
    stringOf(details["targetUnitId"]) ??
    (Array.isArray(targetUnitIds) ? stringOf(targetUnitIds[0]) : undefined);
  if (target === undefined) {
    return undefined;
  }
  const breakdown: Record<string, number> = {};
  for (const key of [
    "typedShieldAbsorbed",
    "untypedShieldAbsorbed",
    "subUnitAbsorbed",
    "hitPointDamage",
  ] as const) {
    const value = numberOf(details[key]);
    if (value !== undefined) {
      breakdown[key] = value;
    }
  }
  return { target, breakdown };
}

function damageByUnit(steps: readonly TraceStep[]): ReadonlyMap<string, TraceDamageView> {
  const byUnit = new Map<string, MutableDamage>();
  for (const step of steps) {
    if (step.kind === "SPECIAL_DAMAGE") {
      // 継続・反射・リンクのダメージはヒットの投影（`hit`）を持たないため、適用結果を直接読む
      for (const event of step.events) {
        const special = SPECIAL_DAMAGE_APPLICATION_TYPES.has(event.type)
          ? specialDamageOf(event)
          : undefined;
        if (special !== undefined) {
          addDamage(byUnit, special.target, special.breakdown, false);
        }
      }
      continue;
    }
    const hit = step.hit;
    const application = hit?.application;
    const target = hit?.appliedTargetUnitId ?? hit?.targetUnitId;
    if (application !== undefined && target !== undefined) {
      addDamage(byUnit, target, application, hit?.critical === true);
    }
  }
  return byUnit;
}

function healByUnit(steps: readonly TraceStep[]): ReadonlyMap<string, TraceHealView> {
  const byUnit = new Map<string, number>();
  for (const heal of steps.flatMap((step) => step.heals ?? [])) {
    if (heal.targetUnitId !== undefined) {
      byUnit.set(heal.targetUnitId, (byUnit.get(heal.targetUnitId) ?? 0) + heal.appliedAmount);
    }
  }
  return new Map([...byUnit].map(([id, total]) => [id, { total }]));
}

const ACTIVATION_TYPES = new Set(["PASSIVE_ACTIVATED", "MEMORY_TRIGGERED"]);

/**
 * 区間の中でPS・メモリーの発動に使われた`skillUseId`。システム区間ではターン開始時などの
 * PSが字下げされない（`interruptDepth`が0になる）ため、発動への所属は深さではなくこれで決める。
 */
function activationSkillUsesOf(segment: ActionSegment): ReadonlySet<string> {
  const skillUses = new Set<string>();
  for (const event of segment.events) {
    const skillUseId = stringOf(event["skillUseId"]);
    if (ACTIVATION_TYPES.has(event.type) && skillUseId !== undefined) {
      skillUses.add(skillUseId);
    }
  }
  return skillUses;
}

/** PS・メモリーの発動、またはその発動に属する処理。 */
function isActivation(step: TraceStep, activationSkillUses: ReadonlySet<string>): boolean {
  return (
    step.kind === "ACTIVATION" ||
    (step.skillUseId !== undefined && activationSkillUses.has(step.skillUseId))
  );
}

function targetsOf(step: TraceStep): readonly string[] {
  const applied = step.hit?.appliedTargetUnitId;
  const heals = (step.heals ?? []).flatMap((heal) =>
    heal.targetUnitId !== undefined ? [heal.targetUnitId] : [],
  );
  return [...step.targetUnitIds, ...(applied !== undefined ? [applied] : []), ...heals];
}

function arrowKindOf(
  step: TraceStep,
  activationSkillUses: ReadonlySet<string>,
): TraceArrowKind | undefined {
  if (step.kind === "HEAL") {
    return "heal";
  }
  if (
    isActivation(step, activationSkillUses) &&
    (ATTACK_KINDS.has(step.kind) || step.kind === "EFFECT")
  ) {
    return "passive";
  }
  return ATTACK_KINDS.has(step.kind) ? "attack" : undefined;
}

function arrowsOf(
  steps: readonly TraceStep[],
  sides: ReadonlyMap<string, TraceBoardSide>,
  activationSkillUses: ReadonlySet<string>,
): readonly TraceArrowView[] {
  const arrows: TraceArrowView[] = [];
  const seen = new Set<string>();
  for (const step of steps) {
    const from = step.sourceUnitId;
    const kind = arrowKindOf(step, activationSkillUses);
    const side = from === undefined ? undefined : sides.get(from);
    if (from === undefined || kind === undefined || side === undefined) {
      continue;
    }
    // 肩代わり・引き寄せのヒットは、元の対象ではなく実際に受けた防御側へ引く
    const targets =
      step.hit?.appliedTargetUnitId !== undefined
        ? [step.hit.appliedTargetUnitId]
        : targetsOf(step);
    for (const to of targets) {
      // 対象選択と各ヒットは同じ発動者・対象の組を繰り返すため、1本にまとめる
      const key = `${from}>${to}>${kind}`;
      if (to === from || seen.has(key) || !sides.has(to)) {
        continue;
      }
      seen.add(key);
      arrows.push({ fromUnitId: from, toUnitId: to, kind, side });
    }
  }
  return arrows;
}

/** そのターンの行動区間から、ユニットごとの最初の行動順を求める。 */
export function selectActionOrders(
  segments: readonly ActionSegment[],
  turnNumber: number,
): ReadonlyMap<string, number> {
  const orders = new Map<string, number>();
  for (const segment of segments) {
    if (
      segment.kind === "ACTION" &&
      segment.turnNumber === turnNumber &&
      segment.actorUnitId !== undefined &&
      !orders.has(segment.actorUnitId)
    ) {
      orders.set(segment.actorUnitId, segment.actionOrderInTurn);
    }
  }
  return orders;
}

export function projectTraceBoard(input: TraceBoardInput): TraceBoardView {
  const { before, after, segment, steps, roster, actionOrders, labeler, detail } = input;
  const beforeById = new Map<string, UnitRecord>(
    before.units.map((unit) => [unit.battleUnitId, unit]),
  );
  const activationSkillUses = activationSkillUsesOf(segment);
  const damage = damageByUnit(steps);
  const heals = healByUnit(steps);
  const actor = segment.kind === "ACTION" ? segment.actorUnitId : undefined;
  const activators = new Set(
    steps
      .filter((step) => isActivation(step, activationSkillUses))
      .flatMap((step) => (step.sourceUnitId !== undefined ? [step.sourceUnitId] : [])),
  );
  const targets = new Set(
    steps.filter((step) => TARGETING_KINDS.has(step.kind)).flatMap(targetsOf),
  );

  const units: TraceUnitCardView[] = [];
  const sides = new Map<string, TraceBoardSide>();
  for (const unit of after.units) {
    const side = sideOf(unit);
    const position = positionOf(unit);
    if (side === undefined || position === undefined || !isOnBoard(after, unit, side)) {
      continue;
    }
    const id = unit.battleUnitId;
    sides.set(id, side);
    const previous = beforeById.get(id);
    const displayName = roster.get(id)?.displayName ?? id;
    const order = actionOrders.get(id);
    const ap = gauge(resourceOf(unit, "ap"), resourceOf(previous, "ap"));
    const pp = gauge(resourceOf(unit, "pp"), resourceOf(previous, "pp"));
    const extraGauge = gauge(resourceOf(unit, "extraGauge"), resourceOf(previous, "extraGauge"));
    const unitDamage = damage.get(id);
    const unitHeal = heals.get(id);
    const isActor = id === actor;
    const isActivator = activators.has(id);
    const unitDetail =
      detail === undefined
        ? undefined
        : projectTraceUnitDetail({
            unit,
            side,
            column: position.column,
            row: position.row,
            displayName,
            stateVersion: detail.stateVersion,
            source: detail.source,
            roster,
            ...(labeler !== undefined ? { labeler } : {}),
          });
    units.push({
      battleUnitId: id,
      side,
      column: position.column,
      row: position.row,
      displayName,
      name: splitDisplayName(displayName).name,
      ...(order !== undefined ? { actionOrder: order } : {}),
      hp: gauge(unit.hp, previous?.hp) ?? { before: 0, after: 0, maximum: 0 },
      shield: {
        before: previous === undefined ? shieldTotal(unit) : shieldTotal(previous),
        after: shieldTotal(unit),
      },
      ...(ap !== undefined ? { ap } : {}),
      ...(pp !== undefined ? { pp } : {}),
      ...(extraGauge !== undefined ? { extraGauge } : {}),
      chips: chipsOf(unit, previous, labeler, input.focusedEffectDefinitionId),
      ...(unitDamage !== undefined ? { damage: unitDamage } : {}),
      ...(unitHeal !== undefined ? { heal: unitHeal } : {}),
      roles: {
        actor: isActor,
        activator: isActivator,
        target: !isActor && !isActivator && targets.has(id),
      },
      defeated: unit.combatStatus === "DEFEATED",
      ...(input.bossBreakCount !== undefined && isBossOf(roster, id)
        ? { boss: { breakCount: input.bossBreakCount } }
        : {}),
      ...(unitDetail !== undefined ? { detail: unitDetail } : {}),
    });
  }
  return { units, arrows: arrowsOf(steps, sides, activationSkillUses) };
}
