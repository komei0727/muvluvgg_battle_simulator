"""複合戦術演習の候補の、編成ごとの成績の比較。

採否は合計スコアで決める。ここの値は、どの編成が伸びたか・後ろの編成が何ターン残ったかを
読むために出す。編成は出撃順の番号どうしで比べる。

同じ seed・試行番号なら、編成の成績はその編成までに出撃した編成だけで決まる（後ろの編成には
依らない）。そろわなければ評価の環境が混ざった可能性があるので、`formation_mismatches` が
見つける。
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping, Sequence
from itertools import zip_longest
from statistics import mean
from typing import Any

from mlgg_lab_common.search.candidate import CombinedCandidate

from .combined_analysis import DEFEATED, survived_turns

Observation = Mapping[str, Any]
# 編成の成績として一致するはずの項目。
STAGE_FIELDS = ("formationNumber", "startTurn", "endTurn", "endReason", "score", "breakCount")
_LISTED_RUNS = 5


def formation_summaries(observations: Sequence[Observation]) -> list[dict[str, Any]]:
    """1つの候補の試行から、編成ごとの平均を出撃順に作る。試行が無ければ空。"""
    return [
        {
            "meanScore": mean(stage["score"] for stage in stages),
            "meanBreakCount": mean(stage["breakCount"] for stage in stages),
            "meanSurvivedTurns": mean(survived_turns(stage) for stage in stages),
            "defeatedRate": mean(stage["endReason"] == DEFEATED for stage in stages),
        }
        for stages in zip(*(o["stages"] for o in observations), strict=True)
    ]


def formation_comparison(
    baseline: CombinedCandidate,
    candidate: CombinedCandidate,
    pairs: Sequence[tuple[Observation, Observation]],
) -> list[dict[str, Any]]:
    """対応する試行での、編成ごとの成績と差。片方に無い編成は `None`（0ではない）。"""
    if not pairs:
        return []
    rows = []
    for number, (before, after, first, second) in enumerate(
        zip_longest(
            baseline.formations,
            candidate.formations,
            formation_summaries([a for a, _ in pairs]),
            formation_summaries([b for _, b in pairs]),
        ),
        start=1,
    ):
        rows.append(
            {
                "formationNumber": number,
                # その編成自体が違うか。前の編成だけが違っても、成績は変わり得る。
                "changed": before != after,
                "baseline": first,
                "candidate": second,
                "scoreDelta": None
                if first is None or second is None
                else second["meanScore"] - first["meanScore"],
            }
        )
    return rows


def first_changed_formation(baseline: CombinedCandidate, candidate: CombinedCandidate) -> int:
    """違う編成のうち、最も前の番号。候補は違う内容であること。"""
    return next(
        number
        for number, (before, after) in enumerate(
            zip_longest(baseline.formations, candidate.formations), start=1
        )
        if before != after
    )


def formation_mismatches(
    candidates: Mapping[str, CombinedCandidate],
    observations: Mapping[str, Mapping[int, Observation]],
) -> list[dict[str, Any]]:
    """そこまでの編成がすべて同じなのに、同じ試行番号での編成の成績が違う候補の組。

    ある編成が食い違えば後ろも食い違うので、試行ごとに最も前の編成だけを挙げる。
    """
    seen: dict[tuple[tuple[str, ...], int], tuple[str, tuple[Any, ...]]] = {}
    found: dict[tuple[str, str, int], list[int]] = defaultdict(list)
    for cid, candidate in candidates.items():
        ids = tuple(formation.candidate_id for formation in candidate.formations)
        for run_index, observation in sorted(observations.get(cid, {}).items()):
            for number, stage in enumerate(observation["stages"], start=1):
                result = tuple(stage[field] for field in STAGE_FIELDS)
                other, expected = seen.setdefault((ids[:number], run_index), (cid, result))
                if result != expected:
                    found[other, cid, number].append(run_index)
                    break
    return [
        {"candidateIds": [first, second], "formationNumber": number, "runIndices": indices}
        for (first, second, number), indices in found.items()
    ]


def mismatch_warning(mismatch: Mapping[str, Any], names: Sequence[str]) -> str:
    number, indices = mismatch["formationNumber"], mismatch["runIndices"]
    listed = "・".join(map(str, indices[:_LISTED_RUNS]))
    if len(indices) > _LISTED_RUNS:
        listed += f" ほか{len(indices) - _LISTED_RUNS}件"
    return (
        f"{' と '.join(names)} は編成{number}まで同じなのに、編成{number}の成績が違う試行がある"
        f"（試行 {listed}）。同じ seed・試行番号なら一致するので、評価の環境が混ざった可能性がある"
    )
