"""戦術演習の探索設定を読み、既存の探索基盤へ渡す入力を確定する。"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import (
    Field,
    PositiveInt,
    StrictBool,
    ValidationError,
    field_validator,
    model_validator,
)

from mlgg_lab_common.experiments.search_store import SearchStorageError, check_label
from mlgg_lab_common.inputs.catalog import Catalog
from mlgg_lab_common.inputs.resolution import load_player_data_input
from mlgg_lab_common.inputs.sources import load_formation_entry
from mlgg_lab_common.inputs.yaml_io import load_yaml_mapping
from mlgg_lab_common.models import ConfigError, FormationSpec, InputSource, Spec
from mlgg_lab_common.search.candidate import candidate_from_formation
from mlgg_lab_common.search.constraints import problem_problems
from mlgg_lab_common.search.problem import (
    AllyTraining,
    GearPolicy,
    MethodBinding,
    SearchExecution,
    SearchProblem,
    SearchProblemError,
    SearchSpace,
)
from mlgg_lab_common.search.training import (
    TrainingOverride,
    training_from_overrides,
    training_from_player_data,
)

from .inputs.exercise import EnemySpec, FormationConfig, resolve_exercise_config
from .search_constraint_judge import (
    composition_constraints,
    composition_start_warnings,
    stat_reference_problems,
)
from .search_constraint_models import SearchConstraints
from .search_space import EXERCISE_SEARCH, exercise_search_problem
from .statistics.daily_best import DEFAULT_BEST_OF

FormationId = Annotated[str, Field(min_length=1, pattern=r"^[^/\\]+$")]


class SearchInputs(Spec):
    formations_dir: str = Field(
        default="../../data/inputs/formations", alias="formationsDir", min_length=1
    )
    player_data: str | None = Field(default=None, alias="playerData", min_length=1)


class SearchMoves(Spec):
    replace_units: StrictBool = Field(default=False, alias="replaceUnits")
    move_units: StrictBool = Field(default=False, alias="moveUnits")
    replace_memories: StrictBool = Field(default=False, alias="replaceMemories")
    reorder_memories: StrictBool = Field(default=False, alias="reorderMemories")


class CombinedMoves(SearchMoves):
    """複合戦術演習で許す変更。編成間の交換と再登場は `replace_units` に含める。"""

    reorder_formations: StrictBool = Field(default=False, alias="reorderFormations")


def saved_moves(problem: SearchProblem) -> SearchMoves:
    """探索の作成時に決めた、許す変更。"""
    model = CombinedMoves if problem.is_combined else SearchMoves
    return model.model_validate(problem.method.settings["moves"])


class ConfiguredSpace(SearchSpace):
    # 入れ替えない場合は、省略したプールに起点の ID を使う。
    unit_pool: list[str] = Field(default_factory=list, alias="unitPool", min_length=1)


class SearchObjective(Spec):
    metric: Literal["MEAN_SCORE", "EXPECTED_DAILY_BEST"]
    best_of: PositiveInt = Field(default=DEFAULT_BEST_OF, alias="bestOf")


class SearchTrials(Spec):
    screening_runs: PositiveInt = Field(alias="screeningRuns")
    finalists: PositiveInt
    confirmation_runs: PositiveInt = Field(alias="confirmationRuns")
    confirmation_seed: str = Field(alias="confirmationSeed", min_length=1)


class SearchOutput(Spec):
    searches_dir: str = Field(alias="searchesDir", min_length=1)


def check_start_label(name: str, what: str) -> str:
    """起点の候補には名前をラベルとして付けるので、ラベルにできない名前は受け付けない。"""
    try:
        check_label(name)
    except SearchStorageError as error:
        raise ValueError(f"starts: {what} {name} はラベルにできない: {error}") from error
    return name


class SearchSettings(Spec):
    """戦術演習と複合戦術演習の探索設定に共通の項目。"""

    inputs: SearchInputs = Field(default_factory=SearchInputs)
    moves: SearchMoves = Field(default_factory=SearchMoves)
    # ユニット定義IDごとの育成の上書き。手持ちデータを写した後に重ね、書いた項目だけが効く。
    training_overrides: dict[str, TrainingOverride] = Field(
        default_factory=dict, alias="trainingOverrides"
    )
    execution: SearchExecution
    trials: SearchTrials
    output: SearchOutput

    @model_validator(mode="after")
    def check_confirmation_seed(self) -> SearchSettings:
        if self.trials.confirmation_seed == self.execution.battle_seed:
            raise ValueError("trials.confirmationSeed は execution.battleSeed と別の seed にする")
        return self


class ExerciseSearchConfig(SearchSettings):
    enemy: EnemySpec
    starts: list[FormationId] = Field(min_length=1)
    space: ConfiguredSpace = Field(default_factory=ConfiguredSpace)
    gear: GearPolicy = Field(default_factory=GearPolicy)
    # `space` の範囲・固定指定で書けない条件。書いたものをすべて満たすことを求める。
    constraints: SearchConstraints = Field(default_factory=SearchConstraints)
    objective: SearchObjective

    @field_validator("starts")
    @classmethod
    def check_starts_are_labels(cls, starts: list[str]) -> list[str]:
        return [check_start_label(formation_id, "編成ID") for formation_id in starts]

    @field_validator("gear", mode="before")
    @classmethod
    def check_no_inventory(cls, value: object) -> object:
        # `GearPolicy` は保存済みの探索を読むために項目を残しているので、設定だけで断る。
        if isinstance(value, dict) and "inventory" in value:
            raise ValueError(
                "gear.inventory は廃止した。ギアに在庫は無い（同じギアをいくつでも用意できる）"
                "ので、手持ちの数は判定しない。この行を消す（全体で使う数を絞るときは"
                " gear.resourceLimits を書く）"
            )
        return value

    @model_validator(mode="after")
    def check_settings(self) -> ExerciseSearchConfig:
        if self.moves.replace_units and not self.space.unit_pool:
            raise ValueError("moves.replaceUnits を有効にするには space.unitPool が要る")
        if self.moves.replace_memories and not self.space.memory_pool:
            raise ValueError("moves.replaceMemories を有効にするには space.memoryPool が要る")
        return self


@dataclass(frozen=True)
class ExerciseSearchPlan:
    problem: SearchProblem
    searches_dir: Path


def load_exercise_search_config(path: Path) -> ExerciseSearchConfig:
    return validate_config(ExerciseSearchConfig, load_yaml_mapping(path), path)


def validate_config[Config: SearchSettings](
    model: type[Config], raw: dict[str, Any], path: Path
) -> Config:
    try:
        return model.model_validate(raw)
    except ValidationError as error:
        raise ConfigError(f"{path}: {error}") from error


def load_exercise_starts(
    path: Path, config: ExerciseSearchConfig
) -> tuple[list[FormationSpec], list[InputSource]]:
    library_dir = config_path(path.parent, config.inputs.formations_dir)
    formations: list[FormationSpec] = []
    sources: list[InputSource] = []
    for index, formation_id in enumerate(config.starts):
        start = load_formation_entry(
            {"library": formation_id}, f"{path}: starts[{index}]", formations_dir=library_dir
        )
        assert start.source is not None
        formations.append(start.formation)
        sources.append(start.source)
    return formations, sources


def plan_exercise_search(
    path: Path, *, method: MethodBinding, catalog: Catalog | None = None
) -> ExerciseSearchPlan:
    """起点・探索範囲・育成を解決する。探索DBの作成や試行の送信は行わない。"""
    path = path.resolve()
    config = load_exercise_search_config(path)
    base = path.parent
    formations, sources = load_exercise_starts(path, config)

    space_values = config.space.model_dump(by_alias=True, exclude_unset=True)
    space_values.setdefault(
        "unitPool",
        list(dict.fromkeys(unit.unit_definition_id for ally in formations for unit in ally.units)),
    )
    space_values.setdefault(
        "memoryPool",
        list(dict.fromkeys(memory for ally in formations for memory in ally.memory_definition_ids)),
    )
    space = SearchSpace.model_validate(space_values)

    outside = [uid for uid in config.training_overrides if uid not in space.unit_pool]
    if outside:
        raise SearchProblemError(
            [f"trainingOverrides: {uid} が使用可能プールに無い" for uid in outside]
        )
    training = AllyTraining()
    warnings: list[str] = []
    if config.inputs.player_data is not None:
        loaded = load_player_data_input(config_path(base, config.inputs.player_data))
        training, warnings = training_from_player_data(
            space.unit_pool, loaded.data, overrides=config.training_overrides
        )
        sources.append(loaded.source.model_copy(update={"applies_to": "ally"}))
    else:
        training, warnings = training_from_overrides(config.training_overrides)
    # ここで解決するのは敵と参照だけ。起点のギアは候補が、学園レベルは `training` が持つので、
    # 学園レベルの無い編成としては受理されないギアを外して渡す。
    plain = [unit.model_copy(update={"gears": None}) for unit in formations[0].units]
    resolved = resolve_exercise_config(
        FormationConfig(ally=formations[0].model_copy(update={"units": plain}), enemy=config.enemy),
        origin=sources,
        catalog=catalog,
    )
    resolved.provenance.warnings.extend(warnings)

    settings = config.model_dump(
        mode="json", by_alias=True, include={"starts", "moves", "objective", "trials"}
    )
    settings |= overrides_setting(config)
    stat_constraints = config.constraints.stat_constraints()
    if stat_constraints:
        settings["constraints"] = stat_constraints.dump()
    execution = config.execution
    if catalog is not None:
        execution = execution.model_copy(update={"api": execution.api.pinned_to(catalog)})
    problem = exercise_search_problem(
        resolved,
        space=space,
        training=training,
        gear=config.gear,
        constraints=composition_constraints(config.constraints, space.unit_pool, catalog),
        starts=[candidate_from_formation(ally, keep_gears=True) for ally in formations],
        execution=execution,
        method=method.model_copy(update={"settings": method.settings | settings}),
    )
    problems = problem_problems(problem, EXERCISE_SEARCH)
    if catalog is not None and not problems:
        problems = EXERCISE_SEARCH.catalog_problems(problem, catalog)
    problems.extend(stat_reference_problems(problem))
    if problems:
        raise SearchProblemError(problems)
    problem.provenance.warnings.extend(composition_start_warnings(problem))
    return ExerciseSearchPlan(problem, config_path(base, config.output.searches_dir))


def overrides_setting(config: SearchSettings) -> dict[str, Any]:
    """育成のどの項目が設定の上書きかの記録（`search show` のギアの出どころに使う）。"""
    if not config.training_overrides:
        return {}
    return {
        "trainingOverrides": {
            uid: override.model_dump(mode="json", by_alias=True, exclude_none=True)
            for uid, override in config.training_overrides.items()
        }
    }


def config_path(base: Path, value: str) -> Path:
    """設定に書いたパスを、設定ファイルのあるディレクトリ基準で解決する。"""
    return (base / Path(value).expanduser()).resolve()
