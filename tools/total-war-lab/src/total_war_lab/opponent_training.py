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

from .records import (
    STAT_LABELS,
    MatchRecord,
    RecordedUnit,
    Sighting,
    measured,
    records_of,
    sightings,
)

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
    # `training` で、見えたときと同じ編成・同じレベルで戦ったときの能力値。
    reproduced: dict[str, float] = field(default_factory=dict)
    # 見えた値ではなく、ほかのユニットや仮定で補った能力。
    assumed: tuple[str, ...] = ()
    # 推定の代わりに使う育成を書いた場所。推定のままなら None。
    written: str | None = None


@dataclass(frozen=True)
class TrainingEstimate:
    # 全編成に掛ける学園レベル。
    academy_levels: AcademyLevels
    units: dict[str, UnitEstimate]
    # ユニットごとの、見えた値だけでは決まらなかったこと。
    warnings: dict[str, list[str]]
    # 記録した編成での測り直し。記録から推定した育成でなければ None。
    recorded: RecordedStats | None = None

    def all_warnings(self) -> list[str]:
        found = [warning for notes in self.warnings.values() for warning in notes]
        for uid, unit in self.units.items():
            found.extend(self.mismatches(uid, unit.reproduced))
        return found

    def reproduce(self, trainings: Mapping[str, UnitTraining]) -> dict[str, dict[str, float]]:
        """これらの育成での、見えたときの編成の能力値。見えた項目だけを返す。"""
        return {} if self.recorded is None else self.recorded.reproduce(trainings)

    def mismatches(
        self, uid: str, reproduced: Mapping[str, float], written: str | None = None
    ) -> list[str]:
        """見えた値と違う能力。`written` は、推定の代わりに使う育成を書いた場所。"""
        unit = self.units[uid]
        written = written or unit.written
        return [
            f"{uid}: {STAT_LABELS[stat]} {shown:,.10g}（{unit.source}）"
            + (
                f"になる育成が無く、最も近い {reproduced[stat]:,.1f} で評価する。"
                "記録の値とレベルを確かめる"
                if written is None
                else f"が、{written}では {reproduced[stat]:,.1f} になる"
            )
            for stat, shown in unit.observed.items()
            if stat in reproduced and abs(reproduced[stat] - shown) > _tolerance(stat, shown)
        ]


@dataclass
class _Solved:
    """見えた能力値から解けた分。"""

    sighting: Sighting
    fixed: dict[str, float] = field(default_factory=dict)
    gears: dict[str, tuple[Gear, ...]] = field(default_factory=dict)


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
    recorded = RecordedStats(seen, side_level, overrides, assumptions.academy_levels, transport)
    solved = _solve(recorded, table)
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
                    f"{uid} のレベルが分からない。対戦記録か、予測の設定の level・training に書く"
                )
            unit_level = override.level
        notes = warnings.setdefault(uid, [])
        units[uid] = fill.estimate(uid, solved.get(uid), unit_level, notes)
        if uid in overrides:
            units[uid] = _overridden(uid, units[uid], overrides[uid], notes)
    # 書いた育成が推定より優先するので、比べるのは上書きした後の育成。
    reproduced = recorded.reproduce({uid: unit.training for uid, unit in units.items()})
    units = {uid: replace(u, reproduced=reproduced.get(uid, {})) for uid, u in units.items()}
    return TrainingEstimate(assumptions.academy_levels, units, warnings, recorded)


class RecordedStats:
    """見えた能力値と、そのときの編成。育成を変えて、同じ編成での能力値を測る。"""

    def __init__(
        self,
        seen: Mapping[str, Sequence[Sighting]],
        side_level: int | None,
        overrides: Mapping[str, TrainingOverride],
        academy_levels: AcademyLevels,
        transport: EvaluationTransport,
    ) -> None:
        self.sightings = {
            uid: sighting
            for uid, all_of_unit in seen.items()
            if (sighting := measured(all_of_unit)) is not None
        }
        self._side_level = side_level
        self._overrides = overrides
        self._academy_levels = academy_levels
        self._transport = transport
        for uid, sighting in self.sightings.items():
            if self._conditions(sighting, sighting.unit)["level"] is None:
                raise ConfigError(
                    f"{sighting.where}: {uid} の能力値を読むには、レベルが要る。"
                    "対戦記録か、予測の設定の level・training に書く"
                )

    def _conditions(self, sighting: Sighting, unit: RecordedUnit) -> dict[str, Any]:
        """記録したときのレベルとランク。記録に無ければ、設定に書いた値だったとみなす。"""
        override = self._overrides.get(unit.unit_definition_id)
        level = sighting.side.level_of(unit)
        if level is None:
            level = override.level if override and override.level else self._side_level
        return {"level": level, "rank": override.rank if override else None}

    def shown(self, trainings: Mapping[str, Mapping[str, Any]]) -> dict[str, dict[str, float]]:
        """育成は、見えたことのあるユニットの分だけ。レベルは記録したときのもの。"""
        # 編成の補正が掛かった値なので、見えたときの編成のまま、編成ごとに測る。
        by_formation: dict[tuple[str, int], list[str]] = {}
        for uid in trainings:
            sighting = self.sightings[uid]
            by_formation.setdefault((sighting.record.id, sighting.formation_number), []).append(uid)
        return {
            uid: stats
            for members in by_formation.values()
            for uid, stats in self._formation(
                self.sightings[members[0]], {uid: trainings[uid] for uid in members}
            ).items()
        }

    def _formation(
        self, sighting: Sighting, trainings: Mapping[str, Mapping[str, Any]]
    ) -> dict[str, dict[str, float]]:
        written = sighting.formation
        formation = written.to_formation()
        units = [
            spec.model_copy(
                update=self._conditions(sighting, unit)
                | dict(trainings.get(unit.unit_definition_id, {}))
            )
            for spec, unit in zip(formation.units, written.units, strict=True)
        ]
        asked = formation.model_copy(
            update={"units": units, "academy_levels": self._academy_levels}
        )
        found = request_formation_start_stats(self._transport, asked)
        by_unit = {u.unit_definition_id: _shown(f) for u, f in zip(units, found, strict=True)}
        return {uid: by_unit[uid] for uid in trainings}

    def reproduce(self, trainings: Mapping[str, UnitTraining]) -> dict[str, dict[str, float]]:
        found = self.shown(
            {
                uid: {
                    name: value
                    for name in ("rank", "gears", "module")
                    if (value := getattr(training, name)) is not None
                }
                for uid, training in trainings.items()
                if uid in self.sightings
            }
        )
        return {
            uid: {stat: stats[stat] for stat in self.sightings[uid].observed}
            for uid, stats in found.items()
        }


def _solve(recorded: RecordedStats, table: _GearTable) -> dict[str, _Solved]:
    found = {uid: _Solved(sighting) for uid, sighting in recorded.sightings.items()}
    low, high = (
        recorded.shown({uid: _module_of(dict.fromkeys(_MODULE_FIELDS, fixed)) for uid in found})
        for fixed in _PROBES
    )
    for uid, one in found.items():
        for stat, shown in one.sighting.observed.items():
            start = low[uid][stat]
            if stat in _MODULE_FIELDS:
                slope = (high[uid][stat] - start) / (_PROBES[1] - _PROBES[0])
                one.fixed[stat] = round((shown - start) / slope, 3)
            elif stat == "actionSpeed":
                one.gears[stat] = table.closest(_GEAR_STATS[stat], (shown / start - 1) * 100)
            else:
                one.gears[stat] = table.closest(_GEAR_STATS[stat], shown - start)
    return found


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
        warnings.extend(self._notes(uid, missing))
        return UnitEstimate(
            training=UnitTraining(level=level, gears=gears, module=_module_of(fixed).get("module")),
            source=None if solved is None else solved.sighting.where,
            observed=observed,
            assumed=tuple(missing),
        )

    def _notes(self, uid: str, missing: Sequence[str]) -> list[str]:
        if not missing:
            return []
        what = "・".join(STAT_LABELS[stat] for stat in missing)
        how = (
            f"見えた{self._known}体の育成の中央値で補った"
            if any(stat in self._fixed or stat in self._gears for stat in missing)
            else "既定のモジュールと assumptions.gears で評価する"
        )
        return [f"{uid}: {what}の能力値の記録が無いので、{how}"]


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
    return replace(
        estimate,
        training=estimate.training.model_copy(update=written),
        # レベルとランクは測るときの条件にも使うので、ギアとモジュールは推定のまま残る。
        written="設定の training に書いた育成" if {"gears", "module"} & written.keys() else None,
    )
