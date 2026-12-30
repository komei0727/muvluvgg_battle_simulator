"""1つの段階の比較に要るもの（集計・付与先一致率・打ち切り・名前・注意）を探索DBから集める。

`compare` と `search report` が同じ数値・並び・判定を出すよう、ここでまとめて作る。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.interactive.labels import (
    candidate_name,
    labels_by_candidate,
    start_label_problems,
)
from mlgg_lab_common.interactive.profile import Phase
from mlgg_lab_common.interactive.until_separated import stopped_early

from .compare_table import compare_rows, empty_candidate_count, print_table
from .search_formation_results import mismatch_warning
from .search_formation_table import print_formation_table
from .search_reports import compare_report
from .search_target_rate import environment_notes, saved_target_rates


@dataclass(frozen=True)
class Comparison:
    # `compare --format json` の中身。
    result: dict[str, Any]
    # 基準の全試行での期待値・1戦平均。
    baseline_summary: dict[str, Any]
    # 複合戦術演習か。編成ごとの成績は、このときだけ持つ。
    combined: bool
    labels: Mapping[str, Sequence[str]]
    # 探索全体の注意。
    warnings: list[str]
    # この段階の試行についての注意（付与先一致率・編成ごとの成績の食い違い）。
    phase_warnings: list[str]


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
    mismatches = [
        mismatch_warning(item, [candidate_name(cid, labels) for cid in item["candidateIds"]])
        for item in result.get("formationMismatches", [])
    ]
    return Comparison(
        result,
        baseline_summary,
        store.load_problem().is_combined,
        labels,
        search_warnings(store),
        [*mismatches, *(note["message"] for note in environment_notes(rates, labels))],
    )


def print_comparison(comparison: Comparison, *, omit_empty: bool = False) -> None:
    """`compare` の表。`omit_empty` は、基準と対応する試行の無い候補を省く。"""
    result, baseline_summary = comparison.result, comparison.baseline_summary
    rows = compare_rows(result, baseline_summary, comparison.labels, omit_empty=omit_empty)
    print_table(
        rows,
        result,
        warnings=[*comparison.warnings, *comparison.phase_warnings],
        omitted=empty_candidate_count(result) if omit_empty else 0,
    )
    if comparison.combined:
        print_formation_table(rows, result, baseline_summary)


def search_warnings(store: SqliteSearchStore) -> list[str]:
    return [*store.load_problem().provenance.warnings, *start_label_problems(store)]
