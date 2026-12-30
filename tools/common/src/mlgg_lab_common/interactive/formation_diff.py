"""候補どうしの違い（編成の中身・出撃順・編成間のユニットの移動）を読む。

候補は操作の履歴を持たないので、編成の中身だけから読む。編成を並べた候補どうしの対応は、変わるユニットと
メモリーが最も少なくなる並びにする。同じ少なさなら、並べ替えていないとみなす。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from itertools import permutations, zip_longest
from typing import Any

from ..search.candidate import (
    Candidate,
    CombinedCandidate,
    SearchCandidate,
    dump_candidate,
    effective_gears,
)
from ..search.gears import gear_difference
from ..search.problem import SearchProblem

Order = tuple[int, ...]


def unchanged_order(candidate: CombinedCandidate) -> Order:
    return tuple(range(1, len(candidate.formations) + 1))


def formation_orders(before: CombinedCandidate, after: CombinedCandidate) -> list[Order]:
    """`after` の編成番号ごとに対応する `before` の編成番号。変更の少ない並びから順に返す。

    編成の数は同じであること。
    """

    def cost(order: Order) -> tuple[int, int, int, Order]:
        pairs = [
            (before.formations[number - 1], formation)
            for number, formation in zip(order, after.formations, strict=True)
        ]
        return (
            # 人数やメモリー数の違う編成は、枠ごとに比べられないので、なるべく対応させない。
            sum(formation_size(a) != formation_size(b) for a, b in pairs),
            sum(_replaced(a, b) for a, b in pairs),
            sum(_rearranged(a, b) for a, b in pairs),
            order,
        )

    return sorted(permutations(unchanged_order(before)), key=cost)


def formation_size(formation: Candidate) -> tuple[int, int]:
    return len(formation.units), len(formation.memory_definition_ids)


def _replaced(before: Candidate, after: Candidate) -> int:
    """出入りしたユニットとメモリーの数。"""
    return sum(
        ((Counter(a) - Counter(b)) + (Counter(b) - Counter(a))).total()
        for a, b in (
            (before.unit_ids(), after.unit_ids()),
            (before.memory_definition_ids, after.memory_definition_ids),
        )
    )


def _rearranged(before: Candidate, after: Candidate) -> int:
    """枠ごとに見て、中身の違う枠の数。"""
    return sum(a != b for a, b in zip(before.units, after.units, strict=False)) + sum(
        a != b
        for a, b in zip(before.memory_definition_ids, after.memory_definition_ids, strict=False)
    )


def unit_moves(
    before: CombinedCandidate, after: CombinedCandidate, order: Order
) -> list[dict[str, Any]]:
    """両方の候補にいて、入っている編成が変わったユニット。

    編成が丸ごと動いただけのユニットは含めない。`before`・`after` は、そのユニットのいる枠の
    すべて。`after` の枠には、その編成に対応する `before` の編成番号も添える。
    """
    old, new = _slots(before), _slots(after)
    moves = []
    for uid, slots in old.items():
        if uid not in new:
            continue
        entered = [
            slot | {"beforeFormationNumber": order[slot["formationNumber"] - 1]}
            for slot in new[uid]
        ]
        was = {slot["formationNumber"] for slot in slots}
        now = {slot["beforeFormationNumber"] for slot in entered}
        if was == now:
            continue
        kind = "REAPPEARED" if was < now else "WITHDRAWN" if now < was else "MOVED"
        moves.append({"kind": kind, "unitDefinitionId": uid, "before": slots, "after": entered})
    return moves


def _slots(candidate: CombinedCandidate) -> dict[str, list[dict[str, int]]]:
    slots: dict[str, list[dict[str, int]]] = {}
    for number, formation in enumerate(candidate.formations, start=1):
        for index, uid in enumerate(formation.unit_ids()):
            slots.setdefault(uid, []).append({"formationNumber": number, "index": index})
    return slots


def difference_lines(
    diff: Mapping[str, Any], unit_name: Callable[[str], str], memory_name: Callable[[str], str]
) -> list[str]:
    """`formation_changes` の結果（編成・ユニット・メモリーの数が同じもの）を読む文。

    編成番号はすべて元の候補の番号で書く。元と新しい番号が混ざると、出撃順も変えた候補で
    どこへ移ったかを読み違えるため。
    """
    lines = []
    if diff["formationOrder"] is not None:
        lines.append(f"出撃順: {_numbers(diff['formationOrder'], ' → ')}")
    lines += [
        f"{unit_name(move['unitDefinitionId'])}: {_move_text(move)}" for move in diff["unitMoves"]
    ]
    for formation in sorted(diff["formations"], key=lambda item: item["beforeFormationNumber"]):
        where = f"編成{formation['beforeFormationNumber']}"
        lines += [
            f"{where} {unit['index'] + 1}枠目: {_unit_text(unit, unit_name)}"
            for unit in formation["units"]
        ]
        memories = formation["memories"]
        if memories is not None:
            pairs = zip(memories["before"], memories["after"], strict=True)
            lines += [
                f"{where} メモリー{index}枠目: {memory_name(old)} → {memory_name(new)}"
                for index, (old, new) in enumerate(pairs, start=1)
                if old != new
            ]
    return lines


def _move_text(move: Mapping[str, Any]) -> str:
    was = [slot["formationNumber"] for slot in move["before"]]
    now = [slot["beforeFormationNumber"] for slot in move["after"]]
    left = _numbers([number for number in was if number not in now])
    entered = _numbers([number for number in now if number not in was])
    if move["kind"] == "REAPPEARED":
        return f"{entered}に再登場"
    if move["kind"] == "WITHDRAWN":
        return f"{left}への登場をやめた"
    return f"{left} → {entered}"


def _numbers(numbers: Sequence[int], separator: str = "・") -> str:
    return separator.join(f"編成{number}" for number in numbers)


def _unit_text(change: Mapping[str, Any], unit_name: Callable[[str], str]) -> str:
    before, after = change["before"], change["after"]
    places = [f"{side['position']['row']} {side['position']['column']}" for side in (before, after)]
    moved = f"配置 {places[0]} → {places[1]}"
    names = [unit_name(side["unitDefinitionId"]) for side in (before, after)]
    if before["unitDefinitionId"] == after["unitDefinitionId"]:
        return f"{names[0]} の{moved}"
    return f"{names[0]} → {names[1]}" + ("" if places[0] == places[1] else f"（{moved}）")


def first_changed_formation(baseline: CombinedCandidate, candidate: CombinedCandidate) -> int:
    """違う編成のうち、最も前の番号。候補は違う内容であること。"""
    return next(
        number
        for number, (before, after) in enumerate(
            zip_longest(baseline.formations, candidate.formations), start=1
        )
        if before != after
    )


def formation_changes(
    problem: SearchProblem, baseline: SearchCandidate, candidate: SearchCandidate
) -> dict:
    """2つの候補の違い。

    複合戦術演習では、出撃順の違い（`formationOrder`: 候補の出撃順に並べた基準の編成番号）、
    編成間のユニットの移動、対応する編成どうしで違いのあるものを返す。編成の数が違う候補は、
    同じ番号の編成どうしで比べる。
    """
    if not isinstance(baseline, CombinedCandidate) or not isinstance(candidate, CombinedCandidate):
        return _single_formation_changes(problem, baseline, candidate)
    order = unchanged_order(candidate)
    if len(baseline.formations) == len(candidate.formations):
        order = formation_orders(baseline, candidate)[0]
        formations = [baseline.formations[number - 1] for number in order]
    else:
        formations = list(baseline.formations)
    return {
        "formationOrder": None if order == unchanged_order(candidate) else list(order),
        "unitMoves": unit_moves(baseline, candidate, order),
        "formations": [
            {
                "formationNumber": number,
                "beforeFormationNumber": None
                if before is None
                else number
                if after is None
                else order[number - 1],
            }
            | (
                {"before": _dumped(before), "after": _dumped(after)}
                if before is None or after is None
                else _single_formation_changes(problem, before, after)
            )
            for number, (before, after) in enumerate(
                zip_longest(formations, candidate.formations), start=1
            )
            if before != after
        ],
    }


def _dumped(formation: Candidate | None) -> dict | None:
    """編成数の違う候補の、片方にだけある編成。"""
    return None if formation is None else dump_candidate(formation)


def _single_formation_changes(
    problem: SearchProblem, baseline: Candidate, candidate: Candidate
) -> dict:
    a, b = dump_candidate(baseline), dump_candidate(candidate)
    units = []
    for index in range(max(len(baseline.units), len(candidate.units))):
        configurations = []
        for side, spec in ((baseline, a), (candidate, b)):
            if index >= len(side.units):
                configurations.append(None)
            else:
                gears = effective_gears(problem, side.units[index])
                configurations.append(
                    spec["units"][index]
                    | {"gears": [gear.model_dump(mode="json") for gear in gears]}
                )
        before, after = configurations
        if before != after:
            units.append({"index": index, "before": before, "after": after})
    return {
        "units": units,
        "memories": {
            "before": a["memoryDefinitionIds"],
            "after": b["memoryDefinitionIds"],
        }
        if a["memoryDefinitionIds"] != b["memoryDefinitionIds"]
        else None,
    }


def gear_changes_view(
    problem: SearchProblem,
    before: Candidate,
    after: Candidate,
    name: Callable[[str], str] | None = None,
) -> list[dict[str, Any]]:
    """ユニットの並びが同じ2つの候補の、枠ごとのギアの違い。`name` を渡すと表示名も入れる。"""
    changes = []
    for index, (old, new) in enumerate(zip(before.units, after.units, strict=True)):
        removed, added = gear_difference(
            effective_gears(problem, old), effective_gears(problem, new)
        )
        if removed or added:
            unit_id = new.unit_definition_id
            changes.append(
                {"index": index, "unitDefinitionId": unit_id}
                | ({} if name is None else {"displayName": name(unit_id)})
                | {
                    "removed": [gear.model_dump(mode="json") for gear in removed],
                    "added": [gear.model_dump(mode="json") for gear in added],
                }
            )
    return changes


def gears_from_record_view(
    problem: SearchProblem, candidate: Candidate, name: Callable[[str], str] | None = None
) -> list[dict[str, Any]]:
    """手持ちデータの記録から、枠ごとに外すギアと付けるギア。

    設定（`trainingOverrides`）でギアを書いたユニットは、そのギアを記録とみなす。
    """
    recorded = candidate.model_copy(
        update={"units": [unit.model_copy(update={"gears": None}) for unit in candidate.units]}
    )
    return gear_changes_view(problem, recorded, candidate, name)
