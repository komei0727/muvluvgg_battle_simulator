"""制約を、2体の値の差の条件（`Row`）の組み合わせへ書き換える。

1つの制約を満たす形は複数あり得る（並びの位置、`to` の誰を選ばせるか）ので、制約ごとに
「選択肢 = 同時に満たせばよい条件の列」を並べる。判定そのもの（`search_constraints`）と
同じ読み方をするが、満たしたかは必ずそちらで判定し直す。
"""

from __future__ import annotations

from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from itertools import combinations, pairwise, permutations, product

from mlgg_lab_common.models.formation import GearStat

from .search_constraint_models import StatOrderConstraint, TargetingConstraint
from .search_constraints import run_windows
from .search_stat_model import SELF_LAST, Board, Choice, ChoiceId, Point
from .search_stat_program import Row

Requirement = StatOrderConstraint | TargetingConstraint
Option = tuple[Row, ...]
SPEED: GearStat = "ACTION_SPEED"


@dataclass(frozen=True)
class Pattern:
    """案1種類の形。`rows` は制約、`conditions` は見積もりが成り立つ（相手が変わらない）条件。"""

    board: Board
    rows: Option
    conditions: Option


# -- 対象選択 ------------------------------------------------------------------


def _prefer(cid: ChoiceId, choice: Choice, first: str, second: str) -> list[Row] | None:
    """`first` が `second` より先に選ばれる条件。値によらず後に回る相手には無理なら `None`。"""
    if SELF_LAST in choice.preceding and choice.owner in (first, second):
        return [] if second == choice.owner else None
    values = dict(zip(choice.candidates, choice.values, strict=True))
    order = choice.candidates
    # 同じ値なら並び順で先の方が選ばれる。今同じ値の2体は、差がなくても順が決まっている。
    tied = values[first] == values[second] and order.index(first) < order.index(second)
    upper, lower = (first, second) if choice.highest else (second, first)
    return [Row(cid, upper, lower, 0.0 if tied else None, subject=first)]


def selection_rows(cid: ChoiceId, choice: Choice, selected: Iterable[str]) -> Option | None:
    """`selected` がちょうど選ばれる条件。"""
    chosen = set(selected)
    rows: list[Row] = []
    for first in choice.candidates:
        for second in choice.candidates:
            if first in chosen and second not in chosen:
                found = _prefer(cid, choice, first, second)
                if found is None:
                    return None
                rows += found
    return tuple(rows)


def opening_rows(board: Board, without: ChoiceId | None = None) -> Option:
    """開始時の効果の相手が、この盤面と同じままになる条件。"""
    rows: list[Row] = []
    for cid in board.readings.openings:
        if cid != without:
            choice = board.readings.choices[cid]
            rows += selection_rows(cid, choice, choice.selected) or ()
    return tuple(rows)


def other_openings(board: Board) -> Iterator[tuple[ChoiceId, Option]]:
    """開始時の効果の相手を1体だけ別の味方へ替える条件。"""
    for cid in board.readings.openings:
        choice = board.readings.choices[cid]
        rest = [uid for uid in choice.candidates if uid not in choice.selected]
        for leaving, entering in product(choice.selected, rest):
            selected = (set(choice.selected) - {leaving}) | {entering}
            rows = selection_rows(cid, choice, selected)
            if rows is not None:
                yield cid, rows


# -- 制約 --------------------------------------------------------------------


def _margin_row(
    point: Point, own: str, rival: str, margin: float | str, *, highest: bool, floored: bool
) -> Row:
    """`own` が `rival` より `margin` 以上大きい（小さい）条件。割合は `rival` の値に対する比。"""
    ratio = float(margin.removesuffix("%")) / 100 if isinstance(margin, str) else 0.0
    gap = 0.0 if ratio else (margin if isinstance(margin, float | int) and margin else None)
    if highest:
        return Row(point, own, rival, gap, 1.0, 1.0 + ratio, floored, own)
    return Row(point, rival, own, gap, 1.0 - ratio, 1.0, floored, own)


def _order_options(constraint: StatOrderConstraint, board: Board) -> list[Option]:
    stat, unit_ids = constraint.stat, board.readings.unit_ids
    allies = list(board.readings.board[stat])
    if constraint.sequence is not None:
        found: dict[frozenset[Row], Option] = {}
        for order in permutations(allies):
            for rows in _sequence_rows(constraint, order, unit_ids):
                found.setdefault(frozenset(rows), rows)
        return list(found.values())
    highest = constraint.highest is not None
    wanted = constraint.highest if highest else constraint.lowest
    rivals = [
        uid
        for uid in allies
        if unit_ids[uid] != wanted
        and (constraint.among is None or unit_ids[uid] in constraint.among)
    ]
    return [
        tuple(
            _margin_row(stat, own, rival, constraint.margin, highest=highest, floored=stat == SPEED)
            for rival in rivals
        )
        for own in allies
        if unit_ids[own] == wanted
    ]


def _sequence_rows(
    constraint: StatOrderConstraint, order: Sequence[str], unit_ids: Mapping[str, str]
) -> Iterator[Option]:
    """値の順が `order` のとき、宣言した並びが成り立つのに要る差。並びの外どうしは問わない。"""
    ids = [unit_ids[uid] for uid in order]
    floored = constraint.stat == SPEED
    for run in constraint.sequence or ():
        for window in run_windows(constraint, run, ids):
            yield tuple(
                Row(constraint.stat, order[i], order[j], None, floored=floored, subject=order[i])
                for i, j in combinations(range(len(order)), 2)
                if ids[i] != ids[j] and (i in window or j in window)
            )


def _aim_options(aim: TargetingConstraint, board: Board) -> list[Option]:
    choices = board.readings.targets.get(aim.id, ())
    if choices is None:
        return []
    # 開始時に何度か発動する指定は、どの回も `to` の誰かを選ばなければならない。
    per_choice = [_choice_options(aim, board, cid) for cid in choices]
    return [tuple(row for rows in combo for row in rows) for combo in product(*per_choice)]


def _choice_options(aim: TargetingConstraint, board: Board, cid: ChoiceId) -> list[Option]:
    choice, unit_ids = board.readings.choices[cid], board.readings.unit_ids
    accepted = [uid for uid in choice.candidates if unit_ids[uid] in aim.to]
    if not choice.steerable:
        met = bool(set(accepted) & set(choice.selected))
        return [()] if met and (aim.margin == 0 or aim.id in board.met) else []
    if choice.preceding and aim.margin != 0:
        # 値の差だけでは順が決まらない指定の余裕は、判定側が確かめられないとする。
        return []
    rivals = [uid for uid in choice.candidates if uid not in accepted]
    # `to` の外が選ばれる枠をすべて占めなければよいので、1体までは抜かれてもよい枠がある。
    spare = len(choice.selected) - 1
    options = []
    for own in accepted:
        others = [uid for uid in accepted if uid != own] if spare == 0 else []
        exact = selection_rows(cid, choice, [own]) if others else ()
        for ahead in combinations(rivals, min(spare, len(rivals))):
            rows: list[Row] | None = []
            for rival in rivals:
                if rival in ahead:
                    continue
                order = _prefer(cid, choice, own, rival)
                if order is None:
                    rows = None
                    break
                rows += (
                    order
                    if aim.margin == 0 or not order
                    else [
                        _margin_row(
                            cid, own, rival, aim.margin, highest=choice.highest, floored=False
                        )
                    ]
                )
            if rows is None or exact is None:
                continue
            options.append(
                (*rows, *(row for row in exact if row.upper in others or row.lower in others))
            )
    return options


def options(requirement: Requirement, board: Board) -> list[Option]:
    """この盤面で制約を満たす形。空なら、ギアの値をどう変えても満たせない。"""
    if isinstance(requirement, StatOrderConstraint):
        return _order_options(requirement, board)
    return _aim_options(requirement, board)


# -- 案の形 ------------------------------------------------------------------


def combined_options(requirements: Sequence[Requirement], board: Board) -> Iterator[Option]:
    for combo in product(*(options(item, board) for item in requirements)):
        yield tuple(row for rows in combo for row in rows)


def patterns(
    requirements: Sequence[Requirement], board: Board, stats: Sequence[GearStat]
) -> Iterator[tuple[Pattern, list[Pattern]]]:
    """制約を満たす形と、それが無理だったときに代わりに試す形。

    速度を動かすときは行動順ごとに分ける。まず全員の切り捨て後の速度が違う形を求め、無理なら
    制約に関わらない味方どうしの同じ速度を許す（順が決まらず、実機と割れるおそれがあるため）。
    """
    conditions = opening_rows(board)
    if SPEED not in stats:
        for rows in combined_options(requirements, board):
            yield Pattern(board, rows, conditions), []
        return
    runs = [
        item
        for item in requirements
        if isinstance(item, StatOrderConstraint)
        and item.stat == SPEED
        and item.sequence is not None
    ]
    rest = list(combined_options([item for item in requirements if item not in runs], board))
    unit_ids = board.readings.unit_ids
    for order in permutations(board.readings.board[SPEED]):
        per_run = [list(_sequence_rows(item, order, unit_ids)) for item in runs]
        if not all(per_run):
            continue
        apart = tuple(Row(SPEED, a, b, None, floored=True) for a, b in pairwise(order))
        close = tuple(Row(SPEED, a, b, 0.0, floored=True) for a, b in pairwise(order))
        for rows in rest:
            loose = [
                Pattern(board, (*(r for run in combo for r in run), *close, *rows), conditions)
                for combo in product(*per_run)
            ]
            yield Pattern(board, (*apart, *rows), conditions), loose
