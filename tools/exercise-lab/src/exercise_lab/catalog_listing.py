"""`exercise-lab units` / `memories` で共有する、条件の確認・効果文での絞り込み・注記。"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from pathlib import Path

from mlgg_lab_common.inputs.catalog import PLAYABLE, Catalog, CatalogMemory, CatalogUnit
from mlgg_lab_common.inputs.source_texts import SourceText, SourceTextError, load_source_texts
from mlgg_lab_common.workspace import default_raw_dir

from .search_pool import SearchPool

Entry = CatalogUnit | CatalogMemory


def definition_id(entry: Entry) -> str:
    if isinstance(entry, CatalogUnit):
        return entry.unit_definition_id
    return entry.memory_definition_id


def named(entry: Entry) -> str:
    return f"{entry.display_name}（{definition_id(entry)}）"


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


class EffectTexts:
    """Catalog の表示名で引く原文。"""

    def __init__(self, texts: Mapping[str, SourceText]) -> None:
        self._texts = texts

    @classmethod
    def load(cls, raw_dir: Path | None, kind: str) -> EffectTexts:
        root = raw_dir if raw_dir is not None else default_raw_dir()
        if root is None:
            raise SourceTextError(
                "tools/ の uv workspace の外で実行しているので、原文の置き場所が決まらない。"
                "--raw-dir で指定する"
            )
        try:
            return cls(load_source_texts(root / kind))
        except SourceTextError as error:
            raise SourceTextError(
                f"{error}（raw/ はローカル専用で、git worktree には無い。"
                "--raw-dir で raw/ のあるディレクトリを指定する）"
            ) from error

    def of(self, entry: Entry) -> SourceText | None:
        # 演習の敵は、元になったユニットと表示名が同じで効果が違うことがある。`raw/units/` に
        # あるのはプレイアブルの原文なので、敵には当てはめない。
        if isinstance(entry, CatalogUnit) and entry.category != PLAYABLE:
            return None
        return self._texts.get(entry.display_name)

    def matching[E: (CatalogUnit, CatalogMemory)](self, found: Sequence[E], query: str) -> list[E]:
        return [
            entry
            for entry in found
            if (text := self.of(entry)) is not None and text.mentions(query)
        ]

    def missing_note(self, found: Sequence[Entry]) -> list[str]:
        missing = [named(entry) for entry in found if self.of(entry) is None]
        if not missing:
            return []
        return [f"原文が無いので効果文を確かめていない: {len(missing)}件 {'、'.join(missing)}"]


def pool_notes(path: Path, pool: SearchPool, known_ids: Sequence[str]) -> list[str]:
    """どの範囲を使ったかと、Catalog に無くて一覧に出せないID。"""
    notes = [f"プール（{path}）: {line}" for line in pool.describe()]
    unknown = [entry for entry in pool.ids if entry not in set(known_ids)]
    if unknown:
        notes.append(f"プールにあるが Catalog に無い: {len(unknown)}件 {'、'.join(unknown)}")
    return notes
