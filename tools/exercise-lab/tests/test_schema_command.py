"""`exercise-lab schema` の出力。共通Schemaに加えて、演習の編成定義と探索設定のSchemaを書き出す。

出力先・共通Schemaの中身・失敗の伝え方は共通部（`common/tests/test_schema_command.py`）で固定する。
ここは演習が渡すSchemaの一覧と中身だけを見る。"""

import json

import httpx
import respx
from jsonschema import Draft202012Validator
from typer.testing import CliRunner

from exercise_lab.cli import app
from mlgg_lab_common.inputs.catalog import CATALOG_PATH
from mlgg_lab_common.inputs.schema import FORMATION_LIBRARY_SCHEMA

BASE_URL = "http://localhost:3000"

CATALOG_BODY = {
    "schemaVersion": 1,
    "catalogRevision": "2026-08-16.3",
    "units": [
        {
            "unitDefinitionId": "UNIT_A",
            "displayName": "【あ】アー",
            "characterName": "アー",
            "category": "PLAYABLE",
            "role": "PHYSICAL_ATTACKER",
            "positionAptitudes": ["FRONT"],
        },
        {
            "unitDefinitionId": "UNIT_ENEMY",
            "displayName": "【え】エー",
            "characterName": "エー",
            "category": "EXERCISE_ENEMY",
            "role": "TANK",
            "positionAptitudes": ["FRONT"],
        },
    ],
    "memories": [{"memoryDefinitionId": "MEM_A", "displayName": "めもりーA"}],
    "gearEffects": [],
}

runner = CliRunner()


def mock_catalog():
    respx.get(f"{BASE_URL}{CATALOG_PATH}").mock(return_value=httpx.Response(200, json=CATALOG_BODY))


@respx.mock
def test_the_common_and_the_exercise_schemas_are_written(tmp_path):
    mock_catalog()

    result = runner.invoke(app, ["schema", "--out", str(tmp_path)])

    assert result.exit_code == 0, result.output
    assert sorted(path.name for path in tmp_path.iterdir()) == sorted(
        [
            "combined-exercise.evaluation.schema.json",
            "combined-exercise.match.schema.json",
            "combined-exercise.proposals.schema.json",
            "combined-exercise.search.schema.json",
            "exercise.evaluation.schema.json",
            FORMATION_LIBRARY_SCHEMA,
            "exercise.match.schema.json",
            "exercise.proposals.schema.json",
            "exercise.search.schema.json",
        ]
    )


@respx.mock
def test_the_evaluation_schema_is_fixed_to_the_exercise_format(tmp_path):
    mock_catalog()
    runner.invoke(app, ["schema", "--out", str(tmp_path)])

    schema = json.loads((tmp_path / "exercise.evaluation.schema.json").read_text(encoding="utf-8"))
    assert schema["properties"]["format"]["const"] == "TACTICAL_EXERCISE"


@respx.mock
def test_the_match_schema_separates_the_ally_and_the_enemy_pools(tmp_path):
    mock_catalog()
    runner.invoke(app, ["schema", "--out", str(tmp_path)])

    schema = json.loads((tmp_path / "exercise.match.schema.json").read_text(encoding="utf-8"))
    definitions = schema["$defs"]
    assert definitions["FormationUnitSpec"]["properties"]["unitDefinitionId"]["enum"] == ["UNIT_A"]
    assert definitions["EnemySpec"]["properties"]["unitDefinitionId"]["enum"] == ["UNIT_ENEMY"]


@respx.mock
def test_only_the_combined_search_schema_accepts_the_sortie_order_move(tmp_path):
    mock_catalog()
    runner.invoke(app, ["schema", "--out", str(tmp_path)])

    def moves(name, definition):
        schema = json.loads((tmp_path / f"{name}.search.schema.json").read_text(encoding="utf-8"))
        return schema["$defs"][definition]["properties"]

    assert "reorderFormations" in moves("combined-exercise", "CombinedMoves")
    assert "reorderFormations" not in moves("exercise", "SearchMoves")


@respx.mock
def test_the_search_schema_carries_the_catalog_enums_and_requires_enabled_pools(tmp_path):
    mock_catalog()
    result = runner.invoke(app, ["schema", "--out", str(tmp_path)])
    assert result.exit_code == 0, result.output

    schema = json.loads((tmp_path / "exercise.search.schema.json").read_text(encoding="utf-8"))
    Draft202012Validator.check_schema(schema)
    space = schema["$defs"]["ConfiguredSpace"]["properties"]
    assert space["unitPool"]["items"]["enum"] == ["UNIT_A"]
    assert space["memoryPool"]["items"]["enum"] == ["MEM_A"]
    assert schema["$defs"]["EnemySpec"]["properties"]["unitDefinitionId"]["enum"] == ["UNIT_ENEMY"]
    config = {
        "enemy": {"unitDefinitionId": "UNIT_ENEMY", "position": {"column": 1, "row": "FRONT"}},
        "starts": ["team", "variant"],
        "moves": {"replaceUnits": True, "replaceMemories": True},
        "objective": {"metric": "MEAN_SCORE"},
        "trials": {
            "screeningRuns": 10,
            "finalists": 1,
            "confirmationRuns": 20,
            "confirmationSeed": "c",
        },
        "execution": {"candidateSeed": "a", "battleSeed": "b", "budget": {"maxSubmittedRuns": 100}},
        "output": {"searchesDir": "searches"},
    }
    validator = Draft202012Validator(schema)
    assert not validator.is_valid(config)
    with_pools = config | {"space": {"unitPool": ["UNIT_A"], "memoryPool": ["MEM_A"]}}
    assert validator.is_valid(with_pools)
    assert not validator.is_valid(with_pools | {"starts": []})
    # 育成の上書きはユニット定義IDで引く。Catalog に無いID・値域外の値は書けない。
    speed = {"stat": "ACTION_SPEED", "tier": "III", "grade": "A"}
    filled = with_pools | {"trainingOverrides": {"UNIT_A": {"level": 300, "gears": [speed]}}}
    assert validator.is_valid(filled)
    assert not validator.is_valid(with_pools | {"trainingOverrides": {"UNIT_X": {"level": 300}}})
    assert not validator.is_valid(with_pools | {"trainingOverrides": {"UNIT_A": {"rank": 6}}})
    # ギアの許可を当てる範囲は ALL（既定）か CHANGED。
    gear = {"mode": "ADJUSTABLE", "allowedStats": ["ACTION_SPEED"]}
    assert validator.is_valid(with_pools | {"gear": gear | {"appliesTo": "CHANGED"}})
    assert not validator.is_valid(with_pools | {"gear": gear | {"appliesTo": "SOME"}})
    # 廃止した `inventory` は、エディタでも補完せず誤りとして示す。
    assert not validator.is_valid(with_pools | {"gear": gear | {"inventory": "UNLIMITED"}})


@respx.mock
def test_the_proposals_schemas_accept_what_each_format_can_write(tmp_path):
    mock_catalog()
    result = runner.invoke(app, ["schema", "--out", str(tmp_path)])
    assert result.exit_code == 0, result.output

    def validator(name):
        text = (tmp_path / f"{name}.proposals.schema.json").read_text(encoding="utf-8")
        schema = json.loads(text)
        Draft202012Validator.check_schema(schema)
        return Draft202012Validator(schema)

    def formation(unit="UNIT_A", memory="MEM_A"):
        position = {"column": 0, "row": "FRONT"}
        return {
            "units": [{"unitDefinitionId": unit, "position": position}],
            "memoryDefinitionIds": [memory],
        }

    single, combined = validator("exercise"), validator("combined-exercise")
    parent = {"parent": "team", "label": "案"}
    replace = {"kind": "replaceUnit", "index": 0, "unitId": "UNIT_A"}
    operations = parent | {"operations": [replace]}
    whole = parent | {"formation": formation()}
    numbered = parent | {"formations": [{"formationNumber": 2} | formation()]}

    for schema in (single, combined):
        # 1件でも、案の配列でも書ける。
        assert schema.is_valid(operations) and schema.is_valid([operations, operations])
        assert not schema.is_valid(parent)
        assert not schema.is_valid(parent | {"operations": [replace | {"unitId": "UNIT_X"}]})
        assert not schema.is_valid(
            parent | {"operations": [{key: replace[key] for key in ("index", "unitId")}]}
        )
    assert single.is_valid(whole) and not single.is_valid(numbered)
    assert combined.is_valid([numbered]) and not combined.is_valid(whole)
    assert not single.is_valid(operations | whole)
    assert not single.is_valid(parent | {"formation": formation(unit="UNIT_ENEMY")})
    assert not single.is_valid(parent | {"formation": formation(memory="MEM_X")})
