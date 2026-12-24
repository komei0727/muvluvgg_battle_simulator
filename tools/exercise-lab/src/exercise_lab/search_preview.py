"""候補の開始時点プレビューを、乱数を固定して呼ぶ。

`search show` と制約の判定が共有する。評価入力は `round` と同じ手順（育成条件・敵・学園
レベル）で組み立てる。
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from typing import Any

from mlgg_lab_common.api.client import EvaluationTransport, FailureKind
from mlgg_lab_common.api.contracts import ExecutionEnvironment
from mlgg_lab_common.api.preview import (
    PreviewApiError,
    request_current_environment,
    request_exercise_preview,
)
from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.search.candidate import Candidate, materialize
from mlgg_lab_common.search.problem import SearchProblem
from mlgg_lab_common.storage.layout import open_evaluation

from .search_space import EXERCISE_SEARCH

# 実機は速度を切り捨てて表示・比較する。浮動小数の誤差で 1099.0 が 1098.999… になっても
# 1099 と読むための許容幅。
_FLOOR_TOLERANCE = 1e-9


def floored_speed(speed: float) -> int:
    return math.floor(speed + _FLOOR_TOLERANCE)


def format_speed(speed: float) -> str:
    """エンジンの速度の表示。浮動小数の誤差の桁（`1181.9815999999998`）を出さない。"""
    return f"{speed:.10g}"


def preview_request(problem: SearchProblem, candidate: Candidate) -> dict[str, Any]:
    """候補の評価入力（`round` が送るものと同じ）。"""
    return EXERCISE_SEARCH.build_input(problem, materialize(problem, candidate)).to_request()


def environment_changed_note(
    recorded: ExecutionEnvironment, current: ExecutionEnvironment, outcome: str
) -> dict[str, Any]:
    """記録した実行環境の代わりに今のサーバーの環境を使ったことの注意。

    `search show` と `inspect` が共有する。
    """
    differences = recorded.differences(current)
    return {
        "kind": "ENVIRONMENT_CHANGED",
        "differences": differences,
        "message": (
            "探索が記録した実行環境が今のサーバーと違うため、今のサーバーの環境で"
            f"{outcome}（{'; '.join(differences)}）"
        ),
    }


def pinned_environment(store: SqliteSearchStore) -> ExecutionEnvironment | None:
    """探索が最初に記録した実行環境。比較・再生の対象と同じく、最初の環境に揃える。"""
    for round_ in store.rounds():
        with (
            open_evaluation(store.evaluations_dir / round_.evaluation_id) as repo,
            repo.read_transaction(),
        ):
            environment = repo.environment()
        if environment is not None:
            return environment
    return None


class PreviewReplayer:
    """乱数を探索の `(battleSeed, runIndex)` に固定してプレビューを呼ぶ。

    固定には実行環境の識別情報が要る。探索が記録した最初の環境を先に使い、試行と照合できる
    ようにする。記録が無いか、今のサーバーと違う（再配備でエンジンが変わった）ときは、今の
    サーバーの環境を（戦闘を実行せずに）1度だけ読み、以後の候補にも使う。
    """

    def __init__(
        self,
        transport: EvaluationTransport,
        pinned: ExecutionEnvironment | None,
        seed: str,
        run_index: int,
    ) -> None:
        self._transport = transport
        self._pinned = pinned
        self._current: ExecutionEnvironment | None = None
        self._seed = seed
        self._run_index = run_index

    def fetch(
        self, match_request: Mapping[str, Any]
    ) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any] | None]:
        if self._current is None and self._pinned is not None:
            try:
                preview = self._request(match_request, self._pinned)
            except PreviewApiError as error:
                if (
                    error.failure is None
                    or error.failure.kind is not FailureKind.ENVIRONMENT_MISMATCH
                ):
                    raise
            else:
                return preview, _environment_view(self._pinned, "SEARCH_RECORD"), None
        if self._current is None:
            self._current = request_current_environment(self._transport)
        preview = self._request(match_request, self._current)
        note = None
        if self._pinned is not None:
            note = environment_changed_note(
                self._pinned,
                self._current,
                "乱数を固定した。記録した試行とは結果が食い違うことがある",
            )
        return preview, _environment_view(self._current, "CURRENT_SERVER"), note

    def _request(
        self, match_request: Mapping[str, Any], environment: ExecutionEnvironment
    ) -> dict[str, Any]:
        replay = {
            "seed": self._seed,
            "runIndex": self._run_index,
            "expectedCatalogRevision": environment.catalog_revision,
            "expectedEngineRevision": environment.engine_revision,
            "expectedSeedDerivationVersion": environment.seed_derivation_version,
        }
        return request_exercise_preview(self._transport, match_request, replay)


def _environment_view(environment: ExecutionEnvironment, source: str) -> dict[str, Any]:
    return {
        "source": source,
        "catalogRevision": environment.catalog_revision,
        "engineRevision": environment.engine_revision,
        "seedDerivationVersion": environment.seed_derivation_version,
    }
