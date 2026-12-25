"""ギアの種類（能力・段階・等級）の数え方。種類が同じギアは区別しない。"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence

from ..models.formation import Gear

GearKey = tuple[str, str, str]


def gear_key(gear: Gear) -> GearKey:
    return (gear.stat, gear.tier, gear.grade)


def gear_difference(before: Sequence[Gear], after: Sequence[Gear]) -> tuple[list[Gear], list[Gear]]:
    """外したギアと足したギア（種類の順）。"""
    kinds = {gear_key(gear): gear for gear in (*before, *after)}
    old, new = Counter(map(gear_key, before)), Counter(map(gear_key, after))
    return (
        [kinds[key] for key in sorted((old - new).elements())],
        [kinds[key] for key in sorted((new - old).elements())],
    )
