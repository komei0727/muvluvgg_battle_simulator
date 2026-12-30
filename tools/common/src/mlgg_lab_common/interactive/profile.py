"""対話型探索へ、形式ごとに違う部分を差し込む口。

共通部は目的の値・制約の中身を解釈しない。値は `Objective`、送る前の判定は `CandidateJudge`、
対戦入力の組み立ては `FormatSearchAdapter`、候補への変更は `ChangeRules`、比較の内容は
`SearchProfile.compare` に聞く。
"""

from __future__ import annotations

from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal, Protocol

from ..api.client import EvaluationTransport
from ..experiments.search_store import SqliteSearchStore
from ..search.adapter import FormatSearchAdapter
from ..search.candidate import Candidate, SearchCandidate
from ..search.constraints import ConstraintResult
from ..search.problem import ComponentDescriptor, Matchup, SearchProblem
from .settings import SearchMoves

Phase = Literal["screening", "confirmation"]
# 保存した1試行の観測値（評価APIの応答の1件）。
Observation = Mapping[str, Any]
# 目的の値を求める単位。相手が複数ある形式では、同じ番号の全対戦の観測値の組。
Trial = Observation | Mapping[Matchup, Observation]
# 区間の両端の確率。
Bounds = tuple[float, float]


@dataclass(frozen=True)
class Difference:
    """目的の値の、基準との差と区間。"""

    delta: float
    # 標本が足りず求められなければ `None`。
    interval: list[float] | None


class Objective(Protocol):
    """候補の良さを表す値。大きいほど良い。"""

    @property
    def ranked_by(self) -> str:
        """比較の結果の中で、順位を決める値の名前。"""
        ...

    @property
    def minimum_runs(self) -> int:
        """値を求めるのに要る試行数の下限。"""
        ...

    def describe(self) -> dict[str, Any]:
        """見積もりの結果に添える、目的の説明。"""
        ...

    def estimate(self, observations: Sequence[Any]) -> dict[str, Any]:
        """1つの候補の、1つの seed の試行（`Trial`）から作る評価情報（探索DBに残る）。"""
        ...

    def difference(self, before: Sequence[Any], after: Sequence[Any], bounds: Bounds) -> Difference:
        """同じ並びで対応する試行（`Trial`）どうしの差。どちらも1件以上あること。"""
        ...


class ChangeRules(Protocol):
    """候補への変更の種類と、許すかどうかの検証・適用。

    共通の操作だけを使う形式は `rounds.FormationChanges` をそのまま使い、固有の操作がある形式は
    それを継承して足す。
    """

    @property
    def operation(self) -> Any:
        """案・ラウンド指示の `operations` に書ける操作の型。`kind` で見分けられること。"""
        ...

    def moves(self, problem: SearchProblem) -> SearchMoves:
        """探索の作成時に決めた、許す変更。"""
        ...

    def apply(
        self, problem: SearchProblem, parent: SearchCandidate, operations: Sequence[Any]
    ) -> SearchCandidate:
        """操作を順に当てる。許していないか当てられない操作は、理由を付けた例外にする。"""
        ...

    def choices(self, problem: SearchProblem, parent: SearchCandidate, kind: str) -> Iterator[Any]:
        """`kind` の種類のうち、親に1回だけ当てる操作の列挙。"""
        ...


class CandidateJudge(Protocol):
    """APIに聞かないと分からない制約の判定。"""

    def results(self, candidate: Candidate) -> list[ConstraintResult]: ...


class Comparison(Protocol):
    """1つの段階の比較。"""

    @property
    def result(self) -> dict[str, Any]:
        """JSONで返す中身。"""
        ...


class SearchProfile(Protocol):
    @property
    def component(self) -> ComponentDescriptor:
        """探索に記録する部品の識別子と版。変えると、作成済みの探索を開けなくなる。"""
        ...

    @property
    def unjudged_note(self) -> str:
        """APIに聞く制約を判定せずに見積もったときの注意。"""
        ...

    @property
    def changes(self) -> ChangeRules: ...

    def adapter(self, problem: SearchProblem) -> FormatSearchAdapter: ...

    def objective(self, problem: SearchProblem) -> Objective: ...

    def judge(
        self, problem: SearchProblem, store: SqliteSearchStore, transport: EvaluationTransport
    ) -> CandidateJudge: ...

    def unjudged(self, problem: SearchProblem, reason: str) -> list[ConstraintResult]:
        """APIに聞く制約を、判定していないものとして並べる。その種の制約が無ければ空。"""
        ...

    def compare(
        self,
        store: SqliteSearchStore,
        baseline_id: str,
        candidate_ids: Sequence[str],
        phase: Phase,
    ) -> Comparison: ...
