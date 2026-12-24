"""探索設定の `constraints`: 行動順・付与先・ユニット・配置・メモリーの条件。

`units`・`placement`・`memories` は編成の形だけで判定でき、探索問題の `constraints`
（`mlgg_lab_common.search.problem.CompositionConstraints`）へ写す。`statOrder`・`targeting` は
開始時点プレビューが要るので `method.settings["constraints"]` に残し、`search_constraints` が
判定する。
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import Field, FiniteFloat, StrictBool, model_validator

from mlgg_lab_common.models import Spec
from mlgg_lab_common.models.formation import GearStat
from mlgg_lab_common.search.problem import (
    CountConstraint,
    PlacementConstraint,
    SearchProblem,
    UnitCountConstraint,
    check_unique_ids,
)

# 数値は絶対値、`5%` は比べる相手の値に対する割合。
Margin = (
    Annotated[FiniteFloat, Field(ge=0)] | Annotated[str, Field(pattern=r"^[0-9]+(\.[0-9]+)?%$")]
)
UnitId = Annotated[str, Field(min_length=1)]


def required_gap(margin: float | str, rival: float) -> float:
    if isinstance(margin, str):
        return abs(rival) * float(margin.removesuffix("%")) / 100
    return margin


class StatOrderConstraint(Spec):
    """味方の能力値の順。`sequence`・`highest`・`lowest` のどれか1つを書く。"""

    id: str = Field(min_length=1)
    stat: GearStat
    # どれか1つの並びが、値の大きい順（速度なら行動順）に間を空けずに現れること。
    sequence: list[Annotated[list[UnitId], Field(min_length=2)]] | None = Field(
        default=None, min_length=1
    )
    # 行動順の最後と最初もつながるとみなすか。`None` は既定（つながる）。
    wrap: StrictBool | None = None
    highest: UnitId | None = None
    lowest: UnitId | None = None
    # 比べる相手。`None` は味方全員。
    among: list[UnitId] | None = Field(default=None, min_length=1)
    margin: Margin = 0.0

    @model_validator(mode="after")
    def _says_one_thing(self) -> StatOrderConstraint:
        forms = [v for v in (self.sequence, self.highest, self.lowest) if v is not None]
        if len(forms) != 1:
            raise ValueError(f"制約 {self.id}: sequence・highest・lowest のどれか1つを書く")
        if self.sequence is not None and (self.among is not None or self.margin != 0):
            raise ValueError(f"制約 {self.id}: among・margin は highest・lowest と一緒に書く")
        if self.wrap is not None and (self.sequence is None or self.stat != "ACTION_SPEED"):
            raise ValueError(f"制約 {self.id}: wrap は ACTION_SPEED の sequence だけに書ける")
        return self

    @property
    def wraps(self) -> bool:
        return self.stat == "ACTION_SPEED" and self.wrap is not False

    def unit_ids(self) -> list[str]:
        """制約に出てくるユニット（重複なし）。"""
        runs = [uid for run in self.sequence or [] for uid in run]
        ends = [uid for uid in (self.highest, self.lowest) if uid is not None]
        return list(dict.fromkeys([*runs, *ends, *(self.among or [])]))


class TargetingConstraint(Spec):
    """能力値で対象を選ぶ指定が、開始時点で誰を選ぶか。"""

    id: str = Field(min_length=1)
    # ユニットかメモリーのID。
    owner: str = Field(min_length=1)
    # メモリーでは省く。
    skill: str | None = Field(default=None, min_length=1)
    # 能力値で選ぶ指定が1つだけなら省ける。
    binding: str | None = Field(default=None, min_length=1)
    to: list[UnitId] = Field(min_length=1)
    side: Literal["ALLY", "ENEMY"] = "ALLY"
    margin: Margin = 0.0
    required: StrictBool = True


class ConfiguredUnitCount(UnitCountConstraint):
    any_of: list[str] = Field(default_factory=list, alias="anyOf", min_length=1)

    @model_validator(mode="after")
    def _names_units_or_a_role(self) -> ConfiguredUnitCount:
        if bool(self.any_of) == (self.role is not None):
            raise ValueError(f"制約 {self.id}: anyOf か role のどちらか一方を書く")
        return self


class StatConstraints(Spec):
    """開始時点プレビューで判定する制約。`method.settings` に残す形。"""

    stat_order: list[StatOrderConstraint] = Field(default_factory=list, alias="statOrder")
    targeting: list[TargetingConstraint] = Field(default_factory=list)

    def __bool__(self) -> bool:
        return bool(self.stat_order or self.targeting)

    def dump(self) -> dict[str, Any]:
        return self.model_dump(mode="json", by_alias=True, exclude_none=True)


class SearchConstraints(StatConstraints):
    units: list[ConfiguredUnitCount] = Field(default_factory=list)
    placement: list[PlacementConstraint] = Field(default_factory=list)
    memories: list[CountConstraint] = Field(default_factory=list)

    @model_validator(mode="after")
    def _ids_are_unique(self) -> SearchConstraints:
        check_unique_ids(
            item.id
            for item in (
                *self.stat_order,
                *self.targeting,
                *self.units,
                *self.placement,
                *self.memories,
            )
        )
        return self

    def stat_constraints(self) -> StatConstraints:
        return StatConstraints(statOrder=self.stat_order, targeting=self.targeting)


def saved_stat_constraints(problem: SearchProblem) -> StatConstraints:
    """探索に記録した、プレビューで判定する制約（無い探索では空）。"""
    return StatConstraints.model_validate(problem.method.settings.get("constraints", {}))
