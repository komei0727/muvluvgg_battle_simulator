import { describe, expect, it } from "vitest";
import { buildRosterIndex, formatEvent } from "./event-formatters.js";
import type { RosterIndex } from "./event-presentation.js";

const roster: RosterIndex = buildRosterIndex([
  { battleUnitId: "ally:2", unitDefinitionId: "UNIT_A", displayName: "アルファ", side: "ALLY" },
  { battleUnitId: "ally:3", unitDefinitionId: "UNIT_B", displayName: "ベータ", side: "ALLY" },
  { battleUnitId: "enemy:1", unitDefinitionId: "UNIT_E", displayName: "ボス役", side: "ENEMY" },
]);

const context = {
  formationStages: [
    { formationNumber: 1, startTurn: 1, endTurn: 5 },
    { formationNumber: 2, startTurn: 6, endTurn: 10 },
  ],
};

function summaryOf(type: string, details: Record<string, unknown>): string {
  return formatEvent({ type, details }, roster, undefined, context).summary;
}

// 03_API・データ連携設計.md §12.3「複合戦術演習」。
describe("combined exercise event formatters", () => {
  it("UI-UT-CEX-012: summarizes a formation's deployment, wipe-out and end without its side", () => {
    expect(
      summaryOf("FORMATION_DEPLOYED", {
        side: "ALLY",
        formationNumber: 2,
        turnNumber: 6,
        battleUnitIds: ["ally:2", "ally:3"],
      }),
    ).toBe("編成2が出撃: アルファ, ベータ");
    expect(
      summaryOf("FORMATION_DEFEATED", {
        side: "ALLY",
        formationNumber: 1,
        turnNumber: 3,
        remainingReserveCount: 2,
      }),
    ).toBe("編成1が全滅（控え残り2）");
    const ended = { formationNumber: 1, startTurn: 1, endTurn: 5, score: 100 };
    expect(
      summaryOf("FORMATION_ENDED", {
        ...ended,
        endReason: "TURN_LIMIT_REACHED",
        withdrawnUnitIds: ["ally:2", "ally:3", "ally:4"],
      }),
    ).toBe("編成1が終了（5ターン経過・撤退3体）");
    expect(
      summaryOf("FORMATION_ENDED", { ...ended, endReason: "DEFEATED", withdrawnUnitIds: [] }),
    ).toBe("編成1が終了（全滅）");
  });

  it("writes both the turn within the formation and the overall one", () => {
    expect(summaryOf("TURN_STARTED", { turnNumber: 8 })).toBe(
      "編成2・3ターン目（通算8）を開始しました。",
    );
    expect(
      summaryOf("UNIT_BROKEN", {
        unitId: "enemy:1",
        breakNumber: 2,
        turnNumber: 8,
        totalScore: 1234,
      }),
    ).toBe("ボス役をブレイクしました（2回目、編成2・3ターン目（通算8）、累計スコア 1,234）。");
  });

  it("summarizes the end of the battle by its score, which has no outcome", () => {
    expect(
      summaryOf("BATTLE_COMPLETED", {
        completionReason: "ALLY_DEFEATED",
        completedTurn: 8,
        totalScore: 1234,
        breakCount: 2,
      }),
    ).toBe("戦闘が終了しました（最後の編成が全滅、総スコア 1,234、ブレイク 2回）。");
  });

  it("keeps the wording of the other modes without the stages", () => {
    expect(formatEvent({ type: "TURN_STARTED", details: { turnNumber: 8 } }, roster).summary).toBe(
      "ターン8を開始しました。",
    );
    expect(
      formatEvent(
        {
          type: "FORMATION_DEPLOYED",
          details: { side: "ALLY", formationNumber: 2, battleUnitIds: ["ally:2"] },
        },
        roster,
      ).summary,
    ).toBe("味方の編成2が出撃: アルファ");
  });

  it("falls back to the generic presentation when the details have an unexpected shape", () => {
    expect(summaryOf("FORMATION_ENDED", { formationNumber: "1" })).toBe("- → -");
  });

  it("tells the removals at a formation's end from the other reasons, for effects and markers", () => {
    const effect = {
      battleUnitId: "enemy:1",
      effectActionDefinitionId: "ACT_DEBUFF",
      cascaded: false,
    };
    expect(summaryOf("EFFECT_EXPIRED", { ...effect, reason: "SOURCE_FORMATION_ENDED" })).toContain(
      "理由: 付与者の編成が終了",
    );
    expect(summaryOf("EFFECT_EXPIRED", { ...effect, reason: "TIME_LIMIT" })).toContain(
      "理由: TIME_LIMIT",
    );
    expect(
      summaryOf("MARKER_REMOVED", {
        markerId: "MARKER_X",
        targetUnitId: "enemy:1",
        reason: "SOURCE_FORMATION_ENDED",
      }),
    ).toBe("ボス役のマーカー「MARKER_X」が解除されました（理由: 付与者の編成が終了）。");
    expect(
      summaryOf("MARKER_REMOVED", {
        markerId: "MARKER_X",
        targetUnitId: "enemy:1",
        reason: "REMOVED",
      }),
    ).toBe("- → -");
  });
});
