"""手持ち全体のギアの在庫台帳: 写し取り・二重使用の判定・移動元の選び方。"""

import pytest

from mlgg_lab_common.inputs.player_data import PlayerData
from mlgg_lab_common.models import Gear, Position
from mlgg_lab_common.search.candidate import Candidate, CandidateUnit
from mlgg_lab_common.search.constraints import candidate_problems, problem_problems
from mlgg_lab_common.search.gear_ledger import gear_moves
from mlgg_lab_common.search.problem import GearStock, SearchProblem, dump_problem, load_problem
from mlgg_lab_common.search.training import (
    TrainingOverride,
    gear_ledger_from_player_data,
    training_from_player_data,
)
from mlgg_lab_common.testing import FakeBattleSearchAdapter

ADAPTER = FakeBattleSearchAdapter()
SPD = Gear(stat="ACTION_SPEED", tier="III", grade="A")
ATK = Gear(stat="ATTACK", tier="III", grade="S")
HP = Gear(stat="MAXIMUM_HP", tier="II", grade="A")
POOL = ["UNIT_A", "UNIT_B", "UNIT_C", "UNIT_D"]


def player_data(**gears):
    return PlayerData.model_validate(
        {
            "schemaVersion": 1,
            "academyLevels": {"unitTypes": {}, "attributes": {}},
            "units": {
                f"UNIT_{name}": {
                    "level": 200,
                    "gears": [None if gear is None else gear.model_dump() for gear in items],
                }
                for name, items in gears.items()
            },
        }
    )


# D・E は編成に入れない。E はプールの外。
OWNED = {"A": [ATK, None], "B": [SPD], "C": [HP], "D": [SPD], "E": [SPD, SPD]}


def team(*units):
    return Candidate(
        units=tuple(
            CandidateUnit(
                unitDefinitionId=f"UNIT_{name}",
                position=Position(column=i % 3, row="FRONT" if i < 3 else "REAR"),
                gears=gears,
            )
            for i, (name, gears) in enumerate(units)
        )
    )


def problem(data=None, *, ledger=True, overrides=None, space=None, **gear) -> SearchProblem:
    data = player_data(**OWNED) if data is None else data
    training, _ = training_from_player_data(POOL, data, overrides=overrides)
    settings = {"mode": "ADJUSTABLE"} | ({"inventory": "OWNED"} if ledger else {}) | gear
    return SearchProblem.model_validate(
        {
            "format": "BATTLE",
            "fixed": {
                "enemyFormation": {
                    "units": [
                        {"unitDefinitionId": "UNIT_E", "position": {"column": 1, "row": "FRONT"}}
                    ]
                },
                "turnLimit": 5,
            },
            "training": training.model_dump(by_alias=True),
            "gearLedger": gear_ledger_from_player_data(data, overrides=overrides)
            if ledger
            else None,
            "space": {"unitPool": POOL} | (space or {}),
            "gear": settings,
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


def moves(problem_, candidate):
    found = gear_moves(problem_, candidate)
    assert found is not None
    return [(m.source, m.gear.stat, m.count, m.destination) for m in found]


# -- 台帳の中身 --------------------------------------------------------------------


def test_the_ledger_counts_every_recorded_gear_with_its_owners_inside_and_outside_the_pool():
    assert gear_ledger_from_player_data(player_data(**OWNED)) == [
        GearStock(
            stat="ACTION_SPEED",
            tier="III",
            grade="A",
            owners={"UNIT_B": 1, "UNIT_D": 1, "UNIT_E": 2},
        ),
        GearStock(stat="ATTACK", tier="III", grade="S", owners={"UNIT_A": 1}),
        GearStock(stat="MAXIMUM_HP", tier="II", grade="A", owners={"UNIT_C": 1}),
    ]


def test_written_gears_replace_the_record_and_other_overrides_keep_it():
    ledger = gear_ledger_from_player_data(
        player_data(**OWNED),
        overrides={
            "UNIT_A": TrainingOverride(gears=[HP, HP]),  # 記録を置き換える
            "UNIT_B": TrainingOverride(level=300),  # ギアを書いていないので記録のまま
            "UNIT_C": TrainingOverride(gears=[]),  # 「ギアなし」の明示
            "UNIT_Z": TrainingOverride(gears=[ATK]),  # 記録の無いユニット
        },
    )

    assert {(stock.stat, *stock.owners.items()) for stock in ledger} == {
        ("ACTION_SPEED", ("UNIT_B", 1), ("UNIT_D", 1), ("UNIT_E", 2)),
        ("ATTACK", ("UNIT_Z", 1)),
        ("MAXIMUM_HP", ("UNIT_A", 2)),
    }


def test_the_ledger_is_saved_with_the_problem():
    original = problem()

    assert load_problem(dump_problem(original)) == original
    assert "gearLedger" not in dump_problem(problem(ledger=False))


# -- 判定 ------------------------------------------------------------------------


def test_gears_within_the_stock_are_accepted_even_from_units_outside_the_formation():
    # 速度は全部で4個。B の記録の1個と、D・E の3個で足りる。
    assert candidate_problems(problem(), team(("A", (ATK, SPD, SPD, SPD)), ("B", None))) == []


def test_adjusted_gears_beyond_the_stock_are_explained():
    [message] = candidate_problems(problem(), team(("A", (ATK, ATK)), ("B", (SPD, ATK))))

    assert message == (
        "手持ちのギアが足りない（ATTACK・III・S: 必要 3 個 > 手持ち 1 個。"
        "使うユニット: UNIT_A 2個、UNIT_B 1個）"
    )


def test_an_adjusted_gear_and_a_recorded_gear_cannot_share_one_piece():
    # C は記録のギア（HP）を付けたまま、A へも同じ1個を付ける。
    [message] = candidate_problems(problem(), team(("A", (HP,)), ("C", None)))

    assert "MAXIMUM_HP・II・A: 必要 2 個 > 手持ち 1 個" in message
    assert "UNIT_A 1個、UNIT_C 1個" in message


def test_bringing_in_the_unit_a_gear_was_taken_from_is_a_violation():
    taken = (SPD, SPD, SPD)
    fine = team(("A", taken), ("B", ()), ("C", None))
    owner_joins = team(("A", taken), ("B", ()), ("C", None), ("D", None))
    data = player_data(A=[], B=[SPD], C=[], D=[SPD, SPD])

    assert candidate_problems(problem(data), fine) == []
    [message] = candidate_problems(problem(data), owner_joins)
    assert "ACTION_SPEED・III・A: 必要 5 個 > 手持ち 3 個" in message
    assert "UNIT_A 3個、UNIT_D 2個" in message


def test_the_same_unit_in_two_slots_needs_its_recorded_gears_twice():
    twice = team(("A", None), ("A", None))

    [message] = candidate_problems(problem(space={"allowDuplicateUnits": True}), twice)
    assert "ATTACK・III・S: 必要 2 個 > 手持ち 1 個。使うユニット: UNIT_A 2個" in message


def test_gears_written_in_the_overrides_are_part_of_the_stock():
    filled = problem(overrides={"UNIT_A": TrainingOverride(gears=[HP])})

    # 記録の ATK は無くなり、書いた HP が1個増える。
    assert candidate_problems(filled, team(("A", None), ("B", (HP,)))) == []
    [message] = candidate_problems(filled, team(("B", (ATK,))))
    assert "ATTACK・III・S: 必要 1 個 > 手持ち 0 個" in message


def test_resource_limits_still_apply_together_with_the_stock():
    limited = problem(resourceLimits=[{"stat": "ACTION_SPEED", "maxCount": 1}])

    [message] = candidate_problems(limited, team(("A", (SPD, SPD))))
    assert "ギア資源の上限を超える" in message


@pytest.mark.parametrize("unjudged", [{"ledger": False}, {"inventory": "UNLIMITED"}])
def test_searches_without_a_ledger_and_unlimited_searches_are_not_judged(unjudged):
    assert candidate_problems(problem(**unjudged), team(("A", (ATK, ATK, ATK)))) == []


def test_owned_without_a_ledger_is_not_a_valid_problem():
    broken = problem(ledger=False, inventory="OWNED")

    assert any("OWNED" in p and "台帳" in p for p in problem_problems(broken, ADAPTER))
    assert problem_problems(problem(), ADAPTER) == []


# -- 移動元 ------------------------------------------------------------------------


def test_gears_taken_off_inside_the_formation_are_used_before_outside_units():
    # B が外した1個を先に使い、残りは編成外の D → E（ユニットIDの順）から取る。
    candidate = team(("A", (ATK, SPD, SPD, SPD)), ("B", ()))

    assert moves(problem(), candidate) == [
        ("UNIT_B", "ACTION_SPEED", 1, "UNIT_A"),
        ("UNIT_D", "ACTION_SPEED", 1, "UNIT_A"),
        ("UNIT_E", "ACTION_SPEED", 1, "UNIT_A"),
    ]


def test_outside_owners_are_chosen_by_unit_id_whatever_the_record_order():
    reordered = player_data(**{name: OWNED[name] for name in ("E", "D", "C", "B", "A")})
    candidate = team(("A", (ATK, SPD)), ("C", (HP, SPD)))
    expected = [
        ("UNIT_B", "ACTION_SPEED", 1, "UNIT_A"),
        ("UNIT_D", "ACTION_SPEED", 1, "UNIT_C"),
    ]

    assert moves(problem(), candidate) == expected
    assert moves(problem(reordered), candidate) == expected


def test_a_unit_that_keeps_its_gears_gives_nothing():
    # B は編成内で自分の速度ギアを使い続けるので、移動元にならない。
    assert moves(problem(), team(("A", (ATK, SPD)), ("B", None))) == [
        ("UNIT_D", "ACTION_SPEED", 1, "UNIT_A")
    ]
    assert moves(problem(), team(("A", None), ("B", (SPD,)))) == []


@pytest.mark.parametrize("adjusted", [0, 1])
def test_the_destination_slot_tells_two_copies_of_one_unit_apart(adjusted):
    slots = [("A", ()), ("A", ())]
    slots[adjusted] = ("A", (SPD,))

    [found] = gear_moves(problem(space={"allowDuplicateUnits": True}), team(*slots))

    assert (found.source, found.destination, found.destination_index) == (
        "UNIT_B",
        "UNIT_A",
        adjusted,
    )


def test_moves_to_two_copies_of_one_unit_are_not_merged():
    both = team(("A", (ATK, SPD)), ("A", (SPD,)), ("B", ()))
    data = player_data(A=[ATK], B=[SPD, SPD])

    found = gear_moves(problem(data, space={"allowDuplicateUnits": True}), both)

    assert [(m.source, m.count, m.destination_index) for m in found] == [
        ("UNIT_B", 1, 0),
        ("UNIT_B", 1, 1),
    ]


def test_missing_gears_have_no_source():
    unlimited = problem(inventory="UNLIMITED")

    assert moves(unlimited, team(("A", (ATK, ATK, ATK)))) == [(None, "ATTACK", 2, "UNIT_A")]


def test_moves_are_unknown_without_a_ledger():
    assert gear_moves(problem(ledger=False), team(("A", (SPD,)))) is None
