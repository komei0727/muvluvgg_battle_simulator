import { describe, expect, it } from "vitest";
import { DEFAULT_SIMULATION_EXECUTION_LIMITS } from "../../application/simulation/battle-execution.js";
import { CandidateDiagnostics } from "../../domain/battle/model/candidate-diagnostics.js";
import type {
  BattleDomainEventPayloadMap,
  EffectActionCompletedPayload,
} from "../../domain/battle/events/domain-event.js";
import { loadCatalogFromDirectory } from "../../infrastructure/catalog/runtime/catalog-file-loader.js";
import {
  BATTLE_EVENT_AUDIT_MODES,
  drawBattleEventAuditInput,
  loadBattleEventAuditPool,
  runBattleEventAuditInput,
} from "../../testing/audit/battle-event-audit.js";
import { PRODUCTION_CATALOG_DIR } from "../../testing/production-unit/skill-behaviour.js";

/**
 * 候補診断が戦闘へ影響しないことを、実カタログの3モードで確かめる（決定A8-7・B29〜B31）。
 * 結果全体（イベント列・採番・状態差分・状態）を診断なしの実行と突き合わせる。
 */

type MarkerChangeDetails = BattleDomainEventPayloadMap["MarkerRemoved"] &
  Pick<BattleDomainEventPayloadMap["MarkerUpdated"], "policy">;

const catalog = loadCatalogFromDirectory(PRODUCTION_CATALOG_DIR);
const pool = loadBattleEventAuditPool();
const TRIALS = [0, 1, 2, 3];
/** 通常戦闘は、`TRIALS`の範囲で`REMOVE_MARKER`が1度も実行されないため、実行される試行を足す。 */
const BATTLE_MARKER_REMOVAL_TRIALS = [...TRIALS, 12];
/** 本番Catalogで複数の戦闘を走らせるケースは、カバレッジ計測下でVitest既定の5秒を超える。 */
const PRODUCTION_TIMEOUT_MS = 60_000;

describe("candidate diagnostics over production battles", () => {
  it.each(BATTLE_EVENT_AUDIT_MODES.map((mode) => ({ mode })))(
    "IT-AUDIT-DIAG-001 (決定B29〜B31): 診断なし・全件記録・記録上限への到達・絞り込みで結果が一致する ($mode)",
    ({ mode }) => {
      for (const trial of TRIALS) {
        const input = drawBattleEventAuditInput(mode, trial, pool);
        const baseline = runBattleEventAuditInput(catalog, input, "DETAILED");
        const full = new CandidateDiagnostics({ catalogRevision: "audit" });
        const capped = new CandidateDiagnostics({ catalogRevision: "audit", maxEntries: 1 });
        const filtered = new CandidateDiagnostics({
          catalogRevision: "audit",
          filter: { eventTypes: ["TurnStarted"] },
        });

        for (const candidateDiagnostics of [full, capped, filtered]) {
          expect(
            runBattleEventAuditInput(catalog, input, "DETAILED", { candidateDiagnostics }),
          ).toEqual(baseline);
        }

        const report = full.report();
        expect(report.complete).toBe(true);
        expect(capped.report()).toMatchObject({
          entries: report.entries.slice(0, 1),
          complete: false,
          omittedCount: report.entries.length - 1,
          firstOmitted: { trigger: report.entries[1]!.trigger },
        });
        expect(filtered.report().entries).toEqual(
          report.entries.filter(({ trigger }) => trigger.eventType === "TurnStarted"),
        );
      }
    },
    PRODUCTION_TIMEOUT_MS,
  );

  it("IT-AUDIT-DIAG-002 (決定B8・B30): 診断の記録上限へ達していても、実行上限の超過は診断なしと同じ内容で停止する", () => {
    const input = drawBattleEventAuditInput("BATTLE", 0, pool);
    const executionLimits = { ...DEFAULT_SIMULATION_EXECUTION_LIMITS, maxEffectsPerScope: 3 };
    const candidateDiagnostics = new CandidateDiagnostics({
      catalogRevision: "audit",
      maxEntries: 1,
    });

    const baseline = runBattleEventAuditInput(catalog, input, "DETAILED", { executionLimits });
    const diagnosed = runBattleEventAuditInput(catalog, input, "DETAILED", {
      executionLimits,
      candidateDiagnostics,
    });

    expect(baseline.kind).toBe("STOPPED");
    expect(diagnosed).toEqual(baseline);
    expect(candidateDiagnostics.report().complete).toBe(false);
  });

  it.each(BATTLE_EVENT_AUDIT_MODES.map((mode) => ({ mode })))(
    "IT-AUDIT-DIAG-003 (決定A10-3): マーカーの減少は、REMOVE_MARKERの集計か原因処理の集計のどちらか1つにだけ現れ、合計が個別の記録と一致する ($mode)",
    ({ mode }) => {
      let removedByOperation = 0;
      let removedByOtherCauses = 0;
      for (const trial of mode === "BATTLE" ? BATTLE_MARKER_REMOVAL_TRIALS : TRIALS) {
        const candidateDiagnostics = new CandidateDiagnostics({ catalogRevision: "audit" });
        const outcome = runBattleEventAuditInput(
          catalog,
          drawBattleEventAuditInput(mode, trial, pool),
          "DETAILED",
          { candidateDiagnostics },
        );
        if (outcome.kind !== "COMPLETED") {
          throw new Error(outcome.message);
        }
        const recorded = new Map<string, number>();
        const summarized = new Map<string, number>();
        const add = (
          sums: Map<string, number>,
          unitId: string,
          markerId: string,
          count: number,
        ) => {
          if (count > 0) {
            const key = `${unitId}/${markerId}`;
            sums.set(key, (sums.get(key) ?? 0) + count);
          }
        };
        for (const event of outcome.result.events) {
          if (event.type === "MARKER_REMOVED" || event.type === "MARKER_UPDATED") {
            const { targetUnitId, markerId, stackDelta, policy } =
              event.details as MarkerChangeDetails;
            // `policy`を持つ更新は付与の再適用であり、解除・失効による減少ではない。
            if (policy === undefined) {
              add(recorded, targetUnitId, markerId, -stackDelta);
            }
          } else if (event.type === "EFFECT_ACTION_COMPLETED") {
            const completed = event.details as EffectActionCompletedPayload;
            if (completed.effectActionKind === "REMOVE_MARKER") {
              const { targetUnitIds, markerId, removedStackCount } = completed;
              add(summarized, targetUnitIds[0]!, markerId, removedStackCount);
              removedByOperation += removedStackCount;
            }
          }
        }
        const { markerReductions, omittedMarkerReductionCount } = candidateDiagnostics.report();
        expect(omittedMarkerReductionCount).toBe(0);
        const changeEventIds = markerReductions.flatMap((reduction) => reduction.changeEventIds);
        expect(new Set(changeEventIds).size).toBe(changeEventIds.length);
        for (const { battleUnitId, markerId, removedStackCount } of markerReductions) {
          add(summarized, battleUnitId, markerId, removedStackCount);
          removedByOtherCauses += removedStackCount;
        }
        expect(Object.fromEntries(summarized)).toEqual(Object.fromEntries(recorded));
      }
      // どちらの経路も実際に通っていなければ、突合は何も確かめていない。
      expect(removedByOperation).toBeGreaterThan(0);
      expect(removedByOtherCauses).toBeGreaterThan(0);
    },
    PRODUCTION_TIMEOUT_MS,
  );
});
