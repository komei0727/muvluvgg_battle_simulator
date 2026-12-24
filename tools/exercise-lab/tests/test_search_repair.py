"""`search repair`: 制約と在庫の崩れた案を、ギアの最少の変更で直す。"""

import json

import pytest

import stat_search_engine as engine
from stat_search_engine import (
    AFFINITY,
    CRIT,
    CRIT_DAMAGE,
    SPEED_A,
    SPEED_D,
    aim,
    init,
    invoke,
    order,
)

SPEED_2D = {"stat": "ACTION_SPEED", "tier": "II", "grade": "D"}
CRIT_D = {"stat": "CRITICAL_RATE", "tier": "III", "grade": "D"}
CRIT_2D = {"stat": "CRITICAL_RATE", "tier": "II", "grade": "D"}
FULL = [CRIT, CRIT, CRIT, CRIT_DAMAGE, CRIT_DAMAGE, CRIT_DAMAGE, AFFINITY, AFFINITY, AFFINITY]
OPEN = """\
moves: { replaceUnits: true, moveUnits: true, replaceMemories: true }
space: { unitPool: [UNIT_A, UNIT_B, UNIT_C, UNIT_OUT], memoryPool: [MEM_PLAIN, MEM_SLOW] }
"""


def start(tmp_path, gears, **options):
    """ユニット・配置・メモリーを替えられる探索。"""
    return init(tmp_path, gears, **{"memories": "MEM_PLAIN", "settings": OPEN} | options)


def gears(index, *items):
    return {"kind": "setGears", "index": index, "gears": list(items)}


def bring(unit_id, index=2):
    return {"kind": "replaceUnit", "index": index, "unitId": unit_id}


SLOW = {"kind": "replaceMemory", "index": 0, "memoryId": "MEM_SLOW"}


def proposal(*operations, label="案", parent="team", **extra):
    return {"parent": parent, "label": label, "operations": list(operations)} | extra


def repair(directory, *proposals, flags=(), code=0):
    result = invoke(
        "search",
        "repair",
        directory,
        "-",
        "--format",
        "json",
        *flags,
        payload=list(proposals),
        code=code,
    )
    return json.loads(result.stdout)["proposals"]


def register(directory, *proposals):
    result = invoke("search", "propose", directory, "-", payload=list(proposals))
    return json.loads(result.stdout)["proposals"]


def changes(row):
    """ユニットの末尾の文字 → （外した種類, 付けた種類）。"""

    def kinds(items):
        return [f"{g['stat']} {g['tier']}-{g['grade']}" for g in items]

    return {
        change["unitDefinitionId"].removeprefix("UNIT_"): (
            kinds(change["removed"]),
            kinds(change["added"]),
        )
        for change in row["gearChanges"]
    }


def order_of(outcome):
    return "".join(
        row["unitDefinitionId"].removeprefix("UNIT_")[0] for row in outcome["actionOrder"]
    )


# -- 直す必要が無い案 ------------------------------------------------------------


def test_a_valid_proposal_is_returned_as_it_is(tmp_path, api):
    directory = start(tmp_path, {"UNIT_OUT": [CRIT]}, statOrder=[order("UNIT_A", "UNIT_B")])
    request = proposal(gears(2, CRIT), note="会心")

    [row] = repair(directory, request)

    assert (row["status"], row["gearEdits"], row["gearChanges"]) == ("OK", 0, [])
    assert row["operations"] == request["operations"]
    assert (row["note"], row["problems"], row["reasons"]) == ("会心", [], [])
    assert order_of(row["result"]) == "ABC"


def test_repair_does_not_register_anything(tmp_path, api):
    directory = start(tmp_path, {"UNIT_OUT": [CRIT]}, statOrder=[order("UNIT_A", "UNIT_B")])

    repair(directory, proposal(gears(2, CRIT)))

    listed = json.loads(invoke("search", "candidates", directory).stdout)["candidates"]
    assert [row["labels"] for row in listed] == [["team"]]


# -- 能力値の制約 ----------------------------------------------------------------


def test_an_order_broken_by_a_memory_is_restored_with_gears(tmp_path, api):
    """MEM_SLOW で C が 1210 になり、B → C の順が崩れる。C に1個付けると+150は B へ移る。"""
    directory = start(tmp_path, {"UNIT_OUT": [SPEED_A]}, statOrder=[order("UNIT_B", "UNIT_C")])

    [row] = repair(directory, proposal(SLOW, note="最遅+150"))

    assert (row["status"], row["gearEdits"], row["complete"]) == ("REPAIRED", 1, True)
    assert row["operations"] == [SLOW, gears(2, SPEED_A)]
    assert changes(row) == {"C": ([], ["ACTION_SPEED III-A"])}
    # 軸（メモリー）だけの結果と、ギアも変えた後の結果。
    assert (order_of(row["requested"]), order_of(row["result"])) == ("CAB", "BCA")
    assert [(f["kind"], f["constraintId"]) for f in row["fixed"]] == [("STAT_ORDER", "order")]
    assert {c["status"] for c in row["constraints"]} == {"SATISFIED"}


def test_a_target_is_restored_with_gears(tmp_path, api):
    """入れ替えで入った OUT は攻撃力 850。B を選ばせる条件は、B に2個足せば戻る。"""
    directory = start(
        tmp_path,
        {"UNIT_B": [engine.ATTACK_S, engine.ATTACK_A], "UNIT_C": [CRIT]},
        targeting=[aim("UNIT_B")],
    )

    [row] = repair(directory, proposal(bring("UNIT_OUT"), gears(1)))

    assert row["status"] == "REPAIRED"
    assert row["result"]["targets"][0]["selected"] == [["UNIT_B"]]
    assert changes(row) == {"B": ([], ["ATTACK III-A", "ATTACK III-S"])}


def test_the_fewest_changes_win_even_when_unrelated_allies_stay_tied(tmp_path, api, monkeypatch):
    """制約に関わらない A と C の同じ速度を解くために、変更を増やさない。"""
    speed = engine.BASE_SPEED | {"UNIT_A": 1100.0, "UNIT_B": 1080.0, "UNIT_C": 1100.5}
    monkeypatch.setattr(engine, "BASE_SPEED", speed)
    directory = start(
        tmp_path,
        {"UNIT_OUT": [SPEED_A, SPEED_D]},
        statOrder=[{"id": "top", "stat": "ACTION_SPEED", "highest": "UNIT_B"}],
    )

    [row] = repair(directory, proposal({"kind": "swapPositions", "first": 0, "second": 2}))

    assert (row["status"], row["gearEdits"]) == ("REPAIRED", 1)
    assert any("1100" in note for note in row["notes"])


# -- 在庫の二重使用 ----------------------------------------------------------------


def borrowed(tmp_path, spare, **options):
    """OUT の速度ギアを B へ移した候補 `moved` から始める探索。`spare` は C が持つギア。"""
    directory = start(
        tmp_path,
        {"UNIT_OUT": [SPEED_A], "UNIT_C": spare},
        statOrder=[order("UNIT_B", "UNIT_A")],
        **options,
    )
    [row] = register(directory, proposal(gears(1, SPEED_A), label="moved"))
    assert row["status"] == "REGISTERED"
    return directory


@pytest.mark.parametrize(
    ("spare", "added"),
    [
        # B に付けると 1096 で A の 1100 に届かないので、替えられるのは OUT だけ。
        ([SPEED_2D], ["ACTION_SPEED II-D"]),
        ([], []),
    ],
)
def test_the_original_owner_joining_gets_another_gear_of_the_same_stat(
    tmp_path, api, monkeypatch, spare, added
):
    # OUT は III-A を付けても 1060 で、B → A の間には入らない。崩れるのは在庫だけ。
    monkeypatch.setattr(engine, "BASE_SPEED", engine.BASE_SPEED | {"UNIT_OUT": 1000.0})
    directory = borrowed(tmp_path, spare)

    [row] = repair(directory, proposal(bring("UNIT_OUT"), parent="moved"))

    assert (row["status"], row["gearEdits"]) == ("REPAIRED", 1)
    assert changes(row) == {"OUT": (["ACTION_SPEED III-A"], added)}
    assert row["operations"][0] == bring("UNIT_OUT")
    assert [f["kind"] for f in row["fixed"]] == ["GEAR_STOCK"]
    assert "手持ちのギアが足りない" in row["fixed"][0]["message"]


def test_the_replacement_with_the_smallest_change_is_chosen_without_constraints(tmp_path, api):
    """制約の無い探索でも在庫だけを直す。会心率は制約に出てこない能力。"""
    directory = start(tmp_path, {"UNIT_OUT": [CRIT], "UNIT_C": [CRIT_2D, CRIT_D]})

    [row] = repair(directory, proposal(gears(1, CRIT), bring("UNIT_OUT")))

    assert (row["status"], row["gearEdits"]) == ("REPAIRED", 1)
    # 案が書いた B の CRIT は残し、入ってきた OUT の分を替える。
    assert changes(row) == {"OUT": (["CRITICAL_RATE III-A"], ["CRITICAL_RATE III-D"])}
    assert row["undoneGears"] == []


def test_a_replacement_is_preferred_even_when_taking_off_changes_less(tmp_path, api, monkeypatch):
    """外すと 1% の変化、替えると 2% の変化でも、替えるギアがあるなら外さない。"""
    monkeypatch.setitem(
        engine.POINTS, "CRITICAL_RATE", {("II", "D"): 1.0, ("III", "D"): 3.5, ("III", "A"): 9.0}
    )
    directory = start(tmp_path, {"UNIT_OUT": [CRIT_2D], "UNIT_C": [CRIT_D]})

    [row] = repair(directory, proposal(gears(1, CRIT_2D), bring("UNIT_OUT")))

    assert changes(row) == {"OUT": (["CRITICAL_RATE II-D"], ["CRITICAL_RATE III-D"])}


def test_the_gears_written_in_the_proposal_are_kept_when_possible(tmp_path, api):
    directory = start(tmp_path, {"UNIT_A": [CRIT]})

    [row] = repair(directory, proposal(gears(1, CRIT)))

    # A と B のどちらから外しても1個。案が付けた B は残す。
    assert changes(row) == {"A": (["CRITICAL_RATE III-A"], [])}
    assert row["undoneGears"] == []


def test_a_written_gear_is_reported_when_it_has_to_change(tmp_path, api):
    directory = start(
        tmp_path, {"UNIT_A": [CRIT]}, gear="mode: ADJUSTABLE, adjustableUnitIds: [UNIT_B]"
    )

    [row] = repair(directory, proposal(gears(1, CRIT)))

    assert changes(row) == {"B": (["CRITICAL_RATE III-A"], [])}
    [undone] = row["undoneGears"]
    assert (undone["unitDefinitionId"], undone["removed"], undone["restored"]) == (
        "UNIT_B",
        [CRIT],
        [],
    )


def test_undoing_counts_only_as_many_gears_as_the_proposal_added(tmp_path, api, monkeypatch):
    """案が B の CRIT を2個から3個に増やしたとき、2個外しても、戻したのは1個。

    B から2個外せば C に付けた1個は残せる。B と C から1個ずつ外すと2個とも戻すことになる
    （能力値の変化はこちらの方が小さい）。
    """
    monkeypatch.setitem(
        engine.POINTS, "CRITICAL_RATE", {("III", "D"): 9.0, ("III", "A"): 3.0, ("II", "D"): 1.0}
    )
    directory = start(tmp_path, {"UNIT_B": [CRIT] * 2, "UNIT_C": [CRIT_D] * 2})

    [row] = repair(directory, proposal(gears(1, CRIT, CRIT, CRIT), gears(2, CRIT_D, CRIT_D, CRIT)))

    assert changes(row) == {"B": (["CRITICAL_RATE III-A"] * 2, [])}
    assert [(u["unitDefinitionId"], u["removed"]) for u in row["undoneGears"]] == [
        ("UNIT_B", [CRIT])
    ]


def test_restoring_counts_only_as_many_gears_as_the_proposal_removed(tmp_path, api, monkeypatch):
    """案が B の速度を1個外したとき、2個付けても、戻したのは1個。"""
    monkeypatch.setattr(engine, "BASE_SPEED", engine.BASE_SPEED | {"UNIT_A": 1200.0})
    directory = start(
        tmp_path,
        {"UNIT_B": [SPEED_A], "UNIT_OUT": [SPEED_A]},
        statOrder=[order("UNIT_B", "UNIT_A") | {"wrap": False}],
    )

    [row] = repair(directory, proposal(gears(1)))

    assert changes(row) == {"B": ([], ["ACTION_SPEED III-A"] * 2)}
    [undone] = row["undoneGears"]
    assert (undone["removed"], undone["restored"]) == ([], [SPEED_A])


# -- 両方 ------------------------------------------------------------------------


def test_one_swap_can_fix_the_stock_and_the_order_together(tmp_path, api):
    """別々に直すと2個（A の CRIT を外し、B へ速度を足す）。B の CRIT を速度に替えれば1個。"""
    directory = start(
        tmp_path,
        {"UNIT_A": [CRIT], "UNIT_OUT": [SPEED_A]},
        statOrder=[order("UNIT_B", "UNIT_A")],
    )

    [row] = repair(directory, proposal(gears(1, CRIT)))

    assert (row["status"], row["gearEdits"]) == ("REPAIRED", 1)
    assert changes(row) == {"B": (["CRITICAL_RATE III-A"], ["ACTION_SPEED III-A"])}
    assert sorted(f["kind"] for f in row["fixed"]) == ["GEAR_STOCK", "STAT_ORDER"]


@pytest.mark.parametrize(("stock", "status"), [(1, "REPAIRED"), (2, "UNREPAIRABLE")])
def test_other_gears_are_not_given_up_beyond_the_shortage(
    tmp_path, api, monkeypatch, stock, status
):
    """9枠が埋まった B は、足りない CRIT 1個の分しか速度へ替えられない。"""
    # A が 1200 なら、B には III-A が2個要る。
    speed = engine.BASE_SPEED | {"UNIT_A": 1100.0 if stock == 1 else 1200.0}
    monkeypatch.setattr(engine, "BASE_SPEED", speed)
    directory = start(
        tmp_path,
        {"UNIT_B": FULL, "UNIT_OUT": [SPEED_A] * 2},
        gear="mode: ADJUSTABLE, adjustableUnitIds: [UNIT_B, UNIT_C]",
        statOrder=[order("UNIT_B", "UNIT_A")],
    )

    [row] = repair(directory, proposal(gears(2, CRIT)), code=int(status == "UNREPAIRABLE"))

    assert row["status"] == status


# -- 直せない案 --------------------------------------------------------------------


def test_a_broken_formation_is_not_repaired(tmp_path, api):
    directory = start(
        tmp_path,
        {"UNIT_OUT": [SPEED_A]},
        statOrder=[order("UNIT_B", "UNIT_A")],
        placement=[{"id": "a-front", "unit": "UNIT_A", "row": "FRONT"}],
    )
    swap = {"kind": "swapPositions", "first": 0, "second": 1}

    [row] = repair(directory, proposal(swap), code=1)

    assert (row["status"], row["operations"], row["candidateId"]) == ("UNREPAIRABLE", [swap], None)
    assert any("a-front" in problem for problem in row["problems"])
    assert [reason["kind"] for reason in row["reasons"]] == ["NOT_FIXABLE_WITH_GEARS"]


def test_too_few_gears_is_reported_with_the_shortage(tmp_path, api):
    directory = start(tmp_path, {}, statOrder=[order("UNIT_B", "UNIT_A")])

    [row] = repair(directory, proposal(SLOW), code=1)

    assert (row["status"], row["complete"]) == ("UNREPAIRABLE", True)
    assert any("order" in problem for problem in row["problems"])
    assert row["reasons"][0]["kind"] == "CONSTRAINT_UNREACHABLE"


def test_a_shortage_among_units_that_may_not_be_adjusted_is_reported(tmp_path, api):
    """調整できない A が2枠に並び、1個しかない CRIT を2枠とも付ける。"""
    directory = start(
        tmp_path,
        {"UNIT_A": [CRIT]},
        gear="mode: ADJUSTABLE, adjustableUnitIds: [UNIT_B]",
        settings=OPEN.replace("space: {", "space: { allowDuplicateUnits: true,"),
    )

    [row] = repair(directory, proposal(bring("UNIT_A")), code=1)

    assert (row["status"], row["complete"]) == ("UNREPAIRABLE", True)
    assert any("手持ちのギアが足りない" in problem for problem in row["problems"])
    assert [reason["kind"] for reason in row["reasons"]] == ["GEAR_STOCK"]


def test_the_edit_limit_is_named_as_the_reason(tmp_path, api):
    directory = start(tmp_path, {"UNIT_OUT": [SPEED_A] * 3}, statOrder=[order("UNIT_C", "UNIT_B")])
    change = proposal({"kind": "swapPositions", "first": 0, "second": 1})

    # C の直後を B にするには、C を A の上へ出し、B も A の上へ出す。
    [row] = repair(directory, change, flags=["--max-edits", 1], code=1)
    assert row["reasons"][0]["kind"] == "MAX_EDITS"
    assert "2個" in row["reasons"][0]["message"]

    [row] = repair(directory, change, flags=["--max-edits", 2])
    assert (row["status"], row["gearEdits"]) == ("REPAIRED", 2)


def test_running_out_of_time_does_not_claim_that_it_is_impossible(tmp_path, api):
    directory = start(tmp_path, {"UNIT_OUT": [SPEED_A]}, statOrder=[order("UNIT_B", "UNIT_C")])

    [row] = repair(directory, proposal(SLOW), flags=["--time-limit", 0], code=1)

    assert (row["status"], row["complete"], row["reasons"]) == ("UNREPAIRABLE", False, [])
    assert row["incompleteReasons"][0]["kind"] == "TIME_LIMIT"


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        ({"parent": "nobody"}, "nobody"),
        ({"operations": [gears(7, CRIT)]}, "範囲外"),
        ({"label": "team"}, "team"),
    ],
)
def test_an_unusable_proposal_does_not_stop_the_others(tmp_path, api, change, reason):
    directory = start(tmp_path, {"UNIT_OUT": [CRIT]}, statOrder=[order("UNIT_A", "UNIT_B")])

    broken, fine = repair(
        directory, proposal(gears(2, CRIT)) | change, proposal(gears(2, CRIT), label="次"), code=1
    )

    assert (broken["status"], fine["status"]) == ("UNREPAIRABLE", "OK")
    assert any(reason in problem for problem in broken["problems"])


# -- `--removable` ----------------------------------------------------------------


def test_removable_gears_are_used_only_where_they_are_worn(tmp_path, api):
    directory = start(
        tmp_path,
        {"UNIT_B": FULL, "UNIT_OUT": [SPEED_A]},
        statOrder=[order("UNIT_B", "UNIT_A")],
    )
    flags = ["--removable", "UNIT_B=CRITICAL_DAMAGE_BONUS:III-A"]

    [blocked] = repair(directory, proposal(SLOW), code=1)
    assert blocked["status"] == "UNREPAIRABLE"

    full, light = repair(
        directory, proposal(SLOW, label="満"), proposal(SLOW, gears(1), label="空"), flags=flags
    )
    assert changes(full)["B"] == (["CRITICAL_DAMAGE_BONUS III-A"], ["ACTION_SPEED III-A"])
    assert changes(light)["B"] == ([], ["ACTION_SPEED III-A"])


def test_a_removable_that_no_proposal_wears_is_pointed_out(tmp_path, api):
    directory = start(tmp_path, {}, statOrder=[order("UNIT_A", "UNIT_B")])
    flags = ["--removable", "UNIT_B=CRITICAL_DAMAGE_BONUS:III-A"]

    result = invoke(
        "search", "repair", directory, "-", *flags, payload=[proposal(gears(2), label="空")]
    )
    assert "UNIT_B=CRITICAL_DAMAGE_BONUS:III-A" in result.output

    wrong = ["--removable", "UNIT_Q=CRITICAL_RATE:III-A"]
    output = invoke(
        "search", "repair", directory, "-", *wrong, payload=[proposal(gears(2))], code=1
    ).output
    assert "UNIT_Q" in output


# -- 出力 ------------------------------------------------------------------------


def test_the_proposals_file_goes_straight_into_propose(tmp_path, api):
    directory = borrowed(
        tmp_path, [SPEED_2D], placement=[{"id": "a-front", "unit": "UNIT_A", "row": "FRONT"}]
    )
    out = tmp_path / "work" / "repaired.json"
    requests = [
        proposal(bring("UNIT_OUT"), parent="moved", label="OUT入り", note="入れ替え"),
        proposal(gears(2, CRIT_D), parent="moved", label="無い在庫"),
        proposal({"kind": "swapPositions", "first": 0, "second": 1}, parent="moved", label="配置"),
        proposal(gears(2, SPEED_2D), parent="moved", label="そのまま", note="据え置き"),
        # 前の案のラベルを親にすると、直した後の候補から始まる。
        proposal(SLOW, parent="OUT入り", label="続き"),
    ]

    rows = repair(directory, *requests, flags=["--proposals-out", out], code=1)

    assert [row["status"] for row in rows] == [
        "REPAIRED",
        "REPAIRED",
        "UNREPAIRABLE",
        "OK",
        "OK",
    ]
    written = json.loads(out.read_text(encoding="utf-8"))
    assert [p["label"] for p in written] == ["OUT入り", "無い在庫", "そのまま", "続き"]
    assert written[0]["note"].startswith("入れ替え") and "repair" in written[0]["note"]
    assert written[2] == requests[3]
    registered = register(directory, *written)
    assert [row["status"] for row in registered] == ["REGISTERED"] * 4
    kept = [row["candidateId"] for row in rows if row["candidateId"] is not None]
    assert [row["candidateId"] for row in registered] == kept
    # 登録した後に同じ入力をもう一度渡しても、同じ結果になる。
    assert repair(directory, *requests, code=1) == rows


def test_the_table_shows_the_result_of_each_proposal(tmp_path, api):
    directory = start(tmp_path, {"UNIT_OUT": [SPEED_A]}, statOrder=[order("UNIT_B", "UNIT_C")])

    output = invoke(
        "search",
        "repair",
        directory,
        "-",
        payload=[proposal(SLOW, label="遅"), proposal(bring("UNIT_OUT", 1), label="B抜き")],
        code=1,
    ).output

    for text in (
        "遅",
        "直した",
        "+ACTION_SPEED III A",
        "ビー 1230",
        "直せない",
        "B抜き",
        "ビー が",
    ):
        assert text in output


def test_a_search_with_fixed_gears_is_an_input_error(tmp_path, api):
    directory = start(tmp_path, {}, gear="mode: FIXED", statOrder=[order("UNIT_A", "UNIT_B")])

    output = invoke("search", "repair", directory, "-", payload=[proposal(SLOW)], code=1).output
    assert "ADJUSTABLE" in output
