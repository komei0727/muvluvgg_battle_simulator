"""手持ちの数はギアの使い方を縛らない: 判定・手持ちからの変更の表示・台帳を持つ保存済みの探索。"""

import json
import sqlite3
from pathlib import Path

import httpx
import pytest
import respx
from typer.testing import CliRunner

from exercise_lab.cli import app
from mlgg_lab_common.api.preview import EVALUATION_ENVIRONMENT_PATH, EXERCISE_PREVIEW_PATH
from mlgg_lab_common.inputs.catalog import CATALOG_PATH
from mlgg_lab_common.testing import FakeEvaluationServer

URL = "http://localhost:3000"
EVALUATION_PATH = "/api/v1/tactical-exercise-evaluations"
SPEED = {"stat": "ACTION_SPEED", "tier": "III", "grade": "A"}
ATTACK = {"stat": "ATTACK", "tier": "III", "grade": "S"}
UNITS = {"UNIT_A": "アー", "UNIT_B": "ビー", "UNIT_C": "シー", "UNIT_OUT": "ソト"}
# UNIT_OUT は使用可能プールに入れない。
PLAYER_DATA = {
    "schemaVersion": 1,
    "academyLevels": {"unitTypes": {}, "attributes": {}},
    "units": {
        "UNIT_OUT": {"level": 200, "gears": [SPEED]},
        "UNIT_C": {"level": 200, "gears": [SPEED, None]},
        "UNIT_B": {"level": 200, "gears": [ATTACK]},
    },
}


def invoke(*args, payload=None, code=0):
    result = CliRunner().invoke(
        app,
        list(map(str, args)),
        input=None if payload is None else json.dumps(payload),
        env={"COLUMNS": "200"},
    )
    assert result.exit_code == code, (result.output, result.exception)
    return result


def init_search(
    tmp_path: Path,
    *,
    gear: str = "mode: ADJUSTABLE",
    space: str = "",
    player_data: bool = True,
    code: int = 0,
):
    inputs = tmp_path / "inputs"
    inputs.mkdir(parents=True)
    (inputs / "team.yaml").write_text(
        """\
units:
  - { unitDefinitionId: UNIT_A, position: { column: 0, row: FRONT } }
  - { unitDefinitionId: UNIT_B, position: { column: 1, row: REAR } }
""",
        encoding="utf-8",
    )
    (inputs / "player-data.json").write_text(json.dumps(PLAYER_DATA), encoding="utf-8")
    player = ", playerData: inputs/player-data.json" if player_data else ""
    config = tmp_path / "evaluation.yaml"
    config.write_text(
        f"""\
enemy: {{ unitDefinitionId: UNIT_E, position: {{ column: 1, row: FRONT }} }}
starts: [team]
inputs: {{ formationsDir: inputs{player} }}
moves: {{ replaceUnits: true }}
space: {{ unitPool: [UNIT_A, UNIT_B, UNIT_C]{space} }}
gear: {{ {gear} }}
trainingOverrides: {{ UNIT_A: {{ level: 300 }} }}
objective: {{ metric: MEAN_SCORE }}
trials: {{ screeningRuns: 2, finalists: 1, confirmationRuns: 2, confirmationSeed: holdout }}
execution: {{ candidateSeed: gen, battleSeed: pilot, budget: {{ maxSubmittedRuns: 40 }} }}
output: {{ searchesDir: searches }}
""",
        encoding="utf-8",
    )
    respx.get(URL + CATALOG_PATH).respond(
        200,
        json={
            "catalogRevision": "cat-1",
            "units": [
                {"unitDefinitionId": uid, "displayName": name, "category": "PLAYABLE"}
                for uid, name in UNITS.items()
            ]
            + [{"unitDefinitionId": "UNIT_E", "displayName": "敵", "category": "EXERCISE_ENEMY"}],
            "memories": [],
        },
    )
    result = invoke("search", "init", config, code=code)
    return json.loads(result.stdout)["searchDir"] if code == 0 else result.output


def database(directory: str):
    return sqlite3.connect(Path(directory) / "search.sqlite3")


def saved_problem(directory: str) -> dict:
    with database(directory) as db:
        (raw,) = db.execute("SELECT problem_json FROM search").fetchone()
    return json.loads(raw)


def add_ledger(directory: str) -> dict:
    """在庫を判定していた版で作った探索と同じ保存内容にする。"""
    problem = saved_problem(directory)
    problem["gear"]["inventory"] = "OWNED"
    problem["gearLedger"] = [
        {**SPEED, "owners": {"UNIT_C": 1, "UNIT_OUT": 1}},
        {**ATTACK, "owners": {"UNIT_B": 1}},
    ]
    with database(directory) as db:
        db.execute("UPDATE search SET problem_json = ?", (json.dumps(problem),))
    return problem


def gears(index, *items):
    return {"kind": "setGears", "index": index, "gears": list(items)}


def proposal(*operations, label="案"):
    return {"parent": "team", "label": label, "operations": list(operations)}


def propose(directory, *requests, code=0):
    result = invoke("search", "propose", directory, "-", payload=list(requests), code=code)
    return json.loads(result.stdout)["proposals"]


def changed(unit_id, index=0, *, removed=(), added=()):
    return {
        "index": index,
        "unitDefinitionId": unit_id,
        "removed": list(removed),
        "added": list(added),
    }


def mock_preview():
    def respond(request):
        units = json.loads(request.content)["allyFormation"]["units"]
        return httpx.Response(
            200,
            json={
                "schemaVersion": 1,
                "catalogRevision": "cat-1",
                "turnNumber": 1,
                "units": [
                    {
                        "battleUnitId": f"ally:{index}",
                        "unitDefinitionId": unit["unitDefinitionId"],
                        "side": "ALLY",
                        "formationPosition": unit["position"],
                        "hp": {"current": 100, "maximum": 100},
                        "combatStats": {"attack": 10, "defense": 5, "actionSpeed": 1000 - index},
                        "effects": [],
                    }
                    for index, unit in enumerate(units, start=1)
                ],
                "actionQueue": [],
                "targetResolutions": [],
            },
        )

    respx.get(URL + EVALUATION_ENVIRONMENT_PATH).respond(
        200,
        json={
            "catalogRevision": "cat-1",
            "engineRevision": "engine-1",
            "seedDerivationVersion": "v1",
        },
    )
    respx.post(URL + EXERCISE_PREVIEW_PATH).mock(side_effect=respond)


def shown(directory, label="案"):
    [entry] = json.loads(invoke("search", "show", directory, label, "--format", "json").stdout)[
        "candidates"
    ]
    return entry


def mock_evaluations(**options):
    server = FakeEvaluationServer(**options)

    def evaluate(request):
        body = server.post_json(EVALUATION_PATH, json.loads(request.content)).body
        return httpx.Response(200, content=body)

    respx.post(URL + EVALUATION_PATH).mock(side_effect=evaluate)
    return server


# -- 判定 ------------------------------------------------------------------------


@respx.mock
def test_a_candidate_with_more_gears_than_owned_is_registered_and_evaluated(tmp_path):
    directory = init_search(tmp_path)
    server = mock_evaluations()

    # 手持ちの速度ギアは2個。
    [entry] = propose(directory, proposal(gears(0, *[SPEED] * 3)))
    round_ = {"id": "r1", "candidateIds": ["案"]}
    result = json.loads(invoke("search", "round", directory, "-", payload=round_).stdout)

    assert (entry["status"], entry["problems"]) == ("REGISTERED", [])
    assert result["budget"]["submitted"] == 2
    [case] = server.requests[-1]["cases"]
    sent = case["allyFormation"]["units"][0]["enhancement"]["gears"]
    assert sent == [SPEED] * 3


@respx.mock
def test_the_recorded_owner_and_another_unit_may_wear_the_same_gear(tmp_path):
    directory = init_search(tmp_path, space=", allowDuplicateUnits: true")
    owner = {"kind": "replaceUnit", "index": 1, "unitId": "UNIT_C"}
    twice = {"kind": "replaceUnit", "index": 0, "unitId": "UNIT_B"}

    entries = propose(
        directory,
        proposal(gears(0, SPEED), owner, label="持ち主"),
        proposal(twice, label="2枠"),
    )

    assert [entry["status"] for entry in entries] == ["REGISTERED"] * 2
    listed = json.loads(
        invoke("search", "candidates", directory, "--parent", "team", "--kind", "unit").stdout
    )
    assert listed["rejected"] == {"count": 0, "reasons": []}


@respx.mock
def test_the_limits_of_one_unit_are_still_judged(tmp_path):
    directory = init_search(tmp_path)
    others = [
        {"stat": stat, "tier": "III", "grade": "A"}
        for stat in ("ATTACK", "DEFENSE", "CRITICAL_RATE")
        for _ in range(3)
    ]

    same, many = propose(
        directory,
        proposal(gears(0, *[SPEED] * 4), label="同じ能力4個"),
        proposal(gears(0, SPEED, *others), label="合計10個"),
        code=1,
    )

    assert (same["status"], many["status"]) == ("REJECTED", "REJECTED")
    assert any("4 個が上限 3 を超える" in problem for problem in same["problems"])
    assert any("9" in problem for problem in many["problems"])


# -- 設定 ------------------------------------------------------------------------


@respx.mock
@pytest.mark.parametrize("value", ["OWNED", "UNLIMITED", "null"])
def test_the_removed_inventory_setting_is_an_explained_input_error(tmp_path, value):
    output = init_search(tmp_path, gear=f"mode: ADJUSTABLE, inventory: {value}", code=1)

    message = "".join(output.split())
    assert "gear.inventory" in message
    assert "ギアに在庫は無い" in message and "この行を消す" in message
    assert not (tmp_path / "searches").exists()


@respx.mock
def test_a_new_search_saves_neither_the_setting_nor_the_ledger(tmp_path):
    problem = saved_problem(init_search(tmp_path))

    assert "inventory" not in problem["gear"]
    assert "gearLedger" not in problem


# -- 手持ちデータから変えるギア ---------------------------------------------------------


@respx.mock
def test_propose_lists_the_changes_from_the_record_and_not_from_the_parent(tmp_path):
    directory = init_search(tmp_path)
    first = proposal(gears(0, SPEED), label="親")
    second = proposal(gears(0, SPEED, ATTACK), gears(1), label="子") | {"parent": "親"}

    [_, child] = propose(directory, first, second)

    assert child["diff"]["gearsFromRecord"] == [
        changed("UNIT_A", 0, added=[SPEED, ATTACK]),
        changed("UNIT_B", 1, removed=[ATTACK]),
    ]
    assert "gearMoves" not in child["diff"]


@respx.mock
def test_show_lists_the_gears_to_take_off_and_put_on(tmp_path):
    directory = init_search(tmp_path)
    propose(directory, proposal(gears(0, SPEED), gears(1, SPEED, SPEED)))
    mock_preview()

    assert shown(directory)["gearsFromRecord"] == [
        changed("UNIT_A", 0, added=[SPEED]) | {"displayName": "アー"},
        changed("UNIT_B", 1, removed=[ATTACK], added=[SPEED, SPEED]) | {"displayName": "ビー"},
    ]
    table = invoke("search", "show", directory, "案").output
    assert "手持ちデータから変えるギア" in table and "移動" not in table
    # 同じユニットを2枠に置けるので、「ユニット」の表と同じ書き方の配置で枠を示す。
    assert "後1 ビー" in table
    assert "手持ちデータから変えるギア" not in invoke("search", "show", directory, "team").output


# -- 台帳を持つ保存済みの探索 -----------------------------------------------------------


@respx.mock
def test_a_saved_search_with_a_ledger_is_resumed_without_the_stock_check(tmp_path):
    directory = init_search(tmp_path)
    mock_preview()
    server = mock_evaluations(complete_limit=1)
    [before] = propose(directory, proposal(gears(0, SPEED), label="前"))
    saved = add_ledger(directory)
    start = {"id": "r1", "candidateIds": ["team", "前"]}
    paused = invoke("search", "round", directory, "-", "--max-requests", 1, payload=start, code=2)
    assert json.loads(paused.stdout)["openRound"] is not None
    server.complete_limit = None

    resumed = json.loads(invoke("search", "resume", directory).stdout)
    [beyond] = propose(directory, proposal(gears(0, *[SPEED] * 3), label="後"))
    invoke("search", "round", directory, "-", payload={"id": "r2", "candidateIds": ["後"]})

    assert resumed["openRound"] is None
    assert beyond["status"] == "REGISTERED"
    listed = json.loads(invoke("search", "candidates", directory).stdout)["candidates"]
    assert before["candidateId"] in [row["candidateId"] for row in listed]
    assert shown(directory, "後")["gearsFromRecord"][0]["added"] == [SPEED] * 3
    # 保存した探索問題は書き換えない。
    assert saved_problem(directory) == saved
