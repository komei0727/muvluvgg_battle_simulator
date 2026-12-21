"""探索設定の trainingOverrides で、記録の無いユニットの育成を補い、出どころを残す。"""

import json
import sqlite3
from pathlib import Path

import respx
from typer.testing import CliRunner

from exercise_lab.cli import app
from mlgg_lab_common.inputs.catalog import CATALOG_PATH

URL = "http://localhost:3000"
SPEED = {"stat": "ACTION_SPEED", "tier": "III", "grade": "A"}
OWNED = {"stat": "CRITICAL_RATE", "tier": "II", "grade": "S"}
PLAYER_DATA = {
    "schemaVersion": 1,
    "academyLevels": {"unitTypes": {}, "attributes": {"CUTE": 40}},
    "levelLink": {"enabled": True, "level": 368},
    "units": {"UNIT_B": {"level": 260, "linkExcluded": True, "gears": [OWNED, None]}},
}


def invoke(*args, code=0):
    result = CliRunner().invoke(app, list(map(str, args)))
    assert result.exit_code == code, (result.output, result.exception)
    return result


def init_search(tmp_path: Path, overrides: str, *, player_data: bool = True, code: int = 0):
    inputs = tmp_path / "inputs"
    inputs.mkdir(parents=True)
    (inputs / "team.yaml").write_text(
        """\
units:
  - { unitDefinitionId: UNIT_A, position: { column: 0, row: FRONT } }
  - { unitDefinitionId: UNIT_B, position: { column: 1, row: REAR } }
memoryDefinitionIds: [MEM_A]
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
space: {{ unitPool: [UNIT_A, UNIT_B, UNIT_C], memoryPool: [MEM_A] }}
objective: {{ metric: MEAN_SCORE }}
trials: {{ screeningRuns: 2, finalists: 1, confirmationRuns: 2, confirmationSeed: holdout }}
execution: {{ candidateSeed: gen, battleSeed: pilot, budget: {{ maxSubmittedRuns: 40 }} }}
output: {{ searchesDir: searches }}
{overrides}""",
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
            "memories": [{"memoryDefinitionId": "MEM_A", "displayName": "MEM_A"}],
        },
    )
    return invoke("search", "init", config, code=code)


def saved_problem(result) -> dict:
    directory = json.loads(result.stdout)["searchDir"]
    with sqlite3.connect(Path(directory) / "search.sqlite3") as db:
        (raw,) = db.execute("SELECT problem_json FROM search").fetchone()
    return json.loads(raw)


@respx.mock
def test_overrides_fill_an_unrecorded_unit_and_override_a_recorded_one(tmp_path):
    result = init_search(
        tmp_path,
        f"""trainingOverrides:
  UNIT_A: {{ gears: [{json.dumps(SPEED)}] }}
  UNIT_B: {{ level: 300 }}
""",
    )

    problem = saved_problem(result)
    units = problem["training"]["units"]
    # 書いた項目だけを上書きし、残りは手持ちデータ（リンク・記録）のまま。
    assert units["UNIT_A"] == {"level": 368, "rank": 5, "gears": [SPEED]}
    assert units["UNIT_B"] == {"level": 300, "rank": 5, "gears": [OWNED]}
    # 書かなかったユニットは従来どおり。
    assert units["UNIT_C"] == {"level": 368, "rank": 5}
    # search show が出どころを区別できるよう、設定の上書きを探索問題に残す。
    assert problem["method"]["settings"]["trainingOverrides"] == {
        "UNIT_A": {"gears": [SPEED]},
        "UNIT_B": {"level": 300},
    }
    warnings = json.loads(result.stdout)["warnings"]
    assert any("UNIT_A" in w and "設定（trainingOverrides）で補った" in w for w in warnings)
    assert not any(w.startswith("UNIT_A は手持ちデータに無い（") for w in warnings)
    assert any("UNIT_B" in w and "上書きした" in w for w in warnings)
    assert any(w.startswith("UNIT_C は手持ちデータに無い（") for w in warnings)


@respx.mock
def test_overrides_work_without_player_data(tmp_path):
    result = init_search(
        tmp_path,
        f"trainingOverrides: {{ UNIT_A: {{ level: 300, gears: [{json.dumps(SPEED)}] }} }}\n",
        player_data=False,
    )

    training = saved_problem(result)["training"]
    assert training["units"] == {"UNIT_A": {"level": 300, "gears": [SPEED]}}
    assert training["academyLevels"] == {"unitTypes": {}, "attributes": {}}


@respx.mock
def test_invalid_overrides_stop_search_init(tmp_path):
    cases = {
        "outside": ("trainingOverrides: { UNIT_Z: { level: 300 } }\n", "UNIT_Z"),
        "rank": ("trainingOverrides: { UNIT_A: { rank: 6 } }\n", "rank"),
        "level": ("trainingOverrides: { UNIT_A: { level: 0 } }\n", "level"),
        "empty": ("trainingOverrides: { UNIT_A: {} }\n", "1項目以上"),
        "stat": (
            f"trainingOverrides: {{ UNIT_A: {{ gears: {json.dumps([SPEED] * 4)} }} }}\n",
            "同じ能力のギアは 3 個まで",
        ),
    }
    for name, (overrides, message) in cases.items():
        result = init_search(tmp_path / name, overrides, code=1)
        assert message in result.output, (name, result.output)
        assert not (tmp_path / name / "searches").exists() or not any(
            (tmp_path / name / "searches").iterdir()
        )
