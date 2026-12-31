"""行列ゲームの均衡。"""

import numpy as np
import pytest

from total_war_lab.equilibrium import solve


def test_a_cycle_is_mixed_evenly():
    found = solve(np.array([[0.5, 1, 0], [0, 0.5, 1], [1, 0, 0.5]]))
    assert found.row == pytest.approx([1 / 3] * 3)
    assert found.column == pytest.approx([1 / 3] * 3)
    assert found.value == pytest.approx(0.5)


def test_a_dominant_choice_takes_everything():
    found = solve(np.array([[0.5, 0.6, 0.7], [0.4, 0.5, 0.9], [0.3, 0.1, 0.5]]))
    assert found.row == pytest.approx([1, 0, 0])


def test_a_known_game_that_is_not_symmetric():
    # 行は 3:2 で混ぜると、どちらの列にも 0.6 になる。列は 1:4。
    found = solve(np.array([[1.0, 0.5], [0.0, 0.75]]))
    assert found.row == pytest.approx([0.6, 0.4])
    assert found.column == pytest.approx([0.2, 0.8])
    assert found.value == pytest.approx(0.6)


@pytest.mark.parametrize("levels", [2, 3, 1000])
def test_neither_side_can_do_better_alone(levels):
    """同点の多い表（全勝・全敗・五分だけ）でも、行と列の数が違っても解ける。"""
    random = np.random.default_rng(levels)
    for shape in ((1, 4), (5, 2), (12, 12), (40, 40)):
        payoff = random.integers(0, levels, shape) / (levels - 1)
        found = solve(payoff)
        assert found.row.sum() == pytest.approx(1)
        assert (found.row @ payoff).min() == pytest.approx(found.value)
        assert (payoff @ found.column).max() == pytest.approx(found.value)
