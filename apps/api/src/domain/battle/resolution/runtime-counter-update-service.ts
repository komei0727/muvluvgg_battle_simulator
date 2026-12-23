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
  type MatchedRuntimeCounterUpdate,
} from "../triggering/runtime-counter-matcher.js";
import {
  applyMatchedEffectRuntimeCounterUpdate,
  matchEffectRuntimeCounterUpdates,
  type MatchedEffectRuntimeCounterUpdate,
} from "../triggering/runtime-counter-effect-matcher.js";
import {
  applyMatchedEffectSequenceRuntimeCounterUpdate,
  matchEffectSequenceRuntimeCounterUpdates,
  type ActiveEffectSequenceResolution,
  type MatchedEffectSequenceRuntimeCounterUpdate,
} from "../triggering/effect-sequence-runtime-counter-matcher.js";

/**
 * 3スコープのカウンター更新が発行する`RuntimeCounterChanged`に共通する因果関係と、
 * 解決スコープの最新状態。更新に伴う特殊失効が盤面を変えるため、更新のたびに
 * `getUnits`で読み直す。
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

/** 1つの原因イベントに一致した更新1件。所有者・スコープ・更新定義の組で区別する（決定A6-2）。 */
export type MatchedCounterUpdate =
  | { readonly scope: "SKILL_RUNTIME"; readonly entry: MatchedRuntimeCounterUpdate }
  | { readonly scope: "APPLIED_EFFECT"; readonly entry: MatchedEffectRuntimeCounterUpdate }
  | {
      readonly scope: "EFFECT_SEQUENCE";
      readonly entry: MatchedEffectSequenceRuntimeCounterUpdate;
    };

/**
 * `R-EFF-11`: `event`に一致する更新を、全スコープについて適用順に列挙する（決定B13補足①）。
 * `SkillRuntime`（ユニット順・PS定義順）→ `AppliedEffect`（ユニット順・保持効果順）→ 進行中の
 * `EffectSequence`（登録順）で、それぞれの定義は配列順。
 *
 * 対象は`event`の記録直後の盤面から一度だけ確定し、以降の状態変化で追加・除外しない。
 */
export function matchCounterUpdates(
  units: readonly BattleUnit[],
  definitions: BattleDefinitions,
  activeEffectSequenceResolutions: ReadonlyMap<SkillUseId, ActiveEffectSequenceResolution>,
  event: RecordedTriggerEvent,
): readonly MatchedCounterUpdate[] {
  const matched: MatchedCounterUpdate[] = [];
  for (const entry of matchRuntimeCounterUpdates({
    event,
    units,
    unitDefinitions: definitions.unitDefinitions,
    skillDefinitions: definitions.skillDefinitions,
    ...(definitions.memoriesBySide !== undefined
      ? { memoriesBySide: definitions.memoriesBySide }
      : {}),
  })) {
    matched.push({ scope: "SKILL_RUNTIME", entry });
  }
  for (const entry of matchEffectRuntimeCounterUpdates(units, event)) {
    matched.push({ scope: "APPLIED_EFFECT", entry });
  }
  for (const entry of matchEffectSequenceRuntimeCounterUpdates(
    activeEffectSequenceResolutions,
    units,
    event,
  )) {
    matched.push({ scope: "EFFECT_SEQUENCE", entry });
  }
  return matched;
}

/**
 * 列挙済みの更新1件を最新の盤面へ適用し、`RuntimeCounterChanged`を記録する。`before`/`after`は
 * 適用時点の値から計算する — 列挙時の値を使うと、先行する更新を古い値で上書きしてしまう。
 *
 * 値も繰り越しも変わらない場合と、対象が既に失効している場合は記録せず`undefined`を返す。
 * 同じ原因での二重適用を防ぐのは、列挙を1回に限る呼び出し側の責務とする（加算は冪等でない）。
 */
export function applyCounterUpdate(
  context: RuntimeCounterUpdateContext,
  cause: RecordedTriggerEvent,
  matched: MatchedCounterUpdate,
): BattleDomainEvent | undefined {
  switch (matched.scope) {
    case "SKILL_RUNTIME":
      return applySkillRuntimeUpdate(context, cause, matched.entry);
    case "APPLIED_EFFECT":
      return applyAppliedEffectUpdate(context, cause, matched.entry);
    case "EFFECT_SEQUENCE":
      return applyEffectSequenceUpdate(context, cause, matched.entry);
  }
}

/**
 * `AppliedEffect`スコープ。効果インスタンスの失効がcounterの破棄を兼ねるため
 * `RuntimeCounterReset`は発行しない。`stateDelta`は`effects[instanceId]`のスナップショット
 * 差し替えで表し、`before`は更新前の実際の`AppliedEffect`から導く — `applyEffectDeltas`が
 * 構造の完全一致で検証するため、`counters`キーの有無まで実状態と一致させる必要がある。
 */
function applyAppliedEffectUpdate(
  context: RuntimeCounterUpdateContext,
  cause: RecordedTriggerEvent,
  entry: MatchedEffectRuntimeCounterUpdate,
): BattleDomainEvent | undefined {
  const holderBefore = requireUnit(context.getUnits(), entry.battleUnitId);
  const effectBefore = holderBefore.appliedEffects.find(
    (effect) => effect.effectInstanceId === entry.effectInstanceId,
  );
  const result = applyMatchedEffectRuntimeCounterUpdate(entry, context.getUnits(), cause);
  context.setUnits(result.units);
  const change = result.change;
  if (change === undefined) {
    return undefined;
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

  return context.recorder.record({
    eventType: "RuntimeCounterChanged",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    ...(cause.skillUseId !== undefined ? { skillUseId: cause.skillUseId } : {}),
    resolutionScopeId: context.resolutionScopeId,
    parentEventId: cause.eventId,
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
}

/** `EffectSequence`スコープ。登録・削除は解決スコープのライフサイクル管理側が行う。 */
function applyEffectSequenceUpdate(
  context: RuntimeCounterUpdateContext,
  cause: RecordedTriggerEvent,
  entry: MatchedEffectSequenceRuntimeCounterUpdate,
): BattleDomainEvent | undefined {
  const result = applyMatchedEffectSequenceRuntimeCounterUpdate(entry, context.getUnits(), cause);
  context.setUnits(result.units);
  const change = result.change;
  if (change === undefined) {
    return undefined;
  }

  const carryChanged = change.carry !== change.carryBefore;
  return context.recorder.record({
    eventType: "RuntimeCounterChanged",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    skillUseId: change.skillUseId,
    resolutionScopeId: context.resolutionScopeId,
    parentEventId: cause.eventId,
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
}

function applySkillRuntimeUpdate(
  context: RuntimeCounterUpdateContext,
  cause: RecordedTriggerEvent,
  entry: MatchedRuntimeCounterUpdate,
): BattleDomainEvent | undefined {
  const result = applyMatchedRuntimeCounterUpdate(entry, context.getUnits(), cause);
  context.setUnits(result.units);
  const change = result.change;
  if (change === undefined) {
    return undefined;
  }

  const carryChanged = change.carry !== change.carryBefore;
  return context.recorder.record({
    eventType: "RuntimeCounterChanged",
    category: "FACT",
    turnNumber: context.turnNumber,
    cycleNumber: context.cycleNumber,
    ...(context.actionId !== undefined ? { actionId: context.actionId } : {}),
    ...(cause.skillUseId !== undefined ? { skillUseId: cause.skillUseId } : {}),
    resolutionScopeId: context.resolutionScopeId,
    parentEventId: cause.eventId,
    rootEventId: context.rootEventId,
    sourceUnitId: change.ownerUnitId,
    // Q-CAT-EFF-21: 原因イベント（`CUMULATIVE_DAMAGE_THRESHOLD`なら
    // 被弾したOTHER_ALLY等）が実際の対象を持つ場合はそのまま引き継ぐ。
    // これにより`TRIGGER_TARGET`がこのcounter更新自身を契機とするPSの
    // 解決stepからも解決可能になる（`payload`はownerUnitIdのみのまま据え置く）。
    ...(cause.targetUnitIds !== undefined ? { targetUnitIds: cause.targetUnitIds } : {}),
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
}
