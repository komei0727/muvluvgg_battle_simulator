"""仮想アカウント（所持と育成）を作る設定。

課金の度合い（`profiles`）とギアの方針（`gearPolicies`）は、名前を付けた数値の集まりで、設定の
中に書く。どの数値も目安なので、コードに決め打ちの層を持たない。
"""

from __future__ import annotations

from collections import Counter
from datetime import date
from pathlib import Path
from typing import Annotated, Literal, get_args

from pydantic import Field, StrictInt, ValidationError, field_validator, model_validator

from mlgg_lab_common.evaluation.models import ExecutionSettings
from mlgg_lab_common.inputs.yaml_io import load_yaml_mapping
from mlgg_lab_common.models import AcademyLevels, ConfigError, Spec
from mlgg_lab_common.models.formation import (
    ATTRIBUTES,
    MAX_GEARS,
    MAX_GEARS_PER_STAT,
    UNIT_TYPES,
    GearGrade,
    GearStat,
    GearTier,
)

from .prediction_config import Name

Role = Literal["PHYSICAL_ATTACKER", "EN_ATTACKER", "TANK", "SUPPORT", "CONTROL"]
ROLES: tuple[str, ...] = get_args(Role)
MAX_RANK = 5

_Rate = Annotated[float, Field(ge=0, le=1)]
_Rank = Annotated[float, Field(ge=0, le=MAX_RANK)]
_Slots = Annotated[StrictInt, Field(ge=0, le=MAX_GEARS)]


class Rates(Spec):
    """持っている割合。実装日が最も早いもの（`early`）から基準日のもの（`late`）まで均等に変わる。"""

    early: _Rate
    late: _Rate
    # `favorites` にあるものの割合。実装日によらない。省くと、ほかと区別しない。
    favorite: _Rate | None = None


class Ranks(Spec):
    """ランク（0〜5 = LR〜LR+5）の平均。書き方は `Rates` と同じ。"""

    early: _Rank
    late: _Rank
    favorite: _Rank | None = None


class UnitKind(Spec):
    own: Rates
    rank: Ranks


class UnitKinds(Spec):
    """入手区分ごとのユニット。恒常のコミカル・クレバーは、出現率がとても低いので `limited`。"""

    standard: UnitKind
    limited: UnitKind
    distributed: UnitKind


class MemoryKinds(Spec):
    """入手区分ごとのメモリー。`standard` と `limited` は無償のもの。

    親愛度が条件のものは、条件を満たせるユニットを持つときだけ、この割合で持つ。
    """

    standard: Rates
    limited: Rates
    paid: Rates


class GearQuality(Spec):
    tier: GearTier
    grade: GearGrade
    weight: float = Field(gt=0, allow_inf_nan=False)


class GearStock(Spec):
    """ギアをどれだけ育てているか。どの能力を付けるかは `gearPolicies` が決める。"""

    # 優先して育てたユニットの数と、その1体に付けるギアの数。
    trained: StrictInt = Field(ge=0)
    slots: _Slots = MAX_GEARS
    # ほかのユニットに付けるギアの数。
    other_slots: _Slots = Field(alias="otherSlots")
    # 1個ずつ、この重みで段階と等級を選ぶ。
    quality: list[GearQuality] = Field(min_length=1)


class Profile(Spec):
    """課金の度合いと、始めた時期。"""

    units: UnitKinds
    # ランクは、平均からこの幅まで上下にばらつく。
    rank_spread: float = Field(default=1, alias="rankSpread", ge=0, le=MAX_RANK)
    memories: MemoryKinds
    gears: GearStock


class RolePlan(Spec):
    # 優先して育てるユニットを、役割の間で分ける比。
    share: float = Field(ge=0, allow_inf_nan=False)
    # 能力ごとの個数。枠が足りないときは、書いた順に付ける。
    gears: dict[GearStat, Annotated[StrictInt, Field(ge=1, le=MAX_GEARS_PER_STAT)]]

    @field_validator("gears")
    @classmethod
    def check_slots(cls, gears: dict[GearStat, int]) -> dict[GearStat, int]:
        if (count := sum(gears.values())) > MAX_GEARS:
            raise ValueError(f"ギアは1体に {MAX_GEARS} 個まで（{count} 個）")
        return gears


GearPolicy = dict[Role, RolePlan]


class Favorites(Spec):
    """効果が高く、狙って手に入れるユニットとメモリー。"""

    units: list[str] = Field(default_factory=list)
    memories: list[str] = Field(default_factory=list)


class AccountSpec(Spec):
    id: Name
    profile: str
    gear_policy: str = Field(alias="gearPolicy")
    # 種が同じアカウントは、ほかの設定が同じところでは同じ結果になる。
    seed: str = Field(min_length=1)
    # 省くと、全体の値。
    level_link: StrictInt | None = Field(default=None, alias="levelLink", ge=1)
    academy_levels: AcademyLevels | None = Field(default=None, alias="academyLevels")


class AccountsOutput(Spec):
    accounts_dir: str = Field(default="../../data/accounts", alias="accountsDir", min_length=1)


class AccountsConfig(Spec):
    # この日までに実装されたものだけを持つ。省くと、Catalogで最も新しい実装日。
    as_of: date | None = Field(default=None, alias="asOf")
    favorites: Favorites = Field(default_factory=Favorites)
    profiles: dict[str, Profile] = Field(min_length=1)
    gear_policies: dict[str, GearPolicy] = Field(alias="gearPolicies", min_length=1)
    # 課金の度合いとは別に決める。レベルリンクのレベルは全ユニットにかかる。
    level_link: StrictInt = Field(alias="levelLink", ge=1)
    academy_levels: AcademyLevels = Field(default_factory=AcademyLevels, alias="academyLevels")
    accounts: list[AccountSpec] = Field(min_length=1)
    api: ExecutionSettings = Field(default_factory=ExecutionSettings)
    output: AccountsOutput = Field(default_factory=AccountsOutput)

    @field_validator("gear_policies")
    @classmethod
    def check_policies(cls, policies: dict[str, GearPolicy]) -> dict[str, GearPolicy]:
        for name, policy in policies.items():
            if missing := [role for role in ROLES if role not in policy]:
                raise ValueError(f"{name}: 役割が足りない: {', '.join(missing)}")
            if not any(plan.share for plan in policy.values()):
                raise ValueError(f"{name}: share が全部0")
        return policies

    @model_validator(mode="after")
    def check_references(self) -> AccountsConfig:
        counts = Counter(account.id for account in self.accounts)
        if repeated := [found for found, count in counts.items() if count > 1]:
            raise ValueError(f"accounts: id が重複している: {', '.join(repeated)}")
        for account in self.accounts:
            if account.profile not in self.profiles:
                raise ValueError(f"{account.id}: profiles に無い: {account.profile}")
            if account.gear_policy not in self.gear_policies:
                raise ValueError(f"{account.id}: gearPolicies に無い: {account.gear_policy}")
            _check_academy(account.academy_levels, account.id)
        _check_academy(self.academy_levels, "academyLevels")
        return self


def _check_academy(levels: AcademyLevels | None, where: str) -> None:
    if levels is None:
        return
    unknown = {*levels.unit_types} - {*UNIT_TYPES} | {*levels.attributes} - {*ATTRIBUTES}
    if unknown:
        raise ValueError(f"{where}: 学園レベルに未知のキーがある: {', '.join(sorted(unknown))}")


def load_accounts_config(path: Path) -> AccountsConfig:
    try:
        return AccountsConfig.model_validate(load_yaml_mapping(path))
    except ValidationError as error:
        raise ConfigError(f"{path}: {error}") from error
