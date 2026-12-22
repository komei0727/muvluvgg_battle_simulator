"""候補の実効ギア・はじめの行動順・付与先を、プレビューの応答から組み立てる。"""

import json
from pathlib import Path

import httpx
import respx
from typer.testing import CliRunner

from exercise_lab.cli import app
from exercise_lab.search_show import preview_view
from exercise_lab.search_show_table import GEAR_SOURCE_LABELS
from mlgg_lab_common.inputs.catalog import CATALOG_PATH
from mlgg_lab_common.models import Gear, Position
from mlgg_lab_common.search.candidate import Candidate, CandidateUnit
from mlgg_lab_common.search.problem import SearchProblem
from mlgg_lab_common.testing import FakeEvaluationServer

FIXTURE = Path(__file__).parent / "fixtures" / "exercise_preview.json"
G_ATK = Gear(stat="ATTACK", tier="III", grade="S")
G_SPD = Gear(stat="ACTION_SPEED", tier="III", grade="A")
NAMES = {"UNIT_A": "アー", "UNIT_B": "ビー", "UNIT_C": "シー", "UNIT_E": "敵"}


def problem() -> SearchProblem:
    return SearchProblem.model_validate(
        {
            "format": "TACTICAL_EXERCISE",
            "fixed": {
                "enemy": {"unitDefinitionId": "UNIT_E", "position": {"column": 1, "row": "FRONT"}}
            },
            "training": {
                "units": {
                    "UNIT_A": {"level": 368, "rank": 5, "gears": [G_ATK.model_dump()]},
                    "UNIT_B": {"level": 368, "rank": 5, "gears": []},
                    # 手持ちデータに無いユニットはギアを持たない（`None`）。
                    "UNIT_C": {"level": 368, "rank": 5},
                }
            },
            "space": {"unitPool": ["UNIT_A", "UNIT_B", "UNIT_C"], "memoryPool": ["MEM_A"]},
            "execution": {
                "candidateSeed": "gen",
                "battleSeed": "battle",
                "budget": {"maxSubmittedRuns": 10},
            },
            "method": {
                "proposer": {"componentId": "p", "version": "1"},
                "allocator": {"componentId": "a", "version": "1"},
                "estimator": {"componentId": "e", "version": "1"},
            },
        }
    )


CANDIDATE = Candidate(
    units=(
        CandidateUnit(
            unitDefinitionId="UNIT_A", position=Position(column=0, row="FRONT"), gears=(G_SPD,)
        ),
        CandidateUnit(unitDefinitionId="UNIT_B", position=Position(column=1, row="FRONT")),
        CandidateUnit(unitDefinitionId="UNIT_C", position=Position(column=0, row="REAR")),
    ),
    memoryDefinitionIds=("MEM_A",),
)


def view(**overrides):
    arguments = {
        "problem": problem(),
        "candidate": CANDIDATE,
        "preview": json.loads(FIXTURE.read_text(encoding="utf-8")),
        "names": NAMES,
    } | overrides
    return preview_view(**arguments)


def test_effective_gears_carry_where_they_came_from():
    units = {row["unitDefinitionId"]: row for row in view()["units"]}

    assert units["UNIT_A"]["gearSource"] == "CANDIDATE"
    assert units["UNIT_A"]["gears"] == [G_SPD.model_dump(mode="json")]
    assert units["UNIT_B"]["gearSource"] == "PLAYER_DATA"
    assert units["UNIT_B"]["gears"] == []
    assert units["UNIT_C"]["gearSource"] == "DEFAULT"
    assert units["UNIT_C"]["gears"] == []
    # 位置・育成とプレビューの戦闘中ステータスを同じ行へ並べる。
    assert {
        key: units["UNIT_A"][key]
        for key in ("battleUnitId", "displayName", "position", "level", "rank", "maximumHp")
    } == {
        "battleUnitId": "ally:1",
        "displayName": "アー",
        "position": {"column": 0, "row": "FRONT"},
        "level": 368,
        "rank": 5,
        "maximumHp": 50000,
    }
    assert units["UNIT_A"]["combatStats"]["attack"] == 52000.5
    assert units["UNIT_B"]["effects"] == ["ACT_SPEED_UP"]


def test_gears_from_the_training_overrides_are_labelled_as_such():
    base = problem()
    settings = base.method.settings | {"trainingOverrides": {"UNIT_C": {"gears": [G_SPD]}}}
    filled = base.model_copy(
        update={
            "training": base.training.model_copy(
                update={
                    "units": base.training.units
                    | {
                        "UNIT_C": base.training.units["UNIT_C"].model_copy(
                            update={"gears": [G_SPD]}
                        )
                    }
                }
            ),
            "method": base.method.model_copy(update={"settings": settings}),
        }
    )

    result = view(problem=filled)

    units = {row["unitDefinitionId"]: row for row in result["units"]}
    assert units["UNIT_C"]["gearSource"] == "TRAINING_OVERRIDE"
    assert units["UNIT_C"]["gears"] == [G_SPD.model_dump(mode="json")]
    assert units["UNIT_B"]["gearSource"] == "PLAYER_DATA"
    assert not [note for note in result["notes"] if note["kind"] == "NO_RECORD"]
    assert GEAR_SOURCE_LABELS["TRAINING_OVERRIDE"] == "設定の補い"


def test_a_unit_filled_in_by_the_config_without_gears_is_not_called_the_default():
    base = problem()
    settings = base.method.settings | {"trainingOverrides": {"UNIT_C": {"level": 368}}}
    filled = base.model_copy(
        update={"method": base.method.model_copy(update={"settings": settings})}
    )

    result = view(problem=filled)

    units = {row["unitDefinitionId"]: row for row in result["units"]}
    assert units["UNIT_C"]["gearSource"] == "DEFAULT"
    (note,) = [note for note in result["notes"] if note["kind"] == "NO_RECORD"]
    assert note["unitDefinitionId"] == "UNIT_C"
    assert "設定（trainingOverrides）で補った育成" in note["message"]
    assert "レベル" in note["message"] and "ギアなし" in note["message"]
    assert "既定の育成" not in note["message"]


def test_a_unit_without_a_record_is_flagged():
    notes = view()["notes"]

    flagged = [note for note in notes if note["kind"] == "NO_RECORD"]
    assert [note["unitDefinitionId"] for note in flagged] == ["UNIT_C"]
    assert "ギアなし" in flagged[0]["message"]


def test_a_unit_without_a_record_still_reports_the_candidate_gear_override():
    candidate = CANDIDATE.model_copy(
        update={
            "units": (
                *CANDIDATE.units[:2],
                CANDIDATE.units[2].model_copy(update={"gears": (G_SPD,)}),
            )
        }
    )
    result = view(candidate=candidate)

    units = {row["unitDefinitionId"]: row for row in result["units"]}
    assert units["UNIT_C"]["gearSource"] == "CANDIDATE"
    assert units["UNIT_C"]["gears"] == [G_SPD.model_dump(mode="json")]
    (note,) = [note for note in result["notes"] if note["kind"] == "NO_RECORD"]
    assert note["unitDefinitionId"] == "UNIT_C"
    assert "候補の上書き" in note["message"]
    assert "ギアなし" not in note["message"]


def test_the_opening_order_lists_engine_and_floored_speeds_for_both_sides():
    order = view()["actionOrder"]

    assert [(row["battleUnitId"], row["side"]) for row in order] == [
        ("ally:3", "ALLY"),
        ("ally:1", "ALLY"),
        ("ally:2", "ALLY"),
        ("enemy:1", "ENEMY"),
    ]
    assert [row["order"] for row in order] == [1, 2, 3, 4]
    assert [(row["actionSpeed"], row["flooredSpeed"]) for row in order] == [
        (1102.4, 1102),
        (1099.7, 1099),
        (1099.2, 1099),
        (300, 300),
    ]
    assert order[0]["displayName"] == "シー"


def test_allies_that_tie_after_flooring_are_warned_about():
    [tie] = [note for note in view()["notes"] if note["kind"] == "FLOORED_SPEED_TIE"]

    assert tie["battleUnitIds"] == ["ally:1", "ally:2"]
    assert tie["flooredSpeed"] == 1099


def test_target_resolutions_show_owner_skill_kind_and_selected_units():
    rows = view()["targetResolutions"]

    assert rows[0] == {
        "owner": "シー",
        "ownerKind": "UNIT",
        "side": "ALLY",
        "battleUnitId": "ally:3",
        "skillDefinitionId": "SKL_C_AS1",
        "skillType": "AS",
        "targetBindingId": "TGT_HIGHEST_ATTACK_ALLY",
        "orderKeys": ["HIGHEST_ATTACK"],
        "contextDependent": False,
        "selectedUnitIds": ["ally:1"],
        "selected": ["アー"],
        "effectActionDefinitionIds": ["ACT_C_DEFENSE_UP"],
        "openingSelections": [],
        "beforeFirstAction": {
            "selectedUnitIds": ["ally:1"],
            "selected": ["アー"],
            "candidateUnitIds": ["ally:1", "ally:2", "ally:3"],
            "candidateValues": [3000, 2500, 2000],
            "candidateValueKey": "HIGHEST_ATTACK",
            "precedingOrderKeys": [],
            "fallbackDepth": 0,
        },
        "shownSelection": "beforeFirstAction",
    }
    assert rows[2]["owner"] == "MEM_A"
    assert rows[2]["beforeFirstAction"]["selected"] == ["ビー"]
    assert rows[1]["contextDependent"] is True
    assert rows[1]["beforeFirstAction"] is None
    assert rows[1]["shownSelection"] is None
    assert rows[1]["selected"] is None


def test_each_selection_keeps_the_keys_compared_before_its_values():
    preview = json.loads(FIXTURE.read_text(encoding="utf-8"))
    preview["targetResolutions"][0]["precedingOrderKeys"] = ["SELF_LOWEST_PRIORITY"]

    [row, *_] = view(preview=preview)["targetResolutions"]

    # 先行キーがあれば値の差は選択の余裕にならないので、値と一緒に残す。
    assert row["beforeFirstAction"]["precedingOrderKeys"] == ["SELF_LOWEST_PRIORITY"]


def test_a_selector_fired_at_the_opening_reports_the_unit_it_actually_chose():
    [memory] = [row for row in view()["targetResolutions"] if row["ownerKind"] == "MEMORY"]

    assert memory["shownSelection"] == "openingSelections"
    assert memory["openingSelections"] == [
        {
            "turnNumber": 0,
            "selectedUnitIds": ["ally:3"],
            "selected": ["シー"],
            "candidateUnitIds": ["ally:3", "ally:2", "ally:1"],
            "candidateValues": [1092.4, 1099.2, 1099.7],
            "candidateValueKey": "SLOWEST",
            "precedingOrderKeys": [],
            "fallbackDepth": 0,
        }
    ]
    # 行動直前の盤面で選び直した相手は、時点の名前の付いた入れ物に入る。
    # 直下の `selected` は従来どおり常に行動直前の結果で、開始時の付与先ではない。
    assert memory["beforeFirstAction"]["selected"] == ["ビー"]
    assert memory["selected"] == ["ビー"]
    assert memory["selectedUnitIds"] == ["ally:2"]
    assert memory["beforeFirstAction"]["candidateValues"] == [1099.2, 1099.7, 1102.4]


def test_a_server_without_opening_selections_falls_back_to_the_board_before_the_first_action():
    preview = json.loads(FIXTURE.read_text(encoding="utf-8"))
    for entry in preview["targetResolutions"]:
        for field in ("openingSelections", "candidateValues", "effectActionDefinitionIds"):
            entry.pop(field, None)

    [memory] = [
        row for row in view(preview=preview)["targetResolutions"] if row["ownerKind"] == "MEMORY"
    ]

    assert memory["shownSelection"] == "beforeFirstAction"
    assert memory["openingSelections"] is None
    assert "candidateValues" not in memory["beforeFirstAction"]
    assert memory["beforeFirstAction"]["selected"] == ["ビー"]
    assert memory["selected"] == ["ビー"]


def test_a_context_dependent_selector_that_fired_at_the_opening_is_not_noted_as_unresolved():
    preview = json.loads(FIXTURE.read_text(encoding="utf-8"))
    [trigger] = [e for e in preview["targetResolutions"] if e["contextDependent"]]
    trigger["openingSelections"] = [
        {
            "turnNumber": 1,
            "selectedUnitIds": ["ally:1"],
            "candidateUnitIds": ["ally:1"],
            "fallbackDepth": 0,
        }
    ]

    result = view(preview=preview)

    assert [n for n in result["notes"] if n["kind"] == "CONTEXT_DEPENDENT"] == []
    [row] = [r for r in result["targetResolutions"] if r["contextDependent"]]
    assert row["shownSelection"] == "openingSelections"
    assert row["beforeFirstAction"] is None


def test_context_dependent_selectors_are_noted():
    [note] = [n for n in view()["notes"] if n["kind"] == "CONTEXT_DEPENDENT"]

    assert note["skillDefinitionId"] == "SKL_B_PS1"
    assert note["targetBindingId"] == "TGT_TRIGGER_TARGET"


# -- コマンド ------------------------------------------------------------------

URL = "http://localhost:3000"
EVALUATION_PATH = "/api/v1/tactical-exercise-evaluations"
ENVIRONMENT_PATH = "/api/v1/evaluation-environment"
PREVIEW_PATH = "/api/v1/tactical-exercise-previews"


def invoke(*args, code=0, as_json=True, input_payload=None):
    result = CliRunner().invoke(
        app,
        list(map(str, args)),
        input=None if input_payload is None else json.dumps(input_payload),
        # 表は端末幅に合わせて折り返すため、実際の端末に近い幅で描かせる。
        env={"COLUMNS": "200"},
    )
    assert result.exit_code == code, (result.output, result.exception)
    return json.loads(result.stdout) if as_json else result.output


def fake_preview(payload: dict) -> dict:
    """送られた味方編成の枠どおりに、速度が後ろの枠ほど遅いプレビューを返す。"""
    units, queue = [], []
    for index, unit in enumerate(payload["allyFormation"]["units"]):
        battle_unit_id = f"ally:{index + 1}"
        speed = 1100.5 - index
        units.append(
            {
                "battleUnitId": battle_unit_id,
                "unitDefinitionId": unit["unitDefinitionId"],
                "side": "ALLY",
                "formationPosition": unit["position"],
                "hp": {"current": 100, "maximum": 100},
                "combatStats": {"attack": 10, "defense": 5, "actionSpeed": speed},
                "effects": [],
            }
        )
        queue.append(
            {"battleUnitId": battle_unit_id, "reservedActionKind": "AS", "actionSpeed": speed}
        )
    return {
        "schemaVersion": 1,
        "catalogRevision": "cat-1",
        "turnNumber": 1,
        "units": units,
        "actionQueue": queue,
        "targetResolutions": [],
    }


def init_search(tmp_path: Path) -> tuple[str, list[str]]:
    config = tmp_path / "evaluation.yaml"
    config.write_text(
        """enemy: {unitDefinitionId: UNIT_E, position: {column: 0, row: FRONT}}
starts: [first, second]
inputs: {formationsDir: formations}
moves: {replaceMemories: true}
space: {memoryPool: [MEM_A], unitPool: [UNIT_A, UNIT_B]}
objective: {metric: EXPECTED_DAILY_BEST, bestOf: 2}
trials: {screeningRuns: 2, finalists: 1, confirmationRuns: 2, confirmationSeed: holdout}
execution:
  candidateSeed: choices
  battleSeed: pilot
  budget: {maxSubmittedRuns: 24}
output: {searchesDir: searches}
""",
        encoding="utf-8",
    )
    formations = tmp_path / "formations"
    formations.mkdir()
    for name, units in (
        ("first", "[{unitDefinitionId: UNIT_A, position: {column: 0, row: REAR}}]"),
        (
            "second",
            "[{unitDefinitionId: UNIT_B, position: {column: 1, row: FRONT}},"
            " {unitDefinitionId: UNIT_A, position: {column: 2, row: REAR}}]",
        ),
    ):
        (formations / f"{name}.yaml").write_text(
            f"units: {units}\nmemoryDefinitionIds: [MEM_A]\n", encoding="utf-8"
        )
    respx.get(URL + CATALOG_PATH).respond(
        200,
        json={
            "catalogRevision": "cat-1",
            "units": [
                {"unitDefinitionId": uid, "displayName": name, "category": category}
                for uid, name, category in (
                    ("UNIT_A", "アー", "PLAYABLE"),
                    ("UNIT_B", "ビー", "PLAYABLE"),
                    ("UNIT_E", "敵", "EXERCISE_ENEMY"),
                )
            ],
            "memories": [{"memoryDefinitionId": "MEM_A", "displayName": "MEM_A"}],
        },
    )
    start = invoke("search", "init", config)
    return start["searchDir"], [row["candidateId"] for row in start["initialCandidates"]]


def mock_evaluations(server):
    return respx.post(URL + EVALUATION_PATH).mock(
        side_effect=lambda request: httpx.Response(
            200, content=server.post_json(EVALUATION_PATH, json.loads(request.content)).body
        )
    )


def mock_environment(server):
    return respx.get(URL + ENVIRONMENT_PATH).mock(
        side_effect=lambda request: httpx.Response(
            200,
            json={
                "catalogRevision": server.catalog_revision,
                "engineRevision": server.engine_revision,
                "seedDerivationVersion": server.seed_derivation_version,
            },
        )
    )


def replay_of(server, seed, run_index):
    return {
        "seed": seed,
        "runIndex": run_index,
        "expectedCatalogRevision": server.catalog_revision,
        "expectedEngineRevision": server.engine_revision,
        "expectedSeedDerivationVersion": server.seed_derivation_version,
    }


@respx.mock
def test_show_before_any_trial_fixes_the_seed_with_the_current_server_environment(tmp_path):
    directory, (first, second) = init_search(tmp_path)
    server = FakeEvaluationServer(engine_revision="eng-now")
    evaluations = mock_evaluations(server)
    environment = mock_environment(server)
    sent = []

    def preview(request):
        payload = json.loads(request.content)
        sent.append(payload)
        return httpx.Response(200, json=fake_preview(payload))

    respx.post(URL + PREVIEW_PATH).mock(side_effect=preview)
    shown = invoke("search", "show", directory, first, second, "--run-index", 4, "--format", "json")

    # 実行環境は1度だけ読み、どの候補も探索の seed と指定した試行番号で固定する。
    # 実行環境は戦闘を実行せずに1度だけ読む。
    assert environment.call_count == 1
    assert evaluations.call_count == 0
    assert [payload["replay"] for payload in sent] == [replay_of(server, "pilot", 4)] * 2
    assert [entry["candidateId"] for entry in shown["candidates"]] == [first, second]
    assert shown["runIndex"] == 4
    entry = shown["candidates"][1]
    assert entry["environment"] == {
        "source": "CURRENT_SERVER",
        "catalogRevision": server.catalog_revision,
        "engineRevision": "eng-now",
        "seedDerivationVersion": server.seed_derivation_version,
    }
    assert all(note["kind"] != "ENVIRONMENT_CHANGED" for note in entry["notes"])
    assert [row["displayName"] for row in entry["actionOrder"]] == ["ビー", "アー"]
    # 手持ちデータを渡していない探索では、どのユニットにも記録が無い。
    assert {row["gearSource"] for row in entry["units"]} == {"DEFAULT"}


@respx.mock
def test_show_after_a_round_replays_the_search_seed_and_run_index(tmp_path):
    directory, (first, _second) = init_search(tmp_path)
    server = FakeEvaluationServer()
    respx.post(URL + EVALUATION_PATH).mock(
        side_effect=lambda request: httpx.Response(
            200, content=server.post_json(EVALUATION_PATH, json.loads(request.content)).body
        )
    )
    invoke(
        "search",
        "round",
        directory,
        "-",
        input_payload={"id": "pilot", "candidateIds": [first]},
    )
    sent = []

    def preview(request):
        payload = json.loads(request.content)
        sent.append(payload)
        return httpx.Response(200, json=fake_preview(payload))

    respx.post(URL + PREVIEW_PATH).mock(side_effect=preview)
    shown = invoke("search", "show", directory, first, "--run-index", 7, "--format", "json")

    assert sent[0]["replay"] == replay_of(server, "pilot", 7)
    assert shown["candidates"][0]["environment"]["source"] == "SEARCH_RECORD"
    assert all(note["kind"] != "ENVIRONMENT_CHANGED" for note in shown["candidates"][0]["notes"])


@respx.mock
def test_show_switches_to_the_current_environment_when_the_recorded_one_no_longer_matches(
    tmp_path,
):
    directory, (first, second) = init_search(tmp_path)
    server = FakeEvaluationServer()
    evaluations = mock_evaluations(server)
    invoke(
        "search", "round", directory, "-", input_payload={"id": "pilot", "candidateIds": [first]}
    )
    recorded = replay_of(server, "pilot", 0)
    server.engine_revision = "eng-redeployed"
    sent = []

    def preview(request):
        payload = json.loads(request.content)
        sent.append(payload)
        if payload["replay"]["expectedEngineRevision"] != server.engine_revision:
            return httpx.Response(
                422,
                json={
                    "error": {
                        "code": "INVALID_COMMAND",
                        "message": "m",
                        "violations": [{"path": "/replay/expectedEngineRevision"}],
                    }
                },
            )
        return httpx.Response(200, json=fake_preview(payload))

    respx.post(URL + PREVIEW_PATH).mock(side_effect=preview)
    environment = mock_environment(server)
    calls_before = evaluations.call_count
    shown = invoke("search", "show", directory, first, second, "--format", "json")

    current = replay_of(server, "pilot", 0)
    # 記録した環境は1度だけ試し、以後は今のサーバーの環境で固定する。
    assert [payload["replay"] for payload in sent] == [recorded, current, current]
    assert environment.call_count == 1
    assert evaluations.call_count == calls_before
    for entry in shown["candidates"]:
        assert entry["environment"]["source"] == "CURRENT_SERVER"
        assert entry["environment"]["engineRevision"] == "eng-redeployed"
        note = entry["notes"][0]
        assert note["kind"] == "ENVIRONMENT_CHANGED"
        assert note["differences"] == ["engineRevision: 'eng-1' → 'eng-redeployed'"]
        assert "eng-redeployed" in note["message"]


@respx.mock
def test_show_stops_when_the_current_environment_cannot_be_read(tmp_path):
    directory, (first, _second) = init_search(tmp_path)
    respx.get(URL + ENVIRONMENT_PATH).respond(
        404, json={"error": {"code": "ENDPOINT_DISABLED", "message": "disabled"}}
    )
    preview = respx.post(URL + PREVIEW_PATH)

    output = invoke("search", "show", directory, first, code=1, as_json=False)

    assert "ENDPOINT_UNAVAILABLE" in output
    assert preview.call_count == 0


@respx.mock
def test_show_stops_on_other_preview_failures(tmp_path):
    directory, (first, _second) = init_search(tmp_path)
    mock_environment(FakeEvaluationServer())
    respx.post(URL + PREVIEW_PATH).respond(
        404, json={"error": {"code": "ENDPOINT_DISABLED", "message": "disabled"}}
    )

    output = invoke("search", "show", directory, first, code=1, as_json=False)

    assert "ENDPOINT_UNAVAILABLE" in output


@respx.mock
def test_show_rejects_an_unknown_candidate(tmp_path):
    directory, _ = init_search(tmp_path)

    output = invoke("search", "show", directory, "c-unknown", code=1, as_json=False)

    assert "c-unknown" in output


@respx.mock
def test_show_prints_tables_by_default(tmp_path):
    directory, (_first, second) = init_search(tmp_path)
    mock_environment(FakeEvaluationServer())
    respx.post(URL + PREVIEW_PATH).mock(
        side_effect=lambda request: httpx.Response(
            200, json=fake_preview(json.loads(request.content))
        )
    )

    output = invoke("search", "show", directory, second, as_json=False)

    assert second in output
    assert "はじめの行動順" in output
    assert "1100.5" in output and "1100" in output
    assert "既定値" in output
    assert "環境: 今のサーバー" in output


@respx.mock
def test_show_marks_a_selection_made_at_the_opening(tmp_path):
    directory, (_first, second) = init_search(tmp_path)
    mock_environment(FakeEvaluationServer())

    def with_opening_memory(request):
        preview = fake_preview(json.loads(request.content))
        preview["targetResolutions"] = [
            {
                "ownerKind": "MEMORY",
                "side": "ALLY",
                "memoryDefinitionId": "MEM_A",
                "memoryIndex": 0,
                "sequence": "TRIGGERED_EFFECT",
                "triggeredEffectIndex": 0,
                "targetBindingId": "TGT_SLOWEST_ALLY",
                "orderKeys": ["SLOWEST"],
                "contextDependent": False,
                "candidateUnitIds": ["ally:1"],
                "selectedUnitIds": ["ally:1"],
                "fallbackDepth": 0,
                "effectActionDefinitionIds": ["ACT_SPEED_UP"],
                "openingSelections": [
                    {
                        "turnNumber": 0,
                        "selectedUnitIds": ["ally:2"],
                        "candidateUnitIds": ["ally:2", "ally:1"],
                        "fallbackDepth": 0,
                    }
                ],
            },
            {
                "ownerKind": "MEMORY",
                "side": "ALLY",
                "memoryDefinitionId": "MEM_A",
                "memoryIndex": 0,
                "sequence": "TRIGGERED_EFFECT",
                "triggeredEffectIndex": 1,
                "targetBindingId": "TGT_FASTEST_ALLY",
                "orderKeys": ["FASTEST"],
                "contextDependent": False,
                "candidateUnitIds": ["ally:1"],
                "selectedUnitIds": ["ally:1"],
                "fallbackDepth": 0,
                "effectActionDefinitionIds": [],
                "openingSelections": [],
            },
        ]
        return httpx.Response(200, json=preview)

    respx.post(URL + PREVIEW_PATH).mock(side_effect=with_opening_memory)

    output = invoke("search", "show", directory, second, as_json=False)

    assert "開始時に発動済み" in output
    assert "最初の行動の直前" in output


@respx.mock
def test_show_accepts_a_label_in_place_of_a_candidate_id(tmp_path):
    directory, (first, second) = init_search(tmp_path)
    mock_environment(FakeEvaluationServer())
    respx.post(URL + PREVIEW_PATH).mock(
        side_effect=lambda request: httpx.Response(
            200, json=fake_preview(json.loads(request.content))
        )
    )

    # 起点の候補には編成IDがラベルとして付いている。
    shown = invoke("search", "show", directory, "second", first, "--format", "json")

    assert [entry["candidateId"] for entry in shown["candidates"]] == [second, first]
    output = invoke("search", "show", directory, "nobody", code=1, as_json=False)
    assert "nobody" in output
