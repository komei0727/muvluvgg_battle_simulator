"""戦術演習・複合戦術演習の探索の目的: 合計スコアの1戦平均か、ベストの期待値。"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from statistics import mean
from typing import Any

from mlgg_lab_common.cli.search_plan_table import DifferenceFormat
from mlgg_lab_common.interactive.profile import Bounds, Difference, Observation
from mlgg_lab_common.interactive.trials import INTERVAL_95, SavedTrial, paired_bootstrap

from .search_config import SearchObjective
from .statistics.daily_best import expected_best


def trial_score(trial: SavedTrial) -> int:
    return trial.result.observation["totalScore"]


@dataclass(frozen=True)
class ScoreObjective:
    settings: SearchObjective

    @property
    def _by_mean(self) -> bool:
        return self.settings.metric == "MEAN_SCORE"

    @property
    def ranked_by(self) -> str:
        return "meanScore" if self._by_mean else "expectedBest"

    @property
    def minimum_runs(self) -> int:
        # best-of の期待値は、その戦数に満たない試行からは求められない。
        return 1 if self._by_mean else self.settings.best_of

    def describe(self) -> dict[str, Any]:
        return {"metric": self.settings.metric, "bestOf": self.settings.best_of}

    def estimate(self, observations: Sequence[Observation]) -> dict[str, Any]:
        scores = [observation["totalScore"] for observation in observations]
        best_of = self.settings.best_of
        return {
            "sampleCount": len(scores),
            "meanScore": sum(scores) / len(scores),
            "expectedBest": expected_best(scores, best_of=best_of)
            if len(scores) >= best_of
            else None,
        }

    def difference(
        self, before: Sequence[Observation], after: Sequence[Observation], bounds: Bounds
    ) -> Difference:
        a = [observation["totalScore"] for observation in before]
        b = [observation["totalScore"] for observation in after]
        best_of = self.settings.best_of
        mean_interval, best_interval = score_intervals(a, b, best_of, bounds)
        if self._by_mean:
            return Difference(mean(b) - mean(a), mean_interval)
        return Difference(
            expected_best(b, best_of=best_of) - expected_best(a, best_of=best_of), best_interval
        )


def score_intervals(
    before: Sequence[int], after: Sequence[int], best_of: int, bounds: Bounds = INTERVAL_95
) -> tuple[list[float] | None, list[float] | None]:
    """1戦平均の差と、best-of 期待値の差の区間。"""
    count = len(before)
    if count < 2:
        return None, None
    differences = [b - a for a, b in zip(before, after, strict=True)]

    def mean_delta(sample: Sequence[int]) -> float:
        return sum(differences[i] for i in sample) / count

    if count < best_of:
        [mean_interval] = paired_bootstrap(count, [mean_delta], bounds)
        return mean_interval, None
    divisor = math.comb(count, best_of)
    weights = [math.comb(i, best_of - 1) / divisor for i in range(count)]

    def best_delta(sample: Sequence[int]) -> float:
        a = sorted(before[i] for i in sample)
        b = sorted(after[i] for i in sample)
        return sum(w * (y - x) for w, x, y in zip(weights, a, b, strict=True))

    mean_interval, best_interval = paired_bootstrap(count, [mean_delta, best_delta], bounds)
    return mean_interval, best_interval


def _difference_name(estimate: Mapping[str, Any]) -> str:
    if estimate["metric"] == "MEAN_SCORE":
        return "1戦平均"
    return f"{estimate['bestOf']}戦ベスト期待値"


# スコアは大きいので、万の単位で書く。
SCORE_DIFFERENCE = DifferenceFormat(_difference_name, lambda width: f"{width / 10_000:,.0f}万")
