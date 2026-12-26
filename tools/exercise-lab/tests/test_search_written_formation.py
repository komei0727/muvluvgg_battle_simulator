"""案を、操作の代わりに変更後の編成（`formation`・`formations`）で書ける。

同じ編成になる操作の列と同じ候補IDになり、弾く理由も同じになる。
"""

import copy
import json

import pytest

import stat_search_engine as engine
from combined_search import CONFIG, FRONT, REAR, SPEED, init, invoke, run, start, unit
from combined_search import write_formation as write
from stat_search_engine import ATTACK_S, CRIT, SPEED_A, order

# -- 複合戦術演習 -----------------------------------------------------------------

TEAMS = {
    "alpha": {
        "units": [unit("UNIT_A"), unit("UNIT_B", REAR)],
        "memoryDefinitionIds": ["MEM_X", "MEM_Y"],
    },
    "bravo": {"units": [unit("UNIT_C"), unit("UNIT_D", REAR)], "memoryDefinitionIds": ["MEM_Y"]},
    "charlie": {"units": [unit("UNIT_E"), unit("UNIT_F", REAR)], "memoryDefinitionIds": ["MEM_Z"]},
}
ALPHA, BRAVO, CHARLIE = TEAMS.values()
MOVES = CONFIG["moves"] | {"reorderFormations": True}
POOL = {
    "unitPool": ["UNIT_A", "UNIT_B", "UNIT_C", "UNIT_D", "UNIT_E", "UNIT_F"],
    "memoryPool": ["MEM_X", "MEM_Y", "MEM_Z"],
}


@pytest.fixture
def teams(workspace):
    for name, body in TEAMS.items():
        write(workspace, name, body)
    return workspace


def create(tmp_path, **changes):
    settings = {"starts": [start("baseline", *TEAMS)], "moves": MOVES, "space": POOL}
    return init(tmp_path, **settings | changes)[0]


def numbered(number, body, **changes):
    return {"formationNumber": number} | copy.deepcopy(body) | changes


def with_units(body, *units):
    return body | {"units": list(units)}


def check(directory, *, code=0, **request):
    payload = {"parent": "baseline"} | request
    [entry] = invoke("search", "propose", directory, "-", "--dry-run", payload=payload, code=code)[
        "proposals"
    ]
    return entry


def slot(formation, index):
    return {"formationNumber": formation, "index": index}


@pytest.mark.parametrize(
    ("operations", "formations"),
    [
        pytest.param(
            [{"kind": "replaceUnit", "unitId": "UNIT_D"} | slot(1, 1),
             {"kind": "replaceUnit", "unitId": "UNIT_B"} | slot(2, 1)],
            [numbered(1, with_units(ALPHA, unit("UNIT_A"), unit("UNIT_D", REAR))),
             numbered(2, with_units(BRAVO, unit("UNIT_C"), unit("UNIT_B", REAR)))],
            id="ユニット",
        ),
        pytest.param(
            [{"kind": "swapPositions", "formationNumber": 2, "first": 0, "second": 1}],
            [numbered(2, with_units(BRAVO, unit("UNIT_C", REAR), unit("UNIT_D", FRONT)))],
            id="配置",
        ),
        pytest.param(
            [{"kind": "swapMemories", "formationNumber": 1, "first": 0, "second": 1},
             {"kind": "replaceMemory", "memoryId": "MEM_X"} | slot(3, 0)],
            [numbered(1, ALPHA, memoryDefinitionIds=["MEM_Y", "MEM_X"]),
             numbered(3, CHARLIE, memoryDefinitionIds=["MEM_X"])],
            id="メモリー",
        ),
        pytest.param(
            [{"kind": "reorderFormations", "order": [3, 1, 2]}],
            [numbered(1, CHARLIE), numbered(2, ALPHA), numbered(3, BRAVO)],
            id="出撃順",
        ),
        pytest.param(
            [{"kind": "swapUnits", "first": slot(1, 1), "second": slot(2, 0)}],
            [numbered(1, with_units(ALPHA, unit("UNIT_A"), unit("UNIT_C", REAR))),
             numbered(2, with_units(BRAVO, unit("UNIT_B"), unit("UNIT_D", REAR)))],
            id="編成間の交換",
        ),
        pytest.param(
            [{"kind": "copyUnit", "source": slot(1, 0), "destination": slot(3, 1)}],
            [numbered(3, with_units(CHARLIE, unit("UNIT_E"), unit("UNIT_A", REAR)))],
            id="再登場",
        ),
    ],
)  # fmt: skip
def test_formations_give_the_same_candidate_as_the_operations(teams, operations, formations):
    directory = create(teams)

    by_operations = check(directory, operations=operations)
    by_formations = check(directory, formations=formations)

    assert by_formations["problems"] == []
    assert by_formations["candidateId"] == by_operations["candidateId"]
    assert by_formations["diff"] == by_operations["diff"]


@pytest.mark.parametrize(
    ("settings", "operation", "formations"),
    [
        pytest.param(
            {"moves": MOVES | {"replaceMemories": False, "reorderMemories": False}},
            {"kind": "replaceMemory", "memoryId": "MEM_X"} | slot(2, 0),
            [numbered(2, BRAVO, memoryDefinitionIds=["MEM_X"])],
            id="許していない変更",
        ),
        pytest.param(
            {"moves": {"reorderMemories": True}},
            {"kind": "reorderFormations", "order": [2, 1, 3]},
            [numbered(1, BRAVO), numbered(2, ALPHA)],
            id="許していない出撃順",
        ),
        pytest.param(
            {},
            {"kind": "replaceUnit", "unitId": "UNIT_OUT"} | slot(1, 0),
            [numbered(1, with_units(ALPHA, unit("UNIT_OUT"), unit("UNIT_B", REAR)))],
            id="プール外のユニット",
        ),
        pytest.param(
            {},
            {"kind": "replaceMemory", "memoryId": "MEM_OUT"} | slot(2, 0),
            [numbered(2, BRAVO, memoryDefinitionIds=["MEM_OUT"])],
            id="プール外のメモリー",
        ),
        pytest.param(
            {"formationSpaces": [
                {"formationNumber": 1, "fixedUnits": [{"unitDefinitionId": "UNIT_A"}]}
            ]},
            {"kind": "replaceUnit", "unitId": "UNIT_F"} | slot(1, 0),
            [numbered(1, with_units(ALPHA, unit("UNIT_F"), unit("UNIT_B", REAR)))],
            id="固定枠",
        ),
        pytest.param(
            {},
            {"kind": "setPositions", "formationNumber": 1, "positions": [FRONT, FRONT]},
            [numbered(1, with_units(ALPHA, unit("UNIT_A"), unit("UNIT_B")))],
            id="配置の重複",
        ),
        pytest.param(
            {},
            {"kind": "setGears", "gears": [SPEED]} | slot(1, 0),
            [numbered(1, with_units(ALPHA, unit("UNIT_A", gears=[SPEED]), unit("UNIT_B", REAR)))],
            id="ギア",
        ),
        pytest.param(
            {},
            {"kind": "replaceMemory", "memoryId": "MEM_X"} | slot(4, 0),
            [numbered(4, BRAVO)],
            id="無い編成番号",
        ),
    ],
)  # fmt: skip
def test_formations_are_refused_for_the_same_reason(teams, settings, operation, formations):
    directory = create(teams, **settings)

    by_operations = check(directory, operations=[operation], code=1)
    by_formations = check(directory, formations=formations, code=1)

    assert by_formations["problems"] == by_operations["problems"] != []


def test_a_change_reachable_only_without_reordering_uses_the_allowed_operations(teams):
    """出撃順を変えられない探索でも、ユニットとメモリーの差し替えだけで作れるなら通す。"""
    directory = create(teams, moves=CONFIG["moves"])

    entry = check(directory, formations=[numbered(2, CHARLIE), numbered(3, BRAVO)])

    assert entry["problems"] == []


@pytest.mark.parametrize(
    ("formations", "expected"),
    [
        pytest.param(
            [numbered(1, with_units(ALPHA, unit("UNIT_A")))], "ユニットかメモリーの数", id="人数"
        ),
        pytest.param([numbered(2, BRAVO)], "変更が無い", id="変更なし"),
    ],
)
def test_formations_that_no_operation_can_make_are_explained(teams, formations, expected):
    entry = check(create(teams), formations=formations, code=1)

    assert expected in entry["problems"][0]


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"formation": ALPHA},
        {"operations": [{"kind": "swapFormations", "formationNumbers": [1, 2]}],
         "formations": [numbered(1, BRAVO)]},
        {"formations": [numbered(1, BRAVO), numbered(1, CHARLIE)]},
        {"formations": [{"formationNumber": 1, "units": BRAVO["units"]}]},
        {"formations": [BRAVO]},
        {"formations": []},
    ],
    ids=["どれも無い", "戦術演習の形", "両方", "番号の重複", "メモリーの省略", "番号の省略", "空"],
)  # fmt: skip
def test_a_malformed_request_registers_nothing(teams, body):
    directory = create(teams)

    result = run("search", "propose", directory, "-", payload={"parent": "baseline"} | body)

    assert result.exit_code == 1, result.output
    assert len(invoke("search", "candidates", directory)["candidates"]) == 1


def test_a_registered_formation_keeps_the_operations_it_stands_for(teams):
    directory = create(teams)
    payload = {
        "parent": "baseline",
        "label": "替え",
        "formations": [numbered(2, BRAVO, memoryDefinitionIds=["MEM_X"])],
    }

    plan = invoke(
        "search", "plan", directory, "--proposals", "-", "--format", "json", payload=payload
    )
    [entry] = invoke("search", "propose", directory, "-", payload=payload)["proposals"]
    child = check(directory, parent="替え", formations=[numbered(1, CHARLIE), numbered(3, ALPHA)])
    compared = invoke("compare", directory, "--baseline", "baseline", "--json")

    assert [row["name"] for row in plan["screening"]["candidates"]] == ["替え"]
    assert (entry["status"], child["problems"]) == ("REGISTERED", [])
    # 書かなかった編成2は、起点ではなく親のまま。
    assert child["diff"]["formationOrder"] == [3, 2, 1]
    [row] = compared["comparisons"]
    assert row["origins"][0]["operations"] == ["replaceMemory"]


# -- 戦術演習 --------------------------------------------------------------------

OPEN = """\
moves: { replaceUnits: true, moveUnits: true, replaceMemories: true }
space: { unitPool: [UNIT_A, UNIT_B, UNIT_C, UNIT_OUT], memoryPool: [MEM_PLAIN, MEM_SLOW] }
"""
PLACES = {
    "UNIT_A": {"column": 0, "row": "FRONT"},
    "UNIT_B": {"column": 1, "row": "REAR"},
    "UNIT_C": {"column": 2, "row": "REAR"},
}


def team(*units, memory="MEM_PLAIN"):
    return {"units": list(units), "memoryDefinitionIds": [memory]}


def member(uid, place=None, **extra):
    return unit(uid, PLACES[place or uid], **extra)


def exercise(tmp_path, **options):
    defaults = {"memories": "MEM_PLAIN", "settings": OPEN, "start_gears": {"UNIT_B": [CRIT]}}
    return engine.init(tmp_path, {"UNIT_OUT": [SPEED_A]}, **defaults | options)


def judge(directory, *, code=0, **request):
    payload = {"parent": "team"} | request
    result = engine.invoke(
        "search", "propose", directory, "-", "--dry-run", payload=payload, code=code
    )
    [entry] = json.loads(result.stdout)["proposals"]
    return entry


@pytest.mark.parametrize(
    ("operations", "formation"),
    [
        pytest.param(
            [{"kind": "replaceMemory", "index": 0, "memoryId": "MEM_SLOW"}],
            team(member("UNIT_A"), member("UNIT_B"), member("UNIT_C"), memory="MEM_SLOW"),
            id="省いたギアは親のまま",
        ),
        pytest.param(
            [{"kind": "replaceUnit", "index": 1, "unitId": "UNIT_OUT"}],
            team(member("UNIT_A"), member("UNIT_OUT", "UNIT_B"), member("UNIT_C")),
            id="入ったユニットは手持ちのギア",
        ),
        pytest.param(
            [{"kind": "setGears", "index": 1, "gears": None}],
            team(member("UNIT_A"), member("UNIT_B", gears=None), member("UNIT_C")),
            id="nullは手持ちのギアへ戻す",
        ),
        pytest.param(
            [{"kind": "setGears", "index": 0, "gears": [ATTACK_S]}],
            team(member("UNIT_A", gears=[ATTACK_S]), member("UNIT_B"), member("UNIT_C")),
            id="書いたギア",
        ),
        pytest.param(
            [{"kind": "replaceUnit", "index": 0, "unitId": "UNIT_B"},
             {"kind": "setGears", "index": 0, "gears": [CRIT]},
             {"kind": "replaceUnit", "index": 1, "unitId": "UNIT_A"}],
            team(member("UNIT_B", "UNIT_A"), member("UNIT_A", "UNIT_B"), member("UNIT_C")),
            id="枠が変わってもギアはユニットに付く",
        ),
    ],
)  # fmt: skip
def test_a_formation_gives_the_same_candidate_as_the_operations(
    tmp_path, api, operations, formation
):
    directory = exercise(tmp_path)

    by_operations = judge(directory, operations=operations)
    by_formation = judge(directory, formation=formation)

    assert by_formation["problems"] == []
    assert by_formation["candidateId"] == by_operations["candidateId"]
    assert by_formation["diff"] == by_operations["diff"]


def test_formations_are_refused_in_a_single_formation_search(tmp_path, api):
    body = team(member("UNIT_A"), member("UNIT_B"), member("UNIT_C"), memory="MEM_SLOW")

    entry = judge(exercise(tmp_path), formations=[numbered(1, body)], code=1)

    assert "formation" in entry["problems"][0]


def test_repair_returns_the_formation_as_operations(tmp_path, api):
    """MEM_SLOW で崩れる B → C の順を直した案を、そのまま propose へ渡せる。"""
    directory = exercise(tmp_path, statOrder=[order("UNIT_B", "UNIT_C")], start_gears={})
    formation = team(member("UNIT_A"), member("UNIT_B"), member("UNIT_C"), memory="MEM_SLOW")
    output = tmp_path / "repaired.json"

    engine.invoke(
        "search", "repair", directory, "-", "--proposals-out", output,
        payload={"parent": "team", "label": "遅", "formation": formation},
    )  # fmt: skip

    [written] = json.loads(output.read_text(encoding="utf-8"))
    assert written["operations"][0]["kind"] == "replaceMemory"
    assert written["operations"][-1]["kind"] == "setGears"
    result = engine.invoke("search", "propose", directory, output)
    assert json.loads(result.stdout)["proposals"][0]["status"] == "REGISTERED"


def test_repair_reports_a_formation_it_cannot_read_as_operations(tmp_path, api):
    result = engine.invoke(
        "search", "repair", exercise(tmp_path), "-", "--format", "json",
        payload={"parent": "team", "formation": team(member("UNIT_A"))}, code=1,
    )  # fmt: skip

    [row] = json.loads(result.stdout)["proposals"]
    assert (row["status"], row["operations"]) == ("UNREPAIRABLE", [])
    assert "ユニットかメモリーの数" in row["problems"][0]
