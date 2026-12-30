"""対話型探索の共通部（`mlgg_lab_common.interactive`）へ差し込む、戦術演習・複合戦術演習の部分。"""

from __future__ import annotations

from collections.abc import Sequence

from mlgg_lab_common.api.client import EvaluationTransport
from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.interactive.profile import Phase
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.search.adapter import FormatSearchAdapter
from mlgg_lab_common.search.constraints import ConstraintResult
from mlgg_lab_common.search.problem import ComponentDescriptor, SearchProblem

from .search_comparison import Comparison, compare_phase
from .search_config import SearchObjective
from .search_constraint_judge import ConstraintJudge
from .search_constraint_models import saved_stat_constraints
from .search_constraints import unjudged_results
from .search_objective import ScoreObjective
from .search_space import EXERCISE_CHANGES, adapter_for


class ExerciseSearchProfile:
    component = ComponentDescriptor(componentId="exercise-lab.interactive", version="1")
    unjudged_note = (
        "行動順・付与先の制約は判定していない（search propose が違反とした案は登録されず、"
        "送る数が減る）"
    )
    changes = EXERCISE_CHANGES

    def adapter(self, problem: SearchProblem) -> FormatSearchAdapter:
        return adapter_for(problem)

    def objective(self, problem: SearchProblem) -> ScoreObjective:
        saved = problem.method.settings.get("objective")
        if saved is None:
            raise ConfigError("search init で作成した対話型探索が必要")
        return ScoreObjective(SearchObjective.model_validate(saved))

    def judge(
        self, problem: SearchProblem, store: SqliteSearchStore, transport: EvaluationTransport
    ) -> ConstraintJudge:
        return ConstraintJudge(problem, store, transport)

    def unjudged(self, problem: SearchProblem, reason: str) -> list[ConstraintResult]:
        return unjudged_results(saved_stat_constraints(problem), reason)

    def compare(
        self,
        store: SqliteSearchStore,
        baseline_id: str,
        candidate_ids: Sequence[str],
        phase: Phase,
    ) -> Comparison:
        return compare_phase(store, baseline_id, candidate_ids, phase)


EXERCISE_PROFILE = ExerciseSearchProfile()
