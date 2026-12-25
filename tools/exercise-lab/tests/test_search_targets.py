"""`--target`: 探索のコマンドの接続先を実行ごとに選び、途中で替えても結果を混ぜられる。"""

import hashlib
import json
import sqlite3
from pathlib import Path

import httpx
import pytest

from mlgg_lab_common.cli import ACCESS_KEY_ENV
from mlgg_lab_common.testing import FakeEvaluationServer
from stat_search_engine import SPEED_A, URL, aim, init, invoke, mount_api, order

PRODUCTION = "https://production.test"
EVALUATION_PATH = "/api/v1/tactical-exercise-evaluations"
SIMULATION_PATH = "/api/v1/tactical-exercises"
TARGETS = (
    f', api: {{ targets: {{ local: {{ baseUrl: "{URL}" }},'
    f' production: {{ baseUrl: "{PRODUCTION}", maxRunsPerRequest: 3, sendAccessKey: true }} }} }}'
)
SETTINGS = "moves: { replaceMemories: true }\nspace: { memoryPool: [MEM_PLAIN, MEM_SLOW] }\n"
RUNS = "screeningRuns: 6, finalists: 1, confirmationRuns: 2"


class Host:
    """接続先1つ。評価と詳細再生は同じ偽物が答えるので、再生の結果は保存した結果と一致する。"""

    def __init__(self, router, url):
        self.url = url
        self.server = FakeEvaluationServer(verify_expected=True, seed_derivation_version="V1")
        self._router = router
        router.post(url + EVALUATION_PATH).mock(side_effect=self._evaluate)
        router.post(url + SIMULATION_PATH).mock(side_effect=self._replay)

    @property
    def calls(self):
        return [c for c in self._router.calls if str(c.request.url).startswith(self.url)]

    def sent(self):
        return [
            [i for case in request["cases"] for i in case["runIndices"]]
            for request in self.server.requests
        ]

    def _evaluate(self, request):
        exchange = self.server.post_json(EVALUATION_PATH, json.loads(request.content))
        return httpx.Response(exchange.status, content=exchange.body)

    def _replay(self, request):
        payload = json.loads(request.content)
        replay = payload.pop("replay")
        case = payload | {"caseId": "replay", "runIndices": [replay["runIndex"]]}
        [run] = self.server._evaluate(EVALUATION_PATH, {"seed": replay["seed"], "cases": [case]})[
            "cases"
        ][0]["runs"]
        return httpx.Response(
            200,
            json={
                "result": run,
                "catalogRevision": self.server.catalog_revision,
                "initialState": {"units": []},
                "stateTransitions": [],
                "events": [
                    {
                        "sequence": 1,
                        "turnNumber": 1,
                        "type": "EXERCISE_SCORE_ACCUMULATED",
                        "details": {"totalScore": run["totalScore"]},
                    }
                ],
            },
        )


@pytest.fixture
def hosts(api, monkeypatch):
    # キーは環境変数にある。送るかどうかは接続先の設定だけで決まる。
    monkeypatch.setenv(ACCESS_KEY_ENV, "secret")
    mount_api(api, PRODUCTION)
    return Host(api, URL), Host(api, PRODUCTION)


def start(tmp_path, *, api=TARGETS, constraints=None, **options):
    return init(
        tmp_path,
        {"UNIT_OUT": [SPEED_A]},
        memories="MEM_PLAIN",
        settings=SETTINGS,
        trials=RUNS,
        api=api,
        **options,
        **(constraints or {}),
    )


def play(directory, *flags, code=0, name="r1", **command):
    result = invoke(
        "search",
        "round",
        directory,
        "-",
        *flags,
        payload={"id": name, "candidateIds": ["team"], **command},
        code=code,
    )
    return json.loads(result.stdout) if result.stdout else result


def resume(directory, *flags, code=0):
    return json.loads(invoke("search", "resume", directory, *flags, code=code).stdout)


def comparison(directory):
    """比較の結果。評価実行と試行番号の参照も、切り替えの有無で変わらない。"""
    result = invoke("compare", directory, "--baseline", "team", "--candidate", "slow", "--json")
    return json.loads(result.stdout)


def propose_slow(directory, *flags):
    change = {
        "parent": "team",
        "label": "slow",
        "operations": [{"kind": "replaceMemory", "index": 0, "memoryId": "MEM_SLOW"}],
    }
    return invoke("search", "propose", directory, "-", *flags, payload=[change])


@pytest.mark.parametrize("order_", [("local", "production"), ("production", "local")])
def test_a_round_started_on_one_target_finishes_on_the_other(tmp_path, hosts, order_):
    by_name = dict(zip(("local", "production"), hosts, strict=True))
    first, second = (by_name[name] for name in order_)
    single = start(tmp_path / "single")
    propose_slow(single)
    play(single, candidateIds=["team", "slow"])
    for host in hosts:
        host.server.requests.clear()

    directory = start(tmp_path / "switched")
    propose_slow(directory)
    first.server.complete_limit = 2
    paused = play(
        directory,
        "--target",
        order_[0],
        "--max-requests",
        1,
        candidateIds=["team", "slow"],
        code=2,
    )
    assert paused["openRound"]["completedRuns"] == 2
    done = resume(directory, "--target", order_[1])

    assert done["openRound"] is None
    assert len(first.sent()) == 1
    # 止まるまでに完了した2試行は送り直さない。
    assert sum(len(batch) for batch in second.sent()) == 10
    assert comparison(directory) == comparison(single)
    status = json.loads(
        invoke("status", Path(directory) / "evaluations/round-00001", "--json").stdout
    )
    assert [(row["target"], row["newResults"]) for row in status["attemptsByTarget"]] == [
        (order_[0], 2),
        (order_[1], 10),
    ]


def test_the_limits_of_the_chosen_target_apply(tmp_path, hosts):
    local, production = hosts
    directory = start(tmp_path)

    play(directory)
    play(directory, "--target", "production", name="r2", runs=12)

    assert local.sent() == [[0, 1, 2, 3, 4, 5]]
    assert production.sent() == [[6, 7, 8], [9, 10, 11]]


def test_a_target_with_another_version_stops_without_saving(tmp_path, hosts):
    local, production = hosts
    directory = start(tmp_path)
    local.server.complete_limit = 2
    play(directory, "--max-requests", 1, code=2)
    production.server.engine_revision = "eng-2"

    stopped = resume(directory, "--target", "production", code=2)

    execution = stopped["execution"]
    assert execution["evaluationStopReason"] == "ENVIRONMENT_MISMATCH"
    for word in ("production", PRODUCTION, "eng-1", "eng-2"):
        assert word in execution["detail"]
    assert stopped["openRound"]["completedRuns"] == 2
    local.server.complete_limit = None
    assert resume(directory)["openRound"] is None


def test_a_new_round_on_a_target_with_another_seed_derivation_can_go_back(tmp_path, hosts):
    _, production = hosts
    directory = start(tmp_path)
    play(directory)
    production.server.seed_derivation_version = "V2"

    stopped = play(directory, "--target", "production", name="r2", runs=12, code=2)

    execution = stopped["execution"]
    assert execution["evaluationStopReason"] == "ENVIRONMENT_MISMATCH"
    for word in ("production", PRODUCTION, "seedDerivationVersion", "'V1'", "'V2'"):
        assert word in execution["detail"]
    assert stopped["openRound"]["completedRuns"] == 0
    assert resume(directory)["openRound"] is None


COMMANDS = {
    "show": ["search", "show", "{dir}", "team", "--format", "json"],
    "propose": ["search", "propose", "{dir}", "-", "--dry-run"],
    "round": ["search", "round", "{dir}", "-"],
    "stat-plans": ["search", "stat-plans", "{dir}", "--parent", "team", "--format", "json"],
    "repair": ["search", "repair", "{dir}", "-", "--format", "json"],
    "combine": [
        *("search", "combine", "{dir}", "--base", "team"),
        *("--axis", "slow", "--axis", "team", "--format", "json"),
    ],
    "target-rate": ["search", "target-rate", "{dir}", "--candidate", "team", "--runs", "2"],
    "inspect": ["inspect", "{dir}", "--candidate", "team", "--run-index", "0"],
}
CHANGE = [
    {
        "parent": "team",
        "label": "fast",
        "operations": [{"kind": "setGears", "index": 0, "gears": [SPEED_A]}],
    }
]
PAYLOADS = {
    "propose": CHANGE,
    "repair": CHANGE,
    "round": {"id": "r2", "candidateIds": ["team"], "runs": 7},
}


@pytest.mark.parametrize("name", COMMANDS)
def test_every_command_that_calls_the_api_uses_the_chosen_target(tmp_path, hosts, name):
    local, production = hosts
    directory = start(
        tmp_path,
        constraints={"statOrder": [order("UNIT_A", "UNIT_B")], "targeting": [aim("UNIT_A")]},
    )
    propose_slow(directory)
    play(directory)
    used = {host: len(host.calls) for host in hosts}
    args = [part.replace("{dir}", str(directory)) for part in COMMANDS[name]]

    invoke(*args, "--target", "production", payload=PAYLOADS.get(name))

    sent = production.calls[used[production] :]
    assert sent
    assert len(local.calls) == used[local]
    assert {c.request.headers.get("Authorization") for c in sent} == {"Bearer secret"}
    assert {c.request.headers.get("Authorization") for c in local.calls} == {None}


def test_init_reads_the_catalog_from_the_chosen_target(tmp_path, hosts):
    local, production = hosts
    start(tmp_path)
    assert local.calls and not production.calls

    used = len(local.calls)
    config = str(tmp_path / "evaluation.yaml")
    invoke("search", "init", config, "--id", "other", "--target", "production")

    assert production.calls and len(local.calls) == used


@pytest.mark.parametrize("api_setting", ["", f', api: {{ baseUrl: "{URL}" }}'])
def test_a_direct_base_url_keeps_working_and_refuses_a_target(tmp_path, hosts, api_setting):
    local, production = hosts
    directory = start(tmp_path, api=api_setting)

    refused = invoke(
        *("search", "round", directory, "-", "--target", "production"),
        payload={"id": "r1", "candidateIds": ["team"]},
        code=1,
    )
    assert "targets" in refused.stderr
    assert not local.sent() and not production.calls

    assert play(directory)["openRound"] is None
    assert local.calls[-1].request.headers["Authorization"] == "Bearer secret"


def test_an_unknown_target_changes_nothing(tmp_path, hosts):
    directory = start(tmp_path)
    before = invoke("search", "status", directory).stdout

    refused = invoke(
        *("search", "round", directory, "-", "--target", "staging"),
        payload={"id": "r1", "candidateIds": ["team"]},
        code=1,
    )

    assert "local, production" in refused.stderr
    assert invoke("search", "status", directory).stdout == before


def test_the_key_is_not_saved_or_printed(tmp_path, hosts):
    directory = start(tmp_path)

    result = invoke(
        *("search", "round", directory, "-", "--target", "production"),
        payload={"id": "r1", "candidateIds": ["team"]},
    )

    assert "secret" not in result.output
    files = [path for path in Path(directory).rglob("*") if path.is_file()]
    assert files and all(b"secret" not in path.read_bytes() for path in files)


def test_report_does_not_upgrade_older_evaluations(tmp_path, hosts):
    directory = Path(start(tmp_path, api=""))
    play(directory)
    database = directory / "evaluations/round-00001/evaluation.sqlite3"
    with sqlite3.connect(database) as db:
        db.execute("ALTER TABLE attempts DROP COLUMN target_name")
        db.execute("ALTER TABLE attempts DROP COLUMN base_url")
        db.execute("PRAGMA user_version = 1")
    before = hashlib.sha256(database.read_bytes()).hexdigest()

    invoke("search", "report", directory, "--baseline", "team")

    assert hashlib.sha256(database.read_bytes()).hexdigest() == before
