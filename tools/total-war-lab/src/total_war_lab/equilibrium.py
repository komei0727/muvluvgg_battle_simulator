"""2人ゼロ和の行列ゲームの均衡（相手に読まれても、期待勝率がいちばん下がりにくい混ぜ方）。

勝率の表をそのまま利得とする。線形計画の単体法で解く。
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

_EPSILON = 1e-9
# 最急降下の選び方は同点が多い表で同じ基底を巡ることがある。この回数を超えたら、巡らない選び方
# （添字の小さい順）へ切り替える。
_PIVOTS_PER_LINE = 10
_MAX_PIVOTS_PER_LINE = 1000
_TOLERANCE = 1e-6


@dataclass(frozen=True)
class Equilibrium:
    # 行の側・列の側が、それぞれの編成を選ぶ割合。合計は1。
    row: np.ndarray
    column: np.ndarray
    # 両者がこの割合で選んだときの、行の側の勝率。
    value: float


def solve(payoff: np.ndarray) -> Equilibrium:
    """`payoff` は行の側の勝率（0〜1）。"""
    rows, columns = payoff.shape
    # 全要素が正なら、列の側の問題は「B y ≤ 1 のもとで y の合計を最大にする」に
    # なり、y = 0 から始められる。
    tableau = np.zeros((rows + 1, columns + rows + 1))
    tableau[:rows, :columns] = payoff + 1.0
    tableau[:rows, columns : columns + rows] = np.eye(rows)
    tableau[:rows, -1] = 1.0
    tableau[rows, :columns] = -1.0
    basis = np.arange(columns, columns + rows)
    lines = rows + columns
    for step in range(_MAX_PIVOTS_PER_LINE * lines):
        reduced = tableau[rows, :-1]
        improving = np.flatnonzero(reduced < -_EPSILON)
        if not improving.size:
            break
        steepest = step < _PIVOTS_PER_LINE * lines
        entering = int(np.argmin(reduced)) if steepest else int(improving[0])
        limited = np.flatnonzero(tableau[:rows, entering] > _EPSILON)
        ratios = tableau[limited, -1] / tableau[limited, entering]
        tied = limited[ratios <= ratios.min() + _EPSILON]
        leaving = int(tied[np.argmin(basis[tied])])
        pivot_row = tableau[leaving] / tableau[leaving, entering]
        tableau -= np.outer(tableau[:, entering], pivot_row)
        tableau[leaving] = pivot_row
        basis[leaving] = entering
    scale = 1.0 / tableau[rows, -1]
    column = np.zeros(columns + rows)
    column[basis] = tableau[:rows, -1]
    found = Equilibrium(
        row=_mix(tableau[rows, columns : columns + rows]),
        column=_mix(column[:columns]),
        value=float(scale - 1.0),
    )
    # 読まれても `value` を下回らず、相手も上回らせない。どちらかでも崩れていれば解けていない。
    lowest, highest = (found.row @ payoff).min(), (payoff @ found.column).max()
    if lowest < found.value - _TOLERANCE or highest > found.value + _TOLERANCE:
        raise ArithmeticError(f"均衡を求められない（{lowest} / {found.value} / {highest}）")
    return found


def _mix(weights: np.ndarray) -> np.ndarray:
    kept = np.where(weights > _EPSILON, weights, 0.0)
    return kept / kept.sum()
