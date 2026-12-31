"""行列ゲームの均衡。"""

import numpy as np
import pytest

from total_war_lab.equilibrium import solve


def test_a_cycle_is_mixed_evenly():
    found = solve(np.array([[0.5, 1, 0], [0, 0.5, 1], [1, 0, 0.5]]))
    assert found.row.mix == pytest.approx([1 / 3] * 3)
    assert found.column.mix == pytest.approx([1 / 3] * 3)
    assert found.value == pytest.approx(0.5)


def test_a_dominant_choice_takes_everything():
    found = solve(np.array([[0.5, 0.6, 0.7], [0.4, 0.5, 0.9], [0.3, 0.1, 0.5]]))
    assert found.row.mix == pytest.approx([1, 0, 0])


def test_a_known_game_that_is_not_symmetric():
    # 行は 3:2 で混ぜると、どちらの列にも 0.6 になる。列は 1:4。
    found = solve(np.array([[1.0, 0.5], [0.0, 0.75]]))
    assert found.row.mix == pytest.approx([0.6, 0.4])
    assert found.column.mix == pytest.approx([0.2, 0.8])
    assert found.value == pytest.approx(0.6)


@pytest.mark.parametrize("levels", [2, 3, 1000])
def test_neither_side_can_do_better_alone(levels):
    """同点の多い表（全勝・全敗・五分だけ）でも、行と列の数が違っても解ける。"""
    random = np.random.default_rng(levels)
    for shape in ((1, 4), (5, 2), (12, 12), (40, 40)):
        payoff = random.integers(0, levels, shape) / (levels - 1)
        found = solve(payoff)
        assert found.row.mix.sum() == pytest.approx(1)
        assert (found.row.mix @ payoff).min() == pytest.approx(found.value)
        assert (payoff @ found.column.mix).max() == pytest.approx(found.value)


def test_a_single_equilibrium_is_reported_as_such():
    found = solve(np.array([[0.5, 1, 0], [0, 0.5, 1], [1, 0, 0.5]]))
    assert found.row.unique and found.column.unique
    assert found.row.highest == pytest.approx([1 / 3] * 3)


def test_equal_formations_are_mixed_evenly_and_any_of_them_can_take_everything():
    found = solve(np.full((4, 4), 0.5))
    assert not found.row.unique
    assert found.row.mix == pytest.approx([0.25] * 4)
    assert found.row.highest == pytest.approx([1] * 4)


def test_two_formations_with_the_same_matchups_share_the_same_place():
    # 3すくみの1つ目と同じ相性の編成が、もう1つある。
    cycle = np.array([[0.5, 0.5, 1, 0], [0.5, 0.5, 1, 0], [0, 0, 0.5, 1], [1, 1, 0, 0.5]])
    found = solve(cycle)
    assert found.row.mix == pytest.approx([1 / 6, 1 / 6, 1 / 3, 1 / 3])
    assert found.row.highest == pytest.approx([1 / 3] * 4)


def test_the_highest_share_counts_formations_the_even_mix_leaves_out():
    # 1つ目は、2つ目がどの相手にも同じかそれ以上に勝つ。それでも1割までは混ぜられる。
    found = solve(np.array([[0.875, 0.3125], [0.875, 0.9375], [0.875, 0.78125]]))
    assert found.row.mix[0] < found.row.highest[0] == pytest.approx(0.1)
    assert found.row.highest[1] == pytest.approx(1)


@pytest.mark.parametrize("levels", [3, 5, 9])
def test_the_order_of_the_formations_does_not_matter(levels):
    random = np.random.default_rng(levels)
    several = 0
    for _ in range(40):
        upper = np.triu(random.integers(0, levels, (6, 6)) / (levels - 1), 1)
        payoff = upper + np.tril(1 - upper.T, -1)
        np.fill_diagonal(payoff, 0.5)
        order = random.permutation(6)
        found, moved = solve(payoff), solve(payoff[np.ix_(order, order)])
        assert moved.row.mix == pytest.approx(found.row.mix[order], abs=1e-6)
        assert moved.row.highest == pytest.approx(found.row.highest[order], abs=1e-6)
        assert (found.row.highest >= found.row.mix - 1e-6).all()
        several += not found.row.unique
    assert several


def test_an_equilibrium_is_unique_only_if_both_sides_are():
    one_sided = np.array([[0.5, 0.5], [0.4, 0.4]])
    for payoff in (one_sided, 1 - one_sided.T):
        assert not solve(payoff).unique
    assert solve(np.array([[0.5, 0.6], [0.4, 0.5]])).unique
