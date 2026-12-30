"""保存した試行の読み出しと、対応のある試行どうしの差。"""

from __future__ import annotations

import random
from collections import Counter, defaultdict
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from ..api.contracts import ExecutionEnvironment
from ..evaluation.models import ExecutionSettings
from ..experiments.search_store import SqliteSearchStore
from ..search.problem import Matchup
from ..storage.repository import StoredResult
from .matchup_trials import complete_trials
from .profile import Bounds, Objective, Trial
from .rounds import phase_seed

BOOTSTRAP_SAMPLES = 1_000
INTERVAL_95: Bounds = (0.025, 0.975)
INTERVAL_99: Bounds = (0.005, 0.995)


@dataclass(frozen=True)
class SavedTrial:
    evaluation_id: str
    candidate_id: str
    seed: str
    result: StoredResult
    environment: ExecutionEnvironment
    match_request: dict[str, Any]
    settings: ExecutionSettings
    # 相手が複数ある形式での、相手と自分の陣営。
    matchup: Matchup | None = None

    def reference(self) -> dict:
        return {
            "evaluationId": self.evaluation_id,
            "candidateId": self.candidate_id,
            "seed": self.seed,
            "runIndex": self.result.run_index,
            "caseId": self.result.case_id,
        }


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
                    request.matchup,
                )


def _percentile(sorted_values: Sequence[float], probability: float) -> float:
    position = (len(sorted_values) - 1) * probability
    low = int(position)
    high = min(low + 1, len(sorted_values) - 1)
    return sorted_values[low] + (position - low) * (sorted_values[high] - sorted_values[low])


def paired_bootstrap(
    count: int, statistics: Sequence[Callable[[Sequence[int]], float]], bounds: Bounds
) -> list[list[float]]:
    """対応のある `count` 組を復元抽出し、統計量ごとの区間を求める。

    統計量は抽出した組の番号の列を受け取る。両候補から同じ番号を抜くので、差のばらつきだけが
    区間に出る。
    """
    rng = random.Random(0)
    population = range(count)
    drawn: list[list[float]] = [[] for _ in statistics]
    for _ in range(BOOTSTRAP_SAMPLES):
        sample = rng.choices(population, k=count)
        for values, statistic in zip(drawn, statistics, strict=True):
            values.append(statistic(sample))
    for values in drawn:
        values.sort()
    return [[_percentile(values, q) for q in bounds] for values in drawn]


def trials_by_index(
    store: SqliteSearchStore, seed: str, candidate_ids: set[str]
) -> dict[str, dict[int, SavedTrial]]:
    """1戦ごとに相手が1つに決まる形式での、候補ごと・番号ごとの保存した試行。"""
    observations: dict[str, dict[int, SavedTrial]] = defaultdict(dict)
    for trial in trial_results(store, seed=seed, candidate_ids=candidate_ids):
        observations[trial.candidate_id][trial.result.run_index] = trial
    return observations


@dataclass(frozen=True)
class CandidateTrials:
    # 番号ごとの、目的の値を求める試行。
    complete: dict[int, Trial]
    # 番号ごとの、完了した対戦の数。
    played: Counter[int]


def candidate_trials(
    store: SqliteSearchStore, seed: str, candidate_ids: set[str]
) -> dict[str, CandidateTrials]:
    """候補ごとの試行。試行の無い候補も含む。"""
    matchups = store.load_problem().trial_matchups
    played: dict[str, list[tuple[Matchup | None, int, Mapping[str, Any]]]] = {
        cid: [] for cid in candidate_ids
    }
    for trial in trial_results(store, seed=seed, candidate_ids=candidate_ids):
        played[trial.candidate_id].append(
            (trial.matchup, trial.result.run_index, trial.result.observation)
        )
    return {
        cid: CandidateTrials(
            complete_trials(matchups, rows), Counter(index for _, index, _ in rows)
        )
        for cid, rows in played.items()
    }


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
    # 一次試行の番号ごとの、完了した対戦の数（起点を含む）。
    played: dict[str, Counter[int]]


def checkpoint_report(
    store: SqliteSearchStore,
    objective: Objective,
    baseline: str,
    candidates: Sequence[str],
    runs: int,
) -> CheckpointReport:
    """比較と同じ計算を、一次試行の試行0〜`runs`−1 だけで行う。

    候補によって評価済みの試行数が違っても、同じ試行数・同じ番号で比べるため。
    """
    problem = store.load_problem()
    trials = candidate_trials(store, phase_seed(problem, "screening"), {baseline, *candidates})
    completed = {cid: frozenset(trials[cid].complete) for cid in (baseline, *candidates)}
    needed = range(runs)
    differences = {}
    for cid in candidates:
        if not completed[baseline].intersection(completed[cid]).issuperset(needed):
            continue
        found = objective.difference(
            [trials[baseline].complete[i] for i in needed],
            [trials[cid].complete[i] for i in needed],
            INTERVAL_99,
        )
        if found.interval is not None:
            differences[cid] = CheckpointDifference(found.delta, found.interval)
    return CheckpointReport(
        objective.ranked_by,
        differences,
        completed,
        {cid: trials[cid].played for cid in completed},
    )
