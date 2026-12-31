"""各ラボのサンプルを個人ファイルなしで検証し、Catalogの実IDを確かめる。"""

import json
from pathlib import Path

import pytest
import yaml
from jsonschema import Draft202012Validator

from battle_lab.evaluation import plan_battle_evaluation
from battle_lab.inputs import load_battle_match_file
from battle_lab.inputs import validate_against_catalog as validate_battle
from exercise_lab.combined_evaluation import plan_combined_exercise_evaluation
from exercise_lab.combined_search_config import plan_search_config
from exercise_lab.evaluation import plan_exercise_evaluation
from exercise_lab.inputs.combined import load_combined_exercise_match_file
from exercise_lab.inputs.exercise import load_formation_config
from exercise_lab.inputs.exercise import validate_against_catalog as validate_exercise
from exercise_lab.inputs.schema import build_combined_search_json_schema
from exercise_lab.search_config import plan_exercise_search
from mlgg_lab_common.inputs.catalog import Catalog
from mlgg_lab_common.inputs.library import FormationLibraryEntry, dump_formation_library_entry
from mlgg_lab_common.testing import scripted_method
from total_war_lab.account_config import load_accounts_config
from total_war_lab.environment_config import load_environment_config
from total_war_lab.evaluation import plan_total_war_evaluation
from total_war_lab.inputs import load_total_war_match_file
from total_war_lab.inputs import validate_against_catalog as validate_total_war
from total_war_lab.league_config import load_league_config
from total_war_lab.league_review import GuideFiles, load_review
from total_war_lab.prediction_config import load_prediction_config
from total_war_lab.records import catalog_errors, load_record
from total_war_lab.schema import build_total_war_search_json_schema
from total_war_lab.search_config import plan_search_config as plan_total_war_search

TOOLS = Path(__file__).resolve().parents[1]
CATALOG_DIR = TOOLS.parent / "apps/api/catalog"
EXERCISE_FIXTURES = TOOLS / "exercise-lab/tests/fixtures"


@pytest.fixture(scope="module")
def catalog():
    if not (CATALOG_DIR / "units.json").exists():
        pytest.skip("Catalogはリポジトリ全体のcheckoutにだけある")
    units = json.loads((CATALOG_DIR / "units.json").read_text(encoding="utf-8"))
    memories = json.loads((CATALOG_DIR / "memories.json").read_text(encoding="utf-8"))
    encounters = json.loads((CATALOG_DIR / "encounters.json").read_text(encoding="utf-8"))
    return Catalog.model_validate(
        {
            "catalogRevision": "committed",
            "units": [
                {
                    "unitDefinitionId": unit["unitDefinitionId"],
                    "displayName": unit["unitDefinitionId"],
                    # R-TEX-11 #1: 定義書で省略されたカテゴリは PLAYABLE。
                    "category": unit.get("category", "PLAYABLE"),
                }
                for unit in units
            ],
            "memories": [
                {"memoryDefinitionId": m["memoryDefinitionId"], "displayName": ""} for m in memories
            ],
            "combinedExerciseEncounters": encounters,
        }
    )


def test_the_exercise_match_fixture_is_loadable_and_uses_current_ids(catalog):
    config = load_formation_config(EXERCISE_FIXTURES / "match.yaml")

    assert validate_exercise(config, catalog) == []


def test_the_battle_example_is_loadable_and_uses_current_ids(catalog):
    loaded = load_battle_match_file(TOOLS / "battle-lab/configs/match.example.yaml")

    assert validate_battle(loaded.match, catalog) == []


def test_the_total_war_example_is_loadable_and_uses_current_ids(catalog):
    loaded = load_total_war_match_file(TOOLS / "total-war-lab/configs/match.example.yaml")

    assert len(loaded.match.ally_formations) == 2
    assert validate_total_war(loaded.match, catalog) == []


def test_the_combined_exercise_example_plans_against_the_committed_encounter(catalog, monkeypatch):
    monkeypatch.chdir("/")
    plan = plan_combined_exercise_evaluation(
        TOOLS / "exercise-lab/configs/combined-exercise-evaluation.example.yaml", catalog=catalog
    )

    assert plan.planned_runs == 50
    [case] = plan.cases
    assert case.match_request["encounterId"] == "ENC_COMBINED_202612"
    assert len(case.match_request["allyFormations"]) == 3
    assert sum(slot.side == "ENEMY" for slot in case.expected_slots) == 5


def test_the_evaluation_examples_plan_without_personal_files(monkeypatch):
    # 設定内のパスは設定ファイル基準なので、実行ディレクトリに依らない。
    monkeypatch.chdir("/")
    battle = plan_battle_evaluation(TOOLS / "battle-lab/configs/evaluation.example.yaml")
    total_war = plan_total_war_evaluation(TOOLS / "total-war-lab/configs/evaluation.example.yaml")
    exercise = plan_exercise_evaluation(EXERCISE_FIXTURES / "batch-evaluation.yaml")

    assert battle.planned_runs == 103
    assert total_war.planned_runs == 50
    assert exercise.planned_runs == 200
    baseline, variant = exercise.cases
    assert baseline.match_fingerprint != variant.match_fingerprint
    assert baseline.run_indices == variant.run_indices


def test_the_initial_settings_example_resolves_multiple_library_entries(
    catalog, tmp_path, monkeypatch
):
    workspace = tmp_path / "tools"
    path = workspace / "exercise-lab/configs/evaluation.yaml"
    path.parent.mkdir(parents=True)
    path.write_bytes((TOOLS / "exercise-lab/configs/evaluation.example.yaml").read_bytes())
    library = workspace / "data/inputs/formations"
    library.mkdir(parents=True)
    for formation_id, fixture in (
        ("my-team", "match.yaml"),
        ("my-team-variant", "match-variant.yaml"),
    ):
        ally = load_formation_config(EXERCISE_FIXTURES / fixture).ally
        entry = FormationLibraryEntry(
            units=ally.units, memoryDefinitionIds=ally.memory_definition_ids
        )
        (library / f"{formation_id}.yaml").write_text(
            dump_formation_library_entry(entry), encoding="utf-8"
        )
    monkeypatch.chdir("/")
    plan = plan_exercise_search(path, method=scripted_method([], []).binding(), catalog=catalog)

    assert plan.searches_dir == workspace / "data/searches"
    baseline, variant = plan.problem.starts
    assert len(baseline.units) == 5
    assert baseline.candidate_id != variant.candidate_id
    assert plan.problem.fixed["enemy"]["unitDefinitionId"] == "UNIT_ANIS_SWEETDEVIL_TEX"
    assert plan.problem.method.settings["moves"]["replaceUnits"] is True
    assert plan.problem.method.settings["objective"]["bestOf"] == 5


def test_the_combined_search_example_plans_three_library_entries(catalog, tmp_path, monkeypatch):
    configs = TOOLS / "exercise-lab/configs"
    sample = configs / "combined-exercise-search.example.yaml"
    workspace = tmp_path / "tools"
    path = workspace / "exercise-lab/configs/evaluation.yaml"
    path.parent.mkdir(parents=True)
    path.write_bytes(sample.read_bytes())
    library = workspace / "data/inputs/formations"
    library.mkdir(parents=True)
    match = load_combined_exercise_match_file(
        configs / "combined-exercise-match.example.yaml"
    ).match
    names = ("my-first-team", "my-second-team", "my-third-team")
    for formation_id, ally in zip(names, match.ally_formations, strict=True):
        entry = FormationLibraryEntry(
            units=ally.units, memoryDefinitionIds=ally.memory_definition_ids
        )
        (library / f"{formation_id}.yaml").write_text(
            dump_formation_library_entry(entry), encoding="utf-8"
        )
    monkeypatch.chdir("/")
    plan = plan_search_config(path, method=scripted_method([], []).binding(), catalog=catalog)

    [start] = plan.problem.starts
    assert [len(formation.units) for formation in start.formations] == [5, 3, 2]
    assert plan.problem.fixed["encounterId"] == match.encounter_id
    assert len(plan.problem.fixed["encounterUnits"]) == 5

    validator = Draft202012Validator(build_combined_search_json_schema(catalog))
    document = yaml.safe_load(sample.read_text(encoding="utf-8"))
    assert validator.is_valid(document), list(validator.iter_errors(document))
    assert not validator.is_valid(document | {"encounter": "ENC_UNKNOWN"})
    assert not validator.is_valid(document | {"appearances": {"units": {"UNIT_UNKNOWN": 1}}})
    assert not validator.is_valid(document | {"gear": {"mode": "ADJUSTABLE"}})


def test_the_total_war_search_example_plans_two_opponents(catalog, tmp_path, monkeypatch):
    configs = TOOLS / "total-war-lab/configs"
    sample = configs / "total-war-search.example.yaml"
    workspace = tmp_path / "tools"
    path = workspace / "total-war-lab/configs/evaluation.yaml"
    path.parent.mkdir(parents=True)
    path.write_bytes(sample.read_bytes())
    library = workspace / "data/inputs/formations"
    library.mkdir(parents=True)
    match = load_total_war_match_file(configs / "match.example.yaml").match
    document = yaml.safe_load(sample.read_text(encoding="utf-8"))
    first, second = match.ally_formations
    [rival] = match.enemy_formations
    # 起点は1ユニット1編成まで（`appearances`）なので、再登場しない組にする。
    alone = second.model_copy(update={"units": second.units[1:], "memory_definition_ids": []})
    last = alone.model_copy(
        update={
            "units": [
                second.units[1].model_copy(update={"unit_definition_id": "UNIT_KOTOHA_DAILY"})
            ]
        }
    )
    written = {"my-first-team": first, "my-second-team": alone, "my-third-team": last}
    for opponent in document["opponents"]:
        written |= {entry["library"]: rival for entry in opponent["formations"]}
    for formation_id, formation in written.items():
        entry = FormationLibraryEntry(
            units=formation.units, memoryDefinitionIds=formation.memory_definition_ids
        )
        (library / f"{formation_id}.yaml").write_text(
            dump_formation_library_entry(entry), encoding="utf-8"
        )
    monkeypatch.chdir("/")
    plan = plan_total_war_search(path, method=scripted_method([], []).binding(), catalog=catalog)

    assert plan.searches_dir == workspace / "data/searches"
    assert len(plan.problem.starts[0].formations) == 3
    assert [(m.opponent_id, m.side) for m in plan.problem.trial_matchups] == [
        (opponent, side) for opponent in ("fast", "durable") for side in ("ALLY", "ENEMY")
    ]

    validator = Draft202012Validator(build_total_war_search_json_schema(catalog))
    assert validator.is_valid(document), list(validator.iter_errors(document))
    unknown = {"unitPool": ["UNIT_UNKNOWN"], "memoryPool": []}
    assert not validator.is_valid(document | {"space": unknown})
    levels = {"unitTypes": {}, "attributes": {"UNKNOWN": 1}}
    opponents = [document["opponents"][0] | {"academyLevels": levels}]
    assert not validator.is_valid(document | {"opponents": opponents})
    assert not validator.is_valid(document | {"gear": {"mode": "ADJUSTABLE"}})


def test_the_total_war_record_example_is_loadable_and_uses_current_ids(catalog):
    record = load_record(TOOLS / "total-war-lab/configs/total-war-record.example.yaml")

    assert catalog_errors(record, catalog) == []


def test_the_opponent_prediction_example_matches_the_record_example(catalog):
    configs = TOOLS / "total-war-lab/configs"
    config = load_prediction_config(configs / "opponent-prediction.example.yaml")
    record = load_record(configs / "total-war-record.example.yaml")

    assert {config.player, *(s.against for s in config.searches)} == set(record.players())
    assert all(catalog.unit(unit) is not None for unit in config.pool.units)


def test_the_environment_example_is_loadable():
    config = load_environment_config(TOOLS / "total-war-lab/configs/environment.example.yaml")

    assert config.solo is not None and config.teams is not None
    assert config.teams.combine is not None
    assert len(config.solo.entries) >= config.teams.combine.top


def test_the_accounts_example_uses_current_ids(catalog):
    config = load_accounts_config(TOOLS / "total-war-lab/configs/total-war-accounts.example.yaml")

    assert all(catalog.unit(uid) is not None for uid in config.favorites.units)
    assert all(catalog.has_memory(mid) for mid in config.favorites.memories)


def test_the_league_examples_point_at_the_planning_guide():
    """サンプルの作戦と引用が、Skill の手引きに今もあること。"""
    configs = TOOLS / "total-war-lab/configs"
    config = load_league_config(configs / "total-war-league.example.yaml")
    guides = {
        seat.id: configs / seat.guide for seat in config.participants if seat.guide is not None
    }
    if not guides["fast"].exists():
        pytest.skip("手引きはリポジトリ全体のcheckoutにだけある")
    for seat in config.participants:
        if seat.strategy is not None:
            assert (guides[seat.id] / "strategies" / f"{seat.strategy}.md").is_file()
    assert all((configs / found.search).is_file() for found in config.rounds)
    review = load_review(configs / "total-war-league-review.example.yaml")
    guide = GuideFiles(guides[review.guide])
    for found in (*review.checks, *review.proposals):
        assert found.quote is not None
        assert guide.find(found.source, found.quote)
