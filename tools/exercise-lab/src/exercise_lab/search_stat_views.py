"""`search stat-plans`・`search repair` が共有する、候補1つ分の出力の部品。"""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable
from typing import Any

from mlgg_lab_common.search.candidate import Candidate
from mlgg_lab_common.search.constraints import composition_results
from mlgg_lab_common.search.problem import SearchProblem

from .search_constraint_judge import ConstraintJudge
from .search_preview import floored_speed
from .search_stat_model import Readings


def constraint_view(
    problem: SearchProblem,
    judge: ConstraintJudge,
    candidate: Candidate,
    name: Callable[[str], str],
) -> list[dict[str, Any]]:
    return [
        result.dump()
        for result in (
            *judge.results(candidate, name),
            *composition_results(problem, candidate, name),
        )
    ]


def outcome_view(readings: Readings, name: Callable[[str], str]) -> dict[str, Any]:
    """行動順と付与先。"""

    def unit(uid: str) -> dict[str, Any]:
        unit_id = readings.unit_ids[uid]
        return {"unitDefinitionId": unit_id, "displayName": name(unit_id)}

    return {
        "actionOrder": [
            unit(uid) | {"flooredSpeed": floored_speed(speed)}
            for uid, speed in readings.queue.items()
        ],
        "targets": [
            {
                "constraintId": aim,
                "selected": selected,
                "selectedDisplayNames": None
                if selected is None
                else [[name(uid) for uid in ids] for ids in selected],
            }
            for aim in readings.targets
            for selected in [readings.selected_unit_ids(aim)]
        ],
    }


def speed_tie_notes(readings: Readings) -> list[str]:
    return [
        f"切り捨て後の速度が同じ {speed} の味方がいて、実機とは順が割れるおそれがある"
        for speed, number in Counter(map(floored_speed, readings.queue.values())).items()
        if number > 1
    ]
