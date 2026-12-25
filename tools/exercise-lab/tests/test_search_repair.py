"""`search repair`: 制約の崩れた案を、ギアの最少の変更で直す。"""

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
FULL = [CRIT, CRIT, CRIT, CRIT_DAMAGE, CRIT_DAMAGE, CRIT_DAMAGE, AFFINITY, AFFINITY, AFFINITY]
OPEN = """\
moves: { replaceUnits: true, moveUnits: true, replaceMemories: true }
space: { unitPool: [UNIT_A, UNIT_B, UNIT_C, UNIT_OUT], memoryPool: [MEM_PLAIN, MEM_SLOW] }
"""


def start(tmp_path, gears, **options):
    """ユニット・配置・メモリーを替えられ、使えるギアを `gears` の数までに絞った探索。"""
    defaults = {"memories": "MEM_PLAIN", "settings": OPEN, "limited": True}
    return init(tmp_path, gears, **defaults | options)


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


# -- 案が書いたギア ----------------------------------------------------------------


def test_the_original_owner_may_join_with_the_same_gear(tmp_path, api):
    """1個しか持っていないギアを B へ付けた案へ、記録の持ち主の OUT を入れる。"""
    directory = init(tmp_path, {"UNIT_OUT": [CRIT]}, settings=OPEN, memories="MEM_PLAIN")

    [row] = repair(directory, proposal(gears(1, CRIT), bring("UNIT_OUT")))

    assert (row["status"], row["gearEdits"], row["problems"]) == ("OK", 0, [])
    assert [(c["unitDefinitionId"], c["added"]) for c in row["gearsFromRecord"]] == [
        ("UNIT_B", [CRIT])
    ]


def test_the_gears_written_in_the_proposal_are_kept_when_possible(tmp_path, api):
    """B に付けると A を抜く。B から外しても、A にも付けても1個。案が付けた B は残す。"""
    directory = start(tmp_path, {"UNIT_OUT": [SPEED_A] * 2}, statOrder=[order("UNIT_A", "UNIT_B")])

    [row] = repair(directory, proposal(gears(1, SPEED_A)))

    assert changes(row) == {"A": ([], ["ACTION_SPEED III-A"])}
    assert row["undoneGears"] == []


def test_a_written_gear_is_reported_when_it_has_to_change(tmp_path, api):
    directory = start(
        tmp_path,
        {"UNIT_OUT": [SPEED_A] * 2},
        gear="mode: ADJUSTABLE, adjustableUnitIds: [UNIT_B]",
        statOrder=[order("UNIT_A", "UNIT_B")],
    )

    [row] = repair(directory, proposal(gears(1, SPEED_A)))

    assert changes(row) == {"B": (["ACTION_SPEED III-A"], [])}
    [undone] = row["undoneGears"]
    assert (undone["unitDefinitionId"], undone["removed"], undone["restored"]) == (
        "UNIT_B",
        [SPEED_A],
        [],
    )


def test_undoing_counts_only_as_many_gears_as_the_proposal_added(tmp_path, api, monkeypatch):
    """案が B の III-A を2個から3個に増やしたとき、2個外しても、戻したのは1個。

    B から2個外せば、C から外した1個は戻さずに済む。B から1個外して C へ1個戻すと2個とも
    戻すことになる（能力値の変化はこちらの方が小さい）。
    """
    monkeypatch.setattr(engine, "BASE_SPEED", engine.BASE_SPEED | {"UNIT_C": 1190.0})
    directory = start(
        tmp_path,
        {"UNIT_B": [SPEED_A] * 2, "UNIT_C": [SPEED_D], "UNIT_OUT": [SPEED_A]},
        statOrder=[order("UNIT_C", "UNIT_B")],
    )

    [row] = repair(directory, proposal(gears(1, *[SPEED_A] * 3), gears(2)))

    assert changes(row) == {"B": (["ACTION_SPEED III-A"] * 2, ["ACTION_SPEED III-D"])}
    assert [(u["unitDefinitionId"], u["removed"]) for u in row["undoneGears"]] == [
        ("UNIT_B", [SPEED_A])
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


def test_gears_beyond_the_resource_limits_are_not_repaired(tmp_path, api):
    """資源の上限は設定で書いた条件なので、ギアを替えて合わせることはしない。"""
    directory = start(tmp_path, {"UNIT_A": [CRIT]})

    [row] = repair(directory, proposal(gears(1, CRIT)), code=1)

    assert row["status"] == "UNREPAIRABLE"
    assert any("ギア資源の上限を超える" in problem for problem in row["problems"])
    assert [reason["kind"] for reason in row["reasons"]] == ["NOT_FIXABLE_WITH_GEARS"]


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
    # B だけが速度ギアを着けた `moved` は B 1144 → A 1100 → C。
    # 速度ギアを持つ OUT は 1102 で割り込む。
    directory = start(
        tmp_path,
        {"UNIT_OUT": [SPEED_A]},
        limited=False,
        statOrder=[order("UNIT_B", "UNIT_A")],
        placement=[{"id": "a-front", "unit": "UNIT_A", "row": "FRONT"}],
    )
    register(directory, proposal(gears(1, SPEED_A), label="moved"))
    out = tmp_path / "work" / "repaired.json"
    requests = [
        proposal(bring("UNIT_OUT"), parent="moved", label="OUT入り", note="入れ替え"),
        proposal(gears(2, CRIT_D), parent="moved", label="会心"),
        proposal({"kind": "swapPositions", "first": 0, "second": 1}, parent="moved", label="配置"),
        proposal(gears(2, SPEED_2D), parent="moved", label="そのまま", note="据え置き"),
        # 前の案のラベルを親にすると、直した後の候補から始まる。
        proposal(SLOW, parent="OUT入り", label="続き"),
    ]

    rows = repair(directory, *requests, flags=["--proposals-out", out], code=1)

    assert [row["status"] for row in rows] == [
        "REPAIRED",
        "OK",
        "UNREPAIRABLE",
        "OK",
        "OK",
    ]
    written = json.loads(out.read_text(encoding="utf-8"))
    assert [p["label"] for p in written] == ["OUT入り", "会心", "そのまま", "続き"]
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
