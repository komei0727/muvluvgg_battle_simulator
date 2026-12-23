import { requireUnit } from "./action-resolution-shared.js";
import { selectEffectiveInstances } from "../model/effective-effect-selector.js";
import { toEffectSnapshot } from "../events/state-delta.js";
import type { BattleDefinitions } from "../model/battle-definitions.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { BattleDomainEvent } from "../events/domain-event.js";
import type { EventRecorder } from "../events/event-recorder.js";
import type {
  ActionId,
  DomainEventId,
  ResolutionScopeId,
  SkillUseId,
} from "../../shared/event-ids.js";
import type { RecordedTriggerEvent } from "../triggering/trigger-event.js";
import {
  applyMatchedRuntimeCounterUpdate,
  matchRuntimeCounterUpdates,
} from "../triggering/runtime-counter-matcher.js";
import {
  applyMatchedEffectRuntimeCounterUpdate,
  matchEffectRuntimeCounterUpdates,
} from "../triggering/runtime-counter-effect-matcher.js";
import {
  applyMatchedEffectSequenceRuntimeCounterUpdate,
  matchEffectSequenceRuntimeCounterUpdates,
  type ActiveEffectSequenceResolution,
} from "../triggering/effect-sequence-runtime-counter-matcher.js";

/**
 * 3スコープのカウンター更新が発行する`RuntimeCounterChanged`に共通する因果関係と、
 * 解決スコープの最新状態。`resolveChild`（候補連鎖の解決）が盤面を変えるため、
 * 更新のたびに`getUnits`で読み直す。
 */
export interface RuntimeCounterUpdateContext {
  readonly recorder: EventRecorder;
  readonly turnNumber: number;
  readonly cycleNumber: number;
  readonly actionId?: ActionId;
  readonly resolutionScopeId: ResolutionScopeId;
  readonly rootEventId: DomainEventId;
  getUnits(): readonly BattleUnit[];
  setUnits(units: readonly BattleUnit[]): void;
}

/**
 * `R-EFF-11`の`AppliedEffect`スコープ: `event`に一致する各効果インスタンス自身の
 * `duration.definition.counterUpdates`を更新し、`RuntimeCounterChanged`
 * （`scope: APPLIED_EFFECT`、`effectInstanceId`）を発行する。特殊失効（R-EFF-08）より先に
 * 呼ぶ — その評価が更新後の値を読むため。
 *
 * 1件記録するたびに`resolveChild`でその候補連鎖を終えてから次のエントリへ進む。先に全件を
 * 確定させると、最初の更新が誘発したPSが後続の効果を解除・変更しても、古い`before`/`after`の
 * まま記録してしまう。
 *
 * 同じ`event`での二重更新は`processedEventIds`で防ぐ（加算は冪等でない）。`causingSkillUseId`は
 * 原因イベントのもので、行動外のトップレベルイベントに由来する場合は持たない。
 *
 * 効果インスタンスの失効がcounterの破棄を兼ねるため`RuntimeCounterReset`は発行しない。
 * `stateDelta`は`effects[instanceId]`のスナップショット差し替えで表し、`before`は更新前の
 * 実際の`AppliedEffect`から導く — `applyEffectDeltas`が構造の完全一致で検証するため、
 * `counters`キーの有無まで実状態と一致させる必要がある。
 */
export function applyEffectRuntimeCounterUpdates(
  context: RuntimeCounterUpdateContext,
  processedEventIds: Set<DomainEventId>,
  event: RecordedTriggerEvent,
  eventId: DomainEventId,
  causingSkillUseId: SkillUseId | undefined,
  resolveChild: (recorded: BattleDomainEvent) => void,
): void {
  if (processedEventIds.has(eventId)) {
    return;
  }
  processedEventIds.add(eventId);

  const matched = matchEffectRuntimeCounterUpdates(context.getUnits(), event);
  for (const entry of matched) {
    const holderBefore = requireUnit(context.getUnits(), entry.battleUnitId);
    const effectBefore = holderBefore.appliedEffects.find(
      (effect) => effect.effectInstanceId === entry.effectInstanceId,
    );
    const result = applyMatchedEffectRuntimeCounterUpdate(entry, context.getUnits(), event);
    context.setUnits(result.units);
    const change = result.change;
    if (change === undefined) {
      continue;
    }

    const holderAfter = requireUnit(context.getUnits(), change.battleUnitId);
    const effectAfter = holderAfter.appliedEffects.find(
      (effect) => effect.effectInstanceId === change.effectInstanceId,
    )!;
    const isEffective = selectEffectiveInstances(
      holderAfter.appliedEffects.map((effect) => ({
        effectInstanceId: effect.effectInstanceId,
        kindKey: effect.kindKey,
        duplicate: effect.duplicate,
        magnitude: effect.magnitude,
      })),
    ).has(change.effectInstanceId);
    const beforeSnapshot = toEffectSnapshot(effectBefore!, isEffective);
    const afterSnapshot = toEffectSnapshot(effectAfter, isEffective);

    const recorded = context.recorder.record({
      eventType: "RuntimeCounterChanged",
      category: "FACT",
      turnNumber: context.turnNumber,
      cycleNumber: context.cycleNumber,
      ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
      ...(causingSkillUseId !== undefined ? { skillUseId: causingSkillUseId } : {}),
      resolutionScopeId: context.resolutionScopeId,
      parentEventId: eventId,
      rootEventId: context.rootEventId,
      sourceUnitId: change.battleUnitId,
      payload: {
        ownerUnitId: change.battleUnitId,
        scope: "APPLIED_EFFECT",
        counter: change.counter,
        effectInstanceId: change.effectInstanceId,
        before: change.before,
        after: change.after,
        carry: change.carry,
        valueChanged: change.valueChanged,
      },
      stateDelta: {
        units: {
          [change.battleUnitId]: {
            effects: {
              [change.effectInstanceId]: {
                before: beforeSnapshot,
                after: afterSnapshot,
              },
            },
          },
        },
      },
    });

    resolveChild(recorded);
  }
}

/**
 * `R-EFF-11`の`EffectSequence`スコープ: 進行中の各EffectSequence解決
 * （`activeEffectSequenceResolutions`）が宣言するcounterUpdatesのうち、`event`に一致するものを
 * 更新し、`RuntimeCounterChanged`（`scope: EFFECT_SEQUENCE`）を発行する。順序・1件ずつの解決・
 * 二重更新の防止は`applyEffectRuntimeCounterUpdates`と同じ。`processedEventIds`は
 * スコープごとに独立したSetを渡す（同じイベントが両方の更新契機になり得る）。
 *
 * `activeEffectSequenceResolutions`の登録・削除は解決スコープのライフサイクル管理側が行う。
 */
export function applyEffectSequenceRuntimeCounterUpdates(
  context: RuntimeCounterUpdateContext,
  processedEventIds: Set<DomainEventId>,
  activeEffectSequenceResolutions: ReadonlyMap<SkillUseId, ActiveEffectSequenceResolution>,
  event: RecordedTriggerEvent,
  eventId: DomainEventId,
  resolveChild: (recorded: BattleDomainEvent) => void,
): void {
  if (processedEventIds.has(eventId)) {
    return;
  }
  processedEventIds.add(eventId);

  const matched = matchEffectSequenceRuntimeCounterUpdates(
    activeEffectSequenceResolutions,
    context.getUnits(),
    event,
  );
  for (const entry of matched) {
    const result = applyMatchedEffectSequenceRuntimeCounterUpdate(entry, context.getUnits(), event);
    context.setUnits(result.units);
    const change = result.change;
    if (change === undefined) {
      continue;
    }

    const carryChanged = change.carry !== change.carryBefore;
    const recorded = context.recorder.record({
      eventType: "RuntimeCounterChanged",
      category: "FACT",
      turnNumber: context.turnNumber,
      cycleNumber: context.cycleNumber,
      ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
      skillUseId: change.skillUseId,
      resolutionScopeId: context.resolutionScopeId,
      parentEventId: eventId,
      rootEventId: context.rootEventId,
      sourceUnitId: change.actorUnitId,
      payload: {
        ownerUnitId: change.actorUnitId,
        scope: "EFFECT_SEQUENCE",
        counter: change.counter,
        skillDefinitionId: change.skillDefinitionId,
        before: change.before,
        after: change.after,
        carry: change.carry,
        valueChanged: change.valueChanged,
      },
      stateDelta: {
        units: {
          [change.actorUnitId]: {
            // エントリを初めて作った更新は値が0のままでも公開値の差分を持つ。
            ...(change.valueChanged || change.valueEntryCreated
              ? {
                  effectSequenceCounters: {
                    [change.skillUseId]: {
                      [change.counter]: { before: change.before, after: change.after },
                    },
                  },
                }
              : {}),
            ...(carryChanged
              ? {
                  effectSequenceCounterCarry: {
                    [change.skillUseId]: {
                      [change.counter]: {
                        before: change.carryBefore,
                        after: change.carry === 0 ? undefined : change.carry,
                      },
                    },
                  },
                }
              : {}),
          },
        },
      },
    });

    resolveChild(recorded);
  }
}

/**
 * `R-EFF-11`の`SkillRuntime`スコープ: `causingEvent`に一致する更新定義を適用し、
 * `RuntimeCounterChanged`を1件記録するたびに`yield`する。呼び出し側はその候補連鎖を終えて
 * から再開する。
 *
 * 更新定義の集合と順序は`causingEvent`直後の盤面から一度だけ確定し、以降の連鎖で追加・除外
 * しない。各エントリの`before`/`after`/`carry`だけは適用時点の最新状態から計算する —
 * 確定時の値を使うと、先行する更新の連鎖が加えた変更を古い値で上書きしてしまう。
 */
export function* skillRuntimeCounterUpdateSteps(
  context: RuntimeCounterUpdateContext,
  definitions: BattleDefinitions,
  causingEvent: RecordedTriggerEvent,
  skillUseId?: SkillUseId,
): Generator<BattleDomainEvent, void, unknown> {
  const matched = matchRuntimeCounterUpdates({
    event: causingEvent,
    units: context.getUnits(),
    unitDefinitions: definitions.unitDefinitions,
    skillDefinitions: definitions.skillDefinitions,
    ...(definitions.memoriesBySide !== undefined
      ? { memoriesBySide: definitions.memoriesBySide }
      : {}),
  });
  for (const entry of matched) {
    const result = applyMatchedRuntimeCounterUpdate(entry, context.getUnits(), causingEvent);
    context.setUnits(result.units);
    const change = result.change;
    if (change === undefined) {
      continue;
    }

    const carryChanged = change.carry !== change.carryBefore;
    const recorded = context.recorder.record({
      eventType: "RuntimeCounterChanged",
      category: "FACT",
      turnNumber: context.turnNumber,
      cycleNumber: context.cycleNumber,
      ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
      ...(skillUseId !== undefined ? { skillUseId } : {}),
      resolutionScopeId: context.resolutionScopeId,
      parentEventId: causingEvent.eventId,
      rootEventId: context.rootEventId,
      sourceUnitId: change.ownerUnitId,
      // Q-CAT-EFF-21: 原因イベント（`CUMULATIVE_DAMAGE_THRESHOLD`なら
      // 被弾したOTHER_ALLY等）が実際の対象を持つ場合はそのまま引き継ぐ。
      // これにより`TRIGGER_TARGET`がこのcounter更新自身を契機とするPSの
      // 解決stepからも解決可能になる（`payload`はownerUnitIdのみのまま据え置く）。
      ...(causingEvent.targetUnitIds !== undefined
        ? { targetUnitIds: causingEvent.targetUnitIds }
        : {}),
      payload: {
        ownerUnitId: change.ownerUnitId,
        scope: "SKILL_RUNTIME",
        counter: change.counter,
        skillDefinitionId: change.skillDefinitionId,
        before: change.before,
        after: change.after,
        carry: change.carry,
        // `value`が変化していない（carryのみの
        // 変化の）更新でもこのイベント自体は発行する（追跡性のため）ので、
        // 閾値到達時だけ発動すべきPSはこのフィールドで絞り込む契約とする。
        valueChanged: change.valueChanged,
      },
      stateDelta: {
        units: {
          [change.ownerUnitId]: {
            // `value`(公開値)が変化した場合と、エントリを初めて作った場合だけ
            // `skillCounters`を持つ。既存エントリのcarryのみの変化では公開値の
            // stateDeltaを持たせない（「変更した項目だけを持つ」契約、carryは
            // `skillCounterCarry`側に独立して持つ）。
            ...(change.valueChanged || change.valueEntryCreated
              ? {
                  skillCounters: {
                    [change.skillDefinitionId]: {
                      [change.counter]: { before: change.before, after: change.after },
                    },
                  },
                }
              : {}),
            ...(carryChanged
              ? {
                  skillCounterCarry: {
                    [change.skillDefinitionId]: {
                      // `captureBattleState`は
                      // carryが0のcounterをキーごと省略するため（`0`は
                      // デフォルト値扱い）、carryがちょうど0へ戻った場合も
                      // `after: 0`ではなく`undefined`（キー削除）にして
                      // 独立Reducerの復元結果を実状態と一致させる。
                      [change.counter]: {
                        before: change.carryBefore,
                        after: change.carry === 0 ? undefined : change.carry,
                      },
                    },
                  },
                }
              : {}),
          },
        },
      },
    });
    yield recorded;
  }
}
