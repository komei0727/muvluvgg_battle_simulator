"""ギアを変えたときの、開始時点の能力値の見積もり。

ギアの効果の表や能力値の式は持たず、APIの答えを2点で測って直線で結ぶ。

- `GearModel`: 開始時の効果が乗る前の値。ギアの効果は同じ能力の中で足し算なので、ギアなしと
  1個付けた場合の2点から、効果量1ポイントあたりの増え方が決まる。
- `Board`: 開始時の効果（メモリー・PS）が乗った後の値と、対象を選んだ時点の値。乗る前の値に
  対する倍率と加算分を、ギアを1個ずつ変えた2つの盤面から求める。開始時の効果の相手が変われば
  乗り方も変わるので、相手の組（`Readings.openings`）ごとに測る。

見積もりは案を絞るためだけに使う。案の採否は必ず開始時点プレビューで決める。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from itertools import combinations
from typing import Any, NamedTuple

from mlgg_lab_common.api.client import EvaluationTransport
from mlgg_lab_common.api.preview import request_exercise_start_stats
from mlgg_lab_common.inputs.catalog import Catalog
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.models.formation import MAX_GEARS, Gear, GearStat
from mlgg_lab_common.search.candidate import Candidate, effective_gears
from mlgg_lab_common.search.gear_ledger import GearKey, gear_key
from mlgg_lab_common.search.operations import set_gears
from mlgg_lab_common.search.problem import SearchProblem

from .search_constraint_models import StatConstraints, TargetingConstraint
from .search_constraints import (
    Preview,
    matching_resolutions,
    owner_is_present,
    stat_value,
)
from .search_preview import preview_request

# 並び順のキーと、ギアで動かす能力・値が大きいほど選ばれるか。開始時点の現在HPは最大HPで決まる。
STEERABLE_KEYS: Mapping[str, tuple[GearStat, bool]] = {
    "HIGHEST_ATTACK": ("ATTACK", True),
    "LOWEST_ATTACK": ("ATTACK", False),
    "HIGHEST_DEFENSE": ("DEFENSE", True),
    "LOWEST_DEFENSE": ("DEFENSE", False),
    "HIGHEST_CRITICAL_RATE": ("CRITICAL_RATE", True),
    "LOWEST_CRITICAL_RATE": ("CRITICAL_RATE", False),
    "HIGHEST_MAX_HP": ("MAXIMUM_HP", True),
    "LOWEST_MAX_HP": ("MAXIMUM_HP", False),
    "HIGHEST_CURRENT_HP": ("MAXIMUM_HP", True),
    "LOWEST_CURRENT_HP": ("MAXIMUM_HP", False),
    "FASTEST": ("ACTION_SPEED", True),
    "SLOWEST": ("ACTION_SPEED", False),
}
# 使用者自身を、値によらず最後に回すキー。ほかの先行キーは誰が先かを値から読めない。
SELF_LAST = "SELF_LOWEST_PRIORITY"

# 対象選択1回の識別（持ち主・スキル・効果列・指定・発動の何回目か）。能力値の盤面は能力名で指す。
ChoiceId = tuple[Any, ...]
Point = ChoiceId | GearStat
Tie = tuple[ChoiceId, str, str]
GearSet = tuple[GearKey, ...]
# ソルバーが同じ値とみなして通し得る差（値に対する比）。整数の変数の許容誤差1e-6から来る。
_CLOSE = 1e-7


def is_close(first: float, second: float, width: float = _CLOSE) -> bool:
    return abs(first - second) <= width * max(1.0, abs(first))


class CloseLoss(NamedTuple):
    gears: tuple[GearSet, GearSet]
    values: tuple[float, float]


class Losses:
    """プレビューで分かった、見積もりだけでは決まらない勝ち負け。探索の間に増える。"""

    def __init__(self) -> None:
        # 値が等しいときに1体目が負ける組。等しいときの順はギアによらない。
        self.ties: set[Tie] = set()
        # 等しいかわずかな差で負けたときのギアと値（どちらも負けた方が先）。わずかな差の負けは
        # 等しいときの順を示さないので、同じギアで同じ値になる場合だけを外す。
        self.close: dict[Tie, set[CloseLoss]] = {}

    def __len__(self) -> int:
        return len(self.ties) + sum(map(len, self.close.values()))

    def learn(self, readings: Readings, gears_of: Callable[[str, GearStat], GearSet]) -> None:
        """`gears_of` は、読んだ候補で味方が付けている、その能力のギア。"""
        for cid, choice in readings.choices.items():
            if choice.stat is None:
                continue
            rows = zip(choice.candidates, choice.values, strict=bool(choice.values))
            for (ahead, high), (behind, low) in combinations(rows, 2):
                tie = (cid, behind, ahead)
                if high == low:
                    self.ties.add(tie)
                if is_close(high, low):
                    gears = (gears_of(behind, choice.stat), gears_of(ahead, choice.stat))
                    self.close.setdefault(tie, set()).add(CloseLoss(gears, (low, high)))


class Choice(NamedTuple):
    """能力値で対象を選んだ1回。`candidates` は選ばれる順。"""

    owner: str | None
    key: str | None
    candidates: tuple[str, ...]
    values: tuple[float, ...]
    selected: tuple[str, ...]
    preceding: tuple[str, ...]

    @property
    def steerable(self) -> bool:
        """値の大小だけで（使用者自身を最後に回すのを除き）相手が決まるか。"""
        return self.key in STEERABLE_KEYS and set(self.preceding) <= {SELF_LAST}

    @property
    def stat(self) -> GearStat | None:
        return STEERABLE_KEYS[self.key][0] if self.key in STEERABLE_KEYS else None

    @property
    def highest(self) -> bool:
        return self.key in STEERABLE_KEYS and STEERABLE_KEYS[self.key][1]


@dataclass(frozen=True)
class Readings:
    """開始時点プレビュー1回分の、案の計算に使う値。"""

    unit_ids: Mapping[str, str]
    # 最初の行動キューの味方の速度（行動順）。
    queue: Mapping[str, float]
    # 能力ごとの、最初の行動の直前の味方の値（大きい順。速度は行動順）。
    board: Mapping[GearStat, Mapping[str, float]]
    choices: Mapping[ChoiceId, Choice]
    # 開始時に発動した、動かす能力で味方を選ぶ指定。
    openings: tuple[ChoiceId, ...]
    # 付与先の制約ごとの、判定に使う対象選択。`None` は開始時点で決まらない。
    targets: Mapping[str, tuple[ChoiceId, ...] | None]

    def opening_targets(self) -> tuple[tuple[ChoiceId, frozenset[str]], ...]:
        """開始時の効果の相手の組。同じなら、開始時の効果の乗り方も同じとみなす。"""
        return tuple((cid, frozenset(self.choices[cid].selected)) for cid in self.openings)

    def selected_unit_ids(self, constraint_id: str) -> list[list[str]] | None:
        choices = self.targets[constraint_id]
        if choices is None:
            return None
        return [[self.unit_ids[u] for u in self.choices[cid].selected] for cid in choices]


def _choice(entry: Mapping[str, Any], selection: Mapping[str, Any]) -> Choice:
    return Choice(
        entry.get("battleUnitId"),
        selection.get("candidateValueKey"),
        tuple(selection["candidateUnitIds"]),
        tuple(selection.get("candidateValues", ())),
        tuple(selection["selectedUnitIds"]),
        tuple(selection.get("precedingOrderKeys", ())),
    )


def _choices(entry: Mapping[str, Any]) -> dict[ChoiceId, Choice] | None:
    """制約の判定（`targeting_result`）が見る対象選択。開始時点で決まらない指定は `None`。"""
    identity = (
        entry["side"],
        entry.get("battleUnitId"),
        entry.get("memoryIndex"),
        entry.get("skillDefinitionId"),
        entry.get("sequence"),
        entry.get("triggeredEffectIndex"),
        entry["targetBindingId"],
    )
    opening = entry.get("openingSelections")
    if opening:
        return {(*identity, turn): _choice(entry, s) for turn, s in enumerate(opening)}
    return None if entry["contextDependent"] else {(*identity, None): _choice(entry, entry)}


def read_preview(
    preview: Preview,
    constraints: StatConstraints,
    memory_ids: Sequence[str],
    stats: Sequence[GearStat],
) -> Readings:
    """`stats` は動かす能力。"""
    choices: dict[ChoiceId, Choice] = {}
    openings = []
    for entry in preview["targetResolutions"]:
        found = _choices(entry) or {}
        choices |= found
        if entry.get("openingSelections"):
            openings += [
                cid
                for cid, choice in found.items()
                if choice.steerable and choice.stat in stats and len(choice.candidates) > 1
            ]
    targets: dict[str, tuple[ChoiceId, ...] | None] = {}
    for aim in constraints.targeting:
        if not owner_is_present(aim, preview, memory_ids):
            continue
        per_entry = [_choices(entry) for entry in matching_resolutions(aim, preview)]
        targets[aim.id] = (
            None if None in per_entry else tuple(cid for found in per_entry for cid in found or ())
        )
    allies = {u["battleUnitId"]: u for u in preview["units"] if u["side"] == "ALLY"}
    queue = {
        e["battleUnitId"]: e["actionSpeed"]
        for e in preview["actionQueue"]
        if e["battleUnitId"] in allies
    }
    wanted = dict.fromkeys([*stats, *(order.stat for order in constraints.stat_order)])
    board: dict[GearStat, dict[str, float]] = {}
    for stat in wanted:
        if stat == "ACTION_SPEED":
            board[stat] = queue
        else:
            row = {uid: stat_value(stat, unit) for uid, unit in allies.items()}
            board[stat] = dict(sorted(row.items(), key=lambda item: -item[1]))
    return Readings(
        {u["battleUnitId"]: u["unitDefinitionId"] for u in preview["units"]},
        queue,
        board,
        choices,
        tuple(openings),
        targets,
    )


def aim_stats(aim: TargetingConstraint, preview: Preview) -> list[GearStat]:
    """付与先を動かす能力。ギアで動かせない並び順だけなら空。"""
    keys = [
        key
        for entry in matching_resolutions(aim, preview)
        for key in entry["orderKeys"]
        if key in STEERABLE_KEYS
    ]
    return list(dict.fromkeys(STEERABLE_KEYS[key][0] for key in keys))


# -- 開始時の効果が乗る前の値 ------------------------------------------------------


@dataclass(frozen=True)
class GearModel:
    # ギアの種類ごとの効果量（Catalog の `gearEffects`）。
    points: Mapping[GearKey, float]
    # 能力ごとの、枠の並びの（ギアなしの値, 効果量1ポイントあたりの増え方）。
    lines: Mapping[GearStat, Sequence[tuple[float, float]]]

    def total_points(self, stat: GearStat, gears: Iterable[Gear]) -> float:
        return sum(self.points[gear_key(gear)] for gear in gears if gear.stat == stat)

    def start_value(self, stat: GearStat, slot: int, gears: Iterable[Gear]) -> float:
        base, slope = self.lines[stat][slot]
        return base + slope * self.total_points(stat, gears)

    def kinds(self, stat: GearStat) -> list[Gear]:
        """効果量の小さい順。"""
        keys = sorted((k for k in self.points if k[0] == stat), key=lambda k: (self.points[k], k))
        return [Gear.model_validate({"stat": s, "tier": t, "grade": g}) for s, t, g in keys]


def _with_gears(candidate: Candidate, gears: Mapping[int, Sequence[Gear]]) -> Candidate:
    for slot, items in gears.items():
        candidate = set_gears(candidate, slot, items)
    return candidate


def measure_gears(
    problem: SearchProblem,
    candidate: Candidate,
    stats: Sequence[GearStat],
    catalog: Catalog,
    transport: EvaluationTransport,
) -> GearModel:
    points = {
        (effect.stat, value.tier, value.grade): value.percentage_points
        for effect in catalog.gear_effects
        for value in effect.values
        if effect.stat in stats
    }
    model = GearModel(points, {})
    unknown = sorted(
        {
            "・".join(gear_key(gear))
            for unit in candidate.units
            for gear in effective_gears(problem, unit)
            if gear.stat in stats and gear_key(gear) not in points
        }
        | {stat for stat in stats if not model.kinds(stat)}
    )
    if unknown:
        raise ConfigError(f"Catalog の gearEffects にギアの効果量が無い: {', '.join(unknown)}")
    slots = range(len(candidate.units))
    # 能力の違うギアは互いに影響しないので、動かす能力を1回でまとめて測る。
    samples = [model.kinds(stat)[-1] for stat in stats]
    bare, geared = (
        request_exercise_start_stats(
            transport,
            preview_request(problem, _with_gears(candidate, dict.fromkeys(slots, gears))),
        )
        for gears in ([], samples)
    )
    return GearModel(
        points,
        {
            stat: [
                (
                    before := _start_stat(stat, bare[slot]),
                    (_start_stat(stat, geared[slot]) - before) / points[gear_key(sample)],
                )
                for slot in slots
            ]
            for stat, sample in zip(stats, samples, strict=True)
        },
    )


def _start_stat(stat: GearStat, unit: Mapping[str, Any]) -> float:
    if stat == "MAXIMUM_HP":
        return unit["maximumHp"]
    return stat_value(stat, unit)


# -- 開始時の効果が乗った後の値 ----------------------------------------------------


class Line(NamedTuple):
    """1体の値 = `offset` + `gain` ×（開始時の効果が乗る前の値）。"""

    offset: float
    gain: float


@dataclass(frozen=True)
class Board:
    """開始時の効果の相手の組が1つに決まった盤面での、枠ごとの値の決まり方。"""

    readings: Readings
    slots: Mapping[str, int]
    lines: Mapping[tuple[Point, str], Line]
    # 測った盤面で満たしている制約のID。
    met: frozenset[str]
    losses: Losses

    def stat_of(self, point: Point) -> GearStat | None:
        """`point` の値を決める能力。ギアで動かせない並び順の選択では `None`。"""
        return self.readings.choices[point].stat if isinstance(point, tuple) else point


def _values(readings: Readings) -> dict[tuple[Point, str], tuple[GearStat | None, float]]:
    values: dict[tuple[Point, str], tuple[GearStat | None, float]] = {
        (stat, uid): (stat, value)
        for stat, row in readings.board.items()
        for uid, value in row.items()
    }
    for cid, choice in readings.choices.items():
        for uid, value in zip(choice.candidates, choice.values, strict=bool(choice.values)):
            values[cid, uid] = (choice.stat, value)
    return values


def anchored_board(
    model: GearModel,
    slots: Mapping[str, int],
    readings: Readings,
    gears: Sequence[Sequence[Gear]],
    gains: Mapping[tuple[Point, str], float],
    met: frozenset[str],
    losses: Losses,
) -> Board:
    """読み取った盤面でちょうど合い、`gains` の倍率で変わる直線。動かない値は定数。"""
    lines = {}
    for (point, uid), (stat, value) in _values(readings).items():
        if uid not in slots or stat not in model.lines:
            lines[point, uid] = Line(value, 0.0)
            continue
        gain = gains.get((point, uid), 1.0)
        start = model.start_value(stat, slots[uid], gears[slots[uid]])
        lines[point, uid] = Line(value - gain * start, gain)
    return Board(readings, slots, lines, met, losses)


def measure_gains(
    problem: SearchProblem,
    model: GearModel,
    candidate: Candidate,
    readings: Readings,
    slots: Mapping[str, int],
    adjustable: Iterable[int],
    read: Callable[[Candidate], Readings],
) -> dict[tuple[Point, str], float]:
    """ギアを1個変えた盤面と比べて、枠ごとの倍率を求める。

    変えられる枠をまとめて変えて開始時の効果の相手が変わったら、1枠ずつ測り直す。それでも変わる枠は
    倍率1とする（案の採否はプレビューで決めるので、ずれても誤った案は出ない）。
    """
    gears = [effective_gears(problem, unit) for unit in candidate.units]
    changed = {slot: _nudged(model, gears[slot]) for slot in adjustable}

    def gains(slots_to_change: Iterable[int]) -> dict[tuple[Point, str], float] | None:
        nudged = {slot: changed[slot] for slot in slots_to_change}
        after = read(_with_gears(candidate, nudged))
        if after.opening_targets() != readings.opening_targets():
            return None
        found, moved = {}, _values(after)
        for (point, uid), (stat, value) in _values(readings).items():
            slot = slots.get(uid)
            if slot not in nudged or stat not in model.lines or (point, uid) not in moved:
                continue
            step = model.start_value(stat, slot, nudged[slot]) - model.start_value(
                stat, slot, gears[slot]
            )
            if step:
                found[point, uid] = (moved[point, uid][1] - value) / step
        return found

    together = gains(changed)
    if together is not None:
        return together
    found = {}
    for slot in changed:
        found |= gains([slot]) or {}
    return found


def _nudged(model: GearModel, gears: Sequence[Gear]) -> list[Gear]:
    """動かす能力ごとに、いちばん効果の小さいギアを1個外すか、無ければ1個足したギア。"""
    result = list(gears)
    for stat in model.lines:
        worn = [gear for gear in result if gear.stat == stat]
        if worn:
            result.remove(min(worn, key=lambda gear: model.points[gear_key(gear)]))
        else:
            result.append(model.kinds(stat)[0])
    # 枠を超えた分は、動かさない能力のギアから外す（値を測る相手の能力には影響しない）。
    fixed = [gear for gear in result if gear.stat not in model.lines]
    for gear in fixed[: max(0, len(result) - MAX_GEARS)]:
        result.remove(gear)
    return result


def gear_difference(before: Sequence[Gear], after: Sequence[Gear]) -> tuple[list[Gear], list[Gear]]:
    """外したギアと足したギア（種類の順）。"""
    kinds = {gear_key(gear): gear for gear in (*before, *after)}
    old, new = Counter(map(gear_key, before)), Counter(map(gear_key, after))
    return (
        [kinds[key] for key in sorted((old - new).elements())],
        [kinds[key] for key in sorted((new - old).elements())],
    )
