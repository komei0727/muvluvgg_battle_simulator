"""複合戦術演習の対戦入力 → 試行計画 → 実行・再開。"""

import json
from pathlib import Path

import pytest

from combined import ENCOUNTER_ID, ENEMIES, catalog
from exercise_lab.combined_evaluation import plan_combined_exercise_evaluation
from exercise_lab.inputs.combined import ResolvedCombinedExerciseInput
from mlgg_lab_common.evaluation.runner import StopReason, run_evaluation
from mlgg_lab_common.inputs.resolution import InputValidationError
from mlgg_lab_common.models import ConfigError, dump_resolved_input, load_resolved_input
from mlgg_lab_common.storage.layout import create_evaluation, open_evaluation
from mlgg_lab_common.testing import FakeEvaluationServer

SPEED = "{ stat: ACTION_SPEED, tier: III, grade: A }"
ATTACK = "{ stat: ATTACK, tier: III, grade: S }"
FIRST = """\
units:
  - { unitDefinitionId: UNIT_B, position: { column: 2, row: REAR } }
  - { unitDefinitionId: UNIT_A, position: { column: 0, row: FRONT } }
memoryDefinitionIds: [MEM_Z, MEM_Y]
"""
INLINE_A = "{ units: [{ unitDefinitionId: UNIT_A, position: { column: 0, row: FRONT } }] }"
INLINE_C = "{ units: [{ unitDefinitionId: UNIT_C, position: { column: 0, row: FRONT } }] }"
PLAYER_DATA = {
    "schemaVersion": 1,
    "academyLevels": {"unitTypes": {"PHYSICAL": 80}, "attributes": {}},
    "units": {
        "UNIT_A": {
            "level": 300,
            "gears": [{"stat": "ATTACK", "tier": "III", "grade": "S"}] + [None] * 8,
        },
    },
}


def match_yaml(*formations: str, encounter: str = ENCOUNTER_ID) -> str:
    lines = "".join(f"  - {entry}\n" for entry in formations)
    return f"encounterId: {encounter}\nallyFormations:\n{lines}"


def config_yaml(*cases: str) -> str:
    return (
        "format: COMBINED_EXERCISE\nseed: study-1\nbudget: { maxSubmittedRuns: 100 }\n"
        "api: { maxRunsPerRequest: 2 }\n"
        "inputs:\n  formationsDir: ../inputs/formations\n  playerData: ../inputs/player-data.json\n"
        "cases:\n" + "".join(f"  - {case}\n" for case in cases)
    )


@pytest.fixture
def workspace(tmp_path: Path):
    (tmp_path / "inputs/formations").mkdir(parents=True)
    (tmp_path / "inputs/formations/first.yaml").write_text(FIRST, encoding="utf-8")
    (tmp_path / "inputs/player-data.json").write_text(json.dumps(PLAYER_DATA), encoding="utf-8")
    (tmp_path / "configs").mkdir()

    def write(match: str, *cases: str) -> Path:
        (tmp_path / "configs/match.yaml").write_text(match, encoding="utf-8")
        path = tmp_path / "configs/evaluation.yaml"
        entries = cases or ("{ caseId: a, match: match.yaml, runs: 3 }",)
        path.write_text(config_yaml(*entries), encoding="utf-8")
        return path

    return write


def plan(path: Path, **kwargs):
    return plan_combined_exercise_evaluation(path, catalog=catalog(), **kwargs)


@pytest.mark.parametrize("count", [1, 2, 3])
def test_one_to_three_formations_are_planned_in_sortie_order(workspace, count):
    formations = ["{ library: first }", INLINE_C, INLINE_A][:count]
    case = plan(workspace(match_yaml(*formations))).cases[0]

    # 敵の編成とターン数は送らない（R-CEX-01 #1・R-CEX-03 #1）。
    assert set(case.match_request) == {"allyFormations", "encounterId"}
    assert case.match_request["encounterId"] == ENCOUNTER_ID
    assert [
        [u["unitDefinitionId"] for u in f["units"]] for f in case.match_request["allyFormations"]
    ] == [["UNIT_B", "UNIT_A"], ["UNIT_C"], ["UNIT_A"]][:count]
    allies = [
        (1, 0, "UNIT_B"),
        (1, 1, "UNIT_A"),
        (2, 0, "UNIT_C"),
        (3, 0, "UNIT_A"),
    ]
    expected = [("ALLY", *slot) for slot in allies if slot[0] <= count]
    # 敵の枠は固定編成の `units` の添字で、編成番号は常に1。
    expected += [("ENEMY", 1, index, uid) for index, uid in enumerate(ENEMIES)]
    assert [
        (s.side, s.formation_number, s.unit_index, s.unit_definition_id)
        for s in case.expected_slots
    ] == expected


def test_a_repeated_unit_uses_the_same_player_data_in_every_formation(workspace):
    planned = plan(workspace(match_yaml("{ library: first }", INLINE_A)))

    first, second = planned.cases[0].match_request["allyFormations"]
    assert first["memoryDefinitionIds"] == ["MEM_Z", "MEM_Y"]
    assert first["units"][1]["enhancement"] == second["units"][0]["enhancement"]
    assert second["units"][0]["enhancement"]["level"] == 300
    assert [g["stat"] for g in second["units"][0]["enhancement"]["gears"]] == ["ATTACK"]
    provenance = planned.cases[0].input_snapshot["provenance"]
    assert {(s["role"], s.get("appliesTo")) for s in provenance["sources"]} == {
        ("MATCH_FILE", None),
        ("FORMATION_LIBRARY", "allyFormations[0]"),
        ("PLAYER_DATA", "allyFormations"),
    }
    assert provenance["catalogRevision"] == "cat-1"
    assert any("allyFormations[0]" in w and "UNIT_B" in w for w in provenance["warnings"])


def geared(*gears: str) -> str:
    return (
        "{ units: [{ unitDefinitionId: UNIT_A, position: { column: 0, row: FRONT },"
        f" gears: [{', '.join(gears)}] }}], academyLevels: {{ unitTypes: {{ PHYSICAL: 80 }} }} }}"
    )


def test_a_repeated_unit_with_different_gears_is_an_input_error(workspace):
    with pytest.raises(InputValidationError, match=r"allyFormations\[1\].units\[0\].*UNIT_A"):
        plan(workspace(match_yaml("{ library: first }", geared(SPEED))))


def test_the_order_of_the_same_gears_does_not_count_as_a_difference(workspace):
    planned = plan(workspace(match_yaml(geared(SPEED, ATTACK), geared(ATTACK, SPEED))))

    assert len(planned.cases[0].match_request["allyFormations"]) == 2


def trained(academy_levels: str) -> str:
    return INLINE_A.replace("] }", f"], academyLevels: {academy_levels} }}")


def test_academy_levels_that_do_not_apply_to_the_repeated_unit_may_differ(workspace):
    # R-ENH-02 #5: UNIT_A（PHYSICAL・SHY）に効くのは、その2系統だけ。
    first = trained("{ unitTypes: { PHYSICAL: 80, ENERGY: 10 }, attributes: { SHY: 5 } }")
    second = trained("{ unitTypes: { PHYSICAL: 80, ENERGY: 90 }, attributes: { SHY: 5, CUTE: 7 } }")

    planned = plan(workspace(match_yaml(first, second)))

    sent = [
        f["enhancement"]["academyLevels"] for f in planned.cases[0].match_request["allyFormations"]
    ]
    assert [levels["unitTypes"]["ENERGY"] for levels in sent] == [10, 90]


@pytest.mark.parametrize(
    "other",
    [
        "{ unitTypes: { PHYSICAL: 81 }, attributes: { SHY: 5 } }",
        "{ unitTypes: { PHYSICAL: 80 }, attributes: { SHY: 6 } }",
    ],
    ids=["unit-type", "attribute"],
)
def test_academy_levels_that_apply_to_the_repeated_unit_must_match(workspace, other):
    first = trained("{ unitTypes: { PHYSICAL: 80 }, attributes: { SHY: 5 } }")

    with pytest.raises(InputValidationError, match=r"allyFormations\[1\].units\[0\].*UNIT_A"):
        plan(workspace(match_yaml(first, trained(other))))


@pytest.mark.parametrize(
    ("match", "expected"),
    [
        (
            match_yaml(
                INLINE_C,
                "{ units: [{ unitDefinitionId: UNIT_A, position: { column: 0, row: FRONT } },"
                " { unitDefinitionId: UNIT_A, position: { column: 1, row: FRONT } }] }",
            ),
            r"allyFormations\[1\]\.units\[1\]\.unitDefinitionId.*UNIT_A.*R-CEX-01 #3",
        ),
        (
            match_yaml(INLINE_C.replace("] }", "], memoryDefinitionIds: [MEM_Y, MEM_Y] }")),
            r"allyFormations\[0\]\.memoryDefinitionIds\[1\].*MEM_Y.*R-CEX-01 #3",
        ),
        (match_yaml(INLINE_A, encounter="ENC_NOPE"), "ENC_NOPE.*ENC_TEST"),
        (match_yaml(INLINE_A.replace("UNIT_A", "UNIT_TEX")), "UNIT_TEX.*PLAYABLE.*R-CEX-01 #5"),
        (match_yaml(INLINE_A.replace("UNIT_A", "UNIT_NOPE")), "未知のユニット UNIT_NOPE"),
        (match_yaml(INLINE_A, INLINE_A, INLINE_A, INLINE_A), "allyFormations"),
        ("encounterId: ENC_TEST\nallyFormations: []\n", "allyFormations"),
        (match_yaml(INLINE_A) + "turnLimit: 5\n", "turnLimit"),
        (match_yaml(INLINE_A).split("\n", 1)[1], "encounterId"),
    ],
)
def test_invalid_matches_are_refused_before_sending(workspace, match, expected):
    with pytest.raises(ConfigError, match=expected):
        plan(workspace(match))


def test_the_ui_draft_is_not_supported_yet(workspace, tmp_path):
    path = workspace(match_yaml(INLINE_A), "{ caseId: a, draft: draft.json, runs: 1 }")

    with pytest.raises(ConfigError, match="match"):
        plan(path)


def test_player_data_is_only_for_the_allies(workspace):
    path = workspace(match_yaml(INLINE_A))
    text = path.read_text(encoding="utf-8")
    path.write_text(text.replace("inputs:\n", "inputs:\n  playerDataSides: [ALLY, ENEMY]\n"))

    with pytest.raises(ConfigError, match="敵"):
        plan(path)


def test_the_resolved_input_round_trips_without_the_catalog(workspace):
    case = plan(workspace(match_yaml("{ library: first }", INLINE_C))).cases[0]
    text = json.dumps(case.input_snapshot)

    loaded = load_resolved_input(ResolvedCombinedExerciseInput, text, where="saved")

    assert loaded.to_request() == case.match_request
    assert [s.unit_definition_id for s in loaded.participant_slots()][-2:] == ENEMIES
    assert json.loads(dump_resolved_input(loaded)) == case.input_snapshot


def test_a_catalog_updated_before_the_first_trial_stops_the_evaluation(workspace, tmp_path):
    # 敵のIDと順序が同じまま配置やボスが変わると、応答の枠の照合では見つからない。
    planned = plan(workspace(match_yaml(INLINE_A)), evaluation_id="updated")
    updated = FakeEvaluationServer(
        encounters={ENCOUNTER_ID: ENEMIES}, catalog_revision="cat-2", verify_expected=True
    )

    _, repo = create_evaluation(tmp_path / "ev", planned)
    with repo:
        report = run_evaluation(repo, updated, sleep=lambda _: None)
        results = repo.results()

    assert updated.requests[0]["expectedCatalogRevision"] == "cat-1"
    assert report.stop_reason is StopReason.ENVIRONMENT_MISMATCH
    assert results == []


def test_an_expected_revision_other_than_the_fetched_catalog_is_refused(workspace):
    path = workspace(match_yaml(INLINE_A))
    text = path.read_text(encoding="utf-8")
    path.write_text(text.replace("api: { ", "api: { expectedCatalogRevision: cat-0, "))

    with pytest.raises(ConfigError, match=r"expectedCatalogRevision.*cat-0.*cat-1"):
        plan(path)


def test_an_interrupted_evaluation_resumes_to_the_same_results(workspace, tmp_path):
    path = workspace(
        match_yaml("{ library: first }", INLINE_C),
        "{ caseId: a, match: match.yaml, runs: 5 }",
        "{ caseId: b, match: match.yaml, runIndices: [7, 9] }",
    )
    encounters = {ENCOUNTER_ID: ENEMIES}
    _, straight = create_evaluation(tmp_path / "ev", plan(path, evaluation_id="straight"))
    with straight:
        report = run_evaluation(
            straight, FakeEvaluationServer(encounters=encounters), sleep=lambda _: None
        )
        expected = [(r.case_id, r.run_index, r.observation) for r in straight.results()]
    assert report.stop_reason is StopReason.COMPLETED

    directory, stopped = create_evaluation(tmp_path / "ev", plan(path, evaluation_id="stopped"))
    # 最初の要求は1試行しか完了せず、そこで止まる。
    partial = FakeEvaluationServer(encounters=encounters, complete_limit=1)
    with stopped:
        report = run_evaluation(stopped, partial, sleep=lambda _: None, max_requests=1)
    assert report.stop_reason is StopReason.REQUEST_LIMIT_REACHED
    assert report.counters.completed_trials == 1
    (tmp_path / "configs/match.yaml").unlink()
    with open_evaluation(directory) as reopened:
        report = run_evaluation(
            reopened, FakeEvaluationServer(encounters=encounters), sleep=lambda _: None
        )
        resumed = [(r.case_id, r.run_index, r.observation) for r in reopened.results()]

    assert report.stop_reason is StopReason.COMPLETED
    assert resumed == expected
