"""`search repair`: 制約か在庫の崩れた案を、ギアの最少の変更で直す。

案ごとに `propose` と同じ手順で候補を作って判定し、能力値の制約（`statOrder`・必須の
`targeting`）と在庫の二重使用だけを `GearPlanSearch` で直す。登録はしない。前の案のラベルを
親に使えるのも `propose` と同じで、そのとき親は直した後の候補になる。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from mlgg_lab_common.api.retry import RetryingTransport
from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.inputs.catalog import Catalog
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.search.candidate import Candidate, effective_gears
from mlgg_lab_common.search.constraints import ConstraintResult, check_candidate
from mlgg_lab_common.search.gear_ledger import GearKey, GearShortage, gear_key, gear_shortages
from mlgg_lab_common.search.problem import SearchProblem

from .search_constraint_judge import ConstraintJudge
from .search_constraint_models import saved_stat_constraints
from .search_constraints import describe_problem
from .search_propose import ProposeRequest, label_problems, requested_candidate
from .search_reports import gear_moves_view
from .search_round import ReplaceGear, SetGears, apply_operations, saved_candidates
from .search_space import EXERCISE_SEARCH
from .search_stat_model import Readings, read_preview
from .search_stat_plans import (
    AcceptedPlan,
    GearPlanSearch,
    StatPlanSettings,
    check_removable_unit,
    parse_removable,
    require_adjustable,
    worn_removable,
)
from .search_stat_program import Repair
from .search_stat_views import (
    constraint_view,
    gear_changes_view,
    outcome_view,
    speed_tie_notes,
)

RepairStatus = Literal["OK", "REPAIRED", "UNREPAIRABLE"]


@dataclass(frozen=True)
class _Judged:
    """案の候補の、直す前の判定。"""

    # ギアでは直せない違反。
    fatal: list[str]
    shortages: list[GearShortage]
    # 満たしていない能力値の制約。
    broken: list[ConstraintResult]

    def problems(self) -> list[str]:
        return [
            *self.fatal,
            *(shortage.describe() for shortage in self.shortages),
            *map(describe_problem, self.broken),
        ]

    def fixable(self) -> list[dict[str, Any]]:
        return [
            *(
                {"kind": "GEAR_STOCK", "constraintId": None, "message": shortage.describe()}
                for shortage in self.shortages
            ),
            *(
                {
                    "kind": result.kind,
                    "constraintId": result.constraint_id,
                    "message": describe_problem(result),
                }
                for result in self.broken
            ),
        ]


def repair(
    store: SqliteSearchStore,
    requests: Sequence[ProposeRequest],
    judge: ConstraintJudge,
    transport: RetryingTransport,
    catalog: Catalog,
    settings: StatPlanSettings,
) -> dict[str, Any]:
    require_adjustable(store.load_problem())
    return judge_and_repair(store, requests, judge, transport, catalog, settings)


def judge_and_repair(
    store: SqliteSearchStore,
    requests: Sequence[ProposeRequest],
    judge: ConstraintJudge,
    transport: RetryingTransport,
    catalog: Catalog,
    settings: StatPlanSettings,
    plains: Sequence[Candidate] | None = None,
) -> dict[str, Any]:
    """`repair` と同じ。ギアを変えられない探索では、判定だけして崩れた案を直せないとする。

    `plains` は案ごとの、ギアを変える前の候補。省くと、案の操作からギアの操作を除いて求める。
    親がすでに変更の一部を含む案では、これを渡さないと、その分のギアを案の変更とみなせない。
    """
    problem = store.load_problem()
    if settings.removable:
        require_adjustable(problem)
    names = {unit.unit_definition_id: unit.display_name for unit in catalog.units}
    return _Repairer(
        problem, judge, transport, catalog, settings, lambda uid: names.get(uid, uid)
    ).run(requests, dict(saved_candidates(store)), store.labels(), plains)


def repaired_proposals(result: Mapping[str, Any]) -> list[dict[str, Any]]:
    """`search propose` へそのまま渡せる、使える案の列。"""
    return [as_request(row) for row in result["proposals"] if row["status"] != "UNREPAIRABLE"]


def as_request(row: Mapping[str, Any]) -> dict[str, Any]:
    keys = ("parent", "label", "note", "operations")
    return {key: row[key] for key in keys if row[key] is not None}


def blank_row(status: str, parent: str, parent_id: str | None) -> dict[str, Any]:
    """案1件分の出力の、まだ何も判定していない形。"""
    return {
        "parent": parent,
        "parentId": parent_id,
        "label": None,
        "note": None,
        "status": status,
        "requestedCandidateId": None,
        "candidateId": None,
        "problems": [],
        "reasons": [],
        "fixed": [],
        "gearEdits": 0,
        "gearChanges": [],
        "undoneGears": [],
        "gearMoves": None,
        # 直す前と直した後の、行動順と付与先。
        "requested": None,
        "result": None,
        "constraints": [],
        "complete": True,
        "incompleteReasons": [],
        "notes": [],
        "operations": [],
    }


class _Repairer:
    def __init__(
        self,
        problem: SearchProblem,
        judge: ConstraintJudge,
        transport: RetryingTransport,
        catalog: Catalog,
        settings: StatPlanSettings,
        name: Callable[[str], str],
    ) -> None:
        self._problem, self._judge = problem, judge
        self._transport, self._catalog = transport, catalog
        self._settings, self._name = settings, name
        self._constraints = saved_stat_constraints(problem)
        self._removable = parse_removable(settings.removable)
        for item in self._removable:
            if item.unit_id not in problem.space.unit_pool:
                raise ConfigError(f"--removable {item.text}: {item.unit_id} が使用可能プールに無い")
            check_removable_unit(problem, item)

    def run(
        self,
        requests: Sequence[ProposeRequest],
        known: dict[str, Candidate],
        labels: dict[str, str],
        plains: Sequence[Candidate] | None = None,
    ) -> dict[str, Any]:
        rows, unworn = [], list(self._removable)
        for number, request in enumerate(requests):
            parent_id, requested, problems = requested_candidate(
                self._problem, request, known, labels
            )
            if parent_id is None or requested is None:
                rows.append(self._unusable(request, parent_id, None, problems))
                continue
            unworn = [
                item for item in unworn if not worn_removable(self._problem, requested, [item])
            ]
            plain = (
                self._without_gear_operations(request, known[parent_id])
                if plains is None
                else plains[number]
            )
            row, candidate = self._repair(request, parent_id, plain, requested)
            if candidate is not None:
                cid = candidate.candidate_id
                conflicts = (
                    [] if request.label is None else label_problems(request.label, cid, labels)
                )
                if conflicts:
                    row = self._unusable(request, parent_id, requested, conflicts)
                else:
                    known[cid] = candidate
                    if request.label is not None:
                        labels[request.label] = cid
            rows.append(row)
        environment = self._judge.environment_note
        return {
            "proposals": rows,
            "notes": [
                *([] if environment is None else [environment]),
                *(
                    {
                        "kind": "REMOVABLE_NOT_WORN",
                        "message": f"--removable {item.text} のギアは、どの案でも付けていない",
                    }
                    for item in unworn
                ),
            ],
        }

    # -- 判定 ----------------------------------------------------------------

    def _judged(self, candidate: Candidate) -> _Judged:
        shortages = gear_shortages(self._problem, candidate)
        described = {shortage.describe() for shortage in shortages}
        fatal = [
            text
            for text in check_candidate(self._problem, EXERCISE_SEARCH, candidate)
            if text not in described
        ]
        broken = []
        # 起点は制約を満たさなくても基準として使える（`propose` と同じ）。
        if not fatal and candidate not in self._problem.starts:
            broken = [r for r in self._judge.results(candidate, self._name) if r.blocks]
        return _Judged(fatal, shortages, broken)

    def _readings(self, candidate: Candidate) -> Readings:
        return read_preview(
            self._judge.preview(candidate), self._constraints, candidate.memory_definition_ids, ()
        )

    def _repair(
        self, request: ProposeRequest, parent_id: str, plain: Candidate, requested: Candidate
    ) -> tuple[dict[str, Any], Candidate | None]:
        judged = self._judged(requested)
        if judged.fatal:
            return self._unusable(request, parent_id, requested, judged.problems()), None
        if not judged.problems():
            return self._usable("OK", request, parent_id, requested, requested), requested
        if self._problem.gear.mode != "ADJUSTABLE":
            row = self._row("UNREPAIRABLE", request, parent_id, requested)
            return row | {
                "problems": judged.problems(),
                "reasons": [
                    _not_fixable("ギアを変えられない探索なので直せない（gear.mode: FIXED）")
                ],
                "requested": outcome_view(self._readings(requested), self._name),
                "constraints": self._constraint_view(requested),
            }, None
        fix = GearPlanSearch(
            self._problem,
            requested,
            self._judge,
            self._transport,
            self._catalog,
            self._settings,
            self._name,
            self._conditions(plain, requested, judged.shortages),
        ).fewest()
        search = {"complete": not fix.incomplete, "incompleteReasons": fix.incomplete}
        if fix.plan is None:
            row = self._row("UNREPAIRABLE", request, parent_id, requested)
            return row | search | {
                "problems": judged.problems(),
                "reasons": fix.reasons,
                "requested": outcome_view(self._readings(requested), self._name),
                "constraints": self._constraint_view(requested),
            }, None
        row = self._usable("REPAIRED", request, parent_id, requested, fix.plan.candidate)
        return row | search | {
            "note": _repaired_note(request, fix.plan, judged),
            "operations": [
                *row["operations"],
                *(op.model_dump(mode="json", by_alias=True) for op in fix.plan.operations),
            ],
            "fixed": judged.fixable(),
            "gearEdits": fix.plan.solution.edits,
            "undoneGears": self._undone(plain, requested, fix.plan.candidate),
        }, fix.plan.candidate

    # -- 元の案が書いたギア ------------------------------------------------------

    def _without_gear_operations(self, request: ProposeRequest, parent: Candidate) -> Candidate:
        others = [op for op in request.operations if not isinstance(op, SetGears | ReplaceGear)]
        return apply_operations(self._problem, parent, others)

    def _kinds(self, candidate: Candidate, slot: int) -> Counter[GearKey]:
        return Counter(map(gear_key, effective_gears(self._problem, candidate.units[slot])))

    def _conditions(
        self, plain: Candidate, requested: Candidate, shortages: Sequence[GearShortage]
    ) -> Repair:
        slots = range(len(requested.units))
        return Repair(
            {gear_key(s.gear): s.needed - s.owned for s in shortages},
            {i: self._kinds(requested, i) - self._kinds(plain, i) for i in slots},
            {i: self._kinds(plain, i) - self._kinds(requested, i) for i in slots},
        )

    def _undone(
        self, plain: Candidate, requested: Candidate, repaired: Candidate
    ) -> list[dict[str, Any]]:
        """元の案が付けたのに外したギアと、外したのに戻したギア。"""
        conditions = self._conditions(plain, requested, ())
        rows = []
        for change in gear_changes_view(self._problem, requested, repaired, self._name):
            slot = change["index"]

            removed = _written_of(change["removed"], conditions.added[slot])
            restored = _written_of(change["added"], conditions.removed[slot])
            if removed or restored:
                rows.append(
                    {key: change[key] for key in ("index", "unitDefinitionId", "displayName")}
                    | {"removed": removed, "restored": restored}
                )
        return rows

    # -- 出力 ------------------------------------------------------------------

    def _constraint_view(self, candidate: Candidate) -> list[dict[str, Any]]:
        return constraint_view(self._problem, self._judge, candidate, self._name)

    def _row(
        self,
        status: RepairStatus,
        request: ProposeRequest,
        parent_id: str | None,
        requested: Candidate | None,
    ) -> dict[str, Any]:
        return blank_row(status, request.parent, parent_id) | {
            "label": request.label,
            "note": request.note,
            "requestedCandidateId": None if requested is None else requested.candidate_id,
            "operations": [op.model_dump(mode="json", by_alias=True) for op in request.operations],
        }

    def _unusable(
        self,
        request: ProposeRequest,
        parent_id: str | None,
        requested: Candidate | None,
        problems: Sequence[str],
    ) -> dict[str, Any]:
        """ギアと関係の無い理由で使えない案。"""
        return self._row("UNREPAIRABLE", request, parent_id, requested) | {
            "problems": list(problems),
            "reasons": [_not_fixable("ギアでは直せない違反がある（案の中身を変える）")],
        }

    def _usable(
        self,
        status: RepairStatus,
        request: ProposeRequest,
        parent_id: str,
        requested: Candidate,
        candidate: Candidate,
    ) -> dict[str, Any]:
        readings = self._readings(candidate)
        return self._row(status, request, parent_id, requested) | {
            "candidateId": candidate.candidate_id,
            "gearChanges": gear_changes_view(self._problem, requested, candidate, self._name),
            "gearMoves": gear_moves_view(self._problem, candidate),
            "requested": outcome_view(self._readings(requested), self._name),
            "result": outcome_view(readings, self._name),
            "constraints": self._constraint_view(candidate),
            "notes": speed_tie_notes(readings),
        }


def _not_fixable(message: str) -> dict[str, Any]:
    return {"kind": "NOT_FIXABLE_WITH_GEARS", "constraintIds": [], "message": message}


def _written_of(
    gears: Sequence[dict[str, str]], written: Mapping[GearKey, int]
) -> list[dict[str, str]]:
    """`gears` のうち、元の案が書いた変更の分。種類ごとに、案が増減した個数まで数える。"""
    left, picked = Counter(written), []
    for gear in gears:
        key = (gear["stat"], gear["tier"], gear["grade"])
        if left[key] > 0:
            left[key] -= 1
            picked.append(gear)
    return picked


def _repaired_note(request: ProposeRequest, plan: AcceptedPlan, judged: _Judged) -> str:
    fixed = [result.constraint_id for result in judged.broken]
    if judged.shortages:
        fixed.append("手持ちのギアの不足")
    added = f"repair: ギア{plan.solution.edits}個の変更で直した（{'・'.join(fixed)}）"
    return added if request.note is None else f"{request.note} / {added}"
