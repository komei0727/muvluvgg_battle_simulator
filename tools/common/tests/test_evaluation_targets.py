"""名前付きの接続先: 設定の読み取り・キーの送り先・途中の切り替え・版の照合・要求ごとの記録。"""

import sqlite3

import pytest
import respx
from pydantic import ValidationError

from mlgg_lab_common.evaluation.models import Budget, ExecutionSettings
from mlgg_lab_common.evaluation.plan import CaseSpec, create_plan
from mlgg_lab_common.evaluation.runner import StopReason, run_evaluation
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.reporting.snapshot import load_snapshot
from mlgg_lab_common.reporting.status import evaluation_status
from mlgg_lab_common.storage.migrations import STORAGE_FORMAT_VERSION
from mlgg_lab_common.storage.sqlite import SqliteEvaluationRepository
from mlgg_lab_common.testing import FakeBattleInput, FakeEvaluationServer

LOCAL = "http://local.test"
PRODUCTION = "https://production.test"
TARGETS = {
    "local": {"baseUrl": LOCAL, "maxCasesPerRequest": 1, "timeoutSeconds": 7},
    "production": {"baseUrl": PRODUCTION, "maxRunsPerRequest": 2, "sendAccessKey": True},
}
MATCH = FakeBattleInput.of(["UNIT_A"], ["UNIT_B"])


def settings(**values):
    return ExecutionSettings.model_validate({"retryBackoffSeconds": 0, **values})


def make_repo(tmp_path, *, name="e", runs=6, budget=100, **values):
    plan = create_plan(
        "BATTLE",
        [CaseSpec("a", MATCH, range(runs))],
        seed="s",
        budget=Budget(max_submitted_runs=budget),
        settings=settings(**({"targets": TARGETS} | values)),
    )
    return SqliteEvaluationRepository.create(tmp_path / f"{name}.sqlite3", plan)


def run(repo, server, **options):
    return run_evaluation(repo, server, sleep=lambda _: None, **options)


def sent(server):
    return [
        tuple(i for case in request["cases"] for i in case["runIndices"])
        for request in server.requests
    ]


def observations(repo):
    return {(r.case_id, r.run_index): r.observation for r in repo.results()}


# -- 設定 ----------------------------------------------------------------------------


def test_the_default_target_is_local_and_each_target_has_its_own_limits():
    chosen = settings(targets=TARGETS)

    default, production = chosen.connection(), chosen.connection("production")

    assert (default.name, default.base_url, default.timeout_seconds) == ("local", LOCAL, 7)
    assert (default.max_cases_per_request, default.send_access_key) == (1, False)
    assert (production.name, production.base_url) == ("production", PRODUCTION)
    assert (production.max_runs_per_request, production.send_access_key) == (2, True)


def test_default_target_can_name_another_target():
    chosen = settings(targets=TARGETS, defaultTarget="production")

    assert chosen.connection().name == "production"
    assert chosen.connection("local").name == "local"


@pytest.mark.parametrize(
    ("values", "message"),
    [
        ({"targets": TARGETS, "baseUrl": LOCAL}, "baseUrl"),
        ({"targets": TARGETS, "maxRunsPerRequest": 3}, "maxRunsPerRequest"),
        ({"targets": TARGETS, "timeoutSeconds": 3}, "timeoutSeconds"),
        ({"targets": {}}, "targets"),
        ({"targets": {"production": TARGETS["production"]}}, "defaultTarget"),
        ({"targets": TARGETS, "defaultTarget": "staging"}, "staging"),
        ({"defaultTarget": "local"}, "targets"),
        ({"targets": {"local": {"baseUrl": "localhost:3000"}}}, "baseUrl"),
        ({"targets": {"local": {"maxRunsPerRequest": 3}}}, "baseUrl"),
        ({"targets": {"--x": {"baseUrl": LOCAL}}, "defaultTarget": "--x"}, "targets"),
        ({"baseUrl": LOCAL, "sendAccessKey": True}, "sendAccessKey"),
    ],
)
def test_ambiguous_or_broken_targets_are_refused(values, message):
    with pytest.raises(ValidationError, match=message):
        settings(**values)


def test_an_unknown_target_lists_the_known_ones():
    with pytest.raises(ConfigError, match=r"staging.*local, production"):
        settings(targets=TARGETS).connection("staging")


def test_settings_without_targets_refuse_a_target_name():
    with pytest.raises(ConfigError, match="targets"):
        settings(baseUrl=LOCAL).connection("local")


def test_a_direct_base_url_still_works_without_a_name():
    direct = settings(baseUrl=LOCAL, maxRunsPerRequest=9, timeoutSeconds=3).connection()
    bare = settings().connection()

    assert (direct.name, direct.base_url) == (None, LOCAL)
    assert (direct.max_runs_per_request, direct.timeout_seconds) == (9, 3)
    assert (bare.base_url, bare.timeout_seconds) == ("http://localhost:3000", 120)


@respx.mock
def test_the_access_key_goes_only_to_targets_that_ask_for_it():
    local = respx.get(f"{LOCAL}/x").respond(200, json={})
    production = respx.get(f"{PRODUCTION}/x").respond(200, json={})
    chosen = settings(targets=TARGETS)

    for target in ("local", "production"):
        with chosen.http_client(access_key="secret", target=target) as client:
            client.get_json("/x")
        with chosen.reading_transport(access_key="secret", target=target) as transport:
            transport.get_json("/x")

    assert local.call_count == production.call_count == 2
    assert all("Authorization" not in call.request.headers for call in local.calls)
    assert all(
        call.request.headers["Authorization"] == "Bearer secret" for call in production.calls
    )


@respx.mock
def test_a_direct_base_url_receives_the_access_key_as_before():
    route = respx.get(f"{LOCAL}/x").respond(200, json={})

    with settings(baseUrl=LOCAL).http_client(access_key="secret") as client:
        client.get_json("/x")

    assert route.calls.last.request.headers["Authorization"] == "Bearer secret"


# -- 切り替え ------------------------------------------------------------------------


@pytest.mark.parametrize(("first", "second"), [("local", "production"), ("production", "local")])
def test_switching_midway_sends_only_the_rest_and_changes_no_result(tmp_path, first, second):
    with make_repo(tmp_path, name="single") as single:
        run(single, FakeEvaluationServer())
        expected = observations(single)
    start, rest = FakeEvaluationServer(complete_limit=2), FakeEvaluationServer()
    with make_repo(tmp_path) as repo:
        paused = run(repo, start, target=first, max_requests=1)
        done = observations(repo)
        report = run(repo, rest, target=second)

        assert paused.stop_reason is StopReason.REQUEST_LIMIT_REACHED
        assert report.stop_reason is StopReason.COMPLETED
        assert len(done) == 2
        assert sorted(i for indices in sent(rest) for i in indices) == [2, 3, 4, 5]
        assert observations(repo) == expected


def test_each_target_keeps_its_own_request_limits(tmp_path):
    server = FakeEvaluationServer()
    with make_repo(tmp_path) as repo:
        run(repo, server, target="production")

    assert sent(server) == [(0, 1), (2, 3), (4, 5)]

    server = FakeEvaluationServer()
    with make_repo(tmp_path, name="local") as repo:
        run(repo, server)

    # 上限を書かない接続先は、形式の既定の上限を使う。
    assert sent(server) == [(0, 1, 2, 3, 4, 5)]


def test_a_slow_target_does_not_shrink_the_requests_to_another_one(tmp_path):
    slow, fast = FakeEvaluationServer(complete_limit=1), FakeEvaluationServer()
    with make_repo(tmp_path, runs=8) as repo:
        options = {"max_runs_per_request": 80, "shrink_on_partial": True}
        run(repo, slow, target="production", max_requests=1, **options)
        run(repo, fast, target="local", max_requests=1, **options)
        assert sent(fast) == [(1, 2, 3, 4, 5, 6, 7)]

    slow = FakeEvaluationServer(complete_limit=1)
    with make_repo(tmp_path, name="same", runs=8) as repo:
        run(repo, slow, target="production", max_requests=1, **options)
        run(repo, slow, target="production", max_requests=1, **options)
        # 同じ接続先なら、前の実行で縮めた数を引き継ぐ。
        assert sent(slow) == [(0, 1), (1,)]


def test_every_request_records_where_it_was_sent(tmp_path):
    with make_repo(tmp_path) as repo:
        run(repo, FakeEvaluationServer(script=["lost"]), target="production", max_requests=2)
        run(repo, FakeEvaluationServer())

        assert [(a.target_name, a.base_url, a.status) for a in repo.attempts()] == [
            ("production", PRODUCTION, "FAILED"),
            ("production", PRODUCTION, "SUCCEEDED"),
            ("local", LOCAL, "SUCCEEDED"),
        ]
        status = evaluation_status(load_snapshot(repo))
    assert status["attemptsByTarget"] == [
        {
            "target": "production",
            "baseUrl": PRODUCTION,
            "attempts": 2,
            "submittedRuns": 4,
            "newResults": 2,
        },
        {"target": "local", "baseUrl": LOCAL, "attempts": 1, "submittedRuns": 4, "newResults": 4},
    ]


def test_an_unknown_target_stops_before_anything_is_recorded(tmp_path):
    server = FakeEvaluationServer()
    with make_repo(tmp_path) as repo:
        with pytest.raises(ConfigError, match="staging"):
            run(repo, server, target="staging")

        assert (server.requests, repo.sessions(), repo.attempts()) == ([], [], [])


# -- 版の照合 ------------------------------------------------------------------------


@pytest.mark.parametrize("verify_expected", [True, False])
def test_a_target_with_another_version_stops_and_keeps_the_saved_results(tmp_path, verify_expected):
    other = FakeEvaluationServer(
        engine_revision="eng-2", catalog_revision="cat-2", verify_expected=verify_expected
    )
    with make_repo(tmp_path) as repo:
        run(repo, FakeEvaluationServer(), target="production", max_requests=1)
        before = observations(repo)

        report = run(repo, other, target="local")

        assert report.stop_reason is StopReason.ENVIRONMENT_MISMATCH
        assert observations(repo) == before and len(before) == 2
        assert repo.environment().engine_revision == "eng-1"
        for word in ("local", LOCAL, "cat-1", "cat-2", "eng-1", "eng-2"):
            assert word in report.detail
        assert repo.sessions()[-1].detail == report.detail
        # 版の同じ接続先へ戻せば、残りを送って終えられる。
        assert run(repo, FakeEvaluationServer(), target="production").stop_reason is (
            StopReason.COMPLETED
        )


# -- 保存形式 ------------------------------------------------------------------------


def downgrade_to_format_1(path):
    with sqlite3.connect(path) as db:
        db.execute("ALTER TABLE attempts DROP COLUMN target_name")
        db.execute("ALTER TABLE attempts DROP COLUMN base_url")
        db.execute(
            "UPDATE evaluations SET settings_json ="
            " json_remove(settings_json, '$.targets', '$.defaultTarget')"
        )
        db.execute("PRAGMA user_version = 1")


def test_an_evaluation_saved_before_targets_opens_and_resumes(tmp_path):
    values = {"targets": None, "baseUrl": LOCAL, "maxRunsPerRequest": 3}
    with make_repo(tmp_path, **values) as repo:
        run(repo, FakeEvaluationServer(), max_requests=1)
        path = repo.path
        before = observations(repo)
    downgrade_to_format_1(path)

    server = FakeEvaluationServer()
    with SqliteEvaluationRepository.open(path) as repo:
        assert observations(repo) == before
        assert run(repo, server).stop_reason is StopReason.COMPLETED
        # 記録する前の要求は、接続先が分からないまま残す。
        assert [(a.target_name, a.base_url) for a in repo.attempts()] == [
            (None, None),
            (None, LOCAL),
        ]
    assert sent(server) == [(3, 4, 5)]


def test_a_snapshot_reads_an_older_format_without_changing_the_file(tmp_path):
    with make_repo(tmp_path, targets=None, baseUrl=LOCAL) as repo:
        run(repo, FakeEvaluationServer())
        path = repo.path
        expected = observations(repo)
    downgrade_to_format_1(path)
    before = path.read_bytes()

    with SqliteEvaluationRepository.open_snapshot(path) as repo:
        assert observations(repo) == expected
        assert repo.attempts()[0].base_url is None

    assert path.read_bytes() == before
    with SqliteEvaluationRepository.open(path):
        pass
    with sqlite3.connect(path) as db:
        assert db.execute("PRAGMA user_version").fetchone()[0] == STORAGE_FORMAT_VERSION
