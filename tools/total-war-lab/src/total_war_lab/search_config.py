"""総力戦の探索設定を読み、探索問題を確定する。

起点・範囲・育成条件の設定は、編成を並べる形式に共通
（`mlgg_lab_common.interactive.combined_settings`）。ここは相手と勝率の目的だけを持つ。

相手は `opponents` に編成ライブラリの参照で書くか、`opponentsFile` で予測の結果を読む。
両方を書いてもよい。

`opponents` の相手の育成は、相手ごとに決める。手持ちデータを書かなければ、レベル200と編成に
書いたギアだけで評価することになるので、注意を残す。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from pydantic import Field, model_validator

from mlgg_lab_common.inputs.catalog import Catalog
from mlgg_lab_common.inputs.resolution import apply_player_data_at, load_player_data_input
from mlgg_lab_common.inputs.sources import load_formation_entry
from mlgg_lab_common.inputs.yaml_io import load_yaml_mapping
from mlgg_lab_common.interactive.combined_settings import (
    WRITTEN_GEARS_SETTING,
    CombinedSettings,
    CombinedStart,
    LibraryReference,
    plan_combined_settings,
    saved_starts,
)
from mlgg_lab_common.interactive.settings import SearchInputs, config_path, validate_config
from mlgg_lab_common.models import (
    AcademyLevels,
    ConfigError,
    FormationSpec,
    InputProvenance,
    InputSource,
    Spec,
)
from mlgg_lab_common.search.constraints import problem_problems
from mlgg_lab_common.search.problem import (
    AppearanceLimits,
    MethodBinding,
    SearchProblem,
    SearchProblemError,
)

from .inputs import MAX_FORMATIONS
from .opponents_file import load_opponents_file
from .search_objective import WinRateSettings
from .search_space import FORMAT, TOTAL_WAR_SEARCH, FixedOpponent, fixed_conditions, matchups_of

# 設定に書けない項目と、その理由。
_UNSUPPORTED = {
    "enemy": "相手は opponents に書く",
    "gear": "ギアは手持ちデータ（起点の編成に書いてあればそのギア）のまま固定する",
    "constraints": "使ってよいユニット・メモリーと固定指定は space・formationSpaces に、"
    "登場回数の上限は appearances に書く",
}


class TotalWarInputs(SearchInputs):
    # 自分の学園レベル。手持ちデータの学園レベルより優先する。
    academy_levels: AcademyLevels | None = Field(default=None, alias="academyLevels")


class Opponent(Spec):
    id: str = Field(min_length=1)
    # 当たりやすさ。成績はこの重みで平均する。
    weight: float = Field(default=1, gt=0, allow_inf_nan=False)
    # 出撃順。
    formations: list[LibraryReference] = Field(min_length=1, max_length=MAX_FORMATIONS)
    # この相手の全編成に当てる手持ちデータと学園レベル。学園レベルは手持ちデータより優先する。
    player_data: str | None = Field(default=None, alias="playerData", min_length=1)
    academy_levels: AcademyLevels | None = Field(default=None, alias="academyLevels")


class TotalWarSearchConfig(CombinedSettings):
    opponents: list[Opponent] = Field(default_factory=list)
    # `opponent predict` が書いた、育成まで入った相手の一覧。
    opponents_file: str | None = Field(default=None, alias="opponentsFile", min_length=1)
    inputs: TotalWarInputs = Field(default_factory=TotalWarInputs)
    objective: WinRateSettings = Field(default_factory=WinRateSettings)

    @model_validator(mode="before")
    @classmethod
    def check_unsupported(cls, value: Any) -> Any:
        found = [key for key in _UNSUPPORTED if isinstance(value, dict) and key in value]
        if found:
            raise ValueError(
                "総力戦の探索では書けない: "
                + " / ".join(f"{key}（{_UNSUPPORTED[key]}）" for key in found)
            )
        return value

    @model_validator(mode="after")
    def check_opponents(self) -> TotalWarSearchConfig:
        if not self.opponents and self.opponents_file is None:
            raise ValueError("相手が無い。opponents か opponentsFile のどちらかは書く")
        repeated = _repeated_ids(self.opponents)
        if repeated:
            raise ValueError(f"opponents: 相手の id が重複している: {repeated}")
        return self


def _repeated_ids(opponents: Sequence[Opponent | FixedOpponent]) -> str:
    counts = Counter(opponent.id for opponent in opponents)
    return ", ".join(found for found, count in counts.items() if count > 1)


@dataclass(frozen=True)
class OwnSide:
    """設定に書いた自分の所持・育成・起点の代わりに使うもの。"""

    name: str
    unit_pool: list[str]
    memory_pool: list[str]
    player_data: Path
    # 出撃順。ギアなどの育成は書かない（`player_data` が決める）。
    start: list[FormationSpec]


# `OwnSide` から作った起点の名前（起点の候補のラベルになる）。
OWN_START = "account"


@dataclass(frozen=True)
class TotalWarSearchPlan:
    problem: SearchProblem
    searches_dir: Path


def load_search_config(path: Path) -> TotalWarSearchConfig:
    return validate_config(TotalWarSearchConfig, load_yaml_mapping(path), path)


def plan_search_config(
    path: Path, *, method: MethodBinding, catalog: Catalog, own_side: OwnSide | None = None
) -> TotalWarSearchPlan:
    """設定から探索問題を確定する。探索DBの作成や試行の送信は行わない。

    `own_side` を渡すと、設定に書いた自分の所持・育成・起点を使わない。
    """
    path = path.resolve()
    config = load_search_config(path)
    if own_side is not None:
        config = _replace_own_side(path, config, own_side)
    own = plan_combined_settings(
        path,
        config,
        applies_to="自分の編成",
        academy_levels=config.inputs.academy_levels,
        starts=None if own_side is None else [own_side.start],
    )
    library = config_path(path.parent, config.inputs.formations_dir)
    opponents, sources, warnings = load_opponents(path, config.opponents, library)
    if config.opponents_file is not None:
        file = config_path(path.parent, config.opponents_file)
        document = load_opponents_file(file)
        opponents.extend(document.opponents)
        warnings.extend(document.warnings)
        sources.append(InputSource(role="OPPONENTS_FILE", path=str(file)))
        if repeated := _repeated_ids(opponents):
            raise ConfigError(f"{file}: 相手の id が opponents と重複している: {repeated}")
    settings = config.model_dump(
        mode="json", by_alias=True, include={"moves", "objective", "trials"}
    )
    problem = SearchProblem(
        format=FORMAT,
        fixed=fixed_conditions(opponents),
        matchups=matchups_of(opponents),
        training=own.training,
        space=own.space,
        formationSpaces=own.spaces,
        appearances=config.appearances,
        starts=own.candidates(),
        execution=config.execution.model_copy(
            update={"api": config.execution.api.pinned_to(catalog)}
        ),
        method=method.model_copy(
            update={
                "settings": method.settings
                | settings
                | saved_starts(config)
                | {WRITTEN_GEARS_SETTING: own.written_gear_units}
            }
        ),
        provenance=InputProvenance(
            sources=[*own.sources, *sources],
            catalogRevision=catalog.catalog_revision,
            warnings=[*own.warnings, *warnings],
        ),
    )
    problems = problem_problems(problem, TOTAL_WAR_SEARCH) or TOTAL_WAR_SEARCH.catalog_problems(
        problem, catalog
    )
    if problems:
        raise SearchProblemError(problems)
    return TotalWarSearchPlan(problem, config_path(path.parent, config.output.searches_dir))


def _owned_limits(limits: AppearanceLimits | None, own: OwnSide) -> AppearanceLimits | None:
    """持っているユニットの上限だけ。持っていないユニットは、そもそも候補に入らない。"""
    if limits is None:
        return None
    units = {uid: limit for uid, limit in limits.units.items() if uid in own.unit_pool}
    if not units and limits.default is None:
        return None
    return limits.model_copy(update={"units": units})


def _replace_own_side(
    path: Path, config: TotalWarSearchConfig, own: OwnSide
) -> TotalWarSearchConfig:
    if config.formation_spaces:
        raise ConfigError(
            f"{path}: {own.name} を使う探索には formationSpaces を書けない。"
            "所持に無いユニットを使えたり、起点に無いものを固定したりするため"
        )
    names = [
        LibraryReference(library=f"{OWN_START}-{number}")
        for number, _ in enumerate(own.start, start=1)
    ]
    return config.model_copy(
        update={
            "starts": [CombinedStart(id=OWN_START, formations=names)],
            "space": config.space.model_copy(
                update={"unit_pool": own.unit_pool, "memory_pool": own.memory_pool}
            ),
            "inputs": config.inputs.model_copy(
                update={"player_data": str(own.player_data), "academy_levels": None}
            ),
            "training_overrides": {},
            "appearances": _owned_limits(config.appearances, own),
            # 1つも持っていなければ、入れ替えようがない。
            "moves": config.moves.model_copy(
                update={"replace_memories": config.moves.replace_memories and bool(own.memory_pool)}
            ),
        }
    )


def load_opponents(
    path: Path, written: Sequence[Opponent], library: Path
) -> tuple[list[FixedOpponent], list[InputSource], list[str]]:
    """設定 `path` に書いた相手の編成へ育成を当てる。`library` は編成ライブラリの場所。"""
    opponents, sources, warnings = [], [], []
    for opponent in written:
        name = f"相手 {opponent.id}"
        stored = None
        if opponent.player_data is not None:
            stored = load_player_data_input(config_path(path.parent, opponent.player_data))
            sources.append(stored.source.model_copy(update={"applies_to": name}))
        formations = []
        for number, reference in enumerate(opponent.formations, start=1):
            where = f"{name} の編成{number}"
            loaded = load_formation_entry(
                {"library": reference.library}, f"{path}: {where}", formations_dir=library
            )
            assert loaded.source is not None
            sources.append(loaded.source.model_copy(update={"applies_to": where}))
            formation = loaded.formation.model_copy(
                update={"academy_levels": opponent.academy_levels}
            )
            if stored is not None:
                formation, found = apply_player_data_at(formation, stored.data, where)
                warnings.extend(found)
            formations.append(formation)
        if stored is None:
            formations, trained_as = _train_without_player_data(formations)
            warnings.append(f"{name}: 手持ちデータの指定が無いので、{trained_as}評価する")
        opponents.append(
            FixedOpponent(id=opponent.id, weight=opponent.weight, formations=formations)
        )
    return opponents, sources, warnings


def _train_without_player_data(
    formations: list[FormationSpec],
) -> tuple[list[FormationSpec], str]:
    """手持ちデータの無い相手の編成と、何で評価するかの説明。

    ギアの強化計算には学園レベルが要るので、書いていなければ全系統1を補う。強化計算はギアの無い
    ユニットの能力も変えるため、1つの編成にでもギアがあれば、その相手の全編成に掛ける。
    """
    if any(formation.academy_levels is not None for formation in formations):
        return formations, "レベル200・編成に書いたギアだけで"
    if any(unit.gears for formation in formations for unit in formation.units):
        levels = AcademyLevels()
        return (
            [f.model_copy(update={"academy_levels": levels}) for f in formations],
            "レベル200・編成に書いたギアだけで（学園レベルは全系統1）",
        )
    # 空のギアは「ギアなし」で、書かないのと同じ。強化計算なしの編成には指定そのものを書けない。
    bare = [
        f.model_copy(update={"units": [u.model_copy(update={"gears": None}) for u in f.units]})
        for f in formations
    ]
    return bare, "レベル200・ギアなしで、強化計算をせずに"
