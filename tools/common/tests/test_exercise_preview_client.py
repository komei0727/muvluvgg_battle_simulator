"""戦術演習の開始時点プレビューを呼ぶクライアント。失敗は分類つきの例外で返す。"""

import json

import pytest
import respx

from mlgg_lab_common.api.client import EvaluationHttpClient, FailureKind
from mlgg_lab_common.api.contracts import TACTICAL_EXERCISE_CONTRACT, ExecutionEnvironment
from mlgg_lab_common.api.preview import (
    EVALUATION_ENVIRONMENT_PATH,
    EXERCISE_PREVIEW_PATH,
    FORMATION_STAT_PREVIEW_PATH,
    PreviewApiError,
    request_current_environment,
    request_exercise_preview,
    request_exercise_start_stats,
    request_formation_start_stats,
)
from mlgg_lab_common.models import FormationSpec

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


ENVIRONMENT = {
    "catalogRevision": "cat-2",
    "engineRevision": "eng-2",
    "seedDerivationVersion": "MULBERRY32_FNV1A_SPLITMIX32_V1",
}


@respx.mock
def test_reads_the_current_environment_without_running_a_battle():
    route = respx.get(f"{BASE}{EVALUATION_ENVIRONMENT_PATH}").respond(200, json=ENVIRONMENT)
    with EvaluationHttpClient(BASE, access_key="k") as client:
        environment = request_current_environment(client)

    assert environment == ExecutionEnvironment(
        catalog_revision="cat-2",
        engine_revision="eng-2",
        seed_derivation_version="MULBERRY32_FNV1A_SPLITMIX32_V1",
        contract_id=TACTICAL_EXERCISE_CONTRACT.contract_id,
    )
    assert route.calls.last.request.headers["authorization"] == "Bearer k"


@respx.mock
def test_a_failed_environment_lookup_raises_with_its_classification():
    respx.get(f"{BASE}{EVALUATION_ENVIRONMENT_PATH}").respond(
        404, json={"error": {"code": "ENDPOINT_DISABLED", "message": "disabled"}}
    )
    with EvaluationHttpClient(BASE) as client, pytest.raises(PreviewApiError) as raised:
        request_current_environment(client)

    assert raised.value.failure is not None
    assert raised.value.failure.kind is FailureKind.ENDPOINT_UNAVAILABLE


@respx.mock
def test_an_unreadable_environment_lookup_raises():
    respx.get(f"{BASE}{EVALUATION_ENVIRONMENT_PATH}").respond(
        200, json={"catalogRevision": "cat-2"}
    )
    with EvaluationHttpClient(BASE) as client, pytest.raises(PreviewApiError):
        request_current_environment(client)


STATS = {
    "schemaVersion": 1,
    "catalogRevision": "cat-1",
    "units": [{"side": "ALLY", "unitDefinitionId": "UNIT_A", "maximumHp": 1, "combatStats": {}}],
}


@respx.mock
def test_reads_the_start_stats_of_an_exercise_formation():
    route = respx.post(f"{BASE}{FORMATION_STAT_PREVIEW_PATH}").respond(200, json=STATS)
    with EvaluationHttpClient(BASE, access_key="k") as client:
        units = request_exercise_start_stats(client, MATCH)

    assert units == STATS["units"]
    # 演習の敵を含む編成は、演習の編成プールで検証させる。
    assert json.loads(route.calls.last.request.content) == MATCH | {"mode": "TACTICAL_EXERCISE"}


@respx.mock
def test_reads_the_start_stats_of_one_formation_without_an_opponent():
    route = respx.post(f"{BASE}{FORMATION_STAT_PREVIEW_PATH}").respond(200, json=STATS)
    unit = {"unitDefinitionId": "UNIT_A", "position": {"column": 0, "row": "FRONT"}}
    with EvaluationHttpClient(BASE) as client:
        units = request_formation_start_stats(client, FormationSpec(units=[unit]))

    assert units == STATS["units"]
    assert json.loads(route.calls.last.request.content) == {
        "allyFormation": {"units": [unit], "memoryDefinitionIds": []},
        "enemyFormation": {"units": [], "memoryDefinitionIds": []},
    }


@pytest.mark.parametrize("body", [STATS | {"schemaVersion": 2}, STATS | {"units": None}, []])
@respx.mock
def test_unreadable_start_stats_are_rejected(body):
    respx.post(f"{BASE}{FORMATION_STAT_PREVIEW_PATH}").respond(200, json=body)
    with EvaluationHttpClient(BASE) as client, pytest.raises(PreviewApiError):
        request_exercise_start_stats(client, MATCH)
