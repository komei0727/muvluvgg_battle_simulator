"""要求の同時送信。同時に届いたことを確かめてから応答する偽物で、並び順に依らず確かめる。"""

import io
import signal
import sys
import threading

import pytest

from mlgg_lab_common.api.contracts import ExecutionEnvironment
from mlgg_lab_common.evaluation.models import Budget, ExecutionSettings
from mlgg_lab_common.evaluation.plan import CaseSpec, create_plan
from mlgg_lab_common.evaluation.runner import StopReason, run_evaluation
from mlgg_lab_common.experiments.layout import create_search
from mlgg_lab_common.models import ConfigError, Position
from mlgg_lab_common.search.candidate import Candidate, CandidateUnit
from mlgg_lab_common.search.method import Allocation, TrialRequest
from mlgg_lab_common.search.problem import SearchProblem
from mlgg_lab_common.search.runner import SearchStopReason, run_search
from mlgg_lab_common.storage.sqlite import SqliteEvaluationRepository
from mlgg_lab_common.testing import (
    FakeBattleInput,
    FakeBattleSearchAdapter,
    FakeEvaluationServer,
    scripted_method,
)

CASES = {
    "a": FakeBattleInput.of(["UNIT_A"], ["UNIT_X"]),
    "b": FakeBattleInput.of(["UNIT_B"], ["UNIT_X"]),
}
ARRIVAL_TIMEOUT = 5


class GatheringServer:
    """届いた順に `groups` の数ずつ組にして、組の全員が届くまで応答を返さない。

    1件ずつしか送らない実行では2件以上の組がそろわず、時間切れの例外で落ちる。

    `after` は、応答を返す前に処理が終わっているべき応答の数（届いた順の番号 → 数）。使うときは
    `settled` を `on_progress` に渡す。
    """

    def __init__(self, inner, groups, after=None):
        self.inner = inner
        self.gates = [gate for size in groups for gate in [threading.Barrier(size)] * size]
        self.after = after or {}
        self.condition = threading.Condition()
        self.settled_count = 0
        self.active = []
        self.peak = 0
        self.resent_in_flight = []
        self.threads = set()
        self.count = 0

    def settled(self, _progress):
        with self.condition:
            self.settled_count += 1
            self.condition.notify_all()

    def post_json(self, path, payload):
        trials = {(c["caseId"], i) for c in payload["cases"] for i in c["runIndices"]}
        with self.condition:
            number = self.count
            self.count += 1
            self.threads.add(threading.get_ident())
            self.resent_in_flight += [t for other in self.active for t in other & trials]
            self.active.append(trials)
            self.peak = max(self.peak, len(self.active))
            exchange = self.inner.post_json(path, payload)
        try:
            if number < len(self.gates):
                self.gates[number].wait(ARRIVAL_TIMEOUT)
            with self.condition:
                needed = self.after.get(number, 0)
                assert self.condition.wait_for(
                    lambda: self.settled_count >= needed, ARRIVAL_TIMEOUT
                )
            return self.answer(number, exchange)
        finally:
            with self.condition:
                self.active.remove(trials)

    def answer(self, number, exchange):
        return exchange


def make_repo(tmp_path, *, runs=9, name="e", budget=1000, concurrency=3, **settings):
    values = {"maxRunsPerRequest": 2, "retryBackoffSeconds": 0.5} | settings
    if concurrency is not None:
        values["maxConcurrentRequests"] = concurrency
    plan = create_plan(
        "BATTLE",
        [CaseSpec(name_, match, range(runs)) for name_, match in CASES.items()],
        seed="s",
        budget=Budget(max_submitted_runs=budget),
        settings=ExecutionSettings.model_validate(values),
    )
    return SqliteEvaluationRepository.create(tmp_path / f"{name}.sqlite3", plan)


def saved(repo):
    return {(r.case_id, r.run_index): r.observation for r in repo.results()}


def no_sleep(_seconds):
    pass


def test_one_at_a_time_is_the_default_and_stays_on_the_calling_thread(tmp_path):
    servers = {}
    for concurrency in (None, 1):
        servers[concurrency] = GatheringServer(FakeEvaluationServer(), [])
        with make_repo(tmp_path, name=f"n{concurrency}", concurrency=concurrency) as repo:
            report = run_evaluation(repo, servers[concurrency], sleep=no_sleep)
        assert report.stop_reason is StopReason.COMPLETED

    assert servers[None].inner.requests == servers[1].inner.requests
    for server in servers.values():
        assert (server.peak, server.threads) == (1, {threading.get_ident()})


def test_requests_overlap_without_repeating_a_trial_and_change_no_result(tmp_path):
    with make_repo(tmp_path, name="one", concurrency=1) as repo:
        run_evaluation(repo, FakeEvaluationServer(), sleep=no_sleep)
        expected = saved(repo)
    # 版が分かるまでは1件だけ送り、その後は3件ずつ重ねる。
    server = GatheringServer(FakeEvaluationServer(), [1, 3, 3, 2])

    with make_repo(tmp_path, name="three") as repo:
        report = run_evaluation(repo, server, sleep=no_sleep)

        assert report.stop_reason is StopReason.COMPLETED
        assert saved(repo) == expected
        assert (report.requests, report.counters.submitted_runs) == (9, 18)
    assert (server.peak, server.resent_in_flight) == (3, [])


def test_only_one_request_goes_to_a_server_whose_version_is_not_known_yet(tmp_path):
    server = GatheringServer(FakeEvaluationServer(verify_expected=True), [])

    with make_repo(tmp_path, expectedEngineRevision="eng-0") as repo:
        report = run_evaluation(repo, server, sleep=no_sleep)

    assert (report.stop_reason, report.requests) == (StopReason.ENVIRONMENT_MISMATCH, 1)


def known_environment(repo):
    contract_id = repo.load_plan().contract.contract_id
    return ExecutionEnvironment("cat-1", "eng-1", "MULBERRY32_FNV1A_SPLITMIX32_V1", contract_id)


def test_a_version_known_beforehand_lets_the_first_requests_overlap(tmp_path):
    server = GatheringServer(FakeEvaluationServer(), [3, 3, 3])

    with make_repo(tmp_path) as repo:
        report = run_evaluation(
            repo, server, sleep=no_sleep, expected_environment=known_environment(repo)
        )

    assert report.stop_reason is StopReason.COMPLETED


def test_a_server_of_another_version_runs_none_of_the_requests_sent_together(tmp_path):
    inner = FakeEvaluationServer(engine_revision="eng-2", verify_expected=True)

    with make_repo(tmp_path) as repo:
        report = run_evaluation(
            repo,
            GatheringServer(inner, [3]),
            sleep=no_sleep,
            expected_environment=known_environment(repo),
        )

    assert (report.stop_reason, report.requests) == (StopReason.ENVIRONMENT_MISMATCH, 3)
    assert inner.executed_runs == 0
    asked = {(r["expectedCatalogRevision"], r["expectedEngineRevision"]) for r in inner.requests}
    assert asked == {("cat-1", "eng-1")}


def test_requests_in_flight_count_against_the_budget(tmp_path):
    server = GatheringServer(FakeEvaluationServer(), [1, 3])

    with make_repo(tmp_path, budget=7) as repo:
        report = run_evaluation(repo, server, sleep=no_sleep)

        assert report.stop_reason is StopReason.BUDGET_EXHAUSTED
        # 送信済みの応答は、止まる前に全部保存する。最後の要求は残り1試行に縮める。
        assert (report.counters.submitted_runs, report.counters.completed_trials) == (7, 7)
        assert "未完了 11 試行" in report.detail


def test_a_request_limit_counts_the_requests_in_flight(tmp_path):
    server = GatheringServer(FakeEvaluationServer(), [1, 3])

    with make_repo(tmp_path) as repo:
        report = run_evaluation(repo, server, sleep=no_sleep, max_requests=4)

    assert (report.stop_reason, report.requests) == (StopReason.REQUEST_LIMIT_REACHED, 4)
    assert report.counters.completed_trials == 8


def test_a_failure_stops_sending_but_keeps_the_answers_in_flight(tmp_path):
    script = ["ok", "ok", ("status", 422, "INVALID_COMMAND", "/cases"), "ok"]
    # 失敗の応答を先に返し、残りの2件はその処理が終わってから返す。
    server = GatheringServer(FakeEvaluationServer(script=script), [1, 3], after={1: 2, 3: 2})

    with make_repo(tmp_path) as repo:
        report = run_evaluation(repo, server, sleep=no_sleep, on_progress=server.settled)

        assert (report.stop_reason, report.requests) == (StopReason.INVALID_INPUT, 4)
        assert report.counters.completed_trials == 6
        assert {a.status for a in repo.attempts()} == {"SUCCEEDED", "FAILED"}

        rest = GatheringServer(FakeEvaluationServer(), [3, 3])
        resumed = run_evaluation(repo, rest, sleep=no_sleep)
        # 版は保存済みなので、再開の最初から重ねる。完了済みは送らない。
        assert (resumed.stop_reason, rest.inner.executed_runs) == (StopReason.COMPLETED, 12)


def test_a_changed_version_is_not_saved_from_any_request_in_flight(tmp_path):
    server = GatheringServer(FakeEvaluationServer(script=["ok", ("engine", "eng-2")]), [1, 3])

    with make_repo(tmp_path) as repo:
        report = run_evaluation(repo, server, sleep=no_sleep)

        assert (report.stop_reason, report.requests) == (StopReason.ENVIRONMENT_MISMATCH, 4)
        assert report.counters.completed_trials == 2


def test_failures_sent_together_count_as_one_retry_and_the_next_request_goes_alone(tmp_path):
    server = GatheringServer(FakeEvaluationServer(script=["ok", *["lost"] * 5]), [1, 3, 1, 1, 1, 3])
    slept = []

    with make_repo(tmp_path, maxRetries=3) as repo:
        report = run_evaluation(repo, server, sleep=slept.append)

    # 3件の失敗で1回、1件だけの送り直しの失敗で2回目・3回目。通ったら3件へ戻る。
    assert report.stop_reason is StopReason.COMPLETED
    assert slept == [0.5, 1.0, 2.0]
    assert server.resent_in_flight == []


def test_a_success_sent_with_a_failure_does_not_restart_the_retry_count(tmp_path):
    script = ["ok", "lost", "ok", "ok", "lost", "lost"]
    server = GatheringServer(FakeEvaluationServer(script=script), [1, 3, 1, 1], after={2: 2, 3: 2})
    slept = []

    with make_repo(tmp_path, maxRetries=2) as repo:
        report = run_evaluation(repo, server, sleep=slept.append, on_progress=server.settled)

    assert (report.stop_reason, report.requests) == (StopReason.RETRY_LIMIT_REACHED, 6)
    assert (slept, report.counters.completed_trials) == ([0.5, 1.0], 6)


def test_the_longest_wait_of_the_failures_sent_together_is_kept(tmp_path):
    class Limited(GatheringServer):
        def answer(self, number, exchange):
            if number not in (1, 2, 3):
                return exchange
            return type(exchange)(429, "", None, "t0", "t1", float(number * 10))

    slept = []
    with make_repo(tmp_path) as repo:
        report = run_evaluation(
            repo, Limited(FakeEvaluationServer(), [1, 3, 1]), sleep=slept.append
        )

    assert (report.stop_reason, slept) == (StopReason.COMPLETED, [30.0])


def test_empty_answers_to_requests_sent_together_count_as_one(tmp_path):
    inner = FakeEvaluationServer()
    server = GatheringServer(inner, [1, 3])

    def starve(progress):
        inner.complete_limit = 0

    with make_repo(tmp_path, maxRunsPerRequest=8, runs=40) as repo:
        report = run_evaluation(
            repo,
            server,
            sleep=no_sleep,
            max_runs_per_request=8,
            shrink_on_partial=True,
            on_progress=starve,
        )

        sizes = [a.run_count for a in repo.attempts()]
    assert report.stop_reason is StopReason.NO_PROGRESS_LIMIT_REACHED
    # 同時に送った3件が空でも1回と数え、縮めた数で試してから止まる。
    assert sizes[:4] == [8, 8, 8, 8]
    assert {4, 2} <= set(sizes[4:])


def test_a_late_partial_answer_does_not_enlarge_the_requests_again(tmp_path):
    class Partial(FakeEvaluationServer):
        """2件目は1試行、3件目は6試行だけ完了させる。"""

        def post_json(self, path, payload):
            self.complete_limit = {1: 1, 2: 6}.get(len(self.requests))
            return super().post_json(path, payload)

    server = GatheringServer(Partial(), [1, 2], after={2: 2})
    with make_repo(tmp_path, maxRunsPerRequest=8, runs=20, concurrency=2) as repo:
        report = run_evaluation(
            repo,
            server,
            sleep=no_sleep,
            max_runs_per_request=8,
            shrink_on_partial=True,
            on_progress=server.settled,
        )

        assert report.stop_reason is StopReason.COMPLETED
        assert {a.run_count for a in repo.attempts()[3:]} == {1}


@pytest.fixture
def ctrl_c():
    """裏で起動したプロセスは SIGINT を無視する設定を引き継ぐので、ハンドラを決めておく。"""
    previous = signal.signal(signal.SIGINT, signal.default_int_handler)
    yield lambda: signal.pthread_kill(threading.main_thread().ident, signal.SIGINT)
    signal.signal(signal.SIGINT, previous)


class Notice(io.StringIO):
    """標準エラーの代わり。最初の1行（待ってから止める知らせ）が出たら `shown` で分かる。

    pytest が出力の取り込み先を入れ直した後に差し替わるよう、テストの本体で使う。
    """

    def __init__(self):
        super().__init__()
        self.shown = threading.Event()

    def flush(self):
        self.shown.set()


def test_ctrl_c_saves_the_answers_in_flight_before_stopping(tmp_path, monkeypatch, ctrl_c):
    notice = Notice()
    monkeypatch.setattr(sys, "stderr", notice)

    class Interrupting(GatheringServer):
        def answer(self, number, exchange):
            if number == 1:
                ctrl_c()
            if number in (1, 2, 3):
                assert notice.shown.wait(ARRIVAL_TIMEOUT)
            return exchange

    server = Interrupting(FakeEvaluationServer(), [1, 3])
    path = tmp_path / "e.sqlite3"
    with make_repo(tmp_path) as repo, pytest.raises(KeyboardInterrupt):
        run_evaluation(repo, server, sleep=no_sleep)

    assert "3 要求の応答を待ってから止める" in notice.getvalue()
    with SqliteEvaluationRepository.open(path) as repo:
        assert (len(server.inner.requests), repo.counters().completed_trials) == (4, 8)
        assert repo.sessions()[-1].stop_reason is None
        assert run_evaluation(repo, FakeEvaluationServer(), sleep=no_sleep).stop_reason is (
            StopReason.COMPLETED
        )


def test_a_second_ctrl_c_stops_without_waiting(tmp_path, monkeypatch, ctrl_c):
    notice = Notice()
    monkeypatch.setattr(sys, "stderr", notice)
    stopped = threading.Event()

    class Stuck(GatheringServer):
        def answer(self, number, exchange):
            if number == 1:
                ctrl_c()
                assert notice.shown.wait(ARRIVAL_TIMEOUT)
                ctrl_c()
            if number in (1, 2, 3):
                assert stopped.wait(ARRIVAL_TIMEOUT)
            return exchange

    with make_repo(tmp_path) as repo:
        with pytest.raises(KeyboardInterrupt):
            run_evaluation(repo, Stuck(FakeEvaluationServer(), [1, 3]), sleep=no_sleep)
        stopped.set()

        assert repo.counters().completed_trials == 2
        report = run_evaluation(repo, FakeEvaluationServer(), sleep=no_sleep)
        assert report.stop_reason is StopReason.COMPLETED
        assert [a.status for a in repo.attempts()][1:4] == ["ABANDONED"] * 3


def test_an_unexpected_error_is_raised_after_saving_the_answers_in_flight(tmp_path, monkeypatch):
    notice = Notice()
    monkeypatch.setattr(sys, "stderr", notice)

    class Broken(GatheringServer):
        """2件目が壊れる。残りの2件は、その例外が届いてから返り、4件目も壊れる。"""

        def answer(self, number, exchange):
            if number in (2, 3):
                assert notice.shown.wait(ARRIVAL_TIMEOUT)
            if number in (1, 3):
                raise RuntimeError(f"broken {number}")
            return exchange

    server = Broken(FakeEvaluationServer(), [1, 3])
    with make_repo(tmp_path) as repo:
        with pytest.raises(RuntimeError, match="broken 1") as raised:
            run_evaluation(repo, server, sleep=no_sleep)

        assert server.active == []
        assert "2 要求の応答を待ってから止める" in notice.getvalue()
        assert any("broken 3" in note for note in raised.value.__notes__)
        assert repo.counters().completed_trials == 4

        rest = FakeEvaluationServer()
        run_evaluation(repo, rest, sleep=no_sleep)
        statuses = [a.status for a in repo.attempts()]
        assert statuses[:4] == ["SUCCEEDED", "ABANDONED", "SUCCEEDED", "ABANDONED"]
        # 応答を受け取れた試行は、送り直さない。
        assert rest.executed_runs == 18 - 4


def test_an_error_of_the_caller_does_not_lose_the_answers_in_flight(tmp_path):
    server = GatheringServer(FakeEvaluationServer(), [1, 3])

    def broken_display(progress):
        if progress.requests >= 2:
            raise RuntimeError("broken display")

    with make_repo(tmp_path) as repo:
        with pytest.raises(RuntimeError, match="broken display"):
            run_evaluation(repo, server, sleep=no_sleep, on_progress=broken_display)

        assert (len(server.inner.requests), repo.counters().completed_trials) == (4, 8)


def test_ctrl_c_stops_the_wait_that_follows_an_error(tmp_path, monkeypatch, ctrl_c):
    notice = Notice()
    monkeypatch.setattr(sys, "stderr", notice)
    stopped = threading.Event()

    class Stuck(GatheringServer):
        def answer(self, number, exchange):
            if number == 1:
                raise RuntimeError("broken transport")
            if number == 2:
                assert notice.shown.wait(ARRIVAL_TIMEOUT)
                ctrl_c()
            if number in (2, 3):
                assert stopped.wait(ARRIVAL_TIMEOUT)
            return exchange

    with make_repo(tmp_path) as repo:
        with pytest.raises(KeyboardInterrupt):
            run_evaluation(repo, Stuck(FakeEvaluationServer(), [1, 3]), sleep=no_sleep)
        stopped.set()

        assert repo.counters().completed_trials == 2


def test_search_rounds_overlap_from_the_first_request_once_the_version_is_known(tmp_path):
    start = Candidate(
        units=(CandidateUnit(unitDefinitionId="UNIT_A", position=Position(column=0, row="FRONT")),),
        memoryDefinitionIds=(),
    )
    rounds = [Allocation(requests=(TrialRequest(start.candidate_id, runs=6),))] * 2
    method = scripted_method([[], [], []], [*rounds, Allocation(finish=True)])
    enemy = {"unitDefinitionId": "UNIT_X", "position": {"column": 1, "row": "FRONT"}}
    api = {"maxRunsPerRequest": 2, "maxConcurrentRequests": 3}
    problem = SearchProblem.model_validate(
        {
            "format": "BATTLE",
            "fixed": {"enemyFormation": {"units": [enemy]}, "turnLimit": 5},
            "training": {"units": {}},
            "space": {"unitPool": ["UNIT_A"], "memoryPool": []},
            "starts": [start.model_dump(by_alias=True)],
            "execution": {
                "candidateSeed": "gen",
                "battleSeed": "battle",
                "budget": {"maxSubmittedRuns": 50},
                "api": api,
            },
            "method": method.binding({}).model_dump(by_alias=True),
        }
    )
    # 1ラウンド目は版が分かるまで1件だけ。2ラウンド目は最初から3件を重ねる。
    server = GatheringServer(FakeEvaluationServer(), [1, 2, 3])
    adapter = FakeBattleSearchAdapter()

    _, store = create_search(tmp_path, problem, adapter)
    with store:
        report = run_search(store, method, adapter, server, sleep=no_sleep)

    assert (report.stop_reason, report.rounds_closed) == (SearchStopReason.METHOD_FINISHED, 2)
    assert (report.budget.used, server.resent_in_flight) == (12, [])


# -- 設定 ------------------------------------------------------------------------


def test_each_target_has_its_own_number_of_concurrent_requests():
    settings = ExecutionSettings.model_validate(
        {
            "targets": {
                "local": {"baseUrl": "http://localhost:3000", "maxConcurrentRequests": 7},
                "production": {"baseUrl": "https://production.test"},
            }
        }
    )

    assert settings.connection().max_concurrent_requests == 7
    assert settings.connection("production").max_concurrent_requests == 1
    assert ExecutionSettings().connection().max_concurrent_requests == 1
    direct = ExecutionSettings.model_validate({"maxConcurrentRequests": 2})
    assert direct.connection().max_concurrent_requests == 2


@pytest.mark.parametrize("value", [0, 101])
def test_the_number_of_concurrent_requests_is_checked_when_it_is_read(value):
    with pytest.raises(ValueError, match="maxConcurrentRequests"):
        ExecutionSettings.model_validate({"maxConcurrentRequests": value})


def test_targets_and_a_direct_number_are_not_mixed():
    with pytest.raises((ConfigError, ValueError), match="maxConcurrentRequests"):
        ExecutionSettings.model_validate(
            {"targets": {"local": {"baseUrl": "http://a.test"}}, "maxConcurrentRequests": 2}
        )
