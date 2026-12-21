"""戦術演習の開始時点プレビューを呼ぶクライアント。失敗は分類つきの例外で返す。"""

import json

import pytest
import respx

from mlgg_lab_common.api.client import EvaluationHttpClient, FailureKind
from mlgg_lab_common.api.contracts import TACTICAL_EXERCISE_CONTRACT, ExecutionEnvironment
from mlgg_lab_common.api.preview import (
    EXERCISE_PREVIEW_PATH,
    PreviewApiError,
    request_current_environment,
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


EVALUATION = {
    "schemaVersion": 1,
    "seed": "s",
    "seedDerivationVersion": "MULBERRY32_FNV1A_SPLITMIX32_V1",
    "catalogRevision": "cat-2",
    "engineRevision": "eng-2",
    "requestedRuns": 1,
    "completedRuns": 1,
    "partial": False,
    "cases": [{"caseId": "environment", "runs": [{"runIndex": 3}], "incompleteRunIndices": []}],
}


@respx.mock
def test_reads_the_current_environment_from_a_single_seeded_evaluation_run():
    route = respx.post(f"{BASE}{TACTICAL_EXERCISE_CONTRACT.path}").respond(200, json=EVALUATION)
    with EvaluationHttpClient(BASE) as client:
        environment = request_current_environment(client, MATCH, "s", 3)

    assert environment == ExecutionEnvironment(
        catalog_revision="cat-2",
        engine_revision="eng-2",
        seed_derivation_version="MULBERRY32_FNV1A_SPLITMIX32_V1",
        contract_id=TACTICAL_EXERCISE_CONTRACT.contract_id,
    )
    assert json.loads(route.calls.last.request.content) == {
        "seed": "s",
        "cases": [{"caseId": "environment", **MATCH, "runIndices": [3]}],
    }


@respx.mock
def test_a_failed_environment_lookup_raises_with_its_classification():
    respx.post(f"{BASE}{TACTICAL_EXERCISE_CONTRACT.path}").respond(
        404, json={"error": {"code": "ENDPOINT_DISABLED", "message": "disabled"}}
    )
    with EvaluationHttpClient(BASE) as client, pytest.raises(PreviewApiError) as raised:
        request_current_environment(client, MATCH, "s", 3)

    assert raised.value.failure is not None
    assert raised.value.failure.kind is FailureKind.ENDPOINT_UNAVAILABLE


@respx.mock
def test_an_unreadable_environment_lookup_raises():
    respx.post(f"{BASE}{TACTICAL_EXERCISE_CONTRACT.path}").respond(200, json={"cases": []})
    with EvaluationHttpClient(BASE) as client, pytest.raises(PreviewApiError):
        request_current_environment(client, MATCH, "s", 3)
