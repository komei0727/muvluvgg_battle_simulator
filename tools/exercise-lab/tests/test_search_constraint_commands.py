"""設定に書いた制約を、`search` の各コマンドが評価の前に判定する。"""

import json
from functools import partial
from pathlib import Path

import httpx
import pytest
import respx
from typer.testing import CliRunner

from exercise_lab.cli import app
from mlgg_lab_common.api.preview import EVALUATION_ENVIRONMENT_PATH, EXERCISE_PREVIEW_PATH
from mlgg_lab_common.inputs.catalog import CATALOG_PATH
from mlgg_lab_common.interactive import execute
from mlgg_lab_common.search.runner import run_search
from mlgg_lab_common.testing import FakeEvaluationServer
from rate_limit import limit

URL = "http://localhost:3000"
EVALUATION_PATH = "/api/v1/tactical-exercise-evaluations"
SPEED = {"stat": "ACTION_SPEED", "tier": "III", "grade": "A"}
ATTACK = {"stat": "ATTACK", "tier": "III", "grade": "A"}
UNITS = {
    "UNIT_A": ("アー", "TANK"),
    "UNIT_B": ("ビー", "SUPPORT"),
    "UNIT_C": ("シー", "SUPPORT"),
    "UNIT_D": ("ディー", "CONTROL"),
}
# UNIT_A → UNIT_B の順（速度1100・1090）で、速度ギア1個ごとに20、攻撃ギア1個ごとに100上がる。
BASE_SPEED = {"UNIT_A": 1100.0, "UNIT_B": 1090.0, "UNIT_C": 1080.0, "UNIT_D": 1070.0}
BASE_ATTACK = {"UNIT_A": 1000.0, "UNIT_B": 950.0, "UNIT_C": 900.0, "UNIT_D": 850.0}


def invoke(*args, payload=None, code=0):
    result = CliRunner().invoke(
        app,
        list(map(str, args)),
        input=None if payload is None else json.dumps(payload),
        env={"COLUMNS": "250"},
    )
    assert result.exit_code == code, (result.output, result.exception)
    return result


def resolution(owner, skill, binding, ranked, **extra):
    """攻撃力の高い順（`ranked`）で1体を選ぶ指定。"""
    return {
        "ownerKind": "UNIT",
        "side": owner["side"],
        "battleUnitId": owner["battleUnitId"],
        "unitDefinitionId": owner["unitDefinitionId"],
        "skillDefinitionId": skill,
        "skillType": "PS",
        "sequence": "RESOLUTION",
        "targetBindingId": binding,
        "orderKeys": ["HIGHEST_ATTACK"],
        "contextDependent": False,
        "candidateUnitIds": [u["battleUnitId"] for u in ranked],
        "selectedUnitIds": [ranked[0]["battleUnitId"]],
        "fallbackDepth": 0,
        "candidateValues": [u["combatStats"]["attack"] for u in ranked],
        "candidateValueKey": "HIGHEST_ATTACK",
        "precedingOrderKeys": [],
        "effectActionDefinitionIds": [],
        "openingSelections": [],
    } | extra


def fake_preview(payload):
    """ギアの数で速度と攻撃力が決まる盤面。UNIT_B と UNIT_D だけが対象を選ぶ指定を持つ。"""
    allies = []
    for index, unit in enumerate(payload["allyFormation"]["units"]):
        uid = unit["unitDefinitionId"]
        gears = [g["stat"] for g in unit.get("enhancement", {}).get("gears", [])]
        allies.append(
            {
                "battleUnitId": f"ally:{index + 1}",
                "unitDefinitionId": uid,
                "side": "ALLY",
                "formationPosition": unit["position"],
                "hp": {"current": 100, "maximum": 100},
                "combatStats": {
                    "attack": BASE_ATTACK[uid] + 100 * gears.count("ATTACK"),
                    "defense": 5,
                    "actionSpeed": BASE_SPEED[uid] + 20 * gears.count("ACTION_SPEED"),
                },
                "effects": [],
            }
        )
    enemy = {
        "battleUnitId": "enemy:1",
        "unitDefinitionId": "UNIT_E",
        "side": "ENEMY",
        "formationPosition": payload["enemyFormation"]["units"][0]["position"],
        "hp": {"current": 100, "maximum": 100},
        "combatStats": {"attack": 1, "defense": 1, "actionSpeed": 300.0},
        "effects": [],
    }
    ranked = sorted(allies, key=lambda u: -u["combatStats"]["attack"])
    resolutions = []
    for owner in allies:
        if owner["unitDefinitionId"] == "UNIT_B":
            resolutions += [
                resolution(owner, "SKL_B_PS1", "TGT_TOP", ranked),
                resolution(owner, "SKL_B_PS1", "TGT_WEAK", ranked, orderKeys=["LOWEST_HP_RATIO"]),
            ]
            trigger = resolution(owner, "SKL_B_PS2", "TGT_HIT", ranked, contextDependent=True)
            for key in ("candidateUnitIds", "selectedUnitIds", "candidateValues"):
                del trigger[key]
            resolutions.append(trigger)
        if owner["unitDefinitionId"] == "UNIT_D":
            resolutions.append(resolution(owner, "SKL_D_AS1", "TGT_TOP", ranked))
    resolutions.append(resolution(enemy, "SKL_E_AS1", "TGT_TOP", ranked))
    return {
        "schemaVersion": 1,
        "catalogRevision": "cat-1",
        "turnNumber": 1,
        "units": [*allies, enemy],
        "actionQueue": [
            {
                "battleUnitId": u["battleUnitId"],
                "reservedActionKind": "AS",
                "actionSpeed": u["combatStats"]["actionSpeed"],
            }
            for u in sorted([*allies, enemy], key=lambda u: -u["combatStats"]["actionSpeed"])
        ],
        "targetResolutions": resolutions,
    }


class Api:
    """プレビュー・環境・評価の応答と、送られた内容の記録。"""

    def __init__(self, router):
        self.router = router
        self.server = FakeEvaluationServer()
        self.fail_after = None
        self.previews = router.post(URL + EXERCISE_PREVIEW_PATH).mock(side_effect=self._preview)
        self.evaluations = router.post(URL + EVALUATION_PATH).mock(
            side_effect=lambda request: httpx.Response(
                200,
                content=self.server.post_json(EVALUATION_PATH, json.loads(request.content)).body,
            )
        )
        router.get(URL + EVALUATION_ENVIRONMENT_PATH).respond(
            200,
            json={
                "catalogRevision": self.server.catalog_revision,
                "engineRevision": self.server.engine_revision,
                "seedDerivationVersion": self.server.seed_derivation_version,
            },
        )
        router.get(URL + CATALOG_PATH).respond(
            200,
            json={
                "catalogRevision": "cat-1",
                "units": [
                    {
                        "unitDefinitionId": uid,
                        "displayName": name,
                        "category": "PLAYABLE",
                        "role": role,
                    }
                    for uid, (name, role) in UNITS.items()
                ]
                + [
                    {
                        "unitDefinitionId": "UNIT_E",
                        "displayName": "敵",
                        "category": "EXERCISE_ENEMY",
                        "role": "TANK",
                    }
                ],
                "memories": [
                    {"memoryDefinitionId": mid, "displayName": mid} for mid in ("MEM_A", "MEM_Z")
                ],
            },
        )

    def _preview(self, request):
        if self.fail_after is not None and self.previews.call_count >= self.fail_after:
            raise httpx.ConnectError("refused")
        return httpx.Response(200, json=fake_preview(json.loads(request.content)))


@pytest.fixture
def api():
    with respx.mock(assert_all_called=False) as router:
        yield Api(router)


def init(tmp_path: Path, constraints: str = "", *, code: int = 0):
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
    config = tmp_path / "evaluation.yaml"
    config.write_text(
        f"""\
enemy: {{ unitDefinitionId: UNIT_E, position: {{ column: 1, row: FRONT }} }}
starts: [team]
inputs: {{ formationsDir: inputs }}
moves: {{ replaceUnits: true, moveUnits: true, replaceMemories: true }}
space: {{ unitPool: [UNIT_A, UNIT_B, UNIT_C, UNIT_D], memoryPool: [MEM_A, MEM_Z] }}
gear: {{ mode: ADJUSTABLE }}
trainingOverrides: {{ UNIT_A: {{ level: 300 }} }}
objective: {{ metric: MEAN_SCORE }}
trials: {{ screeningRuns: 2, finalists: 1, confirmationRuns: 2, confirmationSeed: holdout }}
execution: {{ candidateSeed: gen, battleSeed: pilot, budget: {{ maxSubmittedRuns: 40 }} }}
output: {{ searchesDir: searches }}
{constraints}""",
        encoding="utf-8",
    )
    result = invoke("search", "init", config, code=code)
    return json.loads(result.stdout) if code == 0 else result.output


def constraints(**sections):
    return "constraints: " + json.dumps(sections) + "\n"


A_THEN_B = {
    "id": "a-then-b",
    "stat": "ACTION_SPEED",
    "sequence": [["UNIT_A", "UNIT_B"]],
    "wrap": False,
}
B_THEN_A = A_THEN_B | {"id": "b-then-a", "sequence": [["UNIT_B", "UNIT_A"]]}
TO_A = {
    "id": "to-a",
    "owner": "UNIT_B",
    "skill": "SKL_B_PS1",
    "binding": "TGT_TOP",
    "to": ["UNIT_A"],
}


def gears(index, *items):
    return {"kind": "setGears", "index": index, "gears": list(items)}


def proposal(*operations, label="案"):
    return {"parent": "team", "label": label, "operations": list(operations)}


FASTER_B = proposal(gears(1, SPEED), label="速いB")
STRONGER_B = proposal(gears(1, ATTACK), label="強いB")


def rows(entry):
    return {row["id"]: row for row in entry["constraints"]}


# -- 作成 ----------------------------------------------------------------------


def test_init_records_the_constraints_with_the_search(tmp_path, api):
    start = init(
        tmp_path,
        constraints(
            statOrder=[A_THEN_B],
            targeting=[TO_A],
            units=[{"id": "supports", "role": "SUPPORT", "min": 1}],
        ),
    )

    assert not [w for w in start["warnings"] if "制約" in w]
    listed = json.loads(
        invoke(
            "search", "candidates", start["searchDir"], "--parent", "team", "--kind", "unit"
        ).stdout
    )
    # 役割は作成時に Catalog からユニットIDへ展開し、以後は探索に写したものを使う。
    reasons = {row["reason"] for row in listed["rejected"]["reasons"]}
    assert "制約 supports: 役割 SUPPORT から1体以上が要る（今は0体）" in reasons


def test_a_start_that_breaks_the_constraints_is_only_warned_about(tmp_path, api):
    start = init(
        tmp_path,
        constraints(
            statOrder=[B_THEN_A],
            units=[{"id": "need-c", "anyOf": ["UNIT_C"], "min": 1}],
            targeting=[TO_A | {"to": ["UNIT_B"], "required": False}],
        ),
    )

    warned = [w for w in start["warnings"] if "制約" in w]
    assert any(w.startswith("起点 team: 制約 b-then-a: ") for w in warned)
    assert any(w.startswith("起点 team: 制約 need-c: ") for w in warned)
    assert any(w.startswith("起点 team: 制約 to-a（任意）: ") for w in warned)
    # 警告は後から `search status` でも読める。
    status = json.loads(invoke("search", "status", start["searchDir"]).stdout)
    assert status["warnings"] == start["warnings"]


def test_a_selector_that_gears_hardly_move_is_warned_about(tmp_path, api):
    start = init(tmp_path, constraints(targeting=[TO_A | {"binding": "TGT_WEAK"}]))

    [warning] = [w for w in start["warnings"] if "to-a" in w]
    assert "LOWEST_HP_RATIO" in warning and "ギア" in warning


@pytest.mark.parametrize(
    ("sections", "reason"),
    [
        ({"statOrder": [A_THEN_B | {"sequence": [["UNIT_A", "UNIT_Q"]]}]}, "UNIT_Q"),
        ({"targeting": [TO_A | {"owner": "UNIT_Q"}]}, "UNIT_Q"),
        ({"targeting": [TO_A | {"to": ["UNIT_Q"]}]}, "UNIT_Q"),
        ({"targeting": [TO_A | {"side": "ENEMY"}]}, "演習の敵"),
        ({"targeting": [{"id": "x", "owner": "UNIT_B", "to": ["UNIT_A"]}]}, "skill"),
        (
            {"targeting": [{"id": "x", "owner": "MEM_A", "skill": "SKL_B_PS1", "to": ["UNIT_A"]}]},
            "メモリー",
        ),
        ({"units": [{"id": "x", "role": "HEALER", "min": 1}]}, "HEALER"),
        ({"units": [{"id": "x", "anyOf": ["UNIT_Q"], "min": 1}]}, "UNIT_Q"),
    ],
)
def test_wrong_ids_stop_init_before_the_preview(tmp_path, api, sections, reason):
    output = init(tmp_path, constraints(**sections), code=1)

    assert reason in output
    assert api.previews.call_count == 0
    assert not (tmp_path / "searches").exists()


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        ({"skill": "SKL_B_PS9"}, "SKL_B_PS1, SKL_B_PS2"),
        ({"binding": "TGT_NONE"}, "TGT_TOP, TGT_WEAK"),
        ({"binding": None}, "binding を書く"),
        ({"skill": "SKL_B_PS2", "binding": "TGT_HIT"}, "required: false"),
        # 起点にいないユニットの指定も、そのユニットを入れた盤面で確かめる。
        ({"owner": "UNIT_D", "skill": "SKL_D_PS9", "binding": None}, "SKL_D_AS1"),
        ({"owner": "UNIT_C", "skill": "SKL_C_PS1", "binding": None}, "SKL_C_PS1"),
    ],
)
def test_a_selector_that_does_not_exist_stops_init(tmp_path, api, change, reason):
    targeting = {k: v for k, v in (TO_A | change).items() if v is not None}

    output = init(tmp_path, constraints(targeting=[targeting]), code=1)

    assert "to-a" in output and reason in output
    assert not (tmp_path / "searches").exists()


def test_an_owner_outside_every_start_can_be_named(tmp_path, api):
    start = init(
        tmp_path,
        constraints(
            targeting=[{"id": "d", "owner": "UNIT_D", "skill": "SKL_D_AS1", "to": ["UNIT_A"]}]
        ),
    )

    assert not [w for w in start["warnings"] if "制約" in w]


def test_init_stops_when_the_preview_cannot_be_reached(tmp_path, api, slept):
    api.fail_after = 0

    init(tmp_path, constraints(statOrder=[A_THEN_B]), code=1)

    assert not (tmp_path / "searches").exists()


# -- 登録 ----------------------------------------------------------------------


def test_propose_rejects_only_the_candidates_that_break_a_constraint(tmp_path, api):
    directory = init(tmp_path, constraints(statOrder=[A_THEN_B], targeting=[TO_A]))["searchDir"]

    result = json.loads(
        invoke(
            "search",
            "propose",
            directory,
            "-",
            payload=[FASTER_B, STRONGER_B, proposal(gears(0, SPEED), label="速いA")],
            code=1,
        ).stdout
    )

    faster, stronger, kept = result["proposals"]
    assert (faster["status"], stronger["status"], kept["status"]) == (
        "REJECTED",
        "REJECTED",
        "REGISTERED",
    )
    [reason] = faster["problems"]
    assert reason.startswith("制約 a-then-b: ")
    assert reason.endswith("（実際: UNIT_B 1110 → UNIT_A 1100）")
    assert rows(faster)["a-then-b"]["actual"] == "UNIT_B 1110 → UNIT_A 1100"
    assert rows(faster)["to-a"]["status"] == "SATISFIED"
    assert "UNIT_B が選ばれる" in stronger["problems"][0]
    assert rows(kept)["a-then-b"]["margin"] == 30
    assert api.evaluations.call_count == 0


def test_a_dry_run_judges_too(tmp_path, api):
    directory = init(tmp_path, constraints(statOrder=[A_THEN_B]))["searchDir"]

    result = json.loads(
        invoke("search", "propose", directory, "-", "--dry-run", payload=FASTER_B, code=1).stdout
    )

    assert result["proposals"][0]["status"] == "REJECTED"


def test_an_optional_violation_is_shown_but_registered(tmp_path, api):
    directory = init(tmp_path, constraints(targeting=[TO_A | {"required": False}]))["searchDir"]

    [entry] = json.loads(invoke("search", "propose", directory, "-", payload=STRONGER_B).stdout)[
        "proposals"
    ]

    assert entry["status"] == "REGISTERED"
    assert entry["problems"] == []
    assert rows(entry)["to-a"]["status"] == "VIOLATED"


def test_a_candidate_with_other_problems_is_not_previewed(tmp_path, api):
    directory = init(tmp_path, constraints(statOrder=[A_THEN_B]))["searchDir"]
    calls = api.previews.call_count

    [entry] = json.loads(
        invoke(
            "search",
            "propose",
            directory,
            "-",
            payload=proposal({"kind": "replaceUnit", "index": 0, "unitId": "UNIT_Q"}),
            code=1,
        ).stdout
    )["proposals"]

    assert entry["status"] == "REJECTED"
    assert rows(entry)["a-then-b"]["status"] == "NOT_JUDGED"
    assert api.previews.call_count == calls


def test_nothing_is_registered_when_a_later_candidate_cannot_be_judged(tmp_path, api, slept):
    directory = init(tmp_path, constraints(statOrder=[A_THEN_B]))["searchDir"]
    api.fail_after = api.previews.call_count + 1

    invoke(
        "search",
        "propose",
        directory,
        "-",
        payload=[
            proposal(gears(0, SPEED), label="速いA"),
            proposal(gears(0, SPEED, SPEED), label="もっと速いA"),
        ],
        code=1,
    )

    listed = json.loads(invoke("search", "candidates", directory).stdout)["candidates"]
    assert [row["labels"] for row in listed] == [["team"]]


def test_propose_does_not_call_the_api_without_stat_constraints(tmp_path, api):
    directory = init(
        tmp_path, constraints(units=[{"id": "need-b", "anyOf": ["UNIT_B"], "min": 1}])
    )["searchDir"]

    [kept] = json.loads(invoke("search", "propose", directory, "-", payload=FASTER_B).stdout)[
        "proposals"
    ]
    assert rows(kept)["need-b"]["status"] == "SATISFIED"
    dropped = proposal({"kind": "replaceUnit", "index": 1, "unitId": "UNIT_C"}, label="Bなし")
    [entry] = json.loads(
        invoke("search", "propose", directory, "-", payload=dropped, code=1).stdout
    )["proposals"]
    assert entry["problems"] == ["制約 need-b: UNIT_B から1体以上が要る（今は0体）"]
    assert api.previews.call_count == 0


def test_a_search_without_constraints_behaves_as_before(tmp_path, api):
    start = init(tmp_path)
    directory = start["searchDir"]

    [entry] = json.loads(invoke("search", "propose", directory, "-", payload=FASTER_B).stdout)[
        "proposals"
    ]
    invoke(
        "search",
        "round",
        directory,
        "-",
        payload={"id": "r1", "candidateIds": ["team", "速いB"], "runs": 1},
    )

    assert entry["status"] == "REGISTERED"
    assert entry["constraints"] == []
    assert api.previews.call_count == 0
    assert api.evaluations.call_count > 0


# -- ラウンド ------------------------------------------------------------------


def change(entry):
    return {"parentId": entry["parent"], "operations": entry["operations"]}


@pytest.mark.parametrize("flags", [[], ["--dry-run"]])
def test_a_round_with_a_violation_sends_nothing(tmp_path, api, flags):
    directory = init(tmp_path, constraints(statOrder=[A_THEN_B]))["searchDir"]

    output = invoke(
        "search",
        "round",
        directory,
        "-",
        *flags,
        payload={"id": "r1", "candidateIds": ["team"], "proposals": [change(FASTER_B)], "runs": 1},
        code=1,
    ).output

    assert "a-then-b" in output
    assert api.evaluations.call_count == 0
    status = json.loads(invoke("search", "status", directory).stdout)
    assert status["rounds"] == []
    assert status["candidateCount"] == 1


def test_a_round_reports_a_composition_violation_the_same_way(tmp_path, api):
    directory = init(
        tmp_path, constraints(units=[{"id": "need-b", "anyOf": ["UNIT_B"], "min": 1}])
    )["searchDir"]
    dropped = proposal({"kind": "replaceUnit", "index": 1, "unitId": "UNIT_C"})

    output = invoke(
        "search",
        "round",
        directory,
        "-",
        payload={"id": "r1", "proposals": [change(dropped)], "runs": 1},
        code=1,
    ).output

    assert "制約 need-b" in output
    assert api.evaluations.call_count == 0


def test_the_start_is_sent_even_when_it_breaks_the_constraints(tmp_path, api):
    directory = init(tmp_path, constraints(statOrder=[B_THEN_A]))["searchDir"]

    result = json.loads(
        invoke(
            "search",
            "round",
            directory,
            "-",
            payload={
                "id": "r1",
                "candidateIds": ["team"],
                "proposals": [change(FASTER_B)],
                "runs": 1,
            },
        ).stdout
    )

    assert result["execution"]["sentRuns"] == 2


def test_a_round_waits_for_the_limit_and_records_every_evaluation_it_sent(
    tmp_path, api, slept, monkeypatch
):
    """評価の再送は、送信予算を数える実行側だけが行う（通信の口で隠れて送り直さない）。"""
    directory = init(tmp_path, constraints(statOrder=[A_THEN_B]))["searchDir"]
    monkeypatch.setattr(execute, "run_search", partial(run_search, sleep=slept.append))
    refused = limit(api.router, every=2)

    result = json.loads(
        invoke(
            "search",
            "round",
            directory,
            "-",
            payload={"id": "r1", "proposals": [change(proposal(gears(0, SPEED)))], "runs": 1},
        ).stdout
    )

    # 実行環境 → プレビュー（429）→ プレビュー → 評価（429）→ 評価。
    assert refused == [EXERCISE_PREVIEW_PATH, EVALUATION_PATH]
    assert slept == [10.0, 10.0]
    assert result["execution"]["candidates"][0]["sentRuns"] == 2


def test_a_round_stops_when_the_preview_cannot_be_reached(tmp_path, api, slept):
    directory = init(tmp_path, constraints(statOrder=[A_THEN_B]))["searchDir"]
    api.fail_after = api.previews.call_count

    invoke(
        "search",
        "round",
        directory,
        "-",
        payload={"id": "r1", "proposals": [change(proposal(gears(0, SPEED)))], "runs": 1},
        code=1,
    )

    assert api.evaluations.call_count == 0


def test_resending_a_finished_round_does_not_judge_again(tmp_path, api):
    directory = init(tmp_path, constraints(statOrder=[A_THEN_B]))["searchDir"]
    instruction = {"id": "r1", "proposals": [change(proposal(gears(0, SPEED)))], "runs": 1}
    invoke("search", "round", directory, "-", payload=instruction)
    api.fail_after = api.previews.call_count

    invoke("search", "round", directory, "-", payload=instruction)


# -- 列挙・表示 ----------------------------------------------------------------


def test_candidates_says_which_constraints_it_did_not_look_at(tmp_path, api):
    directory = init(
        tmp_path,
        constraints(
            statOrder=[A_THEN_B],
            targeting=[TO_A],
            placement=[{"id": "b-rear", "unit": "UNIT_B", "row": "REAR"}],
        ),
    )["searchDir"]
    calls = api.previews.call_count

    listed = json.loads(
        invoke("search", "candidates", directory, "--parent", "team", "--kind", "placement").stdout
    )

    # UNIT_B を後列に置く配置だけが残る（後列3か所 × 残り5か所 − 今の配置）。
    assert listed["total"] == 14
    assert [row["id"] for row in listed["notJudgedConstraints"]] == ["a-then-b", "to-a"]
    assert "search propose" in listed["notJudgedConstraints"][0]["message"]
    assert api.previews.call_count == calls


def test_show_lists_every_constraint_with_the_real_order_and_target(tmp_path, api):
    directory = init(
        tmp_path,
        constraints(
            statOrder=[B_THEN_A],
            targeting=[
                TO_A,
                {"id": "d", "owner": "UNIT_D", "skill": "SKL_D_AS1", "to": ["UNIT_A"]},
                TO_A
                | {
                    "id": "hit",
                    "skill": "SKL_B_PS2",
                    "binding": "TGT_HIT",
                    "required": False,
                },
            ],
            units=[{"id": "need-b", "anyOf": ["UNIT_B"], "min": 1}],
        ),
    )["searchDir"]

    shown = json.loads(invoke("search", "show", directory, "team", "--format", "json").stdout)
    found = rows(shown["candidates"][0])

    assert {key: row["status"] for key, row in found.items()} == {
        "b-then-a": "VIOLATED",
        "to-a": "SATISFIED",
        "d": "NOT_APPLICABLE",
        "hit": "NOT_JUDGED",
        "need-b": "SATISFIED",
    }
    assert found["b-then-a"]["actual"] == "アー 1100 → ビー 1090"
    assert (found["to-a"]["actual"], found["to-a"]["margin"]) == ("アー（最初の行動の直前）", 50)

    output = invoke("search", "show", directory, "team").output
    for text in ("制約", "違反", "満たす", "対象外", "判定なし", "アー 1100", "→ ビー 1090"):
        assert text in output


def test_show_prints_no_constraint_table_without_constraints(tmp_path, api):
    directory = init(tmp_path)["searchDir"]

    assert "制約" not in invoke("search", "show", directory, "team").output
