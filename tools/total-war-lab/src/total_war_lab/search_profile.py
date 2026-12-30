"""対話型探索の共通部（`mlgg_lab_common.interactive`）へ差し込む、総力戦の部分。"""

from __future__ import annotations

from collections.abc import Sequence

from mlgg_lab_common.api.client import EvaluationTransport
from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.interactive.profile import Phase
from mlgg_lab_common.search.candidate import SearchCandidate
from mlgg_lab_common.search.constraints import ConstraintResult
from mlgg_lab_common.search.problem import ComponentDescriptor, SearchProblem

from .search_comparison import Comparison, compare_phase, objective_of
from .search_objective import WinRateObjective
from .search_space import TOTAL_WAR_CHANGES, TOTAL_WAR_SEARCH, TotalWarSearchAdapter


class NoConstraints:
    """探索範囲のほかに、送る前に判定する制約は無い。"""

    def results(self, candidate: SearchCandidate) -> list[ConstraintResult]:
        return []


class TotalWarSearchProfile:
    component = ComponentDescriptor(componentId="total-war-lab.interactive", version="1")
    unjudged_note = ""
    changes = TOTAL_WAR_CHANGES

    def adapter(self, problem: SearchProblem) -> TotalWarSearchAdapter:
        return TOTAL_WAR_SEARCH

    def objective(self, problem: SearchProblem) -> WinRateObjective:
        return objective_of(problem)

    def judge(
        self, problem: SearchProblem, store: SqliteSearchStore, transport: EvaluationTransport
    ) -> NoConstraints:
        return NoConstraints()

    def unjudged(self, problem: SearchProblem, reason: str) -> list[ConstraintResult]:
        return []

    def compare(
        self,
        store: SqliteSearchStore,
        baseline_id: str,
        candidate_ids: Sequence[str],
        phase: Phase,
    ) -> Comparison:
        return compare_phase(store, baseline_id, candidate_ids, phase)


TOTAL_WAR_PROFILE = TotalWarSearchProfile()
