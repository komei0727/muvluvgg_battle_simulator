"""`inspect` の結果を、読む順に並べた表にする。"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from rich.console import Console
from rich.table import Table
from rich.text import Text

from mlgg_lab_common.cli.table_output import print_unclipped

from .search_courses import RESULT_TEXT, SIDE_TEXT, WINNER_TEXT
from .search_opponent_tables import percent
from .search_timeline_table import print_timeline

_WON_TEXT = {"WIN": "勝った", "LOSE": "負けた", "DRAW": "引き分けた"}
_PHASE_TEXT = {"screening": "一次試行", "confirmation": "確認試行", "scoring": "採点"}
_REASON_TEXT = {"SIMULTANEOUS_DEFEAT": "同時に全滅", "TURN_LIMIT_REACHED": "ターン切れ"}
# 流れの一覧に出す数。残りは数だけ書く（JSONにはすべて載る）。
_SHOWN_COURSES = 10


def print_battle(found: Mapping[str, Any], name: str, console: Console | None = None) -> None:
    """`name` は案のラベルか candidateId。"""
    console = console or Console()
    for line in _heading(found, name):
        console.print(Text(line), soft_wrap=True)
    courses = found["courses"]
    rest = len(courses) - _SHOWN_COURSES
    _print(
        console,
        f"流れの一覧（{found['battles']}戦）",
        ("結果", "流れ", "戦", "割合", "例（試行番号）"),
        [
            [
                RESULT_TEXT[course["result"]],
                course["text"],
                str(course["battles"]),
                percent(course["share"]),
                f"{course['example']['runIndex']}（{SIDE_TEXT[course['example']['side']]}）",
            ]
            for course in courses[:_SHOWN_COURSES]
        ],
        numeric=(2, 3),
        note=f"ほかに {rest}通りの流れがある（--format json ですべて出る）" if rest > 0 else None,
    )
    _print(
        console,
        "編成ごとの決着",
        ("戦", "自分", "相手", "ターン", "結果", "自分の残り", "相手の残り"),
        [
            [
                str(number),
                f"編成{bout['own']}",
                f"編成{bout['opponent']}",
                _turns(bout),
                WINNER_TEXT[bout["winner"]],
                _left(bout["remaining"]["own"]),
                _left(bout["remaining"]["opponent"]),
            ]
            for number, bout in enumerate(found["bouts"], start=1)
        ],
        note="残りは、次の編成が出てくる直前（最後の戦は戦闘の終わり）の数",
    )
    _print(
        console,
        "ユニットごとの結果（試合全体）",
        ("陣営", "編成", "ユニット", "与ダメージ", "被ダメージ", "回復", "最後のHP"),
        [
            [
                "自分" if unit["side"] == "OWN" else "相手",
                str(unit["formationNumber"]),
                unit["unitDefinitionId"] + ("（再登場）" if unit["reappearance"] else ""),
                *(
                    [
                        f"{unit['damageDealt']:,}",
                        f"{unit['damageTaken']:,}",
                        f"{unit['healingDone']:,}",
                        _hp(unit),
                    ]
                    if unit["deployed"]
                    else ["—", "—", "—", "出撃なし"]
                ),
            ]
            for unit in sorted(
                found["units"],
                key=lambda u: (u["side"] != "OWN", u["formationNumber"], u["unitIndex"]),
            )
        ],
        numeric=(3, 4, 5, 6),
    )
    if "timeline" in found:
        print_timeline(found["timeline"], found["completedTurn"], console)
    for note in found["notes"]:
        console.print(Text(f"注意: {note['message']}"), soft_wrap=True)
    console.print(Text(f"詳細ログ: {found['tracePath']}"), soft_wrap=True)


def _heading(found: Mapping[str, Any], name: str) -> Iterable[str]:
    opponent, trial = found["opponent"], found["trial"]
    rate = "" if found["winRate"] is None else f"（勝率 {percent(found['winRate']['value'])}）"
    weakest = " — 最も苦手な相手" if opponent["chosen"] == "WEAKEST" else ""
    yield f"{name} 対 {opponent['id']}{weakest}{rate}"
    reason = _REASON_TEXT.get(found["completionReason"])
    yield (
        f"再生した試合: 試行番号 {trial['runIndex']}・{SIDE_TEXT[found['side']]}"
        f"（{_PHASE_TEXT[found['phase']]}、seed {trial['seed']}）。"
        f"{found['completedTurn']}ターンで{RESULT_TEXT[found['result']]}"
        + (f"（{reason}）" if reason else "")
    )
    course = [{key: bout[key] for key in ("own", "opponent", "winner")} for bout in found["bouts"]]
    same = sum(
        c["battles"]
        for c in found["courses"]
        if c["result"] == found["result"] and c["bouts"] == course
    )
    total = sum(c["battles"] for c in found["courses"] if c["result"] == found["result"])
    if same:
        yield f"{_WON_TEXT[found['result']]}{total}戦のうち{same}戦がこの流れ"


def _turns(bout: Mapping[str, Any]) -> str:
    start, end = bout["startTurn"], bout["endTurn"]
    return str(start) if start == end else f"{start}〜{end}"


def _left(remaining: Mapping[str, Any]) -> str:
    if not remaining["alive"]:
        return f"全滅（0/{remaining['units']}体）"
    share = remaining["hp"] / remaining["maximumHp"]
    return f"{remaining['alive']}/{remaining['units']}体・HP {share * 100:.0f}%"


def _hp(unit: Mapping[str, Any]) -> str:
    if unit["combatStatus"] == "DEFEATED":
        return "戦闘不能"
    return f"{unit['finalHp']:,.0f}/{unit['maximumHp']:,.0f}"


def _print(
    console: Console,
    title: str,
    header: Sequence[str],
    rows: Sequence[Sequence[str]],
    *,
    numeric: Sequence[int] = (),
    note: str | None = None,
) -> None:
    table = Table(title=title, caption=None if note is None else Text(note), caption_justify="left")
    for index, name in enumerate(header):
        table.add_column(name, justify="right" if index in numeric else "left")
    for row in rows:
        table.add_row(*map(Text, row))
    print_unclipped(console, table)
