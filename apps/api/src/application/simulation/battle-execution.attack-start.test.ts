import { describe, expect, it } from "vitest";
import {
  buildSharedBattleDefinitions,
  DEFAULT_SIMULATION_EXECUTION_LIMITS,
} from "./battle-execution.js";
import { loadProductionSnapshot } from "../../testing/fixtures/index.js";
import { PRODUCTION_CATALOG_DIR } from "../../testing/production-unit/skill-behaviour.js";

const requirementOf = (snapshot: ReturnType<typeof loadProductionSnapshot>) =>
  buildSharedBattleDefinitions(snapshot, DEFAULT_SIMULATION_EXECUTION_LIMITS)
    .requiresAttackStartHitPoints;

describe("buildSharedBattleDefinitions: 攻撃開始時のHP割合の要否（R-DMG-04）", () => {
  it("UT-APP-ATTACK-START-001: 編成（控えを含む）の誰かが該当効果を持つときだけ必要とし、解析結果が無ければ判定不能のまま残す", () => {
    const withoutUser = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, ["UNIT_YUI_HEIR"]);
    const withUser = loadProductionSnapshot(PRODUCTION_CATALOG_DIR, [
      "UNIT_YUI_HEIR",
      "UNIT_JULIE_SNOW",
    ]);
    expect(requirementOf(withoutUser)).toBe(false);
    expect(requirementOf(withUser)).toBe(true);

    const { attackStartEffectActionIds, ...unanalysed } = withoutUser;
    expect([...attackStartEffectActionIds!]).toEqual(["ACT_JULIE_SNOW_PS1_DMG_DOWN"]);
    expect(requirementOf(unanalysed)).toBeUndefined();
  });
});
