"""総力戦の探索の目的: 相手ごとの重みで平均した勝率。

1つの試行番号の成績は、相手ごとに両方の陣営の勝ち点（勝ち1・負け0・引き分けは設定の値）を平均し、
それを相手の重みで平均した値。
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from statistics import NormalDist, mean
from typing import Any, Literal

from pydantic import Field

from mlgg_lab_common.cli.search_plan_table import SearchTableFormat
from mlgg_lab_common.interactive.profile import Bounds, Difference, Observation
from mlgg_lab_common.models import Side, Spec
from mlgg_lab_common.search.problem import Matchup

MatchupTrial = Mapping[Matchup, Observation]


class WinRateSettings(Spec):
    metric: Literal["WIN_RATE"] = "WIN_RATE"
    # 引き分け1戦を、何勝として数えるか。
    draw_value: float = Field(default=0.5, ge=0, le=1, alias="drawValue")


@dataclass(frozen=True)
class WinRateObjective:
    settings: WinRateSettings
    # 相手の id → 重み。
    weights: Mapping[str, float]

    ranked_by = "winRate"
    # 1試行では、差のばらつきが分からない。
    minimum_runs = 2

    def describe(self) -> dict[str, Any]:
        return self.settings.model_dump(mode="json", by_alias=True)

    def score(self, trial: MatchupTrial) -> float:
        """1つの試行番号の成績（0〜1）。"""
        points: dict[str, list[float]] = {}
        for matchup, observation in trial.items():
            points.setdefault(matchup.opponent_id, []).append(
                self.points(matchup.side, observation["outcome"])
            )
        return sum(self.weights[found] * mean(values) for found, values in points.items()) / sum(
            self.weights[found] for found in points
        )

    def points(self, side: Side, outcome: str) -> float:
        """`side` についた候補の勝ち点。"""
        # 結果は味方の側から書いてあるので、敵の側についた候補は `ALLY_LOSE` が勝ちになる。
        ally = {"ALLY_WIN": 1.0, "ALLY_LOSE": 0.0}
        if outcome == "DRAW":
            return self.settings.draw_value
        return ally[outcome] if side == "ALLY" else 1.0 - ally[outcome]

    def estimate(self, observations: Sequence[MatchupTrial]) -> dict[str, Any]:
        return {
            "sampleCount": len(observations),
            "winRate": mean(map(self.score, observations)),
        }

    def difference(
        self, before: Sequence[MatchupTrial], after: Sequence[MatchupTrial], bounds: Bounds
    ) -> Difference:
        deltas = [self.score(b) - self.score(a) for a, b in zip(before, after, strict=True)]
        return Difference(mean(deltas), paired_interval(deltas, bounds))


def paired_interval(deltas: Sequence[float], bounds: Bounds) -> list[float] | None:
    """-1〜1 の対応のある差の、平均の区間。

    どの試行でも差が同じだと、復元抽出の区間は幅が0になり、数戦で断定してしまう（勝率が0%や100%に
    寄る総力戦ではよく起きる）。差が +1 と -1 の試行を半分ずつ、0 の試行を1つ足してから、正規近似で
    求める（Agresti と Min の、対応のある比率の差の区間）。
    """
    if len(deltas) < 2:
        return None
    count = len(deltas) + 2
    center = sum(deltas) / count
    variance = (sum(delta * delta for delta in deltas) + 1) / count - center * center
    error = math.sqrt(max(0.0, variance) / count)
    return [max(-1.0, min(1.0, center + NormalDist().inv_cdf(bound) * error)) for bound in bounds]


WIN_RATE_TABLE = SearchTableFormat(
    lambda estimate: "勝率", lambda width: f"{width * 100:.1f}ポイント", trial="試行", sent="戦"
)
