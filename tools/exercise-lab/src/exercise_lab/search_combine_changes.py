"""候補どうしの編成の差を取り出し、1つの編成に合わせる（`search combine` の計算の部分）。

差は操作の履歴ではなく、基準の候補と並べて読む。ユニットに付く変更（配置・ギア・並び）は
枠の番号ではなくユニットで持つので、別の軸で並びが変わっても別のユニットへ当たらない。
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any

from mlgg_lab_common.models import ConfigError, Gear, Position
from mlgg_lab_common.search.candidate import Candidate, CandidateUnit, effective_gears
from mlgg_lab_common.search.gears import GearKey, gear_key
from mlgg_lab_common.search.problem import SearchProblem

from .search_config import saved_moves
from .search_round import (
    Operation,
    ReplaceMemory,
    ReplaceUnit,
    SetGears,
    SetPositions,
    SwapMemories,
)

Gears = tuple[Gear, ...] | None


@dataclass(frozen=True)
class Member:
    """合わせる編成の1体。

    基準にいるユニットは基準での枠、入れたユニットは入れた枠で見分ける（同じユニットを
    複数枠に置ける探索があるので、ユニットIDだけでは決まらない）。
    """

    unit_id: str
    index: int
    joined: bool


@dataclass(frozen=True)
class Changes:
    """基準の候補から見た、1つの候補の変更。"""

    reference: str
    memories: Mapping[int, str]
    # 入っているユニットが変わった枠。
    slots: Mapping[int, Member]
    removed: frozenset[Member]
    # 基準にもいて、枠が変わったユニットと、その枠。
    order: Mapping[Member, int]
    positions: Mapping[Member, Position]
    gears: Mapping[Member, Gears]
    # `gears` のうち、実際に付けるギアも変わるユニット。手持ちと同じギアを書き出しただけの
    # ものは候補IDが変わるので `gears` に残すが、ほかの候補の変更とぶつかるとはみなさない。
    regeared: frozenset[Member]


@dataclass(frozen=True)
class Conflict:
    kind: str
    # 何がぶつかったか。
    subject: str
    # 候補の呼び名と、その候補の変更。
    changes: tuple[tuple[str, str], ...]
    index: int | None = None
    unit_id: str | None = None
    # 複合戦術演習で、衝突した編成の番号。
    formation_number: int | None = None

    def dump(self) -> dict[str, Any]:
        listed = "、".join(f"{reference}: {change}" for reference, change in self.changes)
        number = self.formation_number
        return {
            "kind": self.kind,
            "message": ("" if number is None else f"編成{number}: ")
            + f"{self.subject}（{listed}）",
            **({} if number is None else {"formationNumber": number}),
            "index": self.index,
            "unitDefinitionId": self.unit_id,
            "changes": [
                {"reference": reference, "change": change} for reference, change in self.changes
            ],
        }


def changes_from(
    problem: SearchProblem, base: Candidate, reference: str, candidate: Candidate
) -> Changes:
    for label, before, after in (
        ("ユニット", base.units, candidate.units),
        ("メモリー", base.memory_definition_ids, candidate.memory_definition_ids),
    ):
        if len(before) != len(after):
            raise ConfigError(
                f"{reference}: {label}の数が --base と違うので組み合わせられない"
                f"（{len(after)} と {len(before)}）"
            )
    members = match_members(base, candidate)
    slots, positions, gears, regeared = {}, {}, {}, set()
    for slot, (member, unit) in enumerate(zip(members, candidate.units, strict=True)):
        origin = base.units[member.index]
        if member.joined:
            # 入れたユニットは、その枠の配置と手持ちのギアのままなら、変更なしとみなす。
            origin = origin.model_copy(update={"unit_definition_id": member.unit_id, "gears": None})
        if member.joined or member.index != slot:
            slots[slot] = member
        if unit.position != origin.position:
            positions[member] = unit.position
        if unit.gears != origin.gears:
            gears[member] = unit.gears
            if _kinds(problem, unit) != _kinds(problem, origin):
                regeared.add(member)
    kept = set(members)
    return Changes(
        reference=reference,
        memories={
            index: after
            for index, (before, after) in enumerate(
                zip(base.memory_definition_ids, candidate.memory_definition_ids, strict=True)
            )
            if before != after
        },
        slots=slots,
        removed=frozenset(member for member in match_members(base, base) if member not in kept),
        order={member: slot for slot, member in slots.items() if not member.joined},
        positions=positions,
        gears=gears,
        regeared=frozenset(regeared),
    )


def match_members(base: Candidate, candidate: Candidate) -> list[Member]:
    """候補の枠ごとのユニット。同じ枠に残るユニットを先に、残りを枠の順に対応付ける。"""
    before, after = base.unit_ids(), candidate.unit_ids()
    left = [i for i, uid in enumerate(before) if after[i] != uid]
    members = []
    for slot, uid in enumerate(after):
        origin = slot if before[slot] == uid else next((i for i in left if before[i] == uid), None)
        if origin is not None and origin != slot:
            left.remove(origin)
        members.append(Member(uid, slot if origin is None else origin, joined=origin is None))
    return members


def _kinds(problem: SearchProblem, unit: CandidateUnit) -> list[GearKey]:
    return sorted(map(gear_key, effective_gears(problem, unit)))


class Combiner:
    """軸ごとの変更を基準の候補へ合わせる。結果は渡す順に依らない。"""

    def __init__(
        self,
        problem: SearchProblem,
        base: Candidate,
        base_reference: str,
        unit_name: Callable[[str], str],
        memory_name: Callable[[str], str],
    ) -> None:
        self._problem, self._base, self._reference = problem, base, base_reference
        self._unit, self._memory = unit_name, memory_name

    def combine(self, changes: Sequence[Changes]) -> tuple[Candidate | None, list[Conflict]]:
        """合わせた候補。ぶつかる変更があれば候補は `None` で、ぶつかった変更をすべて返す。"""
        conflicts = [
            *self._memory_conflicts(changes),
            *self._slot_conflicts(changes),
            *self._order_conflicts(changes),
            *self._removed_conflicts(changes),
            *self._position_conflicts(changes),
            *self._gear_conflicts(changes),
        ]
        if conflicts:
            return None, conflicts
        memories = list(self._base.memory_definition_ids)
        members = match_members(self._base, self._base)
        positions: dict[Member, Position] = {}
        for change in changes:
            for index, memory in change.memories.items():
                memories[index] = memory
            for slot, member in change.slots.items():
                members[slot] = member
            positions |= change.positions
        units = []
        for member in members:
            origin = self._base.units[member.index]
            units.append(
                CandidateUnit(
                    unitDefinitionId=member.unit_id,
                    position=positions.get(member, origin.position),
                    gears=self._gears(member, changes),
                )
            )
        candidate = Candidate(units=tuple(units), memoryDefinitionIds=tuple(memories))
        duplicates = self._duplicates(changes, members, candidate)
        return (None, duplicates) if duplicates else (candidate, [])

    def without_gears(self, changes: Sequence[Changes]) -> Candidate:
        """`combine` で合わせられる変更から、ギアの変更だけを除いた候補。"""
        plain = [replace(change, gears={}, regeared=frozenset()) for change in changes]
        candidate, _ = self.combine(plain)
        assert candidate is not None
        return candidate

    def _gears(self, member: Member, changes: Sequence[Changes]) -> Gears:
        written = [c.gears[member] for c in changes if member in c.regeared] or [
            c.gears[member] for c in changes if member in c.gears
        ]
        if not written:
            return None if member.joined else self._base.units[member.index].gears
        # 中身が同じでも並び順の違うギアは別の候補IDになるので、軸の順に依らず1つに決める。
        return min(written, key=lambda gears: (gears is not None, [*map(gear_key, gears or ())]))

    # -- ぶつかる変更 ------------------------------------------------------------

    def _memory_conflicts(self, changes: Sequence[Changes]) -> list[Conflict]:
        found = []
        for index in range(len(self._base.memory_definition_ids)):
            made = [(c.reference, c.memories[index]) for c in changes if index in c.memories]
            if len({memory for _, memory in made}) > 1:
                found.append(
                    Conflict(
                        "MEMORY_SLOT",
                        f"メモリーの{index + 1}枠目を違う内容へ変えている",
                        tuple((ref, self._memory(memory)) for ref, memory in made),
                        index=index,
                    )
                )
        return found

    def _slot_conflicts(self, changes: Sequence[Changes]) -> list[Conflict]:
        found = []
        for slot in range(len(self._base.units)):
            made = [(c.reference, c.slots[slot]) for c in changes if slot in c.slots]
            # 基準にいるユニットどうしの食い違いは、並びの衝突として出す。
            if len({member for _, member in made}) > 1 and any(m.joined for _, m in made):
                found.append(
                    Conflict(
                        "UNIT_SLOT",
                        f"ユニットの{slot + 1}枠目を違う内容へ変えている",
                        tuple((ref, self._unit(member.unit_id)) for ref, member in made),
                        index=slot,
                    )
                )
        return found

    def _order_conflicts(self, changes: Sequence[Changes]) -> list[Conflict]:
        made = [(c.reference, c.order) for c in changes if c.order]
        if all(order == made[0][1] for _, order in made):
            return []
        return [
            Conflict(
                "UNIT_ORDER",
                "ユニットの並びを違う内容へ変えている",
                tuple((ref, self._order_text(order)) for ref, order in made),
            )
        ]

    def _order_text(self, order: Mapping[Member, int]) -> str:
        return "・".join(f"{self._unit(m.unit_id)}を{slot + 1}枠目へ" for m, slot in order.items())

    def _removed_conflicts(self, changes: Sequence[Changes]) -> list[Conflict]:
        found = []
        for member in match_members(self._base, self._base):
            removing = [c.reference for c in changes if member in c.removed]
            touching = [(c.reference, text) for c in changes if (text := self._touch(c, member))]
            if removing and touching:
                found.append(
                    Conflict(
                        "REMOVED_UNIT",
                        f"外した{self._unit(member.unit_id)}を、別の候補が変えている",
                        (*((ref, "編成から外した") for ref in removing), *touching),
                        index=member.index,
                        unit_id=member.unit_id,
                    )
                )
        return found

    @staticmethod
    def _touch(change: Changes, member: Member) -> str:
        touched = [
            label
            for label, targets in (
                ("ギア", change.regeared),
                ("配置", change.positions),
                ("並び", change.order),
            )
            if member in targets
        ]
        return f"{'・'.join(touched)}を変えた" if touched else ""

    def _position_conflicts(self, changes: Sequence[Changes]) -> list[Conflict]:
        found = []
        for member in dict.fromkeys(m for c in changes for m in c.positions):
            made = [(c.reference, c.positions[member]) for c in changes if member in c.positions]
            if any(position != made[0][1] for _, position in made):
                found.append(
                    Conflict(
                        "UNIT_POSITION",
                        f"{self._unit(member.unit_id)}の配置を違う内容へ変えている",
                        tuple((ref, _place(position)) for ref, position in made),
                        unit_id=member.unit_id,
                    )
                )
        return found

    def _gear_conflicts(self, changes: Sequence[Changes]) -> list[Conflict]:
        found = []
        # 集合の並びは実行ごとに変わるので、`gears` の順（枠の順）で見る。
        for member in dict.fromkeys(m for c in changes for m in c.gears if m in c.regeared):
            made = [
                (c.reference, self._worn(member, c.gears[member]))
                for c in changes
                if member in c.regeared
            ]
            if any(kinds != made[0][1] for _, kinds in made):
                found.append(
                    Conflict(
                        "UNIT_GEARS",
                        f"{self._unit(member.unit_id)}のギアを違う内容へ変えている",
                        tuple((ref, _gears_text(kinds)) for ref, kinds in made),
                        unit_id=member.unit_id,
                    )
                )
        return found

    def _worn(self, member: Member, gears: Gears) -> list[GearKey]:
        unit = self._base.units[member.index].model_copy(
            update={"unit_definition_id": member.unit_id, "gears": gears}
        )
        return _kinds(self._problem, unit)

    # -- 合わせて初めて起きる重複 ---------------------------------------------------

    def _duplicates(
        self, changes: Sequence[Changes], members: Sequence[Member], candidate: Candidate
    ) -> list[Conflict]:
        space = self._problem.space
        found = []
        if not space.allow_duplicate_memories:
            memories = candidate.memory_definition_ids
            for memory, slots in _repeated(memories):
                made = [
                    (ref, f"{slot + 1}枠目")
                    for slot in slots
                    for ref in self._sources(changes, lambda c, slot=slot: slot in c.memories)
                ]
                found.append(
                    Conflict("DUPLICATE_MEMORY", f"{self._memory(memory)}が重複する", _merged(made))
                )
        if not space.allow_duplicate_units:
            for unit_id, slots in _repeated(candidate.unit_ids()):
                made = [
                    (ref, f"{slot + 1}枠目")
                    for slot in slots
                    for ref in self._sources(changes, lambda c, slot=slot: slot in c.slots)
                ]
                found.append(
                    Conflict(
                        "DUPLICATE_UNIT",
                        f"{self._unit(unit_id)}が重複する",
                        _merged(made),
                        unit_id=unit_id,
                    )
                )
        places = [(unit.position.row, unit.position.column) for unit in candidate.units]
        for _, slots in _repeated(places):
            made = [
                (ref, self._unit(members[slot].unit_id))
                for slot in slots
                for ref in self._sources(
                    changes,
                    lambda c, member=members[slot]: (
                        member in c.positions or (member.joined and member in c.slots.values())
                    ),
                )
            ]
            where = _place(candidate.units[slots[0]].position)
            found.append(Conflict("DUPLICATE_POSITION", f"配置 {where} が重複する", _merged(made)))
        return found

    def _sources(self, changes: Sequence[Changes], made: Callable[[Changes], bool]) -> list[str]:
        """その内容にした候補。どれも変えていなければ基準のまま。"""
        return [c.reference for c in changes if made(c)] or [self._reference]


def _repeated(values: Sequence[Any]) -> list[tuple[Any, list[int]]]:
    """2回以上出る値と、その枠。"""
    slots: dict[Any, list[int]] = {}
    for index, value in enumerate(values):
        slots.setdefault(value, []).append(index)
    return [(value, found) for value, found in slots.items() if len(found) > 1]


def _merged(made: Sequence[tuple[str, str]]) -> tuple[tuple[str, str], ...]:
    """同じ候補の変更を1つにまとめる。"""
    texts: dict[str, list[str]] = {}
    for reference, text in made:
        texts.setdefault(reference, []).append(text)
    return tuple((reference, "・".join(items)) for reference, items in texts.items())


def _place(position: Position) -> str:
    return f"column={position.column}, row={position.row}"


def _gears_text(kinds: Sequence[GearKey]) -> str:
    return ", ".join(f"{stat} {tier} {grade}" for stat, tier, grade in kinds) or "ギアなし"


# -- 操作への書き直し ----------------------------------------------------------------


def operations_to(problem: SearchProblem, base: Candidate, target: Candidate) -> list[Operation]:
    """`base` を `target` にする操作。人数とメモリー数は同じであること。"""
    moves = saved_moves(problem)
    operations: list[Operation] = []
    memories = list(base.memory_definition_ids)
    for index, memory in enumerate(target.memory_definition_ids):
        if memories[index] == memory:
            continue
        if not moves.replace_memories and memory in memories[index + 1 :]:
            # 並べ替えだけを許す探索。
            second = memories.index(memory, index + 1)
            operations.append(SwapMemories(first=index, second=second))
            memories[second] = memories[index]
        else:
            operations.append(ReplaceMemory(index=index, memoryId=memory))
        memories[index] = memory
    worn = []
    for index, (before, after) in enumerate(zip(base.units, target.units, strict=True)):
        replaced = before.unit_definition_id != after.unit_definition_id
        if replaced:
            operations.append(ReplaceUnit(index=index, unitId=after.unit_definition_id))
        # 入れ替えた枠のギアは、手持ちの記録に戻る。
        worn.append(None if replaced else before.gears)
    positions = tuple(unit.position for unit in target.units)
    if positions != tuple(unit.position for unit in base.units):
        operations.append(SetPositions(positions=positions))
    operations.extend(
        SetGears(index=index, gears=unit.gears)
        for index, unit in enumerate(target.units)
        if unit.gears != worn[index]
    )
    return operations
