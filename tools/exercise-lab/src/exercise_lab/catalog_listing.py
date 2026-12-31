"""`exercise-lab units` / `memories` で共有する、条件の確認と注記。"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from pathlib import Path

from mlgg_lab_common.inputs.catalog import Catalog

from .search_pool import SearchPool


def described_conditions(conditions: Mapping[str, object]) -> str:
    """指定した条件を、打った形で並べる。"""
    written = [
        option if value is True else f"{option} {value}"
        for option, value in conditions.items()
        if value is not None and value is not False
    ]
    return " ".join(written) or "条件なし"


def unknown_value_errors(
    catalog: Catalog,
    *,
    attribute: str | None,
    unit_type: str | None,
    role: str | None,
    aptitude: str | None,
) -> list[str]:
    """Catalog のどのユニットも持たない値。打ち間違いを「該当なし」と区別する。"""
    known = {
        "--attribute": (attribute, {unit.attribute for unit in catalog.units}),
        "--type": (unit_type, {unit.unit_type for unit in catalog.units}),
        "--role": (role, {unit.role for unit in catalog.units}),
        "--aptitude": (aptitude, {a for unit in catalog.units for a in unit.position_aptitudes}),
    }
    return [
        f"{option} {value} は Catalog に無い値"
        f"（ある値: {', '.join(sorted(filter(None, values))) or 'なし'}）"
        for option, (value, values) in known.items()
        if value is not None and value.upper() not in values
    ]


def pool_notes(path: Path, pool: SearchPool, known_ids: Sequence[str]) -> list[str]:
    """どの範囲を使ったかと、Catalog に無くて一覧に出せないID。"""
    notes = [f"プール（{path}）: {line}" for line in pool.describe()]
    unknown = [entry for entry in pool.ids if entry not in set(known_ids)]
    if unknown:
        notes.append(f"プールにあるが Catalog に無い: {len(unknown)}件 {'、'.join(unknown)}")
    return notes
