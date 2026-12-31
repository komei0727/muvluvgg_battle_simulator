"""数の並んだ表。端末の表と GitHub 形式の markdown に、同じ中身を出す。"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from rich.cells import cell_len
from rich.console import Console
from rich.table import Table
from rich.text import Text

from mlgg_lab_common.cli.table_output import print_unclipped
from mlgg_lab_common.interactive.report_parts import markdown_table


@dataclass(frozen=True)
class Grid:
    title: str
    header: Sequence[str]
    rows: Sequence[Sequence[str]]
    # 左寄せの列。
    text: frozenset[int]
    notes: Sequence[str] = ()


def print_grid(console: Console, grid: Grid) -> None:
    table = Table(
        title=grid.title,
        caption=Text("\n".join(grid.notes)) if grid.notes else None,
        caption_justify="left",
        # 列の少ない表でも、題名を折り返さない。
        min_width=cell_len(grid.title),
    )
    for index, header in enumerate(grid.header):
        table.add_column(header, justify="left" if index in grid.text else "right")
    for row in grid.rows:
        # id は利用者の書いた文字列なので、マークアップとして解釈させない。
        table.add_row(*map(Text, row))
    print_unclipped(console, table)


def markdown_grid(grid: Grid) -> list[str]:
    """空行で区切ってつなぐ、見出し・表・注記。"""
    numeric = [i for i in range(len(grid.header)) if i not in grid.text]
    parts = [f"### {grid.title}", markdown_table(grid.header, grid.rows, numeric=numeric)]
    return [*parts, "\n".join(f"- {note}" for note in grid.notes)] if grid.notes else parts
