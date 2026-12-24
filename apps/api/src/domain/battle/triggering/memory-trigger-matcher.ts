import type { ResolutionPhase } from "../../catalog/definitions/condition-definition.js";
import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type { TriggeredEffect } from "../../catalog/definitions/memory-definition.js";
import {
  activationContextNeeds,
  type TriggerContextNeed,
} from "../../catalog/definitions/trigger-context-needs.js";
import type { Side } from "../../shared/side.js";
import type { BattleUnit } from "../model/battle-unit.js";
import type { MemoryCandidate, MemoryCandidateGroup } from "./memory-candidate.js";
import { evaluateTriggerCondition } from "./trigger-condition-evaluator.js";
import {
  evaluateMemorySourceSelector,
  evaluateMemoryTargetSelector,
} from "./trigger-selector-evaluator.js";
import type { TriggerCandidateEvent } from "./trigger-event.js";
import { matchesMemoryTriggerEventType } from "./trigger-event-matching.js";
import { SIDE_LOOKUP_ORDER, type TriggerIndexes } from "./trigger-index.js";
import { findMissingTriggerContext } from "./trigger-requirements.js";
import { createUnitBoard, type UnitBoard } from "./unit-board.js";

export interface MemoryTriggerMatchInput {
  readonly event: TriggerCandidateEvent;
  /** 検出時点の盤面。同じイベントのPS検出と共有する。 */
  readonly board: UnitBoard;
  /** 出撃中の編成のメモリーだけを候補にするための照合索引（R-TWR-05 #1）。 */
  readonly triggerIndexes: TriggerIndexes;
  /** 解決内容が契機に求める情報（決定B27）を求めるために使う。 */
  readonly effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>;
  /** PS側（`detectPassiveCandidates`）と同じく1解決スコープにつき1回だけ決まる値。 */
  readonly resolutionPhase?: ResolutionPhase;
  readonly turnNumber?: number;
  /** 候補診断が有効な戦闘だけが渡す。判定には関与しない。 */
  readonly onSuppressed?: (suppression: MemoryDetectionSuppression) => void;
}

/** 照合が成立しない理由。`EVENT_MISMATCH`は契機になり得ないイベントを表す。 */
export type MemoryTriggerMismatch =
  | { readonly reason: "EVENT_MISMATCH" }
  | { readonly reason: "TRIGGER_NOT_MET" }
  | {
      readonly reason: "REQUIRED_CONTEXT_UNAVAILABLE";
      readonly missingContext: TriggerContextNeed;
    };

const EVENT_MISMATCH: MemoryTriggerMismatch = { reason: "EVENT_MISMATCH" };
const TRIGGER_NOT_MET: MemoryTriggerMismatch = { reason: "TRIGGER_NOT_MET" };

/** イベント種別・分類が一致したメモリー効果のうち、検出時に候補から外したもの。 */
export interface MemoryDetectionSuppression {
  readonly candidate: MemoryCandidate;
  readonly mismatch: Exclude<MemoryTriggerMismatch, { readonly reason: "EVENT_MISMATCH" }>;
}

export interface MemoryTriggerMatchOneInput {
  readonly triggeredEffect: TriggeredEffect;
  /** そのMemoryを編成に指定した陣営（R-MEM-04のsource side）。 */
  readonly side: Side;
  readonly event: TriggerCandidateEvent;
  readonly units: readonly BattleUnit[];
  readonly effectActions: ReadonlyMap<EffectActionDefinitionId, EffectActionDefinition>;
  readonly resolutionPhase?: ResolutionPhase;
  readonly turnNumber?: number;
}

/**
 * R-MEM-01 #3「`TriggerDefinition.eventType` と `ConditionDefinition` を評価する」の
 * 1件分。`detectMemoryCandidates`（候補化）と、`08_ドメインイベント.md`「発動直前の
 * 再確認」Memory候補「trigger conditionが現在も成立」（`PassiveActivationRuntime`）の
 * 両方が同じ判定を共有するため独立した関数にする。成立すれば`undefined`を返す。
 */
export function findMemoryTriggerMismatch(
  input: MemoryTriggerMatchOneInput,
): MemoryTriggerMismatch | undefined {
  const { triggeredEffect, side, event, units, effectActions, resolutionPhase, turnNumber } = input;
  return findMismatchWith(
    triggeredEffect,
    side,
    event,
    createUnitBoard(units),
    effectActions,
    resolutionPhase,
    turnNumber,
  );
}

function findMismatchWith(
  { trigger, effectSequence }: TriggeredEffect,
  side: Side,
  event: TriggerCandidateEvent,
  board: UnitBoard,
  effectActions: MemoryTriggerMatchInput["effectActions"],
  resolutionPhase: ResolutionPhase | undefined,
  turnNumber: number | undefined,
): MemoryTriggerMismatch | undefined {
  if (
    !matchesMemoryTriggerEventType(trigger.eventType, event, side) ||
    trigger.category !== event.category
  ) {
    return EVENT_MISMATCH;
  }
  const { units, byId: unitsById } = board;
  if (!evaluateMemorySourceSelector(trigger.sourceSelector, side, event, unitsById)) {
    return TRIGGER_NOT_MET;
  }
  if (!evaluateMemoryTargetSelector(trigger.targetSelector, side, event, unitsById)) {
    return TRIGGER_NOT_MET;
  }
  // 決定B28: 解決に必須の契機情報を得られない効果は、全体を不発にする。
  const missingContext = findMissingTriggerContext(
    activationContextNeeds(effectSequence, effectActions),
    event,
    { getUnit: (id) => unitsById.get(id) },
  );
  if (missingContext !== undefined) {
    return { reason: "REQUIRED_CONTEXT_UNAVAILABLE", missingContext };
  }
  const conditionMet = evaluateTriggerCondition(trigger.condition, event, {
    // R-MEM-04: Memoryは所有ユニットを持たないため、相対陣営の基準だけを渡す。
    ownerSide: side,
    getUnit: (id) => unitsById.get(id),
    units,
    ...(resolutionPhase !== undefined ? { resolutionPhase } : {}),
    ...(turnNumber !== undefined ? { turnNumber } : {}),
  });
  return conditionMet ? undefined : TRIGGER_NOT_MET;
}

/**
 * R-MEM-01「triggeredEffects 候補化」:
 *
 * 1. Battle Engineが発行したドメインイベント（`event`）を、
 * 2. 編成に指定された Memory の `triggeredEffects` のうち契機の種別が合うものへAPI指定順に照合し、
 * 3. `TriggerDefinition.eventType`/`category`/selector と `ConditionDefinition` を評価し、
 * 4. 条件を満たしたものを同じイベントのMemory候補グループにする。
 *
 * PS（`detectPassiveCandidates`）と異なり、PP・クールタイム・先制攻撃・
 * 1解決スコープ1回制限を持たないため、発動済み集合（`PassiveActivationGuard`）を
 * 引数に取らない。返り値は既にR-MEM-02順（陣営→API指定順→同一Memory内定義順）で
 * 並んでいる。
 */
export function detectMemoryCandidates(input: MemoryTriggerMatchInput): MemoryCandidateGroup {
  const { event, board, triggerIndexes, effectActions, resolutionPhase, turnNumber, onSuppressed } =
    input;
  const candidates: MemoryCandidate[] = [];

  for (const side of SIDE_LOOKUP_ORDER) {
    // 索引の並びがR-MEM-02の順（API指定順→`triggeredEffects`の定義順）であり、並べ替えない。
    for (const candidate of triggerIndexes[side].memoryEffects(event.eventType)) {
      const mismatch = findMismatchWith(
        candidate.triggeredEffect,
        side,
        event,
        board,
        effectActions,
        resolutionPhase,
        turnNumber,
      );
      if (mismatch === undefined) {
        candidates.push(candidate);
      } else if (mismatch.reason !== "EVENT_MISMATCH") {
        onSuppressed?.({ candidate, mismatch });
      }
    }
  }

  return candidates;
}
