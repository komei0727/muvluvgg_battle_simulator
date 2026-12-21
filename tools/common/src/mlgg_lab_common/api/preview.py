"""戦術演習の開始時点プレビュー（`POST /api/v1/tactical-exercise-previews`）を呼ぶ。

戦闘開始時と1ターン目開始時の処理を終えた最初の行動の直前の盤面（ユニットの状態・最初の
行動キュー・能力値順の対象解決）を返す。能力値の式・行動キュー・対象選択をラボで作り直さず、
エンジンの答えをそのまま使うためにある。

評価APIと違い、失敗は例外にする。1回きりの問い合わせで、履歴へ残して再送を決める実行系に
載せないためである。分類（`Failure`）は例外に持たせ、呼び出し側が実行環境の不一致などを
見分けられるようにする。

再生指定には実行環境の識別情報（Catalog・エンジン・乱数導出の版）が要るが、プレビューは
それを返さない。今のサーバーの値は評価APIを1試行だけ呼んで応答から読む
（`request_current_environment`）。
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from pydantic import ValidationError

from .client import EvaluationTransport, Failure, classify_exchange
from .contracts import TACTICAL_EXERCISE_CONTRACT, EvaluationResponse, ExecutionEnvironment

EXERCISE_PREVIEW_PATH = "/api/v1/tactical-exercise-previews"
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
    problems = _shape_problems(preview)
    if problems:
        raise PreviewApiError("開始時点プレビューの応答を読めない: " + "; ".join(problems))
    return preview


def _shape_problems(preview: Any) -> list[str]:
    if not isinstance(preview, dict):
        return ["本文がオブジェクトでない"]
    problems = []
    if preview.get("schemaVersion") != PREVIEW_SCHEMA_VERSION:
        problems.append(f"schemaVersion {preview.get('schemaVersion')!r} は読めない")
    problems.extend(
        f"{field} が配列でない"
        for field in _LIST_FIELDS
        if not isinstance(preview.get(field), list)
    )
    return problems


def request_current_environment(
    transport: EvaluationTransport,
    match_request: Mapping[str, Any],
    seed: str,
    run_index: int,
) -> ExecutionEnvironment:
    """今のサーバーの実行環境を、演習の評価APIを1試行だけ呼んで読む。

    評価APIは1試行以上を要求するため、戦闘を1回実行する。試行の結果は使わない。
    """
    body = {
        "seed": seed,
        "cases": [{"caseId": "environment", **match_request, "runIndices": [run_index]}],
    }
    raw = _post(transport, TACTICAL_EXERCISE_CONTRACT.path, body, "実行環境の取得")
    try:
        response = EvaluationResponse.model_validate(raw)
    except ValidationError as error:
        raise PreviewApiError(f"実行環境の取得: 応答を読めない: {error}") from error
    return ExecutionEnvironment(
        catalog_revision=response.catalog_revision,
        engine_revision=response.engine_revision,
        seed_derivation_version=response.seed_derivation_version,
        contract_id=TACTICAL_EXERCISE_CONTRACT.contract_id,
    )


def _post(transport: EvaluationTransport, path: str, body: dict[str, Any], label: str) -> Any:
    exchange = transport.post_json(path, body)
    failure = classify_exchange(exchange)
    if failure is not None:
        raise PreviewApiError(f"{label}: {failure.kind.value} {failure.message}", failure)
    try:
        return json.loads(exchange.body or "")
    except ValueError as error:
        raise PreviewApiError(f"{label}の応答を読めない: {error}") from error
