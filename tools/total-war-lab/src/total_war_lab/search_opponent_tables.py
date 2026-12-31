"""相手ごとの成績の表（端末の表・GitHub 形式の markdown）。

値は比較の結果（`compare --format json` と同じもの）をそのまま写す。採否は重み付きの勝率で決める。
ここの値は、どの相手に負けていて試合のどこで差がつくかを読むために出す。
"""

from __future__ import annotations

from collections.abc import Collection, Iterator, Mapping, Sequence
from typing import Any

from rich.console import Console
from rich.table import Table
from rich.text import Text

from mlgg_lab_common.cli.table_output import print_unclipped, verdict
from mlgg_lab_common.interactive.labels import candidate_name
from mlgg_lab_common.interactive.report_parts import markdown_table

WINS_TITLE = "相手別の勝率"
FLOW_TITLE = "試合の流れ"
BOUTS_TITLE = "編成どうしの勝敗"
_WINS_HEADER = (
    "案",
    "相手",
    "試行",
    "勝率",
    "95%区間",
    "差",
    "差の95%区間",
    "判定",
    "味方側の勝率",
    "敵側の勝率",
)
_FLOW_HEADER = ("案", "相手", "引き分け", "初戦に勝った率", "勝ち残りの連勝", "相手の連勝")
_FLOW_RATES = ("drawRate", "firstBoutWinRate", "streakRate", "opponentStreakRate")
_FLOW_NOTES = (
    "かっこは数えた試合。[ ] は95%区間",
    "初戦に勝った率: 1戦目で相手の編成だけを倒した率",
    "勝ち残りの連勝: 勝って残った編成が、次に出てきた編成にも勝った率",
    "相手の連勝: 同じ率を相手の側から見たもの",
)


_BOUTS_NOTES = (
    "自分の編成が相手の編成だけを倒した率。かっこは数えた戦。—は戦わなかった組",
    "勝ち残った編成は、減ったHPや溜まったゲージのまま次の編成と戦う。"
    "勝ち残って当たった戦も、新しく出て当たった戦も数える",
)


def _entries(
    result: Mapping[str, Any], labels: Mapping[str, Sequence[str]], candidates: Collection[str]
) -> Iterator[tuple[str, Mapping[str, Any], Mapping[str, Any] | None]]:
    """案の名前・相手との成績・差。基準は全試行、ほかの案は基準と対応する試行での値。"""
    for entry in result["baselineByOpponent"]:
        yield f"{candidate_name(result['baselineId'], labels)}（基準）", entry, None
    for row in result["comparisons"]:
        if row["candidateId"] in candidates:
            for entry in row["byOpponent"]:
                shown = {"id": entry["id"], **entry["candidate"]}
                yield candidate_name(row["candidateId"], labels), shown, entry


def _wins(
    result: Mapping[str, Any], labels: Mapping[str, Sequence[str]], candidates: Collection[str]
) -> list[list[str]]:
    rows = []
    for name, found, change in _entries(result, labels, candidates):
        interval = None if change is None else change["confidenceInterval95"]
        rows.append(
            [
                name,
                found["id"],
                str(found["runs"]),
                percent(found["winRate"]["value"]),
                _rate_interval(found["winRate"]),
                "—" if change is None else points(change["delta"]),
                "—" if interval is None else f"[{points(interval[0])}, {points(interval[1])}]",
                "—" if change is None else verdict(interval),
                _rate(found["winRateAsAlly"]),
                _rate(found["winRateAsEnemy"]),
            ]
        )
    return rows


def _flow(
    result: Mapping[str, Any], labels: Mapping[str, Sequence[str]], candidates: Collection[str]
) -> list[list[str]]:
    return [
        [name, found["id"], *(_rate(found[key]) for key in _FLOW_RATES)]
        for name, found, _ in _entries(result, labels, candidates)
    ]


def _bouts(
    result: Mapping[str, Any], labels: Mapping[str, Sequence[str]], candidates: Collection[str]
) -> tuple[tuple[str, ...], list[list[str]]]:
    """見出しと、自分の編成1つにつき1行。"""
    entries = list(_entries(result, labels, candidates))
    count = max((b["opponent"] for _, found, _ in entries for b in found["bouts"]), default=0)
    rows = []
    for name, found, _ in entries:
        rates = {(b["own"], b["opponent"]): b["winRate"] for b in found["bouts"]}
        for own in dict.fromkeys(own for own, _ in rates):
            cells = [rates.get((own, opponent)) for opponent in range(1, count + 1)]
            rows.append(
                [
                    name,
                    found["id"],
                    f"編成{own}",
                    *("—" if cell is None else _share(cell) for cell in cells),
                ]
            )
    opponents = (f"相手の編成{number}" for number in range(1, count + 1))
    return ("案", "相手", "自分の編成", *opponents), rows


def print_opponent_tables(
    result: Mapping[str, Any],
    labels: Mapping[str, Sequence[str]],
    candidates: Collection[str],
    console: Console,
) -> None:
    for title, header, rows, notes in (
        (WINS_TITLE, _WINS_HEADER, _wins(result, labels, candidates), ()),
        (FLOW_TITLE, _FLOW_HEADER, _flow(result, labels, candidates), _FLOW_NOTES),
        (BOUTS_TITLE, *_bouts(result, labels, candidates), _BOUTS_NOTES),
    ):
        if not rows:
            return
        table = Table(
            title=title, caption=Text("\n".join(notes)) if notes else None, caption_justify="left"
        )
        for index, name in enumerate(header):
            left = index < 2 or name in ("判定", "自分の編成")
            table.add_column(name, justify="left" if left else "right")
        previous = rows[0][0]
        for row in rows:
            if row[0] != previous:
                table.add_section()
            previous = row[0]
            # ラベルと相手の id は利用者の書いた文字列なので、マークアップとして解釈させない。
            table.add_row(*map(Text, row))
        print_unclipped(console, table)


def render_opponent_markdown(
    result: Mapping[str, Any],
    labels: Mapping[str, Sequence[str]],
    candidates: Collection[str],
) -> str:
    """GitHub 形式の3つの表。出す行が無ければ空。"""
    wins = _wins(result, labels, candidates)
    if not wins:
        return ""
    bouts_header, bouts = _bouts(result, labels, candidates)
    return "\n\n".join(
        [
            f"**{WINS_TITLE}**",
            markdown_table(_WINS_HEADER, wins, numeric=(2, 3, 4, 5, 6, 8, 9)),
            f"**{FLOW_TITLE}**",
            markdown_table(_FLOW_HEADER, _flow(result, labels, candidates), numeric=(2, 3, 4, 5)),
            "\n".join(f"- {note}" for note in _FLOW_NOTES),
            f"**{BOUTS_TITLE}**",
            markdown_table(bouts_header, bouts, numeric=range(3, len(bouts_header))),
            "\n".join(f"- {note}" for note in _BOUTS_NOTES),
        ]
    )


def percent(value: float | None) -> str:
    return "—" if value is None else f"{value * 100:.1f}%"


def points(value: float | None) -> str:
    return "—" if value is None else f"{value * 100:+.1f}"


def _rate(found: Mapping[str, Any]) -> str:
    if found["value"] is None:
        return "—"
    return f"{_share(found)}{_rate_interval(found)}"


def _share(found: Mapping[str, Any]) -> str:
    return f"{percent(found['value'])}（{found['hits']:g}/{found['total']}）"


def _rate_interval(found: Mapping[str, Any]) -> str:
    interval = found["confidenceInterval95"]
    if interval is None:
        return "—"
    return f"[{interval[0] * 100:.1f}, {interval[1] * 100:.1f}]"
