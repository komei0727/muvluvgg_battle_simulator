"""`search import`: AIの返答を、`search try` に渡せる変更案にする。"""

import json

import pytest
import respx
from total_war_search import CATALOG, FRONT, URL, WinServer, invoke, run, serve, unit, write_config
from typer.testing import CliRunner

from mlgg_lab_common.inputs.catalog import CATALOG_PATH, CatalogUnit
from total_war_lab.cli import app

NAMES = {
    "UNIT_A": "【夏】アオイ",
    "UNIT_B": "ベル",
    "UNIT_C": "クララ＆ダイナ",
    "UNIT_D": "ドロシー",
    "UNIT_E": "エマ",
}
MEMORIES = {"MEM_X": "ゆめ", "MEM_Y": "うた"}
NAMED = CATALOG.model_copy(
    update={
        "units": [
            *(
                u.model_copy(update={"display_name": NAMES.get(u.unit_definition_id, "他")})
                for u in CATALOG.units
            ),
            CatalogUnit(unitDefinitionId="UNIT_G", displayName="他", category="PLAYABLE"),
            # 演習の敵は、元になったユニットと表示名が同じ。
            CatalogUnit(
                unitDefinitionId="UNIT_B_TEX", displayName="ベル", category="EXERCISE_ENEMY"
            ),
        ],
        "memories": [
            m.model_copy(update={"display_name": MEMORIES[m.memory_definition_id]})
            for m in CATALOG.memories
        ],
    }
)


@pytest.fixture
def server():
    with respx.mock:
        found = serve(WinServer(dict.fromkeys(NAMES, 0) | {"UNIT_E": 5, "UNIT_F": 1}))
        body = NAMED.model_dump(mode="json", by_alias=True)
        respx.get(URL + CATALOG_PATH).respond(200, json=body)
        yield found


@pytest.fixture
def directory(tmp_path, server):
    return invoke("search", "init", write_config(tmp_path), "--id", "s")["searchDir"]


def members(*units):
    return [{"unit": name, "position": position} for name, position in units]


def plan(label="速攻", first=None, second=None, memories=("MEM_X",), **extra):
    """起点は、編成1が1体・メモリー1件、編成2が2体・メモリー0件。"""
    return {
        "label": label,
        "reason": "先に動く",
        "formations": [
            {"units": members(*(first or [("UNIT_D", "前衛中央")])), "memories": list(memories)},
            {
                "units": members(*(second or [("UNIT_B", "前衛左"), ("UNIT_C", "後衛右")])),
                "memories": [],
            },
        ],
    } | extra


def answer(*plans):
    body = json.dumps({"plans": list(plans)}, ensure_ascii=False, indent=2)
    return f"狙いは次のとおりです。\n\n```json\n{body}\n```\n\nほかに {{試すなら}} 別案もあります。"


def import_(directory, tmp_path, text, *options, code=0):
    source, out = tmp_path / "answer.md", tmp_path / "proposals.json"
    source.write_text(text, encoding="utf-8")
    options = ("--parent", "team", "--proposals-out", out, *options)
    result = run("search", "import", directory, source, *options)
    assert result.exit_code == code, (result.output, result.exception)
    if not result.stdout.startswith("{"):
        return result.output
    return json.loads(result.stdout), json.loads(out.read_text(encoding="utf-8"))


def test_plans_in_an_answer_can_be_tried(directory, server, tmp_path):
    other = plan("別案", [("UNIT_C", "後衛左")], [("UNIT_A", "前衛左"), ("UNIT_D", "前衛右")])
    result, proposals = import_(directory, tmp_path, answer(plan(), other))

    assert [(p["label"], p["status"], p["problems"]) for p in result["plans"]] == [
        ("速攻", "OK", []),
        ("別案", "OK", []),
    ]
    assert proposals[0]["parent"] == "team" and proposals[0]["note"] == "先に動く"
    # 取り込みは調べるだけで、登録も試行の送信もしない。
    registered = invoke("search", "candidates", directory)["candidates"]
    assert [c["labels"] for c in registered] == [["team"]]
    assert server.executed_runs == 0

    tried = invoke(
        "search", "try", directory, tmp_path / "proposals.json", "--baseline", "team",
        "--round-id", "r1", "--runs", "2", "--format", "json",
    )  # fmt: skip
    assert [p["status"] for p in tried["proposals"]] == ["REGISTERED", "REGISTERED"]
    found = invoke("search", "candidates", directory)["candidates"]
    [first] = [c["candidate"]["formations"] for c in found if c["labels"] == ["速攻"]]
    assert first == [
        {
            "units": [unit("UNIT_D", {"column": 1, "row": "FRONT"})],
            "memoryDefinitionIds": ["MEM_X"],
        },
        {
            "units": [unit("UNIT_B", FRONT), unit("UNIT_C", {"column": 2, "row": "REAR"})],
            "memoryDefinitionIds": [],
        },
    ]


@pytest.mark.parametrize(
    "written",
    ["UNIT_B", "ベル", " ベル ", "ベル（UNIT_B）", "ベル(UNIT_B)", "UNIT_B（ベル）", "unit_b"],
)
def test_names_and_ids_are_both_understood(directory, tmp_path, written):
    second = [(written, "前衛左"), ("クララ&ダイナ", "後衛右")]
    _, [proposal] = import_(directory, tmp_path, answer(plan(second=second, memories=["ゆめ"])))

    units = [u["unitDefinitionId"] for u in proposal["formations"][1]["units"]]
    # 演習の敵の同じ名前とは取り違えない。全角と半角の違いは問わない。
    assert units == ["UNIT_B", "UNIT_C"]
    assert proposal["formations"][0]["memoryDefinitionIds"] == ["MEM_X"]


def test_every_problem_is_reported_and_only_sound_plans_are_written(directory, tmp_path):
    broken = plan(
        "誤り",
        first=[("アオイ", "前衛左")],
        second=[("ベル（UNIT_C）", "前列"), ("エマ", "後衛右")],
        memories=["ゆめのうた"],
    )
    small = plan("少ない", second=[("UNIT_B", "前衛左")])
    text = answer(plan(), broken, small, {"label": "形が違う", "formations": "なし"})

    result, proposals = import_(directory, tmp_path, text, code=1)

    assert [p["label"] for p in proposals] == ["速攻"]
    problems = {p["label"]: p["problems"] for p in result["plans"]}
    assert problems["誤り"] == [
        "編成1: 「アオイ」というユニットは無い（近い名前: 【夏】アオイ（UNIT_A））",
        "編成1: 「ゆめのうた」というメモリーは無い（近い名前: ゆめ（MEM_X）、うた（MEM_Y））",
        "編成2: 「ベル（UNIT_C）」は名前とIDが別のユニットを指している",
        "編成2: 配置「前列」は読めない"
        "（前衛左・前衛中央・前衛右・後衛左・後衛中央・後衛右 のどれか）",
    ]
    assert "数が親と違う" in problems["少ない"][0]
    assert problems["形が違う"]


def test_units_outside_the_range_are_refused_like_any_other_proposal(directory, tmp_path):
    result, proposals = import_(
        directory, tmp_path, answer(plan(first=[("エマ", "前衛左")])), code=1
    )

    assert proposals == []
    assert "UNIT_E" in result["plans"][0]["problems"][0]


def test_a_plan_with_too_few_formations_is_refused(directory, tmp_path):
    short = plan()
    short["formations"].pop()
    result, _ = import_(directory, tmp_path, answer(short), code=1)

    assert result["plans"][0]["problems"] == ["編成の数が違う（親は2、この案は1）"]


def test_labels_can_be_told_apart_by_a_prefix(directory, tmp_path):
    _, [proposal] = import_(directory, tmp_path, answer(plan()), "--label-prefix", "gpt-")
    assert proposal["label"] == "gpt-速攻"


def test_the_same_label_for_two_plans_is_refused(directory, tmp_path):
    twice = answer(plan(), plan(first=[("UNIT_A", "後衛左")]))
    result, _ = import_(directory, tmp_path, twice, code=1)
    assert "速攻" in result["plans"][1]["problems"][0]


def test_an_answer_may_come_from_standard_input(directory, tmp_path):
    out = tmp_path / "new" / "work" / "proposals.json"
    options = ("--parent", "team", "--proposals-out", str(out))
    result = CliRunner().invoke(
        app, ["search", "import", directory, "-", *options], input=answer(plan())
    )
    assert result.exit_code == 0, result.output
    assert [p["label"] for p in json.loads(out.read_text(encoding="utf-8"))] == ["速攻"]


def test_a_name_that_fits_several_entries_has_to_be_an_id(directory, tmp_path):
    # UNIT_F と UNIT_G は同じ表示名を持つ。
    result, _ = import_(directory, tmp_path, answer(plan(first=[("他", "前衛左")])), code=1)
    assert result["plans"][0]["problems"] == [
        "編成1: 「他」は1つに決まらない（UNIT_F、UNIT_G）。IDで書く"
    ]


@pytest.mark.parametrize("blank", ["", " ", "\u3000"])
def test_a_blank_name_is_a_problem_of_its_own_plan(directory, tmp_path, blank):
    broken = plan("空", first=[(blank, "前衛左")], memories=[blank])
    result, proposals = import_(directory, tmp_path, answer(broken, plan()), code=1)

    assert result["plans"][0]["problems"] == [
        "編成1: ユニットの名前が空",
        "編成1: メモリーの名前が空",
    ]
    # ほかの案は取り込める。
    assert [p["label"] for p in proposals] == ["速攻"]


@pytest.mark.parametrize("blank", ["", " ", "\u3000"])
def test_a_plan_without_a_name_is_refused_alone(directory, tmp_path, blank):
    result, proposals = import_(directory, tmp_path, answer(plan(blank), plan()), code=1)

    assert [p["status"] for p in result["plans"]] == ["REJECTED", "OK"]
    assert [p["label"] for p in proposals] == ["速攻"]


def test_only_the_nearest_names_are_suggested(directory, tmp_path):
    result, _ = import_(directory, tmp_path, answer(plan(first=[("UNIT_X", "前衛左")])), code=1)
    [problem] = result["plans"][0]["problems"]
    assert problem.count("（UNIT_") == 3


def test_an_answer_may_be_the_json_alone_or_repeat_it(directory, tmp_path):
    body = json.dumps({"plans": [plan()]}, ensure_ascii=False)
    for text in (body, f"```json\n{body}\n```\n最終案:\n```json\n{body}\n```"):
        result, _ = import_(directory, tmp_path, text)
        assert len(result["plans"]) == 1


@pytest.mark.parametrize(
    ("text", "reason"),
    [
        ("案を思いつきませんでした。", "plans"),
        ('{"plans": []}', "案が1つも無い"),
        ('{"plans": {"label": "速攻"}}', "配列でない"),
        ('```json\n{"plans": [{"label": "途中で\n```', "plans"),
        (answer(plan()) + answer(plan("別の版")), "2つ"),
    ],
)
def test_an_answer_that_cannot_be_read_writes_nothing(directory, tmp_path, text, reason):
    assert reason in import_(directory, tmp_path, text, code=1)
    assert not (tmp_path / "proposals.json").exists()
