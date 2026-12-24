"""`search stat-plans`: 行動順・付与先の必須の制約を満たすギア案を、変更の少ない順に並べる。

1. 起点の盤面と、開始時の効果の相手が変わり得る盤面を集める（`_explore`）。
2. 盤面ごと・制約を満たす形ごとに、最も少ない変更を整数計画で求める。
3. 良い順に開始時点プレビューで判定し、満たしたものだけを案にする（`_verify`）。

火力の損失は見積もらない。
"""

from __future__ import annotations

import heapq
import re
from collections import Counter
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from itertools import count
from typing import Any

from mlgg_lab_common.api.client import EvaluationTransport
from mlgg_lab_common.inputs.catalog import Catalog
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.models.formation import Gear, GearStat
from mlgg_lab_common.search.candidate import Candidate, effective_gears
from mlgg_lab_common.search.constraints import (
    ConstraintResult,
    check_candidate,
    composition_results,
)
from mlgg_lab_common.search.gear_ledger import gear_key
from mlgg_lab_common.search.problem import SearchProblem

from .search_constraint_judge import ConstraintJudge
from .search_constraint_models import (
    StatConstraints,
    StatOrderConstraint,
    saved_stat_constraints,
)
from .search_constraints import describe_problem, matching_resolutions, owner_is_present
from .search_preview import floored_speed
from .search_reports import gear_moves_view
from .search_round import SetGears, apply_operations
from .search_space import EXERCISE_SEARCH
from .search_stat_model import (
    STEERABLE_KEYS,
    Board,
    ChoiceId,
    GearSet,
    Losses,
    Readings,
    aim_stats,
    anchored_board,
    gear_difference,
    measure_gains,
    measure_gears,
    read_preview,
)
from .search_stat_program import Deadline, GearProgram, Row, Solution, TimeLimitError, row_holds
from .search_stat_rows import (
    Option,
    Pattern,
    Requirement,
    combined_options,
    opening_rows,
    options,
    other_openings,
    patterns,
)

STAT_LABELS: Mapping[str, str] = {
    "MAXIMUM_HP": "最大HP",
    "ATTACK": "攻撃力",
    "DEFENSE": "防御力",
    "ACTION_SPEED": "行動速度",
    "CRITICAL_RATE": "会心率",
    "CRITICAL_DAMAGE_BONUS": "会心ダメージ",
    "AFFINITY_BONUS": "属性相性ボーナス",
}
# 開始時の効果の相手の組をいくつまで調べるか。1つにつきプレビューを2回以上呼ぶ。
_MAX_BOARDS = 40
# プレビューで制約を満たさなかった案を、その盤面の値に合わせて求め直す回数。
_MAX_RETRIES = 3
_REMOVABLE = re.compile(r"([A-Z_]+):([IV]+)-([A-Z]+)")


@dataclass(frozen=True)
class StatPlanSettings:
    """利用者の指定。"""

    stats: Sequence[GearStat] = ()
    removable: Sequence[str] = ()
    max_edits: int | None = None
    limit: int = 10
    label_prefix: str = "plan"
    time_limit: float = 60.0


@dataclass(frozen=True)
class _Accepted:
    solution: Solution
    candidate: Candidate
    readings: Readings
    operations: list[SetGears]
    margin: float | None

    @property
    def rank(self) -> tuple[int, int, float, float]:
        margin = float("-inf") if self.margin is None else self.margin
        return (*self.solution.rank[:3], -margin)


@dataclass(order=True)
class _Queued:
    rank: tuple[int, int, float, float]
    number: int
    pattern: Pattern = field(compare=False)
    solution: Solution = field(compare=False)
    refined: bool = field(compare=False, default=False)
    retries: int = field(compare=False, default=0)
    # 解いた時点で分かっていた、同じ値かわずかな差での負けの数。
    known: int = field(compare=False, default=0)


def stat_plans(
    problem: SearchProblem,
    parent: Candidate,
    parent_reference: str,
    labels: Mapping[str, str],
    judge: ConstraintJudge,
    transport: EvaluationTransport,
    catalog: Catalog,
    settings: StatPlanSettings,
) -> dict[str, Any]:
    names = {unit.unit_definition_id: unit.display_name for unit in catalog.units}
    return _StatPlanSearch(
        problem, parent, judge, transport, catalog, settings, lambda uid: names.get(uid, uid)
    ).run(parent_reference, labels)


def proposals(result: Mapping[str, Any]) -> list[dict[str, Any]]:
    """`search propose` へそのまま渡せる案の列。"""
    parent = result["parent"]["reference"]
    return [
        {
            "parent": parent,
            "label": plan["label"],
            "note": f"stat-plans: ギア{plan['gearEdits']}個の変更で "
            + " → ".join(row["displayName"] for row in plan["actionOrder"]),
            "operations": plan["operations"],
        }
        for plan in result["plans"]
    ]


class _StatPlanSearch:
    def __init__(
        self,
        problem: SearchProblem,
        parent: Candidate,
        judge: ConstraintJudge,
        transport: EvaluationTransport,
        catalog: Catalog,
        settings: StatPlanSettings,
        name: Callable[[str], str],
    ) -> None:
        self._problem, self._parent, self._judge = problem, parent, judge
        self._transport, self._catalog = transport, catalog
        self._settings, self._name = settings, name
        if problem.gear.mode != "ADJUSTABLE":
            raise ConfigError("ギアを変えられない探索（gear.mode が ADJUSTABLE でない）")
        self._constraints: StatConstraints = saved_stat_constraints(problem)
        self._requirements: list[Requirement] = [
            *self._constraints.stat_order,
            *(aim for aim in self._constraints.targeting if aim.required),
        ]
        if not self._requirements:
            raise ConfigError(
                "必須の statOrder・targeting の制約が無い（探索の設定の constraints に書く）"
            )
        # 時間は測定から数える。
        self._deadline = Deadline(settings.time_limit)
        preview = judge.preview(parent)
        self._slots = self._battle_slots(preview)
        self._stats = self._moving_stats(preview)
        self._removable = self._parse_removable()
        self._boards: dict[Any, Board] = {}
        self._losses = Losses()
        self._queue: list[_Queued] = []
        self._numbers = count()
        self._incomplete: dict[str, str] = {}

    # -- 入力 ----------------------------------------------------------------

    def _battle_slots(self, preview: Mapping[str, Any]) -> dict[str, int]:
        places = {
            (unit.position.column, unit.position.row): slot
            for slot, unit in enumerate(self._parent.units)
        }
        return {
            unit["battleUnitId"]: places[
                unit["formationPosition"]["column"], unit["formationPosition"]["row"]
            ]
            for unit in preview["units"]
            if unit["side"] == "ALLY"
        }

    def _moving_stats(self, preview: Mapping[str, Any]) -> list[GearStat]:
        found: list[GearStat] = []
        for item in self._requirements:
            if isinstance(item, StatOrderConstraint):
                found.append(item.stat)
            elif owner_is_present(item, preview, self._parent.memory_definition_ids):
                found += aim_stats(item, preview)
        stats = list(dict.fromkeys(found))
        unused = [stat for stat in self._settings.stats if stat not in stats]
        if unused:
            raise ConfigError(
                f"--stat {', '.join(unused)} は必須の制約に出てこない"
                f"（指定できるもの: {', '.join(stats) or 'なし'}）"
            )
        return [stat for stat in stats if not self._settings.stats or stat in self._settings.stats]

    def _parse_removable(self) -> dict[int, list[Gear]]:
        """`UNIT=STAT:III-A,...` を枠ごとの、書いた順のギアにする。"""
        adjustable = self._problem.gear.adjustable_unit_ids
        unit_ids = self._parent.unit_ids()
        found: dict[int, list[Gear]] = {}
        for value in self._settings.removable:
            unit_id, _, listed = value.partition("=")
            matches = [_REMOVABLE.fullmatch(item.strip()) for item in listed.split(",")]
            if not unit_id or not all(matches):
                raise ConfigError(f"--removable {value}: UNIT=STAT:III-A,... の形で書く")
            if unit_id not in unit_ids:
                raise ConfigError(f"--removable {value}: {unit_id} が起点の編成にいない")
            if adjustable is not None and unit_id not in adjustable:
                raise ConfigError(
                    f"--removable {value}: {unit_id} はギアを調整してよいユニットではない"
                )
            for match in matches:
                assert match is not None
                stat, tier, grade = match.groups()
                gear = Gear.model_validate({"stat": stat, "tier": tier, "grade": grade})
                if stat in self._stats:
                    raise ConfigError(
                        f"--removable {value}: {stat} は動かす能力なので、書かなくても外す"
                    )
                for slot, uid in enumerate(unit_ids):
                    if uid == unit_id:
                        found.setdefault(slot, []).append(gear)
        for slot, gears in found.items():
            worn = Counter(map(gear_key, effective_gears(self._problem, self._parent.units[slot])))
            for key, number in Counter(map(gear_key, gears)).items():
                if number > worn[key]:
                    raise ConfigError(
                        f"--removable: {unit_ids[slot]} は {key[0]}:{key[1]}-{key[2]} を"
                        f"{number}個も付けていない（{worn[key]}個）"
                    )
        return found

    # -- 盤面 ----------------------------------------------------------------

    def _read(self, candidate: Candidate) -> Readings:
        self._deadline.left()
        readings = read_preview(
            self._judge.preview(candidate),
            self._constraints,
            candidate.memory_definition_ids,
            self._stats,
        )

        def worn(uid: str, stat: GearStat) -> GearSet:
            if uid not in self._slots:
                return ()
            gears = effective_gears(self._problem, candidate.units[self._slots[uid]])
            return tuple(sorted(gear_key(gear) for gear in gears if gear.stat == stat))

        self._losses.learn(readings, worn)
        return readings

    def _board(
        self, candidate: Candidate, gains: Mapping[Any, float] | None = None
    ) -> tuple[Board, Mapping[Any, float]]:
        """候補の盤面に合わせた見積もり。`gains` は同じ相手の組で測った倍率。"""
        readings = self._read(candidate)
        if gains is None:
            gains = measure_gains(
                self._problem,
                self._model,
                candidate,
                readings,
                self._slots,
                self._program.adjustable,
                self._read,
            )
        met = frozenset(
            r.constraint_id for r in self._judge.results(candidate) if r.status == "SATISFIED"
        )
        gears = [effective_gears(self._problem, unit) for unit in candidate.units]
        board = anchored_board(self._model, self._slots, readings, gears, gains, met, self._losses)
        return board, gains

    def _explore(self, candidate: Candidate) -> None:
        """候補の盤面と、そこから開始時の効果の相手を替えて届く盤面をすべて加える。"""
        waiting = [candidate]
        while waiting:
            found = waiting.pop(0)
            key = self._read(found).opening_targets()
            if key in self._boards:
                continue
            if len(self._boards) >= _MAX_BOARDS:
                self._incomplete["OPENING_LIMIT"] = (
                    f"開始時の効果の相手の組が {_MAX_BOARDS} 通りを超えたので、残りを調べていない"
                )
                return
            board, gains = self._board(found)
            self._boards[key] = board
            self._gains[key] = gains
            for pattern, loose in patterns(self._requirements, board, self._stats):
                self._enqueue(pattern) or [self._enqueue(item) for item in loose]
            for cid, selected, rows in other_openings(board):
                waiting += self._redirected(found, cid, selected, rows)

    def _redirected(
        self, origin: Candidate, cid: ChoiceId, selected: frozenset[str], rows: Option
    ) -> list[Candidate]:
        """`origin` の盤面から、開始時の効果の相手を `selected` へ替えて届く候補。"""
        held = opening_rows(self._boards[self._read(origin).opening_targets()], without=cid)
        found = self._reach(origin, cid, selected, rows, held)
        # 相手を替えると後に発動する効果の相手も変わり得るので、ほかを固定しない形も試す。
        return found + self._reach(origin, cid, selected, rows, ()) if held else found

    def _reach(
        self,
        origin: Candidate,
        cid: ChoiceId,
        selected: frozenset[str],
        rows: Option,
        held: Option,
    ) -> list[Candidate]:
        key = self._read(origin).opening_targets()
        board, found, retries = self._boards[key], [], 0
        solution = self._program.least_edits(board, rows, held)
        if solution is None:
            return found
        while solution is not None:
            known = len(self._losses)
            candidate = self._candidate(solution)[0]
            readings = self._read(candidate)
            found.append(candidate)
            reached = readings.choices.get(cid)
            if reached is not None and frozenset(reached.selected) == selected:
                return found
            if len(self._losses) > known:
                # 同じ値かわずかな差で負けると分かっただけで、見積もりはずれていない。
                solution = self._program.least_edits(board, rows, held)
                if solution is None:
                    return found
                continue
            if readings.opening_targets() != key and not held:
                return found
            if readings.opening_targets() != key or retries == _MAX_RETRIES:
                break
            # 見積もりより値が動かなかった。その盤面の値に合わせて求め直す。
            retries += 1
            board, _ = self._board(candidate, self._gains[key])
            solution = self._program.least_edits(board, rows, held)
        names = "・".join(sorted(self._name(board.readings.unit_ids[uid]) for uid in selected))
        self._give_up(f"開始時の効果の相手を {names} に替える案")
        return found

    def _enqueue(self, pattern: Pattern) -> bool:
        solution = self._program.least_edits(pattern.board, pattern.rows, pattern.conditions)
        if solution is None:
            return False
        self._push(pattern, solution)
        return True

    def _push(
        self,
        pattern: Pattern,
        solution: Solution,
        *,
        refined: bool = False,
        retries: int = 0,
        known: int | None = None,
    ) -> None:
        # 詰める前の見込みは変更数しか決まっていない。変化の大きさは最も良い場合とみなす。
        rank = solution.rank if refined else (solution.edits, solution.drops, 0.0, float("-inf"))
        heapq.heappush(
            self._queue,
            _Queued(
                rank,
                next(self._numbers),
                pattern,
                solution,
                refined,
                retries,
                len(self._losses) if known is None else known,
            ),
        )

    def _candidate(self, solution: Solution) -> tuple[Candidate, list[SetGears]]:
        operations = [
            SetGears(index=slot, gears=tuple(self._program.apply(slot, final)))
            for slot, final in sorted(solution.counts.items())
        ]
        return apply_operations(self._problem, self._parent, list(operations)), operations

    # -- 案 ------------------------------------------------------------------

    def _search(self) -> tuple[list[_Accepted], bool, _Accepted | None]:
        """案・上限で止めたか・変更数の上限を超える最初の案。"""
        accepted: list[_Accepted] = []
        self._seen = set()
        if self._parent_met:
            self._seen.add(self._signature(self._read(self._parent)))
        try:
            self._model = measure_gears(
                self._problem, self._parent, self._stats, self._catalog, self._transport
            )
            self._program = GearProgram(
                self._problem, self._parent, self._model, self._removable, self._deadline
            )
            self._explore(self._parent)
            while self._queue:
                item = heapq.heappop(self._queue)
                over = (
                    self._settings.max_edits is not None
                    and item.solution.edits > self._settings.max_edits
                )
                if over and (accepted or self._parent_met):
                    break
                plan = self._advance(item)
                if plan is None:
                    continue
                if over:
                    return [], False, plan
                if len(accepted) == self._settings.limit:
                    return accepted, True, None
                accepted.append(plan)
        except TimeLimitError:
            self._incomplete["TIME_LIMIT"] = (
                f"時間の上限 {self._settings.time_limit:g} 秒に達したので、残りを調べていない"
            )
        return accepted, False, None

    def _advance(self, item: _Queued) -> _Accepted | None:
        """いちばん良い見込みを1段進める。プレビューで満たすことを確かめた案だけを返す。"""
        self._deadline.left()
        if item.solution.edits == 0:
            if not self._parent_met:
                # 起点は違反しているのに、見積もりでは変えなくても満たすことになっている。
                self._give_up("起点の値が見積もりと合わない")
            return None
        if not item.refined:
            pattern = item.pattern
            solution = self._program.refine(
                pattern.board, pattern.rows, pattern.conditions, item.solution
            )
            self._push(
                pattern,
                solution or item.solution,
                refined=True,
                retries=item.retries,
                known=item.known if solution is None else None,
            )
            return None
        candidate, operations = self._candidate(item.solution)
        problems = check_candidate(self._problem, EXERCISE_SEARCH, candidate)
        if problems:
            self._give_up("・".join(problems))
            return None
        readings = self._read(candidate)
        results = self._judge.results(candidate, self._name)
        self._explore(candidate)
        blocked = [result for result in results if result.blocks]
        if blocked:
            self._retry(item, candidate, readings, describe_problem(blocked[0]))
            return None
        if not self._as_expected(item.pattern, readings):
            # 案としては使えるが、この形で見込んだ行動順・相手の案はまだ見つかっていない。
            self._retry(item, candidate, readings, "見込みと違う行動順・付与先になった")
        signature = self._signature(readings)
        if signature in self._seen:
            return None
        self._seen.add(signature)
        return _Accepted(
            item.solution, candidate, readings, operations, self._margin(results, readings)
        )

    def _retry(
        self,
        item: _Queued,
        candidate: Candidate,
        readings: Readings,
        detail: str,
    ) -> None:
        """見積もりとプレビューがずれた形を、プレビューの値に合わせて求め直す。"""
        if len(self._losses) > item.known:
            # 同じ値かわずかな差で負けると、解いた後に分かった。見積もりはずれていないかもしれない。
            old = item.pattern
            solution = self._program.least_edits(old.board, old.rows, old.conditions)
            if solution is not None:
                self._push(old, solution, retries=item.retries)
            return
        key = readings.opening_targets()
        if key != item.pattern.board.readings.opening_targets():
            # 相手が変わった盤面の案は `_explore` が探し直しているが、変わらないはずの盤面にも
            # 別の案が残っているかもしれない。
            self._give_up(detail)
            return
        board, _ = self._board(candidate, self._gains[key])
        pattern = Pattern(board, item.pattern.rows, item.pattern.conditions)
        solution = self._program.least_edits(board, pattern.rows, pattern.conditions)
        if solution is None or item.retries >= _MAX_RETRIES:
            # 1度ずれた見積もりなので、解が無くても、満たす案が無い証拠にはならない。
            self._give_up(detail)
            return
        self._push(pattern, solution, retries=item.retries + 1)

    @staticmethod
    def _as_expected(pattern: Pattern, readings: Readings) -> bool:
        """案の形で見込んだ値の順と相手が、プレビューでもそのとおりか。"""
        if readings.opening_targets() != pattern.board.readings.opening_targets():
            return False
        for row in pattern.rows:
            if isinstance(row.point, str):
                values = readings.board[row.point]
            else:
                choice = readings.choices.get(row.point)
                if choice is None:
                    return False
                values = dict(zip(choice.candidates, choice.values, strict=bool(choice.values)))
            if row.upper not in values or row.lower not in values:
                return False
            if not row_holds(row, values[row.upper], values[row.lower]):
                return False
        return True

    def _give_up(self, detail: str) -> None:
        self._incomplete.setdefault(
            "ESTIMATE_MISMATCH",
            f"見積もりとプレビューが食い違い、見つけられなかった案があるかもしれない（{detail}）",
        )

    @staticmethod
    def _signature(readings: Readings) -> tuple[Any, ...]:
        """行動順と付与先の結果。同じ案は、いちばん良いものだけを出す。"""
        return (
            tuple(readings.queue),
            tuple(
                (aim, tuple(frozenset(readings.choices[c].selected) for c in choices or ()))
                for aim, choices in readings.targets.items()
            ),
        )

    def _margin(self, results: Iterable[ConstraintResult], readings: Readings) -> float | None:
        """必須の制約のうち最も小さい余裕。能力ごとに桁が違うので、値に対する百分率で比べる。"""
        scales = {
            item.id: max(readings.board[item.stat].values(), default=0.0)
            for item in self._constraints.stat_order
        }
        for aim, choices in readings.targets.items():
            values = [abs(v) for c in choices or () for v in readings.choices[c].values]
            scales[aim] = max(values, default=0.0)
        found = [
            100 * result.margin / scales[result.constraint_id]
            for result in results
            if result.required and result.margin is not None and scales.get(result.constraint_id)
        ]
        return min(found, default=None)

    # -- 満たせない理由 --------------------------------------------------------

    def _feasible(self, requirements: Sequence[Requirement]) -> bool:
        return any(
            self._program.least_edits(board, rows, opening_rows(board)) is not None
            for board in self._boards.values()
            for rows in combined_options(requirements, board)
        )

    def _reasons(self, over: _Accepted | None) -> list[dict[str, Any]]:
        if over is not None:
            edits = over.solution.edits
            return [
                _reason(
                    "MAX_EDITS",
                    [item.id for item in self._requirements],
                    f"変えるギアを{self._settings.max_edits}個までにすると無い。"
                    f"最も少ない案は{edits}個（--max-edits を増やす）",
                )
            ]
        alone = [
            reason for item in self._requirements if (reason := self._unreachable(item)) is not None
        ]
        if alone:
            return alone
        # 1つ外すと満たせるようになるまで、制約を減らす。
        conflict = list(self._requirements)
        for item in self._requirements:
            rest = [other for other in conflict if other is not item]
            if rest and not self._feasible(rest):
                conflict = rest
        ids = [item.id for item in conflict]
        return [
            _reason(
                "CONSTRAINTS_CONFLICT",
                ids,
                f"制約 {'・'.join(ids)} は、1つずつなら満たせるが同時には満たせない",
            )
        ]

    def _unreachable(self, item: Requirement) -> dict[str, Any] | None:
        """制約1つだけでも満たせないときの理由。満たせるなら `None`。"""
        if self._feasible([item]):
            return None
        fixed = self._fixed_reason(item)
        if fixed is not None:
            return _reason("NOT_STEERABLE", [item.id], f"制約 {item.id}: {fixed}")
        shortages = [
            found
            for board in self._boards.values()
            for rows in options(item, board)
            if rows
            and (found := self._program.shortage(board, rows, opening_rows(board))) is not None
        ]
        if not shortages:
            [result] = [
                r
                for r in self._judge.results(self._parent, self._name)
                if r.constraint_id == item.id
            ]
            return _reason("CONSTRAINT_UNREACHABLE", [item.id], describe_problem(result))
        amount, row = min(shortages, key=lambda found: found[0])
        return _reason(
            "CONSTRAINT_UNREACHABLE",
            [item.id],
            f"制約 {item.id}: {self._describe_shortage(amount, row)}",
            shortage=amount,
        )

    def _fixed_reason(self, item: Requirement) -> str | None:
        """ギアの値と関係なく満たせないときの説明。"""
        if isinstance(item, StatOrderConstraint):
            keys, stats = [], [item.stat]
        else:
            preview = self._judge.preview(self._parent)
            if not owner_is_present(item, preview, self._parent.memory_definition_ids):
                return None
            keys = list(
                dict.fromkeys(
                    entry.get("candidateValueKey") or entry["orderKeys"][0]
                    for entry in matching_resolutions(item, preview)
                    if entry["orderKeys"]
                )
            )
            stats = [STEERABLE_KEYS[key][0] for key in keys if key in STEERABLE_KEYS]
        unsteerable = [key for key in keys if key not in STEERABLE_KEYS]
        if unsteerable:
            return f"{', '.join(unsteerable)} で選ぶ指定の相手は、ギアでは動かせない"
        held = [STAT_LABELS[stat] for stat in stats if stat not in self._stats]
        if held:
            return f"{'・'.join(held)}のギアを動かさない指定（--stat）なので変えられない"
        return None

    def _describe_shortage(self, amount: float, row: Row) -> str:
        board = next(iter(self._boards.values()))
        unit_ids = board.readings.unit_ids
        subject = row.subject or row.upper
        rival = row.lower if subject == row.upper else row.upper
        point = row.point
        stat = board.stat_of(point) if point in board.readings.choices else point
        label = STAT_LABELS[stat] if isinstance(stat, str) else "能力値"
        number = f"{amount:.0f}" if row.floored else f"{amount:.1f}"
        own, other = self._name(unit_ids[subject]), self._name(unit_ids[rival])
        if subject == row.upper:
            return (
                f"{own} の{label}が、使えるギアで最も良くしても {number} 足りない（相手は {other}）"
            )
        return f"{own} の{label}が、最も低くしても {number} 高い（相手は {other}）"

    # -- 出力 ------------------------------------------------------------------

    def run(self, parent_reference: str, labels: Mapping[str, str]) -> dict[str, Any]:
        broken = [
            r for r in composition_results(self._problem, self._parent, self._name) if r.blocks
        ]
        parent_results = self._judge.results(self._parent, self._name)
        self._parent_met = not broken and not any(r.blocks for r in parent_results)
        self._gains: dict[Any, Mapping[Any, float]] = {}
        accepted: list[_Accepted] = []
        limit_reached, reasons = False, []
        if broken:
            reasons = [
                _reason(
                    "NOT_FIXABLE_WITH_GEARS",
                    [r.constraint_id for r in broken],
                    "ギアでは直せない違反がある（"
                    + "。".join(describe_problem(r) for r in broken)
                    + "）",
                )
            ]
        elif not self._stats:
            if not self._parent_met:
                reasons = [
                    _reason(
                        "NOT_STEERABLE",
                        [r.constraint_id],
                        f"制約 {r.constraint_id}: {self._fixed_reason(item) or r.message}",
                    )
                    for r in parent_results
                    for item in self._requirements
                    if r.blocks and item.id == r.constraint_id
                ]
        else:
            accepted, limit_reached, over = self._search()
            if not accepted and not self._parent_met and not self._incomplete:
                try:
                    reasons = self._reasons(over)
                except TimeLimitError:
                    self._incomplete["TIME_LIMIT"] = "満たせない理由を調べ切れていない"
        accepted.sort(key=lambda plan: plan.rank)
        plans = self._labelled(accepted, labels)
        note = self._judge.environment_note
        parent_readings = read_preview(
            self._judge.preview(self._parent),
            self._constraints,
            self._parent.memory_definition_ids,
            self._stats,
        )
        return {
            "parent": {
                "reference": parent_reference,
                "candidateId": self._parent.candidate_id,
                "satisfied": self._parent_met,
                **self._outcome(parent_readings),
                "constraints": self._constraint_view(self._parent),
            },
            "stats": self._stats,
            "plans": plans,
            "limitReached": limit_reached,
            "complete": not self._incomplete,
            "incompleteReasons": [
                {"kind": kind, "message": message} for kind, message in self._incomplete.items()
            ],
            "reasons": reasons,
            "notes": [] if note is None else [note],
        }

    def _constraint_view(self, candidate: Candidate) -> list[dict[str, Any]]:
        return [
            result.dump()
            for result in (
                *self._judge.results(candidate, self._name),
                *composition_results(self._problem, candidate, self._name),
            )
        ]

    def _outcome(self, readings: Readings) -> dict[str, Any]:
        def unit(uid: str) -> dict[str, Any]:
            unit_id = readings.unit_ids[uid]
            return {"unitDefinitionId": unit_id, "displayName": self._name(unit_id)}

        return {
            "actionOrder": [
                unit(uid) | {"flooredSpeed": floored_speed(speed)}
                for uid, speed in readings.queue.items()
            ],
            "targets": [
                {
                    "constraintId": aim,
                    "selected": selected,
                    "selectedDisplayNames": None
                    if selected is None
                    else [[self._name(uid) for uid in ids] for ids in selected],
                }
                for aim in readings.targets
                for selected in [readings.selected_unit_ids(aim)]
            ],
        }

    def _labelled(
        self, accepted: Sequence[_Accepted], labels: Mapping[str, str]
    ) -> list[dict[str, Any]]:
        """`<prefix>-<連番>`。前に登録した同じ候補の同じ形のラベルは使い回す。"""
        prefix = self._settings.label_prefix
        pattern = re.compile(re.escape(prefix) + r"-[1-9][0-9]*")
        reused = {cid: label for label, cid in labels.items() if pattern.fullmatch(label)}
        free = (label for n in count(1) if (label := f"{prefix}-{n}") not in labels)
        return [
            self._plan_view(plan, reused.get(plan.candidate.candidate_id) or next(free))
            for plan in accepted
        ]

    def _plan_view(self, plan: _Accepted, label: str) -> dict[str, Any]:
        unit_ids = self._parent.unit_ids()
        changes = []
        for op in plan.operations:
            removed, added = gear_difference(self._program.gears[op.index], op.gears or ())
            changes.append(
                {
                    "index": op.index,
                    "unitDefinitionId": unit_ids[op.index],
                    "displayName": self._name(unit_ids[op.index]),
                    "removed": [gear.model_dump(mode="json") for gear in removed],
                    "added": [gear.model_dump(mode="json") for gear in added],
                }
            )
        floors = Counter(map(floored_speed, plan.readings.queue.values()))
        return {
            "label": label,
            "candidateId": plan.candidate.candidate_id,
            "gearEdits": plan.solution.edits,
            "droppedGears": [
                {"unitDefinitionId": unit_ids[slot], "gear": gear.model_dump(mode="json")}
                for slot, gears in sorted(plan.solution.dropped.items())
                for gear in gears
            ],
            "statChangePercent": round(plan.solution.change, 6),
            "marginPercent": plan.margin,
            **self._outcome(plan.readings),
            "gearChanges": changes,
            "gearMoves": gear_moves_view(self._problem, plan.candidate),
            "constraints": self._constraint_view(plan.candidate),
            "notes": [
                f"切り捨て後の速度が同じ {speed} の味方がいて、実機とは順が割れるおそれがある"
                for speed, number in floors.items()
                if number > 1
            ],
            "operations": [op.model_dump(mode="json", by_alias=True) for op in plan.operations],
        }


def _reason(
    kind: str, constraint_ids: list[str], message: str, shortage: float | None = None
) -> dict[str, Any]:
    reason = {"kind": kind, "constraintIds": constraint_ids, "message": message}
    return reason if shortage is None else reason | {"shortage": shortage}
