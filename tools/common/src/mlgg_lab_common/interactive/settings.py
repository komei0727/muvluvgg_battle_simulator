"""形式に依らない探索設定の項目と、その読み方。"""

from __future__ import annotations

from pathlib import Path
from typing import Annotated, Any

from pydantic import Field, PositiveInt, StrictBool, ValidationError, model_validator

from ..experiments.search_store import SearchStorageError, check_label
from ..models import ConfigError, Spec
from ..search.problem import SearchExecution, SearchProblem, SearchSpace
from ..search.training import TrainingOverride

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
    """どの形式の探索設定にも共通の項目。"""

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


def validate_config[Config: SearchSettings](
    model: type[Config], raw: dict[str, Any], path: Path
) -> Config:
    try:
        return model.model_validate(raw)
    except ValidationError as error:
        raise ConfigError(f"{path}: {error}") from error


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
