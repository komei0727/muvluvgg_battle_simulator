"""相手が複数ある形式の、1戦ごとの観測値と試行の対応。"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from ..search.problem import Matchup
from .profile import Trial


def complete_trials(
    matchups: Sequence[Matchup | None],
    played: Iterable[tuple[Matchup | None, int, Mapping[str, Any]]],
) -> dict[int, Trial]:
    """1戦ごとの観測値（対戦・番号・観測値）を、番号ごとの試行にまとめる。

    相手が複数ある形式の試行は、対戦ごとの観測値の組になる。1戦でも欠けた番号は、相手の偏った
    成績になるので含めない。
    """
    by_index: dict[int, dict[Matchup | None, Mapping[str, Any]]] = {}
    for matchup, index, observation in played:
        by_index.setdefault(index, {})[matchup] = observation
    return {
        index: found[None] if None in found else {m: found[m] for m in matchups if m is not None}
        for index, found in by_index.items()
        if len(found) == len(matchups)
    }
