"""`search combine`: 軸ごとの候補の変更を合わせた案を作る。"""

import json
from itertools import combinations, permutations, product
from pathlib import Path

import pytest
from pydantic import TypeAdapter

import stat_search_engine as engine
from exercise_lab.search_cli import open_exercise_search
from exercise_lab.search_space import EXERCISE_CHANGES, EXERCISE_SEARCH
from mlgg_lab_common.interactive.changes import Combiner, changes_from, operations_to
from mlgg_lab_common.interactive.rounds import Operation
from mlgg_lab_common.search.candidate import Candidate
from mlgg_lab_common.search.constraints import check_candidate
from stat_search_engine import AFFINITY, CRIT, CRIT_DAMAGE, SPEED_A, init, invoke, order

CRIT_D = {"stat": "CRITICAL_RATE", "tier": "III", "grade": "D"}
MOVES = "{ replaceUnits: true, moveUnits: true, replaceMemories: true, reorderMemories: true }"
SPACE = (
    "{ unitPool: [UNIT_A, UNIT_B, UNIT_C, UNIT_OUT], "
    "memoryPool: [MEM_PLAIN, MEM_RATIO, MEM_SLOW, MEM_CAP]%s }"
)


def start(tmp_path, gears=None, *, moves=MOVES, space="", **options):
    """UNIT_A・B・C とメモリー2件（PLAIN・RATIO）の起点 `team` を持つ探索。"""
    settings = {
        "memories": "MEM_PLAIN, MEM_RATIO",
        "settings": f"moves: {moves}\nspace: {SPACE % space}\n",
        "gear": "mode: ADJUSTABLE",
    }
    return init(tmp_path, gears or {}, **settings | options)


def gears(index, *items):
    return {"kind": "setGears", "index": index, "gears": list(items)}


def memory(index, memory_id):
    return {"kind": "replaceMemory", "index": index, "memoryId": memory_id}


def bring(index, unit_id="UNIT_OUT"):
    return {"kind": "replaceUnit", "index": index, "unitId": unit_id}


def move(index, column, row):
    return {"kind": "moveUnit", "index": index, "position": {"column": column, "row": row}}


SWAP_AB = {"kind": "swapPositions", "first": 0, "second": 1}


def propose(directory, *flags, parent="team", code=0, **candidates):
    """`ラベル=[操作...]` の候補を登録し（`--dry-run` なら確かめるだけ）、結果を返す。"""
    payload = [
        {"parent": parent, "label": label, "operations": operations}
        for label, operations in candidates.items()
    ]
    result = invoke("search", "propose", directory, "-", *flags, payload=payload, code=code)
    return json.loads(result.stdout)["proposals"]


def expected_id(directory, *operations):
    """手で書いた操作を起点に当てた候補のID。"""
    [row] = propose(directory, "--dry-run", 手書き=list(operations))
    assert row["problems"] == []
    return row["candidateId"]


def axes(*values):
    return [part for value in values for part in ("--axis", value)]


def combine(directory, *values, flags=(), code=0, base="team"):
    result = invoke(
        "search", "combine", directory, "--base", base, *axes(*values),
        "--format", "json", *flags, code=code,
    )  # fmt: skip
    return json.loads(result.stdout)


def rows(directory, *values, **options):
    return combine(directory, *values, **options)["combinations"]


def references(row):
    return [source["reference"] for source in row["sources"]]


# -- 合成 --------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("first", "second"),
    [
        pytest.param([memory(0, "MEM_CAP")], [gears(0, CRIT)], id="メモリーと速度"),
        pytest.param([bring(2)], [memory(1, "MEM_CAP")], id="ユニットとメモリー"),
        pytest.param([SWAP_AB], [gears(1, CRIT)], id="配置と速度"),
        pytest.param([bring(2)], [SWAP_AB], id="ユニットと配置"),
        pytest.param([bring(2), gears(2, CRIT)], [gears(0, CRIT_D)], id="入れたユニットのギア"),
        pytest.param([bring(2), move(2, 0, "REAR")], [gears(0, CRIT)], id="入れたユニットの配置"),
    ],
)
def test_two_axes_give_the_same_candidate_as_writing_both_changes(tmp_path, api, first, second):
    directory = start(tmp_path)
    propose(directory, x=first, y=second)
    expected = expected_id(directory, *first, *second)

    [row] = rows(directory, "x", "y")

    assert (row["status"], row["candidateId"], row["label"]) == ("OK", expected, "x+y")
    assert (row["conflicts"], row["gearChanges"]) == ([], [])
    # 軸の順を入れ替えても同じ候補になる。
    assert [r["candidateId"] for r in rows(directory, "y", "x")] == [expected]


def test_every_choice_of_three_axes_is_built(tmp_path, api):
    directory = start(tmp_path)
    slow, cap, swap, crit = (
        [memory(0, "MEM_SLOW")], [memory(0, "MEM_CAP")], [SWAP_AB], [gears(2, CRIT)],
    )  # fmt: skip
    propose(directory, slow=slow, cap=cap, swap=swap, crit=crit)

    found = rows(directory, "slow,cap", "team,swap", "team, crit")

    assert [references(row) for row in found] == [
        [m, p, g] for m in ("slow", "cap") for p in ("team", "swap") for g in ("team", "crit")
    ]
    assert found[-1]["candidateId"] == expected_id(directory, *cap, *swap, *crit)
    # 1つの軸だけを変えた組は、登録済みの候補そのもの。
    assert (found[0]["status"], found[0]["registered"]["labels"]) == ("REGISTERED", ["slow"])


def test_gears_follow_the_unit_when_the_other_axis_changes_the_unit_order(tmp_path, api):
    directory = start(tmp_path)
    # A と B の並びを入れ替える（配置は元のまま）。
    turned = [bring(0, "UNIT_B"), bring(1, "UNIT_A"), SWAP_AB]
    propose(directory, turned=turned, crit=[gears(0, CRIT)])

    [row] = rows(directory, "turned", "crit")

    # A は1番の枠へ移っている。
    assert row["candidateId"] == expected_id(directory, *turned, gears(1, CRIT))


def test_the_changes_are_read_from_the_formation_and_not_from_the_history(tmp_path, api):
    """何段も経た候補や、別の候補から作った候補も、`--base` との差だけを使う。"""
    directory = start(tmp_path)
    propose(directory, a=[gears(0, CRIT), memory(0, "MEM_SLOW")])
    propose(directory, parent="a", b=[gears(0), memory(0, "MEM_CAP")])
    propose(directory, parent="b", c=[SWAP_AB])
    propose(directory, slot=[memory(1, "MEM_SLOW")])

    [row] = rows(directory, "b", "slot")
    [from_c] = rows(directory, "c", "slot", base="b")

    assert row["candidateId"] == expected_id(
        directory, gears(0), memory(0, "MEM_CAP"), memory(1, "MEM_SLOW")
    )
    # b から見ると、slot は1枠目を PLAIN へ戻して2枠目を SLOW へ変え、c は配置だけを変えている。
    assert from_c["candidateId"] == expected_id(directory, memory(1, "MEM_SLOW"), SWAP_AB)


def test_memories_are_reordered_without_the_right_to_replace_them(tmp_path, api):
    directory = start(tmp_path, moves="{ moveUnits: true, reorderMemories: true }", space="")
    swapped = {"kind": "swapMemories", "first": 0, "second": 1}
    propose(directory, turned=[swapped], swap=[SWAP_AB])

    [row] = rows(directory, "turned", "swap")

    assert row["candidateId"] == expected_id(directory, swapped, SWAP_AB)


def test_a_search_with_fixed_gears_can_be_combined(tmp_path, api):
    directory = start(tmp_path, gear="mode: FIXED", statOrder=[order("UNIT_A", "UNIT_B")])
    propose(directory, cap=[memory(0, "MEM_CAP")], swap=[SWAP_AB])

    [row] = rows(directory, "cap", "swap")

    assert row["candidateId"] == expected_id(directory, memory(0, "MEM_CAP"), SWAP_AB)


def three_starts(tmp_path, moves, gears=None, **options):
    """起点を3つ持つ探索。

    `other` は `team` と、C の代わりの OUT・A の配置・メモリーの1枠目が違う。`third` は
    B の配置だけが違う。
    """
    start(tmp_path, gears, moves=moves, **options)
    inputs, config = tmp_path / "inputs", tmp_path / "evaluation.yaml"
    team = (inputs / "team.yaml").read_text(encoding="utf-8")
    other = team.replace("UNIT_C", "UNIT_OUT").replace("MEM_PLAIN", "MEM_CAP")
    (inputs / "other.yaml").write_text(other.replace("column: 0", "column: 1"), encoding="utf-8")
    (inputs / "third.yaml").write_text(team.replace("column: 1", "column: 0"), encoding="utf-8")
    text = config.read_text(encoding="utf-8")
    config.write_text(text.replace("[team]", "[team, other, third]"), encoding="utf-8")
    return json.loads(invoke("search", "init", config, "--id", "three").stdout)["searchDir"]


@pytest.mark.parametrize(
    ("moves", "change"),
    [
        pytest.param("{ replaceMemories: true }", [memory(1, "MEM_SLOW")], id="メモリー"),
        pytest.param("{ moveUnits: true }", [move(1, 0, "REAR")], id="配置"),
        pytest.param("{}", [gears(0, CRIT)], id="ギア"),
    ],
)
def test_another_start_is_combined_without_the_right_to_change_what_differs(
    tmp_path, api, moves, change
):
    """起点どうしの差は許していない操作なので、その起点を親にした案として書き出す。"""
    directory = three_starts(tmp_path, moves)
    propose(directory, change=change)
    [expected] = propose(directory, "--dry-run", parent="other", 手書き=change)
    out = tmp_path / "work" / "combine.json"

    [turned] = rows(directory, "change", "other")
    [row] = rows(directory, "other", "change", flags=["--proposals-out", out])

    assert (row["status"], row["candidateId"]) == ("OK", expected["candidateId"])
    assert row["parent"] == turned["parent"] == "other"
    assert row["operations"] == turned["operations"]
    registered = json.loads(invoke("search", "propose", directory, out).stdout)["proposals"]
    assert [(r["status"], r["candidateId"]) for r in registered] == [
        ("REGISTERED", expected["candidateId"])
    ]


def test_gears_already_on_the_parent_count_as_part_of_the_combination(tmp_path, api, monkeypatch):
    """親の候補が付けたギアを直すために外したら、組が書いたギアを戻した変更として出す。

    C がいれば MEM_SLOW の+150は C に乗る。OUT に替えた編成では A が最も遅いので、速度ギアを付けた
    A に乗って、
    MEM_CAP で 1090 に抑えられる B を抜く。
    """
    speed = {"UNIT_A": 920.0, "UNIT_C": 900.0, "UNIT_OUT": 1200.0}
    monkeypatch.setattr(engine, "BASE_SPEED", engine.BASE_SPEED | speed)
    directory = three_starts(
        tmp_path,
        "{ replaceMemories: true }",
        gear="mode: ADJUSTABLE, adjustableUnitIds: [UNIT_A]",
        statOrder=[{"id": "top", "stat": "ACTION_SPEED", "highest": "UNIT_B", "among": ["UNIT_A"]}],
    )
    propose(directory, parent="other", worn=[gears(0, SPEED_A)])
    propose(directory, slow=[memory(1, "MEM_SLOW")])

    [row] = rows(directory, "worn", "slow")

    assert (row["status"], row["gearEdits"], row["parent"]) == ("REPAIRED", 1, "worn")
    [undone] = row["undoneGears"]
    assert (undone["unitDefinitionId"], undone["removed"]) == ("UNIT_A", [SPEED_A])


def test_a_combination_that_no_candidate_can_reach_is_reported(tmp_path, api):
    directory = three_starts(tmp_path, "{ replaceMemories: true }")

    [row] = rows(directory, "other", "third", code=1)

    assert (row["status"], row["parent"]) == ("UNREPAIRABLE", "team")
    assert any("初期設定で無効" in problem for problem in row["problems"])


# -- 衝突 --------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("first", "second", "kinds"),
    [
        pytest.param([memory(0, "MEM_CAP")], [memory(0, "MEM_SLOW")], ["MEMORY_SLOT"], id="枠"),
        pytest.param([memory(0, "MEM_CAP")], [memory(1, "MEM_CAP")], ["DUPLICATE_MEMORY"], id="重"),
        pytest.param([bring(2)], [bring(1)], ["DUPLICATE_UNIT"], id="同じユニットを別の枠へ"),
        pytest.param(
            [move(0, 0, "REAR")], [move(0, 1, "FRONT")], ["UNIT_POSITION"], id="同じユニットの配置"
        ),
        pytest.param(
            [move(0, 0, "REAR")], [move(1, 0, "REAR")], ["DUPLICATE_POSITION"], id="同じ場所へ"
        ),
        pytest.param([gears(0, CRIT)], [gears(0, CRIT_D)], ["UNIT_GEARS"], id="ギア"),
        pytest.param([bring(0)], [gears(0, CRIT)], ["REMOVED_UNIT"], id="外したユニットのギア"),
        pytest.param([bring(0)], [move(0, 0, "REAR")], ["REMOVED_UNIT"], id="外したユニットの配置"),
        pytest.param(
            [bring(2), gears(2, CRIT)], [bring(2), gears(2, CRIT_D)], ["UNIT_GEARS"],
            id="入れたユニットのギア",
        ),
        pytest.param(
            [bring(0, "UNIT_B"), bring(1, "UNIT_A"), SWAP_AB],
            [bring(1, "UNIT_C"), bring(2, "UNIT_B"),
             {"kind": "swapPositions", "first": 1, "second": 2}],
            ["UNIT_ORDER"],
            id="並び",
        ),
    ],
)  # fmt: skip
def test_changes_that_disagree_are_not_combined(tmp_path, api, first, second, kinds):
    directory = start(tmp_path)
    propose(directory, x=first, y=second)

    [row] = rows(directory, "x", "y", code=1)

    assert (row["status"], row["candidateId"], row["operations"]) == ("CONFLICT", None, [])
    assert [conflict["kind"] for conflict in row["conflicts"]] == kinds
    [conflict] = row["conflicts"]
    assert {change["reference"] for change in conflict["changes"]} == {"x", "y"}
    assert "x" in conflict["message"] and "y" in conflict["message"]
    # 軸の順を入れ替えても、同じ衝突になる。
    [turned] = rows(directory, "y", "x", code=1)
    assert [conflict["kind"] for conflict in turned["conflicts"]] == kinds


def test_one_unit_brought_by_both_sides_takes_the_gears_that_one_side_wrote(tmp_path, api):
    directory = start(tmp_path)
    propose(directory, x=[bring(0)], y=[bring(0), gears(0, CRIT)])

    [row] = rows(directory, "x", "y")

    assert (row["status"], row["registered"]["labels"]) == ("REGISTERED", ["y"])


def test_a_slot_given_to_different_units_is_a_conflict(tmp_path, api):
    directory = start(tmp_path, space=", allowDuplicateUnits: true")
    propose(directory, x=[bring(0)], y=[bring(0, "UNIT_B")])

    [row] = rows(directory, "x", "y", code=1)

    [conflict] = row["conflicts"]
    assert (conflict["kind"], conflict["index"]) == ("UNIT_SLOT", 0)
    assert "ソト" in conflict["message"] and "ビー" in conflict["message"]


def test_a_duplicate_is_kept_when_the_search_allows_it(tmp_path, api):
    directory = start(tmp_path, space=", allowDuplicateUnits: true, allowDuplicateMemories: true")
    propose(directory, x=[bring(0), memory(0, "MEM_CAP")], y=[bring(1), memory(1, "MEM_CAP")])

    [row] = rows(directory, "x", "y")

    assert row["candidateId"] == expected_id(
        directory, bring(0), bring(1), memory(0, "MEM_CAP"), memory(1, "MEM_CAP")
    )


def test_a_unit_added_beside_the_same_unit_is_told_apart(tmp_path, api):
    """1枠目へ2体目の B を入れても、元からいる2枠目の B とは別のユニットとして扱う。"""
    directory = start(tmp_path, space=", allowDuplicateUnits: true")
    propose(
        directory,
        twin=[bring(0, "UNIT_B")],
        worn=[bring(0, "UNIT_B"), gears(0, CRIT)],
        moved=[move(1, 0, "REAR")],
        crit=[gears(1, CRIT_D)],
        turned=[bring(1, "UNIT_C"), bring(2, "UNIT_B")],
    )

    found = rows(directory, "twin,worn", "moved,crit,turned")

    twin, crit = bring(0, "UNIT_B"), gears(0, CRIT)
    moved, other, turned = (
        [move(1, 0, "REAR")],
        [gears(1, CRIT_D)],
        [bring(1, "UNIT_C"), bring(2, "UNIT_B")],
    )
    assert [row["candidateId"] for row in found] == [
        expected_id(directory, twin, *second, *first)
        for first in ([], [crit])
        for second in (moved, other, turned)
    ]


def test_the_same_change_on_both_sides_is_not_a_conflict(tmp_path, api):
    directory = start(tmp_path)
    shared = [memory(0, "MEM_CAP"), bring(2), SWAP_AB]
    propose(
        directory,
        x=[*shared, gears(0, CRIT, CRIT_D)],
        # 同じギアは、並べた順が違っても同じ内容。
        y=[*shared, gears(0, CRIT_D, CRIT), memory(1, "MEM_SLOW")],
    )

    [row] = rows(directory, "x", "y")
    [turned] = rows(directory, "y", "x")

    assert row["status"] == "OK"
    assert row["candidateId"] == turned["candidateId"]


def test_writing_the_recorded_gears_out_is_not_a_change(tmp_path, api):
    """手持ちの記録と同じギアを明示しただけの候補は、ほかの軸のギアの変更とぶつからない。"""
    directory = start(tmp_path, {"UNIT_A": [CRIT], "UNIT_OUT": [CRIT_D]})
    propose(directory, x=[gears(0, CRIT), memory(0, "MEM_CAP")], y=[gears(0, CRIT_D)])

    [row] = rows(directory, "x", "y")

    assert row["candidateId"] == expected_id(directory, gears(0, CRIT_D), memory(0, "MEM_CAP"))


def test_a_conflict_does_not_stop_the_other_combinations(tmp_path, api):
    directory = start(tmp_path)
    propose(directory, a=[gears(0, CRIT)], b=[gears(1, CRIT)], x=[gears(0, CRIT_D)])

    found = rows(directory, "a,b", "x", code=1)

    assert [row["status"] for row in found] == ["CONFLICT", "OK"]


# -- 制約 ----------------------------------------------------------------------


def test_a_broken_order_is_repaired_and_the_repair_is_shown_apart(tmp_path, api):
    """C を最速にする方法が2つある。速度ギアで上げると、MEM_SLOW の+150は次に遅い B へ移る。"""
    directory = start(
        tmp_path,
        {"UNIT_OUT": [SPEED_A, SPEED_A]},
        limited=True,
        statOrder=[{"id": "top", "stat": "ACTION_SPEED", "highest": "UNIT_C"}],
    )
    propose(directory, fast=[gears(2, SPEED_A)], slow=[memory(0, "MEM_SLOW")])

    [row] = rows(directory, "fast", "slow")

    assert (row["status"], row["label"], row["gearEdits"]) == ("REPAIRED", "fast+slow", 1)
    combined = expected_id_of_broken(directory, gears(2, SPEED_A), memory(0, "MEM_SLOW"))
    assert row["requestedCandidateId"] == combined != row["candidateId"]
    assert [change["unitDefinitionId"] for change in row["gearChanges"]] == ["UNIT_C"]
    assert row["result"]["actionOrder"][0]["unitDefinitionId"] == "UNIT_C"
    assert [fixed["constraintId"] for fixed in row["fixed"]] == ["top"]
    assert row["note"].startswith("combine: fast + slow / repair: ")


def expected_id_of_broken(directory, *operations):
    [row] = propose(directory, "--dry-run", code=1, 手書き=list(operations))
    return row["candidateId"]


def test_a_combination_that_cannot_be_repaired_says_why_and_the_others_stay(tmp_path, api):
    """ギアの資源の上限（`resourceLimits`）は、合わせて初めて超える。修復の対象ではない。"""
    limits = "resourceLimits: [{ stat: CRITICAL_RATE, maxCount: 1 }]"
    directory = start(tmp_path, gear=f"mode: ADJUSTABLE, {limits}")
    propose(directory, a=[gears(0, CRIT)], b=[gears(1, CRIT)], swap=[SWAP_AB])

    found = rows(directory, "a", "b,swap", code=1)

    assert [row["status"] for row in found] == ["UNREPAIRABLE", "OK"]
    assert found[0]["reasons"][0]["kind"] == "NOT_FIXABLE_WITH_GEARS"
    assert (found[0]["label"], found[0]["candidateId"]) == (None, None)
    assert any("上限" in problem for problem in found[0]["problems"])


def test_axes_that_together_use_more_gears_than_owned_are_combined(tmp_path, api):
    directory = start(tmp_path, {"UNIT_OUT": [CRIT]})
    propose(directory, a=[gears(0, CRIT)], b=[gears(1, CRIT)])

    [row] = rows(directory, "a", "b")

    assert (row["status"], row["gearEdits"], row["fixed"]) == ("OK", 0, [])
    assert row["candidateId"] == expected_id(directory, gears(0, CRIT), gears(1, CRIT))


# MEM_SLOW の+150を、C なら受けても A に届かないが、替えて入れた OUT だと抜く。
OVERTAKEN = {"UNIT_A": 1220.0, "UNIT_OUT": 1075.0}
A_IS_FIRST = [{"id": "top", "stat": "ACTION_SPEED", "highest": "UNIT_A"}]


def test_the_limits_mean_the_same_as_in_repair(tmp_path, api, monkeypatch):
    """OUT は+150で 1240 になる。A の 1220 が上回るには、1.5% のギアが2個要る。"""
    speed = {"UNIT_A": 1220.0, "UNIT_B": 1095.0, "UNIT_OUT": 1090.0}
    monkeypatch.setattr(engine, "BASE_SPEED", engine.BASE_SPEED | speed)
    directory = start(
        tmp_path,
        gear="mode: ADJUSTABLE, allowedTiers: [II], allowedGrades: [D]",
        statOrder=A_IS_FIRST,
    )
    propose(directory, a=[bring(2)], b=[memory(0, "MEM_SLOW")])

    [few] = rows(directory, "a", "b", flags=["--max-edits", 1], code=1)
    assert few["reasons"][0]["kind"] == "MAX_EDITS"
    [enough] = rows(directory, "a", "b", flags=["--max-edits", 2])
    assert (enough["status"], enough["gearEdits"]) == ("REPAIRED", 2)

    [late] = rows(directory, "a", "b", flags=["--time-limit", 0], code=1)
    assert late["incompleteReasons"][0]["kind"] == "TIME_LIMIT"


def test_removable_gears_may_be_taken_off_as_in_repair(tmp_path, api, monkeypatch):
    monkeypatch.setattr(engine, "BASE_SPEED", engine.BASE_SPEED | OVERTAKEN)
    directory = start(
        tmp_path,
        {"UNIT_A": [CRIT] * 3 + [CRIT_DAMAGE] * 3 + [AFFINITY] * 3},
        gear="mode: ADJUSTABLE, adjustableUnitIds: [UNIT_A]",
        statOrder=A_IS_FIRST,
    )
    propose(directory, out=[bring(2)], slow=[memory(0, "MEM_SLOW")])

    [full] = rows(directory, "out", "slow", code=1)
    flags = ["--removable", "UNIT_A=CRITICAL_DAMAGE_BONUS:III-A"]
    [row] = rows(directory, "out", "slow", flags=flags)

    assert (full["status"], row["status"], row["gearEdits"]) == ("UNREPAIRABLE", "REPAIRED", 1)
    [change] = row["gearChanges"]
    assert (change["unitDefinitionId"], change["removed"]) == ("UNIT_A", [CRIT_DAMAGE])


def test_a_broken_order_is_reported_when_the_gears_are_fixed(tmp_path, api, monkeypatch):
    monkeypatch.setattr(engine, "BASE_SPEED", engine.BASE_SPEED | OVERTAKEN)
    directory = start(
        tmp_path,
        gear="mode: FIXED",
        statOrder=A_IS_FIRST,
    )
    propose(directory, out=[bring(2)], slow=[memory(0, "MEM_SLOW")])

    [row] = rows(directory, "out", "slow", code=1)

    assert (row["status"], row["complete"]) == ("UNREPAIRABLE", True)
    assert any("top" in problem for problem in row["problems"])
    assert "FIXED" in row["reasons"][0]["message"]
    assert row["requested"]["actionOrder"][0]["unitDefinitionId"] == "UNIT_OUT"


# -- 登録済み・重複・ラベル・上限 ---------------------------------------------------------


def test_a_registered_combination_is_named_and_left_out_of_the_file(tmp_path, api):
    directory = start(tmp_path)
    propose(directory, a=[gears(0, CRIT)], b=[SWAP_AB], both=[gears(0, CRIT), SWAP_AB])
    out = tmp_path / "work" / "combine.json"

    [row] = rows(directory, "a", "b", flags=["--proposals-out", out])

    assert (row["status"], row["label"]) == ("REGISTERED", None)
    assert row["registered"] == {"labels": ["both"], "completedRuns": 0}
    assert json.loads(out.read_text(encoding="utf-8")) == []


def test_the_same_candidate_is_written_once(tmp_path, api):
    directory = start(tmp_path)
    crit, cap = [gears(0, CRIT)], [memory(0, "MEM_CAP")]
    propose(directory, crit=crit, cap=cap, both=[*crit, SWAP_AB])

    # both と crit + swap のように、別の組が同じ編成になる。
    propose(directory, swap=[SWAP_AB])
    found = rows(directory, "crit,both", "swap", "cap")

    assert [row["status"] for row in found] == ["OK", "DUPLICATE"]
    assert found[1]["duplicateOf"] == found[0]["label"] == "crit+swap+cap"
    assert found[1]["candidateId"] == found[0]["candidateId"]


def test_the_file_goes_straight_into_propose(tmp_path, api, monkeypatch):
    monkeypatch.setattr(engine, "BASE_SPEED", engine.BASE_SPEED | OVERTAKEN)
    directory = start(tmp_path, statOrder=A_IS_FIRST)
    propose(directory, a=[bring(2)], b=[memory(0, "MEM_SLOW")], c=[SWAP_AB], d=[gears(0)])
    before = json.loads(invoke("search", "candidates", directory).stdout)["candidates"]
    out = tmp_path / "work" / "combine.json"

    found = rows(directory, "a,team", "b,c", flags=["--proposals-out", out])

    assert [row["status"] for row in found] == ["REPAIRED", "OK", "REGISTERED", "REGISTERED"]
    # 作るだけでは、登録済みの候補とラベルは変わらない。
    assert json.loads(invoke("search", "candidates", directory).stdout)["candidates"] == before
    written = json.loads(out.read_text(encoding="utf-8"))
    assert [item["label"] for item in written] == ["a+b", "a+c"]
    result = invoke("search", "propose", directory, out)
    registered = json.loads(result.stdout)["proposals"]
    assert [row["status"] for row in registered] == ["REGISTERED"] * 2
    assert [row["candidateId"] for row in registered] == [r["candidateId"] for r in found[:2]]
    # 登録した後にもう一度作ると、直した組も含めてすべて登録済みになる。
    again = rows(directory, "a,team", "b,c")
    assert {row["status"] for row in again} == {"REGISTERED"}
    assert again[0]["gearEdits"] == 1


def test_a_label_that_is_too_long_or_taken_is_numbered(tmp_path, api):
    directory = start(tmp_path)
    long = "長" * 40
    propose(directory, **{long: [gears(0, CRIT)], "b": [SWAP_AB], "c": [memory(0, "MEM_CAP")]})
    propose(directory, **{"b+c": [gears(2, CRIT)], "mix-1": [gears(2, CRIT_D)]})
    propose(directory, **{"長" * 41: [memory(1, "MEM_SLOW")]})

    found = rows(directory, f"{long},b", "長" * 41 + ",c", flags=["--label-prefix", "mix"])

    # 64文字超 → mix-2（mix-1 は使用中）、b+長… は収まる、長…+c も収まる、b+c は使用中 → mix-3。
    assert [row["label"] for row in found] == [
        "mix-2", f"{long}+c", "b+" + "長" * 41, "mix-3",
    ]  # fmt: skip


def test_a_numbered_label_stays_within_the_limit(tmp_path, api):
    """62文字の前半は `-1` なら64文字に収まるが、`-10` では超える。"""
    directory = start(tmp_path)
    prefix = "長" * 62
    taken = {
        f"{prefix}-{n}": [gears(0, *[CRIT] * (n % 3), *[CRIT_D] * (n // 3))] for n in range(1, 4)
    }
    propose(directory, **taken)
    memories = ("MEM_PLAIN", "MEM_RATIO", "MEM_SLOW", "MEM_CAP")
    pairs = [(a, b) for a in memories for b in memories if a != b][1:]
    first = {f"{'長' * 40}{n}": [memory(0, a), memory(1, b)] for n, (a, b) in enumerate(pairs)}
    propose(directory, **first)
    propose(directory, **{"配" * 40: [SWAP_AB]})
    out = tmp_path / "work" / "combine.json"

    flags = ["--label-prefix", prefix, "--proposals-out", out]
    found = rows(directory, ",".join(first), "配" * 40, flags=flags)

    labels = [row["label"] for row in found]
    assert len(set(labels)) == len(labels) == 11 and max(map(len, labels)) == 64
    assert labels[0] == f"{prefix}-4" and labels[-1].endswith("-14")
    registered = json.loads(invoke("search", "propose", directory, out).stdout)["proposals"]
    assert {row["status"] for row in registered} == {"REGISTERED"}


def test_a_candidate_id_is_named_by_its_label(tmp_path, api):
    directory = start(tmp_path)
    [a, b] = propose(directory, a=[gears(0, CRIT)], b=[SWAP_AB])

    [row] = rows(directory, a["candidateId"], b["candidateId"])

    assert row["label"] == "a+b"


@pytest.mark.parametrize(
    ("values", "flags", "message"),
    [
        (["a,b", "c,team"], ["--limit", 3], "4"),
        (["a"], [], "--axis"),
        (["a", "nobody"], [], "nobody"),
        (["a", "b,,c"], [], "b,,c"),
        (["a", "b,b"], [], "b,b"),
        (["a", "b"], ["--label-prefix", "c-x"], "c-x"),
    ],
)
def test_a_wrong_request_stops_before_the_api_is_called(tmp_path, api, values, flags, message):
    directory = start(tmp_path)
    propose(directory, a=[gears(0, CRIT)], b=[SWAP_AB], c=[memory(0, "MEM_CAP")])
    calls = len(api.calls)

    output = invoke(
        "search", "combine", directory, "--base", "team", *axes(*values), *flags, code=1
    ).output

    assert message in output
    assert len(api.calls) == calls


def test_the_table_shows_every_combination(tmp_path, api, monkeypatch):
    monkeypatch.setattr(engine, "BASE_SPEED", engine.BASE_SPEED | OVERTAKEN)
    directory = start(tmp_path, statOrder=A_IS_FIRST)
    propose(directory, a=[bring(2)], b=[memory(0, "MEM_SLOW")], c=[gears(2, CRIT)])

    output = invoke(
        "search", "combine", directory, "--base", "team", *axes("a,team", "b,c"), code=1
    ).output

    for text in ("a+b", "直した", "衝突", "登録済み", "アー", "+ACTION_SPEED", "4通り"):
        assert text in output


# -- 多数の組での性質 ------------------------------------------------------------------


def test_the_result_does_not_depend_on_the_order_and_can_be_written_as_operations(tmp_path, api):
    """2つの操作までで作れる候補の3つ組を並べ替え、同じ結果になることを確かめる。"""
    problem_directory = start(tmp_path)
    with open_exercise_search(Path(problem_directory)) as store:
        problem = store.load_problem()
    base = problem.starts[0]
    pieces = [
        [memory(0, "MEM_CAP")],
        [{"kind": "swapMemories", "first": 0, "second": 1}],
        [bring(2)],
        [bring(1), gears(1, CRIT)],
        [bring(0, "UNIT_B"), bring(1, "UNIT_A")],
        [SWAP_AB],
        [move(2, 0, "REAR")],
        [gears(0, CRIT, CRIT_D)],
        [gears(0, CRIT_D, CRIT)],
        [gears(2, SPEED_A)],
    ]
    adapter = TypeAdapter(list[Operation])
    found = {}
    for size in (1, 2):
        for chosen in combinations(pieces, size):
            operations = adapter.validate_python([op for piece in chosen for op in piece])
            candidate = EXERCISE_CHANGES.apply(problem, base, operations)
            if not check_candidate(problem, EXERCISE_SEARCH, candidate):
                found[candidate.candidate_id] = candidate
    changes = [
        changes_from(problem, base, f"案{number}", candidate)
        for number, candidate in enumerate(found.values())
    ]
    combiner = Combiner(problem, base, "起点", str, str)

    # 1つだけなら元の候補に戻る。
    assert [combiner.combine([change])[0] for change in changes] == list(found.values())
    combined = 0
    for chosen in combinations(changes, 3):
        results = [combiner.combine(order) for order in permutations(chosen)]
        candidate, conflicts = results[0]
        assert all(result == candidate for result, _ in results)
        kinds = sorted(conflict.kind for conflict in conflicts)
        assert all(sorted(c.kind for c in other) == kinds for _, other in results)
        assert (candidate is None) == bool(conflicts)
        if candidate is not None:
            combined += 1
            operations = operations_to(EXERCISE_CHANGES.moves(problem), base, candidate)
            assert EXERCISE_CHANGES.apply(problem, base, operations) == candidate
            assert check_candidate(problem, EXERCISE_SEARCH, candidate) == []
    assert combined > 100


def test_every_arrangement_with_repeated_units_is_read_back_exactly(tmp_path, api):
    """同じユニットを複数枠に置く編成でも、枠ごとの配置とギアを取り違えない。"""
    directory = start(tmp_path, space=", allowDuplicateUnits: true")
    with open_exercise_search(Path(directory)) as store:
        problem = store.load_problem()
    spots = [[(0, "FRONT"), (1, "FRONT"), (2, "FRONT")], [(1, "FRONT"), (2, "REAR"), (0, "REAR")]]
    worn = [[None, None, None], [[CRIT], [CRIT_D], [SPEED_A]]]

    def candidate(unit_ids, places, sets):
        return Candidate.model_validate(
            {
                "units": [
                    {"unitDefinitionId": uid, "position": {"column": c, "row": r}, "gears": items}
                    for uid, (c, r), items in zip(unit_ids, places, sets, strict=True)
                ]
            }
        )

    for before in product(("UNIT_A", "UNIT_B", "UNIT_C"), repeat=3):
        base = candidate(before, spots[0], worn[0])
        combiner = Combiner(problem, base, "起点", str, str)
        for after in product(("UNIT_A", "UNIT_B", "UNIT_C"), repeat=3):
            target = candidate(after, spots[1], worn[1])
            change = changes_from(problem, base, "案", target)
            assert len(change.gears) == 3
            assert combiner.combine([change]) == (target, [])


def test_the_sortie_order_belongs_to_the_combined_exercise(tmp_path, api):
    directory = start(tmp_path)

    result = invoke(
        "search", "combine", directory, "--base", "team", "--formation-orders", "all", code=1
    )  # fmt: skip
    assert "複合戦術演習" in result.output

    [row] = propose(directory, "--dry-run", x=[{"kind": "reorderFormations", "order": [1]}], code=1)
    assert "複合戦術演習" in row["problems"][0]
