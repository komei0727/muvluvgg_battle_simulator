import { describe, expect, it } from "vitest";
import type { TriggerContextNeed } from "../../catalog/definitions/trigger-context-needs.js";
import { DomainValidationError } from "../../shared/errors.js";
import { createSkillUseId } from "../../shared/event-ids.js";
import { createBattleUnitId } from "../../shared/ids.js";
import { testBattleUnit } from "../../../testing/fixtures/index.js";
import type { TriggerCandidateEvent } from "./trigger-event.js";
import { findMissingTriggerContext } from "./trigger-requirements.js";

const position = { column: "LEFT", row: "FRONT" } as const;
const A = testBattleUnit({
  battleUnitId: "A",
  unitDefinitionId: "UNIT_A",
  side: "ALLY",
  position,
});
const GONE = createBattleUnitId("GONE");

function check(
  need: TriggerContextNeed,
  event: Partial<TriggerCandidateEvent> & Pick<TriggerCandidateEvent, "eventType">,
  skillUseId?: string,
): boolean {
  const missing = findMissingTriggerContext(
    new Set([need]),
    { category: "FACT", payload: {}, ...event },
    {
      getUnit: (id) => (id === A.battleUnitId ? A : undefined),
      triggerSkillUse: {
        skillUseId: () => (skillUseId === undefined ? undefined : createSkillUseId(skillUseId)),
        hitUnitIds: () => new Set(),
        processedTargetUnitIds: () => undefined,
        isSettled: () => true,
      },
    },
  );
  return missing === undefined;
}

describe("findMissingTriggerContext (決定B28)", () => {
  it("UT-R-PS-01-173: 発生元ユニットは、盤面のユニットへ特定できる場合だけ満たす", () => {
    expect(check("SOURCE_UNIT", { eventType: "DamageApplied", sourceUnitId: A.battleUnitId })).toBe(
      true,
    );
    expect(check("SOURCE_UNIT", { eventType: "DamageApplied", sourceUnitId: GONE })).toBe(false);
    expect(check("SOURCE_UNIT", { eventType: "UnitDefeated", sourceSide: "ENEMY" })).toBe(false);
    expect(check("SOURCE_UNIT", { eventType: "TurnStarted" })).toBe(false);
  });

  it("UT-R-PS-01-174: 対象は、対象の無い契機では不発とし、選出結果0体とは区別する", () => {
    for (const need of ["TARGETS", "SINGLE_TARGET"] as const) {
      expect(check(need, { eventType: "TurnStarted" }), need).toBe(false);
      expect(
        check(need, { eventType: "DamageApplied", targetUnitIds: [A.battleUnitId] }),
        need,
      ).toBe(true);
      expect(check(need, { eventType: "DamageApplied", targetUnitIds: [GONE] }), need).toBe(false);
    }
    expect(check("TARGETS", { eventType: "SkillUseCompleted", targetUnitIds: [] })).toBe(true);
  });

  it("UT-R-PS-01-182: 予備選出で未確定の対象が残る契機は、分かっている対象があっても対象全員を参照できない", () => {
    const undeterminedTargets = [
      { allyCount: { minimum: 0, maximum: 0 }, enemyCount: { minimum: 1, maximum: 1 } },
    ];
    const event = { eventType: "SkillUseStarting", targetUnitIds: [A.battleUnitId] };
    for (const need of ["TARGETS", "SINGLE_TARGET"] as const) {
      expect(check(need, event), need).toBe(true);
      expect(check(need, { ...event, undeterminedTargets }), need).toBe(false);
    }
  });

  it("UT-R-PS-01-175: 元スキルの合計は、契機がスキル使用に属する場合だけ満たす", () => {
    expect(check("SETTLED_SKILL_USE", { eventType: "UnitDefeated" }, "use-1")).toBe(true);
    expect(check("SETTLED_SKILL_USE", { eventType: "UnitDefeated" })).toBe(false);
  });

  it("UT-R-PS-01-176: 必ず持つはずの情報が欠けた記録は、不発とせず整合性違反で止める", () => {
    expect(() => check("SOURCE_UNIT", { eventType: "DamageApplied" })).toThrow(
      DomainValidationError,
    );
    expect(() => check("TARGETS", { eventType: "DamageApplied" })).toThrow(DomainValidationError);
    expect(() =>
      check("SINGLE_TARGET", {
        eventType: "SkillUseCompleted",
        targetUnitIds: [A.battleUnitId, A.battleUnitId],
      }),
    ).toThrow(DomainValidationError);
    expect(() => check("SETTLED_SKILL_USE", { eventType: "DamageApplied" })).toThrow(
      DomainValidationError,
    );
  });
});
