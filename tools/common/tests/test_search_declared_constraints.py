"""設定で宣言した編成の制約（ユニットの数・配置・メモリーの数）。"""

import pytest
from pydantic import ValidationError

from mlgg_lab_common.models import Position
from mlgg_lab_common.search.candidate import Candidate, CandidateUnit
from mlgg_lab_common.search.constraints import (
    candidate_problems,
    check_candidate,
    composition_results,
    problem_problems,
)
from mlgg_lab_common.search.problem import (
    CompositionConstraints,
    SearchProblem,
    dump_problem,
    load_problem,
)
from mlgg_lab_common.testing import FakeBattleSearchAdapter

ADAPTER = FakeBattleSearchAdapter()
F0, F1, F2 = (Position(column=c, row="FRONT") for c in range(3))
R0, R1 = (Position(column=c, row="REAR") for c in range(2))


def candidate(*units, memories=()):
    return Candidate(
        units=tuple(CandidateUnit(unitDefinitionId=uid, position=at) for uid, at in units),
        memoryDefinitionIds=tuple(memories),
    )


START = candidate(("UNIT_A", F0), ("UNIT_B", F1), memories=["MEM_X"])


def problem(constraints=None, space=None):
    payload = {
        "format": "BATTLE",
        "fixed": {
            "enemyFormation": {
                "units": [{"unitDefinitionId": "UNIT_E", "position": {"column": 1, "row": "FRONT"}}]
            },
            "turnLimit": 5,
        },
        "training": {"units": {}},
        "space": {
            "unitPool": ["UNIT_A", "UNIT_B", "UNIT_C", "UNIT_D"],
            "memoryPool": ["MEM_X", "MEM_Y", "MEM_Z"],
        }
        | (space or {}),
        "starts": [START.model_dump(by_alias=True)],
        "execution": {
            "candidateSeed": "gen-1",
            "battleSeed": "battle-1",
            "budget": {"maxSubmittedRuns": 100},
        },
        "method": {
            role: {"componentId": role, "version": "1"}
            for role in ("proposer", "allocator", "estimator")
        },
    }
    if constraints is not None:
        payload["constraints"] = constraints
    return SearchProblem.model_validate(payload)


def statuses(declared, target):
    return {r.constraint_id: r.status for r in composition_results(declared, target)}


def test_a_problem_without_constraints_keeps_the_saved_form():
    payload = dump_problem(problem())

    assert "constraints" not in payload
    assert load_problem(payload).constraints is None
    assert composition_results(problem(), START) == []


def test_constraints_round_trip_with_the_problem():
    declared = problem({"units": [{"id": "one", "anyOf": ["UNIT_A"], "role": "TANK", "min": 1}]})

    assert load_problem(dump_problem(declared)) == declared


def test_unit_counts_are_judged_between_min_and_max():
    declared = problem(
        {
            "units": [
                {"id": "need-c-or-d", "anyOf": ["UNIT_C", "UNIT_D"], "min": 1},
                {"id": "not-both", "anyOf": ["UNIT_C", "UNIT_D"], "max": 1},
            ]
        }
    )
    neither = candidate(("UNIT_A", F0), ("UNIT_B", F1))
    one = candidate(("UNIT_A", F0), ("UNIT_C", F1))
    both = candidate(("UNIT_C", F0), ("UNIT_D", F1))

    assert statuses(declared, neither) == {"need-c-or-d": "VIOLATED", "not-both": "SATISFIED"}
    assert statuses(declared, one) == {"need-c-or-d": "SATISFIED", "not-both": "SATISFIED"}
    assert statuses(declared, both) == {"need-c-or-d": "SATISFIED", "not-both": "VIOLATED"}
    assert candidate_problems(declared, neither) == [
        "制約 need-c-or-d: UNIT_C・UNIT_D から1体以上が要る（今は0体）"
    ]
    assert candidate_problems(declared, both) == [
        "制約 not-both: UNIT_C・UNIT_D から1体以下が要る（今は2体: UNIT_C・UNIT_D）"
    ]


def test_memory_counts_are_judged_like_unit_counts():
    declared = problem({"memories": [{"id": "speed", "anyOf": ["MEM_Y", "MEM_Z"], "min": 1}]})

    assert candidate_problems(declared, candidate(("UNIT_A", F0), memories=["MEM_Z"])) == []
    [reason] = candidate_problems(declared, candidate(("UNIT_A", F0), memories=["MEM_X"]))
    assert reason == "制約 speed: MEM_Y・MEM_Z から1件以上が要る（今は0件）"


def test_placement_applies_only_when_the_unit_is_in_the_formation():
    declared = problem(
        {
            "placement": [
                {"id": "a-rear", "unit": "UNIT_A", "row": "REAR"},
                {"id": "a-left", "unit": "UNIT_A", "row": "REAR", "column": 0},
            ]
        }
    )

    assert statuses(declared, candidate(("UNIT_A", R0))) == {
        "a-rear": "SATISFIED",
        "a-left": "SATISFIED",
    }
    assert statuses(declared, candidate(("UNIT_A", R1))) == {
        "a-rear": "SATISFIED",
        "a-left": "VIOLATED",
    }
    assert statuses(declared, candidate(("UNIT_B", F0))) == {
        "a-rear": "NOT_APPLICABLE",
        "a-left": "NOT_APPLICABLE",
    }
    assert candidate_problems(declared, candidate(("UNIT_B", F0))) == []
    assert candidate_problems(declared, candidate(("UNIT_A", F2))) == [
        "制約 a-rear: UNIT_A は row=REAR に置く（今は column=2, row=FRONT）",
        "制約 a-left: UNIT_A は column=0, row=REAR に置く（今は column=2, row=FRONT）",
    ]


def test_every_slot_of_a_duplicated_unit_must_meet_the_placement():
    declared = problem(
        {"placement": [{"id": "a-rear", "unit": "UNIT_A", "row": "REAR"}]},
        space={"allowDuplicateUnits": True},
    )

    assert statuses(declared, candidate(("UNIT_A", R0), ("UNIT_A", F0))) == {"a-rear": "VIOLATED"}


def test_a_start_that_breaks_a_constraint_is_kept_as_the_baseline():
    declared = problem({"units": [{"id": "need-c", "anyOf": ["UNIT_C"], "min": 1}]})

    assert problem_problems(declared, ADAPTER) == []
    assert check_candidate(declared, ADAPTER, START) == []
    # 判定そのものは違反のまま返す（警告・表示に使う）。
    assert statuses(declared, START) == {"need-c": "VIOLATED"}
    moved = candidate(("UNIT_A", F0), ("UNIT_B", F2), memories=["MEM_X"])
    assert check_candidate(declared, ADAPTER, moved) != []


@pytest.mark.parametrize(
    ("constraints", "reason"),
    [
        (
            {"units": [{"id": "u", "anyOf": ["UNIT_Q"], "min": 1}]},
            "constraints.units u: UNIT_Q が使用可能プールに無い",
        ),
        (
            {"memories": [{"id": "m", "anyOf": ["MEM_Q"], "min": 1}]},
            "constraints.memories m: MEM_Q が使用可能プールに無い",
        ),
        (
            {"placement": [{"id": "p", "unit": "UNIT_Q", "row": "REAR"}]},
            "constraints.placement p: UNIT_Q が使用可能プールに無い",
        ),
        (
            {"units": [{"id": "u", "anyOf": ["UNIT_A"], "min": 2}]},
            "constraints.units u: 最大でも1までなので、min 2 を満たせない",
        ),
    ],
)
def test_constraints_that_cannot_refer_or_hold_are_reported(constraints, reason):
    assert problem_problems(problem(constraints), ADAPTER) == [reason]


@pytest.mark.parametrize(
    "constraints",
    [
        {"units": [{"id": "u", "anyOf": ["UNIT_A"]}]},
        {"units": [{"id": "u", "anyOf": ["UNIT_A"], "min": 2, "max": 1}]},
        {"units": [{"id": "u", "anyOf": [], "min": 1}]},
        {"placement": [{"id": "p", "unit": "UNIT_A"}]},
        {
            "units": [{"id": "same", "anyOf": ["UNIT_A"], "min": 1}],
            "memories": [{"id": "same", "anyOf": ["MEM_X"], "min": 1}],
        },
    ],
)
def test_malformed_constraints_are_rejected(constraints):
    with pytest.raises(ValidationError):
        CompositionConstraints.model_validate(constraints)
