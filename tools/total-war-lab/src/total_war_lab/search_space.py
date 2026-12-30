"""総力戦の探索空間: 固定した複数の相手に対する、自分の編成列の探索。

- 固定条件 `fixed` = `{opponents: [{id, weight, formations}]}`。編成には、作成時に当てた育成値まで
  写して持つ（評価のたびに手持ちデータや編成ファイルを読み直さない）。
- 候補（自分の編成列）は、相手ごとに両方の陣営へ置いて戦わせる（`SearchProblem.matchups`）。
- Catalog との事前検証: 両陣営とも `PLAYABLE`（R-TWR-01 #6）。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Mapping, Sequence
from typing import Any

from pydantic import Field, ValidationError

from mlgg_lab_common.evaluation.plan import EvaluableInput
from mlgg_lab_common.inputs.catalog import (
    PLAYABLE,
    Catalog,
    formation_reference_errors,
    memory_errors,
    unit_errors,
)
from mlgg_lab_common.inputs.resolution import repeated_entry_errors
from mlgg_lab_common.interactive.rounds import FormationChanges
from mlgg_lab_common.interactive.settings import CombinedMoves
from mlgg_lab_common.models import (
    SIDES,
    ConfigError,
    FormationSpec,
    Spec,
    revalidated,
    validate_formation,
)
from mlgg_lab_common.search.problem import Matchup, SearchProblem

from .inputs import MAX_FORMATIONS, TOTAL_WAR_POOL_RULE, ResolvedTotalWarInput, TotalWarMatch

FORMAT = "TOTAL_WAR"


class FixedOpponent(Spec):
    id: str = Field(min_length=1)
    # 当たりやすさ。成績はこの重みで平均する。
    weight: float = Field(default=1, gt=0, allow_inf_nan=False)
    # 出撃順。
    formations: list[FormationSpec] = Field(min_length=1, max_length=MAX_FORMATIONS)


class TotalWarFixedConditions(Spec):
    opponents: list[FixedOpponent] = Field(min_length=1)

    def opponent(self, opponent_id: str) -> FixedOpponent:
        for opponent in self.opponents:
            if opponent.id == opponent_id:
                return opponent
        raise ConfigError(f"相手 {opponent_id} が固定条件に無い")


def read_fixed(fixed: Mapping[str, Any]) -> TotalWarFixedConditions:
    try:
        return TotalWarFixedConditions.model_validate(fixed)
    except ValidationError as error:
        raise ConfigError(f"総力戦の固定条件として読めない: {error}") from error


def fixed_conditions(opponents: Sequence[FixedOpponent]) -> dict[str, Any]:
    return TotalWarFixedConditions(opponents=list(opponents)).model_dump(
        mode="json", by_alias=True, exclude_none=True
    )


def matchups_of(opponents: Sequence[FixedOpponent]) -> list[Matchup]:
    """相手ごとに、両方の陣営。行動速度が同じなら味方が先に動く（R-ORD-02）。"""
    return [Matchup(opponentId=o.id, side=side) for o in opponents for side in SIDES]


class TotalWarSearchAdapter:
    format = FORMAT

    def fixed_problems(self, fixed: Mapping[str, Any]) -> list[str]:
        try:
            opponents = read_fixed(fixed).opponents
        except ConfigError as error:
            return [str(error)]
        problems = [
            f"相手の id {found} が重複している"
            for found, count in Counter(opponent.id for opponent in opponents).items()
            if count > 1
        ]
        for opponent in opponents:
            for number, formation in enumerate(opponent.formations, start=1):
                where = f"相手 {opponent.id} の編成{number}"
                try:
                    validate_formation(formation, where)
                except ConfigError as error:
                    problems.append(str(error))
                problems.extend(
                    repeated_entry_errors(
                        formation, where, unit_rule="R-TWR-01 #3", memory_rule="R-TWR-01 #4"
                    )
                )
        return problems

    def build_input(
        self, problem: SearchProblem, ally: FormationSpec | list[FormationSpec]
    ) -> EvaluableInput:
        raise ConfigError("総力戦の対戦入力は、相手と陣営を決めて組み立てる")

    def build_matchup_input(
        self, problem: SearchProblem, own: list[FormationSpec], matchup: Matchup
    ) -> ResolvedTotalWarInput:
        other = read_fixed(problem.fixed).opponent(matchup.opponent_id).formations
        ally, enemy = (own, other) if matchup.side == "ALLY" else (other, own)
        try:
            match = TotalWarMatch(allyFormations=ally, enemyFormations=enemy)
        except ValidationError as error:
            raise ConfigError(f"総力戦の対戦入力として成立しない: {error}") from error
        return revalidated(ResolvedTotalWarInput(match=match, provenance=problem.provenance))

    def catalog_problems(self, problem: SearchProblem, catalog: Catalog) -> list[str]:
        errors = [
            error
            for unit_id in problem.space.unit_pool
            for error in unit_errors(
                unit_id, "unitPool", PLAYABLE, catalog, rule=TOTAL_WAR_POOL_RULE
            )
        ]
        errors.extend(memory_errors(problem.space.memory_pool, "memoryPool", catalog))
        for opponent in read_fixed(problem.fixed).opponents:
            for number, formation in enumerate(opponent.formations, start=1):
                errors.extend(
                    formation_reference_errors(
                        formation,
                        f"相手 {opponent.id} の編成{number}",
                        catalog,
                        required_category=PLAYABLE,
                        rule=TOTAL_WAR_POOL_RULE,
                    )
                )
        return errors


TOTAL_WAR_SEARCH = TotalWarSearchAdapter()
TOTAL_WAR_CHANGES = FormationChanges(lambda problem: CombinedMoves)
