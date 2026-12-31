"""相手ごとの成績。案を直すために読む値で、採否は重み付きの勝率で決める。"""

from __future__ import annotations

import math
from collections.abc import Callable, Iterable, Sequence
from statistics import NormalDist
from typing import Any

from mlgg_lab_common.interactive.profile import Difference
from mlgg_lab_common.interactive.trials import INTERVAL_95

from .search_courses import Course, Winner, course_of
from .search_objective import MatchupTrial, WinRateObjective

# 1つの試行番号での、当てはまった数と、当てはまり得た数。引き分けは `drawValue` 勝と数えるので、
# 当てはまった数は整数とは限らない。
Tally = tuple[float, int]


def rate(tallies: Iterable[Tally]) -> dict[str, Any]:
    """率と95%区間。

    同じ試行番号の試合は同じ乱数列を使うので、独立した試合とはみなさず、試行番号ごとのばらつきから
    区間を求める。全試合の結果が同じでも幅が0にならないよう、全部当てはまった試行と1つも
    当てはまらない試行を2つずつ足してから正規近似で求める（Agresti と Coull の比率の区間）。
    """
    found = [(hits, total) for hits, total in tallies if total]
    hits, total = sum(h for h, _ in found), sum(t for _, t in found)
    if not total:
        return {"value": None, "hits": 0, "total": 0, "confidenceInterval95": None}
    size = total / len(found)
    padded = [*found, (size, size), (size, size), (0.0, size), (0.0, size)]
    chances = sum(t for _, t in padded)
    center = sum(h for h, _ in padded) / chances
    error = math.sqrt(sum((h - center * t) ** 2 for h, t in padded)) / chances
    return {
        "value": hits / total,
        "hits": hits,
        "total": total,
        "confidenceInterval95": [
            min(1.0, max(0.0, center + NormalDist().inv_cdf(bound) * error))
            for bound in INTERVAL_95
        ],
    }


def opponent_report(
    objective: WinRateObjective, trials: Sequence[MatchupTrial], opponent_id: str
) -> dict[str, Any]:
    played = [_against(trial, opponent_id) for trial in trials]
    courses = [[course_of(m.side, found) for m, found in trial.items()] for trial in played]

    def points(sides: Sequence[str]) -> dict[str, Any]:
        return rate(
            _tally(
                objective.points(m.side, o["outcome"]) for m, o in trial.items() if m.side in sides
            )
            for trial in played
        )

    def share(of: Callable[[Course], Iterable[bool]]) -> dict[str, Any]:
        return rate(_tally(hit for course in trial for hit in of(course)) for trial in courses)

    return {
        "runs": len(played),
        "winRate": points(("ALLY", "ENEMY")),
        "winRateAsAlly": points(("ALLY",)),
        "winRateAsEnemy": points(("ENEMY",)),
        "drawRate": share(lambda course: [course.result == "DRAW"]),
        # 1戦目で、相手の編成だけを倒した率。
        "firstBoutWinRate": share(lambda course: [course.bouts[0].winner == "OWN"]),
        # 勝って残った編成が、次に出てきた編成だけを倒した率。
        "streakRate": share(lambda course: _streaks(course, "OWN")),
        "opponentStreakRate": share(lambda course: _streaks(course, "OPPONENT")),
        "bouts": _pairs(courses),
    }


def _pairs(courses: Sequence[Sequence[Course]]) -> list[dict[str, Any]]:
    """自分と相手の編成の組ごとの、相手の編成だけを倒した率。戦わなかった組は入らない。"""
    found = {(bout.own, bout.opponent) for trial in courses for c in trial for bout in c.bouts}
    return [
        {
            "own": own,
            "opponent": opponent,
            "winRate": rate(
                _tally(
                    bout.winner == "OWN"
                    for course in trial
                    for bout in course.bouts
                    if (bout.own, bout.opponent) == (own, opponent)
                )
                for trial in courses
            ),
        }
        for own, opponent in sorted(found)
    ]


def opponent_difference(
    objective: WinRateObjective,
    before: Sequence[MatchupTrial],
    after: Sequence[MatchupTrial],
    opponent_id: str,
) -> Difference:
    """1つの相手だけとの勝率の、対応のある差。"""
    return objective.difference(
        [_against(trial, opponent_id) for trial in before],
        [_against(trial, opponent_id) for trial in after],
        INTERVAL_95,
    )


def _against(trial: MatchupTrial, opponent_id: str) -> MatchupTrial:
    return {m: found for m, found in trial.items() if m.opponent_id == opponent_id}


def _tally(values: Iterable[float]) -> Tally:
    found = list(values)
    return sum(found), len(found)


def _streaks(course: Course, winner: Winner) -> list[bool]:
    return [
        after.winner == winner
        for before, after in zip(course.bouts, course.bouts[1:], strict=False)
        if before.winner == winner
    ]
