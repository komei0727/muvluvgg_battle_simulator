"""保存した試行の詳細再生と、保存済みの結果との照合。形式ごとの違いは `ReplayApi` で差し込む。"""

from __future__ import annotations

import json
import tempfile
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ..api.client import EvaluationTransport, FailureKind, HttpExchange, classify_exchange
from ..api.contracts import ExecutionEnvironment
from ..api.preview import PreviewApiError, request_current_environment
from ..experiments.search_store import SqliteSearchStore
from ..models import ConfigError
from .trials import SavedTrial


@dataclass(frozen=True)
class ReplayApi:
    """形式ごとの再生の口。"""

    # 再生に使う単発APIのパス。
    path: Callable[[SavedTrial], str]
    # 再生APIの応答のうち、保存済みの観測値と違う項目の名前。保存した値と再生した値を並べて見せる
    # 項目は、すべてここで比べる。
    mismatches: Callable[[SavedTrial, Mapping[str, Any]], list[str]]


@dataclass(frozen=True)
class Replay:
    """照合済みの再生。詳細ログは大きいので、残すかは呼び出し側が決める。"""

    response: dict[str, Any]
    body: str
    # 探索が記録した実行環境と、再生に使った環境との違い。同じ環境なら空。
    environment_differences: list[str]


class TraceReplayer:
    """保存した試行を詳細再生し、保存済みの結果と照合する。

    探索が記録した実行環境をまず使う。再配備などで版が違う（422）ときは、今のサーバーの環境を
    1度だけ読み、以後の試行にも使う（`search show` と同じ順）。版の一致は求めず、再生した結果を
    保存済みの結果と照合して判断する。乱数導出の版が違うと乱数が変わるので、そのときは再生しない。
    """

    def __init__(self, api: ReplayApi, access_key: str | None, target: str | None = None) -> None:
        self._api = api
        self._access_key = access_key
        self._target = target
        self._current: ExecutionEnvironment | None = None
        self.notes: list[dict[str, Any]] = []

    def replay(self, trial: SavedTrial) -> Replay:
        recorded = trial.environment
        with trial.settings.reading_transport(
            access_key=self._access_key, target=self._target
        ) as client:
            if self._current is None:
                exchange = self._post(client, trial, recorded)
                failure = classify_exchange(exchange)
                if failure is None:
                    return _verified(self._api, trial, exchange, recorded, None)
                if failure.kind is not FailureKind.ENVIRONMENT_MISMATCH:
                    raise ConfigError(f"詳細再生: {failure.kind.value} {failure.message}")
                self._current = self._read_current(client, recorded)
            exchange = self._post(client, trial, self._current)
        failure = classify_exchange(exchange)
        if failure is not None:
            raise ConfigError(f"詳細再生: {failure.kind.value} {failure.message}")
        return _verified(self._api, trial, exchange, self._current, recorded)

    def _post(
        self, client: EvaluationTransport, trial: SavedTrial, environment: ExecutionEnvironment
    ) -> HttpExchange:
        body = trial.match_request | {
            "replay": {
                "seed": trial.seed,
                "runIndex": trial.result.run_index,
                "expectedCatalogRevision": environment.catalog_revision,
                "expectedEngineRevision": environment.engine_revision,
                "expectedSeedDerivationVersion": environment.seed_derivation_version,
            },
        }
        return client.post_json(self._api.path(trial), body)

    def _read_current(
        self, transport: EvaluationTransport, recorded: ExecutionEnvironment
    ) -> ExecutionEnvironment:
        try:
            current = request_current_environment(transport)
        except PreviewApiError as error:
            raise ConfigError(f"詳細再生: {error}") from error
        if current.seed_derivation_version != recorded.seed_derivation_version:
            raise ConfigError(
                "詳細再生: 乱数導出の版が探索の記録と今のサーバーで違うため、同じ乱数で再生できない"
                f"（seedDerivationVersion: {recorded.seed_derivation_version!r} → "
                f"{current.seed_derivation_version!r}）"
            )
        self.notes.append(
            environment_changed_note(
                recorded, current, "再生した。保存済みの結果と一致することは確かめた"
            )
        )
        return current


def environment_changed_note(
    recorded: ExecutionEnvironment, current: ExecutionEnvironment, outcome: str
) -> dict[str, Any]:
    """記録した実行環境の代わりに今のサーバーの環境を使ったことの注意。"""
    differences = recorded.differences(current)
    return {
        "kind": "ENVIRONMENT_CHANGED",
        "differences": differences,
        "message": (
            "探索が記録した実行環境が今のサーバーと違うため、今のサーバーの環境で"
            f"{outcome}（{'; '.join(differences)}）"
        ),
    }


def _verified(
    api: ReplayApi,
    trial: SavedTrial,
    exchange: HttpExchange,
    environment: ExecutionEnvironment,
    recorded: ExecutionEnvironment | None,
) -> Replay:
    """保存済みの結果と照合する。

    `recorded` は今のサーバーの環境へ切り替えたときだけ渡す（不一致のエラーに違いを書く）。
    """
    try:
        response = json.loads(exchange.body or "")
        mismatches = list(api.mismatches(trial, response))
        if response["catalogRevision"] != environment.catalog_revision:
            mismatches.append("catalogRevision")
        if mismatches:
            changed = (
                ""
                if recorded is None
                else "。探索が記録した実行環境と今のサーバーの環境が違う"
                f"（{'; '.join(recorded.differences(environment))}）"
            )
            raise ConfigError(
                f"保存済み試行と再生結果が一致しない: {', '.join(mismatches)}{changed}"
            )
        if not response["events"] or not isinstance(response["events"], list):
            raise ConfigError("再生APIの応答に詳細イベントが無い")
        # 詳細ログの必須部分も確認してから、検証済みの再生として返す。
        for field in ("initialState", "stateTransitions"):
            response[field]
    except (ValueError, KeyError, TypeError) as error:
        raise ConfigError(f"再生APIの応答を読めない: {error}") from error
    differences = [] if recorded is None else recorded.differences(environment)
    return Replay(response, exchange.body or "", differences)


def save_trace(store: SqliteSearchStore, trial: SavedTrial, body: str) -> Path:
    directory = store.directory / "traces"
    directory.mkdir(exist_ok=True)
    case = trial.result.case_id
    path = directory / f"{trial.evaluation_id}-{case}-{trial.result.run_index}.json"
    with tempfile.NamedTemporaryFile(
        dir=directory, delete=False, mode="w", encoding="utf-8"
    ) as out:
        temporary = Path(out.name)
        try:
            out.write(body)
            out.write("\n")
            out.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)
    return path.resolve()
