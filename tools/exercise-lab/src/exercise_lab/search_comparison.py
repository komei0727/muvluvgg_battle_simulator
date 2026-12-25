"""1つの段階の比較に要るもの（集計・付与先一致率・打ち切り・名前・注意）を探索DBから集める。

`compare` と `search report` が同じ数値・並び・判定を出すよう、ここでまとめて作る。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from mlgg_lab_common.experiments.search_store import SqliteSearchStore

from .search_labels import labels_by_candidate, start_label_problems
from .search_reports import compare_report
from .search_round import Phase
from .search_target_rate import environment_notes, saved_target_rates
from .search_until_separated import stopped_early


@dataclass(frozen=True)
class Comparison:
    # `compare --format json` の中身。
    result: dict[str, Any]
    # 基準の全試行での期待値・1戦平均。
    baseline_summary: dict[str, Any]
    labels: Mapping[str, Sequence[str]]
    # 探索全体の注意。
    warnings: list[str]
    # この段階の付与先一致率についての注意。
    rate_warnings: list[str]


def compare_phase(
    store: SqliteSearchStore, baseline_id: str, candidate_ids: Sequence[str], phase: Phase
) -> Comparison:
    """`candidate_ids` が空なら、登録済みの全候補を基準と比べる。APIは呼ばない。"""
    result, baseline_summary = compare_report(store, baseline_id, candidate_ids, phase)
    compared = [row["candidateId"] for row in result["comparisons"]]
    rates = saved_target_rates(store, [baseline_id, *compared], phase)
    if rates:
        result["targetRates"] = rates
    stopped = stopped_early(store, result)
    if stopped:
        result["stoppedEarly"] = stopped
    labels = labels_by_candidate(store)
    return Comparison(
        result,
        baseline_summary,
        labels,
        search_warnings(store),
        [note["message"] for note in environment_notes(rates, labels)],
    )


def search_warnings(store: SqliteSearchStore) -> list[str]:
    return [*store.load_problem().provenance.warnings, *start_label_problems(store)]
