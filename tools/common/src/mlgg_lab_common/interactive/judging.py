"""候補が満たさない制約の説明と、ラウンドを送る前の判定。"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence

from ..search.adapter import FormatSearchAdapter
from ..search.candidate import Candidate
from ..search.constraints import ConstraintResult, check_candidate, composition_results
from ..search.problem import SearchProblem
from .profile import CandidateJudge


def describe_problem(result: ConstraintResult) -> str:
    """満たさない理由の1文。能力値の順は、実際の並びが無いと直し方が分からないので添える。"""
    order = f"（実際: {result.actual}）" if result.kind == "STAT_ORDER" and result.actual else ""
    return result.problem() + order


def blocking_problems(results: Iterable[ConstraintResult]) -> list[str]:
    return [describe_problem(result) for result in results if result.blocks]


def round_constraint_problems(
    problem: SearchProblem,
    adapter: FormatSearchAdapter,
    judge: CandidateJudge,
    candidates: Iterable[Candidate],
) -> dict[str, list[str]]:
    """ラウンドで送る候補のうち、必須の制約に違反するものと理由。起点は判定しない。"""
    found = {}
    for candidate in candidates:
        if candidate in problem.starts:
            continue
        problems = blocking_problems(composition_results(problem, candidate))
        # ほかの違反がある候補は探索基盤が弾く。成立しない編成のプレビューは求めない。
        if not problems and not check_candidate(problem, adapter, candidate):
            problems = blocking_problems(judge.results(candidate))
        if problems:
            found[candidate.candidate_id] = problems
    return found


def round_error(problems: Mapping[str, Sequence[str]], labels: Mapping[str, Sequence[str]]) -> str:
    lines = [
        f"  - {'・'.join(labels[cid]) + '（' + cid + '）' if labels.get(cid) else cid}: {reason}"
        for cid, reasons in problems.items()
        for reason in reasons
    ]
    return "制約に違反する候補があるため、試行を1件も送らない:\n" + "\n".join(lines)
