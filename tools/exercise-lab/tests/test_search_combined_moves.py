"""複合戦術演習の編成をまたぐ変更: 出撃順の入れ替え・編成間の交換・再登場と、その組み合わせ。"""

import json
from itertools import permutations

import pytest

from combined_search import (
    ATTACK,
    CONFIG,
    FRONT,
    REAR,
    SPEED,
    change,
    failure,
    init,
    invoke,
    run,
    serve,
    start,
    unit,
    write_formation,
)

MOVES = CONFIG["moves"] | {"reorderFormations": True}
POOL = {
    "unitPool": ["UNIT_A", "UNIT_B", "UNIT_C", "UNIT_D", "UNIT_E", "UNIT_F"],
    "memoryPool": ["MEM_X", "MEM_Y", "MEM_Z"],
}
TEAMS = {
    "alpha": (("UNIT_A", "UNIT_B"), ["MEM_X"]),
    "bravo": (("UNIT_C", "UNIT_D"), ["MEM_Y", "MEM_Z"]),
    "charlie": (("UNIT_E", "UNIT_F"), ["MEM_Z"]),
}


@pytest.fixture
def teams(workspace):
    """全員が違うユニットの3編成。どの編成も1枠目が前衛、2枠目が後衛。"""
    for name, ((front, rear), memories) in TEAMS.items():
        write_formation(
            workspace,
            name,
            {"units": [unit(front), unit(rear, REAR)], "memoryDefinitionIds": memories},
        )
    return workspace


def create(tmp_path, *names, **changes):
    names = names or tuple(TEAMS)
    settings = {"starts": [start("baseline", *names)], "moves": MOVES, "space": POOL}
    return init(tmp_path, **settings | changes)[0]


def slot(formation, index, **extra):
    return {"formationNumber": formation, "index": index} | extra


def after_slot(formation, index, origin=None):
    """候補の枠。`origin` は、その編成に対応する元の番号（省くと同じ番号）。"""
    return slot(formation, index, beforeFormationNumber=origin or formation)


def swap(first, second):
    return {"kind": "swapUnits", "first": first, "second": second}


def copy_to(source, destination, **extra):
    return {"kind": "copyUnit", "source": source, "destination": destination} | extra


def reorder(*order):
    return {"kind": "reorderFormations", "order": list(order)}


def swap_formations(first, second):
    return {"kind": "swapFormations", "formationNumbers": [first, second]}


def replace(formation, index, unit_id):
    return {
        "kind": "replaceUnit",
        "formationNumber": formation,
        "index": index,
        "unitId": unit_id,
    }


def memory(formation, index, memory_id):
    return {
        "kind": "replaceMemory",
        "formationNumber": formation,
        "index": index,
        "memoryId": memory_id,
    }


SWAP_BC = swap(slot(1, 1), slot(2, 0))


def propose(directory, *operations, code=0, **extra):
    [entry] = invoke(
        "search", "propose", directory, "-", payload=change(*operations, **extra), code=code
    )["proposals"]
    return entry


def formations_of(directory, reference):
    rows = invoke("search", "candidates", directory)["candidates"]
    [row] = [r for r in rows if reference in (r["candidateId"], *r["labels"])]
    return row["candidate"]["formations"]


def members(formations):
    return [
        [(u["unitDefinitionId"], u["position"]["row"]) for u in formation["units"]]
        for formation in formations
    ]


# -- 操作 ----------------------------------------------------------------------


def test_the_sortie_order_is_changed_by_swapping_or_by_listing_it(teams):
    directory = create(teams)

    swapped = propose(directory, swap_formations(1, 3), label="入れ替え")
    listed = propose(directory, reorder(3, 2, 1))

    assert (swapped["status"], listed["status"]) == ("REGISTERED", "ALREADY_REGISTERED")
    assert listed["candidateId"] == swapped["candidateId"]
    before = formations_of(directory, "baseline")
    assert formations_of(directory, "入れ替え") == [before[2], before[1], before[0]]
    # 編成が丸ごと動いただけなので、ユニットの移動とは数えない。
    assert swapped["diff"] == {"formationOrder": [3, 2, 1], "unitMoves": [], "formations": []}


def test_a_later_operation_uses_the_numbers_after_the_reordering(teams):
    directory = create(teams)

    after = propose(directory, reorder(3, 1, 2), memory(1, 0, "MEM_Y"))
    before = propose(directory, memory(3, 0, "MEM_Y"), reorder(3, 1, 2))

    assert after["candidateId"] == before["candidateId"]
    assert after["diff"] == {
        "formationOrder": [3, 1, 2],
        "unitMoves": [],
        "formations": [
            {
                "formationNumber": 1,
                "beforeFormationNumber": 3,
                "units": [],
                "memories": {"before": ["MEM_Z"], "after": ["MEM_Y"]},
            }
        ],
    }


def test_a_swap_between_formations_leaves_the_rest_unchanged(teams):
    directory = create(teams)

    entry = propose(directory, SWAP_BC, label="BとC")

    before, after = formations_of(directory, "baseline"), formations_of(directory, "BとC")
    # 移った先では、相手のいた枠と配置に入る。
    assert members(after) == [
        [("UNIT_A", "FRONT"), ("UNIT_C", "REAR")],
        [("UNIT_B", "FRONT"), ("UNIT_D", "REAR")],
        [("UNIT_E", "FRONT"), ("UNIT_F", "REAR")],
    ]
    assert after[2] == before[2]
    assert [f["memoryDefinitionIds"] for f in after] == [f["memoryDefinitionIds"] for f in before]
    assert entry["diff"]["formationOrder"] is None
    assert entry["diff"]["unitMoves"] == [
        {
            "kind": "MOVED",
            "unitDefinitionId": "UNIT_B",
            "before": [slot(1, 1)],
            "after": [after_slot(2, 0)],
        },
        {
            "kind": "MOVED",
            "unitDefinitionId": "UNIT_C",
            "before": [slot(2, 0)],
            "after": [after_slot(1, 1)],
        },
    ]
    assert [f["formationNumber"] for f in entry["diff"]["formations"]] == [1, 2]


def test_training_and_gears_move_with_the_unit(teams):
    directory = create(teams)
    server = serve()
    command = {
        "id": "r",
        "runs": 1,
        "candidateIds": ["baseline"],
        "proposals": [{"parentId": "baseline", "operations": [SWAP_BC]}],
    }

    invoke("search", "round", directory, "-", payload=command)

    def trained(case):
        return {
            u["unitDefinitionId"]: u.get("enhancement")
            for formation in case["allyFormations"]
            for u in formation["units"]
        }

    before, after = (trained(case) for case in server.requests[0]["cases"])
    assert after == before
    assert (after["UNIT_B"]["level"], after["UNIT_B"]["gears"]) == (260, [SPEED])
    assert after["UNIT_C"]["level"] == 220


def test_a_reappearance_keeps_the_unit_in_its_formation(teams):
    directory = create(teams)

    entry = propose(directory, copy_to(slot(1, 1), slot(3, 0)), label="Bを再登場")

    after = formations_of(directory, "Bを再登場")
    assert members(after)[0] == [("UNIT_A", "FRONT"), ("UNIT_B", "REAR")]
    assert members(after)[2] == [("UNIT_B", "FRONT"), ("UNIT_F", "REAR")]
    assert entry["diff"]["unitMoves"] == [
        {
            "kind": "REAPPEARED",
            "unitDefinitionId": "UNIT_B",
            "before": [slot(1, 1)],
            "after": [after_slot(1, 1), after_slot(3, 0)],
        }
    ]
    # 元の案から再登場を取りやめる変更も、差分に出る。
    undone = propose(directory, replace(3, 0, "UNIT_E"), parent="Bを再登場")
    assert [(m["kind"], m["unitDefinitionId"]) for m in undone["diff"]["unitMoves"]] == [
        ("WITHDRAWN", "UNIT_B")
    ]


@pytest.mark.parametrize(
    ("first", "second"),
    [
        pytest.param(
            [SWAP_BC], [replace(1, 1, "UNIT_C"), replace(2, 0, "UNIT_B")], id="交換と差し替え"
        ),
        pytest.param([SWAP_BC], [swap(slot(2, 0), slot(1, 1))], id="交換の向き"),
        pytest.param(
            [copy_to(slot(1, 1), slot(3, 0))], [replace(3, 0, "UNIT_B")], id="再登場と差し替え"
        ),
        pytest.param(
            [SWAP_BC, reorder(2, 1, 3)],
            [reorder(2, 1, 3), swap(slot(2, 1), slot(1, 0))],
            id="交換と並べ替えの順",
        ),
    ],
)
def test_the_same_content_is_the_same_candidate(teams, first, second):
    directory = create(teams)

    one, other = (propose(directory, *operations) for operations in (first, second))

    assert (one["status"], other["status"]) == ("REGISTERED", "ALREADY_REGISTERED")
    assert one["candidateId"] == other["candidateId"]


def test_the_positions_after_a_move_may_be_named(teams):
    directory = create(teams)
    middle = {"column": 1, "row": "FRONT"}
    turned = {"kind": "swapPositions", "formationNumber": 2, "first": 0, "second": 1}

    propose(directory, swap(slot(1, 1, position=middle), slot(2, 0)), label="配置つき")
    copied = copy_to(slot(1, 1), slot(3, 0), position=middle)
    propose(directory, copied, label="再登場の配置")

    after = formations_of(directory, "配置つき")
    assert after[1]["units"][0]["position"] == middle
    assert after[0]["units"][1]["position"] == REAR
    assert formations_of(directory, "再登場の配置")[2]["units"][0]["position"] == middle
    # 移った先で埋まっている配置は、違反として理由を返す。
    clash = swap(slot(1, 1, position=REAR), slot(2, 0))
    assert "編成2: 配置" in propose(directory, clash, code=1)["problems"][0]
    cleared = propose(directory, turned, swap(slot(1, 1, position=REAR), slot(2, 0)))
    assert cleared["status"] == "REGISTERED"


@pytest.mark.parametrize(
    ("operation", "expected"),
    [
        (swap(slot(1, 0), slot(1, 1)), "同じ編成"),
        (swap(slot(1, 0), slot(4, 0)), "編成4"),
        (swap(slot(1, 0), slot(2, 5)), "編成2: ユニットの添字 5"),
        (copy_to(slot(1, 0), slot(1, 1)), "同じ編成"),
        (reorder(1, 2), "1〜3"),
        (swap_formations(1, 4), "編成4"),
        (swap_formations(2, 2), "同じ編成"),
    ],
)
def test_a_change_that_cannot_be_made_is_rejected(teams, operation, expected):
    directory = create(teams)

    entry = propose(directory, operation, code=1)

    assert entry["status"] == "REJECTED"
    assert expected in entry["problems"][0]


@pytest.mark.parametrize(
    ("disabled", "operation"),
    [
        ("reorderFormations", reorder(3, 2, 1)),
        ("reorderFormations", swap_formations(1, 2)),
        ("replaceUnits", SWAP_BC),
        ("replaceUnits", copy_to(slot(1, 1), slot(3, 0))),
        ("moveUnits", swap(slot(1, 1, position=FRONT), slot(2, 0))),
        ("moveUnits", copy_to(slot(1, 1), slot(3, 0), position=FRONT)),
    ],
)
def test_the_initial_settings_can_forbid_a_change(teams, disabled, operation):
    directory = create(teams, moves=MOVES | {disabled: False})

    [problem] = propose(directory, operation, code=1)["problems"]

    assert operation["kind"] in problem and "無効" in problem


def test_repeats_and_the_appearance_limit_reject_moves(teams):
    write_formation(
        teams,
        "charlie",
        {"units": [unit("UNIT_B"), unit("UNIT_F", REAR)], "memoryDefinitionIds": []},
    )
    directory = create(teams, appearances={"units": {"UNIT_B": 2}})

    repeated = propose(directory, swap(slot(1, 0), slot(3, 0)), code=1)
    assert any("編成1: ユニット UNIT_B が 2 枠" in p for p in repeated["problems"])
    third = propose(directory, copy_to(slot(1, 1), slot(2, 0)), code=1)
    assert third["problems"] == ["ユニット UNIT_B が 3 編成にいる（登場回数の上限 2）"]


def test_the_difference_of_a_reordered_swap_names_the_new_numbers(teams):
    directory = create(teams)

    diff = propose(directory, SWAP_BC, reorder(3, 1, 2))["diff"]

    assert diff["formationOrder"] == [3, 1, 2]
    # 前は元の番号、後は新しい番号。
    assert [(m["unitDefinitionId"], m["before"], m["after"]) for m in diff["unitMoves"]] == [
        ("UNIT_B", [slot(1, 1)], [after_slot(3, 0, origin=2)]),
        ("UNIT_C", [slot(2, 0)], [after_slot(2, 1, origin=1)]),
    ]
    assert [(f["formationNumber"], f["beforeFormationNumber"]) for f in diff["formations"]] == [
        (2, 1),
        (3, 2),
    ]


# -- 組み合わせ ------------------------------------------------------------------


def combine(directory, *args, code=0):
    result = invoke(
        "search", "combine", directory, "--base", "baseline", *args, "--format", "json", code=code
    )
    return result["combinations"]


def test_every_sortie_order_is_listed_once(teams):
    three = create(teams)
    two = init(teams, "two", starts=[start("baseline", "alpha", "bravo")], moves=MOVES, space=POOL)[
        0
    ]

    found = combine(three, "--formation-orders", "all")

    assert len({row["candidateId"] for row in found}) == 6
    assert [row["sources"][0]["formationOrder"] for row in found] == [
        list(order) for order in permutations((1, 2, 3))
    ]
    # 起点の並びも含む。
    assert [(row["status"], row["label"]) for row in found[:2]] == [
        ("REGISTERED", None),
        ("OK", "順132"),
    ]
    assert found[0]["registered"]["labels"] == ["baseline"]
    assert len({row["candidateId"] for row in combine(two, "--formation-orders", "all")}) == 2


def test_only_the_listed_orders_are_built(teams):
    directory = create(teams)

    found = combine(directory, "--formation-orders", "321, 213")

    expected = [propose(directory, reorder(*order)) for order in ((3, 2, 1), (2, 1, 3))]
    assert [row["candidateId"] for row in found] == [entry["candidateId"] for entry in expected]


def test_identical_formations_do_not_repeat_an_order(teams):
    directory = create(teams, "alpha", "alpha", "bravo")

    found = combine(directory, "--formation-orders", "all")

    assert sum(row["label"] is not None or row["status"] == "REGISTERED" for row in found) == 4
    assert {row["status"] for row in found} == {"REGISTERED", "OK", "DUPLICATE"}
    assert len({row["candidateId"] for row in found if row["status"] != "DUPLICATE"}) == 3


def test_orders_and_swaps_are_crossed_and_handed_to_propose_and_round(teams):
    directory = create(teams)
    propose(directory, SWAP_BC, label="BとC")
    propose(directory, swap(slot(1, 0), slot(3, 0)), label="AとE")
    propose(directory, memory(2, 0, "MEM_X"), label="X")
    out = teams / "work" / "combine.json"

    found = combine(
        directory,
        "--axis", "baseline,BとC,AとE", "--axis", "baseline,X",
        "--formation-orders", "all", "--proposals-out", out,
    )  # fmt: skip

    assert len(found) == len({row["candidateId"] for row in found}) == 36
    assert {row["status"] for row in found} == {"OK", "REGISTERED"}
    [row] = [r for r in found if [s["label"] for s in r["sources"]] == ["BとC", "X", "順321"]]
    assert row["label"] == "BとC+X+順321"
    by_hand = [SWAP_BC, memory(2, 0, "MEM_X"), reorder(3, 2, 1)]
    dry = invoke("search", "propose", directory, "-", "--dry-run", payload=change(*by_hand))
    assert row["candidateId"] == dry["proposals"][0]["candidateId"]
    assert row["diff"] == dry["proposals"][0]["diff"]

    planned = invoke(
        "search", "plan", directory, "--proposals", out, "--runs", 1, "--format", "json"
    )
    assert planned["fits"] is True
    registered = invoke("search", "propose", directory, out)["proposals"]
    # 起点と、登録済みの3案を除いた残り。
    assert [entry["status"] for entry in registered] == ["REGISTERED"] * 32
    serve()
    done = invoke(
        "search", "round", directory, "-",
        payload={"id": "r", "runs": 1, "candidateIds": ["baseline", "BとC+X+順321"]},
    )  # fmt: skip
    assert done["openRound"] is None and done["budget"]["submitted"] == 2


@pytest.fixture
def geared_teams(teams):
    """編成ファイルにギアを書いた2編成と、書いていない1編成。"""
    for name, (uids, memories) in TEAMS.items():
        gears = {"alpha": [ATTACK], "bravo": []}.get(name)
        extra = {} if gears is None else {"gears": gears}
        units = [unit(uid, at, **extra) for uid, at in zip(uids, (FRONT, REAR), strict=True)]
        write_formation(teams, name, {"units": units, "memoryDefinitionIds": memories})
    return teams


@pytest.mark.parametrize(
    ("first", "second"),
    [
        ([swap(slot(1, 0), slot(2, 0))], [swap(slot(1, 1), slot(3, 0))]),
        # 登場をやめた枠のユニットを、別の軸が再登場させている。
        ([replace(1, 0, "UNIT_E")], [copy_to(slot(1, 0), slot(2, 0))]),
        ([copy_to(slot(1, 0), slot(3, 0))], [copy_to(slot(2, 1), slot(3, 1))]),
    ],
    ids=["swaps", "replaced-and-reappearing", "reappearances"],
)
def test_moves_of_units_with_written_gears_are_combined(geared_teams, first, second):
    directory = create(geared_teams)
    propose(directory, *first, label="甲")
    propose(directory, *second, label="乙")
    out = geared_teams / "combine.json"

    rows = combine(
        directory,
        "--axis", "甲", "--axis", "乙", "--formation-orders", "123,321", "--proposals-out", out,
    )  # fmt: skip

    assert [row["status"] for row in rows] == ["OK", "OK"]
    # 再登場の元は、入れ替えて外す前に写す。
    by_hand = [*second, *first]
    expected = [propose(directory, *by_hand), propose(directory, *by_hand, reorder(3, 2, 1))]
    assert [row["candidateId"] for row in rows] == [entry["candidateId"] for entry in expected]
    assert len(json.loads(out.read_text(encoding="utf-8"))) == 2

    server = serve()
    command = {"id": "r", "runs": 1, "candidateIds": [row["candidateId"] for row in rows]}
    invoke("search", "round", directory, "-", payload=command)
    # 移った先でも、編成ファイルに書いたギアを着ける。
    written = {"UNIT_A": [ATTACK], "UNIT_B": [ATTACK], "UNIT_C": [], "UNIT_D": []}
    worn = [
        (u["unitDefinitionId"], u.get("enhancement", {}).get("gears") or [])
        for case in server.requests[0]["cases"]
        for formation in case["allyFormations"]
        for u in formation["units"]
        if u["unitDefinitionId"] in written
    ]
    assert worn and all(gears == written[uid] for uid, gears in worn)


def test_a_registered_order_can_be_an_axis(teams):
    directory = create(teams)
    propose(directory, reorder(3, 2, 1), label="逆順")
    propose(directory, reorder(2, 1, 3), label="前2つ")
    propose(directory, memory(1, 0, "MEM_Y"), label="Y")

    [row] = combine(directory, "--axis", "逆順", "--axis", "Y")
    expected = propose(directory, memory(1, 0, "MEM_Y"), reorder(3, 2, 1))
    assert (row["status"], row["candidateId"]) == ("OK", expected["candidateId"])

    [clash] = combine(directory, "--axis", "逆順", "--axis", "前2つ", code=1)
    assert [c["kind"] for c in clash["conflicts"]] == ["FORMATION_ORDER"]


def test_conflicts_name_the_formation(teams):
    directory = create(teams)
    propose(directory, SWAP_BC, label="BとC")
    propose(directory, swap(slot(1, 1), slot(3, 0)), label="BとE")
    propose(directory, copy_to(slot(2, 0), slot(1, 0)), label="Cを1へ")

    found = combine(directory, "--axis", "BとC", "--axis", "BとE,Cを1へ", code=1)

    [slot_conflict] = found[0]["conflicts"]
    assert (slot_conflict["kind"], slot_conflict["formationNumber"]) == ("UNIT_SLOT", 1)
    assert slot_conflict["message"].startswith("編成1: ")
    # 合わせて初めて、同じ編成にCが2体になる。
    [repeated] = found[1]["conflicts"]
    assert (repeated["kind"], repeated["formationNumber"]) == ("DUPLICATE_UNIT", 1)
    assert found[0]["diff"] is None


def test_combinations_that_break_the_limits_are_left_out_with_reasons(teams):
    directory = create(
        teams,
        appearances={"units": {"UNIT_B": 2}},
        formationSpaces=[{"formationNumber": 1, "fixedUnits": [{"unitDefinitionId": "UNIT_A"}]}],
    )
    propose(directory, copy_to(slot(1, 1), slot(2, 0)), label="Bを2へ")
    propose(directory, copy_to(slot(1, 1), slot(3, 0)), label="Bを3へ")
    out = teams / "combine.json"

    [both] = combine(directory, "--axis", "Bを2へ", "--axis", "Bを3へ", code=1)
    assert both["status"] == "UNREPAIRABLE"
    assert both["problems"] == ["ユニット UNIT_B が 3 編成にいる（登場回数の上限 2）"]

    found = combine(directory, "--formation-orders", "all", "--proposals-out", out, code=1)
    # 編成1に固定したAがいる並びだけが残る。
    assert [row["status"] for row in found] == ["REGISTERED", "OK"] + ["UNREPAIRABLE"] * 4
    assert found[2]["problems"] == ["編成1: 固定ユニット UNIT_A が無い"]
    assert [entry["label"] for entry in json.loads(out.read_text(encoding="utf-8"))] == ["順132"]


def test_a_forbidden_order_is_reported_when_nothing_can_reach_it(teams):
    directory = create(teams, moves=MOVES | {"reorderFormations": False, "replaceUnits": False})

    found = combine(directory, "--formation-orders", "321", code=1)

    assert found[0]["status"] == "UNREPAIRABLE"
    assert "reorderFormations" in found[0]["problems"][0]


@pytest.mark.parametrize(
    ("args", "expected"),
    [
        (["--formation-orders", "12"], "1〜3"),
        (["--formation-orders", "1x3"], "1x3"),
        (["--formation-orders", "321,321"], "2度"),
        (["--formation-orders", "all", "--limit", "5"], "6 通り"),
        (["--axis", "baseline"], "2つ以上"),
        (["--formation-orders", "all", "--removable", "UNIT_A=ATTACK:III-S"], "ギア"),
    ],
)
def test_wrong_combine_arguments_stop_before_building(teams, args, expected):
    directory = create(teams)

    message = failure("search", "combine", directory, "--base", "baseline", *args)

    assert expected in message


def test_candidates_with_another_number_of_formations_cannot_be_combined(teams):
    directory = create(teams, starts=[start("baseline", "alpha", "bravo"), start("x", "alpha")])

    message = failure(
        "search", "combine", directory, "--base", "baseline",
        "--axis", "x", "--formation-orders", "all",
    )  # fmt: skip
    assert "編成の数" in message


def test_the_table_tells_what_moved_between_formations(teams):
    directory = create(teams)
    propose(directory, SWAP_BC, label="BとC")
    propose(directory, copy_to(slot(1, 1), slot(3, 0)), label="再登場")
    args = ("--axis", "BとC,再登場", "--formation-orders", "213")

    [moved, copied] = [row["diffLines"] for row in combine(directory, *args)]
    # 番号はすべて起点の編成番号。出撃順を変えても、同じ交換は同じ文になる。
    assert moved == [
        "出撃順: 編成2 → 編成1 → 編成3",
        "UNIT_B: 編成1 → 編成2",
        "UNIT_C: 編成2 → 編成1",
        "編成1 2枠目: UNIT_B → UNIT_C",
        "編成2 1枠目: UNIT_C → UNIT_B",
    ]
    assert copied == [
        "出撃順: 編成2 → 編成1 → 編成3",
        "UNIT_B: 編成3に再登場",
        "編成3 1枠目: UNIT_E → UNIT_B",
    ]

    result = run("search", "combine", directory, "--base", "baseline", *args)
    assert result.exit_code == 0, result.output
    for line in (*moved, *copied):
        assert line in result.stdout
    assert "行動順" not in result.stdout


def test_the_lines_tell_position_and_memory_changes(teams):
    directory = create(teams)
    middle = {"column": 1, "row": "FRONT"}
    moved = {"kind": "moveUnit", "formationNumber": 2, "index": 0, "position": middle}
    propose(directory, moved, memory(2, 1, "MEM_X"), label="編成2")
    propose(directory, swap(slot(1, 1, position=middle), slot(3, 0)), label="配置つき")

    [row] = combine(directory, "--axis", "編成2", "--axis", "配置つき")

    assert row["diffLines"] == [
        "UNIT_B: 編成1 → 編成3",
        "UNIT_E: 編成3 → 編成1",
        "編成1 2枠目: UNIT_B → UNIT_E",
        "編成2 1枠目: UNIT_C の配置 FRONT 0 → FRONT 1",
        "編成2 メモリー2枠目: Z → X",
        "編成3 1枠目: UNIT_E → UNIT_B（配置 FRONT 0 → FRONT 1）",
    ]


def test_formations_of_another_size_are_not_read_as_reordered(teams):
    write_formation(teams, "bravo", {"units": [unit("UNIT_C")], "memoryDefinitionIds": []})
    write_formation(
        teams,
        "alpha",
        {"units": [unit("UNIT_A"), unit("UNIT_B", REAR)], "memoryDefinitionIds": []},
    )
    directory = create(teams, "alpha", "bravo")
    # 出入りの数だけなら、1番目と2番目が入れ替わったとみなす方が少ない。
    propose(directory, replace(1, 0, "UNIT_D"), swap(slot(1, 1), slot(2, 0)), label="x")
    propose(directory, replace(2, 0, "UNIT_A"), parent="x", label="y")

    [row] = combine(directory, "--axis", "y", "--formation-orders", "12")

    assert row["diff"]["formationOrder"] is None
    assert row["diffLines"] == [
        "UNIT_A: 編成1 → 編成2",
        "UNIT_C: 編成2 → 編成1",
        "編成1 1枠目: UNIT_A → UNIT_D",
        "編成1 2枠目: UNIT_B → UNIT_C",
        "編成2 1枠目: UNIT_C → UNIT_A",
    ]
