"""複合戦術演習の候補（1〜3編成の並び）: 識別・編成ごとの範囲・登場回数の上限・保存。"""

import pytest
from pydantic import ValidationError

from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.models import Position
from mlgg_lab_common.search.candidate import (
    Candidate,
    CandidateUnit,
    CombinedCandidate,
    Origin,
    dump_candidate,
    load_candidate,
    materialize,
)
from mlgg_lab_common.search.constraints import candidate_problems, problem_problems
from mlgg_lab_common.search.operations import (
    FormationSlot,
    OperationError,
    copy_unit,
    reorder_formations,
    swap_units_between,
)
from mlgg_lab_common.search.problem import SearchProblem, dump_problem, load_problem

F0, F1 = (Position(column=c, row="FRONT") for c in range(2))


class Adapter:
    """編成列をそのまま受け取るアダプターの代役（common のテストはラボをimportできない）。"""

    format = "COMBINED_EXERCISE"

    def fixed_problems(self, fixed):
        return []

    def build_input(self, problem, allies):
        assert isinstance(allies, list)

    def catalog_problems(self, problem, catalog):
        return []


def formation(*units, memories=("MEM_X",)):
    return Candidate(
        units=tuple(CandidateUnit(unitDefinitionId=u, position=p) for u, p in units),
        memoryDefinitionIds=memories,
    )


FIRST = formation(("UNIT_A", F0), ("UNIT_B", F1))
SECOND = formation(("UNIT_C", F0), memories=("MEM_Y",))
START = CombinedCandidate(formations=(FIRST, SECOND))
POOL = {"unitPool": ["UNIT_A", "UNIT_B", "UNIT_C", "UNIT_D"], "memoryPool": ["MEM_X", "MEM_Y"]}


def problem(**overrides):
    return SearchProblem.model_validate(
        {
            "format": "COMBINED_EXERCISE",
            "fixed": {"encounterId": "ENC"},
            "training": {
                "academyLevels": {},
                "units": {"UNIT_A": {"level": 300, "gears": []}, "UNIT_C": {"level": 250}},
            },
            "space": POOL,
            "formationSpaces": [POOL, POOL],
            "starts": [START],
            "execution": {
                "candidateSeed": "g",
                "battleSeed": "b",
                "budget": {"maxSubmittedRuns": 10},
            },
            "method": {
                role: {"componentId": role, "version": "1"}
                for role in ("proposer", "allocator", "estimator")
            },
        }
        | overrides
    )


def swapped(index, replacement):
    formations = list(START.formations)
    formations[index] = replacement
    return CombinedCandidate(formations=tuple(formations))


# -- 識別 ----------------------------------------------------------------------


def test_the_id_depends_on_the_content_and_the_sortie_order():
    same = CombinedCandidate.model_validate(dump_candidate(START))
    moved = formation(("UNIT_A", F1), ("UNIT_B", F0))
    other_memory = FIRST.model_copy(update={"memory_definition_ids": ("MEM_Y",)})
    variants = [
        START,
        CombinedCandidate(formations=(SECOND, FIRST)),
        CombinedCandidate(formations=(FIRST,)),
        swapped(0, moved),
        swapped(0, other_memory),
    ]

    assert same.candidate_id == START.candidate_id
    assert len({c.candidate_id for c in variants}) == len(variants)
    # 1編成だけの並びも、戦術演習の候補とは別の候補である。
    assert variants[2].candidate_id != FIRST.candidate_id


def test_the_single_formation_id_is_pinned():
    # 作成済みの探索DBが持つIDなので、候補の型を足しても変わってはならない。
    assert FIRST.candidate_id == "c-83687225ae0ac877889bfbec"


def test_a_candidate_has_one_to_three_formations():
    for count in (0, 4):
        with pytest.raises(ValidationError):
            CombinedCandidate(formations=(FIRST,) * count)


def test_saved_candidates_are_read_back_as_the_type_they_were_written(tmp_path):
    assert load_candidate(dump_candidate(START)) == START
    assert load_candidate(dump_candidate(FIRST)) == FIRST

    path = tmp_path / "search.sqlite3"
    original = problem(appearances={"default": 1, "units": {"UNIT_A": 2}})
    SqliteSearchStore.create(
        path, "s", original, [(START.candidate_id, START, Origin(kind="START"))]
    ).close()
    with SqliteSearchStore.open(path) as store:
        assert store.load_problem() == original
        assert [p.candidate for p in store.proposals()] == [START]


def test_every_formation_gets_the_training_of_its_units():
    first, second = materialize(problem(), START)

    assert [u.unit_definition_id for u in first.units] == ["UNIT_A", "UNIT_B"]
    assert first.units[0].level == 300 and second.units[0].level == 250
    assert second.memory_definition_ids == ["MEM_Y"]
    assert first.academy_levels == second.academy_levels is not None


# -- 探索問題 --------------------------------------------------------------------


def test_the_problem_and_its_starts_must_have_the_same_shape():
    for broken in (
        {"starts": [FIRST]},
        {"formationSpaces": None},
        {"constraints": {"units": [{"id": "x", "anyOf": ["UNIT_A"], "min": 1}]}},
    ):
        with pytest.raises(ValidationError):
            problem(**broken)
    with pytest.raises(ValidationError):
        problem(format="TACTICAL_EXERCISE", formationSpaces=None)
    with pytest.raises(ValidationError):
        problem(format="TACTICAL_EXERCISE", starts=[FIRST])


def test_a_problem_without_combined_settings_is_saved_without_their_keys():
    single = problem(format="TACTICAL_EXERCISE", starts=[FIRST], formationSpaces=None)

    payload = dump_problem(single)
    assert not {"formationSpaces", "appearances"} & set(payload)
    assert load_problem(payload) == single


# -- 制約 ----------------------------------------------------------------------


def test_the_same_unit_may_appear_in_another_formation_but_not_twice_in_one():
    again = swapped(1, formation(("UNIT_A", F0), memories=("MEM_X",)))
    assert candidate_problems(problem(), again) == []

    twice = swapped(1, formation(("UNIT_C", F0), ("UNIT_C", F1), memories=("MEM_Y", "MEM_Y")))
    problems = candidate_problems(problem(), twice)
    assert len(problems) == 2
    assert all(p.startswith("編成2: ") and "重複" in p for p in problems)


def test_the_appearance_limit_counts_formations():
    again = swapped(1, formation(("UNIT_A", F0), memories=("MEM_X",)))

    [found] = candidate_problems(problem(appearances={"default": 1}), again)
    assert "UNIT_A" in found and "2" in found and "上限 1" in found
    # ユニットごとの上限は全体の上限より優先する。
    relaxed = problem(appearances={"default": 1, "units": {"UNIT_A": 2}})
    assert candidate_problems(relaxed, again) == []
    only_b = problem(appearances={"units": {"UNIT_B": 1}})
    assert candidate_problems(only_b, again) == []
    with pytest.raises(ValidationError):
        problem(appearances={})


def test_each_formation_has_its_own_fixed_entries_and_pool():
    fixed = POOL | {
        "fixedUnits": [{"unitDefinitionId": "UNIT_A"}],
        "fixedMemories": [{"memoryDefinitionId": "MEM_X", "index": 0}],
    }
    limited = problem(formationSpaces=[fixed, POOL | {"unitPool": ["UNIT_C", "UNIT_D"]}])
    assert problem_problems(limited, Adapter()) == []

    changed = swapped(0, formation(("UNIT_B", F0), memories=("MEM_Y",)))
    problems = candidate_problems(limited, changed)
    assert len(problems) == 2
    assert all(p.startswith("編成1: 固定") for p in problems)
    # 編成2で使えるのは C・D だけで、編成1の範囲は掛からない。
    assert candidate_problems(limited, swapped(1, formation(("UNIT_D", F0)))) == []
    [outside] = candidate_problems(limited, swapped(1, formation(("UNIT_B", F0))))
    assert outside.startswith("編成2: ") and "プールに無い" in outside


def test_more_formations_than_the_problem_declares_are_a_violation():
    third = CombinedCandidate(formations=(*START.formations, SECOND))

    assert any("編成数 3" in p for p in candidate_problems(problem(), third))


def test_a_candidate_of_the_other_shape_is_a_violation():
    assert candidate_problems(problem(), FIRST)


def test_problem_validation_names_the_formation_and_the_unknown_unit():
    broken = problem(
        formationSpaces=[POOL, POOL | {"minUnits": 3, "maxUnits": 2}],
        appearances={"units": {"UNIT_Z": 1}},
    )

    problems = problem_problems(broken, Adapter())
    assert any(p.startswith("編成2: ") and "minUnits 3" in p for p in problems)
    assert any("appearances" in p and "UNIT_Z" in p for p in problems)


def test_an_illegal_start_is_reported_with_its_formation():
    [found] = problem_problems(
        problem(formationSpaces=[POOL, POOL | {"unitPool": ["UNIT_D"]}]), Adapter()
    )

    assert found.startswith("starts[0]: 編成2: ")


# -- 編成をまたぐ操作 -------------------------------------------------------------

THIRD = formation(("UNIT_D", F1), memories=())
THREE = CombinedCandidate(formations=(FIRST, SECOND, THIRD))


def test_reordering_moves_whole_formations():
    turned = reorder_formations(THREE, (3, 1, 2))

    assert turned.formations == (THIRD, FIRST, SECOND)


@pytest.mark.parametrize("order", [(1, 2), (1, 1, 2), (0, 1, 2), (1, 2, 4), (1, 2, 3, 3)])
def test_an_order_must_name_every_formation_once(order):
    with pytest.raises(OperationError, match="1〜3"):
        reorder_formations(THREE, order)


def test_swapped_units_take_the_place_and_position_of_each_other():
    geared = CandidateUnit(unitDefinitionId="UNIT_B", position=F1, gears=())
    first = FIRST.model_copy(update={"units": (FIRST.units[0], geared)})
    parent = CombinedCandidate(formations=(first, SECOND, THIRD))

    swapped_units = swap_units_between(parent, FormationSlot(1, 1), FormationSlot(2, 0))

    a, c, third = swapped_units.formations
    assert [(u.unit_definition_id, u.position) for u in a.units] == [
        ("UNIT_A", F0),
        ("UNIT_C", F1),
    ]
    # ギアの指定も、枠ではなくユニットに付いて移る。
    [moved] = c.units
    assert (moved.unit_definition_id, moved.position, moved.gears) == ("UNIT_B", F0, ())
    assert (a.memory_definition_ids, c.memory_definition_ids) == (("MEM_X",), ("MEM_Y",))
    assert third is THIRD


def test_a_swap_may_choose_where_each_unit_stands():
    rear = Position(column=2, row="REAR")

    result = swap_units_between(
        THREE, FormationSlot(1, 0), FormationSlot(2, 0), first_position=rear, second_position=F0
    )

    assert result.formations[1].units[0].position == rear
    assert result.formations[0].units[0].position == F0


def test_a_copied_unit_stays_where_it_was():
    result = copy_unit(THREE, FormationSlot(1, 1), FormationSlot(3, 0))

    assert result.formations[:2] == (FIRST, SECOND)
    assert result.formations[2].unit_ids() == ["UNIT_B"]
    assert result.formations[2].units[0].position == F1


@pytest.mark.parametrize("operation", [swap_units_between, copy_unit])
@pytest.mark.parametrize(
    ("other", "expected"),
    [
        (FormationSlot(4, 0), "編成4"),
        (FormationSlot(0, 0), "編成0"),
        (FormationSlot(2, 1), "編成2: ユニットの添字 1"),
        (FormationSlot(1, 1), "同じ編成"),
    ],
)
def test_a_slot_outside_the_parent_or_in_the_same_formation_is_rejected(operation, other, expected):
    with pytest.raises(OperationError, match=expected):
        operation(THREE, FormationSlot(1, 0), other)
