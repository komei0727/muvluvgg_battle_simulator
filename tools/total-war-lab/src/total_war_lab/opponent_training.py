"""対戦記録で見えた能力値から、同じ能力値になる育成を作る。

学園レベル・モジュール・ギアの内訳は見えず、1通りには決まらない。対戦の評価に要るのは能力値なので、
内訳を当てにいかず、次の置き方で見えた値を再現する。

- HP・攻撃力・防御力: ギアを付けず、モジュールの固定値だけで合わせる。
  学園レベルやギアの分もここへ入る。
- 行動速度・会心率: モジュールでは動かせないので、合計が最も近くなるギアの組を選ぶ。

能力値の式はラボに持たない。モジュールの固定値を変えた2回のプレビューで固定値と能力値の直線を測って
解き、できた育成をもう一度プレビューに通して、見えた値と比べる。

見えていないユニットと、読めなかった能力値は、同じ参加者の見えたユニットの中央値で補う。推定した
ものは必ず `warnings` に残す。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from itertools import combinations_with_replacement
from statistics import median
from typing import Any

from pydantic import Field, field_validator, model_validator

from mlgg_lab_common.api.client import EvaluationTransport
from mlgg_lab_common.api.preview import request_formation_start_stats
from mlgg_lab_common.inputs.catalog import Catalog
from mlgg_lab_common.models import AcademyLevels, ConfigError, Gear, Spec
from mlgg_lab_common.models.formation import (
    MAX_GEARS,
    MAX_GEARS_PER_STAT,
    GearStat,
    ModuleOverride,
    ModuleStatOverride,
)
from mlgg_lab_common.search.problem import UnitTraining
from mlgg_lab_common.search.training import TrainingOverride

from .records import STAT_LABELS, MatchRecord, Sighting, measured, records_of, sightings

# 見える能力値と、それを動かすモジュールの項目・ギアの能力。
_MODULE_FIELDS = {"maximumHp": "hp", "attack": "attack", "defense": "defense"}
_GEAR_STATS: dict[str, GearStat] = {"actionSpeed": "ACTION_SPEED", "criticalRate": "CRITICAL_RATE"}
_BODY_GEARS: dict[str, GearStat] = {
    "maximumHp": "MAXIMUM_HP",
    "attack": "ATTACK",
    "defense": "DEFENSE",
}
_HIDDEN_STATS = ("CRITICAL_DAMAGE_BONUS", "AFFINITY_BONUS")
# 直線を測る2点の、モジュールの固定値。
_PROBES = (0.0, 10_000.0)


class Assumptions(Spec):
    """見えない育成について、利用者が置く仮定。"""

    # 能力値の記録が無い能力の育成に使う。見えた能力値の再現はこの値に依らない。省くと全系統1。
    academy_levels: AcademyLevels = Field(default_factory=AcademyLevels, alias="academyLevels")
    # どのユニットからも能力値が分からないときに付けるギア。
    gears: list[Gear] = Field(default_factory=list, max_length=MAX_GEARS)
    # 能力値に表れない会心ダメージ・属性ダメージのギア。空いた枠に、全員へ付ける。
    hidden_gears: list[Gear] = Field(default_factory=list, alias="hiddenGears")

    @field_validator("gears", "hidden_gears")
    @classmethod
    def check_gears_per_stat(cls, gears: list[Gear]) -> list[Gear]:
        for stat, count in Counter(gear.stat for gear in gears).items():
            if count > MAX_GEARS_PER_STAT:
                raise ValueError(f"同じ能力のギアは {MAX_GEARS_PER_STAT} 個まで: {stat} {count} 個")
        return gears

    @model_validator(mode="after")
    def check_kinds(self) -> Assumptions:
        if any(gear.stat not in _HIDDEN_STATS for gear in self.hidden_gears):
            raise ValueError(f"hiddenGears に書けるのは {' / '.join(_HIDDEN_STATS)} だけ")
        if any(gear.stat in _HIDDEN_STATS for gear in self.gears):
            raise ValueError(f"{' / '.join(_HIDDEN_STATS)} のギアは hiddenGears に書く")
        return self


@dataclass(frozen=True)
class UnitEstimate:
    training: UnitTraining
    # 再現した能力値の出どころ。記録に能力値が無ければ None。
    source: str | None = None
    observed: dict[str, float] = field(default_factory=dict)
    reproduced: dict[str, float] = field(default_factory=dict)
    # 見えた値ではなく、ほかのユニットや仮定で補った能力。
    assumed: tuple[str, ...] = ()


@dataclass(frozen=True)
class TrainingEstimate:
    # 全編成に掛ける学園レベル。
    academy_levels: AcademyLevels
    units: dict[str, UnitEstimate]
    # ユニットごとの、見えた値だけでは決まらなかったこと。
    warnings: dict[str, list[str]]

    def all_warnings(self) -> list[str]:
        return [warning for found in self.warnings.values() for warning in found]


@dataclass
class _Solved:
    """見えた能力値から解けた分。"""

    sighting: Sighting
    fixed: dict[str, float] = field(default_factory=dict)
    gears: dict[str, tuple[Gear, ...]] = field(default_factory=dict)
    reproduced: dict[str, float] = field(default_factory=dict)

    def training(self) -> dict[str, Any]:
        gears = [gear for chosen in self.gears.values() for gear in chosen]
        return _module_of(self.fixed) | {"gears": gears}


class _GearTable:
    """1つの能力に付けられるギアの組と、その合計（パーセントポイント）。"""

    def __init__(self, catalog: Catalog) -> None:
        self._points = {
            (effect.stat, value.tier, value.grade): value.percentage_points
            for effect in catalog.gear_effects
            for value in effect.values
        }

    def combinations(self, stat: str) -> list[tuple[Gear, ...]]:
        kinds = [
            Gear(stat=known, tier=tier, grade=grade)
            for known, tier, grade in self._points
            if known == stat
        ]
        if not kinds:
            raise ConfigError(f"Catalog に {stat} のギアの効果が無い")
        return [
            found
            for count in range(MAX_GEARS_PER_STAT + 1)
            for found in combinations_with_replacement(kinds, count)
        ]

    def total(self, gears: Sequence[Gear]) -> float:
        return sum(self._points[gear.stat, gear.tier, gear.grade] for gear in gears)

    def closest(self, stat: str, points: float) -> tuple[Gear, ...]:
        """合計が `points` に最も近い組。同じ近さなら、少ない個数で済む組。"""
        return min(
            self.combinations(stat),
            key=lambda gears: (round(abs(self.total(gears) - points), 6), len(gears)),
        )


def estimate_training(
    records: Sequence[MatchRecord],
    player: str,
    unit_ids: Sequence[str],
    catalog: Catalog,
    transport: EvaluationTransport,
    *,
    assumptions: Assumptions,
    level: int | None = None,
    overrides: Mapping[str, TrainingOverride] | None = None,
) -> TrainingEstimate:
    """`unit_ids` の育成。`level` は次の対戦で予測するレベルで、省くと最後の記録のレベル。"""
    overrides = overrides or {}
    seen = sightings(records, player)
    known = [r.side(player).level for r in records_of(records, player)]
    side_level = level or next((found for found in reversed(known) if found is not None), None)
    table = _GearTable(catalog)
    solved = _solve(seen, table, transport, assumptions.academy_levels, side_level)
    fill = _Fill(list(solved.values()), table, assumptions)

    units: dict[str, UnitEstimate] = {}
    warnings: dict[str, list[str]] = {}
    for uid in dict.fromkeys(unit_ids):
        own = seen[uid][-1].unit.level if uid in seen else None
        unit_level = side_level if own is None else own
        if unit_level is None:
            override = overrides.get(uid)
            if override is None or override.level is None:
                raise ConfigError(
                    f"{uid} のレベルが分からない。対戦記録か予測の設定の level に書く"
                )
            unit_level = override.level
        notes = warnings.setdefault(uid, [])
        units[uid] = fill.estimate(uid, solved.get(uid), unit_level, notes)
        if uid in overrides:
            units[uid] = _overridden(uid, units[uid], overrides[uid], notes)
    return TrainingEstimate(assumptions.academy_levels, units, warnings)


def _solve(
    seen: Mapping[str, Sequence[Sighting]],
    table: _GearTable,
    transport: EvaluationTransport,
    academy_levels: AcademyLevels,
    side_level: int | None,
) -> dict[str, _Solved]:
    found = {
        uid: _Solved(sighting)
        for uid, all_of_unit in seen.items()
        if (sighting := measured(all_of_unit)) is not None
    }
    # 編成の補正が掛かった値なので、見えたときの編成のまま、編成ごとに測る。
    by_formation: dict[tuple[str, int], list[_Solved]] = {}
    for one in found.values():
        sighting = one.sighting
        if sighting.level is None and side_level is None:
            raise ConfigError(
                f"{sighting.where}: {sighting.unit.unit_definition_id} の能力値を読むには、"
                "レベルが要る。対戦記録か予測の設定の level に書く"
            )
        by_formation.setdefault((sighting.record.id, sighting.formation_number), []).append(one)
    for members in by_formation.values():
        _solve_formation(
            members, _Probe(members[0].sighting, side_level, academy_levels, transport), table
        )
    return found


@dataclass(frozen=True)
class _Probe:
    """記録にある1編成を、育成を変えてプレビューする。"""

    # この編成の中の、どれか1体の登場。
    sighting: Sighting
    side_level: int | None
    academy_levels: AcademyLevels
    transport: EvaluationTransport

    def shown(self, trainings: Mapping[int, Mapping[str, Any]]) -> list[dict[str, float]]:
        """`trainings` は枠の番号ごとの育成。レベルは記録したときのもの。"""
        side, written = self.sighting.side, self.sighting.formation
        formation = written.to_formation()
        units = [
            spec.model_copy(
                update={"level": side.level_of(unit) or self.side_level} | trainings.get(index, {})
            )
            for index, (spec, unit) in enumerate(zip(formation.units, written.units, strict=True))
        ]
        asked = formation.model_copy(update={"units": units, "academy_levels": self.academy_levels})
        return [_shown(unit) for unit in request_formation_start_stats(self.transport, asked)]


def _solve_formation(members: Sequence[_Solved], probe: _Probe, table: _GearTable) -> None:
    slots = {one.sighting.unit_index: one for one in members}
    low, high = (
        probe.shown({index: _module_of(dict.fromkeys(_MODULE_FIELDS, fixed)) for index in slots})
        for fixed in _PROBES
    )
    for index, one in slots.items():
        for stat, shown in one.sighting.observed.items():
            start = low[index][stat]
            if stat in _MODULE_FIELDS:
                slope = (high[index][stat] - start) / (_PROBES[1] - _PROBES[0])
                one.fixed[stat] = round((shown - start) / slope, 3)
            elif stat == "actionSpeed":
                one.gears[stat] = table.closest(_GEAR_STATS[stat], (shown / start - 1) * 100)
            else:
                one.gears[stat] = table.closest(_GEAR_STATS[stat], shown - start)
    confirmed = probe.shown({index: one.training() for index, one in slots.items()})
    for index, one in slots.items():
        one.reproduced = {stat: confirmed[index][stat] for stat in one.sighting.observed}


def _shown(unit: Mapping[str, Any]) -> dict[str, float]:
    return {"maximumHp": unit["maximumHp"]} | {
        stat: unit["combatStats"][stat] for stat in STAT_LABELS if stat != "maximumHp"
    }


def _module_of(fixed: Mapping[str, float]) -> dict[str, Any]:
    if not fixed:
        return {}
    return {
        "module": ModuleOverride(
            **{
                _MODULE_FIELDS[stat]: ModuleStatOverride(fixed=value)
                for stat, value in fixed.items()
            }
        )
    }


class _Fill:
    """見えていない能力を、見えたユニットの中央値か、利用者の仮定で補う。"""

    def __init__(
        self, solved: Sequence[_Solved], table: _GearTable, assumptions: Assumptions
    ) -> None:
        self._assumptions = assumptions
        self._known = len(solved)
        self._fixed = {
            stat: round(median(values), 3)
            for stat in _MODULE_FIELDS
            if (values := [one.fixed[stat] for one in solved if stat in one.fixed])
        }
        self._gears = {
            stat: sorted(chosen, key=table.total)[(len(chosen) - 1) // 2]
            for stat in _GEAR_STATS
            if (chosen := [one.gears[stat] for one in solved if stat in one.gears])
        }

    def estimate(
        self, uid: str, solved: _Solved | None, level: int, warnings: list[str]
    ) -> UnitEstimate:
        fixed = self._fixed | ({} if solved is None else solved.fixed)
        chosen: dict[str, Sequence[Gear]] = self._gears | ({} if solved is None else solved.gears)
        stats = _GEAR_STATS | {k: v for k, v in _BODY_GEARS.items() if k not in fixed}
        for stat, gear_stat in stats.items():
            if stat not in chosen:
                chosen[stat] = [g for g in self._assumptions.gears if g.stat == gear_stat]
        gears = [gear for found in chosen.values() for gear in found]
        room = MAX_GEARS - len(gears)
        if len(self._assumptions.hidden_gears) > room:
            warnings.append(
                f"{uid}: ギアの枠が足りないので、hiddenGears は先頭の {max(room, 0)} 個だけ付ける"
            )
        gears = (gears + self._assumptions.hidden_gears)[:MAX_GEARS]
        observed = {} if solved is None else solved.sighting.observed
        missing = [stat for stat in STAT_LABELS if stat not in observed]
        warnings.extend(self._notes(uid, solved, missing))
        return UnitEstimate(
            training=UnitTraining(level=level, gears=gears, module=_module_of(fixed).get("module")),
            source=None if solved is None else solved.sighting.where,
            observed=observed,
            reproduced={} if solved is None else solved.reproduced,
            assumed=tuple(missing),
        )

    def _notes(self, uid: str, solved: _Solved | None, missing: Sequence[str]) -> list[str]:
        notes = []
        if missing:
            what = "・".join(STAT_LABELS[stat] for stat in missing)
            from_seen = [s for s in missing if s in self._fixed or s in self._gears]
            how = (
                f"見えた{self._known}体の育成の中央値で補った"
                if from_seen
                else "既定のモジュールと assumptions.gears で評価する"
            )
            notes.append(f"{uid}: {what}の能力値の記録が無いので、{how}")
        if solved is not None:
            notes.extend(
                f"{uid}: {STAT_LABELS[stat]} {shown:,.10g}（{solved.sighting.where}）になる育成が"
                f"無く、最も近い {solved.reproduced[stat]:,.1f} で評価する。"
                "記録の値とレベルを確かめる"
                for stat, shown in solved.sighting.observed.items()
                if abs(solved.reproduced[stat] - shown) > _tolerance(stat, shown)
            )
        return notes


def _tolerance(stat: str, shown: float) -> float:
    """画面の値の端数の処理が分からないので、最後の桁の1つ分のずれまでは同じ値とみなす。"""
    return 0.1 + 1e-6 if stat == "criticalRate" and shown % 1 else 1.0


def _overridden(
    uid: str, estimate: UnitEstimate, override: TrainingOverride, warnings: list[str]
) -> UnitEstimate:
    warnings.append(f"{uid}: {'・'.join(override.written())}は、設定の training に書いた値を使う")
    written = {
        name: value
        for name in UnitTraining.model_fields
        if (value := getattr(override, name)) is not None
    }
    return replace(estimate, training=estimate.training.model_copy(update=written))
