import { describe, expect, it } from "vitest";
import { EventRecorder } from "./event-recorder.js";
import type { BattleDomainEvent } from "./domain-event.js";
import type { ResolutionScopeId, SkillUseId } from "../../shared/event-ids.js";
import { createBattleId, createBattleUnitId, type BattleUnitId } from "../../shared/ids.js";
import {
  createEffectActionDefinitionId,
  createSkillDefinitionId,
} from "../../catalog/definitions/catalog-ids.js";

const A = createBattleUnitId("A");
const B = createBattleUnitId("B");
const C = createBattleUnitId("C");
const ACTION = createEffectActionDefinitionId("ACT_HIT");
const SKILL = createSkillDefinitionId("SKL_USE");

function openUse(recorder = new EventRecorder(createBattleId("B_HISTORY"))) {
  const resolutionScopeId = recorder.nextResolutionScopeId();
  const envelope = (skillUseId: SkillUseId, scope: ResolutionScopeId = resolutionScopeId) => ({
    turnNumber: 1,
    cycleNumber: 0,
    skillUseId,
    resolutionScopeId: scope,
  });
  return {
    recorder,
    history: recorder.skillUseHistory,
    resolutionScopeId,
    skillUseId: recorder.nextSkillUseId(),
    process: (skillUseId: SkillUseId, targetUnitIds: readonly BattleUnitId[]) =>
      recorder.record({
        ...envelope(skillUseId),
        eventType: "EffectActionStarting",
        category: "TIMING",
        targetUnitIds,
        payload: { effectActionDefinitionId: ACTION, kind: "DAMAGE", targetUnitIds },
      }),
    hit: (skillUseId: SkillUseId, targetUnitId: BattleUnitId) =>
      recorder.record({
        ...envelope(skillUseId),
        eventType: "HitConfirmed",
        category: "FACT",
        targetUnitIds: [targetUnitId],
        payload: {
          skillDefinitionId: SKILL,
          effectActionDefinitionId: ACTION,
          hitIndex: 0,
          targetUnitId,
        },
      }),
    complete: (skillUseId: SkillUseId) =>
      recorder.record({
        ...envelope(skillUseId),
        eventType: "SkillUseCompleted",
        category: "FACT",
        payload: {
          skillDefinitionId: SKILL,
          skillType: "AS",
          isAttack: true,
          resolvedStepCount: 1,
          targetUnitIds: [],
        },
      }),
  };
}

/** 履歴の再走査で求めた、`limit`番目までの実績。逐次の集計と照合する正解として使う。 */
function rescan(events: readonly BattleDomainEvent[], skillUseId: SkillUseId, limit: number) {
  const own = events.filter((event) => event.skillUseId === skillUseId && event.sequence <= limit);
  return {
    processed: [
      ...new Set(
        own.flatMap((event) =>
          event.eventType === "EffectActionStarting" ? event.payload.targetUnitIds : [],
        ),
      ),
    ],
    hit: new Set(
      own.flatMap((event) =>
        event.eventType === "HitConfirmed" ? [event.payload.targetUnitId] : [],
      ),
    ),
  };
}

describe("SkillUseHistory", () => {
  it("UT-SKILL-USE-HISTORY-001 [R-PS-04]: どの連番で区切っても、初出順の処理済み対象と命中対象が履歴の再走査と一致する", () => {
    const use = openUse();
    const child = use.recorder.nextSkillUseId();
    use.process(use.skillUseId, [B, A]);
    use.hit(use.skillUseId, A);
    use.process(child, [C]);
    use.hit(child, C);
    use.process(use.skillUseId, [A, C]);
    use.hit(use.skillUseId, B);
    use.hit(use.skillUseId, A);
    use.complete(use.skillUseId);
    const events = use.recorder.getEvents();
    for (const skillUseId of [use.skillUseId, child]) {
      for (let limit = 1; limit <= events.length; limit += 1) {
        const record = use.history.recordAsOf(skillUseId, limit);
        expect({
          processed: record.processedTargetUnitIds(),
          hit: record.hitUnitIds(),
        }).toEqual(rescan(events, skillUseId, limit));
      }
    }
  });

  it("UT-SKILL-USE-HISTORY-002 [R-PS-04]: 上限を固定した実績は、後から記録した対象で変わらない", () => {
    const use = openUse();
    use.process(use.skillUseId, [A]);
    const record = use.history.recordAsOf(use.skillUseId, use.recorder.lastSequence);
    use.process(use.skillUseId, [B]);
    use.hit(use.skillUseId, B);
    expect(record.processedTargetUnitIds()).toEqual([A]);
    expect(record.hitUnitIds()).toEqual(new Set());
  });

  it("UT-SKILL-USE-HISTORY-003 [R-SKL-08]: 確定の有無だけは上限によらず、その使用の完了で切り替わる", () => {
    const use = openUse();
    const child = use.recorder.nextSkillUseId();
    use.process(use.skillUseId, [A]);
    const record = use.history.recordAsOf(use.skillUseId, use.recorder.lastSequence);
    use.process(child, [A]);
    use.complete(child);
    expect(record.settlement()).toBe("UNSETTLED");
    use.complete(use.skillUseId);
    expect(record.settlement()).toBe("SETTLED");
  });

  it("UT-SKILL-USE-HISTORY-004 [R-PS-04]: 解決スコープの終了で、その中のスキル使用だけを破棄する", () => {
    const first = openUse();
    first.process(first.skillUseId, [A]);
    const record = first.history.recordAsOf(first.skillUseId, first.recorder.lastSequence);
    const second = openUse(first.recorder);
    second.process(second.skillUseId, [B]);
    expect(first.history.heldSkillUseCount).toBe(2);
    first.recorder.releaseResolutionScope(first.resolutionScopeId);
    expect(first.history.heldSkillUseCount).toBe(1);
    // 破棄後に取り直すと、処理なし・未命中へ化けるのではなく失敗する。
    expect(() => first.history.recordAsOf(first.skillUseId, 1)).toThrow(/skillUseId/);
    // 先に取得した参照は、破棄の後も取得時の実績を返す。
    expect(record.processedTargetUnitIds()).toEqual([A]);
  });
});
