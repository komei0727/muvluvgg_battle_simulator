"""2人ゼロ和の行列ゲームの均衡（相手に読まれても、期待勝率がいちばん下がりにくい混ぜ方）。

勝率の表をそのまま利得とする。線形計画の単体法で解く。

均衡は1通りとは限らない（互角の編成どうしなら、どう混ぜてもよい）。単体法が返す1つは編成の並び順で
変わるので、そのままは使わず、並び順に依らない次の2つを求める。

- `mix`: 均衡のうち、割合の2乗の和がいちばん小さい（偏りの少ない）もの。1つに決まる
- `highest`: それぞれの編成が、いずれかの均衡で選ばれる割合の最大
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
class Side:
    # 編成を選ぶ割合。合計は1。
    mix: np.ndarray
    # いずれかの均衡での割合の最大。均衡が1通りなら `mix` と同じ。
    highest: np.ndarray

    @property
    def unique(self) -> bool:
        return bool((self.highest - self.mix).max() < _TOLERANCE)


@dataclass(frozen=True)
class Equilibrium:
    row: Side
    column: Side
    # 両者が均衡のとおりに選んだときの、行の側の勝率。どの均衡でも同じ。
    value: float

    @property
    def unique(self) -> bool:
        """片方の混ぜ方が1通りでも、もう片方はそうとは限らない。"""
        return self.row.unique and self.column.unique


def solve(payoff: np.ndarray) -> Equilibrium:
    """`payoff` は行の側の勝率（0〜1）。"""
    column = _Optimal(payoff)
    # 立場を入れ替えると、行の側は「相手の勝率を下げる側」になる。
    row = _Optimal(1.0 - payoff.T)
    found = Equilibrium(
        row=Side(row.most_even(), row.highest()),
        column=Side(column.most_even(), column.highest()),
        value=column.value,
    )
    # 読まれても `value` を下回らず、相手も上回らせない。どちらかでも崩れていれば解けていない。
    lowest, highest = (found.row.mix @ payoff).min(), (payoff @ found.column.mix).max()
    if lowest < found.value - _TOLERANCE or highest > found.value + _TOLERANCE:
        raise ArithmeticError(f"均衡を求められない（{lowest} / {found.value} / {highest}）")
    return found


def highest_row_shares(payoff: np.ndarray) -> np.ndarray:
    """行の側の `highest` だけを求める。"""
    return _Optimal(1.0 - payoff.T).highest()


class _Optimal:
    """列の側（`payoff` を下げる側）の、最適な混ぜ方の全体。"""

    def __init__(self, payoff: np.ndarray) -> None:
        rows, self._columns = payoff.shape
        # 全要素が正なら「B y ≤ 1 のもとで y の合計を最大にする」問題になり、y = 0 から始められる。
        tableau = np.zeros((rows + 1, self._columns + rows + 1))
        tableau[:rows, : self._columns] = payoff + 1.0
        tableau[:rows, self._columns : -1] = np.eye(rows)
        tableau[:rows, -1] = 1.0
        tableau[rows, : self._columns] = -1.0
        self._basis = np.arange(self._columns, self._columns + rows)
        self._tableau = tableau
        _maximize(tableau, self._basis, np.ones(tableau.shape[1] - 1, dtype=bool))
        self._total = tableau[rows, -1]
        self.value = float(1.0 / self._total - 1.0)
        # 合計を変えずに増やせる変数。基底の外に無ければ、最適な混ぜ方は1つだけ。
        self._free = tableau[rows, :-1] <= _EPSILON
        self._single = int(self._free.sum()) == rows

    def highest(self) -> np.ndarray:
        if self._single:
            return self._mix(self._tableau, self._basis)
        return np.array([self._best(goal)[i] for i, goal in enumerate(np.eye(self._columns))])

    def most_even(self) -> np.ndarray:
        """原点にいちばん近い点。端の点を足しながら、その中の最も近い点へ寄せる（Wolfe の方法）。"""
        point = self._mix(self._tableau, self._basis)
        if self._single:
            return point
        corners, weights = point[None, :], np.ones(1)
        while True:
            point = weights @ corners
            corner = self._best(-point)
            # 同じ端の点がまた返るのは、計算の誤差の範囲まで近づいたとき。
            known = np.abs(corners - corner).max(axis=1).min() <= _EPSILON
            if known or point @ point - point @ corner <= _EPSILON:
                return point
            corners, weights = np.vstack([corners, corner]), np.append(weights, 0.0)
            while True:
                target = _nearest_weights(corners)
                if target.min() > _EPSILON:
                    weights = target
                    break
                # 重みが負になる手前で止め、0になった端の点を外す。
                falling = np.flatnonzero(target <= _EPSILON)
                steps = weights[falling] / (weights[falling] - target[falling])
                weights = weights + steps.min() * (target - weights)
                kept = weights > _EPSILON
                kept[falling[np.argmin(steps)]] = False
                corners, weights = corners[kept], weights[kept] / weights[kept].sum()

    def _best(self, goal: np.ndarray) -> np.ndarray:
        """最適な混ぜ方のうち、`goal` との積がいちばん大きい端の点。"""
        tableau, basis = self._tableau.copy(), self._basis.copy()
        costs = np.append(goal, np.zeros(tableau.shape[1] - self._columns))
        tableau[-1] = costs[basis] @ tableau[:-1] - costs
        _maximize(tableau, basis, self._free)
        return self._mix(tableau, basis)

    def _mix(self, tableau: np.ndarray, basis: np.ndarray) -> np.ndarray:
        amounts = np.zeros(tableau.shape[1] - 1)
        amounts[basis] = tableau[:-1, -1]
        chosen = amounts[: self._columns] / self._total
        kept = np.where(chosen > _EPSILON, chosen, 0.0)
        return kept / kept.sum()


def _maximize(tableau: np.ndarray, basis: np.ndarray, allowed: np.ndarray) -> None:
    """最後の行を目的として、`allowed` の変数だけを基底に入れながら最大にする。"""
    lines = tableau.shape[1] - 1
    for step in range(_MAX_PIVOTS_PER_LINE * lines):
        reduced = np.where(allowed, tableau[-1, :-1], 0.0)
        improving = np.flatnonzero(reduced < -_EPSILON)
        if not improving.size:
            return
        steepest = step < _PIVOTS_PER_LINE * lines
        entering = int(np.argmin(reduced)) if steepest else int(improving[0])
        limited = np.flatnonzero(tableau[:-1, entering] > _EPSILON)
        ratios = tableau[limited, -1] / tableau[limited, entering]
        tied = limited[ratios <= ratios.min() + _EPSILON]
        leaving = int(tied[np.argmin(basis[tied])])
        pivot_row = tableau[leaving] / tableau[leaving, entering]
        tableau -= np.outer(tableau[:, entering], pivot_row)
        tableau[leaving] = pivot_row
        basis[leaving] = entering
    raise ArithmeticError("均衡の計算が終わらない")


def _nearest_weights(corners: np.ndarray) -> np.ndarray:
    """端の点を通る平面で、原点にいちばん近い点の重み。合計は1で、負になることもある。"""
    count = len(corners)
    system = np.ones((count + 1, count + 1))
    system[0, 0] = 0.0
    system[1:, 1:] = corners @ corners.T
    return np.linalg.lstsq(system, np.eye(count + 1)[0], rcond=None)[0][1:]
