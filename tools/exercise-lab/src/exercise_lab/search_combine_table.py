"""`search combine` の表の出力。値は `search_combine.combine` の結果をそのまま写す。"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from rich.console import Console
from rich.markup import escape
from rich.table import Table

from .search_repair_table import STATUS_LABELS, detail_lines
from .search_stat_plans_table import changes_cell, constraints_cell, order_cell, targets_cell
from .table_output import print_unclipped

_LABELS = {
    "OK": "そのまま使える",
    "REPAIRED": STATUS_LABELS["REPAIRED"],
    "REGISTERED": "登録済み",
    "DUPLICATE": "ほかの組と同じ",
    "CONFLICT": "衝突",
    "UNREPAIRABLE": STATUS_LABELS["UNREPAIRABLE"],
}


def print_combinations(result: Mapping[str, Any], console: Console | None = None) -> None:
    console = console or Console()
    rows = result["combinations"]
    table = Table(
        title=f"組み合わせ（起点 {escape(result['base']['reference'])}）", show_lines=True
    )
    for column in (
        "組",
        "結果",
        "ラベル",
        "行動順（切り捨て後の速度）",
        "付与先",
        "制約",
        "直すために変えるギア",
    ):
        table.add_column(column)
    lines = []
    for row in rows:
        name = " + ".join(source["reference"] for source in row["sources"])
        # 直せなかった組では、直す前の行動順と付与先を出す。
        shown = row["result"] or row["requested"]
        table.add_row(
            escape("\n".join(source["reference"] for source in row["sources"])),
            escape(_status_cell(row)),
            escape(row["label"] or "-"),
            escape(order_cell(shown["actionOrder"])) if shown else "-",
            escape(targets_cell(shown["targets"])) if shown else "-",
            escape(constraints_cell(row["constraints"])) or "-",
            changes_cell(row["gearChanges"]) or "-",
        )
        lines += [f"衝突（{name}）: {conflict['message']}" for conflict in row["conflicts"]]
        lines += detail_lines(name, row)
    print_unclipped(console, table)
    counts = "、".join(
        f"{label} {result['counts'][status]}"
        for status, label in _LABELS.items()
        if status in result["counts"]
    )
    for line in (
        f"{len(rows)}通り: {counts}",
        *lines,
        *(f"注意: {note['message']}" for note in result["notes"]),
    ):
        console.print(escape(line), soft_wrap=True)


def _status_cell(row: Mapping[str, Any]) -> str:
    label = _LABELS[row["status"]]
    if row["registered"] is not None:
        names = "・".join(row["registered"]["labels"]) or row["candidateId"]
        label += f"\n{names}（{row['registered']['completedRuns']}戦）"
    if row["duplicateOf"] is not None:
        label += f"\n{row['duplicateOf']}"
    if row["gearEdits"]:
        label += f"\nギア{row['gearEdits']}個を変更"
    return label
