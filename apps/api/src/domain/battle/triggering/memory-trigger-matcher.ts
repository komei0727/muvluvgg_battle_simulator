import type { ResolutionPhase } from "../../catalog/definitions/condition-definition.js";
import type { EffectActionDefinitionId } from "../../catalog/definitions/catalog-ids.js";
import type { EffectActionDefinition } from "../../catalog/definitions/effect-action-definition.js";
import type {
  MemoryDefinition,
  TriggeredEffect,
} from "../../catalog/definitions/memory-definition.js";
import {
  activationContextNeeds,
  type TriggerContextNeed,
} from "../../catalog/definitions/trigger-context-needs.js";
import type { BattleUnitId } from "../../shared/ids.js";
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
import { findMissingTriggerContext } from "./trigger-requirements.js";

/**
 * R-MEM-02 #1「APIリクエストで指定された Memory の順序」を保つため、両陣営の
 * Memoryを陣営ごとに指定順の配列で受け取る。両陣営がMemoryを指定した場合の
 * 陣営間の順序は、APIリクエスト自身の並び（`allyFormation` → `enemyFormation`、
 * `10_API設計.md`）と同じくALLY→ENEMYで一意にする（R-MEM-02はMemory候補順に
 * PS候補のような速度・配置の比較を持ち込まない）。
 */
export const MEMORY_SIDE_ORDER: readonly Side[] = ["ALLY", "ENEMY"];

export interface MemoryTriggerMatchInput {
  readonly event: TriggerCandidateEvent;
  readonly units: readonly BattleUnit[];
  readonly memoriesBySide: Readonly<Record<Side, readonly MemoryDefinition[]>>;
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
  const unitsById: ReadonlyMap<BattleUnitId, BattleUnit> = new Map(
    units.map((unit) => [unit.battleUnitId, unit] as const),
  );
  return findMismatchWith(
    triggeredEffect,
    side,
    event,
    units,
    unitsById,
    effectActions,
    resolutionPhase,
    turnNumber,
  );
}

function findMismatchWith(
  { trigger, effectSequence }: TriggeredEffect,
  side: Side,
  event: TriggerCandidateEvent,
  units: readonly BattleUnit[],
  unitsById: ReadonlyMap<BattleUnitId, BattleUnit>,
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
 * 2. 編成に指定された Memory の `triggeredEffects` へAPI指定順に走査し、
 * 3. `TriggerDefinition.eventType`/`category`/selector と `ConditionDefinition` を評価し、
 * 4. 条件を満たしたものを同じイベントのMemory候補グループにする。
 *
 * PS（`detectPassiveCandidates`）と異なり、PP・クールタイム・先制攻撃・
 * 1解決スコープ1回制限を持たないため、発動済み集合（`PassiveActivationGuard`）を
 * 引数に取らない。返り値は既にR-MEM-02順（陣営→API指定順→同一Memory内定義順）で
 * 並んでいる。
 */
export function detectMemoryCandidates(input: MemoryTriggerMatchInput): MemoryCandidateGroup {
  const { event, units, memoriesBySide, effectActions, resolutionPhase, turnNumber, onSuppressed } =
    input;
  const unitsById: ReadonlyMap<BattleUnitId, BattleUnit> = new Map(
    units.map((unit) => [unit.battleUnitId, unit] as const),
  );
  const candidates: MemoryCandidate[] = [];

  for (const side of MEMORY_SIDE_ORDER) {
    // R-MEM-02 #1: 配列の並びがそのままAPI指定順であり、ここで並べ替えない。
    memoriesBySide[side].forEach((memory, memoryIndex) => {
      // R-MEM-02 #2: 同一Memory内は`triggeredEffects`の定義順。
      memory.triggeredEffects.forEach((triggeredEffect, triggeredEffectIndex) => {
        const mismatch = findMismatchWith(
          triggeredEffect,
          side,
          event,
          units,
          unitsById,
          effectActions,
          resolutionPhase,
          turnNumber,
        );
        if (
          mismatch !== undefined &&
          (onSuppressed === undefined || mismatch.reason === "EVENT_MISMATCH")
        ) {
          return;
        }
        const candidate: MemoryCandidate = {
          side,
          memoryDefinitionId: memory.memoryDefinitionId,
          memoryIndex,
          triggeredEffectIndex,
          triggeredEffect,
        };
        if (mismatch === undefined) {
          candidates.push(candidate);
        } else {
          onSuppressed?.({ candidate, mismatch });
        }
      });
    });
  }

  return candidates;
}
