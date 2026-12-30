"""共通乱数の試行を対応付け、スコア差と詳細再生用の参照を返す。"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Sequence
from statistics import mean

from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.interactive.formation_diff import formation_changes
from mlgg_lab_common.interactive.profile import Phase
from mlgg_lab_common.interactive.rounds import phase_seed, saved_candidates
from mlgg_lab_common.interactive.trials import BOOTSTRAP_SAMPLES, SavedTrial, trials_by_index
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.search.candidate import CombinedCandidate
from mlgg_lab_common.search.problem import SearchProblem

from .search_config import SearchObjective
from .search_formation_results import (
    formation_comparison,
    formation_mismatches,
    formation_summaries,
)
from .search_objective import ScoreObjective, score_intervals, trial_score
from .statistics.daily_best import expected_best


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
        pairs,
        key=lambda pair: (trial_score(pair[1]) - trial_score(pair[0]), pair[0].result.run_index),
    )
    by_score = sorted(pairs, key=lambda pair: (trial_score(pair[1]), pair[1].result.run_index))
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
            "baselineScore": trial_score(a),
            "candidateScore": trial_score(b),
            "delta": trial_score(b) - trial_score(a),
        }
        for kind, (a, b) in examples.items()
    }


def _objective(problem: SearchProblem) -> SearchObjective:
    return SearchObjective.model_validate(
        problem.method.settings.get("objective", {"metric": "EXPECTED_DAILY_BEST"})
    )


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
    observations = trials_by_index(store, seed, {baseline, *selected})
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
        a = [trial_score(first) for first, _ in pairs]
        b = [trial_score(second) for _, second in pairs]
        mean_interval, best_interval = score_intervals(a, b, objective.best_of)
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
    metric = ScoreObjective(objective).ranked_by
    results.sort(
        key=lambda row: (
            row[metric]["delta"] is None,
            -(row[metric]["delta"] or 0),
            row["candidateId"],
        )
    )
    reference_scores = [trial_score(trial) for trial in reference.values()]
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
