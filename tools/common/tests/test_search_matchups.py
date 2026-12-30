"""候補1つを複数の相手・両方の陣営で評価する探索: 要求の展開・再利用・予算・再開・保存。"""

import sqlite3

import pytest
from pydantic import ValidationError

from mlgg_lab_common.experiments.layout import create_search, open_search
from mlgg_lab_common.models import Position
from mlgg_lab_common.search.candidate import Candidate, CandidateUnit, CombinedCandidate, Origin
from mlgg_lab_common.search.method import Allocation, Proposal, TrialRequest
from mlgg_lab_common.search.problem import Matchup, SearchProblem, dump_problem, load_problem
from mlgg_lab_common.search.runner import SearchStopReason, run_search
from mlgg_lab_common.testing import (
    FakeEvaluationServer,
    FakeTotalWarSearchAdapter,
    scripted_method,
)

from .test_search_runner import ADAPTER as BATTLE
from .test_search_runner import drop_matchups, make_search, new_method

ADAPTER = FakeTotalWarSearchAdapter()
FRONT = {"column": 0, "row": "FRONT"}
POOL = {"unitPool": ["UNIT_A", "UNIT_B"], "memoryPool": []}


def sortie(*unit_ids):
    return CombinedCandidate(
        formations=tuple(
            Candidate(units=(CandidateUnit(unitDefinitionId=uid, position=Position(**FRONT)),))
            for uid in unit_ids
        )
    )


START, NEXT = sortie("UNIT_A", "UNIT_B"), sortie("UNIT_B", "UNIT_A")
S, N = START.candidate_id, NEXT.candidate_id


def opponent(uid):
    return [{"units": [{"unitDefinitionId": uid, "position": FRONT}]}]


MATCHUPS = [
    {"opponentId": opponent_id, "side": side}
    for opponent_id in ("fast", "slow")
    for side in ("ALLY", "ENEMY")
]
KEYS = [Matchup.model_validate(m) for m in MATCHUPS]


def build_problem(method, *, budget=100, **overrides):
    return SearchProblem.model_validate(
        {
            "format": "TOTAL_WAR",
            "fixed": {"opponents": {"fast": opponent("UNIT_E"), "slow": opponent("UNIT_F")}},
            "matchups": MATCHUPS,
            "training": {},
            "space": POOL,
            "formationSpaces": [POOL, POOL],
            "starts": [START],
            "execution": {
                "candidateSeed": "g",
                "battleSeed": "battle-1",
                "budget": {"maxSubmittedRuns": budget},
                "api": {"retryBackoffSeconds": 0},
            },
            "method": method.binding().model_dump(by_alias=True),
        }
        | overrides
    )


def search(tmp_path, *allocations, **options):
    script = ([[Proposal(NEXT, Origin(kind="PROPOSED"))]], list(allocations))
    method = scripted_method(*script)
    directory, store = create_search(
        tmp_path, build_problem(method, **options), ADAPTER, search_id="s"
    )
    return directory, store, method, script


def run(store, method, server, **options):
    return run_search(store, method, ADAPTER, server, sleep=lambda _: None, **options)


# -- 探索問題 --------------------------------------------------------------------


def test_only_a_total_war_search_has_matchups():
    method = scripted_method([], [])
    for broken in (
        {"matchups": None},
        {"matchups": []},
        {"matchups": [MATCHUPS[0], MATCHUPS[0]]},
        {"format": "COMBINED_EXERCISE"},
    ):
        with pytest.raises(ValidationError):
            build_problem(method, **broken)


def test_a_problem_is_read_back_and_other_formats_do_not_gain_a_key(tmp_path):
    problem = build_problem(scripted_method([], []))
    assert load_problem(dump_problem(problem)) == problem
    assert problem.trial_matchups == tuple(KEYS)

    _, store, _ = make_search(tmp_path)
    with store:
        single = store.load_problem()
    assert "matchups" not in dump_problem(single)
    assert single.trial_matchups == (None,)


# -- 要求の展開 -------------------------------------------------------------------


def test_one_run_index_is_played_against_every_opponent_on_both_sides(tmp_path):
    _, store, method, _ = search(tmp_path, Allocation(requests=(TrialRequest(S, runs=2),)))
    server = FakeEvaluationServer()
    with store:
        report = run(store, method, server)
        requests = store.requests()

    assert report.stop_reason is SearchStopReason.METHOD_FINISHED
    # 予算は、相手の数×2陣営を掛けた試行数で数える。
    assert report.budget.used == server.executed_runs == 2 * 2 * 2
    assert [request.matchup for request in requests] == KEYS
    assert len({request.case_id for request in requests}) == 4
    assert all(request.completed == (0, 1) for request in requests)

    cases = {c["caseId"]: c for sent in server.requests for c in sent["cases"]}
    units = {
        (request.matchup.opponent_id, request.matchup.side): tuple(
            [f["units"][0]["unitDefinitionId"] for f in cases[request.case_id][side]]
            for side in ("allyFormations", "enemyFormations")
        )
        for request in requests
    }
    own = ["UNIT_A", "UNIT_B"]
    assert units == {
        ("fast", "ALLY"): (own, ["UNIT_E"]),
        ("fast", "ENEMY"): (["UNIT_E"], own),
        ("slow", "ALLY"): (own, ["UNIT_F"]),
        ("slow", "ENEMY"): (["UNIT_F"], own),
    }
    [entry] = [view.candidates[S] for view in method.allocator.views[-1:] if S in view.candidates]
    assert {(o.matchup, o.run_index) for o in entry.observations} == {
        (key, index) for key in KEYS for index in (0, 1)
    }


def test_only_the_missing_matchups_are_sent_again(tmp_path):
    first = Allocation(requests=(TrialRequest(S, run_indices=(0, 1)),))
    again = Allocation(requests=(TrialRequest(S, run_indices=(0, 1, 2)),))
    directory, store, method, script = search(tmp_path, first, again)
    # 先頭の要求は3試行で打ち切られ、残りは次の要求で送られる前に閉じる。
    with store:
        run(store, method, FakeEvaluationServer(complete_limit=3), max_requests=1, max_steps=1)
        run(store, method, FakeEvaluationServer(), max_steps=0, close_open_round=True)
        incomplete = {r.matchup: r.incomplete for r in store.requests()}
    assert sum(map(len, incomplete.values())) == 5

    resumed = scripted_method(*script)
    server = FakeEvaluationServer()
    with open_search(directory) as reopened:
        report = run(reopened, resumed, server, max_steps=1)
        done = {
            (request.matchup, index)
            for request in reopened.requests()
            for index in request.completed
        }

    # 完了した3試行は送り直さない。相手ごとに足りない番号だけを送る。
    assert server.executed_runs == 5 + 4
    assert done == {(key, index) for key in KEYS for index in (0, 1, 2)}
    sent = {item.matchup: item.sent for item in report.assignments}
    assert sent == {key: (*incomplete[key], 2) for key in KEYS}
    reused = {item.matchup: item.reused for item in report.assignments}
    assert reused == {key: tuple(sorted({0, 1} - set(incomplete[key]))) for key in KEYS}


def test_a_request_beyond_the_budget_counts_every_matchup(tmp_path):
    _, store, method, _ = search(
        tmp_path, Allocation(requests=(TrialRequest(S, runs=3),)), budget=11
    )
    server = FakeEvaluationServer()
    with store:
        report = run(store, method, server)

    assert report.stop_reason is SearchStopReason.BUDGET_EXHAUSTED
    assert "12 試行" in report.detail
    assert server.requests == []


def test_an_interrupted_round_continues_with_the_same_matchups(tmp_path):
    allocation = Allocation(requests=(TrialRequest(S, runs=2), TrialRequest(N, runs=2)))
    directory, store, method, script = search(tmp_path, allocation)
    with store:
        report = run(store, method, FakeEvaluationServer(complete_limit=5), max_requests=1)
    assert report.stop_reason is SearchStopReason.EVALUATION_STOPPED

    resumed = scripted_method(*script)
    server = FakeEvaluationServer()
    with open_search(directory) as reopened:
        report = run(reopened, resumed, server)
        requests = reopened.requests()

    assert report.stop_reason is SearchStopReason.METHOD_FINISHED
    assert server.executed_runs == 2 * 2 * 4 - 5
    assert [(r.candidate_id, r.matchup) for r in requests] == [
        (cid, key) for cid in (S, N) for key in KEYS
    ]
    assert all(r.completed == (0, 1) for r in requests)


# -- 保存済みの探索 -----------------------------------------------------------------


def test_a_search_saved_before_matchups_existed_opens_and_continues(tmp_path):
    directory, store, method = make_search(tmp_path)
    with store:
        run_search(store, method, BATTLE, FakeEvaluationServer(), max_steps=1)
        before, path = store.requests(), store.path
    with sqlite3.connect(path) as db:
        drop_matchups(db)
        db.execute("PRAGMA user_version = 4")

    with open_search(directory) as migrated:
        assert migrated.requests() == before
        assert {request.matchup for request in before} == {None}
        report = run_search(migrated, new_method(), BATTLE, FakeEvaluationServer())
    assert report.stop_reason is SearchStopReason.METHOD_FINISHED
