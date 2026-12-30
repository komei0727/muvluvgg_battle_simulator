"""`search stat-plans` の表の出力。値は `search_stat_plans.stat_plans` の結果をそのまま写す。

表の欄の書き方は `search repair` の表と共有する。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from rich.console import Console
from rich.markup import escape
from rich.table import Table

from mlgg_lab_common.cli.table_output import print_unclipped

from .search_show_table import CONSTRAINT_STATUS_LABELS


def order_cell(rows: Sequence[Mapping[str, Any]]) -> str:
    return "\n→ ".join(f"{row['displayName']} {row['flooredSpeed']}" for row in rows)


def targets_cell(rows: Sequence[Mapping[str, Any]]) -> str:
    lines = []
    for row in rows:
        selected = row["selectedDisplayNames"]
        shown = (
            "契機しだい"
            if selected is None
            else " → ".join("・".join(names) or "なし" for names in selected)
        )
        lines.append(f"{row['constraintId']}: {shown}")
    return "\n".join(lines) or "-"


def constraints_cell(rows: Sequence[Mapping[str, Any]]) -> str:
    lines = []
    for row in rows:
        margin = "" if row["margin"] is None else f"（余裕 {row['margin']:.6g}）"
        optional = "" if row["required"] else "（任意）"
        status = CONSTRAINT_STATUS_LABELS[row["status"]]
        lines.append(f"{row['id']}{optional}: {status}{margin}")
    return "\n".join(lines)


def _gear(gear: Mapping[str, Any]) -> str:
    return f"{gear['stat']} {gear['tier']} {gear['grade']}"


def changes_cell(rows: Sequence[Mapping[str, Any]]) -> str:
    return "\n".join(
        f"{row['displayName']}: "
        + ", ".join(
            [
                *(f"-{_gear(gear)}" for gear in row["removed"]),
                *(f"+{_gear(gear)}" for gear in row["added"]),
            ]
        )
        for row in rows
    )


def print_stat_plans(result: Mapping[str, Any], console: Console | None = None) -> None:
    console = console or Console()
    parent = result["parent"]
    table = Table(
        title=f"ギア案（動かす能力: {', '.join(result['stats']) or 'なし'}）", show_lines=True
    )
    for column in ("案", "変更", "行動順（切り捨て後の速度）", "付与先", "制約", "変えるギア"):
        table.add_column(column, justify="right" if column == "変更" else "left")
    table.add_row(
        f"起点 {parent['reference']}",
        "0",
        order_cell(parent["actionOrder"]),
        targets_cell(parent["targets"]),
        constraints_cell(parent["constraints"]),
        "-",
    )
    for plan in result["plans"]:
        dropped = len(plan["droppedGears"])
        table.add_row(
            plan["label"],
            f"{plan['gearEdits']}個" + (f"\n（ほかの能力 -{dropped}）" if dropped else ""),
            order_cell(plan["actionOrder"]),
            targets_cell(plan["targets"]),
            constraints_cell(plan["constraints"]),
            changes_cell(plan["gearChanges"]),
        )
    print_unclipped(console, table)

    lines = []
    if parent["satisfied"]:
        found = "" if result["plans"] else "。ほかの行動順・付与先になる案は無い"
        lines.append(f"起点 {parent['reference']} はすでに制約を満たす{found}")
    lines += [f"満たせない: {reason['message']}" for reason in result["reasons"]]
    lines += [f"調べ切れていない: {item['message']}" for item in result["incompleteReasons"]]
    if result["limitReached"]:
        lines.append("ほかにも案がある（--limit を増やすと出る）")
    lines += [f"注意: {note['message']}" for note in result["notes"]]
    lines += [
        f"注意（{plan['label']}）: {note}" for plan in result["plans"] for note in plan["notes"]
    ]
    for line in lines:
        console.print(escape(line), soft_wrap=True)
