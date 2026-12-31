"""戦術演習の開始時点プレビュー（`POST /api/v1/tactical-exercise-previews`）を呼ぶ。

戦闘開始時と1ターン目開始時の処理を終えた最初の行動の直前の盤面（ユニットの状態・最初の
行動キュー・能力値順の対象解決）を返す。能力値の式・行動キュー・対象選択をラボで作り直さず、
エンジンの答えをそのまま使うためにある。

評価APIと違い、失敗は例外にする。履歴へ残して再送を決める実行系に載せないためである。混雑や
通信断で送り直すかは、渡された通信の口（`retry.RetryingTransport`）が決める。分類（`Failure`）は
例外に持たせ、呼び出し側が実行環境の不一致などを見分けられるようにする。

再生指定には実行環境の識別情報（Catalog・エンジン・乱数導出の版）が要るが、プレビューは
それを返さない。今のサーバーの値は、戦闘を実行しない `GET /api/v1/evaluation-environment`
から読む（`request_current_environment`）。

`request_exercise_start_stats` は、開始時の効果が乗る前の能力値（編成の開始時ステータスの
プレビュー `POST /api/v1/formation-stat-previews`）を読む。ギア1個ごとの増え方を測るために使う。
`request_formation_start_stats` は同じ値を、演習でない1編成について読む。
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from ..models.formation import FormationSpec, build_formation_request
from .client import EvaluationTransport, Failure, HttpExchange, classify_exchange
from .contracts import TACTICAL_EXERCISE_CONTRACT, ExecutionEnvironment

EXERCISE_PREVIEW_PATH = "/api/v1/tactical-exercise-previews"
FORMATION_STAT_PREVIEW_PATH = "/api/v1/formation-stat-previews"
EVALUATION_ENVIRONMENT_PATH = "/api/v1/evaluation-environment"
PREVIEW_SCHEMA_VERSION = 1
_LIST_FIELDS = ("units", "actionQueue", "targetResolutions")


class PreviewApiError(Exception):
    """プレビューを得られなかった。`failure` はHTTPの失敗の分類（応答が読めない場合は `None`）。"""

    def __init__(self, message: str, failure: Failure | None = None) -> None:
        super().__init__(message)
        self.failure = failure


def request_exercise_preview(
    transport: EvaluationTransport,
    match_request: Mapping[str, Any],
    replay: Mapping[str, Any] | None,
) -> dict[str, Any]:
    """演習の対戦入力（`allyFormation`・`enemyFormation`）と任意の再生指定で問い合わせる。"""
    body = dict(match_request)
    if replay is not None:
        body["replay"] = dict(replay)
    preview = _post(transport, EXERCISE_PREVIEW_PATH, body, "開始時点プレビュー")
    problems = _shape_problems(preview, _LIST_FIELDS)
    if problems:
        raise PreviewApiError("開始時点プレビューの応答を読めない: " + "; ".join(problems))
    return preview


def request_exercise_start_stats(
    transport: EvaluationTransport, match_request: Mapping[str, Any]
) -> list[dict[str, Any]]:
    """演習の対戦入力の、開始時の効果が乗る前の能力値。味方、敵の順で入力の `units` と同じ並び。"""
    return _start_stats(transport, dict(match_request) | {"mode": "TACTICAL_EXERCISE"})


def request_formation_start_stats(
    transport: EvaluationTransport, formation: FormationSpec
) -> list[dict[str, Any]]:
    """`PLAYABLE` の1編成の、開始時の効果が乗る前の能力値。`units` と同じ並び。"""
    return _start_stats(
        transport,
        {
            "allyFormation": build_formation_request(formation),
            "enemyFormation": {"units": [], "memoryDefinitionIds": []},
        },
    )


def _start_stats(transport: EvaluationTransport, body: dict[str, Any]) -> list[dict[str, Any]]:
    label = "開始時ステータスのプレビュー"
    preview = _post(transport, FORMATION_STAT_PREVIEW_PATH, body, label)
    problems = _shape_problems(preview, ("units",))
    if problems:
        raise PreviewApiError(f"{label}の応答を読めない: " + "; ".join(problems))
    return preview["units"]


def _shape_problems(preview: Any, list_fields: Sequence[str]) -> list[str]:
    if not isinstance(preview, dict):
        return ["本文がオブジェクトでない"]
    problems = []
    if preview.get("schemaVersion") != PREVIEW_SCHEMA_VERSION:
        problems.append(f"schemaVersion {preview.get('schemaVersion')!r} は読めない")
    problems.extend(
        f"{field} が配列でない" for field in list_fields if not isinstance(preview.get(field), list)
    )
    return problems


class _EnvironmentResponse(BaseModel):
    model_config = ConfigDict(extra="ignore")

    catalog_revision: str = Field(alias="catalogRevision", min_length=1)
    engine_revision: str = Field(alias="engineRevision", min_length=1)
    seed_derivation_version: str = Field(alias="seedDerivationVersion", min_length=1)


def request_current_environment(transport: EvaluationTransport) -> ExecutionEnvironment:
    """今のサーバーの実行環境を、戦闘を実行せずに読む。"""
    exchange = transport.get_json(EVALUATION_ENVIRONMENT_PATH)
    raw = _parse(exchange, "実行環境の取得")
    try:
        response = _EnvironmentResponse.model_validate(raw)
    except ValidationError as error:
        raise PreviewApiError(f"実行環境の取得: 応答を読めない: {error}") from error
    return ExecutionEnvironment(
        catalog_revision=response.catalog_revision,
        engine_revision=response.engine_revision,
        seed_derivation_version=response.seed_derivation_version,
        contract_id=TACTICAL_EXERCISE_CONTRACT.contract_id,
    )


def _post(transport: EvaluationTransport, path: str, body: dict[str, Any], label: str) -> Any:
    return _parse(transport.post_json(path, body), label)


def _parse(exchange: HttpExchange, label: str) -> Any:
    failure = classify_exchange(exchange)
    if failure is not None:
        raise PreviewApiError(f"{label}: {failure.kind.value} {failure.message}", failure)
    try:
        return json.loads(exchange.body or "")
    except ValueError as error:
        raise PreviewApiError(f"{label}の応答を読めない: {error}") from error
