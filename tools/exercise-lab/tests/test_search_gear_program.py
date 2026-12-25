"""整数計画のギアの規則が、候補の検査（`candidate_problems`）と同じ組だけを許すか。"""

from collections import Counter
from itertools import product

import pytest

from exercise_lab.search_stat_model import GearModel
from exercise_lab.search_stat_program import Deadline, GearProgram, _Expression, _Model
from mlgg_lab_common.models import Gear, Position
from mlgg_lab_common.search.candidate import Candidate, CandidateUnit
from mlgg_lab_common.search.constraints import candidate_problems
from mlgg_lab_common.search.gear_ledger import gear_key
from mlgg_lab_common.search.problem import SearchProblem


def gear(stat, grade="A"):
    return Gear(stat=stat, tier="III", grade=grade)


# 許可の中の速度、許可の外の速度と攻撃力、制約に出てこない会心率（`--removable` でだけ外せる）。
SPEED, SLOW, ATTACK, CRIT = (
    gear("ACTION_SPEED"),
    gear("ACTION_SPEED", "D"),
    gear("ATTACK"),
    gear("CRITICAL_RATE"),
)
KINDS = [SPEED, SLOW, ATTACK, CRIT]


def unit(gears):
    return Candidate(
        units=(
            CandidateUnit(
                unitDefinitionId="UNIT_A",
                position=Position(column=0, row="FRONT"),
                gears=None if gears is None else tuple(gears),
            ),
        ),
        memoryDefinitionIds=(),
    )


def search_problem(starts, **policy):
    return SearchProblem.model_validate(
        {
            "format": "TACTICAL_EXERCISE",
            "fixed": {"enemyFormation": {}},
            "training": {
                "academyLevels": {},
                "units": {"UNIT_A": {"gears": [SLOW.model_dump(), CRIT.model_dump()]}},
            },
            "space": {"unitPool": ["UNIT_A"], "memoryPool": []},
            "gear": {
                "mode": "ADJUSTABLE",
                "allowedStats": ["ACTION_SPEED"],
                "allowedGrades": ["A"],
                **policy,
            },
            "starts": [start.model_dump(mode="json", by_alias=True) for start in starts],
            "execution": {
                "candidateSeed": "c",
                "battleSeed": "b",
                "budget": {"maxSubmittedRuns": 1},
                "api": {"baseUrl": "http://localhost:3000"},
            },
            "method": {
                "proposer": {"componentId": "p", "version": "1"},
                "allocator": {"componentId": "a", "version": "1"},
                "estimator": {"componentId": "e", "version": "1"},
            },
        }
    )


@pytest.mark.parametrize("applies_to", ["ALL", "CHANGED"])
@pytest.mark.parametrize("most", [2, 9])
@pytest.mark.parametrize(
    "starts",
    [
        pytest.param([None], id="書いていない"),
        pytest.param([[CRIT, ATTACK]], id="1つ"),
        pytest.param([[SPEED], [SLOW, SLOW, ATTACK]], id="許可の外を含む2つ"),
        pytest.param([[CRIT, SLOW], [ATTACK, ATTACK], None], id="書いていない起点を含む3つ"),
    ],
)
def test_the_solver_accepts_exactly_the_gears_the_candidate_check_accepts(starts, most, applies_to):
    candidates = [unit(gears) for gears in starts]
    problem = search_problem(candidates, appliesTo=applies_to, maxGearsPerUnit=most)
    model = GearModel(
        {gear_key(g): 1.0 for g in KINDS[:3]}, {s: [(1, 1)] for s in ("ACTION_SPEED", "ATTACK")}
    )

    for parent in candidates:
        program = GearProgram(
            problem,
            parent,
            model,
            {0: [g for g in (parent.units[0].gears or (SLOW, CRIT)) if g == CRIT]},
            Deadline(60, lambda: 0.0),
            ("ACTION_SPEED", "ATTACK"),
        )
        worn = Counter(gear_key(g) for g in program.gears[0])
        crits = range(worn[gear_key(CRIT)] + 1)
        for numbers in product(range(4), range(4), range(3), crits):
            wanted = Counter({gear_key(g): n for g, n in zip(KINDS, numbers, strict=True)})
            pinned = _Model(program._base)
            for kind, number in wanted.items():
                count = program._slots[0].counts.get(kind, _Expression(worn[kind]))
                pinned.require(count, number, number)
            solved = pinned.solve({}, Deadline(60, lambda: 0.0)) is not None

            changed = unit([g for g, n in zip(KINDS, numbers, strict=True) for _ in range(n)])
            legal = +wanted == +worn or not candidate_problems(problem, changed)
            assert solved == legal, (starts, parent.units[0].gears, numbers)
