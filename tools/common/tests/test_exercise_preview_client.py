"""戦術演習の開始時点プレビューを呼ぶクライアント。失敗は分類つきの例外で返す。"""

import json

import pytest
import respx

from mlgg_lab_common.api.client import EvaluationHttpClient, FailureKind
from mlgg_lab_common.api.preview import (
    EXERCISE_PREVIEW_PATH,
    PreviewApiError,
    request_exercise_preview,
)

BASE = "http://lab.test"
MATCH = {"allyFormation": {"units": []}, "enemyFormation": {"units": []}}
REPLAY = {
    "seed": "s",
    "runIndex": 3,
    "expectedCatalogRevision": "cat-1",
    "expectedEngineRevision": "eng-1",
    "expectedSeedDerivationVersion": "MULBERRY32_FNV1A_SPLITMIX32_V1",
}
PREVIEW = {
    "schemaVersion": 1,
    "catalogRevision": "cat-1",
    "turnNumber": 1,
    "units": [],
    "actionQueue": [],
    "targetResolutions": [],
}


@respx.mock
def test_sends_the_match_request_with_the_replay_and_returns_the_preview():
    route = respx.post(f"{BASE}{EXERCISE_PREVIEW_PATH}").respond(200, json=PREVIEW)
    with EvaluationHttpClient(BASE, access_key="k") as client:
        preview = request_exercise_preview(client, MATCH, REPLAY)

    assert preview == PREVIEW
    request = route.calls.last.request
    assert request.headers["authorization"] == "Bearer k"
    assert json.loads(request.content) == MATCH | {"replay": REPLAY}


@respx.mock
def test_omits_the_replay_when_none_is_given():
    route = respx.post(f"{BASE}{EXERCISE_PREVIEW_PATH}").respond(200, json=PREVIEW)
    with EvaluationHttpClient(BASE) as client:
        request_exercise_preview(client, MATCH, None)

    assert json.loads(route.calls.last.request.content) == MATCH


@pytest.mark.parametrize(
    ("status", "body", "kind"),
    [
        (
            422,
            {
                "error": {
                    "code": "INVALID_COMMAND",
                    "message": "m",
                    "violations": [{"path": "/replay/expectedEngineRevision"}],
                }
            },
            FailureKind.ENVIRONMENT_MISMATCH,
        ),
        (
            404,
            {"error": {"code": "ENDPOINT_DISABLED", "message": "m"}},
            FailureKind.ENDPOINT_UNAVAILABLE,
        ),
        (401, {"error": {"code": "UNAUTHORIZED", "message": "m"}}, FailureKind.UNAUTHORIZED),
    ],
)
@respx.mock
def test_a_failed_exchange_raises_with_its_classification(status, body, kind):
    respx.post(f"{BASE}{EXERCISE_PREVIEW_PATH}").respond(status, json=body)
    with EvaluationHttpClient(BASE) as client, pytest.raises(PreviewApiError) as caught:
        request_exercise_preview(client, MATCH, REPLAY)

    assert caught.value.failure.kind is kind


@pytest.mark.parametrize(
    "body",
    [
        PREVIEW | {"schemaVersion": 2},
        {key: value for key, value in PREVIEW.items() if key != "actionQueue"},
        PREVIEW | {"units": {}},
    ],
)
@respx.mock
def test_an_unreadable_preview_is_rejected(body):
    respx.post(f"{BASE}{EXERCISE_PREVIEW_PATH}").respond(200, json=body)
    with EvaluationHttpClient(BASE) as client, pytest.raises(PreviewApiError) as caught:
        request_exercise_preview(client, MATCH, None)

    assert caught.value.failure is None
