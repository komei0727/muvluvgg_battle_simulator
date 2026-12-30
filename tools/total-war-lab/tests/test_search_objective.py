"""重み付きの勝率と、対応のある差の区間。"""

import pytest

from mlgg_lab_common.interactive.trials import INTERVAL_95, INTERVAL_99
from mlgg_lab_common.search.problem import Matchup
from total_war_lab.search_objective import WinRateObjective, WinRateSettings, paired_interval


def objective(draw=0.5, **weights):
    return WinRateObjective(WinRateSettings(drawValue=draw), weights or {"fast": 3.0, "slow": 1.0})


def trial(**outcomes):
    """`fast=(味方のときの結果, 敵のときの結果)`。"""
    return {
        Matchup(opponentId=opponent, side=side): {"outcome": outcome}
        for opponent, pair in outcomes.items()
        for side, outcome in zip(("ALLY", "ENEMY"), pair, strict=True)
    }


@pytest.mark.parametrize(
    ("fast", "slow", "expected"),
    [
        # 敵の側についた試合は `ALLY_LOSE` が勝ち。
        (("ALLY_WIN", "ALLY_LOSE"), ("ALLY_WIN", "ALLY_LOSE"), 1.0),
        (("ALLY_LOSE", "ALLY_WIN"), ("ALLY_LOSE", "ALLY_WIN"), 0.0),
        # 先に動ける味方の側だけ勝つ。
        (("ALLY_WIN", "ALLY_WIN"), ("ALLY_WIN", "ALLY_WIN"), 0.5),
        # 重みは3対1。
        (("ALLY_WIN", "ALLY_LOSE"), ("ALLY_LOSE", "ALLY_WIN"), 0.75),
        (("DRAW", "DRAW"), ("ALLY_LOSE", "ALLY_WIN"), 0.375),
    ],
)
def test_the_score_is_the_weighted_mean_over_opponents_and_sides(fast, slow, expected):
    assert objective().score(trial(fast=fast, slow=slow)) == pytest.approx(expected)


def test_a_draw_is_worth_what_the_settings_say_on_either_side():
    drawn = trial(fast=("DRAW", "DRAW"), slow=("DRAW", "DRAW"))

    assert objective(draw=0.0).score(drawn) == 0.0
    assert objective(draw=0.2).score(drawn) == pytest.approx(0.2)


def test_the_estimate_and_the_difference_are_taken_run_by_run():
    won = trial(fast=("ALLY_WIN", "ALLY_LOSE"), slow=("ALLY_WIN", "ALLY_LOSE"))
    lost = trial(fast=("ALLY_LOSE", "ALLY_WIN"), slow=("ALLY_LOSE", "ALLY_WIN"))
    rate = objective()

    assert rate.estimate([won, lost, won, won]) == {"sampleCount": 4, "winRate": 0.75}
    found = rate.difference([won, lost, lost, lost], [won, won, won, lost], INTERVAL_95)
    assert found.delta == pytest.approx(0.5)
    assert found.interval[0] < 0.5 < found.interval[1]


def test_the_interval_matches_the_adjusted_paired_formula():
    # 10試行のうち6勝ち越し・1負け越し。足した後は n=12、合計5、二乗和8。
    deltas = [1] * 6 + [-1] + [0] * 3
    center, error = 5 / 12, ((8 / 12 - (5 / 12) ** 2) / 12) ** 0.5

    low, high = paired_interval(deltas, INTERVAL_95)

    assert (low, high) == pytest.approx((center - 1.959964 * error, center + 1.959964 * error))


def test_equal_differences_in_a_few_runs_do_not_give_a_zero_width():
    for deltas in ([0.0] * 8, [1.0] * 4):
        low, high = paired_interval(deltas, INTERVAL_99)
        assert low < high
    # 全敗から全勝へ変われば、8戦でも区別できる。
    assert paired_interval([1.0] * 8, INTERVAL_99)[0] > 0
    assert paired_interval([1.0], INTERVAL_99) is None
