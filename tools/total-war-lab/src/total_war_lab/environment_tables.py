"""総当たりの結果の表（端末の表・GitHub 形式の markdown）。

値は `--format json` と同じものを写す。"""

from __future__ import annotations

from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from rich.cells import cell_len
from rich.console import Console
from rich.table import Table
from rich.text import Text

from mlgg_lab_common.cli.table_output import print_unclipped
from mlgg_lab_common.interactive.report_parts import markdown_table

from .search_opponent_tables import percent

SECTIONS = {"solo": "1編成どうし", "teams": "作戦どうし"}
_KINDS = {"STRONG": "有力", "COUNTER": "特定の相手に強い", "OTHER": "—"}
_RANKING_NOTES = (
    "均衡の割合: 相手に読まれても負けにくい混ぜ方で、その編成を選ぶ割合",
    "残る率: 試行を選び直して均衡を求め直したとき、均衡に入った割合。"
    "低ければ、試行の数で結論が変わる",
    "最大: 均衡が1通りに決まらない表で、どれかの均衡で選ばれる割合の最大。"
    "その表の均衡の割合は、いちばん偏りの少ない均衡のもの",
    "有力: 均衡に入りうる（最大が1%以上）か、残る率が50%以上。"
    "特定の相手に強い: 有力ではないが、有力な編成のどれかに勝ち越す（95%区間が50%より上）",
    "苦手な相手: 勝率が50%を下回る相手を、低い順に3つまで",
)
_GAP_NOTES = (
    "いつもの相手: 相手が、同格のときの均衡のとおりに編成を選んだときの勝率",
    "均衡の割合: 相手もレベル差をふまえて選んだときの、自分の混ぜ方",
)


@dataclass(frozen=True)
class _Grid:
    title: str
    header: Sequence[str]
    rows: Sequence[Sequence[str]]
    # 左寄せの列。
    text: frozenset[int]
    notes: Sequence[str] = ()


def _grids(name: str, report: Mapping[str, Any]) -> Iterator[_Grid]:
    title = SECTIONS[name]
    even, *others = report["levelGaps"]
    yield _Grid(
        f"{title}: 順位（同格、レベル{even['ownLevel']}）",
        (
            "編成",
            "分類",
            "均衡の割合",
            "残る率",
            "均衡への勝率",
            "平均勝率",
            "苦手な相手",
            "勝ち越す有力編成",
        ),
        [
            [
                row["id"],
                _KINDS[row["kind"]],
                _share(row),
                f"{row['supportRate']:.0%}",
                percent(row["winRateVsEquilibrium"]),
                percent(row["meanWinRate"]),
                _opponents(row["weakAgainst"]),
                _opponents(row["strongAgainst"]) if row["kind"] == "COUNTER" else "—",
            ]
            for row in even["ranking"]
        ],
        frozenset({0, 1, 6, 7}),
        _RANKING_NOTES,
    )
    if others:
        yield _changes(title, report["levelGaps"])
    for found in report["levelGaps"]:
        yield _matrix(title, report["entries"], found)


def _changes(title: str, gaps: Sequence[Mapping[str, Any]]) -> _Grid:
    # 格上の相手から順に並べる。
    ordered = sorted(gaps, key=lambda found: -found["levelGap"])
    by_gap = [{row["id"]: row for row in found["ranking"]} for found in ordered]
    names = [f"相手{found['levelGap']:+d}" if found["levelGap"] else "同格" for found in ordered]
    rows = [
        [
            row["id"],
            *(percent(found[row["id"]]["winRateVsPeers"]) for found in by_gap),
            *(_share(found[row["id"]]) for found in by_gap),
        ]
        for row in gaps[0]["ranking"]
    ]
    rows.append(
        ["両者が均衡で選んだとき", *(percent(f["value"]) for f in ordered), *("—" for _ in names)]
    )
    return _Grid(
        f"{title}: レベル差ごとの変化",
        ("編成", *(f"{n} いつもの相手" for n in names), *(f"{n} 均衡の割合" for n in names)),
        rows,
        frozenset({0}),
        _GAP_NOTES,
    )


def _matrix(title: str, ids: Sequence[str], found: Mapping[str, Any]) -> _Grid:
    gap = found["levelGap"]
    # 順位の順に並べると、強い編成どうしの相性が左上に集まる。
    order = [ids.index(row["id"]) for row in found["ranking"]]
    rows = [
        [
            f"{number} {ids[row]}",
            *(
                "—" if gap == 0 and row == column else f"{found['winRates'][row][column] * 100:.0f}"
                for column in order
            ),
        ]
        for number, row in enumerate(order, start=1)
    ]
    versus = "同格" if gap == 0 else f"相手のレベル{found['opponentLevel']}（{gap:+d}）"
    return _Grid(
        f"{title}: 相性表（{versus}、行の編成の勝率%）",
        ("編成", *(str(number) for number in range(1, len(order) + 1))),
        rows,
        frozenset({0}),
    )


def _share(row: Mapping[str, Any]) -> str:
    share, highest = percent(row["share"]), percent(row["maxShare"])
    return share if share == highest else f"{share}（最大{highest}）"


def _opponents(found: Sequence[Mapping[str, Any]]) -> str:
    return "、".join(f"{o['id']} {o['winRate']['value'] * 100:.0f}%" for o in found) or "—"


def _title_lines(document: Mapping[str, Any]) -> list[str]:
    version = document["version"]
    lines = [f"{document['id']}（seed {document['seed']}）"]
    if version is not None:
        lines.append(f"Catalog {version['catalogRevision']}・エンジン {version['engineRevision']}")
    return lines


def _waiting(name: str, report: Mapping[str, Any]) -> str:
    return (
        f"{SECTIONS[name]}: まだ {report['missingBattles']} 戦の結果が無いので、集計しない。"
        "environment run で評価する"
    )


def print_environment(document: Mapping[str, Any], console: Console) -> None:
    for line in _title_lines(document):
        console.print(Text(line))
    for name, report in document["sections"].items():
        if not report["complete"]:
            console.print(Text(_waiting(name, report)))
            continue
        for grid in _grids(name, report):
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
                # 編成の id は利用者の書いた文字列なので、マークアップとして解釈させない。
                table.add_row(*map(Text, row))
            print_unclipped(console, table)
    for line in document["notes"]:
        console.print(Text(line))


def render_markdown(document: Mapping[str, Any]) -> str:
    parts = [f"## {document['id']}", "\n".join(f"- {line}" for line in _title_lines(document)[1:])]
    for name, report in document["sections"].items():
        if not report["complete"]:
            parts.append(_waiting(name, report))
            continue
        for grid in _grids(name, report):
            numeric = [i for i in range(len(grid.header)) if i not in grid.text]
            parts.append(f"### {grid.title}")
            parts.append(markdown_table(grid.header, grid.rows, numeric=numeric))
            parts.append("\n".join(f"- {note}" for note in grid.notes))
    parts.append("\n".join(f"- {line}" for line in document["notes"]))
    return "\n\n".join(part for part in parts if part)
