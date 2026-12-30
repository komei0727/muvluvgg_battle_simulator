"""複合戦術演習の探索設定を読み、1〜3編成の並びを起点とする探索問題を確定する。

起点・範囲・育成条件の設定は、編成を並べる形式に共通（`mlgg_lab_common.interactive.combined_settings`）。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from pydantic import Field, model_validator

from mlgg_lab_common.inputs.catalog import Catalog
from mlgg_lab_common.inputs.yaml_io import load_yaml_mapping
from mlgg_lab_common.interactive.combined_settings import (
    WRITTEN_GEARS_SETTING,
    CombinedSettings,
    plan_combined_settings,
    saved_starts,
)
from mlgg_lab_common.interactive.settings import config_path, validate_config
from mlgg_lab_common.models import FormationSpec
from mlgg_lab_common.search.constraints import problem_problems
from mlgg_lab_common.search.problem import MethodBinding, SearchProblem, SearchProblemError

from .inputs.combined import (
    CombinedExerciseMatch,
    LoadedCombinedExerciseMatch,
    resolve_combined_exercise_input,
)
from .search_config import (
    ExerciseSearchConfig,
    ExerciseSearchPlan,
    SearchObjective,
    load_exercise_search_config,
    plan_exercise_search,
)
from .search_space import COMBINED_SEARCH, combined_fixed_conditions

# 設定に書けない項目と、その理由。
_UNSUPPORTED = {
    "enemy": "敵は encounter の固定編成で決まる",
    "gear": "ギアは手持ちデータ（起点の編成に書いてあればそのギア）のまま固定する",
    "constraints": "statOrder・targeting は開始時点のプレビューが複合戦術演習に対応していない。"
    "使ってよいユニット・メモリーと固定指定は space・formationSpaces に、"
    "登場回数の上限は appearances に書く",
}


class CombinedSearchConfig(CombinedSettings):
    encounter: str = Field(min_length=1)
    objective: SearchObjective = Field(
        default_factory=lambda: SearchObjective(metric="EXPECTED_DAILY_BEST")
    )

    @model_validator(mode="before")
    @classmethod
    def check_unsupported(cls, value: Any) -> Any:
        found = [key for key in _UNSUPPORTED if isinstance(value, dict) and key in value]
        if found:
            raise ValueError(
                "複合戦術演習の探索では書けない: "
                + " / ".join(f"{key}（{_UNSUPPORTED[key]}）" for key in found)
            )
        return value


def load_search_config(path: Path) -> ExerciseSearchConfig | CombinedSearchConfig:
    """設定を読む。`encounter`（固定編成）を書いた設定が複合戦術演習である。"""
    raw = load_yaml_mapping(path)
    if "encounter" not in raw:
        return load_exercise_search_config(path)
    return validate_config(CombinedSearchConfig, raw, path)


def plan_search_config(
    path: Path, *, method: MethodBinding, catalog: Catalog
) -> ExerciseSearchPlan:
    """設定の形式に応じて探索問題を確定する。探索DBの作成や試行の送信は行わない。"""
    path = path.resolve()
    config = load_search_config(path)
    if isinstance(config, CombinedSearchConfig):
        return _plan_combined_search(path, config, method=method, catalog=catalog)
    return plan_exercise_search(path, method=method, catalog=catalog)


def _plan_combined_search(
    path: Path, config: CombinedSearchConfig, *, method: MethodBinding, catalog: Catalog
) -> ExerciseSearchPlan:
    own = plan_combined_settings(path, config, applies_to="allyFormations")
    # ここで解決するのは固定編成と由来だけ。学園レベルは `training` が持つので、学園レベルの
    # 無い編成としては受理されないギアを外して渡す。
    resolved = resolve_combined_exercise_input(
        LoadedCombinedExerciseMatch(
            match=CombinedExerciseMatch(
                encounterId=config.encounter,
                allyFormations=[_without_gears(formation) for formation in own.starts[0]],
            ),
            sources=own.sources,
        ),
        catalog=catalog,
    )
    resolved.provenance.warnings.extend(own.warnings)

    settings = config.model_dump(
        mode="json", by_alias=True, include={"moves", "objective", "trials"}
    )
    settings |= saved_starts(config)
    settings[WRITTEN_GEARS_SETTING] = own.written_gear_units
    problem = SearchProblem(
        format=COMBINED_SEARCH.format,
        fixed=combined_fixed_conditions(resolved),
        training=own.training,
        space=own.space,
        formationSpaces=own.spaces,
        appearances=config.appearances,
        starts=own.candidates(),
        execution=config.execution.model_copy(
            update={"api": config.execution.api.pinned_to(catalog)}
        ),
        method=method.model_copy(update={"settings": method.settings | settings}),
        provenance=resolved.provenance,
    )
    problems = problem_problems(problem, COMBINED_SEARCH) or COMBINED_SEARCH.catalog_problems(
        problem, catalog
    )
    if problems:
        raise SearchProblemError(problems)
    return ExerciseSearchPlan(problem, config_path(path.parent, config.output.searches_dir))


def _without_gears(formation: FormationSpec) -> FormationSpec:
    units = [unit.model_copy(update={"gears": None}) for unit in formation.units]
    return formation.model_copy(update={"units": units})
