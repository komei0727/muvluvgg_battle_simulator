"""`search try`: 案の検証・予算の見積もり・登録・一次試行・比較を続けて行う。

判定も計算も持たず、`search propose`・`search plan`・`search round`・`compare` の処理を順に呼ぶ。
登録の前に分かる問題（違反のある案・予算の不足・指示IDの使い回し）は、1件も登録せずに止める。
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from ..experiments.search_store import SqliteSearchStore
from ..models import ConfigError
from .execute import (
    RoundOptions,
    execute_round,
    instruction_digest,
    run_counts,
    status_payload,
)
from .judging import round_constraint_problems, round_error
from .labels import labels_by_candidate, resolve_candidates
from .plan import PlanSettings, plan_search
from .profile import Comparison, SearchProfile
from .propose import ProposeRequest, judge_proposals
from .rounds import RoundInput, saved_candidates
from .until_separated import UntilSeparated, check_id, separated_ids


@dataclass(frozen=True)
class TrySettings:
    baseline: str
    # 案のほかに試す、登録済みの候補。
    candidates: Sequence[str]
    round_id: str
    plan: PlanSettings
    until_separated: bool = False
    skip_rejected: bool = False
    dry_run: bool = False


@dataclass(frozen=True)
class TryOutcome:
    # `--format json` の中身。
    payload: dict[str, Any]
    comparison: Comparison | None
    exit_code: int


def try_candidates(
    store: SqliteSearchStore,
    profile: SearchProfile,
    requests: Sequence[ProposeRequest],
    settings: TrySettings,
    options: RoundOptions,
) -> TryOutcome:
    baseline, *references = resolve_candidates(store, [settings.baseline, *settings.candidates])
    if not requests and not set(references) - {baseline}:
        raise ConfigError("比べる案が無い。案のファイルか --candidate で指定する")
    opened = next((r for r in store.rounds() if r.status == "OPEN"), None)
    if opened is not None:
        raise ConfigError(
            f"{opened.evaluation_id}: 進行中のラウンドがある。先に search resume で終えてから、"
            "同じコマンドをもう一度実行する"
        )

    problem = store.load_problem()
    registered = saved_candidates(store)
    labels = labels_by_candidate(store)
    with problem.execution.api.reading_transport(
        access_key=options.access_key, target=options.target
    ) as transport:
        judge = profile.judge(problem, store, transport)
        judged = judge_proposals(store, profile, requests, judge)
        broken = round_constraint_problems(
            problem,
            profile.adapter(problem),
            judge,
            [registered[cid] for cid in dict.fromkeys([baseline, *references])],
        )
    if baseline in broken:
        # 基準は除けないので、案の違反とは分けて止める。
        raise ConfigError(round_error({baseline: broken[baseline]}, labels))

    kept = [cid for cid in references if cid not in broken]
    accepted = [candidate.candidate_id for candidate, _, _ in judged.accepted]
    ids = list(dict.fromkeys([baseline, *kept, *accepted]))
    plan = plan_search(store, profile, [baseline, *kept], requests, settings.plan, judged.results)
    plan["rejected"] = [
        *(
            {"name": next(iter(labels.get(cid, [])), cid), "problems": problems}
            for cid, problems in broken.items()
        ),
        *plan["rejected"],
    ]
    payload: dict[str, Any] = {
        "status": "DRY_RUN",
        "roundId": settings.round_id,
        "baselineId": baseline,
        "proposals": judged.dry_run_results(),
        "rejected": plan["rejected"],
        "plan": plan,
        "execution": None,
        "sentRuns": 0,
        "budget": None,
        "comparison": None,
    }

    def stopped(status: str, exit_code: int) -> TryOutcome:
        payload["status"] = status
        payload["budget"] = status_payload(store)["budget"]
        return TryOutcome(payload, None, exit_code)

    if plan["rejected"] and (not settings.skip_rejected or len(ids) == 1):
        return stopped("REJECTED", 1)
    if len(ids) == 1:
        raise ConfigError("比べる案が無い。どの案も基準と同じ編成になる")
    command = RoundInput(id=settings.round_id, candidateIds=ids, runs=settings.plan.runs)
    round_ids, started = _instruction(
        store, profile, command, baseline if settings.until_separated else None
    )
    # 始めた指示の続きは、見積もりでは止めない。途中で落とした案の残りまで数えるうえ、予算は
    # 送る前にもう一度確かめる。
    if not plan["fits"] and not started:
        return stopped("SHORTAGE", 1)
    if settings.dry_run:
        return stopped("DRY_RUN", 0)

    judged.register(store)
    payload["proposals"] = judged.results
    outcome = execute_round(
        store,
        profile,
        command,
        options,
        until_separated_from=baseline if settings.until_separated else None,
        constraints_checked=True,
    )
    comparison = None
    if outcome.exit_code == 0:
        comparison = profile.compare(store, baseline, ids[1:], "screening")
        payload["comparison"] = comparison.result
    payload |= {
        "status": "STOPPED" if comparison is None else "COMPLETED",
        "execution": outcome.payload["execution"],
        # 前の実行で送ったぶんも含む、この指示の合計。
        "sentRuns": sum(run_counts(store, round_ids)[0].values()),
        "budget": outcome.payload["budget"],
    }
    return TryOutcome(payload, comparison, outcome.exit_code)


def _instruction(
    store: SqliteSearchStore,
    profile: SearchProfile,
    command: RoundInput,
    separated_from: str | None,
) -> tuple[Sequence[str], bool]:
    """指示のラウンドのIDと、もう始めているか。IDを別の指示が使っていれば止める。"""
    if separated_from is not None:
        separated = UntilSeparated(store, profile, command, separated_from)
        return separated.round_ids, separated.started
    rounds = {r.submission_id: r.submission_digest for r in store.rounds() if r.submission_id}
    check_id(command.id, instruction_digest(command), rounds | separated_ids(store))
    return [command.id], command.id in rounds
