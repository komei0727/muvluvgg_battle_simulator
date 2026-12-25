"""能力値の大小の条件を満たす、最も少ないギアの変更を整数計画で求める。

変数は枠ごと・種類ごとの付け外しの数。ギアの規則（枠・同じ能力の上限・許可範囲・在庫・
資源上限）を式にし、`Row`（2体の値の差の条件）を足して解く。速度は切り捨て後の整数で比べる。

結果は `search_stat_model.Board` の見積もりの上での最適解で、採否は決めない。
"""

from __future__ import annotations

import ctypes
import os
import sys
import time
from bisect import bisect_left
from collections import Counter
from collections.abc import Callable, Collection, Iterable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from itertools import combinations_with_replacement
from typing import NamedTuple

from scipy.optimize import Bounds, LinearConstraint, milp
from scipy.sparse import csr_array

from mlgg_lab_common.models.formation import MAX_GEARS, Gear, GearStat
from mlgg_lab_common.search.candidate import Candidate, effective_gears
from mlgg_lab_common.search.constraints import (
    MAX_GEARS_PER_STAT,
    gear_exemptions,
    gear_violations,
    start_gears,
)
from mlgg_lab_common.search.gear_ledger import GearKey, gear_key
from mlgg_lab_common.search.problem import SearchProblem

from .search_preview import floored_speed
from .search_stat_model import Board, GearModel, GearSet, Line, Point, Tie, is_close

_INF = float("inf")
# 差があるとみなす最小の差（値に対する比）。ソルバーの許容誤差より大きく取る。
_STRICT = 1e-8
_ROW_SCALE = 1e4
# 見積もりの計算の誤差だけの差（値に対する比）。
_EQUAL = 1e-13
# プレビューで読んだ値と、見積もりの値が同じとみなす差（値に対する比）。
_SAME_VALUE = 1e-11
# 切り捨てを不等式で書くときの、整数ちょうどの値の扱いの幅。
_FLOOR_LOW, _FLOOR_HIGH = 1e-6, 1e-4
# 整数の手前がこの幅より近い値は、不等式ではソルバーの誤差と区別できない。
_FLOOR_BAND = 2 * _FLOOR_HIGH
# 変更数 → 元の案の変更を戻した数 → 減らしたほかの能力のギアの数の順に必ず比べる重み
# （後の2つはどちらも全枠で54個まで）。
_EDIT_WEIGHT, _UNDO_WEIGHT = 10_000, 100
# 余裕を、能力値の変化が同じ案の間だけで効かせる重み。
_MARGIN_WEIGHT = 1e-5
_MAX_MARGIN = 100.0
_MAX_SPEED = 1e6


class TimeLimitError(Exception):
    """決めた時間の中で解けなかった。"""


class Deadline:
    """`waited` は、時間に数えない待ち時間（APIの混雑が解けるのを待った秒数）の合計。"""

    def __init__(self, seconds: float, waited: Callable[[], float]) -> None:
        self._waited = waited
        self._end = self._spent() + seconds

    def _spent(self) -> float:
        return time.monotonic() - self._waited()

    def left(self) -> float:
        left = self._end - self._spent()
        if left <= 0:
            raise TimeLimitError
        return left


class Row(NamedTuple):
    """`upper` の値 × `upper_factor` − `lower` の値 × `lower_factor` が `gap` 以上。"""

    point: Point
    upper: str
    lower: str
    # `None` は「差がある」（速度なら切り捨て後に1以上、ほかは誤差を超える差）。
    gap: float | None = None
    upper_factor: float = 1.0
    lower_factor: float = 1.0
    # 切り捨て後の値で比べるか。
    floored: bool = False
    # 対象選択では、同じ値でも先に選ばれるなら差が要らない。負けると分かったギアの組だけを外す。
    tie: Tie | None = None
    # 制約が動かしたい側。満たせない理由の文に使う。
    subject: str | None = None


@dataclass(frozen=True)
class Repair:
    """案を直すときだけの条件: 在庫の不足と、元の案が書いたギアの変更。"""

    # 在庫を超えている種類と、足りない数。
    shortages: Mapping[GearKey, int]
    # 枠ごとの、元の案が増やした種類と減らした種類。値は個数。
    added: Mapping[int, Mapping[GearKey, int]]
    removed: Mapping[int, Mapping[GearKey, int]]


@dataclass(frozen=True)
class Solution:
    # 変える枠ごとの、変更後のギアの数（種類ごと）。
    counts: Mapping[int, Counter[GearKey]]
    dropped: Mapping[int, tuple[Gear, ...]]
    edits: int
    # 減らしたほかの能力のギアの数。不足の分を同じ能力のギアに替えたものは数えない。
    drops: int
    # 元の案が書いたギアの変更を戻した数。
    undone: int = 0
    change: float = 0.0
    margin: float = 0.0

    @property
    def rank(self) -> tuple[int, int, int, float, float]:
        return (
            self.edits,
            self.undone,
            self.drops,
            round(self.change, 6),
            -round(self.margin, 6),
        )


@dataclass
class _Expression:
    constant: float = 0.0
    terms: dict[int, float] = field(default_factory=dict)

    def add(self, other: _Expression, factor: float) -> _Expression:
        self.constant += factor * other.constant
        for index, value in other.terms.items():
            self.terms[index] = self.terms.get(index, 0.0) + factor * value
        return self

    def value(self, values: Sequence[float]) -> float:
        return self.constant + sum(v * values[i] for i, v in self.terms.items())


@contextmanager
def _silenced_solver() -> Iterator[None]:
    """HiGHS は診断文を標準出力へ直接書くことがあり、`--format json` の出力を壊す。

    標準エラーへ回すと、待ち時間の知らせや注意が埋もれるので捨てる。
    """
    sys.stdout.flush()
    kept = os.dup(1)
    try:
        with open(os.devnull, "wb") as sink:
            os.dup2(sink.fileno(), 1)
        yield
    finally:
        # C の側にたまった分は、向き先を戻す前に出し切る。
        ctypes.CDLL(None).fflush(None)
        os.dup2(kept, 1)
        os.close(kept)


class _Model:
    """変数と制約の列。土台（ギアの規則）を複製して、条件ごとに行を足す。"""

    def __init__(self, base: _Model | None = None) -> None:
        self.low: list[float] = [] if base is None else list(base.low)
        self.high: list[float] = [] if base is None else list(base.high)
        self.integer: list[int] = [] if base is None else list(base.integer)
        self.rows: list[tuple[dict[int, float], float, float]] = (
            [] if base is None else list(base.rows)
        )
        self.possible = True if base is None else base.possible
        # 枠と能力ごとの、ギアの組を1つ選ぶ変数。
        self.picks: dict[tuple[int, GearStat], dict[GearSet, int]] = {}

    def variable(self, low: float, high: float, *, integer: bool = True) -> int:
        self.low.append(low)
        self.high.append(high)
        self.integer.append(int(integer))
        return len(self.low) - 1

    def require(
        self, expression: _Expression, low: float, high: float = _INF, scale: float = 1.0
    ) -> None:
        terms = {i: v / scale for i, v in expression.terms.items() if v}
        low, high = (low - expression.constant) / scale, (high - expression.constant) / scale
        if terms:
            self.rows.append((terms, low, high))
        elif low > 1e-9 or high < -1e-9:
            self.possible = False

    def solve(self, objective: Mapping[int, float], deadline: Deadline) -> list[float] | None:
        """最適解。解が無ければ `None`。"""
        if not self.possible:
            return None
        left = deadline.left()
        data, indices, starts = [], [], [0]
        for terms, _, _ in self.rows:
            indices += terms.keys()
            data += terms.values()
            starts.append(len(indices))
        shape = (len(self.rows), len(self.low))
        with _silenced_solver():
            result = milp(
                [objective.get(i, 0.0) for i in range(len(self.low))],
                integrality=self.integer,
                bounds=Bounds(self.low, self.high),
                constraints=LinearConstraint(
                    csr_array((data, indices, starts), shape=shape),
                    [low for _, low, _ in self.rows],
                    [high for _, _, high in self.rows],
                ),
                options={"mip_rel_gap": 0, "time_limit": left},
            )
        if result.status == 1:
            raise TimeLimitError
        return None if result.x is None else [float(value) for value in result.x]


@dataclass
class _Slot:
    """枠1つの変数。`counts` は種類ごとの、変更後の数の式。"""

    counts: dict[GearKey, _Expression] = field(default_factory=dict)
    # `--removable` のギアを外すか。
    drops: list[int] = field(default_factory=list)
    # 不足している種類を、制約に出てこない能力から外す数。
    returned: dict[GearKey, int] = field(default_factory=dict)
    lost: _Expression = field(default_factory=_Expression)
    undone: _Expression = field(default_factory=_Expression)
    edits: int = 0


class GearProgram:
    """1つの起点での、ギアの付け外しの規則。条件（`Row`）を替えて何度も解く。"""

    def __init__(
        self,
        problem: SearchProblem,
        candidate: Candidate,
        model: GearModel,
        removable: Mapping[int, Sequence[Gear]],
        deadline: Deadline,
        steering: Collection[GearStat],
        repair: Repair | None = None,
    ) -> None:
        """`steering` は制約に出てくる能力。`model` のほかの能力は、不足の分だけを替える。"""
        self._problem, self._model, self._deadline = problem, model, deadline
        self._removable, self._steering = removable, steering
        self._repair = repair or Repair({}, {}, {})
        self.gears = [effective_gears(problem, unit) for unit in candidate.units]
        self._unit_ids = candidate.unit_ids()
        adjustable = problem.gear.adjustable_unit_ids
        self.adjustable = [
            slot
            for slot, uid in enumerate(self._unit_ids)
            if adjustable is None or uid in adjustable
        ]
        owned = None
        if problem.gear.inventory == "OWNED" and problem.gear_ledger is not None:
            owned = {gear_key(s.gear): sum(s.owners.values()) for s in problem.gear_ledger}
        self._owned = owned
        self._base = _Model()
        self._slots = {slot: self._slot(slot) for slot in self.adjustable}
        self._shared_limits()
        self._floor_tables: dict[
            tuple[int, GearStat, Line], dict[tuple[GearKey, ...], int] | None
        ] = {}
        self._reach = {
            (slot, stat): self._points_range(slot, stat)
            for slot in range(len(self.gears))
            for stat in model.lines
        }

    # -- 規則 ----------------------------------------------------------------

    def _allowed(self, gear: Gear) -> bool:
        return not gear_violations(self._problem.gear, gear)

    def _at_most(self, amount: _Expression, cap: int) -> _Expression:
        """`min(amount, cap)`。値は下からしか抑えないので、小さくしたい量にだけ使える。"""
        excess = sum(self._base.high[index] for index in amount.terms) - cap
        if excess <= 0:
            return amount
        capped, reached = self._base.variable(0, cap), self._base.variable(0, 1)
        self._base.require(_Expression(0.0, {capped: 1.0, reached: excess}).add(amount, -1.0), 0)
        self._base.require(_Expression(0.0, {capped: 1.0, reached: -cap}), 0)
        return _Expression(0.0, {capped: 1.0})

    def _slot(self, slot: int) -> _Slot:
        base, policy = self._base, self._problem.gear
        worn = Counter(gear_key(gear) for gear in self.gears[slot])
        # 許可の外でも、変えたギアに数えない分。起点が複数あれば、その数だけある。
        exemptions = gear_exemptions(self._problem, self._unit_ids[slot])
        vars_, added, removed = _Slot(), _Expression(), _Expression()
        # 変えた枠だけに効く規則（送るギア全部への許可・個数の上限）のための印。
        changed = base.variable(0, 1)
        moving = [gear for stat in self._model.lines for gear in self._model.kinds(stat)]
        shortages = self._repair.shortages
        # 種類ごとの、付けた数と外した数。
        put: dict[GearKey, _Expression] = {}
        taken: dict[GearKey, _Expression] = {}
        # 制約に出てこない能力ごとの、外した数 − 付けた数。
        lost = {stat: _Expression() for stat in self._model.lines if stat not in self._steering}
        for gear in moving:
            key = gear_key(gear)
            allowed = self._allowed(gear)
            most = MAX_GEARS_PER_STAT
            if self._owned is not None:
                most = min(most, self._owned.get(key, 0))
            if not allowed:
                most = min(most, max(option[key] for option in exemptions))
            count = _Expression(worn[key])
            if most > worn[key]:
                add = base.variable(0, most - worn[key])
                added.terms[add] = count.terms[add] = 1.0
                put[key] = _Expression(0.0, {add: 1.0})
                if gear.stat in lost:
                    lost[gear.stat].terms[add] = -1.0
            if worn[key]:
                most = worn[key]
                if gear.stat in lost:
                    most = min(most, shortages.get(key, 0))
                rem = base.variable(0, most)
                removed.terms[rem] = 1.0
                count.terms[rem] = -1.0
                taken[key] = _Expression(0.0, {rem: 1.0})
                if gear.stat in lost:
                    lost[gear.stat].terms[rem] = 1.0
                    vars_.returned[key] = rem
            vars_.counts[key] = count
        for expression in lost.values():
            # 付けるのは、外した分の替えだけ。
            base.require(expression, 0)
            vars_.lost.add(expression, 1.0)
        previous = None
        for gear in self._removable.get(slot, ()):
            drop = base.variable(0, 1)
            vars_.drops.append(drop)
            removed.terms[drop] = 1.0
            # 書いた順に外す。
            if previous is not None:
                base.require(_Expression(0.0, {previous: 1.0, drop: -1.0}), 0)
            previous = drop
            vars_.lost.terms[drop] = 1.0
            key = gear_key(gear)
            taken.setdefault(key, _Expression()).terms[drop] = 1.0
            count = vars_.counts.setdefault(key, _Expression(worn[key]))
            count.terms[drop] = -1.0
        for key in vars_.returned:
            base.require(vars_.counts[key], 0)
        for changes, written in (
            (taken, self._repair.added.get(slot, {})),
            (put, self._repair.removed.get(slot, {})),
        ):
            for key, number in written.items():
                if key in changes:
                    vars_.undone.add(self._at_most(changes[key], number), 1.0)
        kinds = {gear_key(gear): gear for gear in (*moving, *self.gears[slot])}
        forbidden = [key for key, gear in kinds.items() if not self._allowed(gear)]
        self._limit_forbidden(forbidden, exemptions, worn, vars_.counts, changed)
        for variable in (*added.terms, *removed.terms):
            base.require(_Expression(0.0, {changed: base.high[variable], variable: -1.0}), 0)
        total = _Expression(len(self.gears[slot])).add(added, 1.0).add(removed, -1.0)
        base.require(_Expression().add(total, 1.0), 0, MAX_GEARS)
        over = max(0, len(self.gears[slot]) - policy.max_gears_per_unit)
        restored = self._restored_starts(slot, worn, vars_.counts)
        base.require(
            _Expression()
            .add(total, 1.0)
            .add(_Expression(0, {changed: over}), 1.0)
            .add(restored, -1.0),
            0,
            policy.max_gears_per_unit + over,
        )
        for stat in self._model.lines:
            same = _Expression()
            for key, count in vars_.counts.items():
                if key[0] == stat:
                    same.add(count, 1.0)
            base.require(same, 0, MAX_GEARS_PER_STAT)
            if stat in self._steering and any(key[0] == stat and worn[key] for key in shortages):
                # 不足した種類を外すだけにするのは、替えるギアが無いときに限る。
                fewer = base.variable(0, MAX_GEARS_PER_STAT)
                now = sum(number for key, number in worn.items() if key[0] == stat)
                base.require(_Expression(0.0, {fewer: 1.0}).add(same, 1.0), now)
                vars_.lost.terms[fewer] = 1.0
        vars_.edits = base.variable(0, MAX_GEARS)
        for side in (added, removed):
            base.require(_Expression(0.0, {vars_.edits: 1.0}).add(side, -1.0), 0)
        return vars_

    def _limit_forbidden(
        self,
        forbidden: Sequence[GearKey],
        exemptions: Sequence[Counter[GearKey]],
        worn: Counter[GearKey],
        counts: Mapping[GearKey, _Expression],
        changed: int,
    ) -> None:
        """変えた枠では、許可の外のギアを、どれか1つの起点の免除の数までにする。

        どの起点と比べるかは変えた後のギアで決まるので、変数にして解の中で選ぶ。
        """
        base = self._base
        options = {tuple(option[key] for key in forbidden) for option in exemptions}
        picks = [
            _Expression(1.0) if len(options) == 1 else _Expression(0.0, {base.variable(0, 1): 1.0})
            for _ in options
        ]
        chosen = _Expression()
        for pick in picks:
            chosen.add(pick, 1.0)
        base.require(chosen, 1, 1)
        for index, key in enumerate(forbidden):
            # 変えない枠では、いまの数がそのまま通る。
            room = _Expression(worn[key], {changed: -worn[key]})
            for pick, option in zip(picks, sorted(options), strict=True):
                room.add(pick, option[index])
            base.require(room.add(counts.get(key, _Expression(worn[key])), -1.0), 0)

    def _restored_starts(
        self, slot: int, worn: Counter[GearKey], counts: Mapping[GearKey, _Expression]
    ) -> _Expression:
        """起点に書いてあるギアとちょうど同じにしたときの、1体の個数の上限を超えてよい数。

        起点と同じ枠は変えていないとみなすので、個数の上限が掛からない。
        """
        base, extra = self._base, _Expression()
        written = start_gears(self._problem, self._unit_ids[slot]).written
        for gears in {frozenset(option.items()): option for option in written}.values():
            over = gears.total() - self._problem.gear.max_gears_per_unit
            fixed = (worn.keys() | gears.keys()) - counts.keys()
            if over <= 0 or any(worn[key] != gears[key] for key in fixed):
                continue
            same = base.variable(0, 1)
            for key, count in counts.items():
                for sign in (1.0, -1.0):
                    gap = _Expression(-sign * gears[key]).add(count, sign)
                    base.require(
                        gap.add(_Expression(0.0, {same: MAX_GEARS}), 1.0), -_INF, MAX_GEARS
                    )
            extra.terms[same] = over
        return extra

    def _shared_limits(self) -> None:
        """編成全体で数える在庫と資源上限。変えられない枠の分も使用量に入る。"""
        for key, number in self._repair.shortages.items():
            returned = [s.returned[key] for s in self._slots.values() if key in s.returned]
            self._base.require(_Expression(0.0, dict.fromkeys(returned, 1.0)), 0, number)
        used: dict[GearKey, _Expression] = {}
        for slot, gears in enumerate(self.gears):
            counts = self._slots[slot].counts if slot in self._slots else {}
            for key, count in counts.items():
                used.setdefault(key, _Expression()).add(count, 1.0)
            for key, number in Counter(map(gear_key, gears)).items():
                if key not in counts:
                    used.setdefault(key, _Expression()).constant += number
        if self._owned is not None:
            for key, count in used.items():
                self._base.require(count, 0, self._owned.get(key, 0))
        for limit in self._problem.gear.resource_limits:
            total = _Expression()
            for (stat, tier, grade), count in used.items():
                if limit.matches(Gear.model_validate({"stat": stat, "tier": tier, "grade": grade})):
                    total.add(count, 1.0)
            self._base.require(total, 0, limit.max_count)

    def _points_range(self, slot: int, stat: GearStat) -> tuple[float, float]:
        """枠1つだけを見たときに届く効果量の範囲。解くまでもなく無理な条件を捨てるために使う。"""
        now = self._model.total_points(stat, self.gears[slot])
        if slot not in self._slots:
            return now, now
        points = sorted(self._model.points[key] for key in self._available(slot, stat))
        return 0.0, max(now, sum(points[-MAX_GEARS_PER_STAT:]))

    def _available(self, slot: int, stat: GearStat) -> list[GearKey]:
        """枠1つだけを見たときに付けられるギアの種類。付けられる数だけ並べる。"""
        found: list[GearKey] = []
        for key, count in self._slots[slot].counts.items():
            if key[0] == stat:
                most = count.constant + sum(
                    self._base.high[i] for i, sign in count.terms.items() if sign > 0
                )
                found += [key] * round(most)
        return found

    # -- 値の式 ----------------------------------------------------------------

    def _points(self, slot: int, stat: GearStat) -> _Expression:
        if slot not in self._slots:
            return _Expression(self._model.total_points(stat, self.gears[slot]))
        total = _Expression()
        for key, count in self._slots[slot].counts.items():
            if key[0] == stat:
                total.add(count, self._model.points[key])
        return total

    def _value(self, board: Board, point: Point, uid: str) -> _Expression:
        line, stat = board.lines[point, uid], board.stat_of(point)
        if line.gain == 0.0 or stat is None or uid not in board.slots:
            return _Expression(line.offset)
        slot = board.slots[uid]
        base, slope = self._model.lines[stat][slot]
        start = _Expression(line.offset + line.gain * base)
        return start.add(self._points(slot, stat), line.gain * slope)

    def _value_with(self, board: Board, point: Point, uid: str, gears: GearSet) -> float:
        """その能力のギアが `gears` のときの見積もり。"""
        value, stat = self._value(board, point, uid), board.stat_of(point)
        if not value.terms or stat is None:
            return value.constant
        line, (base, slope) = board.lines[point, uid], self._model.lines[stat][board.slots[uid]]
        points = sum(self._model.points[key] for key in gears)
        return line.offset + line.gain * (base + slope * points)

    def _value_range(self, board: Board, point: Point, uid: str) -> tuple[float, float]:
        line, stat = board.lines[point, uid], board.stat_of(point)
        if line.gain == 0.0 or stat is None or uid not in board.slots:
            return line.offset, line.offset
        slot = board.slots[uid]
        base, slope = self._model.lines[stat][slot]
        ends = [
            line.offset + line.gain * (base + slope * points) for points in self._reach[slot, stat]
        ]
        return min(ends), max(ends)

    def _within_reach(self, board: Board, row: Row) -> bool:
        _, upper = self._value_range(board, row.point, row.upper)
        lower, _ = self._value_range(board, row.point, row.lower)
        if row.floored:
            upper, lower = floored_speed(upper), floored_speed(lower)
        gap = _needed_gap(row, lower)
        return upper * row.upper_factor - lower * row.lower_factor >= gap - 1e-6 * abs(lower)

    # -- 解く ------------------------------------------------------------------

    def least_edits(
        self, board: Board, rows: Sequence[Row], conditions: Sequence[Row] = ()
    ) -> Solution | None:
        """変更数、元の案の変更を戻した数、減らしたほかの能力のギアの数が、この順に最も少ない解。

        能力値の変化の大きさは見ない。
        `rows` は制約、`conditions` は見積もりが成り立つ条件。余裕は `rows` だけで測る。
        """
        if not all(self._within_reach(board, row) for row in (*rows, *conditions)):
            return None
        model = _Model(self._base)
        self._add_rows(model, board, [*rows, *conditions])
        values = model.solve(self._edit_objective(), self._deadline)
        return None if values is None else self._solution(values)

    def refine(
        self, board: Board, rows: Sequence[Row], conditions: Sequence[Row], least: Solution
    ) -> Solution | None:
        """`least` と同じ変更数の中で、能力値の変化が最も小さく、次に余裕が最も大きい解。"""
        model = _Model(self._base)
        margin = model.variable(0, _MAX_MARGIN, integer=False)
        self._add_rows(model, board, rows, margin=margin)
        self._add_rows(model, board, conditions)
        edits = _Expression(0.0, {s.edits: 1.0 for s in self._slots.values()})
        undone, drops = _Expression(), _Expression()
        for slot in self._slots.values():
            undone.add(slot.undone, 1.0)
            drops.add(slot.lost, 1.0)
        model.require(edits, 0, least.edits)
        model.require(undone, 0, least.undone)
        model.require(drops, 0, least.drops)
        objective = {margin: -_MARGIN_WEIGHT}
        for slot in self._slots:
            for stat in self._model.lines:
                size = model.variable(0, _INF, integer=False)
                now = self._model.total_points(stat, self.gears[slot])
                for sign in (1.0, -1.0):
                    moved = _Expression(-sign * now).add(self._points(slot, stat), sign)
                    model.require(_Expression(0.0, {size: 1.0}).add(moved, -1.0), 0)
                objective[size] = self._percent_per_point(slot, stat)
        values = model.solve(objective, self._deadline)
        return None if values is None else self._solution(values, margin=values[margin])

    def shortage(
        self, board: Board, rows: Sequence[Row], conditions: Sequence[Row]
    ) -> tuple[float, Row] | None:
        """`rows` をすべて満たすのに足りない値の最小と、それを決めている条件。"""
        if not all(self._within_reach(board, row) for row in conditions):
            return None
        model = _Model(self._base)
        slack = model.variable(0, _INF, integer=False)
        self._add_rows(model, board, conditions)
        self._add_rows(model, board, rows, slack=slack)
        values = model.solve({slack: 1.0}, self._deadline)
        if values is None:
            return None

        def excess(row: Row) -> float:
            left, scale = self._difference(None, board, row)
            return _needed_gap(row, scale) - left.value(values)

        tightest = max(rows, key=excess)
        amount = values[slack]
        if tightest.gap is None and not tightest.floored:
            # 差があるとみなすための余白は、足りない量に数えない。
            amount -= _needed_gap(tightest, self._difference(None, board, tightest)[1])
        return max(0.0, amount), tightest

    def _edit_objective(self) -> dict[int, float]:
        objective: dict[int, float] = {}
        for slot in self._slots.values():
            objective[slot.edits] = _EDIT_WEIGHT
            for expression, weight in ((slot.undone, _UNDO_WEIGHT), (slot.lost, 1.0)):
                for index, value in expression.terms.items():
                    objective[index] = objective.get(index, 0.0) + weight * value
        return objective

    def _percent_per_point(self, slot: int, stat: GearStat) -> float:
        base, slope = self._model.lines[stat][slot]
        now = self._model.start_value(stat, slot, self.gears[slot])
        return abs(100 * slope / now) if now else abs(slope) or abs(base) or 1.0

    def _difference(
        self,
        model: _Model | None,
        board: Board,
        row: Row,
        floors: dict[str, _Expression] | None = None,
    ) -> tuple[_Expression, float]:
        """差の式と、値の大きさ（式の桁をそろえるのに使う）。"""
        sides = []
        for uid in (row.upper, row.lower):
            value = self._value(board, row.point, uid)
            if row.floored and model is not None and floors is not None:
                value = floors.get(uid) or self._floored(model, board, row.point, uid)
                floors[uid] = value
            sides.append(value)
        scale = max(1.0, *(abs(end) for end in self._value_range(board, row.point, row.lower)))
        upper, lower = sides
        return _Expression().add(upper, row.upper_factor).add(lower, -row.lower_factor), scale

    def _floored(self, model: _Model, board: Board, point: Point, uid: str) -> _Expression:
        """切り捨て後の値の式。"""
        value = self._value(board, point, uid)
        if not value.terms:
            return _Expression(floored_speed(value.constant))
        slot, stat = board.slots[uid], board.stat_of(point)
        assert stat is not None
        floors = self._floor_table(slot, stat, board.lines[point, uid])
        if floors is None:
            whole = _Expression(0.0, {model.variable(0, _MAX_SPEED): 1.0})
            model.require(
                _Expression().add(whole, 1.0).add(value, -1.0), -1 + _FLOOR_HIGH, _FLOOR_LOW
            )
            return whole
        # 組ごとに先に求めた値を引く。
        picks = self._picks(model, slot, stat)
        return _Expression(0.0, {picks[combo]: floor for combo, floor in floors.items()})

    def _wears(
        self, model: _Model, board: Board, point: Point, uid: str, gears: GearSet
    ) -> _Expression:
        """`uid` が `point` の能力のギアをちょうど `gears` だけ付けるとき1、ほかは0の式。"""
        slot, stat = board.slots.get(uid), board.stat_of(point)
        if slot not in self._slots or stat not in self._model.lines:
            return _Expression(1.0)
        pick = self._picks(model, slot, stat).get(gears)
        return _Expression() if pick is None else _Expression(0.0, {pick: 1.0})

    def _picks(self, model: _Model, slot: int, stat: GearStat) -> dict[GearSet, int]:
        """ギアの組ごとの、その組を付けるときだけ1になる変数。"""
        key = (slot, stat)
        if key not in model.picks:
            picks = {combo: model.variable(0, 1) for combo in self._gear_sets(slot, stat)}
            model.picks[key] = picks
            model.require(_Expression(0.0, dict.fromkeys(picks.values(), 1.0)), 1, 1)
            for kind, count in self._slots[slot].counts.items():
                if kind[0] == stat:
                    number = {pick: combo.count(kind) for combo, pick in picks.items()}
                    model.require(_Expression(0.0, number).add(count, -1.0), 0, 0)
        return model.picks[key]

    def _gear_sets(self, slot: int, stat: GearStat) -> list[GearSet]:
        """枠1つだけを見たときに付けられるギアの組。"""
        available = Counter(self._available(slot, stat))
        return [
            combo
            for size in range(MAX_GEARS_PER_STAT + 1)
            for combo in combinations_with_replacement(sorted(available), size)
            if Counter(combo) <= available
        ]

    def _floor_table(self, slot: int, stat: GearStat, line: Line) -> dict[GearSet, int] | None:
        """ギアの組ごとの切り捨て後の値。整数のすぐ手前になる組が無ければ要らないので `None`。"""
        key = (slot, stat, line)
        if key not in self._floor_tables:
            base, slope = self._model.lines[stat][slot]
            values = {
                combo: line.offset
                + line.gain * (base + slope * sum(self._model.points[k] for k in combo))
                for combo in self._gear_sets(slot, stat)
            }
            floors = {combo: floored_speed(value) for combo, value in values.items()}
            close = any(floors[combo] + 1 - value < _FLOOR_BAND for combo, value in values.items())
            self._floor_tables[key] = floors if close else None
        return self._floor_tables[key]

    def _add_rows(
        self,
        model: _Model,
        board: Board,
        rows: Iterable[Row],
        *,
        margin: int | None = None,
        slack: int | None = None,
    ) -> None:
        # `_STRICT` の差がソルバーの許容誤差（1e-6）より十分大きくなる桁にそろえる。
        floors: dict[str, _Expression] = {}
        for row in rows:
            difference, scale = self._difference(model, board, row, floors)
            gap = _needed_gap(row, scale)
            if margin is not None:
                # 余裕は値に対する百分率。条件の無い差（`gap`）を超えた分を数える。
                over = _Expression().add(difference, 1.0)
                over.terms[margin] = over.terms.get(margin, 0.0) - scale / 100
                model.require(over, gap, scale=scale / _ROW_SCALE)
            if slack is not None:
                difference.terms[slack] = difference.terms.get(slack, 0.0) + 1.0
            model.require(difference, gap, scale=scale / _ROW_SCALE)
            if row.tie is not None and slack is None:
                self._rule_out_losses(model, board, row.point, row.tie)

    def _rule_out_losses(self, model: _Model, board: Board, point: Point, tie: Tie) -> None:
        lost_pairs = set(self._equal_pairs(board, point, tie) if tie in board.losses.ties else ())
        for lost in board.losses.close.get(tie, ()):
            sides = zip(tie[1:], lost.gears, lost.values, strict=True)
            if all(
                is_close(value, self._value_with(board, point, uid, gears), _SAME_VALUE)
                for uid, gears, value in sides
            ):
                lost_pairs.add(lost.gears)
        for pair in sorted(lost_pairs):
            both = _Expression()
            for uid, gears in zip(tie[1:], pair, strict=True):
                both.add(self._wears(model, board, point, uid, gears), 1.0)
            model.require(both, -_INF, 1)

    def _equal_pairs(
        self, board: Board, point: Point, tie: Tie
    ) -> Iterator[tuple[GearSet, GearSet]]:
        """2体の値が等しくなる、それぞれのギアの組。"""
        sides = []
        for uid in tie[1:]:
            slot, stat = board.slots.get(uid), board.stat_of(point)
            movable = slot in self._slots and stat in self._model.lines
            sets = self._gear_sets(slot, stat) if movable else [()]
            sides.append(
                sorted((self._value_with(board, point, uid, gears), gears) for gears in sets)
            )
        first, second = sides
        for value, gears in first:
            width = _EQUAL * max(1.0, abs(value))
            for other, others in second[bisect_left(second, (value - width,)) :]:
                if other > value + width:
                    break
                yield gears, others

    def _solution(self, values: Sequence[float], margin: float = 0.0) -> Solution:
        counts, dropped, edits, change = {}, {}, 0, 0.0
        undone = sum(slot.undone.value(values) for slot in self._slots.values())
        drops = sum(slot.lost.value(values) for slot in self._slots.values())
        for slot, vars_ in self._slots.items():
            worn = Counter(map(gear_key, self.gears[slot]))
            final = Counter(worn)
            for key, count in vars_.counts.items():
                final[key] = round(count.value(values))
            final = +final
            if final == worn:
                continue
            counts[slot] = final
            edits += max((final - worn).total(), (worn - final).total())
            gears = tuple(
                gear
                for gear, drop in zip(self._removable.get(slot, ()), vars_.drops, strict=True)
                if values[drop] > 0.5
            )
            if gears:
                dropped[slot] = gears
            for stat in self._model.lines:
                points = sum(self._model.points[k] * n for k, n in final.items() if k[0] == stat)
                moved = points - self._model.total_points(stat, self.gears[slot])
                change += abs(moved) * self._percent_per_point(slot, stat)
        return Solution(counts, dropped, edits, round(drops), round(undone), change, margin)

    def apply(self, slot: int, final: Counter[GearKey]) -> list[Gear]:
        """変更後のギアの列。残るギアは元の順のまま、足すギアは後ろに種類の順で並べる。"""
        left, gears = Counter(final), []
        for gear in self.gears[slot]:
            if left[gear_key(gear)] > 0:
                left[gear_key(gear)] -= 1
                gears.append(gear)
        return gears + [
            Gear.model_validate({"stat": stat, "tier": tier, "grade": grade})
            for stat, tier, grade in sorted((+left).elements())
        ]


def row_holds(row: Row, upper: float, lower: float) -> bool:
    """実際の値で条件が成り立つか。"""
    if row.floored:
        upper, lower = floored_speed(upper), floored_speed(lower)
    gap = _needed_gap(row, lower)
    return upper * row.upper_factor - lower * row.lower_factor >= gap - _STRICT * abs(lower) / 2


def _needed_gap(row: Row, scale: float) -> float:
    if row.tie is not None:
        return 0.0
    if row.gap is not None:
        return row.gap
    return 1.0 if row.floored else _STRICT * max(1.0, abs(scale))
