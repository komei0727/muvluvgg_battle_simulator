"""付与先一致率: 試行を詳細再生し、選ばれた相手を数えて探索ディレクトリへ残す。"""

import json
from pathlib import Path

import httpx
import pytest
import respx
from typer.testing import CliRunner

from exercise_lab.cli import app
from exercise_lab.search_target_rate import count_selections
from exercise_lab.search_target_rate_table import percentage, rate_text
from mlgg_lab_common.api.preview import EVALUATION_ENVIRONMENT_PATH, EXERCISE_PREVIEW_PATH
from mlgg_lab_common.inputs.catalog import CATALOG_PATH
from mlgg_lab_common.testing import FakeEvaluationServer
from rate_limit import limit

URL = "http://localhost:3000"
EVALUATION_PATH = "/api/v1/tactical-exercise-evaluations"
SIMULATION_PATH = "/api/v1/tactical-exercises"
ROSTER = {
    "ally:1": "UNIT_A",
    "ally:2": "UNIT_B",
    "ally:3": "UNIT_C",
    "enemy:1": "UNIT_E",
}


# -- ログの組み立て ------------------------------------------------------------


def selected(source, skill, **bindings):
    """AS・EX・PS の対象確定。`bindings` は 指定ID=選ばれた戦闘ユニットIDの並び。"""
    return {
        "type": "TARGETS_SELECTED",
        "sourceUnitId": source,
        "details": {"skillDefinitionId": skill, "bindings": chosen(bindings)},
    }


def memory_selected(memory, index, **bindings):
    return {
        "type": "TARGETS_SELECTED",
        "sourceSide": "ALLY",
        "details": {
            "memoryDefinitionId": memory,
            "triggeredEffectIndex": index,
            "bindings": chosen(bindings),
        },
    }


def chosen(bindings):
    return [
        {"targetBindingId": name, "selectedTargetUnitIds": targets}
        for name, targets in bindings.items()
    ]


def activated(source, skill):
    return {
        "type": "PASSIVE_ACTIVATED",
        "sourceUnitId": source,
        "details": {"actorUnitId": source, "skillDefinitionId": skill},
    }


def triggered(memory, index):
    return {
        "type": "MEMORY_TRIGGERED",
        "sourceSide": "ALLY",
        "details": {
            "memoryDefinitionId": memory,
            "triggeredEffectIndex": index,
            "sourceSide": "ALLY",
        },
    }


def trace(events, roster=ROSTER):
    return {
        "initialState": {
            "units": [
                {
                    "battleUnitId": uid,
                    "unitDefinitionId": definition,
                    "side": "ENEMY" if uid.startswith("enemy:") else "ALLY",
                }
                for uid, definition in roster.items()
            ]
        },
        "events": [
            event | {"sequence": number, "turnNumber": 1} for number, event in enumerate(events, 1)
        ],
    }


# -- 1試行の集計 ----------------------------------------------------------------


def test_an_active_skill_is_counted_per_binding():
    rows = count_selections(
        trace(
            [
                selected("ally:2", "SKL_B_EX", TGT_HIGH=["ally:1"], TGT_LOW=["ally:3"]),
                selected("ally:2", "SKL_B_EX", TGT_HIGH=["ally:1"], TGT_LOW=["ally:2"]),
            ]
        )
    )

    assert rows == [
        {
            "side": "ALLY",
            "owner": "UNIT_B",
            "source": "SKL_B_EX",
            "triggeredEffectIndex": None,
            "activations": None,
            "selections": [
                {"binding": "TGT_HIGH", "targets": ["UNIT_A"], "count": 2},
                {"binding": "TGT_LOW", "targets": ["UNIT_B"], "count": 1},
                {"binding": "TGT_LOW", "targets": ["UNIT_C"], "count": 1},
            ],
        }
    ]


def test_passives_and_memories_also_count_their_activations():
    rows = count_selections(
        trace(
            [
                memory_selected("MEM_A", 1, TGT_SLOW=["ally:3"]),
                triggered("MEM_A", 1),
                activated("ally:2", "SKL_B_PS1"),
                selected("ally:2", "SKL_B_PS1", TGT_TOP=["ally:1"]),
                # 発動直後の連鎖で使用者が倒れ、相手を選ばずに終わった発動。
                activated("ally:2", "SKL_B_PS1"),
            ]
        )
    )

    by_source = {row["source"]: row for row in rows}
    passive, memory = by_source["SKL_B_PS1"], by_source["MEM_A"]
    assert passive["activations"] == 2
    assert passive["selections"] == [{"binding": "TGT_TOP", "targets": ["UNIT_A"], "count": 1}]
    assert (memory["owner"], memory["triggeredEffectIndex"]) == ("MEM_A", 1)
    assert memory["activations"] == 1
    assert memory["selections"] == [{"binding": "TGT_SLOW", "targets": ["UNIT_C"], "count": 1}]


def test_the_same_unit_in_two_slots_is_one_target():
    roster = ROSTER | {"ally:3": "UNIT_A"}

    [row] = count_selections(
        trace([selected("ally:2", "SKL_B_EX", TGT_TWO=["ally:3", "ally:1"])], roster)
    )

    assert row["selections"] == [{"binding": "TGT_TWO", "targets": ["UNIT_A"], "count": 1}]


# -- 表示の書き方 ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("hits", "total", "expected"),
    [(131, 143, "92%"), (0, 5, "0%"), (5, 5, "100%"), (999, 1000, "99%"), (1, 1000, "1%")],
)
def test_the_percentage_never_rounds_to_all_or_nothing(hits, total, expected):
    assert percentage(hits, total) == expected


def test_the_rate_is_always_written_with_the_counts_and_the_runs():
    row = {"status": "COUNTED", "to": ["UNIT_A"], "hits": 131, "total": 143, "unknown": 0}

    assert rate_text(row, 8) == "92%（131/143、8試行）"
    assert rate_text(row | {"unknown": 3}, 8) == "92%（131/143、8試行、不明3）"
    assert rate_text({"status": "NOT_ACTIVATED"}, 8) == "発動なし（8試行）"
    assert rate_text({"status": "NOT_RECORDED"}, 8) == "発動なしか相手なし（8試行）"
    assert rate_text({"status": "UNDETERMINED"}, 8) == "相手なし・不明のみ（8試行）"
    assert rate_text({"status": "NOT_APPLICABLE"}, 8) == "対象外"


# -- コマンド -------------------------------------------------------------------


def invoke(*args, payload=None, code=0):
    result = CliRunner().invoke(
        app,
        list(map(str, args)),
        input=None if payload is None else json.dumps(payload),
        env={"COLUMNS": "250"},
    )
    assert result.exit_code == code, (result.output, result.exception)
    return result


def selector(source, binding, **extra):
    """プレビューの、能力値で対象を選ぶ指定。`source` は (所有者の戦闘ユニットID, スキル)。"""
    owner, skill = source
    return {
        "ownerKind": "UNIT",
        "side": "ENEMY" if owner.startswith("enemy:") else "ALLY",
        "battleUnitId": owner,
        "skillDefinitionId": skill,
        "skillType": "PS",
        "sequence": "RESOLUTION",
        "targetBindingId": binding,
        "orderKeys": ["HIGHEST_ATTACK"],
        "contextDependent": True,
        "effectActionDefinitionIds": [],
        "openingSelections": [],
    } | extra


def fake_preview(payload):
    units = [
        {"battleUnitId": f"ally:{number}", "unitDefinitionId": unit["unitDefinitionId"]}
        for number, unit in enumerate(payload["allyFormation"]["units"], 1)
    ]
    selectors = []
    for unit in units:
        if unit["unitDefinitionId"] == "UNIT_B":
            selectors += [
                selector((unit["battleUnitId"], "SKL_B_PS1"), "TGT_TOP"),
                selector((unit["battleUnitId"], "SKL_B_EX"), "TGT_HIGH"),
                selector((unit["battleUnitId"], "SKL_B_EX"), "TGT_LOW"),
                selector((unit["battleUnitId"], "SKL_B_AS9"), "TGT_NEVER"),
            ]
        if unit["unitDefinitionId"] == "UNIT_D":
            selectors.append(selector((unit["battleUnitId"], "SKL_D_AS1"), "TGT_TOP"))
    units.append({"battleUnitId": "enemy:1", "unitDefinitionId": "UNIT_E"})
    selectors.append(selector(("enemy:1", "SKL_E_AS1"), "TGT_WEAK"))
    definitions = {unit["battleUnitId"]: unit["unitDefinitionId"] for unit in units}
    selectors = [row | {"unitDefinitionId": definitions[row["battleUnitId"]]} for row in selectors]
    selectors += [
        {
            "ownerKind": "MEMORY",
            "side": "ALLY",
            "memoryDefinitionId": memory,
            "memoryIndex": index,
            "sequence": "TRIGGERED_EFFECT",
            "triggeredEffectIndex": 0,
            "targetBindingId": "TGT_SLOW",
            "orderKeys": ["SLOWEST"],
            "contextDependent": True,
            "effectActionDefinitionIds": [],
            "openingSelections": [],
        }
        for index, memory in enumerate(payload["allyFormation"]["memoryDefinitionIds"])
        if memory == "MEM_A"
    ]
    return {
        "schemaVersion": 1,
        "catalogRevision": "cat-1",
        "turnNumber": 1,
        "units": [
            unit
            | {
                "side": "ENEMY" if unit["battleUnitId"].startswith("enemy:") else "ALLY",
                "formationPosition": {"column": 0, "row": "FRONT"},
                "hp": {"current": 1, "maximum": 1},
                "combatStats": {"attack": 1, "defense": 1, "actionSpeed": 1.0},
                "effects": [],
            }
            for unit in units
        ],
        "actionQueue": [],
        "targetResolutions": selectors,
    }


def battle_events(run_index):
    """UNIT_B の攻撃力が偶数番の試行だけで抜かれる戦闘。"""
    top = "ally:1" if run_index % 2 else "ally:2"
    return [
        memory_selected("MEM_A", 0, TGT_SLOW=["ally:2"]),
        triggered("MEM_A", 0),
        activated("ally:2", "SKL_B_PS1"),
        selected("ally:2", "SKL_B_PS1", TGT_TOP=["ally:1"]),
        activated("ally:2", "SKL_B_PS1"),
        selected("ally:2", "SKL_B_PS1", TGT_TOP=[top]),
        activated("ally:2", "SKL_B_PS1"),
        selected("ally:2", "SKL_B_EX", TGT_HIGH=["ally:1"], TGT_LOW=[]),
        selected("enemy:1", "SKL_E_AS1", TGT_WEAK=["ally:1"]),
    ]


class Api:
    def __init__(self, router):
        self.router = router
        self.server = FakeEvaluationServer()
        self.score_shift = 0
        self.events = battle_events
        self.replayed: list[int] = []
        self.previews = router.post(URL + EXERCISE_PREVIEW_PATH).mock(
            side_effect=lambda request: httpx.Response(
                200, json=fake_preview(json.loads(request.content))
            )
        )
        router.post(URL + EVALUATION_PATH).mock(
            side_effect=lambda request: httpx.Response(
                200, content=self._evaluate(json.loads(request.content))
            )
        )
        router.post(URL + SIMULATION_PATH).mock(side_effect=self._replay)
        router.get(URL + EVALUATION_ENVIRONMENT_PATH).mock(
            side_effect=lambda request: httpx.Response(
                200,
                json={
                    "catalogRevision": self.server.catalog_revision,
                    "engineRevision": self.server.engine_revision,
                    "seedDerivationVersion": self.server.seed_derivation_version,
                },
            )
        )
        router.get(URL + CATALOG_PATH).respond(
            200,
            json={
                "catalogRevision": "cat-1",
                "units": [
                    {
                        "unitDefinitionId": uid,
                        "displayName": uid,
                        "category": "EXERCISE_ENEMY" if uid == "UNIT_E" else "PLAYABLE",
                    }
                    for uid in ("UNIT_A", "UNIT_B", "UNIT_D", "UNIT_E")
                ],
                "memories": [
                    {"memoryDefinitionId": mid, "displayName": mid} for mid in ("MEM_A", "MEM_Z")
                ],
            },
        )

    def _events(self, run_index):
        # 再生の照合は詳細イベントが1件以上あることも見る。
        return [{"type": "TURN_STARTED", "details": {}}, *self.events(run_index)]

    def _evaluate(self, payload):
        return self.server.post_json(EVALUATION_PATH, payload).body

    def _replay(self, request):
        payload = json.loads(request.content)
        spec = payload["replay"]
        if spec["expectedEngineRevision"] != self.server.engine_revision:
            return httpx.Response(
                422,
                json={
                    "error": {
                        "code": "INVALID_COMMAND",
                        "message": "environment mismatch",
                        "violations": [{"path": "/replay/expectedEngineRevision"}],
                    }
                },
            )
        self.replayed.append(spec["runIndex"])
        formations = {key: payload[key] for key in ("allyFormation", "enemyFormation")}
        case = formations | {"caseId": "replay", "runIndices": [spec["runIndex"]]}
        saved = json.loads(self._evaluate({"seed": spec["seed"], "cases": [case]}))
        run = saved["cases"][0]["runs"][0]
        result = {key: run[key] for key in ("totalScore", "breakCount", "completedTurn")} | {
            "completionReason": run["completionReason"]
        }
        result["totalScore"] += self.score_shift
        return httpx.Response(
            200,
            json={
                "result": result,
                "catalogRevision": self.server.catalog_revision,
                "stateTransitions": [],
                **trace(self._events(spec["runIndex"])),
            },
        )


@pytest.fixture
def api():
    with respx.mock(assert_all_called=False) as router:
        yield Api(router)


TOP_TO_A = {
    "id": "top-to-a",
    "owner": "UNIT_B",
    "skill": "SKL_B_PS1",
    "to": ["UNIT_A"],
    "required": False,
}
SLOW_TO_A = {"id": "slow-to-a", "owner": "MEM_A", "to": ["UNIT_A"], "required": False}
NEVER = TOP_TO_A | {"id": "never", "skill": "SKL_B_AS9"}
OF_D = TOP_TO_A | {"id": "of-d", "owner": "UNIT_D", "skill": "SKL_D_AS1"}
ENEMY = {
    "id": "enemy-hits-b",
    "owner": "UNIT_E",
    "side": "ENEMY",
    "skill": "SKL_E_AS1",
    "to": ["UNIT_B"],
    "required": False,
}


def searched(tmp_path: Path, *targeting) -> str:
    """起点 team とメモリー違いの other を、それぞれ4試行評価した探索。"""
    inputs = tmp_path / "inputs"
    inputs.mkdir(parents=True)
    for name, memory in (("team", "MEM_A"), ("other", "MEM_Z")):
        (inputs / f"{name}.yaml").write_text(
            "units:\n"
            "  - { unitDefinitionId: UNIT_A, position: { column: 0, row: FRONT } }\n"
            "  - { unitDefinitionId: UNIT_B, position: { column: 1, row: REAR } }\n"
            f"memoryDefinitionIds: [{memory}]\n",
            encoding="utf-8",
        )
    config = tmp_path / "evaluation.yaml"
    config.write_text(
        f"""\
enemy: {{ unitDefinitionId: UNIT_E, position: {{ column: 1, row: FRONT }} }}
starts: [team, other]
inputs: {{ formationsDir: inputs }}
moves: {{ replaceUnits: true, replaceMemories: true }}
space: {{ unitPool: [UNIT_A, UNIT_B, UNIT_D], memoryPool: [MEM_A, MEM_Z] }}
objective: {{ metric: EXPECTED_DAILY_BEST, bestOf: 2 }}
trials: {{ screeningRuns: 4, finalists: 1, confirmationRuns: 2, confirmationSeed: holdout }}
execution: {{ candidateSeed: gen, battleSeed: pilot, budget: {{ maxSubmittedRuns: 40 }} }}
output: {{ searchesDir: searches }}
constraints: {json.dumps({"targeting": list(targeting)})}
""",
        encoding="utf-8",
    )
    directory = json.loads(invoke("search", "init", config).stdout)["searchDir"]
    invoke(
        "search", "round", directory, "-",
        payload={"id": "pilot", "candidateIds": ["team", "other"], "runs": 4},
    )  # fmt: skip
    return directory


def tally(directory, *args, code=0):
    result = invoke("search", "target-rate", directory, *args, "--format", "json", code=code)
    return json.loads(result.stdout) if code == 0 else result.output


def rates(entry):
    return {row["id"] or f"{row['source']} {row['binding']}": row for row in entry["rates"]}


def test_every_targeting_constraint_is_counted_from_the_replayed_trials(tmp_path, api):
    directory = searched(tmp_path, TOP_TO_A, SLOW_TO_A, NEVER, OF_D, ENEMY)
    before = json.loads(invoke("search", "status", directory).stdout)["budget"]

    result = tally(directory, "--candidate", "team", "--runs", 3)

    assert (result["phase"], result["seed"]) == ("screening", "pilot")
    [entry] = result["candidates"]
    assert (entry["labels"], entry["runs"], entry["runIndices"]) == (["team"], 3, [0, 1, 2])
    rows = rates(entry)
    # 試行ごとに A、A か B、選ばれず終わった発動が1回ずつ。試行1だけ2回目も A。
    top = rows["top-to-a"]
    assert (top["status"], top["hits"], top["total"], top["unknown"]) == ("COUNTED", 4, 6, 3)
    assert top["rate"] == pytest.approx(4 / 6)
    assert top["targets"] == [
        {"unitDefinitionId": "UNIT_A", "count": 4},
        {"unitDefinitionId": "UNIT_B", "count": 2},
    ]
    assert (top["binding"], top["required"]) == ("TGT_TOP", False)
    slow = rows["slow-to-a"]
    assert (slow["hits"], slow["total"], slow["rate"]) == (0, 3, 0)
    assert rows["enemy-hits-b"]["targets"] == [{"unitDefinitionId": "UNIT_A", "count": 3}]
    never = rows["never"]
    assert (never["status"], never["rate"], never["targets"]) == ("NOT_ACTIVATED", None, [])
    assert rows["of-d"]["status"] == "NOT_APPLICABLE"

    # 再生は評価の試行ではなく、トレースも残さない。
    assert json.loads(invoke("search", "status", directory).stdout)["budget"] == before
    assert not (Path(directory) / "traces").exists()


def test_replays_wait_for_the_call_limit_and_count_the_same(tmp_path, api, slept):
    expected = tally(searched(tmp_path / "free", TOP_TO_A), "--candidate", "team")
    directory = searched(tmp_path / "limited", TOP_TO_A)
    refused = limit(api.router)

    result = tally(directory, "--candidate", "team")

    assert result == expected
    assert SIMULATION_PATH in refused
    assert slept == [10.0] * len(refused)


def test_a_binding_outside_the_constraints_can_be_watched(tmp_path, api):
    directory = searched(tmp_path)

    result = tally(
        directory, "--candidate", "team", "--runs", 2,
        "--binding", "SKL_B_EX", "--binding", "MEM_A:TGT_SLOW",
    )  # fmt: skip

    rows = rates(result["candidates"][0])
    assert list(rows) == ["SKL_B_EX TGT_HIGH", "SKL_B_EX TGT_LOW", "MEM_A TGT_SLOW"]
    high, low = rows["SKL_B_EX TGT_HIGH"], rows["SKL_B_EX TGT_LOW"]
    assert (high["to"], high["hits"], high["rate"], high["total"]) == (None, None, None, 2)
    assert high["targets"] == [{"unitDefinitionId": "UNIT_A", "count": 2}]
    # 選べる相手がいなかった回は分母に入れない。
    assert (low["status"], low["total"], low["noTarget"]) == ("UNDETERMINED", 0, 2)


def test_a_tallied_trial_is_not_replayed_again_even_for_another_binding(tmp_path, api):
    directory = searched(tmp_path, TOP_TO_A)
    tally(directory, "--candidate", "team", "--runs", 2)
    previews = api.previews.call_count
    assert api.replayed == [0, 1]

    result = tally(directory, "--candidate", "team", "--runs", 3, "--binding", "SKL_B_EX:TGT_HIGH")

    assert api.replayed == [0, 1, 2]
    assert api.previews.call_count == previews
    assert result["candidates"][0]["replayedRunIndices"] == [2]
    assert rates(result["candidates"][0])["SKL_B_EX TGT_HIGH"]["total"] == 3


def test_fewer_completed_trials_than_asked_are_counted_with_a_note(tmp_path, api):
    directory = searched(tmp_path, TOP_TO_A)

    result = tally(directory, "--candidate", "team")

    assert result["candidates"][0]["runs"] == 4
    [note] = result["notes"]
    assert "4試行" in note["message"] and "8" in note["message"]


def test_a_trial_that_replays_differently_stops_and_keeps_the_earlier_tallies(tmp_path, api):
    directory = searched(tmp_path, TOP_TO_A)
    tally(directory, "--candidate", "team", "--runs", 1)
    api.server.engine_revision = "eng-2"
    api.score_shift = 1

    output = tally(directory, "--candidate", "team", "--runs", 2, code=1)

    assert "一致しない" in output and "eng-2" in output
    # 集計済みの試行は再生せずに読める。
    assert tally(directory, "--candidate", "team", "--runs", 1)["candidates"][0]["runs"] == 1


def test_a_changed_environment_stays_noted_after_the_tally_is_saved(tmp_path, api):
    directory = searched(tmp_path, TOP_TO_A)
    tally(directory, "--candidate", "team", "--runs", 1)
    api.server.engine_revision = "eng-2"

    first = tally(directory, "--candidate", "team", "--runs", 3)
    again = tally(directory, "--candidate", "team", "--runs", 3)

    assert api.replayed == [0, 1, 2]
    difference = "engineRevision: 'eng-1' → 'eng-2'"
    for result in (first, again):
        [entry] = result["candidates"]
        assert entry["environmentChanges"] == [{"runIndices": [1, 2], "differences": [difference]}]
        [note] = result["notes"]
        assert note["kind"] == "ENVIRONMENT_CHANGED"
        assert "team 2試行" in note["message"] and difference in note["message"]
        assert "相手まで同じとは限らない" in note["message"]
    # 同じ環境で再生した試行だけを数えるなら、注意は要らない。
    only_same = tally(directory, "--candidate", "team", "--runs", 1)
    assert (only_same["notes"], only_same["candidates"][0]["environmentChanges"]) == ([], [])

    args = ("compare", directory, "--baseline", "team", "--format")
    for form in ("table", "markdown"):
        # 表の下の注意は表の幅で折り返すので、空白を除いて比べる。
        output = "".join(invoke(*args, form).stdout.split())
        assert "注意:付与先一致率" in output and "".join(difference.split()) in output
    [rate] = json.loads(invoke(*args, "json").stdout)["targetRates"].values()
    assert rate["environmentChanges"] == [{"runIndices": [1, 2], "differences": [difference]}]


def test_a_memory_that_leaves_no_event_may_have_had_no_target(tmp_path, api):
    """メモリーは相手が1人もいないと、発動も対象の確定も記録しない（SCN-BTL-061）。"""
    directory = searched(tmp_path, SLOW_TO_A, NEVER)
    api.events = lambda run_index: []

    result = tally(directory, "--candidate", "team", "--runs", 2)

    rows = rates(result["candidates"][0])
    memory, skill = rows["slow-to-a"], rows["never"]
    assert (memory["status"], memory["noTargetRecorded"]) == ("NOT_RECORDED", False)
    # スキルは相手がいなければ使われないか、空の選択が記録される。
    assert (skill["status"], skill["noTargetRecorded"]) == ("NOT_ACTIVATED", True)
    table = invoke("search", "target-rate", directory, "--candidate", "team", "--runs", 2).stdout
    assert "発動なしか相手なし（2試行）" in table and "0以上" in table
    assert "メモリーは、相手が1人もいなかった回がログに残らない" in table


def test_a_counted_memory_does_not_claim_to_know_the_missing_targets(tmp_path, api):
    directory = searched(tmp_path, SLOW_TO_A)

    output = invoke("search", "target-rate", directory, "--candidate", "team", "--runs", 2).stdout

    assert "0%（0/2、2試行）" in output and "0以上" in output


def test_an_unreadable_tally_says_how_to_start_over_and_an_old_format_is_redone(tmp_path, api):
    directory = searched(tmp_path, TOP_TO_A)
    tally(directory, "--candidate", "team", "--runs", 1)
    [path] = (Path(directory) / "target-rates").iterdir()
    saved = json.loads(path.read_text(encoding="utf-8"))

    path.write_text("{", encoding="utf-8")
    output = tally(directory, "--candidate", "team", "--runs", 1, code=1)
    assert path.name in output and "消せば" in output

    path.write_text(json.dumps(saved | {"formatVersion": 0}), encoding="utf-8")
    tally(directory, "--candidate", "team", "--runs", 1)
    assert api.replayed == [0, 0]
    assert json.loads(path.read_text(encoding="utf-8")) == saved


def test_wrong_requests_stop_before_any_replay(tmp_path, api):
    directory = searched(tmp_path)

    assert "--binding" in tally(directory, "--candidate", "team", code=1)
    unknown = tally(directory, "--candidate", "team", "--binding", "SKL_X", code=1)
    assert "SKL_X" in unknown and "SKL_B_EX" in unknown
    wrong = tally(directory, "--candidate", "team", "--binding", "SKL_B_EX:TGT_X", code=1)
    assert "TGT_HIGH" in wrong
    empty = tally(
        directory, "--candidate", "team", "--binding", "SKL_B_EX",
        "--phase", "confirmation", code=1,
    )  # fmt: skip
    assert "完了した試行が無い" in empty
    assert api.replayed == []


def test_a_binding_only_some_candidates_have_is_not_applicable_to_the_others(tmp_path, api):
    directory = searched(tmp_path)

    result = tally(
        directory, "--candidate", "team", "--candidate", "other",
        "--runs", 1, "--binding", "MEM_A:TGT_SLOW",
    )  # fmt: skip

    statuses = [entry["rates"][0]["status"] for entry in result["candidates"]]
    assert statuses == ["COUNTED", "NOT_APPLICABLE"]


def test_the_table_shows_the_rate_and_each_target(tmp_path, api):
    directory = searched(tmp_path, TOP_TO_A)

    output = invoke(
        "search", "target-rate", directory, "--candidate", "team", "--runs", 2,
        "--binding", "SKL_B_EX:TGT_LOW",
    ).stdout  # fmt: skip

    assert "top-to-a" in output
    assert "75%（3/4、2試行、不明2）" in output
    assert "UNIT_A 3、UNIT_B 1" in output
    assert "SKL_B_EX TGT_LOW" in output


# -- compare の列 ---------------------------------------------------------------


def test_compare_is_unchanged_until_something_is_tallied(tmp_path, api):
    directory = searched(tmp_path, TOP_TO_A)
    args = ("compare", directory, "--baseline", "team")
    before = {
        form: invoke(*args, "--format", form).stdout for form in ("table", "markdown", "json")
    }
    assert all("付与先一致率" not in text for text in before.values())
    assert "targetRates" not in json.loads(before["json"])

    # 制約に書いていない指定だけを集計しても、制約ごとの列に出すものは無い。
    unconstrained = tmp_path / "unconstrained"
    unconstrained.mkdir()
    other = searched(unconstrained)
    tally(other, "--candidate", "team", "--runs", 1, "--binding", "SKL_B_EX")
    assert "付与先一致率" not in invoke("compare", other, "--baseline", "team").stdout


def test_compare_shows_the_rate_only_for_the_tallied_candidates(tmp_path, api):
    directory = searched(tmp_path, TOP_TO_A, SLOW_TO_A)
    plain = json.loads(
        invoke("compare", directory, "--baseline", "team", "--format", "json").stdout
    )
    tally(directory, "--candidate", "team", "--runs", 2)
    sent = len(api.replayed), api.previews.call_count

    markdown = invoke("compare", directory, "--baseline", "team", "--format", "markdown").stdout
    lines = markdown.splitlines()
    assert lines[0].endswith("| 判定 | 付与先一致率 |")
    assert lines[1].endswith("|---|---|")
    top = "top-to-a: 75%（3/4、2試行、不明2）"
    assert lines[2].endswith(f"| 基準 | {top}<br>slow-to-a: 0%（0/2、2試行） |")
    assert lines[3].startswith("| other |") and lines[3].endswith("| — |")

    table = invoke("compare", directory, "--baseline", "team").stdout
    assert "付与先一致率" in table and top in table

    full = json.loads(invoke("compare", directory, "--baseline", "team", "--format", "json").stdout)
    added = full.pop("targetRates")
    assert full == plain
    [(cid, entry)] = added.items()
    assert cid == plain["baselineId"]
    assert entry["runs"] == 2
    assert [row["id"] for row in entry["rates"]] == ["top-to-a", "slow-to-a"]
    # 比較は保存した集計だけを読む。
    assert (len(api.replayed), api.previews.call_count) == sent


def test_compare_reads_only_the_tallies_of_its_phase(tmp_path, api):
    directory = searched(tmp_path, TOP_TO_A)
    tally(directory, "--candidate", "team", "--runs", 2)

    output = invoke("compare", directory, "--baseline", "team", "--phase", "confirmation").stdout

    assert "付与先一致率" not in output


def test_the_report_lists_the_saved_rates_with_who_was_picked(tmp_path, api):
    directory = searched(tmp_path, TOP_TO_A)
    before = invoke("search", "report", directory, "--baseline", "team", "--dry-run").stdout
    tally(directory, "--candidate", "team", "--runs", 2)

    text = invoke("search", "report", directory, "--baseline", "team", "--dry-run").stdout

    assert "### 付与先一致率" not in before
    [row] = [
        line
        for line in text.split("### 付与先一致率")[1].splitlines()
        if line.startswith("| 一次 |")
    ]
    assert "| team | top-to-a | UNIT_A |" in row
    assert "、2試行" in row and "UNIT_B 1" in row
