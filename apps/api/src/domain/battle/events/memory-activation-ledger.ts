import type { MemoryActivationLimit } from "../../catalog/definitions/memory-definition.js";
import type { SkillUseId } from "../../shared/event-ids.js";
import type { Side } from "../../shared/side.js";

/** 発動を数える単位。`MemoryCandidate`が構造的に満たす。 */
export interface MemoryActivationSubject {
  readonly side: Side;
  readonly memoryIndex: number;
  readonly triggeredEffectIndex: number;
  readonly triggeredEffect: { readonly activationLimit?: MemoryActivationLimit };
}

export type MemoryActivationRefusal = "ACTIVATION_LIMIT_REACHED" | "ALREADY_ACTIVATED";

interface ActivationRecord {
  count: number;
  readonly triggerSkillUseIds: Set<SkillUseId>;
}

/**
 * R-MEM-06: 発動回数を制限したメモリー効果の、出撃中の編成ごとの発動実績。装備枠ごとに数え、
 * 同じ枠の`sharedGroupId`が同じ効果は1つの実績を共有する。
 */
export class MemoryActivationLedger {
  private readonly recordsBySide: Readonly<Record<Side, Map<string, ActivationRecord>>> = {
    ALLY: new Map(),
    ENEMY: new Map(),
  };

  /** 発動できない理由。制限を持たない効果と、まだ発動できる効果では`undefined`。 */
  refusalOf(
    subject: MemoryActivationSubject,
    triggerSkillUseId: SkillUseId | undefined,
  ): MemoryActivationRefusal | undefined {
    const limit = subject.triggeredEffect.activationLimit;
    const record = this.recordsBySide[subject.side].get(keyOf(subject));
    if (limit === undefined || record === undefined) {
      return undefined;
    }
    if (limit.maxPerBattle !== undefined && record.count >= limit.maxPerBattle) {
      return "ACTIVATION_LIMIT_REACHED";
    }
    return limit.oncePerTriggerSkillUse &&
      triggerSkillUseId !== undefined &&
      record.triggerSkillUseIds.has(triggerSkillUseId)
      ? "ALREADY_ACTIVATED"
      : undefined;
  }

  record(subject: MemoryActivationSubject, triggerSkillUseId: SkillUseId | undefined): void {
    if (subject.triggeredEffect.activationLimit === undefined) {
      return;
    }
    const records = this.recordsBySide[subject.side];
    const key = keyOf(subject);
    const record = records.get(key) ?? { count: 0, triggerSkillUseIds: new Set<SkillUseId>() };
    record.count += 1;
    if (triggerSkillUseId !== undefined) {
      record.triggerSkillUseIds.add(triggerSkillUseId);
    }
    records.set(key, record);
  }

  /** 次の編成は自分のメモリーを持って出撃するため、前の編成の実績を引き継がない（R-TWR-05）。 */
  startFormation(side: Side): void {
    this.recordsBySide[side].clear();
  }
}

function keyOf({ memoryIndex, triggeredEffectIndex, triggeredEffect }: MemoryActivationSubject) {
  const sharedGroupId = triggeredEffect.activationLimit?.sharedGroupId;
  return sharedGroupId === undefined
    ? `${memoryIndex}:effect:${triggeredEffectIndex}`
    : `${memoryIndex}:group:${sharedGroupId}`;
}
