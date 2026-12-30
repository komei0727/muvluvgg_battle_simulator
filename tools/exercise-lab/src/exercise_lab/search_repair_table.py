"""`search repair` の表の出力。値は `search_repair.repair` の結果をそのまま写す。"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from rich.console import Console
from rich.markup import escape
from rich.table import Table

from mlgg_lab_common.cli.table_output import print_unclipped

from .search_stat_plans_table import changes_cell, constraints_cell, order_cell, targets_cell

STATUS_LABELS = {"OK": "直す必要なし", "REPAIRED": "直した", "UNREPAIRABLE": "直せない"}


def print_repairs(result: Mapping[str, Any], console: Console | None = None) -> None:
    console = console or Console()
    table = Table(title="案の修復", show_lines=True)
    for column in (
        "案",
        "結果",
        "変更",
        "直す前の行動順",
        "直した後の行動順（切り捨て後の速度）",
        "付与先",
        "制約",
        "変えるギア",
    ):
        table.add_column(column, justify="right" if column == "変更" else "left")
    lines = []
    for number, row in enumerate(result["proposals"], 1):
        label = row["label"] or f"{number}件目"
        before, after = row["requested"], row["result"]
        shown = after or before
        table.add_row(
            escape(label),
            STATUS_LABELS[row["status"]],
            f"{row['gearEdits']}個" if after else "-",
            order_cell(before["actionOrder"]) if before else "-",
            order_cell(after["actionOrder"]) if after else "-",
            escape(targets_cell(shown["targets"])) if shown else "-",
            escape(constraints_cell(row["constraints"])) or "-",
            changes_cell(row["gearChanges"]) or "-",
        )
        lines += detail_lines(label, row)
    print_unclipped(console, table)
    lines += [f"注意: {note['message']}" for note in result["notes"]]
    for line in lines:
        console.print(escape(line), soft_wrap=True)


def detail_lines(label: str, row: Mapping[str, Any]) -> list[str]:
    """表に収まらない、案1件の直した内容・残る違反・注意。"""
    return [
        *(f"直した（{label}）: {fixed['message']}" for fixed in row["fixed"]),
        *(
            f"元の案から変えた（{label}）: {changes_cell([_as_change(undone)])}"
            for undone in row["undoneGears"]
        ),
        *(f"残る違反（{label}）: {problem}" for problem in row["problems"]),
        *(f"直せない理由（{label}）: {reason['message']}" for reason in row["reasons"]),
        *(f"調べ切れていない（{label}）: {item['message']}" for item in row["incompleteReasons"]),
        *(f"注意（{label}）: {note}" for note in row["notes"]),
    ]


def _as_change(undone: Mapping[str, Any]) -> dict[str, Any]:
    return {**undone, "added": undone["restored"]}
