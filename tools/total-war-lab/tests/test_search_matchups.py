"""相手ごとの成績: 自分の側から見た試合の流れと、率・区間・差。"""

import pytest

from mlgg_lab_common.search.problem import Matchup
from total_war_lab.search_courses import course_of
from total_war_lab.search_matchups import opponent_difference, opponent_report, rate
from total_war_lab.search_objective import WinRateObjective, WinRateSettings

OBJECTIVE = WinRateObjective(WinRateSettings(), {"fast": 3.0, "slow": 1.0})


def battle(outcome, *stages):
    """`stages` は（味方の編成, 敵の編成, 全滅した陣営…）。1戦につき1ターン。"""
    return {
        "outcome": outcome,
        "completedTurn": len(stages),
        "stages": [
            {
                "stageNumber": turn,
                "allyFormationNumber": ally,
                "enemyFormationNumber": enemy,
                "startTurn": turn,
                "endTurn": turn,
                "defeatedSides": list(beaten),
            }
            for turn, (ally, enemy, *beaten) in enumerate(stages, start=1)
        ],
    }


# 味方の1番手が2人抜きする。
SWEEP = battle("ALLY_WIN", (1, 1, "ENEMY"), (1, 2, "ENEMY"))
# 味方の1番手が負け、2番手が2人抜きで取り返す。
COMEBACK = battle("ALLY_WIN", (1, 1, "ALLY"), (2, 1, "ENEMY"), (2, 2, "ENEMY"))
# 味方が初戦に勝ち、その後2連敗する。
COLLAPSE = battle("ALLY_LOSE", (1, 1, "ENEMY"), (1, 2, "ALLY"), (2, 2, "ALLY"))
# 1番手どうしが相打ちになり、2番手どうしが決着しない。
STALEMATE = battle("DRAW", (1, 1, "ALLY", "ENEMY"), (2, 2))


def trial(ally, enemy, opponent="fast"):
    """1つの試行番号。自分が味方の側・敵の側についたときの試合。"""
    return {
        Matchup(opponentId=opponent, side="ALLY"): ally,
        Matchup(opponentId=opponent, side="ENEMY"): enemy,
        Matchup(opponentId="slow" if opponent == "fast" else "fast", side="ALLY"): SWEEP,
        Matchup(opponentId="slow" if opponent == "fast" else "fast", side="ENEMY"): SWEEP,
    }


def report(*trials, opponent="fast"):
    return opponent_report(OBJECTIVE, trials, opponent)


def counted(found):
    return (found["hits"], found["total"])


# -- 試合の流れ ------------------------------------------------------------------


def test_a_course_is_read_from_the_side_the_candidate_took():
    own = course_of("ALLY", COLLAPSE)
    other = course_of("ENEMY", COLLAPSE)

    assert (own.result, other.result) == ("LOSE", "WIN")
    assert [(b.own, b.opponent, b.winner) for b in own.bouts] == [
        (1, 1, "OWN"),
        (1, 2, "OPPONENT"),
        (2, 2, "OPPONENT"),
    ]
    assert [(b.own, b.opponent, b.winner) for b in other.bouts] == [
        (1, 1, "OPPONENT"),
        (2, 1, "OWN"),
        (2, 2, "OWN"),
    ]


def test_bouts_without_a_winner_say_why():
    course = course_of("ENEMY", STALEMATE)

    assert course.result == "DRAW"
    assert [b.winner for b in course.bouts] == ["BOTH_DEFEATED", "UNDECIDED"]


def test_the_same_course_is_equal_whatever_the_side_and_the_turns():
    mirrored = battle("ALLY_LOSE", (1, 1, "ALLY"), (2, 1, "ALLY"))
    slower = mirrored | {
        "completedTurn": 9,
        "stages": [s | {"endTurn": s["endTurn"] + 3} for s in mirrored["stages"]],
    }

    assert course_of("ALLY", SWEEP) == course_of("ENEMY", mirrored) == course_of("ENEMY", slower)


# -- 率 --------------------------------------------------------------------------


def test_wins_are_counted_from_both_sides_and_apart():
    found = report(trial(SWEEP, SWEEP), trial(COMEBACK, COLLAPSE), trial(STALEMATE, SWEEP))

    assert found["runs"] == 3
    # 味方側 勝ち・勝ち・引き分け、敵側 負け・勝ち・負け。
    assert counted(found["winRate"]) == (3.5, 6)
    assert found["winRate"]["value"] == pytest.approx(3.5 / 6)
    assert counted(found["winRateAsAlly"]) == (2.5, 3)
    assert counted(found["winRateAsEnemy"]) == (1, 3)
    assert counted(found["drawRate"]) == (1, 6)


def test_only_the_asked_opponent_is_counted():
    # `slow` との試合は、味方側で勝ち、敵側で負ける。
    assert counted(report(trial(COLLAPSE, SWEEP), opponent="slow")["winRate"]) == (1, 2)
    assert counted(report(trial(COLLAPSE, SWEEP))["winRate"]) == (0, 2)


def test_the_first_bout_counts_only_when_the_opponent_alone_falls():
    found = report(trial(COLLAPSE, COMEBACK), trial(COMEBACK, STALEMATE))

    # 味方側は勝ち・負け、敵側は勝ち・相打ち。
    assert counted(found["firstBoutWinRate"]) == (2, 4)


def test_a_streak_is_the_next_bout_of_the_formation_that_stayed():
    found = report(trial(SWEEP, COLLAPSE), trial(COLLAPSE, STALEMATE))

    # 自分が勝って残り、次の相手がいたのは SWEEP の1戦目（勝ち）・COLLAPSE（敵側）の2戦目（勝ち）・
    # COLLAPSE（味方側）の1戦目（負け）。最後の相手を倒した戦と、相打ちの後は数えない。
    assert counted(found["streakRate"]) == (2, 3)
    # 相手が勝って残ったのは COLLAPSE（敵側）の1戦目（次は負け）と、
    # COLLAPSE（味方側）の2戦目（次も勝ち）。
    assert counted(found["opponentStreakRate"]) == (1, 2)


def test_every_pair_of_formations_is_counted_from_the_own_side():
    found = report(trial(SWEEP, COLLAPSE), trial(COLLAPSE, STALEMATE))["bouts"]

    # 味方側 SWEEP・COLLAPSE、敵側 COLLAPSE・STALEMATE。相打ちと決着の無い戦は、勝ちに数えない。
    assert {(b["own"], b["opponent"]): counted(b["winRate"]) for b in found} == {
        (1, 1): (2, 4),
        (1, 2): (1, 2),
        (2, 1): (1, 1),
        (2, 2): (1, 3),
    }
    assert [(b["own"], b["opponent"]) for b in found] == [(1, 1), (1, 2), (2, 1), (2, 2)]


def test_a_rate_without_a_chance_has_no_value():
    found = report(trial(STALEMATE, STALEMATE))

    assert found["streakRate"] == {
        "value": None,
        "hits": 0,
        "total": 0,
        "confidenceInterval95": None,
    }


# -- 区間 ------------------------------------------------------------------------


def test_the_interval_of_a_plain_rate_adds_two_wins_and_two_losses():
    # 10回に9回。足した後は 11/14。
    found = rate([(1, 1)] * 9 + [(0, 1)])

    center = 11 / 14
    half = 1.959964 * (center * (1 - center) / 14) ** 0.5
    assert found["value"] == 0.9
    assert found["confidenceInterval95"] == pytest.approx(
        [center - half, min(1.0, center + half)], abs=1e-6
    )


def test_the_interval_never_collapses_when_every_battle_ends_the_same_way():
    for tallies in ([(2, 2)] * 8, [(0, 2)] * 8):
        low, high = rate(tallies)["confidenceInterval95"]
        assert 0 <= low < high <= 1
        assert high - low > 0.1


def test_battles_of_one_run_are_not_counted_as_separate_evidence():
    # 両陣営が必ず同じ結果になるなら、戦の数が倍でも、分かることは試行の数ぶんだけ。
    paired = rate([(2, 2)] * 5 + [(0, 2)] * 5)["confidenceInterval95"]
    single = rate([(1, 1)] * 5 + [(0, 1)] * 5)["confidenceInterval95"]

    assert paired == pytest.approx(single)


# -- 差 --------------------------------------------------------------------------


def test_the_difference_is_taken_against_the_one_opponent():
    before = [trial(COLLAPSE, SWEEP)] * 8
    after = [trial(SWEEP, SWEEP)] * 8

    found = opponent_difference(OBJECTIVE, before, after, "fast")
    assert found.delta == 0.5
    assert found.interval[0] < 0.5 < found.interval[1]
    # もう片方の相手との成績は変わっていない。
    assert opponent_difference(OBJECTIVE, before, after, "slow").delta == 0
