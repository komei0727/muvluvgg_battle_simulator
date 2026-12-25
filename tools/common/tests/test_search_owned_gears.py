"""手持ちの数はギアの使い方を縛らない。在庫台帳を持つ保存済みの探索も、読めるが判定に使わない。"""

import pytest

from mlgg_lab_common.inputs.player_data import PlayerData
from mlgg_lab_common.models import Gear, Position
from mlgg_lab_common.search.candidate import Candidate, CandidateUnit
from mlgg_lab_common.search.constraints import candidate_problems, problem_problems
from mlgg_lab_common.search.gears import gear_difference
from mlgg_lab_common.search.problem import SearchProblem, dump_problem, load_problem
from mlgg_lab_common.search.training import training_from_player_data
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


OWNED = {"A": [ATK, None], "B": [SPD], "C": [HP]}
# 在庫を判定していた版が保存した形。
LEDGER = [
    {"stat": "ACTION_SPEED", "tier": "III", "grade": "A", "owners": {"UNIT_B": 1}},
    {"stat": "ATTACK", "tier": "III", "grade": "S", "owners": {"UNIT_A": 1}},
    {"stat": "MAXIMUM_HP", "tier": "II", "grade": "A", "owners": {"UNIT_C": 1}},
]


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


def problem(*, ledger=False, space=None, **gear) -> SearchProblem:
    training, _ = training_from_player_data(POOL, player_data(**OWNED))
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
            "gearLedger": LEDGER if ledger else None,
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


@pytest.mark.parametrize("ledger", [True, False])
def test_the_number_of_owned_gears_does_not_limit_a_candidate(ledger):
    given = problem(ledger=ledger, space={"allowDuplicateUnits": True})
    # 1個しか持っていないギアを、増やす・ほかのユニットにも付ける・記録の持ち主を2枠に置く。
    for candidate in (
        team(("A", (ATK, ATK, ATK)), ("B", (SPD, ATK))),
        team(("A", (HP,)), ("C", None)),
        team(("A", None), ("A", None)),
    ):
        assert candidate_problems(given, candidate) == []


@pytest.mark.parametrize("ledger", [True, False])
def test_the_limits_of_the_rules_and_the_settings_still_apply(ledger):
    given = problem(ledger=ledger, resourceLimits=[{"stat": "ACTION_SPEED", "maxCount": 1}])

    [same] = candidate_problems(given, team(("A", (ATK,) * 4)))
    [limit] = candidate_problems(given, team(("A", (SPD, SPD))))

    assert "4 個が上限 3 を超える" in same
    assert "ギア資源の上限を超える" in limit


def test_a_saved_ledger_is_kept_as_it_is():
    saved = dump_problem(problem(ledger=True))

    assert (saved["gear"]["inventory"], saved["gearLedger"]) == ("OWNED", LEDGER)
    assert dump_problem(load_problem(saved)) == saved
    assert "gearLedger" not in dump_problem(problem())


def test_a_saved_setting_without_a_ledger_does_not_stop_the_search():
    assert problem_problems(problem(inventory="OWNED"), ADAPTER) == []


def test_the_difference_counts_each_kind():
    assert gear_difference([ATK, SPD, SPD], [SPD, HP]) == ([SPD, ATK], [HP])
