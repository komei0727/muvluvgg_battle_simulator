"""複合戦術演習の候補どうしの、編成をまたぐ違い（出撃順とユニットの移動）を読む。

候補は操作の履歴を持たないので、編成の中身だけから読む。編成の対応は、変わるユニットと
メモリーが最も少なくなる並びにする。同じ少なさなら、並べ替えていないとみなす。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from itertools import permutations
from typing import Any

from mlgg_lab_common.search.candidate import Candidate, CombinedCandidate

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
