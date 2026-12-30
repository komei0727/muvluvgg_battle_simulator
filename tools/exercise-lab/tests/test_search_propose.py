"""変更案を試行なしで候補にし（dry-run・登録）、ラベルで候補を指せる。

ラウンドの指示は、どの候補にも同じ試行番号をそろえ、評価済みの試行を再利用する。
"""

import json
import sqlite3
from pathlib import Path

import httpx
import respx
from typer.testing import CliRunner

from exercise_lab.cli import app
from mlgg_lab_common.inputs.catalog import CATALOG_PATH
from mlgg_lab_common.testing import FakeEvaluationServer

URL = "http://localhost:3000"
EVALUATION_PATH = "/api/v1/tactical-exercise-evaluations"
OWNED = {"stat": "CRITICAL_RATE", "tier": "II", "grade": "S"}
SPEED = {"stat": "ACTION_SPEED", "tier": "III", "grade": "A"}
PLAYER_DATA = {
    "schemaVersion": 1,
    "academyLevels": {"unitTypes": {}, "attributes": {"CUTE": 40}},
    "units": {"UNIT_B": {"level": 260, "gears": [OWNED, None]}},
}


def invoke(*args, payload=None, code=0, as_json=True):
    result = CliRunner().invoke(
        app, list(map(str, args)), input=None if payload is None else json.dumps(payload)
    )
    assert result.exit_code == code, (result.output, result.exception)
    return json.loads(result.stdout) if as_json else result.output


def init_search(tmp_path: Path) -> tuple[str, dict[str, str]]:
    inputs = tmp_path / "inputs"
    inputs.mkdir()
    for name, row in (("team", "FRONT"), ("rear-team", "REAR")):
        (inputs / f"{name}.yaml").write_text(
            f"""\
units:
  - {{ unitDefinitionId: UNIT_A, position: {{ column: 0, row: {row} }} }}
  - {{ unitDefinitionId: UNIT_B, position: {{ column: 1, row: REAR }} }}
memoryDefinitionIds: [MEM_A]
""",
            encoding="utf-8",
        )
    (inputs / "player-data.json").write_text(json.dumps(PLAYER_DATA), encoding="utf-8")
    config = tmp_path / "evaluation.yaml"
    config.write_text(
        """\
enemy: { unitDefinitionId: UNIT_E, position: { column: 1, row: FRONT } }
starts: [team, rear-team]
inputs: { formationsDir: inputs, playerData: inputs/player-data.json }
moves: { moveUnits: true, replaceMemories: true, replaceUnits: true }
space: { memoryPool: [MEM_A, MEM_Z], unitPool: [UNIT_A, UNIT_B, UNIT_C] }
gear: { mode: ADJUSTABLE, allowedStats: [CRITICAL_RATE, ACTION_SPEED] }
objective: { metric: EXPECTED_DAILY_BEST, bestOf: 2 }
trials: { screeningRuns: 2, finalists: 1, confirmationRuns: 2, confirmationSeed: holdout }
execution: { candidateSeed: gen, battleSeed: pilot, budget: { maxSubmittedRuns: 40 } }
output: { searchesDir: searches }
""",
        encoding="utf-8",
    )
    respx.get(URL + CATALOG_PATH).respond(
        200,
        json={
            "catalogRevision": "cat-1",
            "units": [
                {"unitDefinitionId": uid, "displayName": uid, "category": category}
                for uid, category in (
                    ("UNIT_A", "PLAYABLE"),
                    ("UNIT_B", "PLAYABLE"),
                    ("UNIT_C", "PLAYABLE"),
                    ("UNIT_E", "EXERCISE_ENEMY"),
                )
            ],
            "memories": [
                {"memoryDefinitionId": mid, "displayName": mid} for mid in ("MEM_A", "MEM_Z")
            ],
        },
    )
    start = invoke("search", "init", config)
    return start["searchDir"], {
        row["formationId"]: row["candidateId"] for row in start["initialCandidates"]
    }


NEW_A = {
    "parent": "team",
    "label": "新A",
    "note": "白奈に速度ギア",
    "operations": [
        {"kind": "setGears", "index": 1, "gears": [OWNED, SPEED]},
        {"kind": "replaceMemory", "index": 0, "memoryId": "MEM_Z"},
    ],
}


def registered(directory: str) -> dict[str, list[str]]:
    listed = invoke("search", "candidates", directory, "--limit", 100)["candidates"]
    return {row["candidateId"]: row["labels"] for row in listed}


@respx.mock
def test_start_candidates_are_labelled_with_their_formation_ids(tmp_path):
    directory, starts = init_search(tmp_path)

    assert registered(directory) == {starts["team"]: ["team"], starts["rear-team"]: ["rear-team"]}


@respx.mock
def test_a_dry_run_reports_the_candidate_and_its_resolved_gear_diff_without_registering(tmp_path):
    directory, starts = init_search(tmp_path)

    [entry] = invoke("search", "propose", directory, "-", "--dry-run", payload=NEW_A)["proposals"]

    assert entry["status"] == "DRY_RUN"
    assert entry["parentId"] == starts["team"]
    assert entry["label"] == "新A"
    assert entry["candidateId"].startswith("c-")
    assert entry["evaluated"] is False
    assert entry["completedRuns"] == 0
    assert entry["problems"] == []
    [unit] = entry["diff"]["units"]
    assert unit["index"] == 1
    # 起点のギアは手持ちデータで解決した値で出す（`null` のままにしない）。
    assert unit["before"]["gears"] == [OWNED]
    assert unit["after"]["gears"] == [OWNED, SPEED]
    assert entry["diff"]["memories"] == {"before": ["MEM_A"], "after": ["MEM_Z"]}
    assert entry["candidateId"] not in registered(directory)


@respx.mock
def test_a_formation_number_is_an_error_in_a_single_formation_search(tmp_path):
    directory, _ = init_search(tmp_path)
    operation = {"kind": "replaceMemory", "formationNumber": 1, "index": 0, "memoryId": "MEM_Z"}

    [entry] = invoke(
        "search",
        "propose",
        directory,
        "-",
        payload={"parent": "team", "operations": [operation]},
        code=1,
    )["proposals"]

    assert entry["status"] == "REJECTED"
    assert "formationNumber" in entry["problems"][0]


@respx.mock
def test_registering_saves_the_candidate_and_label_without_sending_trials(tmp_path):
    directory, _ = init_search(tmp_path)
    evaluations = respx.post(URL + EVALUATION_PATH)

    [entry] = invoke("search", "propose", directory, "-", payload=[NEW_A])["proposals"]

    assert entry["status"] == "REGISTERED"
    assert registered(directory)[entry["candidateId"]] == ["新A"]
    assert evaluations.call_count == 0
    again = invoke("search", "propose", directory, "-", payload=NEW_A | {"label": "new-a"})
    assert again["proposals"][0]["status"] == "ALREADY_REGISTERED"
    assert registered(directory)[entry["candidateId"]] == ["新A", "new-a"]
    # ラベルを親に使える。
    chained = {
        "parent": "新A",
        "operations": [{"kind": "replaceUnit", "index": 0, "unitId": "UNIT_C"}],
    }
    [child] = invoke("search", "propose", directory, "-", "--dry-run", payload=chained)["proposals"]
    assert child["parentId"] == entry["candidateId"]
    assert child["label"] is None


@respx.mock
def test_violations_are_explained_and_not_registered(tmp_path):
    directory, _ = init_search(tmp_path)
    before = registered(directory)
    requests = [
        {
            "parent": "team",
            "label": "occupied",
            "operations": [
                {"kind": "moveUnit", "index": 0, "position": {"column": 1, "row": "REAR"}}
            ],
        },
        {
            "parent": "team",
            "label": "defense",
            "operations": [
                {
                    "kind": "setGears",
                    "index": 0,
                    "gears": [{"stat": "DEFENSE", "tier": "III", "grade": "A"}],
                }
            ],
        },
        {
            "parent": "team",
            "label": "outside",
            "operations": [{"kind": "replaceMemory", "index": 0, "memoryId": "MEM_Q"}],
        },
        {"parent": "no-such", "operations": [{"kind": "swapPositions", "first": 0, "second": 1}]},
    ]

    result = invoke("search", "propose", directory, "-", payload=requests, code=1)

    problems = [entry["problems"] for entry in result["proposals"]]
    assert problems[0] == ["配置 column=1, row=REAR は埋まっている（UNIT_B）"]
    assert problems[1] == ["units[0]（UNIT_A）.gears[0]: 能力 DEFENSE は許可されていない"]
    assert problems[2] == ["memoryDefinitionIds[0]: MEM_Q は使用可能プールに無い"]
    assert problems[3] == ["起点 no-such は候補IDにもラベルにも無い"]
    assert {entry["status"] for entry in result["proposals"]} == {"REJECTED"}
    assert registered(directory) == before


@respx.mock
def test_labels_stay_unique_and_cannot_look_like_candidate_ids(tmp_path):
    directory, starts = init_search(tmp_path)

    taken = invoke("search", "propose", directory, "-", payload=NEW_A | {"label": "team"}, code=1)
    assert taken["proposals"][0]["problems"] == [
        f"ラベル team は既に候補 {starts['team']} に付いている"
    ]
    prefixed = invoke(
        "search", "propose", directory, "-", payload=NEW_A | {"label": "c-new"}, code=1
    )
    assert "c- で始めない" in prefixed["proposals"][0]["problems"][0]
    twice = invoke(
        "search",
        "propose",
        directory,
        "-",
        payload=[NEW_A, NEW_A | {"operations": NEW_A["operations"][:1]}],
        code=1,
    )
    assert twice["proposals"][0]["status"] == "REGISTERED"
    assert "新A" in twice["proposals"][1]["problems"][0]

    moved = invoke("search", "label", directory, "rear-team", "新A")
    assert moved == {
        "label": "新A",
        "candidateId": starts["rear-team"],
        "labels": ["rear-team", "新A"],
    }
    output = invoke("search", "label", directory, "team", "c-x", code=1, as_json=False)
    assert "c- で始めない" in output


@respx.mock
def test_existing_searches_get_the_label_table_and_start_labels_on_open(tmp_path):
    directory, starts = init_search(tmp_path)
    with sqlite3.connect(Path(directory) / "search.sqlite3") as db:
        db.execute("DROP TABLE round_decisions")
        db.execute("DROP TABLE instructions")
        db.execute("DROP TABLE labels")
        db.execute("ALTER TABLE round_requests DROP COLUMN opponent_id")
        db.execute("ALTER TABLE round_requests DROP COLUMN side")
        db.execute("PRAGMA user_version = 2")

    assert registered(directory) == {starts["team"]: ["team"], starts["rear-team"]: ["rear-team"]}


@respx.mock
def test_round_compare_and_inspect_accept_labels(tmp_path):
    directory, starts = init_search(tmp_path)
    [entry] = invoke("search", "propose", directory, "-", payload=NEW_A)["proposals"]
    server = FakeEvaluationServer()
    respx.post(URL + EVALUATION_PATH).mock(
        side_effect=lambda request: httpx.Response(
            200, content=server.post_json(EVALUATION_PATH, json.loads(request.content)).body
        )
    )

    done = invoke(
        "search", "round", directory, "-", payload={"id": "pilot", "candidateIds": ["team", "新A"]}
    )

    assert [row["candidateId"] for row in done["rounds"][0]["requests"]] == [
        starts["team"],
        entry["candidateId"],
    ]
    report = invoke("compare", directory, "--baseline", "team", "--candidate", "新A", "--json")
    assert report["baselineId"] == starts["team"]
    assert [row["candidateId"] for row in report["comparisons"]] == [entry["candidateId"]]
    assert report["comparisons"][0]["pairedRuns"] == 2
    missing = invoke(
        "inspect", directory, "--candidate", "新A", "--run-index", 9, code=1, as_json=False
    )
    assert f"完了した試行が見つからない: {entry['candidateId']}" in missing
    unknown = invoke("compare", directory, "--baseline", "nobody", code=1, as_json=False)
    assert "nobody" in unknown
    [proposal] = invoke("search", "propose", directory, "-", "--dry-run", payload=NEW_A)[
        "proposals"
    ]
    assert proposal["evaluated"] is True
    assert proposal["completedRuns"] == 2


@respx.mock
def test_formation_ids_that_cannot_be_labels_are_rejected_when_the_search_is_created(tmp_path):
    config = tmp_path / "evaluation.yaml"
    config.write_text(
        """\
enemy: { unitDefinitionId: UNIT_E, position: { column: 1, row: FRONT } }
starts: [c-team]
objective: { metric: EXPECTED_DAILY_BEST }
trials: { screeningRuns: 2, finalists: 1, confirmationRuns: 2, confirmationSeed: holdout }
execution: { candidateSeed: gen, battleSeed: pilot, budget: { maxSubmittedRuns: 40 } }
output: { searchesDir: searches }
""",
        encoding="utf-8",
    )

    output = invoke("search", "init", config, code=1, as_json=False)

    assert "c-team" in output and "c- で始めない" in output


@respx.mock
def test_a_start_label_that_could_not_be_attached_is_reported(tmp_path):
    directory, starts = init_search(tmp_path)
    with sqlite3.connect(Path(directory) / "search.sqlite3") as db:
        db.execute("DELETE FROM labels WHERE label = 'rear-team'")
        db.execute(
            "INSERT INTO labels VALUES ('rear-team', ?, '2026-12-21T00:00:00.000+00:00')",
            (starts["team"],),
        )

    status = invoke("search", "status", directory)
    assert (
        f"起点 rear-team（{starts['rear-team']}）にラベル rear-team を付けられない: "
        f"ラベル rear-team は既に候補 {starts['team']} に付いている"
    ) in status["warnings"]


@respx.mock
def test_a_formation_id_unusable_as_a_label_explains_why_it_is_not_found(tmp_path):
    directory, starts = init_search(tmp_path)
    db_path = Path(directory) / "search.sqlite3"
    with sqlite3.connect(db_path) as db:
        db.execute(
            "UPDATE search SET problem_json = json_set(problem_json,"
            " '$.method.settings.starts[1]', 'c-rear')"
        )

    status = invoke("search", "status", directory)
    assert any(
        warning.startswith(f"起点 c-rear（{starts['rear-team']}）にラベル c-rear を付けられない")
        for warning in status["warnings"]
    )
    output = invoke("compare", directory, "--baseline", "c-rear", code=1, as_json=False)
    assert "起点 c-rear" in output and "c- で始めない" in output


# -- ラウンドの試行番号のそろえ方 ---------------------------------------------------------


def serve(server):
    respx.post(URL + EVALUATION_PATH).mock(
        side_effect=lambda request: httpx.Response(
            200, content=server.post_json(EVALUATION_PATH, json.loads(request.content)).body
        )
    )


def sent_indices(request):
    return [case["runIndices"] for case in request["cases"]]


@respx.mock
def test_runs_align_every_candidate_to_the_same_run_indices_and_reuse_finished_ones(tmp_path):
    directory, starts = init_search(tmp_path)
    [entry] = invoke("search", "propose", directory, "-", payload=NEW_A)["proposals"]
    server = FakeEvaluationServer()
    serve(server)
    invoke("search", "round", directory, "-", payload={"id": "pilot", "candidateIds": ["team"]})
    assert sent_indices(server.requests[-1]) == [[0, 1]]

    # 基準は試行0–1が評価済み。runs: 4 は「試行0–3をそろえる」で、基準には2–3だけを送る。
    done = invoke(
        "search",
        "round",
        directory,
        "-",
        payload={"id": "wide", "candidateIds": ["team", "新A"], "runs": 4},
    )

    assert sent_indices(server.requests[-1]) == [[2, 3], [0, 1, 2, 3]]
    assert done["execution"]["candidates"] == [
        {
            "candidateId": starts["team"],
            "reusedRuns": 2,
            "reusedRunIndices": [0, 1],
            "plannedRuns": 2,
            "plannedRunIndices": [2, 3],
            "sentRuns": 2,
            "completedRuns": 2,
        },
        {
            "candidateId": entry["candidateId"],
            "reusedRuns": 0,
            "reusedRunIndices": [],
            "plannedRuns": 4,
            "plannedRunIndices": [0, 1, 2, 3],
            "sentRuns": 4,
            "completedRuns": 4,
        },
    ]
    assert (done["execution"]["plannedRuns"], done["execution"]["sentRuns"]) == (6, 6)
    # 再利用した2試行は予算に数えない。
    assert done["budget"]["submitted"] == 2 + 6
    report = invoke("compare", directory, "--baseline", "team", "--json")
    assert report["comparisons"][0]["pairedRuns"] == 4


@respx.mock
def test_run_indices_that_include_finished_runs_send_only_the_rest(tmp_path):
    directory, _starts = init_search(tmp_path)
    server = FakeEvaluationServer()
    serve(server)
    invoke("search", "round", directory, "-", payload={"id": "pilot", "candidateIds": ["team"]})

    done = invoke(
        "search",
        "round",
        directory,
        "-",
        payload={"id": "more", "candidateIds": ["team"], "runIndices": [1, 5]},
    )

    assert done["execution"]["stopReason"] == "STEP_LIMIT_REACHED"
    assert sent_indices(server.requests[-1]) == [[5]]


@respx.mock
def test_a_round_whose_runs_are_all_finished_sends_nothing_and_succeeds(tmp_path):
    directory, _starts = init_search(tmp_path)
    server = FakeEvaluationServer()
    serve(server)
    invoke("search", "round", directory, "-", payload={"id": "pilot", "candidateIds": ["team"]})

    done = invoke(
        "search", "round", directory, "-", payload={"id": "again", "candidateIds": ["team"]}
    )

    assert done["execution"]["stopReason"] == "ALREADY_COMPLETE"
    assert done["execution"]["candidates"][0]["plannedRuns"] == 0
    assert done["execution"]["candidates"][0]["sentRuns"] == 0
    assert len(server.requests) == 1
    assert len(done["rounds"]) == 1


@respx.mock
def test_a_round_dry_run_shows_reused_and_sent_runs_without_sending(tmp_path):
    directory, starts = init_search(tmp_path)
    server = FakeEvaluationServer()
    serve(server)
    invoke("search", "round", directory, "-", payload={"id": "pilot", "candidateIds": ["team"]})
    command = {"id": "wide", "candidateIds": ["team"], "proposals": [], "runs": 3}

    plan = invoke("search", "round", directory, "-", "--dry-run", payload=command)

    assert plan["dryRun"] is True
    assert plan["execution"]["stopReason"] == "DRY_RUN"
    assert plan["execution"]["plannedRuns"] == 1
    assert "sentRuns" not in plan["execution"]
    assert plan["execution"]["candidates"] == [
        {
            "candidateId": starts["team"],
            "reusedRuns": 2,
            "reusedRunIndices": [0, 1],
            "plannedRuns": 1,
            "plannedRunIndices": [2],
        }
    ]
    assert len(server.requests) == 1
    assert len(plan["rounds"]) == 1
    # dry-run は指示IDを使わないので、同じ指示をそのまま実行できる。
    done = invoke("search", "round", directory, "-", payload=command)
    assert sent_indices(server.requests[-1]) == [[2]]
    assert done["execution"]["roundId"] == "wide"


@respx.mock
def test_a_new_round_overlapping_an_open_round_stops_and_points_to_resume(tmp_path):
    directory, _starts = init_search(tmp_path)
    server = FakeEvaluationServer(complete_limit=1)
    serve(server)
    invoke(
        "search",
        "round",
        directory,
        "-",
        "--max-requests",
        1,
        payload={"id": "pilot", "candidateIds": ["team"]},
        code=2,
    )
    requests = len(server.requests)

    for extra in ([], ["--dry-run"]):
        stopped = invoke(
            "search",
            "round",
            directory,
            "-",
            *extra,
            payload={"id": "next", "candidateIds": ["team"]},
            code=1,
        )
        assert stopped["execution"]["stopReason"] == "INVALID_REQUEST"
        assert "resume" in stopped["execution"]["detail"]
    assert len(server.requests) == requests


@respx.mock
def test_sent_runs_report_what_was_actually_sent_not_what_was_planned(tmp_path):
    directory, starts = init_search(tmp_path)
    [entry] = invoke("search", "propose", directory, "-", payload=NEW_A)["proposals"]
    server = FakeEvaluationServer(complete_limit=1)
    serve(server)
    command = {"id": "pilot", "candidateIds": ["team", "新A"], "runs": 3}

    # 送信1回（各要求の最大2試行）で止まる → 予定は6試行、実際に送ったのは最初の要求分だけ。
    paused = invoke(
        "search",
        "round",
        directory,
        "-",
        "--max-requests",
        1,
        "--max-runs-per-request",
        2,
        payload=command,
        code=2,
    )

    rows = {row["candidateId"]: row for row in paused["execution"]["candidates"]}
    assert rows[starts["team"]]["plannedRuns"] == 3
    sent = sum(len(case["runIndices"]) for request in server.requests for case in request["cases"])
    assert sent == 2
    assert sum(row["sentRuns"] for row in rows.values()) == paused["execution"]["sentRuns"] == 2
    assert rows[entry["candidateId"]]["sentRuns"] == 0
    assert sum(row["completedRuns"] for row in rows.values()) == 1
    assert paused["execution"]["plannedRuns"] == 6


@respx.mock
def test_sent_runs_are_zero_when_the_budget_stops_the_round_before_sending(tmp_path):
    directory, _starts = init_search(tmp_path)
    server = FakeEvaluationServer()
    serve(server)

    stopped = invoke(
        "search",
        "round",
        directory,
        "-",
        payload={"id": "huge", "candidateIds": ["team"], "runs": 100},
        code=1,
    )

    assert stopped["execution"]["stopReason"] == "BUDGET_EXHAUSTED"
    [row] = stopped["execution"]["candidates"]
    assert (row["plannedRuns"], row["sentRuns"]) == (100, 0)
    assert stopped["execution"]["sentRuns"] == 0
    assert server.requests == []
