"""付与先一致率の表示。値は `search_target_rate` の結果をそのまま写す。"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from rich.console import Console
from rich.table import Table
from rich.text import Text

from mlgg_lab_common.cli.table_output import print_unclipped


def percentage(hits: int, total: int) -> str:
    """整数の割合。1回でも外れていれば100%、1回でも当たっていれば0%とは書かない。"""
    if hits in (0, total):
        return "0%" if hits == 0 else "100%"
    return f"{min(99, max(1, round(100 * hits / total)))}%"


def rate_text(row: Mapping[str, Any], runs: int) -> str:
    """割合は再生した試行だけの値なので、回数と試行数を必ず添える。"""
    status = row["status"]
    if status == "NOT_APPLICABLE":
        return "対象外"
    if status == "NOT_ACTIVATED":
        return f"発動なし（{runs}試行）"
    if status == "NOT_RECORDED":
        return f"発動なしか相手なし（{runs}試行）"
    if status == "UNDETERMINED":
        return f"相手なし・不明のみ（{runs}試行）"
    unknown = f"、不明{row['unknown']}" if row["unknown"] else ""
    if row["to"] is None:
        return f"{row['total']}回（{runs}試行{unknown}）"
    share = percentage(row["hits"], row["total"])
    return f"{share}（{row['hits']}/{row['total']}、{runs}試行{unknown}）"


def constraint_lines(entry: Mapping[str, Any] | None) -> list[str]:
    """`compare` の1候補の欄。制約ごとに1行。"""
    if entry is None:
        return ["—"]
    return [f"{row['id']}: {rate_text(row, entry['runs'])}" for row in entry["rates"]]


def print_target_rates(result: Mapping[str, Any], console: Console | None = None) -> None:
    console = console or Console()
    table = Table(
        title=Text(f"付与先一致率（{result['phase']} / seed {result['seed']}）"), show_lines=True
    )
    for column in ("案", "制約", "指定", "狙う相手", "一致率", "相手ごとの回数", "相手なし"):
        table.add_column(column, justify="right" if column == "相手なし" else "left")
    for entry in result["candidates"]:
        name = ", ".join(entry["labels"]) or entry["candidateId"]
        for row in entry["rates"]:
            # ラベル・制約の名前は利用者の書いた文字列なので、マークアップとして解釈させない。
            cells = (
                name,
                row["id"] or "—",
                " ".join(filter(None, (row["source"], row["binding"]))),
                "・".join(row["to"] or ["—"]),
                rate_text(row, entry["runs"]),
                "、".join(f"{t['unitDefinitionId']} {t['count']}" for t in row["targets"]) or "—",
                f"{row['noTarget']}{'' if row['noTargetRecorded'] else '以上'}",
            )
            table.add_row(*map(Text, cells))
    print_unclipped(console, table)
    rows = [row for entry in result["candidates"] for row in entry["rates"]]
    if any(row["status"] != "NOT_APPLICABLE" and not row["noTargetRecorded"] for row in rows):
        console.print(
            Text(
                "相手なし: メモリーは、相手が1人もいなかった回がログに残らない。"
                "発動しなかった回と見分けられないので、数えられた分だけを出す"
            ),
            soft_wrap=True,
        )
    if any(row["unknown"] for row in rows):
        console.print(
            Text("不明: 発動したが相手を選ばずに終わった回。割合の分母に入れない"), soft_wrap=True
        )
    for note in result["notes"]:
        console.print(Text(f"注意: {note['message']}"), soft_wrap=True)
