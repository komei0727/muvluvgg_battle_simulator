"""案に書いた変更後の編成（`formation`・`formations`）を、親からの操作に直す。

操作へ直してから当てるので、許していない変更は操作で書いたときと同じ理由で弾かれ、同じ編成に
なる操作の列と同じ候補になる。
"""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from typing import Annotated

from pydantic import Field, StrictInt

from mlgg_lab_common.models import ConfigError, Spec
from mlgg_lab_common.models.formation import MAX_FORMATION_UNITS, MAX_MEMORIES
from mlgg_lab_common.search.candidate import (
    Candidate,
    CandidateUnit,
    CombinedCandidate,
    SearchCandidate,
)
from mlgg_lab_common.search.operations import OperationError
from mlgg_lab_common.search.problem import SearchProblem

from .search_combine_changes import match_members, operations_to
from .search_combine_formations import combined_operations_to
from .search_formation_diff import formation_size
from .search_round import Operation, apply_operations


class WrittenFormation(Spec):
    """変更後の1編成。`gears` を省いたユニットは、親にいれば親のギア、いなければ手持ちのギア。"""

    units: list[CandidateUnit] = Field(min_length=1, max_length=MAX_FORMATION_UNITS)
    # 省略を「メモリーなし」と読むと、書き忘れで全部外れる。
    memory_definition_ids: list[str] = Field(alias="memoryDefinitionIds", max_length=MAX_MEMORIES)


class NumberedFormation(WrittenFormation):
    formation_number: Annotated[StrictInt, Field(ge=1)] = Field(alias="formationNumber")


def operations_for(
    problem: SearchProblem,
    parent: SearchCandidate,
    formation: WrittenFormation | None,
    formations: Sequence[NumberedFormation] | None,
) -> list[Operation]:
    """`parent` を、書いた編成にする操作。作れなければ、操作で書いたときと同じ理由で止める。"""
    target = _target(parent, formation, formations)
    if target == parent:
        raise ConfigError("書いた編成は親と同じで、変更が無い")
    refused: ConfigError | OperationError | None = None
    for operations in _operations_to(problem, parent, target):
        try:
            if apply_operations(problem, parent, operations) == target:
                return operations
        except (ConfigError, OperationError) as error:
            # 書き方が複数あれば、変更の最も少ないものの理由を出す。
            refused = refused or error
    raise refused or ConfigError(
        "ユニットかメモリーの数が親と違う（数を増減する操作は無いので、親と同じ数だけ書く）"
    )


def _target(
    parent: SearchCandidate,
    formation: WrittenFormation | None,
    formations: Sequence[NumberedFormation] | None,
) -> SearchCandidate:
    if not isinstance(parent, CombinedCandidate):
        if formation is None:
            raise ConfigError("formations は複合戦術演習の探索でだけ書ける（formation に書く）")
        return _filled(parent, formation)
    if formations is None:
        raise ConfigError(
            "formation は戦術演習の探索でだけ書ける（formations に、変える編成を"
            " formationNumber 付きで書く）"
        )
    written = list(parent.formations)
    for item in formations:
        if item.formation_number > len(written):
            raise ConfigError(f"編成{item.formation_number}: 元の候補の編成は {len(written)} つ")
        # 複合戦術演習の候補の枠はギアを持たないので、別の編成から来たユニットも区別しなくてよい。
        written[item.formation_number - 1] = _candidate(item)
    return CombinedCandidate(formations=tuple(written))


def _candidate(written: WrittenFormation) -> Candidate:
    return Candidate(
        units=tuple(written.units), memoryDefinitionIds=tuple(written.memory_definition_ids)
    )


def _filled(parent: Candidate, written: WrittenFormation) -> Candidate:
    """`gears` を省いたユニットへ、親のギアを入れる。"""
    candidate = _candidate(written)
    if len(parent.units) != len(candidate.units):
        return candidate
    units = tuple(
        unit
        if member.joined or "gears" in unit.model_fields_set
        else unit.model_copy(update={"gears": parent.units[member.index].gears})
        for unit, member in zip(candidate.units, match_members(parent, candidate), strict=True)
    )
    return candidate.model_copy(update={"units": units})


def _operations_to(
    problem: SearchProblem, parent: SearchCandidate, target: SearchCandidate
) -> Iterator[list[Operation]]:
    if isinstance(target, CombinedCandidate):
        assert isinstance(parent, CombinedCandidate)
        yield from combined_operations_to(problem, parent, target)
        return
    assert isinstance(parent, Candidate)
    if formation_size(parent) == formation_size(target):
        yield operations_to(problem, parent, target)
