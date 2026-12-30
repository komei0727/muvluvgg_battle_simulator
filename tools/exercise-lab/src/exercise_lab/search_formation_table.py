"""複合戦術演習の、編成ごとの成績の表（端末の表・GitHub 形式の markdown）。

値は `compare_candidates` の集計をそのまま写す。候補の並びは合計スコアの表にそろえる。
"""

from __future__ import annotations

from collections.abc import Iterator, Mapping, Sequence
from typing import Any

from rich.console import Console
from rich.table import Table
from rich.text import Text

from mlgg_lab_common.cli.table_output import print_unclipped
from mlgg_lab_common.interactive.report_parts import markdown_cell

from .compare_table import (
    format_integer,
    format_man,
    format_signed,
)

TITLE = "編成ごとの成績"
_HEADER = ("案", "編成", "変更", "平均スコア", "差", "ブレイク", "生存ターン", "全滅")
_MISSING = "なし"
_NOTE = (
    "「差」は対応する試行での平均スコアの基準との差、「変更」はその番号の編成が基準と違うか、"
    "「なし」はその編成が候補に無いこと。採否は合計スコアで決める"
)


def _rows(
    compared: Sequence[Mapping[str, Any]],
    result: Mapping[str, Any],
    baseline_summary: Mapping[str, Any],
    format_delta: Any,
) -> Iterator[list[str]]:
    """`compared` は `compare_rows` の結果。基準の行は、合計の表と同じく基準の全試行での値。"""
    formations = {row["candidateId"]: row["formations"] for row in result["comparisons"]}
    for row in compared:
        if row["baseline"]:
            for number, summary in enumerate(baseline_summary["formations"], start=1):
                yield [row["name"], str(number), "基準", *_cells(summary, "—")]
            continue
        for item in formations[row["candidateId"]]:
            head = [row["name"], str(item["formationNumber"])]
            if item["candidate"] is None:
                yield [*head, *[_MISSING] * 6]
                continue
            change = "追加" if item["baseline"] is None else "変更" if item["changed"] else "同じ"
            yield [*head, change, *_cells(item["candidate"], format_delta(item["scoreDelta"]))]


def _cells(summary: Mapping[str, float], delta: str) -> list[str]:
    return [
        format_integer(summary["meanScore"]),
        delta,
        f"{summary['meanBreakCount']:.1f}",
        f"{summary['meanSurvivedTurns']:.1f}",
        f"{summary['defeatedRate'] * 100:.0f}%",
    ]


def render_formation_markdown(
    compared: Sequence[Mapping[str, Any]],
    result: Mapping[str, Any],
    baseline_summary: Mapping[str, Any],
) -> str:
    """GitHub 形式の表。出す行が無ければ空。"""
    rows = list(_rows(compared, result, baseline_summary, format_man))
    if not rows:
        return ""
    return "\n".join(
        [
            f"**{TITLE}**",
            "",
            "| " + " | ".join(_HEADER) + " |",
            "|---|---:|---|---:|---:|---:|---:|---:|",
            *("| " + " | ".join(map(markdown_cell, row)) + " |" for row in rows),
            "",
            f"- {_NOTE}",
        ]
    )


def print_formation_table(
    compared: Sequence[Mapping[str, Any]],
    result: Mapping[str, Any],
    baseline_summary: Mapping[str, Any],
    *,
    console: Console | None = None,
) -> None:
    rows = list(_rows(compared, result, baseline_summary, format_signed))
    if not rows:
        return
    console = console or Console()
    table = Table(title=TITLE, caption=Text(_NOTE), caption_justify="left")
    for index, header in enumerate(_HEADER):
        table.add_column(header, justify="left" if index in (0, 2) else "right")
    previous = None
    for row in rows:
        if previous not in (None, row[0]):
            table.add_section()
        previous = row[0]
        # ラベルは利用者の書いた文字列なので、Rich のマークアップとして解釈させない。
        table.add_row(*map(Text, row))
    print_unclipped(console, table)
