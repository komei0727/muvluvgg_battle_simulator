import { describe, expect, it } from "vitest";
import catalogFixture from "../../test/fixtures/m4.5-catalog.json";
import successFixture from "../../test/fixtures/combined-exercise-success.json";
import type {
  BattleSimulationCatalogResponse,
  CombinedExerciseResponse,
  CombinedExerciseResultResponse,
} from "../../shared/api/api-contract.js";
import {
  describeCombinedExerciseResult,
  selectCombinedExerciseResultView,
  selectCombinedExerciseRoster,
} from "./combined-exercise-result-projector.js";

const catalog = catalogFixture as unknown as BattleSimulationCatalogResponse;
// 生成fixture: 編成1は全滅、編成2・3は5ターン経過。ボスは3回ブレイクし、取り巻きは1体撃破。
const response = successFixture as unknown as CombinedExerciseResponse;

function withResult(result: Partial<CombinedExerciseResultResponse>): CombinedExerciseResponse {
  return { ...response, result: { ...response.result, ...result } };
}

// UI-UT-CEX-008（01_UI要求・画面設計.md §7.6）。
describe("selectCombinedExerciseResultView", () => {
  it("UI-UT-CEX-008: projects a run mixing a wiped-out formation with ones that spent their 5 turns", () => {
    const view = selectCombinedExerciseResultView(response, catalog);

    expect(view).toMatchObject({
      totalScore: 4335,
      breakCount: 3,
      completedTurn: 11,
      turnLimit: 15,
      completionReasonLabel: "最後の編成が5ターン経過",
      encounterName: catalog.combinedExerciseEncounters!.find(
        (encounter) => encounter.encounterId === response.encounterId,
      )!.displayName,
      battleId: response.battleId,
      catalogRevision: response.catalogRevision,
      negativeFormationNumbers: [],
    });
    expect(view.stages).toEqual([
      {
        formationNumber: 1,
        score: 990,
        shareText: "22.8%",
        breakCount: 1,
        turns: "1",
        turnCount: 1,
        endReasonLabel: "全滅",
      },
      {
        formationNumber: 2,
        score: 2422,
        shareText: "55.9%",
        breakCount: 1,
        turns: "2〜6",
        turnCount: 5,
        endReasonLabel: "5ターン経過",
      },
      {
        formationNumber: 3,
        score: 923,
        shareText: "21.3%",
        breakCount: 1,
        turns: "7〜11",
        turnCount: 5,
        endReasonLabel: "5ターン経過",
      },
    ]);
  });

  it("keeps the breakdown and its total consistent with the total score and break count", () => {
    const { stages, total, totalScore, breakCount } = selectCombinedExerciseResultView(
      response,
      catalog,
    );

    expect(stages.reduce((sum, stage) => sum + stage.score, 0)).toBe(totalScore);
    expect(stages.reduce((sum, stage) => sum + stage.breakCount, 0)).toBe(breakCount);
    expect(total).toEqual({
      score: 4335,
      shareText: "100%",
      breakCount: 3,
      turns: "1〜11",
      turnCount: 11,
    });
  });

  it("orders the breaks and writes the formation, both turns and the overkill damage", () => {
    const view = selectCombinedExerciseResultView(
      withResult({ breaks: response.result.breaks.toReversed() }),
      catalog,
    );

    expect(view.breaks).toEqual([
      {
        breakNumber: 1,
        when: "編成1・1ターン目（通算1）",
        overkillDamage: 90,
        cumulativeScoreAtBreak: 990,
        sourceLabel: "UI Fixture Ally",
      },
      {
        breakNumber: 2,
        when: "編成2・2ターン目（通算3）",
        overkillDamage: 184,
        cumulativeScoreAtBreak: 2254,
        sourceLabel: "UI Fixture Guard",
      },
      {
        breakNumber: 3,
        when: "編成3・1ターン目（通算7）",
        overkillDamage: 85,
        cumulativeScoreAtBreak: 3599,
        sourceLabel: "UI Fixture Guard",
      },
    ]);
  });

  it("names a break without a source unit as a memory effect", () => {
    const [first] = response.result.breaks;
    const { sourceUnitDefinitionId: _omitted, ...withoutSource } = first!;
    const view = selectCombinedExerciseResultView(withResult({ breaks: [withoutSource] }), catalog);

    expect(view.breaks[0]!.sourceLabel).toBe("メモリー効果");
  });

  it("lists the defeated escorts with the formation and both turns, and none when no escort fell", () => {
    expect(selectCombinedExerciseResultView(response, catalog).escortDefeats).toEqual([
      {
        battleUnitId: "enemy:1",
        displayName: "UI Fixture Combined Exercise Escort",
        when: "編成1・1ターン目（通算1）",
      },
    ]);
    expect(
      selectCombinedExerciseResultView(withResult({ escortDefeats: [] }), catalog).escortDefeats,
    ).toEqual([]);
  });

  it("shows a negative formation score as is, without a share, and names the formation", () => {
    const [first, second, third] = response.result.stages;
    const view = selectCombinedExerciseResultView(
      withResult({
        totalScore: 3000,
        stages: [first!, { ...second!, score: -200 }, { ...third!, score: 2210 }],
      }),
      catalog,
    );

    expect(view.stages.map((stage) => [stage.score, stage.shareText])).toEqual([
      [990, "33.0%"],
      [-200, "—"],
      [2210, "73.7%"],
    ]);
    expect(view.negativeFormationNumbers).toEqual([2]);
    expect(view.total.shareText).toBe("—");
  });

  it("has no share when the total score is 0", () => {
    const [first] = response.result.stages;
    const view = selectCombinedExerciseResultView(
      withResult({ totalScore: 0, stages: [{ ...first!, score: 0 }] }),
      catalog,
    );

    expect(view.stages[0]!.shareText).toBe("—");
    expect(view.turnLimit).toBe(5);
  });

  it("labels the wiped-out last formation, and shows unknown codes and an unresolved encounter as is", () => {
    expect(
      selectCombinedExerciseResultView(withResult({ completionReason: "ALLY_DEFEATED" }), catalog)
        .completionReasonLabel,
    ).toBe("最後の編成が全滅");

    const [first] = response.result.stages;
    const unknown = selectCombinedExerciseResultView({
      ...withResult({ completionReason: "NEW_REASON", stages: [{ ...first!, endReason: "NEW" }] }),
      encounterId: "ENC_GONE",
    });
    expect(unknown.completionReasonLabel).toBe("NEW_REASON");
    expect(unknown.stages[0]!.endReasonLabel).toBe("NEW");
    expect(unknown.encounterName).toBe("ENC_GONE");
  });

  it("summarizes the run in one line with the same wording", () => {
    expect(describeCombinedExerciseResult(response.result)).toBe(
      "総スコア 4,335 / ブレイク 3回 / 最後の編成が5ターン経過 (turn 11 / 15)",
    );
  });
});

describe("selectCombinedExerciseRoster (03_API・データ連携設計.md §10.2)", () => {
  it("holds every formation's units with the appearance number, and puts the boss first among the enemies", () => {
    const roster = selectCombinedExerciseRoster(response, catalog);

    expect(
      roster.map((entry) => [
        entry.battleUnitId,
        entry.displayName,
        entry.formationNumber,
        entry.appearanceNumber,
        entry.boss,
      ]),
    ).toEqual([
      ["ally:1", "UI Fixture Ally", 1, 1, false],
      ["ally:2", "UI Fixture Ally", 2, 2, false],
      ["ally:3", "UI Fixture Guard", 2, 1, false],
      ["ally:4", "UI Fixture Ally", 3, 3, false],
      ["ally:5", "UI Fixture Guard", 3, 2, false],
      ["enemy:2", "UI Fixture Combined Exercise Boss", 1, 1, true],
      ["enemy:1", "UI Fixture Combined Exercise Escort", 1, 1, false],
    ]);
  });
});
