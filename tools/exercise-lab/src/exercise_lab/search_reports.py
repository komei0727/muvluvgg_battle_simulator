"""共通乱数の試行を対応付け、スコア差と詳細再生用の参照を返す。"""

from __future__ import annotations

import math
import random
from collections import defaultdict
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass
from itertools import zip_longest
from statistics import mean
from typing import Any

from mlgg_lab_common.api.contracts import ExecutionEnvironment
from mlgg_lab_common.evaluation.models import ExecutionSettings
from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.search.candidate import (
    Candidate,
    CombinedCandidate,
    SearchCandidate,
    dump_candidate,
    effective_gears,
)
from mlgg_lab_common.search.gears import gear_difference
from mlgg_lab_common.search.problem import SearchProblem
from mlgg_lab_common.storage.repository import StoredResult

from .search_config import SearchObjective
from .search_formation_diff import formation_orders, unchanged_order, unit_moves
from .search_formation_results import (
    formation_comparison,
    formation_mismatches,
    formation_summaries,
)
from .search_round import Phase, phase_seed, saved_candidates
from .statistics.daily_best import expected_best

BOOTSTRAP_SAMPLES = 1_000
# 区間の両端の確率。
INTERVAL_95 = (0.025, 0.975)
INTERVAL_99 = (0.005, 0.995)


@dataclass(frozen=True)
class SavedTrial:
    evaluation_id: str
    candidate_id: str
    seed: str
    result: StoredResult
    environment: ExecutionEnvironment
    match_request: dict[str, Any]
    settings: ExecutionSettings

    def reference(self) -> dict:
        return {
            "evaluationId": self.evaluation_id,
            "candidateId": self.candidate_id,
            "seed": self.seed,
            "runIndex": self.result.run_index,
            "caseId": self.result.case_id,
        }

    @property
    def score(self) -> int:
        return self.result.observation["totalScore"]


def trial_results(
    store: SqliteSearchStore,
    *,
    seed: str | None = None,
    candidate_ids: set[str] | None = None,
    run_indices: set[int] | None = None,
) -> Iterator[SavedTrial]:
    saved_rounds = store.rounds()
    requests = defaultdict(dict)
    for request in store.requests():
        if candidate_ids is None or request.candidate_id in candidate_ids:
            requests[request.round_number][request.case_id] = request
    pinned = None
    for round_ in saved_rounds:
        with (
            store.open_evaluation(round_.evaluation_id) as repo,
            repo.read_transaction(),
        ):
            environment = repo.environment()
            if environment is None:
                continue
            if pinned is None:
                pinned = environment
            if pinned.differences(environment) or not requests[round_.round_number]:
                continue
            plan = repo.load_plan()
            if seed is not None and plan.seed != seed:
                continue
            cases = {case.case_id: case for case in plan.cases}
            for result in repo.results():
                request = requests[round_.round_number].get(result.case_id)
                if request is None or (
                    run_indices is not None and result.run_index not in run_indices
                ):
                    continue
                if request.completed is not None and result.run_index not in request.completed:
                    continue
                yield SavedTrial(
                    round_.evaluation_id,
                    request.candidate_id,
                    plan.seed,
                    result,
                    environment,
                    cases[result.case_id].match_request,
                    plan.settings,
                )


def _percentile(sorted_values: Sequence[float], probability: float) -> float:
    position = (len(sorted_values) - 1) * probability
    low = int(position)
    high = min(low + 1, len(sorted_values) - 1)
    return sorted_values[low] + (position - low) * (sorted_values[high] - sorted_values[low])


def _bootstrap(
    before: Sequence[int],
    after: Sequence[int],
    best_of: int,
    bounds: tuple[float, float] = INTERVAL_95,
) -> tuple[list[float] | None, list[float] | None]:
    """1戦平均の差と、best-of 期待値の差の区間。"""
    count = len(before)
    if count < 2:
        return None, None
    rng = random.Random(0)
    population = range(count)
    mean_deltas, best_deltas = [], []
    differences = [b - a for a, b in zip(before, after, strict=True)]
    weights = None
    if count >= best_of:
        divisor = math.comb(count, best_of)
        weights = [math.comb(i, best_of - 1) / divisor for i in population]
    for _ in range(BOOTSTRAP_SAMPLES):
        # 同じ標本番号を両候補から復元抽出する。
        sample = rng.choices(population, k=count)
        mean_deltas.append(sum(differences[i] for i in sample) / count)
        if weights is not None:
            a = sorted(before[i] for i in sample)
            b = sorted(after[i] for i in sample)
            best_deltas.append(sum(w * (y - x) for w, x, y in zip(weights, a, b, strict=True)))
    mean_deltas.sort()
    best_deltas.sort()
    return (
        [_percentile(mean_deltas, q) for q in bounds],
        [_percentile(best_deltas, q) for q in bounds] if best_deltas else None,
    )


def _metric(a: float | None, b: float | None, interval: list[float] | None) -> dict:
    return {
        "baseline": a,
        "candidate": b,
        "delta": None if a is None or b is None else b - a,
        "confidenceInterval95": interval,
    }


def _representatives(pairs: list[tuple[SavedTrial, SavedTrial]]) -> dict:
    if not pairs:
        return {}
    ranked = sorted(
        pairs, key=lambda pair: (pair[1].score - pair[0].score, pair[0].result.run_index)
    )
    by_score = sorted(pairs, key=lambda pair: (pair[1].score, pair[1].result.run_index))
    examples = {
        "largestGain": ranked[-1],
        "largestLoss": ranked[0],
        "medianDelta": ranked[(len(ranked) - 1) // 2],
        "upperTail": by_score[math.ceil(0.95 * len(by_score)) - 1],
    }
    return {
        kind: {
            "baseline": a.reference(),
            "candidate": b.reference(),
            "baselineScore": a.score,
            "candidateScore": b.score,
            "delta": b.score - a.score,
        }
        for kind, (a, b) in examples.items()
    }


def formation_changes(
    problem: SearchProblem, baseline: SearchCandidate, candidate: SearchCandidate
) -> dict:
    """2つの候補の違い。

    複合戦術演習では、出撃順の違い（`formationOrder`: 候補の出撃順に並べた基準の編成番号）、
    編成間のユニットの移動、対応する編成どうしで違いのあるものを返す。編成の数が違う候補は、
    同じ番号の編成どうしで比べる。
    """
    if not isinstance(baseline, CombinedCandidate) or not isinstance(candidate, CombinedCandidate):
        return _single_formation_changes(problem, baseline, candidate)
    order = unchanged_order(candidate)
    if len(baseline.formations) == len(candidate.formations):
        order = formation_orders(baseline, candidate)[0]
        formations = [baseline.formations[number - 1] for number in order]
    else:
        formations = list(baseline.formations)
    return {
        "formationOrder": None if order == unchanged_order(candidate) else list(order),
        "unitMoves": unit_moves(baseline, candidate, order),
        "formations": [
            {
                "formationNumber": number,
                "beforeFormationNumber": None
                if before is None
                else number
                if after is None
                else order[number - 1],
            }
            | (
                {"before": _dumped(before), "after": _dumped(after)}
                if before is None or after is None
                else _single_formation_changes(problem, before, after)
            )
            for number, (before, after) in enumerate(
                zip_longest(formations, candidate.formations), start=1
            )
            if before != after
        ],
    }


def _dumped(formation: Candidate | None) -> dict | None:
    """編成数の違う候補の、片方にだけある編成。"""
    return None if formation is None else dump_candidate(formation)


def _single_formation_changes(
    problem: SearchProblem, baseline: Candidate, candidate: Candidate
) -> dict:
    a, b = dump_candidate(baseline), dump_candidate(candidate)
    units = []
    for index in range(max(len(baseline.units), len(candidate.units))):
        configurations = []
        for side, spec in ((baseline, a), (candidate, b)):
            if index >= len(side.units):
                configurations.append(None)
            else:
                gears = effective_gears(problem, side.units[index])
                configurations.append(
                    spec["units"][index]
                    | {"gears": [gear.model_dump(mode="json") for gear in gears]}
                )
        before, after = configurations
        if before != after:
            units.append({"index": index, "before": before, "after": after})
    return {
        "units": units,
        "memories": {
            "before": a["memoryDefinitionIds"],
            "after": b["memoryDefinitionIds"],
        }
        if a["memoryDefinitionIds"] != b["memoryDefinitionIds"]
        else None,
    }


def gear_changes_view(
    problem: SearchProblem,
    before: Candidate,
    after: Candidate,
    name: Callable[[str], str] | None = None,
) -> list[dict[str, Any]]:
    """ユニットの並びが同じ2つの候補の、枠ごとのギアの違い。`name` を渡すと表示名も入れる。"""
    changes = []
    for index, (old, new) in enumerate(zip(before.units, after.units, strict=True)):
        removed, added = gear_difference(
            effective_gears(problem, old), effective_gears(problem, new)
        )
        if removed or added:
            unit_id = new.unit_definition_id
            changes.append(
                {"index": index, "unitDefinitionId": unit_id}
                | ({} if name is None else {"displayName": name(unit_id)})
                | {
                    "removed": [gear.model_dump(mode="json") for gear in removed],
                    "added": [gear.model_dump(mode="json") for gear in added],
                }
            )
    return changes


def gears_from_record_view(
    problem: SearchProblem, candidate: Candidate, name: Callable[[str], str] | None = None
) -> list[dict[str, Any]]:
    """手持ちデータの記録から、枠ごとに外すギアと付けるギア。

    設定（`trainingOverrides`）でギアを書いたユニットは、そのギアを記録とみなす。
    """
    recorded = candidate.model_copy(
        update={"units": [unit.model_copy(update={"gears": None}) for unit in candidate.units]}
    )
    return gear_changes_view(problem, recorded, candidate, name)


def _objective(problem: SearchProblem) -> SearchObjective:
    return SearchObjective.model_validate(
        problem.method.settings.get("objective", {"metric": "EXPECTED_DAILY_BEST"})
    )


def _ranked_by(objective: SearchObjective) -> str:
    return "meanScore" if objective.metric == "MEAN_SCORE" else "expectedBest"


def _trials_by_index(
    store: SqliteSearchStore, seed: str, candidate_ids: set[str]
) -> dict[str, dict[int, SavedTrial]]:
    observations: dict[str, dict[int, SavedTrial]] = defaultdict(dict)
    for trial in trial_results(store, seed=seed, candidate_ids=candidate_ids):
        observations[trial.candidate_id][trial.result.run_index] = trial
    return observations


@dataclass(frozen=True)
class CheckpointDifference:
    """一次試行の先頭 `runs` 戦での、目的の値の起点との差と99%区間。"""

    delta: float
    interval99: list[float]


@dataclass(frozen=True)
class CheckpointReport:
    metric: str
    # 先頭の `runs` 戦が起点とそろい、区間を出せる候補だけを含む。
    differences: dict[str, CheckpointDifference]
    # 一次試行で完了している番号（起点を含む）。
    completed: dict[str, frozenset[int]]


def checkpoint_report(
    store: SqliteSearchStore, baseline: str, candidates: Sequence[str], runs: int
) -> CheckpointReport:
    """`compare` と同じ計算を、一次試行の試行0〜`runs`−1 だけで行う。

    候補によって評価済みの試行数が違っても、同じ試行数・同じ番号で比べるため。
    """
    problem = store.load_problem()
    objective = _objective(problem)
    observations = _trials_by_index(
        store, phase_seed(problem, "screening"), {baseline, *candidates}
    )
    completed = {cid: frozenset(observations[cid]) for cid in (baseline, *candidates)}
    needed = range(runs)
    differences = {}
    for cid in candidates:
        if not completed[baseline].intersection(completed[cid]).issuperset(needed):
            continue
        a = [observations[baseline][i].score for i in needed]
        b = [observations[cid][i].score for i in needed]
        mean_interval, best_interval = _bootstrap(a, b, objective.best_of, INTERVAL_99)
        if objective.metric == "MEAN_SCORE":
            interval, delta = mean_interval, mean(b) - mean(a)
        else:
            interval = best_interval
            delta = expected_best(b, best_of=objective.best_of) - expected_best(
                a, best_of=objective.best_of
            )
        if interval is not None:
            differences[cid] = CheckpointDifference(delta, interval)
    return CheckpointReport(_ranked_by(objective), differences, completed)


def compare_candidates(
    store: SqliteSearchStore, baseline: str, candidates: Sequence[str], phase: Phase
) -> dict:
    return compare_report(store, baseline, candidates, phase)[0]


def compare_report(
    store: SqliteSearchStore, baseline: str, candidates: Sequence[str], phase: Phase
) -> tuple[dict, dict]:
    """比較の集計（JSON）と、基準の全試行での期待値・1戦平均（表の基準の行に使う）。

    基準の値は JSON に載せない。JSON の差・区間は対応のある試行だけから求めており、
    基準単独の値と混ぜて読まれないようにするため。
    """
    registered = saved_candidates(store)
    selected = list(dict.fromkeys(candidates or [cid for cid in registered if cid != baseline]))
    for cid in [baseline, *selected]:
        if cid not in registered:
            raise ConfigError(f"候補 {cid} が見つからない")
    problem = store.load_problem()
    objective = _objective(problem)
    seed = phase_seed(problem, phase)
    observations = _trials_by_index(store, seed, {baseline, *selected})
    origins = defaultdict(list)
    for proposal in store.proposals():
        if proposal.accepted:
            origins[proposal.candidate_id].append(proposal.origin.model_dump(mode="json"))

    results = []
    reference = observations[baseline]
    for cid in selected:
        candidate = observations[cid]
        overlap = sorted(reference.keys() & candidate.keys())
        pairs = [(reference[i], candidate[i]) for i in overlap]
        a = [first.score for first, _ in pairs]
        b = [second.score for _, second in pairs]
        mean_interval, best_interval = _bootstrap(a, b, objective.best_of)
        enough = len(overlap) >= objective.best_of
        results.append(
            {
                "candidateId": cid,
                "origins": origins[cid],
                "changes": formation_changes(problem, registered[baseline], registered[cid]),
                "pairedRuns": len(overlap),
                "candidateRuns": len(candidate),
                "meanScore": _metric(mean(a) if a else None, mean(b) if b else None, mean_interval),
                "expectedBest": _metric(
                    expected_best(a, best_of=objective.best_of) if enough else None,
                    expected_best(b, best_of=objective.best_of) if enough else None,
                    best_interval,
                ),
                "representativeTrials": _representatives(pairs),
            }
        )
        before, after = registered[baseline], registered[cid]
        if isinstance(before, CombinedCandidate) and isinstance(after, CombinedCandidate):
            results[-1]["formations"] = formation_comparison(
                before,
                after,
                [(first.result.observation, second.result.observation) for first, second in pairs],
            )
    metric = _ranked_by(objective)
    results.sort(
        key=lambda row: (
            row[metric]["delta"] is None,
            -(row[metric]["delta"] or 0),
            row["candidateId"],
        )
    )
    reference_scores = [trial.score for trial in reference.values()]
    baseline_summary = {
        "runs": len(reference_scores),
        "expectedBest": expected_best(reference_scores, best_of=objective.best_of)
        if len(reference_scores) >= objective.best_of
        else None,
        "meanScore": mean(reference_scores) if reference_scores else None,
    }
    mismatches = []
    if problem.is_combined:
        baseline_summary["formations"] = formation_summaries(
            [trial.result.observation for trial in reference.values()]
        )
        mismatches = formation_mismatches(
            {
                cid: candidate
                for cid in [baseline, *selected]
                if isinstance(candidate := registered[cid], CombinedCandidate)
            },
            {
                cid: {index: trial.result.observation for index, trial in trials.items()}
                for cid, trials in observations.items()
            },
        )
    report = {
        "baselineId": baseline,
        "baselineRuns": len(reference),
        "phase": phase,
        "seed": seed,
        "bestOf": objective.best_of,
        "rankedBy": metric,
        "bootstrapSamples": BOOTSTRAP_SAMPLES,
        "comparisons": results,
    }
    if mismatches:
        report["formationMismatches"] = mismatches
    return report, baseline_summary
