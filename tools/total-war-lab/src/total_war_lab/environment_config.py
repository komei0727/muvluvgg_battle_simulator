"""編成プールの総当たりの設定。"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from pathlib import Path
from typing import Annotated

from pydantic import Field, StringConstraints, ValidationError, field_validator, model_validator

from mlgg_lab_common.evaluation.models import Budget, ExecutionSettings
from mlgg_lab_common.inputs.yaml_io import load_yaml_mapping
from mlgg_lab_common.interactive.combined_settings import LibraryReference
from mlgg_lab_common.models import AcademyLevels, ConfigError, Spec
from mlgg_lab_common.models.formation import MAX_MEMORIES

from .inputs import MAX_FORMATIONS

EnvironmentId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")]
# 3編成の並びは、同じ組み合わせにつき6通り。
ORDERS_OF_A_TEAM = 6
# 自動で作る作戦の名前で、出撃順に並べた編成の間に置く。
NEXT_FORMATION = " > "


class Conditions(Spec):
    """全編成にそろえて当てる条件。ギアは編成ライブラリに書いたものを使う。"""

    # 自分（表の行）のレベル。
    level: int = Field(ge=1)
    academy_levels: AcademyLevels = Field(default_factory=AcademyLevels, alias="academyLevels")
    # 全編成のメモリーを、これに置き換える。省くと編成に書いたまま、空ならメモリーなし。
    memory_definition_ids: list[str] | None = Field(
        default=None, alias="memoryDefinitionIds", max_length=MAX_MEMORIES
    )


class _Section(Spec):
    # 対戦1組・陣営1つあたりの試行の数。
    runs: int = Field(ge=2)
    # 相手のレベル − 自分のレベル。同格（0）は必ず評価するので、足す差だけを書く。
    level_gaps: list[int] = Field(default_factory=list, alias="levelGaps")

    @field_validator("level_gaps")
    @classmethod
    def check_gaps(cls, gaps: list[int]) -> list[int]:
        if 0 in gaps:
            raise ValueError("levelGaps の 0（同格）は必ず評価するので、書かない")
        if len(set(gaps)) < len(gaps):
            raise ValueError("levelGaps に同じ差がある")
        return gaps


class SoloSection(_Section):
    """1編成どうしの総当たり。"""

    entries: list[LibraryReference] = Field(min_length=2)

    @model_validator(mode="after")
    def check_ids(self) -> SoloSection:
        _reject_repeated("solo.entries", [entry.library for entry in self.entries])
        return self


class WrittenTeam(Spec):
    id: str = Field(min_length=1)
    # 出撃順。
    formations: list[LibraryReference] = Field(min_length=1, max_length=MAX_FORMATIONS)


class Combine(Spec):
    """1編成の結果の上位から、同じユニットを使わない3編成の並びを作る。"""

    # 1編成の順位の、上から何本を使うか。
    top: int = Field(ge=MAX_FORMATIONS)
    # 作る並びの上限。順位の合計が小さい組み合わせから、6通りの出撃順をまとめて取る。
    max_teams: int = Field(alias="maxTeams", ge=ORDERS_OF_A_TEAM)


class TeamSection(_Section):
    """編成を並べた作戦どうしの総当たり。"""

    entries: list[WrittenTeam] = Field(default_factory=list)
    combine: Combine | None = None

    @model_validator(mode="after")
    def check_entries(self) -> TeamSection:
        _reject_repeated("teams.entries", [entry.id for entry in self.entries])
        if self.combine is None and len(self.entries) < 2:
            raise ValueError("teams には、entries を2つ以上か、combine を書く")
        return self


class EnvironmentOutput(Spec):
    environments_dir: str = Field(
        default="../../data/environments", alias="environmentsDir", min_length=1
    )


class EnvironmentConfig(Spec):
    # 結果の置き場所の名前。同じ名前なら、前に評価した組を使い回す。
    id: EnvironmentId
    formations_dir: str = Field(
        default="../../data/inputs/formations", alias="formationsDir", min_length=1
    )
    conditions: Conditions
    solo: SoloSection | None = None
    teams: TeamSection | None = None
    seed: str = Field(min_length=1)
    # `environment run` 1回で送ってよい戦闘の数（再送を含む）。
    budget: Budget
    api: ExecutionSettings = Field(default_factory=ExecutionSettings)
    output: EnvironmentOutput = Field(default_factory=EnvironmentOutput)

    @model_validator(mode="after")
    def check_sections(self) -> EnvironmentConfig:
        if self.solo is None and self.teams is None:
            raise ValueError("solo か teams のどちらかは書く")
        if self.solo is None and self.teams is not None and self.teams.combine is not None:
            raise ValueError("teams.combine は1編成の結果から選ぶので、solo も書く")
        if self.solo is not None and self.teams is not None and self.teams.combine is not None:
            _reject_unclear_names([entry.library for entry in self.solo.entries])
        for name, section in (("solo", self.solo), ("teams", self.teams)):
            for gap in [] if section is None else section.level_gaps:
                if self.conditions.level + gap < 1:
                    raise ValueError(f"{name}.levelGaps の {gap} では、相手のレベルが1未満になる")
        return self


def _reject_repeated(where: str, ids: Sequence[str]) -> None:
    if repeated := [found for found, count in Counter(ids).items() if count > 1]:
        raise ValueError(f"{where}: 同じものがある: {', '.join(repeated)}")


def _reject_unclear_names(names: Sequence[str]) -> None:
    """つなげた名前から元の編成が1通りに決まるようにする。決まらないと、違う作戦が同じ名前になる。"""
    # 端が「 >」や「> 」の名前も、つなげると区切りの位置がずれて読める。
    if unclear := [name for name in names if NEXT_FORMATION in f" {name} "]:
        raise ValueError(
            f"combine に使う編成の名前に「{NEXT_FORMATION}」は使えない: {', '.join(unclear)}"
        )


def load_environment_config(path: Path) -> EnvironmentConfig:
    try:
        return EnvironmentConfig.model_validate(load_yaml_mapping(path))
    except ValidationError as error:
        raise ConfigError(f"{path}: {error}") from error
