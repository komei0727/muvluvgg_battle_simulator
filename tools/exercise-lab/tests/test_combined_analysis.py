"""複合戦術演習の記述統計。合計スコアと、編成ごとの成績。"""

import pytest

from exercise_lab.combined_analysis import ANALYZER, case_statistics, describe_statistics


def stage(number: int, score: int, turns: tuple[int, int], reason: str, breaks: int = 1):
    return {
        "formationNumber": number,
        "startTurn": turns[0],
        "endTurn": turns[1],
        "endReason": reason,
        "score": score,
        "breakCount": breaks,
    }


def run(*stages, reason="TURN_LIMIT_REACHED"):
    return {
        "totalScore": sum(s["score"] for s in stages),
        "breakCount": sum(s["breakCount"] for s in stages),
        "completionReason": reason,
        "completedTurn": stages[-1]["endTurn"],
        "stages": list(stages),
    }


RUNS = [
    run(stage(1, 100, (1, 5), "TURN_LIMIT_REACHED", 2), stage(2, 40, (6, 7), "DEFEATED")),
    run(stage(1, 200, (1, 3), "DEFEATED"), stage(2, -20, (4, 8), "TURN_LIMIT_REACHED", 0)),
    run(stage(1, 300, (1, 5), "TURN_LIMIT_REACHED"), stage(2, 0, (6, 6), "DEFEATED", 0)),
]


def test_total_and_each_formation_are_summarized():
    stats = case_statistics(RUNS)

    assert stats["totalScore"]["mean"] == pytest.approx((140 + 180 + 300) / 3)
    assert stats["breakCount"]["summary"]["max"] == 3
    first, second = stats["formations"]
    assert (first["formationNumber"], second["formationNumber"]) == (1, 2)
    assert first["score"]["mean"] == pytest.approx(200)
    # 負の編成別スコア（R-CEX-06 #8）を0へ切り上げない。
    assert second["score"]["min"] == -20
    # 生存ターンは編成内で数える（通算ターンではない）。
    assert first["survivedTurns"]["summary"]["mean"] == pytest.approx((5 + 3 + 5) / 3)
    assert [e["value"] for e in second["survivedTurns"]["distribution"]] == [1, 2, 5]
    assert second["endReasons"]["DEFEATED"] == {"count": 2, "ratio": pytest.approx(2 / 3)}
    assert second["breakCount"]["mean"] == pytest.approx(1 / 3)


def test_the_expected_best_of_five_needs_five_trials():
    few = case_statistics(RUNS)["expectedBest"]
    assert (few["bestOf"], few["value"], few["reliable"]) == (5, None, False)

    five = [run(stage(1, s, (1, 5), "TURN_LIMIT_REACHED")) for s in (10, 20, 30, 40, 50)]
    # 5件から5件を選ぶ最大値は、必ず標本の最大になる。
    assert case_statistics(five)["expectedBest"]["value"] == pytest.approx(50)


def test_the_text_names_each_formation():
    text = "\n".join(describe_statistics(case_statistics(RUNS)))

    assert "5回のうちのベスト" in text and "-" in text
    assert "編成1" in text and "編成2" in text
    assert "全滅" in text and "生存ターン" in text


def test_csv_has_columns_per_formation_and_leaves_missing_formations_blank():
    row = {c.name: c.value(RUNS[1]) for c in ANALYZER.csv_columns}

    assert row["total_score"] == 180
    assert row["formation1_score"] == 200
    assert row["formation1_survived_turns"] == 3
    assert row["formation1_end_reason"] == "DEFEATED"
    assert row["formation2_score"] == -20
    assert row["formation2_break_count"] == 0
    assert row["formation3_score"] is None
