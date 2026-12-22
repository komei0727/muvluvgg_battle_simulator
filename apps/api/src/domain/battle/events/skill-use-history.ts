import type { BattleDomainEvent, BattleDomainEventType } from "./domain-event.js";
import type { ResolutionScopeId, SkillUseId } from "../../shared/event-ids.js";
import type { BattleUnitId } from "../../shared/ids.js";
import { DomainValidationError } from "../../shared/errors.js";
import type { TriggerSkillUseRecord } from "../targeting/trigger-primary-target.js";

/** スキル使用の効果処理が終わったことを表すイベント。これ以降、その使用のダメージは増えない。 */
const SETTLING_EVENT_TYPES: ReadonlySet<BattleDomainEventType> = new Set([
  "SkillUseCompleted",
  "SkillUseInterrupted",
  "ChargeReleaseCompleted",
  "ChargeReleaseInterrupted",
  "PassiveResolved",
  "PassiveInterrupted",
  "MemoryResolved",
]);

interface SkillUseEntry {
  /** 対象ごとの初出連番。記録順に追加するため、反復順は初出順かつ連番の昇順になる。 */
  readonly processedAt: Map<BattleUnitId, number>;
  readonly hitAt: Map<BattleUnitId, number>;
  settled: boolean;
}

function addFirst(sequences: Map<BattleUnitId, number>, id: BattleUnitId, sequence: number): void {
  if (!sequences.has(id)) {
    sequences.set(id, sequence);
  }
}

function idsUpTo(sequences: ReadonlyMap<BattleUnitId, number>, limit: number): BattleUnitId[] {
  const ids: BattleUnitId[] = [];
  for (const [id, sequence] of sequences) {
    if (sequence > limit) {
      break;
    }
    ids.push(id);
  }
  return ids;
}

/**
 * スキル使用（`skillUseId`）ごとの実績: 実際にEffectActionを処理した対象、命中した対象、
 * 効果処理が終わったか。`EventRecorder`が記録に成功したイベントを1件ずつ受け取って集計する。
 * 候補検出の有無に関わらず集計し、ここから発動判定は呼ばない。
 */
export class SkillUseHistory {
  private readonly entries = new Map<SkillUseId, SkillUseEntry>();
  private readonly skillUseIdsByScope = new Map<ResolutionScopeId, SkillUseId[]>();

  observe(event: BattleDomainEvent): void {
    const { skillUseId, sequence } = event;
    if (skillUseId === undefined) {
      return;
    }
    const entry = this.entryOf(skillUseId, event.resolutionScopeId);
    if (event.eventType === "EffectActionStarting") {
      for (const id of event.payload.targetUnitIds) {
        addFirst(entry.processedAt, id, sequence);
      }
    } else if (event.eventType === "HitConfirmed") {
      // 防御介入の評価より前に発行されるため、肩代わりされた攻撃でも元の対象が残る。
      addFirst(entry.hitAt, event.payload.targetUnitId, sequence);
    } else if (SETTLING_EVENT_TYPES.has(event.eventType)) {
      entry.settled = true;
    }
  }

  /**
   * `limit`以下の連番で記録された対象だけを返す実績。以後の記録で処理済み対象・命中は変わらない
   * が、`isSettled`だけは最新を返す（確定合計には検出時点の上限を適用しない、R-SKL-08）。
   */
  recordAsOf(skillUseId: SkillUseId, limit: number): TriggerSkillUseRecord {
    const entry = this.entries.get(skillUseId);
    if (entry === undefined) {
      throw new DomainValidationError(
        "skillUseId",
        `no history is held for "${skillUseId}" (its resolution scope has already ended, or none of its events was recorded)`,
      );
    }
    return {
      skillUseId: () => skillUseId,
      hitUnitIds: () => new Set(idsUpTo(entry.hitAt, limit)),
      processedTargetUnitIds: () => idsUpTo(entry.processedAt, limit),
      isSettled: () => entry.settled,
    };
  }

  /** 解決スコープの全連鎖が終わり、その中のスキル使用を参照する処理が残っていないときに呼ぶ。 */
  releaseScope(resolutionScopeId: ResolutionScopeId): void {
    for (const skillUseId of this.skillUseIdsByScope.get(resolutionScopeId) ?? []) {
      this.entries.delete(skillUseId);
    }
    this.skillUseIdsByScope.delete(resolutionScopeId);
  }

  get heldSkillUseCount(): number {
    return this.entries.size;
  }

  private entryOf(skillUseId: SkillUseId, resolutionScopeId: ResolutionScopeId): SkillUseEntry {
    const existing = this.entries.get(skillUseId);
    if (existing !== undefined) {
      return existing;
    }
    const created: SkillUseEntry = { processedAt: new Map(), hitAt: new Map(), settled: false };
    this.entries.set(skillUseId, created);
    const inScope = this.skillUseIdsByScope.get(resolutionScopeId);
    if (inScope === undefined) {
      this.skillUseIdsByScope.set(resolutionScopeId, [skillUseId]);
    } else {
      inScope.push(skillUseId);
    }
    return created;
  }
}
