"""総力戦の対戦入力YAML用の JSON Schema と、`total-war-lab schema` の出力。

ローダー（`load_total_war_match_file`）が受理する形——各陣営1～3編成の出撃順の列、
各要素はインライン編成か `{ library: <id> }` 参照、規定ターン数は書けない——を固定する。
編成内の重複（R-TWR-01 #3／#4）はJSON Schemaで表せないため、ローダーだけが落とす。
"""

import json
from pathlib import Path

import httpx
import pytest
import respx
import yaml
from jsonschema import Draft202012Validator
from typer.testing import CliRunner

from mlgg_lab_common.inputs.catalog import CATALOG_PATH, DEFAULT_BASE_URL
from mlgg_lab_common.inputs.schema import FORMATION_LIBRARY_SCHEMA
from mlgg_lab_common.testing import catalog_of_references
from total_war_lab.cli import app
from total_war_lab.schema import (
    build_total_war_accounts_json_schema,
    build_total_war_environment_json_schema,
    build_total_war_league_json_schema,
    build_total_war_league_review_json_schema,
    build_total_war_match_json_schema,
    build_total_war_prediction_json_schema,
    build_total_war_record_json_schema,
)

CONFIGS = Path(__file__).resolve().parents[1] / "configs"
EXAMPLE = yaml.safe_load((CONFIGS / "match.example.yaml").read_text(encoding="utf-8"))
CATALOG = catalog_of_references(EXAMPLE)
VALIDATOR = Draft202012Validator(build_total_war_match_json_schema(CATALOG))
INLINE = EXAMPLE["allyFormations"][0]


def match(**overrides):
    return {"allyFormations": [INLINE], "enemyFormations": [{"library": "rival"}]} | overrides


def test_the_schema_is_valid_json_schema():
    Draft202012Validator.check_schema(build_total_war_match_json_schema(CATALOG))


def test_the_example_passes():
    assert VALIDATOR.is_valid(EXAMPLE), list(VALIDATOR.iter_errors(EXAMPLE))


def test_library_references_and_inline_formations_can_be_mixed():
    assert VALIDATOR.is_valid(match(allyFormations=[INLINE, {"library": "second"}]))
    assert not VALIDATOR.is_valid(match(enemyFormations=[{"library": "rival", "units": []}]))


def test_one_to_three_formations_per_side():
    assert VALIDATOR.is_valid(match(allyFormations=[INLINE] * 3))
    assert not VALIDATOR.is_valid(match(allyFormations=[INLINE] * 4))
    assert not VALIDATOR.is_valid(match(allyFormations=[]))


def test_the_turn_limit_cannot_be_written():
    assert not VALIDATOR.is_valid(match(turnLimit=15))


def test_a_memory_repeated_within_a_formation_is_rejected():
    memories = INLINE["memoryDefinitionIds"]
    repeated = INLINE | {"memoryDefinitionIds": [memories[0], memories[0]]}

    assert not VALIDATOR.is_valid(match(allyFormations=[repeated]))
    # 別の編成への再登場は可（R-TWR-01 #4）。
    assert VALIDATOR.is_valid(match(allyFormations=[INLINE, INLINE]))


def test_an_unknown_memory_is_rejected():
    formation = INLINE | {"memoryDefinitionIds": ["MEM_NOPE"]}

    assert not VALIDATOR.is_valid(match(allyFormations=[formation]))


@respx.mock
def test_the_schema_command_writes_the_common_and_the_total_war_schemas(tmp_path):
    respx.get(f"{DEFAULT_BASE_URL}{CATALOG_PATH}").mock(
        return_value=httpx.Response(200, json=CATALOG.model_dump(by_alias=True))
    )

    result = CliRunner().invoke(app, ["schema", "--out", str(tmp_path)])

    assert result.exit_code == 0, result.output
    assert sorted(path.name for path in tmp_path.iterdir()) == sorted(
        [
            "total-war.evaluation.schema.json",
            FORMATION_LIBRARY_SCHEMA,
            "total-war.match.schema.json",
            "total-war.search.schema.json",
            "total-war.proposals.schema.json",
            "total-war.record.schema.json",
            "total-war.prediction.schema.json",
            "total-war.environment.schema.json",
            "total-war.accounts.schema.json",
            "total-war.league.schema.json",
            "total-war.league-review.schema.json",
        ]
    )
    evaluation = json.loads(
        (tmp_path / "total-war.evaluation.schema.json").read_text(encoding="utf-8")
    )
    assert evaluation["properties"]["format"]["const"] == "TOTAL_WAR"


def test_a_record_cannot_hold_what_the_game_does_not_show():
    path = CONFIGS / "total-war-record.example.yaml"
    record = yaml.safe_load(path.read_text(encoding="utf-8"))
    record["date"] = record["date"].isoformat()
    catalog = catalog_of_references(record)
    schema = Draft202012Validator(build_total_war_record_json_schema(catalog))
    assert schema.is_valid(record), list(schema.iter_errors(record))

    unit = record["sides"][1]["formations"][0]["units"][0]
    unit["gears"] = []
    assert not schema.is_valid(record)
    del unit["gears"]
    unit["unitDefinitionId"] = "UNIT_NOPE"
    assert not schema.is_valid(record)


def test_the_prediction_example_passes_and_unknown_units_do_not():
    path = CONFIGS / "opponent-prediction.example.yaml"
    config = yaml.safe_load(path.read_text(encoding="utf-8"))
    catalog = catalog_of_references([{"unitDefinitionId": u} for u in config["pool"]["units"]])
    schema = Draft202012Validator(build_total_war_prediction_json_schema(catalog))
    assert schema.is_valid(config), list(schema.iter_errors(config))
    for broken in (
        {"pool": {"units": ["UNIT_NOPE"]}},
        {"training": {"UNIT_NOPE": {"level": 300}}},
        {"scenarios": [{"id": "a", "kind": "guess"}]},
    ):
        assert not schema.is_valid(config | broken), broken


def test_the_environment_example_passes_and_unknown_memories_do_not():
    path = CONFIGS / "environment.example.yaml"
    config = yaml.safe_load(path.read_text(encoding="utf-8"))
    schema = Draft202012Validator(build_total_war_environment_json_schema(CATALOG))
    assert schema.is_valid(config), list(schema.iter_errors(config))
    known = INLINE["memoryDefinitionIds"][0]
    conditions = config["conditions"]
    assert schema.is_valid(config | {"conditions": conditions | {"memoryDefinitionIds": [known]}})
    for broken in (
        {"memoryDefinitionIds": ["MEM_NOPE"]},
        {"memoryDefinitionIds": [known, known]},
        {"academyLevels": {"unitTypes": {}, "attributes": {"NOPE": 1}}},
    ):
        assert not schema.is_valid(config | {"conditions": conditions | broken}), broken


@pytest.mark.parametrize(
    ("name", "build", "broken"),
    [
        (
            "total-war-league",
            build_total_war_league_json_schema,
            ({"participants": [{"id": "alone"}]}, {"rounds": []}, {"scoring": {"runs": 1}}),
        ),
        (
            "total-war-league-review",
            build_total_war_league_review_json_schema,
            ({"guide": ""}, {"checks": [{"quote": "根拠の無い検証"}]}),
        ),
    ],
)
def test_the_league_examples_pass_and_incomplete_ones_do_not(name, build, broken):
    config = yaml.safe_load((CONFIGS / f"{name}.example.yaml").read_text(encoding="utf-8"))
    schema = Draft202012Validator(build(CATALOG))
    assert schema.is_valid(config), list(schema.iter_errors(config))
    for change in broken:
        assert not schema.is_valid(config | change), change


def test_the_accounts_example_passes_and_unknown_ids_do_not():
    path = CONFIGS / "total-war-accounts.example.yaml"
    config = yaml.safe_load(path.read_text(encoding="utf-8"))
    favorites = config["favorites"]
    named = [{"unitDefinitionId": uid} for uid in favorites["units"]]
    catalog = catalog_of_references([*named, {"memoryDefinitionIds": favorites["memories"]}])
    schema = Draft202012Validator(build_total_war_accounts_json_schema(catalog))
    assert schema.is_valid(config), list(schema.iter_errors(config))

    for change in (
        {"favorites": {"units": ["UNIT_NOPE"]}},
        {"favorites": {"memories": ["MEM_NOPE"]}},
        {"academyLevels": {"attributes": {"NOPE": 1}}},
        {"gearPolicies": {"fire": {"TANK": {"share": 1, "gears": {"ATTACK": 4}}}}},
        {"levelLink": None},
    ):
        assert not schema.is_valid(config | change), change
