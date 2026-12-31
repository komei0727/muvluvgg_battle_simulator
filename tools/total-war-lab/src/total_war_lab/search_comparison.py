"""総力戦の候補どうしの比較: 相手・陣営・試行番号をそろえた勝率の差。"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from rich.console import Console
from rich.table import Table
from rich.text import Text

from mlgg_lab_common.cli.table_output import print_unclipped, verdict
from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.interactive.formation_diff import formation_changes
from mlgg_lab_common.interactive.labels import (
    candidate_name,
    labels_by_candidate,
    start_label_problems,
)
from mlgg_lab_common.interactive.profile import Phase
from mlgg_lab_common.interactive.rounds import phase_seed, saved_candidates
from mlgg_lab_common.interactive.trials import INTERVAL_95, CandidateTrials, candidate_trials
from mlgg_lab_common.interactive.until_separated import stopped_early
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.search.problem import SearchProblem

from .search_matchups import opponent_difference, opponent_report
from .search_objective import MatchupTrial, WinRateObjective, WinRateSettings
from .search_opponent_tables import percent, points, print_opponent_tables
from .search_space import read_fixed


def objective_of(problem: SearchProblem) -> WinRateObjective:
    saved = problem.method.settings.get("objective")
    if saved is None:
        raise ConfigError("search init で作成した対話型探索が必要")
    return WinRateObjective(
        WinRateSettings.model_validate(saved),
        {opponent.id: opponent.weight for opponent in read_fixed(problem.fixed).opponents},
    )


@dataclass(frozen=True)
class Comparison:
    # `compare --format json` の中身。
    result: dict[str, Any]
    labels: Mapping[str, Sequence[str]]
    # 比べる案として名前を挙げられた候補。相手別の表は、全候補では長すぎるので、これだけに出す。
    named: frozenset[str]


def compare_phase(
    store: SqliteSearchStore, baseline_id: str, candidate_ids: Sequence[str], phase: Phase
) -> Comparison:
    """`candidate_ids` が空なら、登録済みの全候補を基準と比べる。APIは呼ばない。"""
    problem = store.load_problem()
    objective = objective_of(problem)
    registered = saved_candidates(store)
    labels = labels_by_candidate(store)
    selected = [cid for cid in dict.fromkeys(candidate_ids or registered) if cid != baseline_id]
    seed = phase_seed(problem, phase)
    trials = candidate_trials(store, seed, {baseline_id, *selected})
    battles = len(problem.trial_matchups)
    reference = trials[baseline_id]
    rows = []
    for cid in selected:
        found = trials[cid]
        shared = sorted(reference.complete.keys() & found.complete.keys())
        before = [reference.complete[i] for i in shared]
        after = [found.complete[i] for i in shared]
        difference = objective.difference(before, after, INTERVAL_95) if shared else None
        rows.append(
            {
                "candidateId": cid,
                "labels": list(labels.get(cid, ())),
                "changes": formation_changes(problem, registered[baseline_id], registered[cid]),
                "pairedRuns": len(shared),
                "candidateRuns": len(found.complete),
                "partialRuns": _partial_runs(found, battles),
                "winRate": {
                    "baseline": objective.estimate(before)["winRate"] if shared else None,
                    "candidate": objective.estimate(after)["winRate"] if shared else None,
                    "delta": None if difference is None else difference.delta,
                    "confidenceInterval95": None if difference is None else difference.interval,
                },
                "byOpponent": _by_opponent(objective, before, after) if shared else [],
            }
        )
    rows.sort(
        key=lambda row: (
            row["winRate"]["delta"] is None,
            -(row["winRate"]["delta"] or 0),
            row["candidateId"],
        )
    )
    every = list(reference.complete.values())
    records = [
        {"id": oid, "weight": weight, **opponent_report(objective, every, oid)}
        for oid, weight in (objective.weights.items() if every else ())
    ]
    result = {
        "baselineId": baseline_id,
        "baselineLabels": list(labels.get(baseline_id, ())),
        # 完了した全試行での、基準の成績。差は対応のある試行だけから求める。
        "baselineRuns": len(every),
        "baselineWinRate": objective.estimate(every)["winRate"] if every else None,
        "baselinePartialRuns": _partial_runs(reference, battles),
        "baselineByOpponent": records,
        "baselineWeakestOpponent": weakest_opponent(
            {record["id"]: record["winRate"]["value"] for record in records}
        ),
        "phase": phase,
        "seed": seed,
        "rankedBy": objective.ranked_by,
        "drawValue": objective.settings.draw_value,
        "opponents": [{"id": oid, "weight": weight} for oid, weight in objective.weights.items()],
        "battlesPerRun": battles,
        "comparisons": rows,
        "warnings": [*problem.provenance.warnings, *start_label_problems(store)],
    }
    stopped = stopped_early(store, result)
    if stopped:
        result["stoppedEarly"] = stopped
    return Comparison(result, labels, frozenset(candidate_ids))


def _by_opponent(
    objective: WinRateObjective, before: Sequence[MatchupTrial], after: Sequence[MatchupTrial]
) -> list[dict[str, Any]]:
    found = []
    for oid, weight in objective.weights.items():
        difference = opponent_difference(objective, before, after, oid)
        found.append(
            {
                "id": oid,
                "weight": weight,
                "baseline": opponent_report(objective, before, oid),
                "candidate": opponent_report(objective, after, oid),
                "delta": difference.delta,
                "confidenceInterval95": difference.interval,
            }
        )
    return found


def weakest_opponent(rates: Mapping[str, float]) -> str | None:
    """勝率の最も低い相手。同じなら先に書いた相手。"""
    return min(rates, key=lambda oid: rates[oid], default=None)


def _partial_runs(trials: CandidateTrials, battles: int) -> int:
    """一部の対戦しか完了していない試行番号の数。相手が偏るので、比較には使わない。"""
    return sum(1 for count in trials.played.values() if count < battles)


def print_comparison(comparison: Comparison, console: Console | None = None) -> None:
    console = console or Console()
    header, rows = summary_table(comparison, comparison.result["comparisons"])
    table = Table()
    for index, name in enumerate(header):
        table.add_column(name, justify="right" if index in SUMMARY_NUMERIC else "left")
    for row in rows:
        # ラベルは利用者の書いた文字列なので、Rich のマークアップとして解釈させない。
        table.add_row(*map(Text, row))
    print_unclipped(console, table)
    for note in comparison_notes(comparison):
        console.print(Text(note), soft_wrap=True)
    print_opponent_tables(comparison.result, comparison.labels, comparison.named, console)


SUMMARY_NUMERIC = (1, 2, 3, 4)


def summary_table(
    comparison: Comparison, compared: Sequence[Mapping[str, Any]]
) -> tuple[list[str], list[list[str]]]:
    """重み付きの勝率の表の、見出しと行。基準を先頭に、`compared`（`comparisons` の行）を並べる。"""
    result, labels = comparison.result, comparison.labels
    header = ["案", "試行", "勝率", "差", "95%区間", "判定"]
    rows = [
        [
            f"{candidate_name(result['baselineId'], labels)}（基準）",
            str(result["baselineRuns"]),
            percent(result["baselineWinRate"]),
            "—",
            "—",
            "—",
        ]
    ]
    weakest = [_weakest_text(result["baselineByOpponent"])]
    for row in compared:
        rate = row["winRate"]
        interval = rate["confidenceInterval95"]
        rows.append(
            [
                candidate_name(row["candidateId"], labels),
                str(row["pairedRuns"]),
                percent(rate["candidate"]),
                points(rate["delta"]),
                "—" if interval is None else f"[{points(interval[0])}, {points(interval[1])}]",
                verdict_of(comparison, row),
            ]
        )
        records = [{"id": found["id"], **found["candidate"]} for found in row["byOpponent"]]
        weakest.append(_weakest_text(records))
    if len(result["opponents"]) > 1:
        header.append("最も苦手な相手")
        rows = [[*row, text] for row, text in zip(rows, weakest, strict=True)]
    return header, rows


def _weakest_text(records: Sequence[Mapping[str, Any]]) -> str:
    rates = {record["id"]: record["winRate"]["value"] for record in records}
    weakest = weakest_opponent(rates)
    return "—" if weakest is None else f"{weakest} {percent(rates[weakest])}"


def verdict_of(comparison: Comparison, row: Mapping[str, Any]) -> str:
    """差の区間による判定。途中で落とした案には、落とした根拠を添える。

    落としたときの基準がこの比較の基準と違えば、根拠はこの表の差ではないので、その基準を書く。
    """
    result = comparison.result
    current = verdict(row["winRate"]["confidenceInterval95"])
    stopped = result.get("stoppedEarly", {}).get(row["candidateId"])
    if stopped is None:
        return current
    reason = f"{stopped['runs']}試行の勝率が下"
    if stopped["baselineId"] != result["baselineId"]:
        other = candidate_name(stopped["baselineId"], comparison.labels)
        return f"{current}（{other} との比較で打ち切り: {reason}）"
    return f"下（{stopped['runs']}試行で打ち切り）" if current == "下" else f"打ち切り（{reason}）"


def comparison_notes(comparison: Comparison) -> list[str]:
    notes = phase_notes(comparison.result)
    if not comparison.named and comparison.result["comparisons"]:
        notes.append("相手別の成績は基準だけを出す。ほかの案は --candidate で指定すると出る")
    return notes + [f"注意: {warning}" for warning in comparison.result["warnings"]]


def phase_notes(result: Mapping[str, Any]) -> list[str]:
    """この段階の、比べ方と含めなかった試行。"""
    total = sum(opponent["weight"] for opponent in result["opponents"])
    shares = "・".join(f"{o['id']} {o['weight'] / total:.0%}" for o in result["opponents"])
    phase = "一次試行" if result["phase"] == "screening" else "確認試行"
    notes = [
        f"{phase}（seed {result['seed']}）。1試行は {result['battlesPerRun']}戦"
        f"（相手 {len(result['opponents'])}組 × 両陣営）。引き分けは {result['drawValue']:g}勝",
        f"相手の重み: {shares}",
    ]
    partial = result["baselinePartialRuns"] + sum(
        row["partialRuns"] for row in result["comparisons"]
    )
    if partial:
        notes.append(f"一部の対戦しか終わっていない試行番号が {partial} あり、比較に含めていない")
    return notes
