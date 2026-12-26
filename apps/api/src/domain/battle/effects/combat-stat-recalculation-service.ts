import type { ChainNotification } from "../events/marker-reduction-notice.js";
import { calculateCombatStat } from "../model/combat-stat-calculator.js";
import { combineEffects, type StatEffect } from "../model/effect-stacking-policy.js";
import { selectNonStackableWinners } from "../model/effective-effect-selector.js";
import {
  composeResourceCapacity,
  adjustCurrentHpToMaximumHp,
  recalculateResourceCapacitiesSteps,
} from "./resource-capacity-recalculation-service.js";
import { toEffectSnapshot, type EffectSnapshot, type ValueChange } from "../events/state-delta.js";
import { isDefeated, requireUnit, type BattleUnit } from "../model/battle-unit.js";
import type { AppliedEffect, EffectKindKey } from "../model/applied-effect.js";
import type { SingleEffectGrant } from "./effect-grant-service.js";
import type { CombatStats } from "../model/starting-combat-stats.js";
import type { EventRecorder } from "../events/event-recorder.js";
import type { BattleDomainEvent, CombatStatChangeReason } from "../events/domain-event.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import {
  GAUGE_CAPACITY_RESOURCES,
  type GaugeCapacityResource,
  type StatKind,
} from "../../catalog/definitions/catalog-enums.js";
import type {
  ActionId,
  DomainEventId,
  EffectInstanceId,
  ResolutionScopeId,
  SkillUseId,
} from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { ExerciseRuntime } from "../model/exercise-runtime.js";
import type { ResolveBreakHook } from "../events/break-resolution.js";
import { createPercentage } from "../../shared/percentage.js";

const ZERO_PERCENTAGE = createPercentage(0);

/**
 * `07_戦闘ルール詳細.md` R-STA-01の`stat`候補（`14_Catalog定義スキーマ.md`
 * 「APPLY_STAT_MOD」）と`CombatStats`（`starting-combat-stats.ts`）のフィールド名の
 * 対応表。
 */
const STAT_FIELD: Readonly<Record<StatKind, keyof CombatStats>> = {
  MAXIMUM_HP: "maximumHp",
  ATTACK: "attack",
  DEFENSE: "defense",
  CRITICAL_RATE: "criticalRate",
  CRITICAL_DAMAGE_BONUS: "criticalDamageBonus",
  AFFINITY_BONUS: "affinityBonus",
  ACTION_SPEED: "actionSpeed",
};

const STAT_KINDS = Object.keys(STAT_FIELD) as readonly StatKind[];

/** 再計算が`CombatStatChanged`を発行する順の、戦闘中ステータスの全項目。 */
export const COMBAT_STAT_FIELDS: readonly (keyof CombatStats)[] = Object.values(STAT_FIELD);

export interface StatChange {
  readonly stat: StatKind;
  readonly before: number;
  readonly after: number;
}

export interface ComputeCombatStatsResult {
  readonly combatStats: CombatStats;
  /** 値が実際に変わったstatだけを持つ（`08_ドメインイベント.md`「CombatStatChanged」は変化があった時だけ発行する）。 */
  readonly changedStats: readonly StatChange[];
}

/**
 * R-STA-02〜04・R-EFF-05: `unit.appliedEffects`のうち`APPLY_STAT_MOD`由来のものを
 * `unit.baseCombatStats`（編成補正・適性補正だけを反映した不変の基準値）へ
 * 合成し直し、現在の`combatStats`との差分を返す。純粋関数であり、`unit`も
 * `effectActions`も変更しない — 呼び出し側（`recalculateCombatStats`）が
 * イベント記録と`BattleUnit`更新を担う。
 *
 * G-09（M7-002A／Issue #255）: `MAXIMUM_HP`だけは`MODIFY_RESOURCE_CAPACITY`
 * （`resource: HP`）由来のインスタンスも合成対象になる — HPゲージの上限は
 * この戦闘中ステータスそのものであり、AP/PP/EXのように`BattleUnit`が独立した
 * 上限フィールドを持たないため。
 *
 * R-TEX-04: `exercise`が渡され、かつ対象がボスのとき、戦闘中割合補正の増減量は
 * `unit.baseCombatStats`（ブレイク強化のたびに書き換わる）ではなく
 * `exercise.originalBossBaseCombatStats`（戦闘開始時＝Break0の原基準値）を基準に
 * 算出する。未ブレイクなら両者は等しいため通常の結果と一致し、ボス以外のユニットや
 * `exercise`未指定（NORMALモード）では従来どおり`unit.baseCombatStats`を使う。
 */
export function computeCombatStats(
  unit: BattleUnit,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  exercise: ExerciseRuntime | undefined,
): ComputeCombatStatsResult {
  const changedStats: StatChange[] = [];
  const combatStats = composeCombatStats(unit, effectActions, exercise, changedStats);
  return { combatStats, changedStats };
}

/**
 * {@link computeCombatStats}と同じ計算で、能力値だけを返す。変更をイベントへ記録しない
 * 一時的な計算（失効待ちの効果を除いたダメージ計算、R-EFF-07）が使う。
 */
export function evaluateCombatStats(
  unit: BattleUnit,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  exercise: ExerciseRuntime | undefined,
): CombatStats {
  return composeCombatStats(unit, effectActions, exercise, undefined);
}

/** 全項目を基準値から合成する。`changes`を渡した場合だけ、変わった項目をそこへ加える。 */
function composeCombatStats(
  unit: BattleUnit,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  exercise: ExerciseRuntime | undefined,
  changes: StatChange[] | undefined,
): CombatStats {
  const byStat = new Map<StatKind, StatCorrections>();
  for (const effect of unit.appliedEffects) {
    const definition = effectActions.get(effect.effectActionDefinitionId);
    if (definition === undefined || definition.kind !== "APPLY_STAT_MOD") {
      continue;
    }
    const { stat, valueType } = definition.payload;
    let corrections = byStat.get(stat);
    if (corrections === undefined) {
      corrections = { ratio: [], fixed: [] };
      byStat.set(stat, corrections);
    }
    addCorrection(corrections, effect, valueType);
  }

  // 効果を持つstatだけを`unit.combatStats`からの差分更新に
  // すると、あるstatの最後の効果が失効・解除されて`byStat`にエントリが
  // 無くなった時、そのstatだけ補正後の値が残ってしまう。常に全statを
  // `baseCombatStats`から再導出することで、効果が0件のstatも正しく基準値へ
  // 戻す（R-STA-04「次の状態変更後、影響を受ける戦闘中ステータスを再計算する」）。
  // 値が変わるまでは現在の能力値をそのまま使い、最初の変化で1回だけ複製する。
  let copy: MutableCombatStats | undefined;
  if (unit.combatStats.subAffinityBonus !== unit.baseCombatStats.subAffinityBonus) {
    // 効果による補正の対象ではないため、下の7項目には現れない。
    copy = copyCombatStats(unit.combatStats);
    copy.subAffinityBonus = unit.baseCombatStats.subAffinityBonus;
  }
  for (const stat of STAT_KINDS) {
    const field = STAT_FIELD[stat];
    const before = unit.combatStats[field];
    const after = correctedStat(
      unit,
      stat,
      byStat.get(stat) ?? NO_CORRECTIONS,
      effectActions,
      exercise,
    );
    if (before !== after) {
      copy ??= copyCombatStats(unit.combatStats);
      copy[field] = after;
      changes?.push({ stat, before, after });
    }
  }
  return copy ?? unit.combatStats;
}

type MutableCombatStats = Record<keyof CombatStats, number>;

function copyCombatStats(combatStats: CombatStats): MutableCombatStats {
  return { ...combatStats };
}

/**
 * `stat`の1項目だけを{@link computeCombatStats}と同じ式で計算し直し、他の項目は現在値を
 * 保つ。他の項目の補正と基準値が変わっていないと分かっている場合にだけ使う。
 */
function computeSingleCombatStat(
  unit: BattleUnit,
  stat: StatKind,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  exercise: ExerciseRuntime | undefined,
): ComputeCombatStatsResult {
  const corrections: StatCorrections = { ratio: [], fixed: [] };
  for (const effect of unit.appliedEffects) {
    const definition = effectActions.get(effect.effectActionDefinitionId);
    if (definition?.kind === "APPLY_STAT_MOD" && definition.payload.stat === stat) {
      addCorrection(corrections, effect, definition.payload.valueType);
    }
  }
  const field = STAT_FIELD[stat];
  const before = unit.combatStats[field];
  const after = correctedStat(unit, stat, corrections, effectActions, exercise);
  if (before === after) {
    return { combatStats: unit.combatStats, changedStats: [] };
  }
  const combatStats = copyCombatStats(unit.combatStats);
  combatStats[field] = after;
  return { combatStats, changedStats: [{ stat, before, after }] };
}

/** 1つのstatへ掛かる補正。割合と固定値は別々に合成する（R-STA-01）。 */
interface StatCorrections {
  readonly ratio: StatEffect[];
  readonly fixed: StatEffect[];
}

const NO_CORRECTIONS: StatCorrections = { ratio: [], fixed: [] };

function addCorrection(
  corrections: StatCorrections,
  effect: AppliedEffect,
  valueType: "RATIO" | "FIXED",
): void {
  (valueType === "RATIO" ? corrections.ratio : corrections.fixed).push(
    effect.duplicate
      ? { stacking: "STACKABLE", value: effect.magnitude }
      : { stacking: "NON_STACKABLE", kindKey: effect.kindKey, value: effect.magnitude },
  );
}

/** 基準値へ補正を合成した、1つのstatの戦闘中の値。 */
function correctedStat(
  unit: BattleUnit,
  stat: StatKind,
  corrections: StatCorrections,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  exercise: ExerciseRuntime | undefined,
): number {
  const field = STAT_FIELD[stat];
  // R-NUM-01/R-STA-01/R-STA-04: maximumHp を含む全ステータスは途中で丸めず
  // 全精度で保持する。基準は `baseCombatStats`（未丸めの編成補正値）であり、
  // ここで MAXIMUM_HP の比率補正を丸めた値へ重ねると二重丸め誤差になる
  // （例: 編成補正で 40347.6 → さらに +20% は 48417.12 = trunc 48417 が正、
  // 開始時に 40347 へ丸めてから ×1.2 すると 48416 になり1ずれる）。
  // ゲージ最大値としての整数化はゲージへ渡す境界で行う。
  const ratioEffectBaseValue =
    exercise?.isBoss(unit) === true ? exercise.originalBossBaseCombatStats[field] : undefined;
  const corrected = calculateCombatStat({
    stat,
    baseValue: unit.baseCombatStats[field],
    formationBonus: ZERO_PERCENTAGE,
    aptitudePenalty: ZERO_PERCENTAGE,
    ratioEffects: corrections.ratio,
    fixedCorrection: combineEffects(corrections.fixed),
    ...(ratioEffectBaseValue !== undefined ? { ratioEffectBaseValue } : {}),
  });
  // G-09（M7-002A／Issue #255）: `MODIFY_RESOURCE_CAPACITY(resource: HP)`は
  // HPゲージの上限＝`MAXIMUM_HP` CombatStatそのものを変える。AP/PP/EXのように
  // `BattleUnit`が独立した上限フィールドを持たないため、`APPLY_STAT_MOD`の
  // 比率・固定値補正を適用した後段としてここで合成し、差分は既存の
  // `CombatStatChanged`（`stateDelta.combatStats.maximumHp`）が所有する
  // （`ResourceCapacityChanged`は発行しない — 同じ状態差分を二重に持たない）。
  // R-NUM-01: ここでも丸めず全精度で保持し、整数化はゲージ境界で行う。
  return stat === "MAXIMUM_HP"
    ? Math.max(0, composeResourceCapacity(corrected, unit, "HP", effectActions))
    : corrected;
}

/** 計算し直す範囲。 */
interface RecalculationScope {
  readonly stats: StatKind | "ALL" | "NONE";
  readonly capacities: readonly GaugeCapacityResource[];
}

const EVERYTHING: RecalculationScope = { stats: "ALL", capacities: GAUGE_CAPACITY_RESOURCES };
const NOTHING: RecalculationScope = { stats: "NONE", capacities: [] };

/**
 * 付与1件が影響する範囲。絞れる条件をここだけで決め、付与の経路ごとに判断を分けない。
 * 範囲が分からない変更（`grant`なし）と、範囲を決めていない種別は全てを計算する。
 */
function recalculationScopeOf(grant: SingleEffectGrant | undefined): RecalculationScope {
  switch (grant?.definition.kind) {
    case "APPLY_STAT_MOD":
      // 採用されない補正は合成に入らない。同じ`kindKey`の効果は同じstat・`valueType`を持つ
      // （`grantedKindKeyOf`の導出と、宣言した鍵を検査するCatalogの
      // `INCONSISTENT_EFFECT_KIND_KEY_GROUP`）ため、採用が変わらなければ値も同じ。
      return grant.adoption !== undefined && grant.adoption.before === grant.adoption.after
        ? NOTHING
        : { stats: grant.definition.payload.stat, capacities: [] };
    case "MODIFY_RESOURCE_CAPACITY": {
      const { resource } = grant.definition.payload;
      return resource === "HP" ? EVERYTHING : { stats: "NONE", capacities: [resource] };
    }
    case "APPLY_DAMAGE_MOD":
    case "APPLY_SHIELD_DAMAGE_MOD":
    case "APPLY_RESOURCE_GAIN_MOD":
    case "APPLY_CONTINUOUS_DAMAGE":
      return NOTHING;
    default:
      return EVERYTHING;
  }
}

function recomputeCombatStats(
  unit: BattleUnit,
  scope: RecalculationScope["stats"],
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  exercise: ExerciseRuntime | undefined,
): ComputeCombatStatsResult {
  switch (scope) {
    case "ALL":
      return computeCombatStats(unit, effectActions, exercise);
    case "NONE":
      return { combatStats: unit.combatStats, changedStats: [] };
    default:
      return computeSingleCombatStat(unit, scope, effectActions, exercise);
  }
}

export interface RecalculateContext {
  readonly recorder: EventRecorder;
  readonly turnNumber: number;
  readonly cycleNumber: number;
  readonly actionId?: ActionId;
  readonly skillUseId?: SkillUseId;
  readonly resolutionScopeId: ResolutionScopeId;
  readonly rootEventId: DomainEventId;
  /**
   * R-TEX-03: 再計算の後段（`recalculateResourceCapacities`）がHP上限低下で現在HPを
   * 0へ切り下げたときのブレイク解決に必要。この2つはここでは読まず、そのまま
   * `ResourceCapacityRecalculateContext`へ渡すだけである。
   */
  readonly exercise: ExerciseRuntime | undefined;
  readonly resolveBreak: ResolveBreakHook | undefined;
  /** ブレイク解決の各stepをPS/Memory即時連鎖へ渡すcallback（同期wrapperが使う）。 */
  readonly onFactEventForPassiveChain?: (
    event: ChainNotification,
    units: readonly BattleUnit[],
  ) => readonly BattleUnit[];
}

export interface RecalculateCombatStatsResult {
  readonly units: readonly BattleUnit[];
  readonly lastEventId: DomainEventId;
}

function recordCombatStatChange(
  context: RecalculateContext,
  targetUnitId: BattleUnitId,
  change: StatChange,
  parentEventId: DomainEventId,
  reason: CombatStatChangeReason,
): BattleDomainEvent {
  return context.recorder.record({
    eventType: "CombatStatChanged",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
    resolutionScopeId: context.resolutionScopeId,
    parentEventId,
    rootEventId: context.rootEventId,
    sourceUnitId: targetUnitId,
    targetUnitIds: [targetUnitId],
    payload: {
      battleUnitId: targetUnitId,
      stat: change.stat,
      before: change.before,
      after: change.after,
      reason,
    },
    stateDelta: {
      units: {
        [targetUnitId]: {
          combatStats: {
            [STAT_FIELD[change.stat]]: { before: change.before, after: change.after },
          },
        },
      },
    },
  });
}

/**
 * `field`の1項目だけを再計算し、その変化を`yield`する。他の項目は現在値が
 * 残存効果と食い違っていても触れない。まとめて記録すると、先の変化が起こすカウンター更新・
 * 失効が、記録上はそれより前にある変化の候補判定へ反映されてしまうためである。
 *
 * 効果の増減は扱わない（`EffectiveEffectChanged`を発行しない）。基礎値の変化だけを
 * 反映する経路（ブレイク強化）で使う。
 */
export function* recalculateSingleCombatStatSteps(
  context: RecalculateContext,
  units: readonly BattleUnit[],
  targetUnitId: BattleUnitId,
  field: keyof CombatStats,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
  reason: CombatStatChangeReason,
): Generator<
  { readonly events: readonly ChainNotification[]; readonly units: readonly BattleUnit[] },
  RecalculateCombatStatsResult,
  readonly BattleUnit[] | undefined
> {
  const target = requireUnit(units, targetUnitId);
  const change = computeCombatStats(target, effectActions, context.exercise).changedStats.find(
    ({ stat }) => STAT_FIELD[stat] === field,
  );
  if (change === undefined) {
    return { units, lastEventId: parentEventId };
  }
  const eventsStart = context.recorder.getNotifications().length;
  let lastEventId = recordCombatStatChange(
    context,
    targetUnitId,
    change,
    parentEventId,
    reason,
  ).eventId;
  let working: readonly BattleUnit[] = units.map((unit) =>
    unit.battleUnitId === targetUnitId
      ? { ...unit, combatStats: { ...unit.combatStats, [field]: change.after } }
      : unit,
  );
  if (change.stat === "MAXIMUM_HP") {
    // R-ATM-01: 現在HPの調整は最大HPの変化と一体なので、通知の前に確定する。通知を挟むと、
    // それに反応した失効が最大HPを変えて調整が失われ、HP割合も崩れて観測される。
    const adjusted = adjustCurrentHpToMaximumHp(
      context,
      working,
      targetUnitId,
      change.before,
      lastEventId,
    );
    const clamped = yield* recalculateResourceCapacitiesSteps(
      context,
      adjusted.units,
      targetUnitId,
      effectActions,
      adjusted.lastEventId,
      reason,
      { wasDefeated: isDefeated(target), eventsStart },
    );
    working = clamped.units;
    lastEventId = clamped.lastEventId;
  }
  const events = context.recorder.getNotifications().slice(eventsStart);
  working = (yield { events, units: working }) ?? working;
  return { units: working, lastEventId };
}

/** 重複なしグループ1つの採用の変化。 */
interface AdoptionChange {
  readonly kindKey: EffectKindKey;
  readonly before: EffectInstanceId | undefined;
  readonly after: EffectInstanceId | undefined;
  /** 採用されたのが今回加わったインスタンスか。その差分は`EffectApplied`が既に持つ。 */
  readonly afterIsNew: boolean;
}

function adoptionChangesByGrant({
  adoption,
  appliedEffect,
}: SingleEffectGrant): readonly AdoptionChange[] {
  if (adoption === undefined || adoption.before === adoption.after) {
    return [];
  }
  // 付与1件で採用が変わるのは、付与したものが採用された場合だけである。
  return [{ kindKey: appliedEffect.kindKey, ...adoption, afterIsNew: true }];
}

/** 変更の内容が分からない場合の比較。全グループの採用を前後で比べる。 */
function adoptionChanges(before: BattleUnit, after: BattleUnit): readonly AdoptionChange[] {
  const beforeWinners = selectNonStackableWinners(before.appliedEffects);
  const afterWinners = selectNonStackableWinners(after.appliedEffects);
  const beforeIds = new Set(before.appliedEffects.map((effect) => effect.effectInstanceId));
  const changes: AdoptionChange[] = [];
  for (const kindKey of new Set([...beforeWinners.keys(), ...afterWinners.keys()])) {
    const adoptedBefore = beforeWinners.get(kindKey);
    const adoptedAfter = afterWinners.get(kindKey);
    if (adoptedBefore !== adoptedAfter) {
      changes.push({
        kindKey,
        before: adoptedBefore,
        after: adoptedAfter,
        afterIsNew: adoptedAfter !== undefined && !beforeIds.has(adoptedAfter),
      });
    }
  }
  return changes;
}

function recordEffectiveEffectChange(
  context: RecalculateContext,
  target: BattleUnit,
  { kindKey, before, after, afterIsNew }: AdoptionChange,
  parentEventId: DomainEventId,
): BattleDomainEvent {
  const targetUnitId = target.battleUnitId;
  const effects: Record<string, ValueChange<EffectSnapshot | undefined>> = {};
  if (before !== undefined) {
    const instance = target.appliedEffects.find((effect) => effect.effectInstanceId === before);
    if (instance !== undefined) {
      effects[before] = {
        before: toEffectSnapshot(instance, true),
        after: toEffectSnapshot(instance, false),
      };
    }
  }
  if (after !== undefined && !afterIsNew) {
    const instance = target.appliedEffects.find((effect) => effect.effectInstanceId === after)!;
    effects[after] = {
      before: toEffectSnapshot(instance, false),
      after: toEffectSnapshot(instance, true),
    };
  }
  return context.recorder.record({
    eventType: "EffectiveEffectChanged",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
    resolutionScopeId: context.resolutionScopeId,
    parentEventId,
    rootEventId: context.rootEventId,
    sourceUnitId: targetUnitId,
    targetUnitIds: [targetUnitId],
    payload: {
      battleUnitId: targetUnitId,
      kindKey,
      ...(before !== undefined ? { before } : {}),
      ...(after !== undefined ? { after } : {}),
    },
    ...(Object.keys(effects).length > 0
      ? { stateDelta: { units: { [targetUnitId]: { effects } } } }
      : {}),
  });
}

/**
 * R-STA-02〜04・R-EFF-05: 対象ユニットのCombatStatを再計算し、実際に変化した
 * statごとに`CombatStatChanged`を、重複なしグループの採用対象が変わった
 * `EffectKindKey`ごとに`EffectiveEffectChanged`を発行する
 * （`08_ドメインイベント.md`「EffectExpiredの順序」#3〜#4と同じ順序:
 * `EffectiveEffectChanged`を先に、`CombatStatChanged`を後に発行する）。
 * `beforeUnits`はこの操作の直前（例:`grantEffect`直前）の全ユニット、`units`は
 * 直後の全ユニット — 新規インスタンスの追加自体がこの2つの差分であり、
 * `EffectApplied`が既にその新規インスタンス自身の`isEffective`を記録して
 * いるため、`EffectiveEffectChanged`は新規インスタンス以外の既存インスタンス
 * の採用可否変化だけを対象にする（新規インスタンスと同じ`stateDelta.effects`
 * キーを二重に記録しない）。
 *
 * `grant`は、`beforeUnits`から`units`への変更が付与1件だけだと分かっている場合に渡す。
 * 影響する範囲だけを計算し、結果は全項目を計算した場合と一致する。解除・失効のように
 * 影響する範囲が分からない変更では渡さず、全てを計算する。
 */
export function* recalculateCombatStatsSteps(
  context: RecalculateContext,
  beforeUnits: readonly BattleUnit[],
  units: readonly BattleUnit[],
  targetUnitId: BattleUnitId,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
  reason: CombatStatChangeReason,
  grant?: SingleEffectGrant,
): Generator<
  { readonly events: readonly ChainNotification[]; readonly units: readonly BattleUnit[] },
  RecalculateCombatStatsResult,
  readonly BattleUnit[] | undefined
> {
  const eventsStart = context.recorder.getNotifications().length;
  const target = requireUnit(units, targetUnitId);
  // 付与の後に別の処理が盤面を変えていれば、付与1件の影響だけを見る前提が崩れる。
  const singleGrant =
    grant !== undefined && grant.beforeUnits === beforeUnits && grant.afterUnits === units
      ? grant
      : undefined;
  let lastEventId = parentEventId;
  for (const change of singleGrant !== undefined
    ? adoptionChangesByGrant(singleGrant)
    : adoptionChanges(requireUnit(beforeUnits, targetUnitId), target)) {
    lastEventId = recordEffectiveEffectChange(context, target, change, lastEventId).eventId;
  }

  const scope = recalculationScopeOf(singleGrant);
  const { combatStats, changedStats } = recomputeCombatStats(
    target,
    scope.stats,
    effectActions,
    context.exercise,
  );
  let nextUnits =
    changedStats.length > 0
      ? units.map((unit) => (unit.battleUnitId === targetUnitId ? { ...unit, combatStats } : unit))
      : units;

  for (const change of changedStats) {
    lastEventId = recordCombatStatChange(
      context,
      targetUnitId,
      change,
      lastEventId,
      reason,
    ).eventId;
    if (change.stat === "MAXIMUM_HP") {
      // R-ACTN-03: 最大HPの上昇は変更直前のHP割合を維持するよう現在HPも増やす。
      // `APPLY_STAT_MOD(MAXIMUM_HP)`と`MODIFY_RESOURCE_CAPACITY(resource: HP)`はどちらも
      // ここで`MAXIMUM_HP`の変化へ合流するため、両者を同じ規則で扱える。変化した場合に
      // だけ呼ぶので、最大HPが変わらない再計算で現在HPが再加算されることはない。
      // R-ATM-01: 他のstatの変化を間に挟まず、最大HPの変化の直後に調整する。
      const adjusted = adjustCurrentHpToMaximumHp(
        context,
        nextUnits,
        targetUnitId,
        change.before,
        lastEventId,
      );
      nextUnits = adjusted.units;
      lastEventId = adjusted.lastEventId;
    }
  }

  // G-09（M7-002A／Issue #255）: R-STA-04の再計算契機はCombatStatだけでなく
  // AP/PP/EXゲージの上限にも等しく効く。別のフックにすると呼び出し漏れた経路で
  // だけ上限が基準へ戻らず、`createActionPoint`等の不変条件違反として後から
  // 実行時例外になるため、同じ関数から必ず続けて再合成する。
  // HP0への到達（ブレイク・戦闘不能）は、全ての変化を記録した後にここで判定する。
  const capacityResult = yield* recalculateResourceCapacitiesSteps(
    context,
    nextUnits,
    targetUnitId,
    effectActions,
    lastEventId,
    reason,
    { wasDefeated: isDefeated(target), eventsStart },
    scope.capacities,
  );
  nextUnits = capacityResult.units;
  lastEventId = capacityResult.lastEventId;

  return { units: nextUnits, lastEventId };
}

/**
 * `recalculateCombatStatsSteps`を`context.onFactEventForPassiveChain`（あれば）で同期的に
 * 駆動する薄いwrapper。`yield`が起きるのは戦術演習でHP上限低下が敵をブレイクさせた
 * ときだけなので、通常戦闘の呼び出し側は従来どおりこちらを使えばよい。
 */
export function recalculateCombatStats(
  context: RecalculateContext,
  beforeUnits: readonly BattleUnit[],
  units: readonly BattleUnit[],
  targetUnitId: BattleUnitId,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
  reason: CombatStatChangeReason,
  grant?: SingleEffectGrant,
): RecalculateCombatStatsResult {
  const steps = recalculateCombatStatsSteps(
    context,
    beforeUnits,
    units,
    targetUnitId,
    effectActions,
    parentEventId,
    reason,
    grant,
  );
  let step = steps.next();
  while (!step.done) {
    let currentUnits = step.value.units;
    if (context.onFactEventForPassiveChain !== undefined) {
      for (const event of step.value.events) {
        currentUnits = context.onFactEventForPassiveChain(event, currentUnits);
      }
    }
    step = steps.next(currentUnits);
  }
  return step.value;
}
