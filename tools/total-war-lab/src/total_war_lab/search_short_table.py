"""1案1行の比較の表（`compare --short`・`search try --short`）。

多くの案から次に見る案を選ぶための表。区間や陣営ごとの成績は、案を絞ってから普通の表で読む。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from rich.console import Console
from rich.table import Table
from rich.text import Text

from mlgg_lab_common.cli.table_output import print_unclipped
from mlgg_lab_common.interactive.labels import candidate_name

from .search_comparison import Comparison, phase_notes, verdict_of
from .search_opponent_tables import percent, points

_HEADER = ("案", "試行", "勝率", "差", "判定")
_PER_OPPONENT = ("勝率", "初戦", "編成どうし")
_NOTES = (
    "初戦: 1戦目で相手の編成だけを倒した率。"
    "編成どうし: 勝った数/戦った数。| の区切りが自分の編成の順、その中の並びが相手の編成の順。"
    ". は戦わなかった組",
    "ほかの案の値は、基準と共通の試行だけで数える。「全」は案の試行の数で、基準の試行を増やすと使える",
)


def print_short_comparison(comparison: Comparison, console: Console | None = None) -> None:
    console = console or Console()
    result = comparison.result
    opponents = [opponent["id"] for opponent in result["opponents"]]
    table = Table()
    for index, name in enumerate(_HEADER):
        table.add_column(name, justify="right" if index in (1, 2, 3) else "left")
    for oid in opponents:
        for index, name in enumerate(_PER_OPPONENT):
            # 相手の id は利用者の書いた文字列なので、マークアップとして解釈させない。
            header = Text(f"{oid}\n{name}" if index == 0 else f"\n{name}")
            table.add_column(header, justify="left" if index == 2 else "right")
    for row in _rows(comparison, opponents):
        table.add_row(*map(Text, row))
    print_unclipped(console, table)
    for note in (*_NOTES, *phase_notes(result)):
        console.print(Text(note), soft_wrap=True)
    for warning in result["warnings"]:
        console.print(Text(f"注意: {warning}"), soft_wrap=True)


def _rows(comparison: Comparison, opponents: Sequence[str]) -> list[list[str]]:
    result, labels = comparison.result, comparison.labels
    rows = [
        [
            f"{candidate_name(result['baselineId'], labels)}（基準）",
            str(result["baselineRuns"]),
            percent(result["baselineWinRate"]),
            "—",
            "—",
            *_against(result["baselineByOpponent"], opponents),
        ]
    ]
    for row in result["comparisons"]:
        paired, every = row["pairedRuns"], row["candidateRuns"]
        rows.append(
            [
                candidate_name(row["candidateId"], labels),
                str(paired) if paired == every else f"{paired}（全{every}）",
                percent(row["winRate"]["candidate"]),
                points(row["winRate"]["delta"]),
                verdict_of(comparison, row),
                *_against(
                    [{"id": found["id"], **found["candidate"]} for found in row["byOpponent"]],
                    opponents,
                ),
            ]
        )
    return rows


def _against(records: Sequence[Mapping[str, Any]], opponents: Sequence[str]) -> list[str]:
    by_id = {record["id"]: record for record in records}
    cells = []
    for oid in opponents:
        found = by_id.get(oid)
        if found is None:
            cells += ["—"] * len(_PER_OPPONENT)
        else:
            cells += [
                percent(found["winRate"]["value"]),
                percent(found["firstBoutWinRate"]["value"]),
                _bouts(found["bouts"]),
            ]
    return cells


def _bouts(bouts: Sequence[Mapping[str, Any]]) -> str:
    rates = {(bout["own"], bout["opponent"]): bout["winRate"] for bout in bouts}
    own = range(1, max((number for number, _ in rates), default=0) + 1)
    opponent = range(1, max((number for _, number in rates), default=0) + 1)
    return " | ".join(" ".join(_bout(rates.get((mine, its))) for its in opponent) for mine in own)


def _bout(rate: Mapping[str, Any] | None) -> str:
    return "." if rate is None or not rate["total"] else f"{rate['hits']:g}/{rate['total']}"
