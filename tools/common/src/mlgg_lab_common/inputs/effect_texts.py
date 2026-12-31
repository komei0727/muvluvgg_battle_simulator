"""Catalog のユニット・メモリーから、原文（`raw/`）の効果文を引く。"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from pathlib import Path

from ..workspace import default_raw_dir
from .catalog import PLAYABLE, CatalogMemory, CatalogUnit
from .source_texts import SourceText, SourceTextError, load_source_texts

Entry = CatalogUnit | CatalogMemory


def definition_id(entry: Entry) -> str:
    if isinstance(entry, CatalogUnit):
        return entry.unit_definition_id
    return entry.memory_definition_id


def named(entry: Entry) -> str:
    return f"{entry.display_name}（{definition_id(entry)}）"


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
