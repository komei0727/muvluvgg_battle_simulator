import type { ChainNotification } from "../events/marker-reduction-notice.js";
import {
  createActionPoint,
  createExtraGauge,
  createHitPoint,
  createPassivePoint,
  truncateFraction,
} from "../model/resource-gauge.js";
import {
  hasExtraGauge,
  isDefeated,
  markBreakPending,
  requireUnit,
  type BattleUnit,
} from "../model/battle-unit.js";
import { selectEffectiveInstances } from "../model/effective-effect-selector.js";
import {
  GAUGE_CAPACITY_RESOURCES,
  type GaugeCapacityResource,
  type ResourceKind,
} from "../../catalog/definitions/catalog-enums.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { EventRecorder } from "../events/event-recorder.js";
import type { ResourceCapacityChangeReason } from "../events/domain-event.js";
import type {
  ActionId,
  DomainEventId,
  ResolutionScopeId,
  SkillUseId,
} from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { ExerciseRuntime } from "../model/exercise-runtime.js";
import {
  requireResolveBreak,
  requiresBreakResolution,
  type ResolveBreakHook,
} from "../events/break-resolution.js";

/**
 * `MODIFY_RESOURCE_CAPACITY`が上限を変更できるリソースのうち、ゲージ最大値を
 * `BattleUnit`が直接持つもの。`HP`だけは上限が`combatStats.maximumHp`
 * （`MAXIMUM_HP` CombatStat）であり、`APPLY_STAT_MOD`と同じ再計算・同じ
 * `CombatStatChanged`が差分を所有するため、この一覧には含めない。
 */
const GAUGE_CAPACITY_FIELD = {
  AP: { current: "maximumAp", base: "baseMaximumAp", delta: "maximumAp" },
  PP: { current: "maximumPp", base: "baseMaximumPp", delta: "maximumPp" },
  EX_GAUGE: {
    current: "maximumExtraGauge",
    base: "baseMaximumExtraGauge",
    delta: "maximumExtraGauge",
  },
} as const satisfies Readonly<
  Record<
    GaugeCapacityResource,
    { current: keyof BattleUnit; base: keyof BattleUnit; delta: string }
  >
>;

export interface ResourceCapacityChange {
  readonly resource: GaugeCapacityResource;
  readonly before: number;
  readonly after: number;
}

export interface ComputeResourceCapacitiesResult {
  readonly maximumAp: number;
  readonly maximumPp: number;
  readonly maximumExtraGauge: number;
  /** 値が実際に変わったリソースだけを持つ（`ResourceCapacityChanged`は変化があった時だけ発行する）。 */
  readonly changedCapacities: readonly ResourceCapacityChange[];
}

/**
 * G-09（`14_Catalog定義スキーマ.md`「MODIFY_RESOURCE_CAPACITY」、M7-002A／Issue #255）:
 * `baseValue`（その resource の不変な基準上限）へ、対象が現在保持している
 * `MODIFY_RESOURCE_CAPACITY`のうちR-EFF-05で有効な効果だけを合成して現在の上限を
 * 導く純粋関数。`unit`も`effectActions`も変更しない。
 *
 * 合成規約（`operation`は`ADD`/`SET`の2種のみ。`14_Catalog定義スキーマ.md`が
 * `SET_TO_MAX`/`DISTRIBUTE`を上限変更には許可しない）:
 *
 * 1. `SET`は基準そのものを置き換える。複数有効な場合は`appliedEffects`の並び
 *    （付与順、R-EFF-01）で後のものが勝つ — `APPLY_STAT_MOD`の固定値補正のように
 *    合成できる量ではなく、互いに排他な「その値にする」指定であるため。
 * 2. `ADD`は 1 の結果へ合算する。`ADD`同士は加算のみで交換法則が成り立つため、
 *    付与順に依存しない。
 *
 * `combatStats`（R-STA-04）と同じく、常にこの不変な基準から再合成し直すことで、
 * 失効・解除時に「効果が0件なら基準へ戻る」が明示的な巻き戻し処理なしに成立する。
 */
export function composeResourceCapacity(
  baseValue: number,
  unit: BattleUnit,
  resource: ResourceKind,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
): number {
  const effective = selectEffectiveInstances(unit.appliedEffects);
  let setValue: number | undefined;
  let addTotal = 0;
  for (const effect of unit.appliedEffects) {
    if (!effective.has(effect.effectInstanceId)) {
      continue;
    }
    const definition = effectActions.get(effect.effectActionDefinitionId);
    if (
      definition === undefined ||
      definition.kind !== "MODIFY_RESOURCE_CAPACITY" ||
      definition.payload.resource !== resource
    ) {
      continue;
    }
    if (definition.payload.operation === "SET") {
      setValue = effect.magnitude;
      continue;
    }
    addTotal += effect.magnitude;
  }
  return (setValue ?? baseValue) + addTotal;
}

/**
 * AP/PP/EXゲージの現在の上限を`baseMaximum*`から再合成し、現在の`maximum*`との
 * 差分を返す。`composeResourceCapacity`の結果はゲージ最大値として使うため、
 * `createBoundedGauge`の不変条件（0以上のinteger）へ合わせて0方向へ切り捨て、
 * 0未満は0へ丸める（R-NUM-02）。`HP`の上限は`combatStats.maximumHp`であり、
 * 全精度のまま`computeCombatStats`が合成する（R-NUM-01）ためここでは扱わない。
 *
 * `resources`以外の上限は計算せず現在値を保つ。他の上限の補正が変わっていないと
 * 分かっている場合にだけ絞る。
 */
export function computeResourceCapacities(
  unit: BattleUnit,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  resources: readonly GaugeCapacityResource[] = GAUGE_CAPACITY_RESOURCES,
): ComputeResourceCapacitiesResult {
  const changedCapacities: ResourceCapacityChange[] = [];
  const next: Record<GaugeCapacityResource, number> = {
    AP: unit.maximumAp,
    PP: unit.maximumPp,
    EX_GAUGE: unit.maximumExtraGauge,
  };
  for (const resource of resources) {
    // R-CEX-01 #9: EXスキルを持たないユニットは、上限変更の効果を受けてもEXゲージを持たない。
    if (resource === "EX_GAUGE" && !hasExtraGauge(unit)) {
      continue;
    }
    const field = GAUGE_CAPACITY_FIELD[resource];
    const before = unit[field.current];
    const after = Math.max(
      0,
      truncateFraction(composeResourceCapacity(unit[field.base], unit, resource, effectActions)),
    );
    next[resource] = after;
    if (before !== after) {
      changedCapacities.push({ resource, before, after });
    }
  }
  return {
    maximumAp: next.AP,
    maximumPp: next.PP,
    maximumExtraGauge: next.EX_GAUGE,
    changedCapacities,
  };
}

/**
 * `combat-stat-recalculation-service.ts`の`RecalculateContext`と同じ形。
 * `domain/battle/effects`は`domain/battle/resolution`へ依存できない（モジュール境界、
 * `eslint.config.mjs`）ため`ResourceChangeRecordContext`を再利用できず、また
 * `combat-stat-recalculation-service.ts`は本モジュールへ依存する側であるため、
 * そこからの型輸入は循環依存になる（`madge --circular`）。構造的に同じ形を持つ。
 */
export interface ResourceCapacityRecalculateContext {
  readonly recorder: EventRecorder;
  readonly turnNumber: number;
  readonly cycleNumber: number;
  readonly actionId?: ActionId;
  readonly skillUseId?: SkillUseId;
  readonly resolutionScopeId: ResolutionScopeId;
  readonly rootEventId: DomainEventId;
  /**
   * R-TEX-03 #1: `MAXIMUM_HP`上限の低下で現在HPが0へ切り下げられる経路も「到達経路を
   * 問わない」HP0到達である。演習状態がある場合は戦闘不能ではなくブレイクとして解決する。
   */
  readonly exercise: ExerciseRuntime | undefined;
  /**
   * `exercise`とセットで注入する`BreakResolutionService`。`effects/`同士の相互import
   * （`break-resolution-service.ts`は`combat-stat-recalculation-service.ts`経由で
   * このモジュールへ依存する）を避けるため、直接importせずhookとして受け取る。
   */
  readonly resolveBreak: ResolveBreakHook | undefined;
  /**
   * ブレイク解決の各stepを、次へ進む前にPS/Memoryの即時連鎖へ渡すためのcallback
   * （`LinkedGroupCascadeContext`と同じ役割・同じ形）。generatorを自分で駆動しない
   * 呼び出し側が`recalculateResourceCapacities`（同期wrapper）を使うときに要る。
   */
  readonly onFactEventForPassiveChain?: (
    event: ChainNotification,
    units: readonly BattleUnit[],
  ) => readonly BattleUnit[];
}

export interface RecalculateResourceCapacitiesResult {
  readonly units: readonly BattleUnit[];
  readonly lastEventId: DomainEventId;
}

const CURRENT_VALUE_FIELD = {
  AP: "currentAp",
  PP: "currentPp",
  EX_GAUGE: "currentExtraGauge",
  HP: "currentHp",
} as const satisfies Readonly<Record<ResourceKind, keyof BattleUnit>>;

const RESOURCE_DELTA_FIELD = {
  AP: "ap",
  PP: "pp",
  EX_GAUGE: "extraGauge",
  HP: "hp",
} as const satisfies Readonly<Record<ResourceKind, string>>;

function withClampedCurrentValue(
  unit: BattleUnit,
  resource: ResourceKind,
  maximum: number,
  value: number,
): BattleUnit {
  switch (resource) {
    case "AP":
      return { ...unit, currentAp: createActionPoint(value, maximum) };
    case "PP":
      return { ...unit, currentPp: createPassivePoint(value, maximum) };
    case "EX_GAUGE":
      return { ...unit, currentExtraGauge: createExtraGauge(value, maximum) };
    case "HP":
      return { ...unit, currentHp: createHitPoint(value, maximum) };
  }
}

/** 上限を超えた現在値を上限まで切り下げ、`ResourceChanged`を発行する。 */
function lowerCurrentValueToMaximum(
  context: ResourceCapacityRecalculateContext,
  unit: BattleUnit,
  resource: ResourceKind,
  maximum: number,
  parentEventId: DomainEventId,
): { readonly unit: BattleUnit; readonly lastEventId: DomainEventId } {
  const { battleUnitId } = unit;
  const before = unit[CURRENT_VALUE_FIELD[resource]];
  const event = context.recorder.record({
    eventType: "ResourceChanged",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
    resolutionScopeId: context.resolutionScopeId,
    parentEventId,
    rootEventId: context.rootEventId,
    sourceUnitId: battleUnitId,
    ...(resource === "HP"
      ? { targetMaximumHp: { [battleUnitId]: unit.combatStats.maximumHp } }
      : {}),
    payload: {
      battleUnitId,
      resource,
      before,
      after: maximum,
      delta: maximum - before,
      // 上限打ち止めそのものが原因の変化であり、`RESOURCE_GAIN_MOD`のような
      // Modifierは介在しないため基礎量は最終量と一致する。
      baseDelta: maximum - before,
      reason: "EFFECT_ACTION",
      effectChangeKind: "CAPACITY_CLAMP",
      causeEventId: parentEventId,
    },
    stateDelta: {
      units: { [battleUnitId]: { [RESOURCE_DELTA_FIELD[resource]]: { before, after: maximum } } },
    },
  });
  return {
    unit: withClampedCurrentValue(unit, resource, maximum, maximum),
    lastEventId: event.eventId,
  };
}

/** 上限の再計算より前に済ませたHPの調整。HP0への到達はそれを含めた再計算全体で判定する。 */
export interface PrecedingHpAdjustment {
  readonly wasDefeated: boolean;
  /** この再計算が記録した最初のイベントの位置。 */
  readonly eventsStart: number;
}

/**
 * G-09（M7-002A／Issue #255）: R-STA-04の再計算フックのリソース上限側。
 * `recalculateCombatStats`がCombatStatを確定させた直後に、同じ契機
 * （付与・失効・解除）でAP/PP/EXゲージの上限を`baseMaximum*`から再合成し、
 * 実際に変化したリソースごとに`ResourceCapacityChanged`を発行する。
 *
 * 上限が下がった結果として現在値が可動域`[0, 新上限]`の外へ出た場合は、
 * その場で切り下げて`ResourceChanged`（`reason: EFFECT_ACTION` — 上限変更は
 * 常に`MODIFY_RESOURCE_CAPACITY` EffectAction由来であり、失効・解除もその
 * インスタンスの寿命として同じ原因に属する）を発行する。clampしないと
 * `createActionPoint`等の不変条件違反が、後続の無関係なリソース操作で初めて
 * 例外として現れてしまう。
 *
 * `HP`は上限が`MAXIMUM_HP` CombatStatであり、`computeCombatStats`が既に
 * `composeResourceCapacity`を通して合成済みのため、ここでは現在値のclampだけを
 * 行う（上限差分は`CombatStatChanged`が所有する）。clampでHPが0になった場合は
 * R-END-02に従い`UnitDefeated`も発行する。
 *
 * `resources`は上限を計算し直すゲージを絞る（省略時は全て）。現在値の切り下げは、絞った
 * 場合も全てのリソースで行う。
 */
export function* recalculateResourceCapacitiesSteps(
  context: ResourceCapacityRecalculateContext,
  units: readonly BattleUnit[],
  targetUnitId: BattleUnitId,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
  reason: ResourceCapacityChangeReason,
  precedingHpAdjustment?: PrecedingHpAdjustment,
  resources?: readonly GaugeCapacityResource[],
): Generator<
  { readonly events: readonly ChainNotification[]; readonly units: readonly BattleUnit[] },
  RecalculateResourceCapacitiesResult,
  readonly BattleUnit[] | undefined
> {
  const eventsStart =
    precedingHpAdjustment?.eventsStart ?? context.recorder.getNotifications().length;
  const target = requireUnit(units, targetUnitId);
  const { changedCapacities, ...capacities } = computeResourceCapacities(
    target,
    effectActions,
    resources,
  );
  let updated: BattleUnit = changedCapacities.length > 0 ? { ...target, ...capacities } : target;
  let lastEventId = parentEventId;

  for (const change of changedCapacities) {
    const event = context.recorder.record({
      eventType: "ResourceCapacityChanged",
      category: "FACT",
      turnNumber: context.turnNumber,
      cycleNumber: context.cycleNumber,
      ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
      ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
      resolutionScopeId: context.resolutionScopeId,
      parentEventId: lastEventId,
      rootEventId: context.rootEventId,
      sourceUnitId: targetUnitId,
      targetUnitIds: [targetUnitId],
      payload: {
        battleUnitId: targetUnitId,
        resource: change.resource,
        before: change.before,
        after: change.after,
        reason,
      },
      stateDelta: {
        units: {
          [targetUnitId]: {
            [GAUGE_CAPACITY_FIELD[change.resource].delta]: {
              before: change.before,
              after: change.after,
            },
          },
        },
      },
    });
    lastEventId = event.eventId;
  }

  // AP/PP/EXは上限が上がっても現在値を追随させない（R-ACT-04: 変化させるのは
  // 明示的なリソース操作・ターン開始回復だけ）。HPの上昇時の割合維持は呼び出し元が
  // 先に`adjustCurrentHpToMaximumHp`で済ませている。ここでは下がった場合だけ
  // 可動域へ収める。
  const wasDefeated = precedingHpAdjustment?.wasDefeated ?? isDefeated(updated);
  for (const resource of [...GAUGE_CAPACITY_RESOURCES, "HP"] as const) {
    const maximum =
      resource === "HP"
        ? truncateFraction(updated.combatStats.maximumHp)
        : updated[GAUGE_CAPACITY_FIELD[resource].current];
    const before = updated[CURRENT_VALUE_FIELD[resource]];
    if (before <= maximum) {
      continue;
    }
    const lowered = lowerCurrentValueToMaximum(context, updated, resource, maximum, lastEventId);
    updated = lowered.unit;
    lastEventId = lowered.lastEventId;
  }

  if (!wasDefeated && isDefeated(updated)) {
    // R-TEX-03: 演習の敵はここでも戦闘不能にならない。ブレイク解決が復活まで済ませた
    // 状態をそのまま返す（`units`の差し替えも解決結果が持つ）。
    if (requiresBreakResolution(context.exercise, updated)) {
      const resolveBreak = requireResolveBreak(
        context.resolveBreak,
        "resourceCapacityRecalculateContext.resolveBreak",
      );
      // R-TEX-06 #4.3: 到達を表すイベントの通知でも、HP0の敵を戦闘不能として観測させない。
      const pending = markBreakPending(updated);
      let clamped = units.map((u) => (u.battleUnitId === targetUnitId ? pending : u));
      if (context.exercise?.deferredBreaks.isDeferring !== true) {
        // 効果処理の外ではその場でブレイクを解決する。到達までの記録を先に渡し、
        // それらの候補検出を`UnitBroken`の記録より前に終える（R-ATM-01）。
        const injected = yield {
          events: context.recorder.getNotifications().slice(eventsStart),
          units: clamped,
        };
        clamped = [...(injected ?? clamped)];
      }
      // この経路の`UnitDefeated`と同じ発生源（上限を変えた効果の保持者自身）。
      // 自身を発生源にすると`sourceSelector`の照合では落ちるが（`break-deferral.ts`）、
      // R-TEX-10 #2のブレイク履歴はこの値をユニットへの帰属として公開する。現状この
      // 分岐は到達しない——Catalogの`MAXIMUM_HP` Modifierはすべて正で、最大HPが現在HPを
      // 0へ切り下げることがないためである。上限を下げる定義を追加する場合は、
      // 「敵が自分自身をブレイクした」と読める帰属になる点をここで解決すること。
      const steps = resolveBreak(targetUnitId, clamped, lastEventId, {
        sourceUnitId: targetUnitId,
      });
      // R-TEX-03 #2: 各ブレイクstepを駆動側へ返し、撃破トリガーを解除より前に
      // 解決させる（ローカルに消費し切ると順序が逆転する）。
      let step = steps.next();
      while (!step.done) {
        const injected = yield { events: step.value.events, units: step.value.units };
        step = steps.next(injected ?? step.value.units);
      }
      return { units: step.value.units, lastEventId: step.value.lastEventId };
    }
    const event = context.recorder.record({
      eventType: "UnitDefeated",
      category: "FACT",
      turnNumber: context.turnNumber,
      cycleNumber: context.cycleNumber,
      ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
      ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
      resolutionScopeId: context.resolutionScopeId,
      parentEventId: lastEventId,
      rootEventId: context.rootEventId,
      sourceUnitId: targetUnitId,
      targetUnitIds: [targetUnitId],
      payload: { unitId: targetUnitId, causeEventId: lastEventId },
    });
    lastEventId = event.eventId;
  }

  return {
    units:
      updated === target
        ? units
        : units.map((u) => (u.battleUnitId === targetUnitId ? updated : u)),
    lastEventId,
  };
}

/**
 * `MODIFY_RESOURCE_CAPACITY.raiseCurrent`: 付与前後で上限が実際に増えた分だけ
 * 現在値を増やし、`ResourceChanged`（`reason: EFFECT_ACTION`）を発行する。発生源は
 * 上限切り下げと同じく保持者自身とする — Memory由来の付与には付与者ユニットが
 * 存在しない（R-MEM-04）ため、付与者へ帰属させることができない。
 */
export function raiseCurrentResourceByCapacityIncrease(
  context: ResourceCapacityRecalculateContext,
  beforeUnits: readonly BattleUnit[],
  units: readonly BattleUnit[],
  targetUnitId: BattleUnitId,
  resource: GaugeCapacityResource,
  parentEventId: DomainEventId,
): RecalculateResourceCapacitiesResult {
  const field = GAUGE_CAPACITY_FIELD[resource].current;
  const target = requireUnit(units, targetUnitId);
  const increase = target[field] - requireUnit(beforeUnits, targetUnitId)[field];
  const before = target[CURRENT_VALUE_FIELD[resource]];
  const after = Math.min(target[field], before + Math.max(0, increase));
  if (after === before) {
    return { units, lastEventId: parentEventId };
  }
  const updated = withClampedCurrentValue(target, resource, target[field], after);
  const event = context.recorder.record({
    eventType: "ResourceChanged",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
    resolutionScopeId: context.resolutionScopeId,
    parentEventId,
    rootEventId: context.rootEventId,
    sourceUnitId: targetUnitId,
    payload: {
      battleUnitId: targetUnitId,
      resource,
      before,
      after,
      delta: after - before,
      baseDelta: after - before,
      reason: "EFFECT_ACTION",
      effectChangeKind: "CAPACITY_INCREASE",
      causeEventId: parentEventId,
    },
    stateDelta: {
      units: { [targetUnitId]: { [RESOURCE_DELTA_FIELD[resource]]: { before, after } } },
    },
  });
  return {
    units: units.map((u) => (u.battleUnitId === targetUnitId ? updated : u)),
    lastEventId: event.eventId,
  };
}

/**
 * R-ACTN-03「最大HPの上昇」: 最大HPが上がったとき、変更直前のHP割合を維持するよう
 * 現在HPを増やし、`ResourceChanged`（`reason: EFFECT_ACTION`、発生源は保持者自身）を
 * 発行する。割合の分子・分母はゲージとしての整数最大HP（R-NUM-02の切り捨て）を使い、
 * 増加後の現在HPも切り捨てる。回復ではないため回復補正・回復を契機とするPSの対象外で、
 * 戦闘不能（現在HP0）のユニットはこの増加で復活しない。上限が下がる場合は
 * `recalculateResourceCapacitiesSteps`の切り下げだけを行い、割合では縮めない。
 */
function raiseCurrentHpByMaximumHpIncrease(
  context: ResourceCapacityRecalculateContext,
  units: readonly BattleUnit[],
  targetUnitId: BattleUnitId,
  previousMaximumHp: number,
  parentEventId: DomainEventId,
): RecalculateResourceCapacitiesResult {
  const target = requireUnit(units, targetUnitId);
  const previousMaximum = truncateFraction(previousMaximumHp);
  const maximum = truncateFraction(target.combatStats.maximumHp);
  const before = target.currentHp;
  if (before <= 0 || previousMaximum <= 0 || maximum <= previousMaximum) {
    return { units, lastEventId: parentEventId };
  }
  // 演習の敵は最大HPが大きく、積が2^53を超えうるため整数演算で切り捨てる。
  const scaled = Number((BigInt(before) * BigInt(maximum)) / BigInt(previousMaximum));
  const after = Math.min(maximum, scaled);
  if (after <= before) {
    return { units, lastEventId: parentEventId };
  }
  const updated = withClampedCurrentValue(target, "HP", maximum, after);
  const event = context.recorder.record({
    eventType: "ResourceChanged",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
    resolutionScopeId: context.resolutionScopeId,
    parentEventId,
    rootEventId: context.rootEventId,
    sourceUnitId: targetUnitId,
    targetMaximumHp: { [targetUnitId]: target.combatStats.maximumHp },
    payload: {
      battleUnitId: targetUnitId,
      resource: "HP",
      before,
      after,
      delta: after - before,
      baseDelta: after - before,
      reason: "EFFECT_ACTION",
      effectChangeKind: "HP_RATIO_PRESERVATION",
      causeEventId: parentEventId,
    },
    stateDelta: {
      units: { [targetUnitId]: { [RESOURCE_DELTA_FIELD.HP]: { before, after } } },
    },
  });
  return {
    units: units.map((u) => (u.battleUnitId === targetUnitId ? updated : u)),
    lastEventId: event.eventId,
  };
}

/**
 * R-ATM-01「最大HPの変化と現在HPの調整」: 最大HPの変化を記録した直後に呼び、上昇なら割合維持の
 * 増加、低下なら切り下げを行う。最大HPの変化と一体の調整なので、間に他の変化を挟まない。
 */
export function adjustCurrentHpToMaximumHp(
  context: ResourceCapacityRecalculateContext,
  units: readonly BattleUnit[],
  targetUnitId: BattleUnitId,
  previousMaximumHp: number,
  parentEventId: DomainEventId,
): RecalculateResourceCapacitiesResult {
  const target = requireUnit(units, targetUnitId);
  const maximum = truncateFraction(target.combatStats.maximumHp);
  if (target.currentHp <= maximum) {
    return raiseCurrentHpByMaximumHpIncrease(
      context,
      units,
      targetUnitId,
      previousMaximumHp,
      parentEventId,
    );
  }
  const { unit, lastEventId } = lowerCurrentValueToMaximum(
    context,
    target,
    "HP",
    maximum,
    parentEventId,
  );
  return { units: units.map((u) => (u.battleUnitId === targetUnitId ? unit : u)), lastEventId };
}

/**
 * `recalculateResourceCapacitiesSteps`を`context.onFactEventForPassiveChain`（あれば）で
 * 同期的に駆動する薄いwrapper。通常戦闘では一度も`yield`しないため、演習以外の
 * 呼び出し側は従来どおりこちらを使えばよい。
 */
export function recalculateResourceCapacities(
  context: ResourceCapacityRecalculateContext,
  units: readonly BattleUnit[],
  targetUnitId: BattleUnitId,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
  parentEventId: DomainEventId,
  reason: ResourceCapacityChangeReason,
): RecalculateResourceCapacitiesResult {
  const steps = recalculateResourceCapacitiesSteps(
    context,
    units,
    targetUnitId,
    effectActions,
    parentEventId,
    reason,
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
