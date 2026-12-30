"""探索の設定ファイルから、使ってよいユニット・メモリー（プール）だけを読む。

`search init` の前に使うので、探索問題は組み立てない。書いてあるプールを読むだけなら、起点の
編成ファイルも要らない。
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from mlgg_lab_common.interactive.combined_settings import load_combined_starts
from mlgg_lab_common.models import FormationSpec

from .combined_search_config import CombinedSearchConfig, load_search_config
from .search_config import ConfiguredSpace, ExerciseSearchConfig, load_exercise_starts

PoolKind = Literal["unitPool", "memoryPool"]
_FIELDS = {"unitPool": "unit_pool", "memoryPool": "memory_pool"}


@dataclass(frozen=True)
class PoolRange:
    """同じプールを使う編成と、そのプール。"""

    ids: list[str]
    # 設定のどこに書いたものか。
    source: str
    # 複合戦術演習の編成番号。戦術演習では空。
    formation_numbers: tuple[int, ...] = ()


@dataclass(frozen=True)
class SearchPool:
    ranges: list[PoolRange]

    @property
    def ids(self) -> list[str]:
        return list(dict.fromkeys(entry for r in self.ranges for entry in r.ids))

    @property
    def differs_by_formation(self) -> bool:
        return len(self.ranges) > 1

    def formations_of(self, definition_id: str) -> str:
        """そのユニット・メモリーを使ってよい編成番号。"""
        return _numbers(
            [n for r in self.ranges if definition_id in r.ids for n in r.formation_numbers]
        )

    def describe(self) -> list[str]:
        """どの範囲を使ったか。"""
        lines = []
        for r in self.ranges:
            if not r.formation_numbers:
                where = ""
            elif self.differs_by_formation:
                where = f"編成{_numbers(r.formation_numbers)}: "
            else:
                where = "全編成: "
            lines.append(f"{where}{r.source}（{len(r.ids)}件）")
        return lines


def load_search_pool(path: Path, kind: PoolKind) -> SearchPool:
    path = path.resolve()
    config = load_search_config(path)
    if isinstance(config, ExerciseSearchConfig):
        ids = _written(config.space, kind)
        if ids is not None:
            return SearchPool([PoolRange(ids, f"space.{kind}")])
        return SearchPool([_of_starts(load_exercise_starts(path, config)[0], kind)])
    return _combined_pool(path, config, kind)


def _combined_pool(path: Path, config: CombinedSearchConfig, kind: PoolKind) -> SearchPool:
    """編成ごとの範囲・共通の範囲・起点の編成の順に、書いてあるものを使う（`formation_spaces`）。"""
    own = {
        space.formation_number: ids
        for space in config.formation_spaces
        if (ids := _written(space, kind)) is not None
    }
    everyone = range(1, config.formation_count + 1)
    ranges = [
        PoolRange(ids, f"formationSpaces の {kind}", (number,))
        for number, ids in sorted(own.items())
    ]
    others = tuple(number for number in everyone if number not in own)
    if others:
        ids = _written(config.space, kind)
        if ids is not None:
            shared = PoolRange(ids, f"space.{kind}", others)
        else:
            starts, _ = load_combined_starts(path, config)
            shared = _of_starts([f for start in starts for f in start], kind, others)
        ranges.append(shared)
    return SearchPool(sorted(ranges, key=lambda r: r.formation_numbers))


def _written(space: ConfiguredSpace, kind: PoolKind) -> list[str] | None:
    field = _FIELDS[kind]
    return getattr(space, field) if field in space.model_fields_set else None


def _of_starts(
    formations: list[FormationSpec], kind: PoolKind, numbers: tuple[int, ...] = ()
) -> PoolRange:
    used = (
        [unit.unit_definition_id for f in formations for unit in f.units]
        if kind == "unitPool"
        else [memory for f in formations for memory in f.memory_definition_ids]
    )
    return PoolRange(
        list(dict.fromkeys(used)), f"{kind} を書いていないので、起点の編成にあるもの", numbers
    )


def _numbers(numbers: list[int] | tuple[int, ...]) -> str:
    return "・".join(map(str, sorted(numbers)))
