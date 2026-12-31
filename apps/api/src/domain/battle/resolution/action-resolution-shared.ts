import { hasExtraGauge, type BattleUnit } from "../model/battle-unit.js";
import { selectEffectiveInstances } from "../model/effective-effect-selector.js";
import {
  createActionPoint,
  createExtraGauge,
  createPassivePoint,
  increaseExtraGaugeWithOverflow,
  truncateFraction,
} from "../model/resource-gauge.js";
import type {
  ActionId,
  DomainEventId,
  ResolutionScopeId,
  SkillUseId,
} from "../../shared/event-ids.js";
import type { EventRecorder } from "../events/event-recorder.js";
import type {
  BattleDomainEvent,
  BattleDomainEventType,
  ResourceChangeCause,
} from "../events/domain-event.js";
import type { ResourceKind } from "../../catalog/definitions/catalog-enums.js";
import { DomainValidationError } from "../../shared/errors.js";
import type { BattleUnitId } from "../../shared/ids.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { ResourceGainSource } from "../../catalog/definitions/effect-action-payload.js";

/** WAIT・AS/EX使用・チャージ開始・チャージ発動のすべてで共有される1行動の解決結果。呼び出し側（`resolveActionPhase`）が`ActionReservationRemoved`を同じ解決スコープへ連鎖させるために使う。 */
export interface ActionResolutionResult {
  readonly units: readonly BattleUnit[];
  readonly actionScope: ResolutionScopeId;
  readonly rootEventId: DomainEventId;
  readonly completedEventId: DomainEventId;
}

export type ResolvableEffectiveActionType = "AS" | "EX" | "WAIT" | "CHARGE_RELEASE";

/**
 * `finalizeAction`が必要とする`PassiveActivationRuntime`の最小面。
 * `passive-activation-service.ts`が当モジュールへ依存しているため、具象クラスを
 * importすると循環依存になる。
 */
export interface ResolutionScopeFinalizer {
  finalizeResolutionScope(completedEventId: DomainEventId): {
    readonly units: readonly BattleUnit[];
  };
}

/**
 * 行動解決の共通エピローグ。`06_戦闘状態遷移.md`のCOMPLETING順序では
 * `ActionCompleted`とそのPS連鎖をすべて解決した後にスコープを終了するため、
 * `finalizeResolutionScope`（`resetScope: "RESOLUTION_SCOPE"`のcounter破棄・
 * `RuntimeCounterReset`発行）は`recordActionCompletion`より後で呼び出す。
 * `recordActionCompletion`の`onFactEventForPassiveChain`が内部の各イベントで
 * `passiveRuntime`を同期済みのため、ここでの追加同期は不要。
 */
export function finalizeAction(
  passiveRuntime: ResolutionScopeFinalizer,
  completion: { readonly completedEventId: DomainEventId },
  actionScope: ResolutionScopeId,
  rootEventId: DomainEventId,
): ActionResolutionResult {
  const { units } = passiveRuntime.finalizeResolutionScope(completion.completedEventId);
  return { units, actionScope, rootEventId, completedEventId: completion.completedEventId };
}

export function requireUnit(units: readonly BattleUnit[], id: BattleUnitId): BattleUnit {
  const unit = units.find((candidate) => candidate.battleUnitId === id);
  if (unit === undefined) {
    throw new DomainValidationError("battleUnitId", `references an unknown BattleUnitId: "${id}"`);
  }
  return unit;
}

export function consumeAp(
  units: readonly BattleUnit[],
  actorUnitId: BattleUnitId,
  amount: number,
): readonly BattleUnit[] {
  return units.map((unit) =>
    unit.battleUnitId === actorUnitId
      ? { ...unit, currentAp: createActionPoint(unit.currentAp - amount, unit.maximumAp) }
      : unit,
  );
}

/** R-ACT-03（EX行）: APは消費せず、EXゲージを全量消費する。 */
export function consumeExGaugeFully(
  units: readonly BattleUnit[],
  actorUnitId: BattleUnitId,
): readonly BattleUnit[] {
  return units.map((unit) =>
    unit.battleUnitId === actorUnitId
      ? { ...unit, currentExtraGauge: createExtraGauge(0, unit.maximumExtraGauge) }
      : unit,
  );
}

/** R-PS-05 #2: PSのPP消費（AS/EXの`consumeAp`と対称）。 */
export function consumePp(
  units: readonly BattleUnit[],
  actorUnitId: BattleUnitId,
  amount: number,
): readonly BattleUnit[] {
  return units.map((unit) =>
    unit.battleUnitId === actorUnitId
      ? { ...unit, currentPp: createPassivePoint(unit.currentPp - amount, unit.maximumPp) }
      : unit,
  );
}

export interface ExGaugeIncreaseApplication {
  readonly units: readonly BattleUnit[];
  readonly before: number;
  readonly after: number;
  /** M7-002（Issue #185）: Modifier適用前・capacity適用前の基礎量（`ResourceChanged.baseDelta`）。 */
  readonly baseDelta: number;
  /** Modifier適用後・capacity適用前の要求増加量（Modifier不在なら`baseDelta`と同値）。 */
  readonly requestedAmount: number;
  readonly discardedAmount: number;
}

/**
 * G-05（`14_Catalog定義スキーマ.md`、M7-002/Issue #185）: 対象が保持する
 * 有効な`APPLY_RESOURCE_GAIN_MOD`（`resource`が一致し、`gainSources`を宣言していれば
 * 今回の獲得経路`source`を含むものだけ）の`rateDelta`
 * （付与時点で評価済み、`AppliedEffect.magnitude`）を合算する。重複なし
 * （`NON_STACKABLE`）は同種の最強1件だけを数える（R-EFF-05）。
 */
export function composeResourceGainRate(
  unit: BattleUnit,
  resource: ResourceKind,
  source: ResourceGainSource,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
): number {
  const applicable = unit.appliedEffects.filter((effect) => {
    const definition = effectActions.get(effect.effectActionDefinitionId);
    return (
      definition !== undefined &&
      definition.kind === "APPLY_RESOURCE_GAIN_MOD" &&
      definition.payload.resource === resource &&
      (definition.payload.gainSources === undefined ||
        definition.payload.gainSources.includes(source))
    );
  });
  const effective = selectEffectiveInstances(applicable);
  return applicable
    .filter((effect) => effective.has(effect.effectInstanceId))
    .reduce((sum, effect) => sum + effect.magnitude, 0);
}

/**
 * R-HEAL-02（M7-005、Issue #184）: 対象が保持する有効な`APPLY_HEALING_MOD`のうち
 * `direction`が一致するものだけの補正値（付与時点で評価済み、
 * `AppliedEffect.magnitude`）を符号付き割合として合算する。stackingは`STACKABLE`のみなので、
 * 保持している全インスタンスが常に有効（R-EFF-05の最強選択は行わない）。
 * 呼び出し側（`heal-application-service.ts`）が回復者の`OUTGOING`と対象の`INCOMING`を
 * 合算し、`1 + 合計`を倍率として（0未満は0に丸めて）適用する。
 */
export function composeHealingRate(
  unit: BattleUnit,
  direction: "OUTGOING" | "INCOMING",
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
): number {
  return unit.appliedEffects
    .filter((effect) => {
      const definition = effectActions.get(effect.effectActionDefinitionId);
      return (
        definition !== undefined &&
        definition.kind === "APPLY_HEALING_MOD" &&
        definition.payload.direction === direction
      );
    })
    .reduce((sum, effect) => sum + effect.magnitude, 0);
}

/**
 * R-ACT-03: AS/PS/待機の消費量と同量だけEXゲージを増やす（超過分は打ち止め）。
 * M7-002（Issue #185）: `resourceGainRate`（対象ユニットに有効な`RESOURCE_GAIN_MOD`
 * の合成済み倍率、未指定なら0）を`amount`（基礎量）へ`amount * (1 + rate)`で
 * 適用してから、`increaseExtraGaugeWithOverflow`（内部で最終的に1回だけ切り捨てる
 * — R-NUM-02）へ渡す。
 */
export function increaseExGauge(
  units: readonly BattleUnit[],
  actorUnitId: BattleUnitId,
  amount: number,
  resourceGainRate = 0,
): ExGaugeIncreaseApplication {
  const actor = requireUnit(units, actorUnitId);
  // `composeResourceGainRate`は保持中の重複ありのインスタンスをすべて合算するため、
  // 負のrateが複数重なると合成後の`resourceGainRate`が
  // -100%を下回りうる（R-FRM-03で同一UnitDefinitionの複数編成が許容されるためproduction到達可能）。
  // このAPI自体は「EXゲージ増加」（R-ACT-03）であり、Modifierは増加量を0まで減衰させられるが、
  // 既存ゲージを減少させる経路ではないため、合成後の要求量を0で floor する。
  const rawRequestedAmount = Math.max(0, amount * (1 + resourceGainRate));
  const result = increaseExtraGaugeWithOverflow(
    actor.currentExtraGauge,
    rawRequestedAmount,
    actor.maximumExtraGauge,
  );
  // R-NUM-02: truncate exactly once, here, at the final application boundary.
  // `result.discardedAmount` is derived from the untruncated `rawRequestedAmount`
  // and would otherwise disagree with the already-truncated `after`/`before`
  // (`requestedAmount === actualAmount + discardedAmount` must hold exactly).
  const requestedAmount = truncateFraction(rawRequestedAmount);
  const actualAmount = result.gauge - actor.currentExtraGauge;
  return {
    units: units.map((unit) =>
      unit.battleUnitId === actorUnitId ? { ...unit, currentExtraGauge: result.gauge } : unit,
    ),
    before: actor.currentExtraGauge,
    after: result.gauge,
    baseDelta: amount,
    requestedAmount,
    discardedAmount: requestedAmount - actualAmount,
  };
}

export interface ResourceChangeRecordContext {
  readonly recorder: EventRecorder;
  readonly turnNumber: number;
  readonly cycleNumber: number;
  readonly actionId?: ActionId;
  readonly resolutionScopeId: ResolutionScopeId;
  readonly rootEventId: DomainEventId;
  /** 同じSkillUseに属するイベントは同じSkillUseIdを持つ契約（PSも1つのSkillUse）。呼び出し側が採番済みの場合だけ渡す。 */
  readonly skillUseId?: SkillUseId;
}

/**
 * R-ACT-04: 変化後に`ResourceChanged`を発行する（変化量0では発行しない）。
 * 戻り値は次のイベントが繋ぐべき`parentEventId`（変化が無ければ引数の
 * `parentEventId`をそのまま返す）。
 *
 * M7-002（Issue #185）: `baseDelta`（Modifier適用前・capacity適用前の基礎量）を
 * 呼び出し側から受け取る — `RESOURCE_GAIN_MOD`が影響しない消費・回復では
 * 呼び出し側が`after - before`をそのまま渡す（`baseDelta === delta`）。
 */
export function recordResourceChangeIfAny(
  context: ResourceChangeRecordContext,
  actorUnitId: BattleUnitId,
  resource: ResourceKind,
  before: number,
  after: number,
  baseDelta: number,
  cause: ResourceChangeCause,
  parentEventId: DomainEventId,
  causeEventId: DomainEventId,
  /** HPの変化でだけ必須の、発生時点の最大HP。 */
  maximumHp?: number,
): DomainEventId {
  return recordResourceChange(
    context,
    actorUnitId,
    resource,
    before,
    after,
    baseDelta,
    cause,
    parentEventId,
    causeEventId,
    maximumHp,
  ).lastEventId;
}

/** 記録の結果。`event`は新しく発行したイベントで、変化が無ければ持たない。 */
export interface RecordedChange<Type extends BattleDomainEventType> {
  readonly lastEventId: DomainEventId;
  readonly event?: Extract<BattleDomainEvent, { eventType: Type }>;
}

/** `recordResourceChangeIfAny`のうち、発行したイベントを直ちに使う呼び出し側のための形。 */
export function recordResourceChange(
  context: ResourceChangeRecordContext,
  actorUnitId: BattleUnitId,
  resource: ResourceKind,
  before: number,
  after: number,
  baseDelta: number,
  cause: ResourceChangeCause,
  parentEventId: DomainEventId,
  causeEventId: DomainEventId,
  /** HPの変化でだけ必須の、発生時点の最大HP。 */
  maximumHp?: number,
): RecordedChange<"ResourceChanged"> {
  if (before === after) {
    return { lastEventId: parentEventId };
  }
  const field =
    resource === "AP" ? "ap" : resource === "PP" ? "pp" : resource === "HP" ? "hp" : "extraGauge";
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
    sourceUnitId: actorUnitId,
    ...(maximumHp !== undefined ? { targetMaximumHp: { [actorUnitId]: maximumHp } } : {}),
    payload: {
      battleUnitId: actorUnitId,
      resource,
      before,
      after,
      delta: after - before,
      baseDelta,
      ...cause,
      causeEventId,
    },
    stateDelta: { units: { [actorUnitId]: { [field]: { before, after } } } },
  });
  return { lastEventId: event.eventId, event };
}

/**
 * R-ACT-03: EX最大値超過分を破棄した時（超過が無ければ発行しない）。
 * M7-002（Issue #185）: `baseDelta`（Modifier適用前・capacity適用前の基礎量）を
 * payloadへ保持する — `ResourceChanged`が発行されない（`delta`が0の）打ち止め
 * でも、このイベントが唯一の一次情報源として`baseDelta`を保持し続ける。
 */
export function recordExtraGaugeOverflowDiscardedIfAny(
  context: ResourceChangeRecordContext,
  actorUnitId: BattleUnitId,
  baseDelta: number,
  requestedAmount: number,
  actualAmount: number,
  discardedAmount: number,
  parentEventId: DomainEventId,
): DomainEventId {
  if (discardedAmount <= 0) {
    return parentEventId;
  }
  const event = context.recorder.record({
    eventType: "ExtraGaugeOverflowDiscarded",
    category: "DIAGNOSTIC",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    ...(context.skillUseId !== undefined ? { skillUseId: context.skillUseId } : {}),
    resolutionScopeId: context.resolutionScopeId,
    parentEventId,
    rootEventId: context.rootEventId,
    sourceUnitId: actorUnitId,
    payload: {
      battleUnitId: actorUnitId,
      baseDelta,
      requestedAmount,
      actualAmount,
      discardedAmount,
    },
  });
  return event.eventId;
}

/** 1回の消費と、それに伴うEXゲージ獲得。状態へ反映済みで、記録はまだしていない。 */
export interface ResourcePayment {
  readonly units: readonly BattleUnit[];
  readonly before: BattleUnit;
  readonly after: BattleUnit;
  /** 消費だけを反映した使用者。記録する消費と獲得の境目になる。 */
  readonly afterCost: BattleUnit;
  readonly resource: "AP" | "PP" | "EX_GAUGE";
  readonly exGain?: ExGaugeIncreaseApplication;
}

export interface PaymentCost {
  /** `EX_GAUGE`は`amount`によらず全量を消費する（R-ACT-03）。 */
  readonly resource: "AP" | "PP" | "EX_GAUGE";
  readonly amount: number;
}

/**
 * R-ACT-03 / R-ACT-04: 消費とEXゲージ獲得を一組で確定する。記録と連鎖はこの後に行うため、
 * 行動開始・PS発動への反応は必ず両方を反映した状態を観測する。
 */
export function payResources(
  units: readonly BattleUnit[],
  actorUnitId: BattleUnitId,
  cost: PaymentCost,
  /** EXゲージの獲得経路。獲得の無い消費（EX・無消費の待機）では渡さない。 */
  gainSource: ResourceGainSource | undefined,
  effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>,
): ResourcePayment {
  const { resource, amount } = cost;
  const paid =
    resource === "EX_GAUGE"
      ? consumeExGaugeFully(units, actorUnitId)
      : resource === "PP"
        ? consumePp(units, actorUnitId, amount)
        : consumeAp(units, actorUnitId, amount);
  const before = requireUnit(units, actorUnitId);
  const afterCost = requireUnit(paid, actorUnitId);
  // R-CEX-01 #9: EXゲージを持たないユニットは獲得自体を試みず、超過破棄も記録しない。
  if (gainSource === undefined || !hasExtraGauge(afterCost)) {
    return { units: paid, before, afterCost, after: afterCost, resource };
  }
  const exGain = increaseExGauge(
    paid,
    actorUnitId,
    amount,
    composeResourceGainRate(afterCost, "EX_GAUGE", gainSource, effectActions),
  );
  return {
    units: exGain.units,
    before,
    afterCost,
    after: requireUnit(exGain.units, actorUnitId),
    resource,
    exGain,
  };
}

export interface RecordedPayment {
  /** 発行した`ResourceChanged`（消費 → 獲得）。変化量0のものは含まない。 */
  readonly events: readonly BattleDomainEvent[];
  readonly lastEventId: DomainEventId;
}

/**
 * R-ACT-04: 確定済みの消費 → EXゲージ獲得 → 超過破棄を記録する。消費は`causeEventId`
 * （行動開始、またはPSの契機）の子、獲得と超過破棄は消費の子になる。獲得が全量破棄されて
 * `ResourceChanged`が出なくても、超過破棄の親は消費のままである。
 */
export function recordPayment(
  context: ResourceChangeRecordContext,
  payment: ResourcePayment,
  reason: "SKILL_COST" | "WAIT_COST",
  causeEventId: DomainEventId,
): RecordedPayment {
  const { before, afterCost, resource, exGain } = payment;
  const actorUnitId = before.battleUnitId;
  const levelOf = (unit: BattleUnit): number =>
    resource === "AP"
      ? unit.currentAp
      : resource === "PP"
        ? unit.currentPp
        : unit.currentExtraGauge;
  const consumed = recordResourceChange(
    context,
    actorUnitId,
    resource,
    levelOf(before),
    levelOf(afterCost),
    levelOf(afterCost) - levelOf(before),
    { reason },
    causeEventId,
    causeEventId,
  );
  if (exGain === undefined) {
    return { events: eventsOf(consumed), lastEventId: consumed.lastEventId };
  }
  const gained = recordResourceChange(
    context,
    actorUnitId,
    "EX_GAUGE",
    exGain.before,
    exGain.after,
    exGain.baseDelta,
    { reason: "EX_GAIN" },
    consumed.lastEventId,
    causeEventId,
  );
  const overflowEventId = recordExtraGaugeOverflowDiscardedIfAny(
    context,
    actorUnitId,
    exGain.baseDelta,
    exGain.requestedAmount,
    exGain.after - exGain.before,
    exGain.discardedAmount,
    consumed.lastEventId,
  );
  return {
    events: [...eventsOf(consumed), ...eventsOf(gained)],
    lastEventId: exGain.discardedAmount > 0 ? overflowEventId : gained.lastEventId,
  };
}

function eventsOf(change: RecordedChange<"ResourceChanged">): readonly BattleDomainEvent[] {
  return change.event === undefined ? [] : [change.event];
}
