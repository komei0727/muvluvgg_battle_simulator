"""手持ち全体のギアの在庫台帳（`SearchProblem.gear_ledger`）との照合。

- `gear_shortages`: 編成の全枠で実際に送るギアの合計が、台帳の数を超える種類。
- `gear_moves`: 記録上の持ち主から、どのギアをどのユニットへ移せば候補の編成になるか。

ギアは能力・段階・等級が同じなら区別しない。台帳は探索の作成時に写し取ったもので、
ここでは手持ちデータを読み直さない。
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass

from ..models.formation import Gear
from .candidate import Candidate, effective_gears
from .problem import SearchProblem

GearKey = tuple[str, str, str]


def gear_key(gear: Gear) -> GearKey:
    return (gear.stat, gear.tier, gear.grade)


@dataclass(frozen=True)
class GearShortage:
    gear: Gear
    needed: int
    owned: int
    # そのギアを使うユニットと数。編成の並び順。
    users: dict[str, int]

    def describe(self) -> str:
        users = "、".join(f"{unit_id} {count}個" for unit_id, count in self.users.items())
        return (
            f"手持ちのギアが足りない（{'・'.join(gear_key(self.gear))}: "
            f"必要 {self.needed} 個 > 手持ち {self.owned} 個。使うユニット: {users}）"
        )


def gear_shortages(problem: SearchProblem, candidate: Candidate) -> list[GearShortage]:
    """在庫を超えるギア。`gear.inventory` が `OWNED` で台帳がある探索だけを判定する。"""
    if problem.gear.inventory != "OWNED" or problem.gear_ledger is None:
        return []
    owned = {gear_key(stock.gear): sum(stock.owners.values()) for stock in problem.gear_ledger}
    kinds: dict[GearKey, Gear] = {}
    users: dict[GearKey, dict[str, int]] = {}
    for unit in candidate.units:
        for gear in effective_gears(problem, unit):
            key = gear_key(gear)
            kinds.setdefault(key, gear)
            counts = users.setdefault(key, {})
            counts[unit.unit_definition_id] = counts.get(unit.unit_definition_id, 0) + 1
    return [
        GearShortage(kinds[key], needed, owned.get(key, 0), counts)
        for key, counts in users.items()
        if (needed := sum(counts.values())) > owned.get(key, 0)
    ]


@dataclass(frozen=True)
class GearMove:
    gear: Gear
    count: int
    # 記録上の持ち主。`None` は台帳に残りが無い（手持ちに無いギア）。
    source: str | None
    destination: str
    # 移動先の枠（`candidate.units` の番号）。同じユニットを複数枠に置けるので、IDでは決まらない。
    destination_index: int


def gear_moves(problem: SearchProblem, candidate: Candidate) -> list[GearMove] | None:
    """台帳の持ち主から候補の編成へ移すギア。台帳の無い探索では `None`（分からない）。

    自分の記録のギアは自分が使い、足りない分だけをほかから取る。編成内で外したギア（編成の
    並び順）→ 編成外のユニット（ユニットIDの順）の順に選ぶので、同じ候補なら毎回同じになる。
    """
    if problem.gear_ledger is None:
        return None
    # 種類ごとの、持ち主とまだ使っていない数。
    left = {gear_key(stock.gear): dict(stock.owners) for stock in problem.gear_ledger}
    members = list(dict.fromkeys(candidate.unit_ids()))
    missing: list[tuple[int, Gear]] = []
    # 先に全枠の「自分のギア」を差し引く。残りが、その編成で外したギアになる。
    for index, unit in enumerate(candidate.units):
        for gear in effective_gears(problem, unit):
            owners = left.get(gear_key(gear), {})
            if owners.get(unit.unit_definition_id, 0) > 0:
                owners[unit.unit_definition_id] -= 1
            else:
                missing.append((index, gear))

    moved: Counter[tuple[str | None, GearKey, int]] = Counter()
    kinds: dict[GearKey, Gear] = {}
    for index, gear in missing:
        key = gear_key(gear)
        kinds[key] = gear
        owners = left.get(key, {})
        order = [*members, *sorted(owners.keys() - set(members))]
        source = next((uid for uid in order if owners.get(uid, 0) > 0), None)
        if source is not None:
            owners[source] -= 1
        moved[source, key, index] += 1
    return [
        GearMove(kinds[key], count, source, candidate.units[index].unit_definition_id, index)
        for (source, key, index), count in moved.items()
    ]
