"""総力戦の試合の流れ（どの編成がどの編成に勝って進んだか）を、候補の側から見た形で読む。

保存した観測値だけから作る。行動の中身は読まない。
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from mlgg_lab_common.models import Side

Winner = Literal["OWN", "OPPONENT", "BOTH_DEFEATED", "UNDECIDED"]
Result = Literal["WIN", "LOSE", "DRAW"]

SIDE_TEXT: Mapping[Side, str] = {"ALLY": "味方側", "ENEMY": "敵側"}
RESULT_TEXT: Mapping[Result, str] = {"WIN": "勝ち", "LOSE": "負け", "DRAW": "引き分け"}
WINNER_TEXT: Mapping[Winner, str] = {
    "OWN": "勝ち",
    "OPPONENT": "負け",
    "BOTH_DEFEATED": "相打ち",
    "UNDECIDED": "決着なし",
}


@dataclass(frozen=True)
class Bout:
    """編成どうしの1戦。"""

    # 自分と相手の編成番号（出撃順）。
    own: int
    opponent: int
    winner: Winner
    # 流れが同じかどうかには、かかったターンを数えない。
    start_turn: int = field(compare=False)
    end_turn: int = field(compare=False)

    def text(self) -> str:
        return f"自{self.own}-相{self.opponent} {WINNER_TEXT[self.winner]}"


@dataclass(frozen=True)
class Course:
    result: Result
    bouts: tuple[Bout, ...]

    def text(self) -> str:
        return " → ".join(bout.text() for bout in self.bouts)


def course_of(side: Side, observation: Mapping[str, Any]) -> Course:
    """`side` は、その試合で候補がついた陣営。"""
    own, opponent = ("ally", "enemy") if side == "ALLY" else ("enemy", "ally")
    outcome = observation["outcome"]
    won = outcome == ("ALLY_WIN" if side == "ALLY" else "ALLY_LOSE")
    return Course(
        "DRAW" if outcome == "DRAW" else "WIN" if won else "LOSE",
        tuple(
            Bout(
                own=stage[f"{own}FormationNumber"],
                opponent=stage[f"{opponent}FormationNumber"],
                winner=_winner(side, stage["defeatedSides"]),
                start_turn=stage["startTurn"],
                end_turn=stage["endTurn"],
            )
            for stage in observation["stages"]
        ),
    )


def _winner(side: Side, defeated: Sequence[Side]) -> Winner:
    if len(defeated) == 2:
        return "BOTH_DEFEATED"
    if not defeated:
        return "UNDECIDED"
    return "OPPONENT" if defeated[0] == side else "OWN"


@dataclass(frozen=True)
class CourseGroup[T]:
    course: Course
    battles: list[T]


def group_by_course[T](battles: Sequence[tuple[Course, T]]) -> list[CourseGroup[T]]:
    """同じ流れの試合をまとめ、多い順に並べる。同数なら先に現れた順。"""
    found: dict[Course, list[T]] = defaultdict(list)
    for course, battle in battles:
        found[course].append(battle)
    groups = [CourseGroup(course, members) for course, members in found.items()]
    return sorted(groups, key=lambda group: -len(group.battles))
