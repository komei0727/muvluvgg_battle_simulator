"""戦術演習・複合戦術演習の探索空間: 固定した相手に対する味方編成の探索。

共通基盤（`mlgg_lab_common.search`）の形式別アダプターを実装する。ここが持つのは
演習に固有の部分だけである。

戦術演習（`ExerciseSearchAdapter`）:

- 固定条件 `fixed` = `{enemy}`（敵ちょうど1体・メモリーなし・強化なし、R-TEX-01 #3）。
  規定ターン数は5で固定（R-TEX-01 #4）なので持たない。
- 候補（味方）+ 固定条件 → `ResolvedExerciseInput`（評価計画へそのまま渡せる）
- Catalog との事前検証: 味方の使用可能プールは `PLAYABLE`、敵は `EXERCISE_ENEMY`（R-TEX-11 #1）。

複合戦術演習（`CombinedSearchAdapter`）:

- 固定条件 `fixed` = `{encounterId, encounterUnits}`。応答の枠の照合に固定編成の中身が要るので、
  作成時の Catalog から写して持つ（評価のたびに Catalog を読み直さない）。
- 候補は出撃順の編成列。同じユニットの育成とギアが編成ごとに食い違わないことは、育成条件を
  ユニットごとに1つだけ持つことで保つ。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from pydantic import Field, ValidationError

from mlgg_lab_common.inputs.catalog import (
    EXERCISE_ENEMY,
    PLAYABLE,
    Catalog,
    memory_errors,
    unit_errors,
)
from mlgg_lab_common.interactive.rounds import FormationChanges
from mlgg_lab_common.interactive.settings import CombinedMoves, SearchMoves
from mlgg_lab_common.models import ConfigError, FormationSpec, Spec, revalidated
from mlgg_lab_common.search.candidate import Candidate, candidate_from_formation
from mlgg_lab_common.search.problem import (
    AllyTraining,
    CompositionConstraints,
    GearPolicy,
    MethodBinding,
    SearchExecution,
    SearchProblem,
    SearchSpace,
)

from .inputs.combined import (
    COMBINED_POOL_RULE,
    CombinedExerciseMatch,
    EncounterUnit,
    ResolvedCombinedExerciseInput,
)
from .inputs.exercise import (
    EXERCISE_POOL_RULE,
    EnemySpec,
    FormationConfig,
    ResolvedExerciseInput,
)

FORMAT = "TACTICAL_EXERCISE"


class ExerciseFixedConditions(Spec):
    enemy: EnemySpec


def exercise_fixed_conditions(resolved: ResolvedExerciseInput) -> dict[str, Any]:
    """解決済みの演習入力から固定条件（演習対象）を写す。"""
    return ExerciseFixedConditions(enemy=resolved.match.enemy).model_dump(
        mode="json", by_alias=True, exclude_none=True
    )


def _fixed(fixed: Mapping[str, Any]) -> ExerciseFixedConditions:
    try:
        return ExerciseFixedConditions.model_validate(fixed)
    except ValidationError as error:
        raise ConfigError(f"戦術演習の固定条件として読めない: {error}") from error


class ExerciseSearchAdapter:
    format = FORMAT

    def fixed_problems(self, fixed: Mapping[str, Any]) -> list[str]:
        try:
            _fixed(fixed)
        except ConfigError as error:
            return [str(error)]
        return []

    def build_input(self, problem: SearchProblem, ally: FormationSpec) -> ResolvedExerciseInput:
        fixed = _fixed(problem.fixed)
        try:
            match = FormationConfig(ally=ally, enemy=fixed.enemy)
        except ValidationError as error:
            raise ConfigError(f"戦術演習の対戦入力として成立しない: {error}") from error
        return revalidated(ResolvedExerciseInput(match=match, provenance=problem.provenance))

    def catalog_problems(self, problem: SearchProblem, catalog: Catalog) -> list[str]:
        errors = [
            error
            for unit_id in problem.space.unit_pool
            for error in unit_errors(
                unit_id, "space.unitPool", PLAYABLE, catalog, rule=EXERCISE_POOL_RULE
            )
        ]
        errors.extend(memory_errors(problem.space.memory_pool, "space.memoryPool", catalog))
        errors.extend(
            unit_errors(
                _fixed(problem.fixed).enemy.unit_definition_id,
                "fixed.enemy",
                EXERCISE_ENEMY,
                catalog,
                rule=EXERCISE_POOL_RULE,
            )
        )
        return errors


class CombinedFixedConditions(Spec):
    encounter_id: str = Field(alias="encounterId", min_length=1)
    encounter_units: list[EncounterUnit] = Field(alias="encounterUnits", min_length=1)


def combined_fixed_conditions(resolved: ResolvedCombinedExerciseInput) -> dict[str, Any]:
    """解決済みの複合戦術演習入力から固定条件（固定編成のIDと中身）を写す。"""
    return CombinedFixedConditions(
        encounterId=resolved.match.encounter_id, encounterUnits=resolved.encounter_units
    ).model_dump(mode="json", by_alias=True)


def _combined_fixed(fixed: Mapping[str, Any]) -> CombinedFixedConditions:
    try:
        return CombinedFixedConditions.model_validate(fixed)
    except ValidationError as error:
        raise ConfigError(f"複合戦術演習の固定条件として読めない: {error}") from error


class CombinedSearchAdapter:
    format = "COMBINED_EXERCISE"

    def fixed_problems(self, fixed: Mapping[str, Any]) -> list[str]:
        try:
            _combined_fixed(fixed)
        except ConfigError as error:
            return [str(error)]
        return []

    def build_input(
        self, problem: SearchProblem, ally: list[FormationSpec]
    ) -> ResolvedCombinedExerciseInput:
        fixed = _combined_fixed(problem.fixed)
        try:
            match = CombinedExerciseMatch(encounterId=fixed.encounter_id, allyFormations=ally)
        except ValidationError as error:
            raise ConfigError(f"複合戦術演習の対戦入力として成立しない: {error}") from error
        return revalidated(
            ResolvedCombinedExerciseInput(
                match=match, encounterUnits=fixed.encounter_units, provenance=problem.provenance
            )
        )

    def catalog_problems(self, problem: SearchProblem, catalog: Catalog) -> list[str]:
        errors = [
            error
            for unit_id in problem.space.unit_pool
            for error in unit_errors(
                unit_id, "unitPool", PLAYABLE, catalog, rule=COMBINED_POOL_RULE
            )
        ]
        errors.extend(memory_errors(problem.space.memory_pool, "memoryPool", catalog))
        encounter_id = _combined_fixed(problem.fixed).encounter_id
        if catalog.encounter(encounter_id) is None:
            errors.append(f"encounter: 未知の固定編成 {encounter_id}")
        return errors


EXERCISE_SEARCH = ExerciseSearchAdapter()
COMBINED_SEARCH = CombinedSearchAdapter()


def adapter_for(problem: SearchProblem) -> ExerciseSearchAdapter | CombinedSearchAdapter:
    """保存済みの探索問題の形式に合うアダプター。"""
    return COMBINED_SEARCH if problem.is_combined else EXERCISE_SEARCH


# 戦術演習・複合戦術演習で許す変更の規則。固有の操作は無い。
EXERCISE_CHANGES = FormationChanges(
    lambda problem: CombinedMoves if problem.is_combined else SearchMoves
)


def exercise_search_problem(
    resolved: ResolvedExerciseInput,
    *,
    space: SearchSpace,
    training: AllyTraining,
    execution: SearchExecution,
    method: MethodBinding,
    gear: GearPolicy | None = None,
    constraints: CompositionConstraints | None = None,
    starts: Sequence[Candidate] | None = None,
) -> SearchProblem:
    """解決済みの演習入力の演習対象を固定し、味方側を探索する問題を作る。

    `starts` を省くと、演習入力の味方編成（配置・ユニット順・メモリー順）を起点にする。
    起点の育成値は使わず、育成条件は `training` から引く。
    """
    return SearchProblem(
        format=FORMAT,
        fixed=exercise_fixed_conditions(resolved),
        training=training,
        space=space,
        gear=gear or GearPolicy(),
        constraints=constraints,
        starts=list(starts)
        if starts is not None
        else [candidate_from_formation(resolved.match.ally)],
        execution=execution,
        method=method,
        provenance=resolved.provenance,
    )
