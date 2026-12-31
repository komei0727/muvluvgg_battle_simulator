"""対戦の結果の表（端末の表・GitHub 形式の markdown）。値は `--format json` と同じものを写す。"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from rich.console import Console
from rich.text import Text

from mlgg_lab_common.cli.table_output import verdict

from .grids import Grid, markdown_grid, print_grid
from .search_opponent_tables import percent, points

_NO_STRATEGY = "（決めない）"
_NO_GUIDE = "なし"
_INTERVAL_NOTE = (
    "95%区間: 回を1件と数えて求める。立案の出来は回ごとに変わるので、"
    "戦闘の数を増やしても狭くならない"
)


def _interval(found: Mapping[str, Any] | None) -> str:
    if found is None or found["confidenceInterval95"] is None:
        return "—"
    low, high = found["confidenceInterval95"]
    return f"{percent(low)}〜{percent(high)}"


def report_grids(document: Mapping[str, Any]) -> list[Grid]:
    rounds = [found["id"] for found in document["conditions"]["rounds"]]
    standings = Grid(
        "順位",
        (
            "参加者", "作戦", "立案", "手引き", "平均勝率", "95%区間", "勝ち越し", "五分",
            "負け越し", *rounds, "立案の戦闘数",
        ),
        [
            [
                f"{number} {row['id']}",
                row["strategy"] or _NO_STRATEGY,
                row["planner"] or "—",
                row["guideDigest"] or _NO_GUIDE,
                percent(row["score"]["value"]),
                _interval(row["score"]),
                *(str(row[name]) for name in ("wins", "even", "losses")),
                *(percent(found["score"]) for found in row["rounds"]),
                "・".join(f"{found['submittedBattles']:,}" for found in row["rounds"]),
            ]
            for number, row in enumerate(document["standings"], start=1)
        ],
        frozenset({0, 1, 2, 3}),
        (
            "平均勝率: ほかの参加者への勝率の平均を、さらに回で平均したもの",
            _INTERVAL_NOTE,
            "勝ち越し・負け越し: その回のその相手への勝率の95%区間が、50%より上・下",
        ),
    )  # fmt: skip
    strategies = Grid(
        "作戦ごとの成績",
        ("作戦", "参加者", "ほかの作戦への勝率", "95%区間"),
        [
            [
                row["strategy"] or _NO_STRATEGY,
                "・".join(row["participants"]),
                "—" if row["score"] is None else percent(row["score"]["value"]),
                _interval(row["score"]),
            ]
            for row in document["strategies"]
        ],
        frozenset({0, 1}),
        ("同じ作戦どうしの対戦は数えない",),
    )
    order = [row["id"] for row in document["standings"]]
    cells = {(m["participant"], m["opponent"]): m["winRate"] for m in document["matchups"]}
    matrix = Grid(
        "対戦表（行の参加者の勝率、回の平均）",
        ("参加者", *order),
        [[row, *("—" if row == c else percent(cells[row, c]) for c in order)] for row in order],
        frozenset({0}),
    )
    losses = Grid(
        "負け越した対戦",
        ("回", "参加者", "相手", "勝率", "95%区間", "初戦に勝った率", "続けて勝った率"),
        [
            [
                row["round"],
                row["participant"],
                row["opponent"],
                percent(row["winRate"]["value"]),
                _interval(row["winRate"]),
                percent(row["firstBoutWinRate"]["value"]),
                percent(row["streakRate"]["value"]),
            ]
            for row in document["losses"]
        ],
        frozenset({0, 1, 2}),
        ("league inspect で、どの戦で何が残ったかを見る",),
    )
    plans = Grid(
        "案のねらい",
        ("回", "参加者", "ねらい"),
        [
            [found["round"], found["participant"], found["reason"]]
            for found in document["plans"]
            if found["reason"] is not None
        ],
        frozenset({0, 1, 2}),
        ("編成は --format json の plans にある",),
    )
    return [standings, strategies, matrix, losses, plans]


def comparison_grid(found: Mapping[str, Any]) -> Grid:
    before, after = found["before"], found["after"]
    others = found["versusOthers"]
    rows = [
        [row["id"], percent(row["before"]), percent(row["after"]), points(row["delta"]), "", ""]
        for row in found["rounds"]
    ]
    rows.append(
        [
            "全部の回",
            "",
            "",
            points(found["delta"]),
            _points_interval(found["confidenceInterval95"]),
            verdict(found["confidenceInterval95"]),
        ]
    )
    if others is not None:
        rows.append(
            [
                "うち、ほかの参加者へ",
                percent(others["before"]),
                percent(others["after"]),
                points(others["delta"]),
                _points_interval(others["confidenceInterval95"]),
                verdict(others["confidenceInterval95"]),
            ]
        )
    return Grid(
        f"{before}（変更前）と {after}（変更後）の平均勝率",
        ("回", before, after, "差", "95%区間", "判定"),
        rows,
        frozenset({0, 5}),
        (
            f"直接対決での {after} の勝率: {percent(found['headToHead']['value'])}"
            f"（95%区間 {_interval(found['headToHead'])}）",
            *found["notes"],
        ),
    )


def _points_interval(interval: Sequence[float] | None) -> str:
    return "—" if interval is None else f"{points(interval[0])}〜{points(interval[1])}"


def _title_lines(document: Mapping[str, Any]) -> list[str]:
    version, conditions = document["version"], document["conditions"]
    return [
        f"{document['id']}: {len(conditions['rounds'])}回、対戦1組・陣営1つあたり"
        f" {conditions['runs']} 試行",
        f"Catalog {version['catalogRevision']}・エンジン {version['engineRevision']}",
        *(
            f"{found['id']}: {found['search']}、立案に使える戦闘 {found['budget']:,}、"
            f"見せた相手 {'・'.join(found['opponents'])}"
            for found in conditions["rounds"]
        ),
    ]


def print_league(document: Mapping[str, Any], console: Console) -> None:
    for line in _title_lines(document):
        console.print(Text(line), soft_wrap=True)
    for grid in report_grids(document):
        if grid.rows:
            print_grid(console, grid)
    for note in document["notes"]:
        console.print(Text(f"注意: {note}"), soft_wrap=True)


def render_league(document: Mapping[str, Any]) -> str:
    title, *lines = _title_lines(document)
    parts = [f"## {title}", "\n".join(f"- {line}" for line in lines)]
    for grid in report_grids(document):
        if grid.rows:
            parts.extend(markdown_grid(grid))
    parts.extend(f"- 注意: {note}" for note in document["notes"])
    return "\n\n".join(parts)


def history_grid(found: Mapping[str, Any]) -> Grid:
    current = {None: "—", True: "ある", False: "無い"}
    unchecked = found["unchecked"]
    return Grid(
        "知識の項目ごとの検証（外れた数の多い順）",
        ("ファイル", "項目", "外れた", "当たった", "分からない", "今の手引き", "対戦"),
        [
            [
                row["source"],
                row["item"],
                *(str(row[name]) for name in ("contradicted", "supported", "unclear")),
                current[row["current"]],
                "・".join(check["league"] for check in row["checks"]),
            ]
            for row in found["items"]
        ],
        frozenset({0, 1, 5, 6}),
        ()
        if unchecked is None
        else (f"まだ確かめていない項目: {len(unchecked)}件（--format json で一覧が出る）",),
    )
