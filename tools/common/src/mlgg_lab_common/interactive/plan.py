"""`search plan`: 一次試行と確認試行で送る数を、送る前に見積もる。APIは呼ばない。

候補ごとの再利用と送る数は、`search round --dry-run` と同じ割り当てで数える。確認へ残る候補は
まだ決まっていないので、確認試行は最も多く要る場合の数にする。
"""

from __future__ import annotations

import heapq
from bisect import bisect_left
from collections import defaultdict
from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from math import sqrt
from statistics import median
from typing import Any

from ..api.client import EvaluationTransport, HttpExchange
from ..evaluation.runner import StopReason
from ..experiments.search_store import SqliteSearchStore
from ..models import ConfigError
from ..search.candidate import CombinedCandidate
from ..search.runner import RunAssignment, SearchStopReason, run_search
from .formation_diff import first_changed_formation
from .labels import labels_by_candidate, resolve_candidates
from .profile import Objective, Phase, SearchProfile
from .propose import ProposeRequest, propose
from .rounds import (
    RoundInput,
    confirmation_reserve,
    confirmation_submitted,
    interactive_method,
    phase_seed,
    saved_candidates,
    search_trials,
)
from .trials import INTERVAL_95, candidate_trials

# 差の区間を見積もりの元にする、起点との対応のある試行数の下限。
MIN_PAIRED_RUNS = 16
PHASES: tuple[Phase, ...] = ("screening", "confirmation")


@dataclass(frozen=True)
class PlanSettings:
    """見積もりの条件。`None` は探索の設定（`trials`）の値を使う。"""

    count: int = 0
    runs: int | None = None
    finalists: int | None = None
    confirmation_runs: int | None = None


# -- 予算の計算 ------------------------------------------------------------------


@dataclass(frozen=True)
class CandidateLoad:
    """候補1つの評価済みの試行。"""

    is_start: bool = False
    # 一次試行で評価済みの番号（昇順）。相手が複数ある形式では、対戦ごとに1つずつ並ぶ。
    screened: tuple[int, ...] = ()
    # 確認試行の番号のうち評価済みの数。
    confirmed: int = 0

    def reused(self, runs: int) -> int:
        """試行0〜`runs`−1 のうち評価済みの対戦の数。"""
        return bisect_left(self.screened, runs)


@dataclass(frozen=True)
class PlanTotals:
    screening: int
    # 確認へ残る候補のぶん（起点を除く）。
    finalist_runs: int
    # 送る数の合計が残りを超える数と、一次試行が `search round` の上限を超える数。
    over_total: int
    over_round: int

    @property
    def shortage(self) -> int:
        return max(self.over_total, self.over_round)


@dataclass(frozen=True)
class TrialBudget:
    remaining: int
    # `search round` が一次試行のときに残す、設定の確認試行のぶん。
    reserve: int
    finalists: int
    confirmation_runs: int
    # 起点の確認試行で送る数。
    start_runs: int
    # 試行番号1つにつき行う対戦の数。`confirmation_runs` は掛けた後の数。
    matchups: int = 1

    def totals(self, loads: Sequence[CandidateLoad], runs: int) -> PlanTotals:
        *_, last = self._running(loads, runs)
        return last

    def _running(self, loads: Iterable[CandidateLoad], runs: int) -> Iterator[PlanTotals]:
        """先頭から1つずつ候補を足したときの合計。"""
        screening = 0
        # 確認で足りない数の多い順に `finalists` 件。残る候補が分からないので多い方で数える。
        kept: list[int] = []
        for load in loads:
            screening += runs * self.matchups - load.reused(runs)
            if not load.is_start:
                heapq.heappush(kept, self.confirmation_runs - load.confirmed)
                if len(kept) > self.finalists:
                    heapq.heappop(kept)
            # 指定した候補で枠が埋まらなければ、まだ確認していない候補が残るとみなす。
            unfilled = self.finalists - len(kept)
            finalist_runs = sum(kept) + unfilled * self.confirmation_runs
            total = screening + finalist_runs + self.start_runs
            yield PlanTotals(
                screening=screening,
                finalist_runs=finalist_runs,
                over_total=max(0, total - self.remaining),
                # 送るものが無い一次試行は、確保があっても止まらない。
                over_round=max(0, screening - max(0, self.remaining - self.reserve)),
            )

    def reduce(self, loads: Sequence[CandidateLoad], runs: int) -> dict[str, int | None]:
        """予算に収まる値。試行数を変えない案の数（先頭から）と、案を変えない試行数。"""
        candidates = 0
        for number, totals in enumerate(self._running(loads, runs), start=1):
            if totals.shortage == 0:
                candidates = number
        fewer = range(1, runs)
        fitting = bisect_left(fewer, True, key=lambda n: self.totals(loads, n).shortage > 0)
        return {"candidates": candidates, "runs": fitting or None}


# -- 見積もり --------------------------------------------------------------------


def plan_search(
    store: SqliteSearchStore,
    profile: SearchProfile,
    references: Sequence[str],
    requests: Sequence[ProposeRequest],
    settings: PlanSettings,
    judged: Sequence[Mapping[str, Any]] | None = None,
) -> dict[str, Any]:
    """候補を `references`・`requests`・`settings.count` の順に並べて見積もる。

    `judged` は、APIに聞く制約まで判定し終えた `requests` の結果。渡すと判定し直さない。
    """
    problem = store.load_problem()
    trials = search_trials(problem)
    matchups = len(problem.trial_matchups)
    runs = settings.runs or trials.screening_runs
    confirmation_runs = settings.confirmation_runs or trials.confirmation_runs
    finalists = settings.finalists or trials.finalists

    registered = saved_candidates(store)
    names = {cid: names[0] for cid, names in labels_by_candidate(store).items()}
    chosen: dict[str, None] = dict.fromkeys(resolve_candidates(store, references))
    proposed = judged
    if proposed is None:
        proposed = propose(store, profile, requests, None, dry_run=True) if requests else []
    rejected = []
    for number, row in enumerate(proposed, start=1):
        cid = row["candidateId"]
        if row["status"] == "REJECTED":
            name = row["label"] or cid or f"{number}件目"
            rejected.append({"name": name, "problems": row["problems"]})
            continue
        chosen.setdefault(cid)
        if row["label"] is not None:
            names.setdefault(cid, row["label"])
    if not chosen and not settings.count:
        if rejected:
            raise ConfigError(
                "使える案が1件も無い:\n"
                + "\n".join(f"  - {r['name']}: {'; '.join(r['problems'])}" for r in rejected)
            )
        raise ConfigError("--candidate・--proposals・--count のどれかで候補を指定する")

    starts = list(dict.fromkeys(start.candidate_id for start in problem.starts))
    known = [cid for cid in chosen if cid in registered]
    # 確認試行は起点も数えるので、起点を候補に書いていなくても割り当てを求める。
    confirming = _assignments(
        store, profile, "confirmation", list(dict.fromkeys([*starts, *known])), confirmation_runs
    )
    screening = _assignments(store, profile, "screening", known, runs)

    def reused(assignments: Mapping[str, _Assigned], cid: str) -> tuple[int, ...]:
        return assignments[cid].reused if cid in assignments else ()

    loads = [
        CandidateLoad(cid in starts, reused(screening, cid), len(reused(confirming, cid)))
        for cid in chosen
    ] + [CandidateLoad()] * settings.count
    rounds = store.rounds()
    submitted = sum(round_.submitted_runs or 0 for round_ in rounds)
    total = problem.execution.budget.max_submitted_runs
    remaining = max(0, total - submitted)
    reserve = confirmation_reserve(problem, len(starts), confirmation_submitted(problem, rounds))
    budget = TrialBudget(
        remaining,
        reserve,
        finalists,
        confirmation_runs * matchups,
        start_runs=sum(confirming[cid].sent for cid in starts),
        matchups=matchups,
    )
    totals = budget.totals(loads, runs)

    def name(cid: str) -> str:
        return names.get(cid, cid)

    rows = [
        {
            "candidateId": cid,
            "name": name(cid),
            "status": "REGISTERED" if cid in registered else "NEW",
            "reusedRuns": load.reused(runs),
            "plannedRuns": runs * matchups - load.reused(runs),
        }
        for cid, load in zip(chosen, loads, strict=False)
    ]
    start_rows = [
        {
            "candidateId": cid,
            "name": name(cid),
            "reusedRuns": len(confirming[cid].reused),
            "plannedRuns": confirming[cid].sent,
        }
        for cid in starts
    ]
    confirmation = totals.finalist_runs + budget.start_runs
    finalist_reused = finalists * confirmation_runs * matchups - totals.finalist_runs
    planned = totals.screening + confirmation
    shortage = totals.shortage
    notes = []
    if (
        judged is None
        and any(row["status"] != "REJECTED" for row in proposed)
        and profile.unjudged(problem, "")
    ):
        notes.append(profile.unjudged_note)
    # `runs` は1つの対戦あたり、`…Runs` は全対戦を合わせた試行数。
    counted = {} if problem.matchups is None else {"matchups": matchups}
    return counted | {
        "screening": {
            "runs": runs,
            "candidateCount": len(loads),
            "candidates": rows,
            # まだ中身の無い案の数（`--count`）。
            "unspecifiedCandidates": settings.count,
            "reusedRuns": sum(row["reusedRuns"] for row in rows),
            "plannedRuns": totals.screening,
        },
        "confirmation": {
            "runs": confirmation_runs,
            "finalists": finalists,
            "finalistReusedRuns": finalist_reused,
            "finalistPlannedRuns": totals.finalist_runs,
            "starts": start_rows,
            "reusedRuns": finalist_reused + sum(row["reusedRuns"] for row in start_rows),
            "plannedRuns": confirmation,
        },
        "budget": {
            "total": total,
            "submitted": submitted,
            "remaining": remaining,
            "reservedForConfirmation": reserve,
            "planned": planned,
            # 不足するときは負になる。
            "after": remaining - planned,
            "shortage": shortage,
            "limitedBy": None
            if not shortage
            else "TOTAL"
            if totals.over_total >= totals.over_round
            else "ROUND_RESERVE",
        },
        "fits": not shortage,
        "reduceTo": budget.reduce(loads, runs) if shortage else None,
        "detectableDifference": _detectable_difference(
            store, profile, starts, names, runs, confirmation_runs
        ),
        "duration": _duration(store, totals.screening, confirmation),
        "rejected": rejected,
        "notes": notes,
    }


@dataclass(frozen=True)
class _Assigned:
    """候補1つの、全対戦を合わせた再利用と送る数。"""

    reused: tuple[int, ...]
    sent: int


class _Offline(EvaluationTransport):
    """割り当てだけを求める実行に渡す口。送ろうとしたら誤り。"""

    def post_json(self, path: str, payload: dict[str, Any]) -> HttpExchange:
        raise AssertionError("見積もりでは試行を送らない")


def _assignments(
    store: SqliteSearchStore,
    profile: SearchProfile,
    phase: Phase,
    candidate_ids: list[str],
    runs: int,
) -> dict[str, _Assigned]:
    """`search round --dry-run` が求める、登録済みの候補ごとの再利用と送る番号。"""
    if not candidate_ids:
        return {}
    command = RoundInput(id="plan", phase=phase, candidateIds=candidate_ids, runs=runs)
    report = run_search(
        store,
        interactive_method(profile, store, command),
        profile.adapter(store.load_problem()),
        _Offline(),
        max_steps=1,
        dry_run=True,
    )
    # 予算の不足はここでは止めず、割り当てを使って計画全体で判定する。
    if report.stop_reason not in (SearchStopReason.DRY_RUN, SearchStopReason.BUDGET_EXHAUSTED):
        raise ConfigError(report.detail or report.stop_reason.value)
    grouped: dict[str, list[RunAssignment]] = defaultdict(list)
    for item in report.assignments:
        grouped[item.candidate_id].append(item)
    return {
        cid: _Assigned(
            tuple(sorted(index for item in items for index in item.reused)),
            sum(len(item.sent) for item in items),
        )
        for cid, items in grouped.items()
    }


# -- 目安 ------------------------------------------------------------------------


def _detectable_difference(
    store: SqliteSearchStore,
    profile: SearchProfile,
    starts: Sequence[str],
    names: Mapping[str, str],
    screening_runs: int,
    confirmation_runs: int,
) -> dict[str, Any] | None:
    """起点との差の95%区間の半幅を、目的の試行数へ換算した中央値。元が無ければ `None`。"""
    problem = store.load_problem()
    objective = profile.objective(problem)
    if problem.is_combined:
        return _combined_difference(store, objective, starts, screening_runs, confirmation_runs)
    # 起点が複数あるときは、比べられる候補の最も多い起点を使う。
    measured = [(start, _scaled_widths(store, objective, start)) for start in starts]
    start, widths = max(measured, key=lambda item: len(item[1]))
    if not widths:
        return None
    width = median(widths.values())
    return {
        **objective.describe(),
        "baseline": names.get(start, start),
        "candidates": len(widths),
        "screening": _half_width(objective, width, screening_runs),
        "confirmation": _half_width(objective, width, confirmation_runs),
    }


def _combined_difference(
    store: SqliteSearchStore,
    objective: Objective,
    starts: Sequence[str],
    screening_runs: int,
    confirmation_runs: int,
) -> dict[str, Any] | None:
    """変えた編成のうち最も前の番号ごとの、見分けられる差。元がどの番号にも無ければ `None`。

    前の編成を変えるほど乱数のそろわない範囲が広く、差のばらつきが大きいので、混ぜて数えない。
    候補は、変え始めの編成が最も後ろになる（最も近い）起点と比べる。起点どうしは1組を1度だけ
    数える。
    """
    registered = {
        cid: candidate
        for cid, candidate in saved_candidates(store).items()
        if isinstance(candidate, CombinedCandidate)
    }
    widths: dict[int, list[float]] = defaultdict(list)
    closest: dict[str, tuple[int, float]] = {}
    for index, start in enumerate(starts):
        for cid, width in _scaled_widths(store, objective, start).items():
            if cid in starts[:index]:
                continue
            number = first_changed_formation(registered[start], registered[cid])
            if number > closest.get(cid, (0, 0.0))[0]:
                closest[cid] = (number, width)
    for number, width in closest.values():
        widths[number].append(width)
    if not widths:
        return None
    count = max(len(candidate.formations) for candidate in registered.values())
    return {
        **objective.describe(),
        "formations": [
            {"formationNumber": number, "candidates": len(widths[number])}
            | {
                name: _half_width(objective, median(widths[number]), runs)
                if widths[number]
                else None
                for name, runs in (
                    ("screening", screening_runs),
                    ("confirmation", confirmation_runs),
                )
            }
            for number in range(1, count + 1)
        ],
    }


def _half_width(objective: Objective, width: float, runs: int) -> dict[str, Any]:
    short = runs < objective.minimum_runs
    return {"runs": runs, "halfWidth": None if short else width / sqrt(runs)}


def _scaled_widths(store: SqliteSearchStore, objective: Objective, start: str) -> dict[str, float]:
    """候補ごとの、区間の半幅×√試行数。両方のフェーズにあれば試行の多い方を使う。"""
    problem = store.load_problem()
    registered = set(saved_candidates(store))
    found: dict[str, tuple[int, float]] = {}
    for phase in PHASES:
        trials = {
            cid: found.complete
            for cid, found in candidate_trials(
                store, phase_seed(problem, phase), registered
            ).items()
        }
        reference = trials[start]
        for cid in registered - {start}:
            shared = sorted(reference.keys() & trials[cid].keys())
            pairs = len(shared)
            if pairs < MIN_PAIRED_RUNS or pairs <= found.get(cid, (0, 0.0))[0]:
                continue
            interval = objective.difference(
                [reference[i] for i in shared],
                [trials[cid][i] for i in shared],
                INTERVAL_95,
            ).interval
            if interval is not None:
                found[cid] = (pairs, (interval[1] - interval[0]) / 2 * sqrt(pairs))
    return {cid: width for cid, (_, width) in found.items()}


def _duration(store: SqliteSearchStore, screening: int, confirmation: int) -> dict[str, Any] | None:
    """完了したラウンドの1試行あたりの時間から求めた所要時間。実績が無ければ `None`。"""
    seconds, completed = 0.0, 0
    for round_ in store.rounds():
        if round_.evaluation_stop_reason != StopReason.COMPLETED.value:
            continue
        with store.open_evaluation(round_.evaluation_id) as repo:
            sessions = repo.sessions()
            # 終わりの時刻が残っていない実行があると、かかった時間が分からない。
            if any(session.finished_at is None for session in sessions):
                continue
            seconds += sum(_elapsed(s.started_at, s.finished_at) for s in sessions if s.finished_at)
            completed += repo.counters().completed_trials
    if not completed:
        return None
    rate = seconds / completed
    return {
        "secondsPerRun": rate,
        "measuredRuns": completed,
        "screeningSeconds": rate * screening,
        "confirmationSeconds": rate * confirmation,
        "totalSeconds": rate * (screening + confirmation),
    }


def _elapsed(started_at: str, finished_at: str) -> float:
    return (
        datetime.fromisoformat(finished_at) - datetime.fromisoformat(started_at)
    ).total_seconds()
