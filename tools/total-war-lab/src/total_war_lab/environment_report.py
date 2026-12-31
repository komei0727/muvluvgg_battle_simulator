"""総当たりの結果から、相性表・均衡・苦手な相手をまとめる。"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

import numpy as np

from .environment_pool import Entry, Section
from .environment_store import Outcomes, needed
from .equilibrium import Side, highest_row_shares, solve
from .search_matchups import rate

# 引き分けは0.5勝。ほかの値にすると両者の勝率の合計が1にならず、均衡を求められない。
_ALLY_POINTS = {"ALLY_WIN": 1.0, "DRAW": 0.5, "ALLY_LOSE": 0.0}
# 均衡に入ったとみなす割合。
_IN_EQUILIBRIUM = 0.01
# 試行番号を選び直して均衡を求め直す回数と、その乱数の種。同じ結果からは同じ表を出す。
_RESAMPLES = 200
_RESAMPLE_SEED = 0
# 苦手な相手として挙げる数。
_WEAKNESSES = 3


def section_report(section: Section, outcomes: Outcomes) -> dict[str, Any]:
    """1つの総当たりの結果。評価の終わっていない対戦があれば、その数だけを返す。"""
    missing = sum(len(found.run_indices) for found in needed(section, outcomes))
    base = {
        "entries": [entry.id for entry in section.entries],
        "runs": section.runs,
        "missingBattles": missing,
    }
    if missing:
        return base | {"complete": False}
    points = {gap: _points(section, gap, outcomes) for gap in section.gaps}
    peers = solve(points[0].mean(axis=0)).row.mix
    return base | {
        "complete": True,
        "levelGaps": [_gap_report(section, gap, points[gap], peers) for gap in section.gaps],
    }


def ranked_entries(section: Section, report: dict[str, Any]) -> list[Entry]:
    """同格での順位の高い順。"""
    by_id = {entry.id: entry for entry in section.entries}
    return [by_id[found["id"]] for found in report["levelGaps"][0]["ranking"]]


def _points(section: Section, gap: int, outcomes: Outcomes) -> np.ndarray:
    """試行番号 × 行 × 列の、行の側の勝ち点。両陣営の平均。"""
    size = len(section.entries)
    points = np.zeros((section.runs, size, size))
    for battle in section.battles(gap):
        found = outcomes[battle.fingerprint]
        for run in range(section.runs):
            ally = _ALLY_POINTS[found[run]]
            points[run, battle.row, battle.column] += (
                ally if battle.side == "ALLY" else 1.0 - ally
            ) / 2
    if gap == 0:
        for row, column in section.pairs(0):
            points[:, column, row] = 1.0 - points[:, row, column]
        points[:, range(size), range(size)] = 0.5
    return points


def _gap_report(
    section: Section, gap: int, points: np.ndarray, peers: np.ndarray
) -> dict[str, Any]:
    ids = [entry.id for entry in section.entries]
    size = len(ids)
    rates = points.mean(axis=0)
    found = solve(rates)
    support = support_rate(points)
    cells = [[_cell(points, row, column) for column in range(size)] for row in range(size)]
    # 有力な編成。試行の選び直しでも半分以上で残るなら、今回の均衡から外れていても数える。
    # 均衡が1通りでないときは、どれかの均衡に入りうる編成をすべて数える。
    strong = {
        i for i in range(size) if found.row.highest[i] >= _IN_EQUILIBRIUM or support[i] >= 0.5
    }
    # 同じ編成どうしは評価していない（同格のときだけ）。
    others = [[c for c in range(size) if gap or c != row] for row in range(size)]

    def against(row: int, column: int) -> dict[str, Any]:
        return {"id": ids[column], "winRate": cells[row][column]}

    ranking = []
    for row in range(size):
        weak = sorted(
            (c for c in others[row] if rates[row, c] < 0.5), key=lambda c: (rates[row, c], ids[c])
        )
        entry = {
            "id": ids[row],
            "share": float(found.row.mix[row]),
            # 均衡が1通りに決まらないとき、いずれかの均衡で選ばれる割合の最大。
            "maxShare": float(found.row.highest[row]),
            "supportRate": float(support[row]),
            "winRateVsEquilibrium": float(rates[row] @ found.column.mix),
            "winRateVsPeers": float(rates[row] @ peers),
            "meanWinRate": float(rates[row, others[row]].mean()),
            "weakAgainst": [against(row, column) for column in weak[:_WEAKNESSES]],
        }
        if gap == 0:
            beaten = [
                against(row, c)
                for c in sorted(strong - {row}, key=lambda c: (-rates[row, c], ids[c]))
                if cells[row][c]["confidenceInterval95"][0] > 0.5
            ]
            entry |= {
                "kind": "STRONG" if row in strong else "COUNTER" if beaten else "OTHER",
                "strongAgainst": beaten,
            }
        ranking.append(entry)
    # 均衡に入る編成は、均衡への勝率がどれも同じになる。
    ranking.sort(
        key=lambda e: (
            *(-round(e[name], 6) for name in ("winRateVsEquilibrium", "share", "meanWinRate")),
            e["id"],
        )
    )
    return {
        "levelGap": gap,
        "ownLevel": section.conditions.level,
        "opponentLevel": section.conditions.level + gap,
        # 両者が均衡のとおりに選んだときの、自分の勝率。
        "value": found.value,
        # 両者の混ぜ方がどちらも1通りに決まるか。
        "uniqueEquilibrium": found.unique,
        "opponentShares": _shares(ids, found.column),
        "ranking": ranking,
        "winRates": rates.tolist(),
    }


def _cell(points: np.ndarray, row: int, column: int) -> dict[str, Any]:
    # 陣営2つぶんなので、試行番号1つにつき2戦。
    return rate((2 * float(value), 2) for value in points[:, row, column])


def support_rate(points: np.ndarray) -> np.ndarray:
    """試行番号を選び直したとき、行の編成が均衡に入る割合。

    同じ試行番号の対戦は同じ乱数列を使うので、対戦ごとではなく試行番号ごとに選び直す。
    """
    random = np.random.default_rng(_RESAMPLE_SEED)
    runs = points.shape[0]
    hits = np.zeros(points.shape[1])
    for _ in range(_RESAMPLES):
        chosen = random.integers(0, runs, runs)
        hits += highest_row_shares(points[chosen].mean(axis=0)) >= _IN_EQUILIBRIUM
    return hits / _RESAMPLES


def _shares(ids: Sequence[str], side: Side) -> list[dict[str, Any]]:
    """どれかの均衡に入りうる編成。"""
    chosen = zip(ids, side.mix.tolist(), side.highest.tolist(), strict=True)
    return [
        {"id": name, "share": share, "maxShare": highest}
        for name, share, highest in sorted(chosen, key=lambda c: (-round(c[1], 6), c[0]))
        if highest >= _IN_EQUILIBRIUM
    ]
