"""変更案を試行なしで候補にする（dry-run・登録・ラベル）。

`round` の `proposals` と同じ操作か、変更後の編成で候補を作り、制約の違反・親との差分・
評価済みかを返す。登録は受理済みの提案として探索DBへ残すだけで、試行は送らない。違反のある案は登録しない。
APIに聞かないと分からない制約がある探索では、差し込まれた判定（`CandidateJudge`）を使う。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal, NamedTuple, Self

from pydantic import Field, TypeAdapter, create_model, model_validator

from ..experiments.search_store import (
    SearchStorageError,
    SqliteSearchStore,
    check_label,
)
from ..models import ConfigError, Spec
from ..search.candidate import CombinedCandidate, Origin, SearchCandidate
from ..search.constraints import (
    ConstraintResult,
    check_candidate,
    composition_results,
)
from ..search.operations import OperationError
from ..search.problem import SearchProblem
from .formation_diff import formation_changes, gears_from_record_view
from .judging import blocking_problems
from .labels import resolve_candidate
from .profile import CandidateJudge, ChangeRules, SearchProfile
from .rounds import Operation, saved_candidates
from .trials import trial_results
from .written_formation import NumberedFormation, WrittenFormation, operations_for

ProposalStatus = Literal["DRY_RUN", "REGISTERED", "ALREADY_REGISTERED", "REJECTED"]


class ProposeRequest(Spec):
    parent: str = Field(min_length=1)
    label: str | None = None
    note: str | None = None
    # 変更は、操作の列か、変更後の編成（編成を並べる形式は変える編成だけの `formations`）で書く。
    operations: list[Operation] | None = Field(default=None, min_length=1)
    formation: WrittenFormation | None = None
    formations: list[NumberedFormation] | None = Field(default=None, min_length=1)

    @model_validator(mode="after")
    def check_one_way(self) -> Self:
        ways = (self.operations, self.formation, self.formations)
        if sum(way is not None for way in ways) != 1:
            raise ValueError("operations・formation・formations のどれか1つだけを書く")
        numbers = [item.formation_number for item in self.formations or ()]
        if len(set(numbers)) != len(numbers):
            raise ValueError("formations の formationNumber が重複している")
        return self


def propose_requests(changes: ChangeRules) -> TypeAdapter:
    """変更案の入力（1件か配列）。形式が受け付ける操作だけを書ける。"""
    operations = (list[changes.operation] | None, Field(default=None, min_length=1))
    request = create_model("ProposeRequest", __base__=ProposeRequest, operations=operations)
    return TypeAdapter(request | list[request])


def parse_propose_requests(changes: ChangeRules, raw: str) -> list[ProposeRequest]:
    parsed = propose_requests(changes).validate_json(raw)
    return parsed if isinstance(parsed, list) else [parsed]


class Requested(NamedTuple):
    """案の親と、変更を当てた候補。作れなければ候補は `None` で、理由を添える。"""

    # 編成で書いた案は、操作で書いた形に直してある（直せなければ元のまま）。
    request: ProposeRequest
    parent_id: str | None
    candidate: SearchCandidate | None
    problems: list[str]


@dataclass(frozen=True)
class JudgedProposals:
    """`propose` の結果と、違反が無く登録できる案。"""

    # `status` は登録したときの値。
    results: list[dict[str, Any]]
    accepted: list[tuple[SearchCandidate, Origin, list[str]]]

    def dry_run_results(self) -> list[dict[str, Any]]:
        return [
            row if row["status"] == "REJECTED" else row | {"status": "DRY_RUN"}
            for row in self.results
        ]

    def register(self, store: SqliteSearchStore) -> None:
        for candidate, origin, labels in self.accepted:
            store.register_candidate(candidate, origin, labels=labels)


def propose(
    store: SqliteSearchStore,
    profile: SearchProfile,
    requests: Sequence[ProposeRequest],
    judge: CandidateJudge | None,
    *,
    dry_run: bool,
) -> list[dict[str, Any]]:
    """案ごとに候補を作って検証し、`dry_run` でなければ違反の無い案を登録する。

    登録は全案の判定が終わってから行う（途中で判定できなくなったら1件も登録しない）。
    """
    if judge is None and not dry_run:
        raise ValueError("制約を判定しない案は登録できない")
    judged = judge_proposals(store, profile, requests, judge)
    if dry_run:
        return judged.dry_run_results()
    judged.register(store)
    return judged.results


def judge_proposals(
    store: SqliteSearchStore,
    profile: SearchProfile,
    requests: Sequence[ProposeRequest],
    judge: CandidateJudge | None,
) -> JudgedProposals:
    """案ごとに候補を作って検証する。登録はしない。

    `judge` が `None` なら、API に聞く制約は判定しない。
    同じ入力の前の案で付けたラベル・作った候補は、後の案の親として使える。
    """
    problem = store.load_problem()
    known: dict[str, SearchCandidate] = dict(saved_candidates(store))
    labels = store.labels()
    results = []
    accepted: list[tuple[SearchCandidate, Origin, list[str]]] = []
    for written in requests:
        request, parent_id, candidate, problems = requested_candidate(
            problem, profile.changes, written, known, labels
        )
        constraints: list[ConstraintResult] = []
        cid = None if candidate is None else candidate.candidate_id
        if candidate is not None:
            problems.extend(check_candidate(problem, profile.adapter(problem), candidate))
            if problems:
                judged = profile.unjudged(problem, "ほかの違反があるため判定していない")
            elif judge is None:
                judged = profile.unjudged(problem, "開始時点のプレビューが要る")
            else:
                judged = judge.results(candidate)
                # 起点は制約を満たさなくても基準として使える。
                if candidate not in problem.starts:
                    problems.extend(blocking_problems(judged))
            constraints = [*judged, *composition_results(problem, candidate)]
        if request.label is not None:
            problems.extend(label_problems(request.label, cid, labels))

        completed = 0 if cid is None else _completed_runs(store, cid)
        status: ProposalStatus
        if problems or candidate is None or cid is None:
            status = "REJECTED"
        else:
            status = "ALREADY_REGISTERED" if cid in known else "REGISTERED"
            accepted.append(
                (
                    candidate,
                    _origin(parent_id, request),
                    [] if request.label is None else [request.label],
                )
            )
        if status != "REJECTED" and candidate is not None and cid is not None:
            known[cid] = candidate
            if request.label is not None:
                labels[request.label] = cid
        results.append(
            {
                "candidateId": cid,
                "parentId": parent_id,
                "label": request.label,
                "note": request.note,
                "status": status,
                "evaluated": completed > 0,
                "completedRuns": completed,
                "problems": problems,
                "constraints": [result.dump() for result in constraints],
                "diff": None
                if candidate is None or parent_id is None
                else _diff(problem, known[parent_id], candidate),
            }
        )
    return JudgedProposals(results, accepted)


def _diff(
    problem: SearchProblem, parent: SearchCandidate, candidate: SearchCandidate
) -> dict[str, Any]:
    changes = formation_changes(problem, parent, candidate)
    if isinstance(candidate, CombinedCandidate):
        # ギアは固定なので、記録との違いは候補ごとに変わらない。
        return changes
    return changes | {"gearsFromRecord": gears_from_record_view(problem, candidate)}


def requested_candidate(
    problem: SearchProblem,
    changes: ChangeRules,
    request: ProposeRequest,
    known: Mapping[str, SearchCandidate],
    labels: Mapping[str, str],
) -> Requested:
    parent_id = resolve_candidate(request.parent, known, labels)
    if parent_id is None:
        return Requested(request, None, None, [f"起点 {request.parent} は候補IDにもラベルにも無い"])
    parent = known[parent_id]
    try:
        if request.operations is None:
            operations = operations_for(
                problem, changes, parent, request.formation, request.formations
            )
            request = request.model_copy(
                update={"operations": operations, "formation": None, "formations": None}
            )
        return Requested(
            request, parent_id, changes.apply(problem, parent, request.operations or []), []
        )
    except (ConfigError, OperationError) as error:
        return Requested(request, parent_id, None, [str(error)])
    except IndexError:
        return Requested(request, parent_id, None, ["変更する枠が範囲外"])


def label_problems(label: str, cid: str | None, labels: Mapping[str, str]) -> list[str]:
    try:
        check_label(label)
    except SearchStorageError as error:
        return [str(error)]
    owner = labels.get(label)
    if owner is not None and owner != cid:
        return [f"ラベル {label} は既に候補 {owner} に付いている"]
    return []


def _completed_runs(store: SqliteSearchStore, cid: str) -> int:
    return sum(1 for _ in trial_results(store, candidate_ids={cid}))


def _origin(parent_id: str | None, request: ProposeRequest) -> Origin:
    operations = request.operations or []
    note: dict[str, Any] = {
        "changes": [op.model_dump(mode="json", by_alias=True) for op in operations]
    }
    if request.label is not None:
        note["label"] = request.label
    if request.note is not None:
        note["note"] = request.note
    return Origin(
        kind="PROPOSED",
        parents=() if parent_id is None else (parent_id,),
        operations=tuple(op.kind for op in operations),
        note=note,
    )
