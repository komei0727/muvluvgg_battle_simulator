"""手持ち全体のギア在庫: 設定の既定・二重使用の違反・移動元の表示。"""

import json
import sqlite3
from pathlib import Path

import httpx
import respx
from typer.testing import CliRunner

from exercise_lab.cli import app
from mlgg_lab_common.api.preview import EVALUATION_ENVIRONMENT_PATH, EXERCISE_PREVIEW_PATH
from mlgg_lab_common.inputs.catalog import CATALOG_PATH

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


def drop_ledger(directory: str) -> None:
    """台帳の機能より前に作った探索と同じ保存内容にする。"""
    problem = saved_problem(directory)
    del problem["gearLedger"]
    del problem["gear"]["inventory"]
    with database(directory) as db:
        db.execute("UPDATE search SET problem_json = ?", (json.dumps(problem),))


def gears(index, *items):
    return {"kind": "setGears", "index": index, "gears": list(items)}


def proposal(*operations, label="案"):
    return {"parent": "team", "label": label, "operations": list(operations)}


def propose(directory, *requests, code=0):
    result = invoke("search", "propose", directory, "-", payload=list(requests), code=code)
    return json.loads(result.stdout)["proposals"]


def move(source, destination, gear=SPEED, *, inside=False, count=1, index=0):
    return {
        "gear": gear,
        "count": count,
        "fromUnitDefinitionId": source,
        "fromInFormation": inside,
        "toUnitDefinitionId": destination,
        "toUnitIndex": index,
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


@respx.mock
def test_a_search_with_player_data_records_the_whole_stock_and_judges_it_by_default(tmp_path):
    problem = saved_problem(init_search(tmp_path))

    assert problem["gear"]["inventory"] == "OWNED"
    assert problem["gearLedger"] == [
        {**SPEED, "owners": {"UNIT_C": 1, "UNIT_OUT": 1}},
        {**ATTACK, "owners": {"UNIT_B": 1}},
    ]


@respx.mock
def test_the_stock_is_fixed_when_the_search_is_created(tmp_path):
    directory = init_search(tmp_path)
    (tmp_path / "inputs" / "player-data.json").unlink()

    [entry] = propose(directory, proposal(gears(0, SPEED, SPEED)))

    assert entry["status"] == "REGISTERED"


@respx.mock
def test_a_search_without_player_data_is_unlimited_and_refuses_owned(tmp_path):
    problem = saved_problem(init_search(tmp_path / "default", player_data=False))
    assert problem["gear"]["inventory"] == "UNLIMITED"
    assert "gearLedger" not in problem

    output = init_search(
        tmp_path / "owned", gear="mode: ADJUSTABLE, inventory: OWNED", player_data=False, code=1
    )
    assert "gear.inventory: OWNED" in output and "inputs.playerData" in output


@respx.mock
def test_gears_from_units_outside_the_formation_can_be_registered_with_their_sources(tmp_path):
    directory = init_search(tmp_path)

    [entry] = propose(directory, proposal(gears(0, ATTACK, SPEED, SPEED), gears(1)))

    assert entry["status"] == "REGISTERED"
    assert entry["diff"]["gearMoves"] == [
        move("UNIT_B", "UNIT_A", ATTACK, inside=True),
        move("UNIT_C", "UNIT_A"),
        move("UNIT_OUT", "UNIT_A"),
    ]


@respx.mock
def test_moves_are_counted_from_the_recorded_owners_even_for_an_adjusted_parent(tmp_path):
    directory = init_search(tmp_path)
    first = proposal(gears(0, SPEED), label="親")
    second = proposal(gears(0, SPEED, ATTACK), gears(1), label="子") | {"parent": "親"}

    [_, child] = propose(directory, first, second)

    # 親で移した速度ギアも、実機ではまだ記録の持ち主が付けている。
    assert child["diff"]["gearMoves"] == [
        move("UNIT_C", "UNIT_A"),
        move("UNIT_B", "UNIT_A", ATTACK, inside=True),
    ]


@respx.mock
def test_bringing_in_the_original_owner_is_rejected_with_the_reason_everywhere(tmp_path):
    directory = init_search(tmp_path)
    evaluations = respx.post(URL + EVALUATION_PATH)
    replace = {"kind": "replaceUnit", "index": 1, "unitId": "UNIT_C"}
    propose(directory, proposal(gears(0, SPEED, SPEED), label="親"))
    reason = (
        "手持ちのギアが足りない（ACTION_SPEED・III・A: 必要 3 個 > 手持ち 2 個。"
        "使うユニット: UNIT_A 2個、UNIT_C 1個）"
    )

    [entry] = propose(directory, proposal(replace, label="子") | {"parent": "親"}, code=1)
    assert entry["status"] == "REJECTED"
    assert entry["problems"] == [reason]
    assert entry["diff"]["gearMoves"] == [
        move("UNIT_OUT", "UNIT_A"),
        move(None, "UNIT_A"),
    ]

    listed = json.loads(
        invoke("search", "candidates", directory, "--parent", "親", "--kind", "unit").stdout
    )
    assert reason in [row["reason"] for row in listed["rejected"]["reasons"]]

    round_ = {"id": "r1", "proposals": [{"parentId": "親", "operations": [replace]}]}
    CliRunner().invoke(app, ["search", "round", directory, "-"], input=json.dumps(round_))
    status = json.loads(invoke("search", "status", directory).stdout)
    assert [row["problems"] for row in status["rejectedProposals"]] == [[reason]]
    assert evaluations.call_count == 0


@respx.mock
def test_unlimited_accepts_gears_nobody_owns_and_marks_them_in_the_moves(tmp_path):
    directory = init_search(tmp_path, gear="mode: ADJUSTABLE, inventory: UNLIMITED")

    [entry] = propose(directory, proposal(gears(0, SPEED, SPEED, SPEED)))

    assert entry["status"] == "REGISTERED"
    assert entry["diff"]["gearMoves"][-1] == move(None, "UNIT_A")


@respx.mock
def test_show_lists_the_gear_moves_with_display_names(tmp_path):
    directory = init_search(tmp_path)
    propose(directory, proposal(gears(0, ATTACK, SPEED, SPEED), gears(1)))
    mock_preview()

    assert shown(directory)["gearMoves"] == [
        move("UNIT_B", "UNIT_A", ATTACK, inside=True)
        | {"fromDisplayName": "ビー", "toDisplayName": "アー"},
        move("UNIT_C", "UNIT_A") | {"fromDisplayName": "シー", "toDisplayName": "アー"},
        move("UNIT_OUT", "UNIT_A") | {"fromDisplayName": "ソト", "toDisplayName": "アー"},
    ]
    table = invoke("search", "show", directory, "案").output
    assert "ギアの移動" in table
    assert "ソト（編成外）" in table
    assert "ギアの移動" not in invoke("search", "show", directory, "team").output


@respx.mock
def test_the_same_unit_in_two_slots_shows_which_slot_gets_the_gear(tmp_path):
    directory = init_search(tmp_path, space=", allowDuplicateUnits: true")
    twice = {"kind": "replaceUnit", "index": 1, "unitId": "UNIT_A"}

    [entry] = propose(directory, proposal(twice, gears(1, SPEED)))
    mock_preview()

    assert entry["diff"]["gearMoves"] == [move("UNIT_C", "UNIT_A", index=1)]
    assert shown(directory)["gearMoves"][0]["toUnitIndex"] == 1
    # 表では「ユニット」の表と同じ書き方の配置で枠を示す（枠1は後列の列1）。
    assert "後1 アー" in invoke("search", "show", directory, "案").output


@respx.mock
def test_searches_saved_before_the_ledger_keep_working_without_the_stock_check(tmp_path):
    directory = init_search(tmp_path)
    drop_ledger(directory)
    mock_preview()

    [entry] = propose(directory, proposal(gears(0, SPEED, SPEED, SPEED)))

    assert entry["status"] == "REGISTERED"
    assert entry["diff"]["gearMoves"] is None
    assert shown(directory)["gearMoves"] is None
    assert "ギアの移動" not in invoke("search", "show", directory, "案").output
    assert json.loads(invoke("search", "status", directory).stdout)["candidateCount"] == 2
