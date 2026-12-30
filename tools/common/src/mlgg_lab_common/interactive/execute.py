"""ラウンド指示の実行と再開。`search round`・`search resume`・`search try` が同じ処理を使う。

結果は出力する中身と終了コードで返し、表示はしない。
"""

from __future__ import annotations

import hashlib
import threading
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from itertools import groupby
from typing import Any

from ..api.client import EvaluationTransport, HttpExchange
from ..api.retry import RetryingTransport
from ..evaluation.identity import canonical_json
from ..experiments.search_store import SqliteSearchStore
from ..models import ConfigError
from ..search.problem import Matchup, SearchProblem
from ..search.runner import (
    RunAssignment,
    SearchReport,
    SearchStopReason,
    run_search,
)
from .judging import round_constraint_problems, round_error
from .labels import labels_by_candidate, resolve_candidates, start_label_problems
from .profile import SearchProfile
from .rounds import (
    RoundInput,
    confirmation_reserve,
    interactive_method,
    round_proposals,
    saved_candidates,
)
from .starts import start_ids
from .until_separated import (
    UntilSeparated,
    check_id,
    separated_ids,
    stopped_candidates,
)


@dataclass(frozen=True)
class RoundOptions:
    """送り方。どの試行を送るかには影響しない。"""

    access_key: str | None
    target: str | None
    max_runs_per_request: int
    max_requests: int | None


@dataclass(frozen=True)
class RoundOutcome:
    payload: dict
    # 0: 完了、1: 送る前の失敗、2: 評価が未完了で停止、130: キーボード中断。
    exit_code: int


class _CountingTransport(EvaluationTransport):
    """送った要求を数える。1つのコマンドで何ラウンド送っても、上限を通しで守るため。"""

    def __init__(self, transport: EvaluationTransport) -> None:
        self._transport = transport
        # 要求を同時に送る設定では、別々のスレッドから呼ばれる。
        self._lock = threading.Lock()
        self.requests = 0

    def post_json(self, path: str, payload: dict) -> HttpExchange:
        with self._lock:
            self.requests += 1
        return self._transport.post_json(path, payload)


def instruction_digest(command: RoundInput) -> str:
    """指示を同定するハッシュ。候補は候補IDへ解決済みであること。"""
    return hashlib.sha256(
        canonical_json(command.model_dump(mode="json", by_alias=True)).encode()
    ).hexdigest()


def execute_round(
    store: SqliteSearchStore,
    profile: SearchProfile,
    command: RoundInput | None,
    options: RoundOptions,
    *,
    close_partial: bool = False,
    dry_run: bool = False,
    until_separated_from: str | None = None,
    constraints_checked: bool = False,
) -> RoundOutcome:
    """指示（`None` なら開いているラウンドの続き）を実行する。

    `command` の候補は候補IDへ解決済みであること。`constraints_checked` は、呼び出し側が候補の
    制約を判定し終えていて、ここで同じプレビューを求め直さなくてよいとき。
    """
    digest = ""
    separated = None
    if command is not None:
        digest = instruction_digest(command)
        if until_separated_from is None:
            # 時点のラウンドは元の指示 ID を持たないので、探索基盤の照合では見つからない。
            check_id(command.id, digest, separated_ids(store))
        else:
            separated = UntilSeparated(store, profile, command, until_separated_from)
    settings = store.load_problem().execution.api
    try:
        with settings.http_client(access_key=options.access_key, target=options.target) as client:
            transport = _CountingTransport(client)

            def submit(
                round_: RoundInput | None, round_digest: str, *, only_estimate: bool = dry_run
            ) -> SearchReport:
                return run_search(
                    store,
                    interactive_method(profile, store, round_),
                    profile.adapter(store.load_problem()),
                    transport,
                    max_steps=0 if round_ is None else 1,
                    submission=None if round_ is None else (round_.id, round_digest),
                    max_runs_per_request=options.max_runs_per_request,
                    max_requests=None
                    if options.max_requests is None
                    else options.max_requests - transport.requests,
                    close_open_round=close_partial,
                    dry_run=only_estimate,
                    target=options.target,
                )

            if (
                command is not None
                and not constraints_checked
                and not (separated is not None and separated.started)
            ):
                _check_round_constraints(
                    store, profile, command, RetryingTransport(client, settings.retry_policy)
                )
            report: SearchReport | None
            if separated is None:
                report = submit(command, digest)
            elif dry_run:
                # 落ちる案は送ってみるまで分からないので、上限まで送る場合の数を返す。
                report = (
                    None
                    if separated.finished
                    else submit(separated.round_for(separated.limit), separated.digest)
                )
            else:
                report = separated.run(
                    submit, lambda round_, key: submit(round_, key, only_estimate=True)
                )
    except KeyboardInterrupt:
        payload = status_payload(store)
        payload["execution"] = {"stopReason": "INTERRUPTED"}
        return RoundOutcome(payload, 130)
    payload = status_payload(store)
    stop_reason = SearchStopReason.ALREADY_COMPLETE if report is None else report.stop_reason
    execution = payload["execution"] = {
        "stopReason": stop_reason,
        "evaluationStopReason": None if report is None else report.evaluation_stop_reason,
        "detail": "起点のほかの候補がすべて途中で落ちたので終えた"
        if report is None or (separated is not None and separated.finished)
        else report.detail,
    }
    if separated is None:
        assert report is not None
        execution["roundsClosed"] = report.rounds_closed
    if report is not None and report.assignments and (separated is None or dry_run):
        execution.update(
            _assignment_payload(store, report.assignments, None if dry_run else command)
        )
    if separated is not None:
        if not dry_run:
            execution.update(_separated_payload(store, separated))
        execution["untilSeparated"] = separated.summary()
    if dry_run:
        payload = {"dryRun": True, **payload}
    if command is not None:
        execution["roundId"] = command.id
    else:
        assert report is not None
        attempted = payload["rounds"][-1] if report.rounds_closed else payload["openRound"]
        if attempted is not None:
            execution["roundId"] = attempted["roundId"]
    if stop_reason in (
        SearchStopReason.STEP_LIMIT_REACHED,
        SearchStopReason.ALREADY_COMPLETE,
        SearchStopReason.DRY_RUN,
    ):
        return RoundOutcome(payload, 0)
    unfinished = (
        stop_reason is not SearchStopReason.INVALID_REQUEST and payload["openRound"] is not None
    )
    return RoundOutcome(payload, 2 if unfinished else 1)


def _check_round_constraints(
    store: SqliteSearchStore,
    profile: SearchProfile,
    command: RoundInput,
    transport: EvaluationTransport,
) -> None:
    """違反する候補が1つでもあれば、送る前に止める。"""
    if any(r.submission_id == command.id or r.status == "OPEN" for r in store.rounds()):
        # 送信済みの指示の再送と、開いているラウンドの扱いは探索基盤が決める。
        return
    problem = store.load_problem()
    registered = saved_candidates(store)
    candidates = {cid: registered[cid] for cid in command.candidate_ids if cid in registered}
    for proposal in round_proposals(store, profile, command):
        candidates[proposal.candidate.candidate_id] = proposal.candidate
    problems = round_constraint_problems(
        problem,
        profile.adapter(problem),
        profile.judge(problem, store, transport),
        candidates.values(),
    )
    if problems:
        raise ConfigError(round_error(problems, labels_by_candidate(store)))


def _matchup_view(matchup: Matchup | None) -> dict[str, Any]:
    return {} if matchup is None else matchup.model_dump(by_alias=True)


def _assignment_payload(
    store: SqliteSearchStore,
    assignments: tuple[RunAssignment, ...],
    command: RoundInput | None,
) -> dict:
    """候補ごとの再利用・送信予定と、（実行したなら）実際に送った・完了した試行数。

    送信予定（`planned*`）は割り当て時の番号で、送信の上限や予算で止まれば送らない分を含む。
    実績（`sentRuns`）は評価実行の送信履歴から数え、再送も含む（送信予算と同じ数え方）。
    dry-run では実績を返さない。
    """
    rows = []
    for cid, items in groupby(assignments, key=lambda item: item.candidate_id):
        shares = [
            {
                "reusedRuns": len(item.reused),
                "reusedRunIndices": list(item.reused),
                "plannedRuns": len(item.sent),
                "plannedRunIndices": list(item.sent),
            }
            | _matchup_view(item.matchup)
            for item in items
        ]
        if "opponentId" not in shares[0]:
            rows.extend({"candidateId": cid} | share for share in shares)
            continue
        rows.append(
            {"candidateId": cid}
            | {key: sum(share[key] for share in shares) for key in ("reusedRuns", "plannedRuns")}
            | {"matchups": shares}
        )
    payload: dict = {"candidates": rows, "plannedRuns": sum(len(i.sent) for i in assignments)}
    if command is None:
        return payload
    sent, completed = run_counts(store, [command.id])
    for row in rows:
        row["sentRuns"] = sent[row["candidateId"]]
        row["completedRuns"] = completed[row["candidateId"]]
    payload["sentRuns"] = sum(sent.values())
    return payload


def _separated_payload(store: SqliteSearchStore, separated: UntilSeparated) -> dict:
    """途中で落とす指示の、全時点を合わせた候補ごとの実績。前の実行で送ったぶんも含む。"""
    sent, completed = run_counts(store, separated.round_ids)
    return {
        "candidates": [
            {"candidateId": cid, "sentRuns": sent[cid], "completedRuns": completed[cid]}
            for cid in separated.candidate_ids
        ],
        "sentRuns": sum(sent.values()),
    }


def run_counts(
    store: SqliteSearchStore, round_ids: Sequence[str]
) -> tuple[dict[str, int], dict[str, int]]:
    """指示のラウンドで、候補ごとに送った試行数（再送を含む）と完了した試行数。"""
    sent: dict[str, int] = defaultdict(int)
    completed: dict[str, int] = defaultdict(int)
    requests = store.requests()
    for round_ in store.rounds():
        if round_.submission_id not in round_ids:
            continue
        cases = {
            request.case_id: request.candidate_id
            for request in requests
            if request.round_number == round_.round_number
        }
        with store.open_evaluation(round_.evaluation_id) as repo:
            for case_id, count in repo.submitted_runs_by_case().items():
                sent[cases[case_id]] += count
            for result in repo.results():
                completed[cases[result.case_id]] += 1
    return sent, completed


def resolve_round(store: SqliteSearchStore, command: RoundInput) -> RoundInput:
    """ラベルを候補IDにする。ラベルは付け替えられるので、指示は候補IDで同定する。"""
    parents = resolve_candidates(store, [change.parent_id for change in command.proposals])
    return command.model_copy(
        update={
            "candidate_ids": resolve_candidates(store, command.candidate_ids),
            "proposals": [
                change.model_copy(update={"parent_id": parent_id})
                for change, parent_id in zip(command.proposals, parents, strict=True)
            ],
        }
    )


def _initial_candidates(problem: SearchProblem) -> list[dict]:
    names = start_ids(problem)
    if not names:
        return [
            {"candidateId": cid}
            for cid in dict.fromkeys(start.candidate_id for start in problem.starts)
        ]
    rows = [
        {"formationId": name, "candidateId": start.candidate_id}
        for name, start in zip(names, problem.starts, strict=True)
    ]
    if not problem.is_combined:
        return rows
    return [
        {
            "startId": row["formationId"],
            "formationIds": saved["formations"],
            "candidateId": row["candidateId"],
        }
        for row, saved in zip(rows, problem.method.settings["starts"], strict=True)
    ]


def status_payload(store: SqliteSearchStore, *, include_trials: bool = False) -> dict:
    problem = store.load_problem()
    rounds = []
    saved_rounds = store.rounds()
    requests = defaultdict(list)
    for request in store.requests():
        requests[request.round_number].append(request)
    submitted = confirmation_submitted = 0
    for round_ in saved_rounds:
        with store.open_evaluation(round_.evaluation_id) as repo:
            plan = repo.load_plan()
            with repo.read_transaction():
                counters = repo.counters()
                sessions = repo.sessions()
                completed = defaultdict(list)
                if include_trials and round_.status == "OPEN":
                    for result in repo.results():
                        completed[result.case_id].append(result.run_index)
            if sessions:
                last_reason = sessions[-1].stop_reason
                if last_reason is None:
                    last_reason = "RUNNING" if repo.is_running() else "INTERRUPTED"
            else:
                last_reason = None
        rows = []
        for request in requests[round_.round_number]:
            row = {
                "candidateId": request.candidate_id,
                "caseId": request.case_id,
                "plannedRuns": len(request.run_indices),
            } | _matchup_view(request.matchup)
            if include_trials:
                row.update(
                    {
                        "runIndices": request.run_indices,
                        "completedRunIndices": (
                            request.completed
                            if request.completed is not None
                            else sorted(completed[request.case_id])
                        ),
                    }
                )
            rows.append(row)
        rounds.append(
            {
                "roundNumber": round_.round_number,
                "roundId": round_.submission_id,
                "evaluationId": round_.evaluation_id,
                "status": round_.status,
                "seed": plan.seed,
                "plannedRuns": counters.planned_runs,
                "completedRuns": counters.completed_trials,
                "submittedRuns": counters.submitted_runs,
                "requests": rows,
                "evaluationStopReason": round_.evaluation_stop_reason or last_reason,
            }
        )
        submitted += counters.submitted_runs
        if plan.seed == problem.method.settings.get("trials", {}).get("confirmationSeed"):
            confirmation_submitted += counters.submitted_runs
    total = problem.execution.budget.max_submitted_runs
    starts = list(dict.fromkeys(candidate.candidate_id for candidate in problem.starts))
    reserve = confirmation_reserve(problem, len(starts), confirmation_submitted)
    return {
        "searchId": store.search_id(),
        "searchDir": str(store.directory.resolve()),
        "initialCandidates": _initial_candidates(problem),
        "candidateCount": len(saved_candidates(store)),
        "rejectedProposals": [
            {"step": item.step, "candidateId": item.candidate_id, "problems": item.problems}
            for item in [p for p in store.proposals() if not p.accepted][-10:]
        ],
        "budget": {
            "total": total,
            "submitted": submitted,
            "remaining": max(0, total - submitted),
            "reservedForConfirmation": reserve,
            "availableForScreening": max(0, total - submitted - reserve),
        },
        "rounds": rounds,
        # `search round --until-separated` が途中で落とした候補。
        "stoppedCandidates": stopped_candidates(store),
        "openRound": next((row for row in rounds if row["status"] == "OPEN"), None),
        "warnings": [*problem.provenance.warnings, *start_label_problems(store)],
    }
