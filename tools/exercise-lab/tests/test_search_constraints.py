"""行動順・付与先の制約を、プレビューの応答だけから判定する。"""

import pytest
from pydantic import ValidationError

from exercise_lab.search_constraint_models import (
    SearchConstraints,
    StatOrderConstraint,
    TargetingConstraint,
)
from exercise_lab.search_constraints import stat_order_result, targeting_result
from mlgg_lab_common.models import ConfigError


def board(speeds, *, attacks=None, enemy=None, resolutions=()):
    """`speeds` の順（速い順）に行動キューへ並べた盤面。ユニットは `UNIT_<名前>`。"""
    units = [
        {
            "battleUnitId": f"ally:{name}",
            "unitDefinitionId": f"UNIT_{name}",
            "side": "ALLY",
            "hp": {"maximum": 100},
            "combatStats": {
                "attack": (attacks or {}).get(name, 10),
                "defense": 5,
                "actionSpeed": speed,
            },
        }
        for name, speed in speeds
    ]
    queue = [{"battleUnitId": f"ally:{name}", "actionSpeed": speed} for name, speed in speeds]
    units.append(
        {
            "battleUnitId": "enemy:1",
            "unitDefinitionId": "UNIT_E",
            "side": "ENEMY",
            "hp": {"maximum": 100},
            "combatStats": {"attack": 9999, "defense": 5, "actionSpeed": 300},
        }
    )
    position, speed = enemy or (len(queue), 300)
    queue.insert(position, {"battleUnitId": "enemy:1", "actionSpeed": speed})
    return {"units": units, "actionQueue": queue, "targetResolutions": list(resolutions)}


def order(*sequences, **extra):
    return StatOrderConstraint.model_validate(
        {
            "id": "order",
            "stat": "ACTION_SPEED",
            "sequence": [[f"UNIT_{n}" for n in run] for run in sequences],
        }
        | extra
    )


def top(unit="A", **extra):
    return StatOrderConstraint.model_validate(
        {"id": "top", "stat": "ATTACK", "highest": f"UNIT_{unit}"} | extra
    )


SPEEDS = [("A", 1100.0), ("B", 1090.0), ("C", 1080.0)]


# -- 並び ----------------------------------------------------------------------


def test_a_run_must_appear_without_a_gap():
    assert stat_order_result(order("AB"), board(SPEEDS)).status == "SATISFIED"

    result = stat_order_result(order("BA"), board(SPEEDS))
    assert result.status == "VIOLATED"
    assert "UNIT_B → UNIT_A" in result.message
    assert result.actual == "UNIT_A 1100 → UNIT_B 1090 → UNIT_C 1080"
    # 間にほかの味方が入ると満たさない。
    assert stat_order_result(order("AC", wrap=False), board(SPEEDS)).status == "VIOLATED"


def test_the_last_ally_is_followed_by_the_first_unless_wrapping_is_off():
    assert stat_order_result(order("CA"), board(SPEEDS)).status == "SATISFIED"
    assert stat_order_result(order("CA", wrap=False), board(SPEEDS)).status == "VIOLATED"


def test_the_enemy_does_not_break_a_run():
    between = board(SPEEDS, enemy=(1, 1095.0))

    result = stat_order_result(order("AB"), between)
    assert result.status == "SATISFIED"
    assert "UNIT_E" not in result.actual
    # 味方と敵の同値も問わない。
    assert stat_order_result(order("AB"), board(SPEEDS, enemy=(1, 1100.0))).status == "SATISFIED"


def test_any_one_of_the_runs_is_enough():
    assert stat_order_result(order("BA", "ABC"), board(SPEEDS)).status == "SATISFIED"


def test_a_run_with_a_unit_outside_the_formation_does_not_count():
    result = stat_order_result(order("AX", "XB"), board(SPEEDS))

    assert result.status == "VIOLATED"
    assert "UNIT_X が最初の行動順にいない" in result.message
    assert stat_order_result(order("AX", "AB"), board(SPEEDS)).status == "SATISFIED"


def test_allies_equal_after_flooring_do_not_settle_a_run():
    inside = board([("A", 1100.9), ("B", 1100.1), ("C", 1080.0)])

    result = stat_order_result(order("AB"), inside)
    assert result.status == "VIOLATED"
    assert "切り捨て後の値が同じ" in result.message
    assert "UNIT_A と UNIT_B" in result.message


def test_a_tie_with_an_ally_next_to_the_run_can_split_it():
    # C と A が入れ替わると A → C → B になり、並びが割れる。
    outside = board([("C", 1100.9), ("A", 1100.1), ("B", 1080.0)])

    assert stat_order_result(order("AB"), outside).status == "VIOLATED"
    # 並びに関係しない味方どうしの同値は問わない。
    unrelated = board([("A", 1100.0), ("B", 1090.0), ("C", 1080.9), ("D", 1080.1)])
    assert stat_order_result(order("AB"), unrelated).status == "SATISFIED"


def test_the_margin_of_a_run_is_the_smallest_floored_gap_around_it():
    speeds = board([("C", 1103.9), ("A", 1100.0), ("B", 1090.0)])

    assert stat_order_result(order("AB"), speeds).margin == 3


@pytest.mark.parametrize("second", [1090.0, 1100.0])
def test_a_run_of_copies_of_one_unit_needs_no_margin(second):
    result = stat_order_result(order("AA"), board([("A", 1100.0), ("A", second)]))

    assert result.status == "SATISFIED"
    assert result.margin is None


def test_copies_of_one_unit_are_still_compared_with_the_other_allies():
    clear = board([("A", 1100.0), ("A", 1100.0), ("B", 1080.0)])
    tied = board([("A", 1100.0), ("A", 1080.0), ("B", 1080.0)])

    assert stat_order_result(order("AA"), clear).margin == 20
    assert stat_order_result(order("AA"), tied).status == "VIOLATED"


def test_a_run_of_another_stat_reads_from_high_to_low_and_never_wraps():
    attacks = board(SPEEDS, attacks={"A": 10, "B": 30, "C": 20})

    assert stat_order_result(order("BC", stat="ATTACK"), attacks).status == "SATISFIED"
    assert stat_order_result(order("AB", stat="ATTACK"), attacks).status == "VIOLATED"


# -- 最大・最小 ----------------------------------------------------------------


def test_highest_and_lowest_compare_with_every_other_ally():
    attacks = board(SPEEDS, attacks={"A": 30, "B": 20, "C": 10})

    result = stat_order_result(top("A"), attacks)
    assert (result.status, result.margin) == ("SATISFIED", 10)
    assert stat_order_result(top("B"), attacks).status == "VIOLATED"
    lowest = StatOrderConstraint(id="low", stat="ATTACK", lowest="UNIT_C")
    assert stat_order_result(lowest, attacks).margin == 10


def test_among_narrows_the_allies_compared_with():
    attacks = board(SPEEDS, attacks={"A": 20, "B": 10, "C": 30})

    assert stat_order_result(top("A"), attacks).status == "VIOLATED"
    narrowed = top("A", among=["UNIT_A", "UNIT_B"])
    assert stat_order_result(narrowed, attacks).status == "SATISFIED"
    # 編成にいない相手とは比べない。
    absent = top("A", among=["UNIT_X"])
    assert stat_order_result(absent, attacks).status == "SATISFIED"


@pytest.mark.parametrize(
    ("margin", "attack", "status"),
    [
        (0, 100, "VIOLATED"),
        (0, 100.5, "SATISFIED"),
        (5, 104.9, "VIOLATED"),
        (5, 105, "SATISFIED"),
        ("5%", 104.9, "VIOLATED"),
        ("5%", 105, "SATISFIED"),
    ],
)
def test_the_margin_is_an_absolute_value_or_a_share_of_the_rival(margin, attack, status):
    attacks = board(SPEEDS, attacks={"A": attack, "B": 100, "C": 1})

    assert stat_order_result(top("A", margin=margin), attacks).status == status


def test_the_fastest_ally_is_judged_after_flooring():
    fastest = StatOrderConstraint(id="fast", stat="ACTION_SPEED", highest="UNIT_A")

    tied = board([("A", 1100.9), ("B", 1100.1)])
    assert stat_order_result(fastest, tied).status == "VIOLATED"
    apart = board([("A", 1101.0), ("B", 1100.9)])
    assert (stat_order_result(fastest, apart).status, stat_order_result(fastest, apart).margin) == (
        "SATISFIED",
        1,
    )


def test_a_missing_top_unit_is_a_violation():
    result = stat_order_result(top("X"), board(SPEEDS))

    assert result.status == "VIOLATED"
    assert "UNIT_X が編成にいない" in result.message


# -- 付与先 --------------------------------------------------------------------


def resolution(**extra):
    return {
        "ownerKind": "UNIT",
        "side": "ALLY",
        "battleUnitId": "ally:C",
        "unitDefinitionId": "UNIT_C",
        "skillDefinitionId": "SKL_C_PS2",
        "skillType": "PS",
        "sequence": "RESOLUTION",
        "targetBindingId": "TGT_TOP",
        "orderKeys": ["HIGHEST_ATTACK"],
        "contextDependent": False,
        "candidateUnitIds": ["ally:A", "ally:B", "ally:C"],
        "selectedUnitIds": ["ally:A"],
        "fallbackDepth": 0,
        "candidateValues": [105, 100, 1],
        "candidateValueKey": "HIGHEST_ATTACK",
        "precedingOrderKeys": [],
        "openingSelections": [],
    } | extra


def aim(**extra):
    return TargetingConstraint.model_validate(
        {"id": "aim", "owner": "UNIT_C", "skill": "SKL_C_PS2", "to": ["UNIT_A"]} | extra
    )


def judge(constraint, *resolutions):
    return targeting_result(constraint, board(SPEEDS, resolutions=resolutions))


def test_the_chosen_unit_must_be_one_of_the_listed_ones():
    result = judge(aim(), resolution())
    assert (result.status, result.margin) == ("SATISFIED", 5)
    assert result.actual == "UNIT_A（最初の行動の直前）"

    other = judge(aim(to=["UNIT_B"]), resolution())
    assert other.status == "VIOLATED"
    assert "UNIT_A が選ばれる" in other.message
    assert judge(aim(to=["UNIT_B", "UNIT_A"]), resolution()).status == "SATISFIED"


def test_a_selection_made_at_the_opening_wins_over_the_later_board():
    fired = resolution(
        openingSelections=[
            {
                "turnNumber": 0,
                "selectedUnitIds": ["ally:B"],
                "candidateUnitIds": ["ally:B", "ally:A"],
                "candidateValues": [30, 20],
                "candidateValueKey": "HIGHEST_ATTACK",
                "precedingOrderKeys": [],
                "fallbackDepth": 0,
            }
        ]
    )

    assert judge(aim(), fired).status == "VIOLATED"
    result = judge(aim(to=["UNIT_B"]), fired)
    assert (result.status, result.margin) == ("SATISFIED", 10)
    assert result.actual == "UNIT_B（開始時に発動済み）"


def test_every_opening_selection_must_reach_the_target():
    def fired(unit, turn):
        return {
            "turnNumber": turn,
            "selectedUnitIds": [f"ally:{unit}"],
            "candidateUnitIds": [f"ally:{unit}"],
            "fallbackDepth": 0,
        }

    twice = resolution(openingSelections=[fired("A", 0), fired("B", 1)])
    result = judge(aim(), twice)
    assert result.status == "VIOLATED"
    assert result.actual == "UNIT_A → UNIT_B（開始時に発動済み）"


@pytest.mark.parametrize(
    ("margin", "status"),
    [
        (0, "SATISFIED"),
        (5, "SATISFIED"),
        (5.1, "VIOLATED"),
        ("5%", "SATISFIED"),
        ("6%", "VIOLATED"),
    ],
)
def test_the_targeting_margin_is_the_gap_to_the_ally_who_would_take_over(margin, status):
    assert judge(aim(margin=margin), resolution()).status == status


def test_the_margin_skips_rivals_that_are_also_accepted():
    # B に替わっても `to` のうちなので、余裕は C までの差になる。
    assert judge(aim(to=["UNIT_A", "UNIT_B"]), resolution()).margin == 104


def test_a_selector_for_the_lowest_value_measures_the_gap_upwards():
    slowest = resolution(
        orderKeys=["SLOWEST"], candidateValueKey="SLOWEST", candidateValues=[1080, 1090, 1100]
    )
    assert judge(aim(), slowest).margin == 10


def test_an_engine_tie_is_accepted_without_a_margin():
    assert judge(aim(), resolution(candidateValues=[100, 100, 1])).status == "SATISFIED"
    assert judge(aim(margin=1), resolution(candidateValues=[100, 100, 1])).status == "VIOLATED"


def test_values_ordered_by_an_earlier_key_give_no_margin():
    keyed = resolution(precedingOrderKeys=["BACK_ROW"])

    result = judge(aim(), keyed)
    assert (result.status, result.margin) == ("SATISFIED", None)
    # 余裕を求められたのに確かめられないときは、満たしたことにしない。
    strict = judge(aim(margin=1), keyed)
    assert strict.status == "VIOLATED"
    assert "余裕を確かめられない" in strict.message


def test_a_choice_without_a_rival_needs_no_margin():
    alone = resolution(candidateUnitIds=["ally:A"], candidateValues=[105])

    assert judge(aim(margin="50%"), alone).status == "SATISFIED"


def test_an_owner_outside_the_formation_is_not_applicable():
    result = judge(aim(owner="UNIT_X", skill="SKL_X"), resolution())

    assert result.status == "NOT_APPLICABLE"
    assert result.blocks is False


def test_the_owner_side_separates_the_enemy_skill():
    enemy = resolution(
        side="ENEMY",
        battleUnitId="enemy:1",
        unitDefinitionId="UNIT_E",
        skillDefinitionId="SKL_E_AS1",
    )
    constraint = aim(owner="UNIT_E", skill="SKL_E_AS1", side="ENEMY")
    assert judge(constraint, resolution(), enemy).status == "SATISFIED"


def test_a_memory_owner_is_looked_up_by_its_id():
    memory = {
        **resolution(ownerKind="MEMORY", memoryDefinitionId="MEM_S", memoryIndex=0),
        "triggeredEffectIndex": 0,
    }
    for key in ("battleUnitId", "unitDefinitionId", "skillDefinitionId", "skillType"):
        del memory[key]
    constraint = TargetingConstraint(id="m", owner="MEM_S", to=["UNIT_A"])

    result = targeting_result(constraint, board(SPEEDS, resolutions=[memory]), memory_ids=["MEM_S"])
    assert result.status == "SATISFIED"
    absent = targeting_result(constraint, board(SPEEDS), memory_ids=[])
    assert absent.status == "NOT_APPLICABLE"


def test_a_selector_decided_by_its_trigger_is_left_unjudged():
    trigger = resolution(contextDependent=True)
    for key in ("candidateUnitIds", "selectedUnitIds", "candidateValues"):
        del trigger[key]

    result = judge(aim(required=False), trigger)
    assert result.status == "NOT_JUDGED"
    assert result.blocks is False
    # 必須なら、判定できないまま通さない。
    assert judge(aim(), trigger).blocks is True


def test_an_optional_violation_does_not_block():
    result = judge(aim(to=["UNIT_B"], required=False), resolution())

    assert result.status == "VIOLATED"
    assert result.blocks is False


def test_a_skill_that_disappeared_from_the_owner_is_an_error():
    with pytest.raises(ConfigError, match="SKL_GONE"):
        judge(aim(skill="SKL_GONE"), resolution())


# -- 設定の形 ------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad",
    [
        {"stat": "ACTION_SPEED"},
        {"stat": "ATTACK", "highest": "UNIT_A", "lowest": "UNIT_B"},
        {"stat": "ACTION_SPEED", "sequence": [["UNIT_A"]]},
        {"stat": "ACTION_SPEED", "sequence": [["UNIT_A", "UNIT_B"]], "margin": 1},
        {"stat": "ACTION_SPEED", "sequence": [["UNIT_A", "UNIT_B"]], "among": ["UNIT_A"]},
        {"stat": "ATTACK", "sequence": [["UNIT_A", "UNIT_B"]], "wrap": True},
        {"stat": "ATTACK", "highest": "UNIT_A", "margin": -1},
        {"stat": "ATTACK", "highest": "UNIT_A", "margin": "5割"},
    ],
)
def test_a_stat_order_must_say_exactly_one_thing(bad):
    with pytest.raises(ValidationError):
        StatOrderConstraint.model_validate({"id": "x"} | bad)


def test_ids_are_unique_across_every_kind():
    with pytest.raises(ValidationError, match="重複"):
        SearchConstraints.model_validate(
            {
                "statOrder": [{"id": "same", "stat": "ATTACK", "highest": "UNIT_A"}],
                "units": [{"id": "same", "anyOf": ["UNIT_A"], "min": 1}],
            }
        )


def test_a_unit_count_names_units_or_a_role():
    for bad in ({}, {"anyOf": ["UNIT_A"], "role": "TANK"}):
        with pytest.raises(ValidationError, match="anyOf か role"):
            SearchConstraints.model_validate({"units": [{"id": "u", "min": 1} | bad]})
