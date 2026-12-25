"""読み取りの再送。失敗の種類ごとの扱いと待ち時間を、偽の時計で確かめる。"""

import httpx
import pytest
import respx

from mlgg_lab_common.api.client import EvaluationHttpClient, HttpExchange
from mlgg_lab_common.api.preview import PreviewApiError, request_current_environment
from mlgg_lab_common.api.retry import RetryingTransport, RetryPolicy
from mlgg_lab_common.evaluation.models import ExecutionSettings
from mlgg_lab_common.inputs.catalog import CATALOG_PATH, CatalogClient, LabApiError

BASE = "http://lab.test"
PATH = "/api/v1/tactical-exercise-previews"
OK = HttpExchange(200, "{}", None, "t0", "t1")


def failed(status, code="X", retry_after=None):
    body = f'{{"error": {{"code": "{code}", "message": "m"}}}}'
    return HttpExchange(status, body, None, "t0", "t1", retry_after)


LIMITED = failed(429, "RATE_LIMIT_EXCEEDED", 10.0)
LOST = HttpExchange(None, None, "ReadTimeout: slow", "t0", "t1")


class Scripted:
    """決めた順に応答する通信の口。"""

    def __init__(self, *exchanges):
        self.exchanges = list(exchanges)
        self.sent = []

    def post_json(self, path, payload):
        self.sent.append((path, payload))
        return self.exchanges.pop(0)

    def get_json(self, path):
        return self.post_json(path, None)


def test_a_limited_request_is_resent_after_the_time_the_server_asked_for(slept, capsys):
    inner = Scripted(LIMITED, OK)
    transport = RetryingTransport(inner, RetryPolicy())

    assert transport.post_json(PATH, {"a": 1}) is OK

    assert inner.sent == [(PATH, {"a": 1})] * 2
    assert slept == [10.0]
    assert transport.waited_seconds == pytest.approx(10, abs=0.5)
    captured = capsys.readouterr()
    assert captured.out == ""
    [line] = captured.err.splitlines()
    assert "10秒" in line
    assert "429 RATE_LIMIT_EXCEEDED" in line


def test_the_notice_stays_on_one_line_for_a_long_error_page(slept, capsys):
    page = HttpExchange(429, "<html>\n<body>\nlimited\n</body>", None, "t0", "t1")

    RetryingTransport(Scripted(page, OK), RetryPolicy()).get_json(PATH)

    assert len(capsys.readouterr().err.splitlines()) == 1


@pytest.mark.parametrize(
    "failure",
    [
        failed(429),
        failed(502),
        failed(504),
        failed(503, "CAPACITY_EXCEEDED"),
        LOST,
    ],
)
def test_without_a_retry_after_the_wait_doubles_from_the_backoff(slept, failure):
    policy = RetryPolicy(max_retries=3, backoff_seconds=0.5)

    assert RetryingTransport(Scripted(*[failure] * 3, OK), policy).get_json(PATH) is OK

    assert slept == [0.5, 1.0, 2.0]


def test_the_last_failure_is_returned_when_the_retries_run_out(slept):
    inner = Scripted(LIMITED, LIMITED, LIMITED, OK)

    assert RetryingTransport(inner, RetryPolicy(max_retries=2)).get_json(PATH) is LIMITED

    assert len(inner.sent) == 3
    assert slept == [10.0, 10.0]


def test_a_success_starts_the_count_again(slept):
    transport = RetryingTransport(
        Scripted(LIMITED, LIMITED, OK, LIMITED, LIMITED, OK), RetryPolicy(max_retries=2)
    )

    assert [transport.get_json(PATH), transport.get_json(PATH)] == [OK, OK]


@pytest.mark.parametrize(
    "failure",
    [failed(400), failed(401), failed(422), failed(500), failed(503, "EXECUTION_LIMIT_EXCEEDED")],
)
def test_a_failure_that_cannot_change_is_returned_at_once(slept, failure):
    inner = Scripted(failure, OK)

    assert RetryingTransport(inner, RetryPolicy()).get_json(PATH) is failure

    assert (len(inner.sent), slept) == (1, [])


@respx.mock
@pytest.mark.parametrize(
    ("header", "seconds"),
    [
        ("10", 10.0),
        ("0", 0.0),
        (None, None),
        ("", None),
        ("-1", None),
        ("nan", None),
        ("²", None),
        ("Wed, 21 Oct 2026 07:28:00 GMT", None),
    ],
)
def test_only_a_number_of_seconds_is_read_from_the_header(header, seconds):
    headers = {} if header is None else {"Retry-After": header.encode()}
    respx.get(BASE + PATH).respond(429, headers=headers)

    with EvaluationHttpClient(BASE) as client:
        assert client.get_json(PATH).retry_after == seconds


@respx.mock
def test_the_settings_decide_how_often_a_preview_is_retried(slept):
    route = respx.get(f"{BASE}/api/v1/evaluation-environment").respond(429)
    settings = ExecutionSettings(baseUrl=BASE, maxRetries=1, retryBackoffSeconds=3)

    with (
        settings.reading_transport(access_key="k") as transport,
        pytest.raises(PreviewApiError, match="429"),
    ):
        request_current_environment(transport)

    assert (route.call_count, slept) == (2, [3.0])
    assert route.calls.last.request.headers["authorization"] == "Bearer k"


@respx.mock
def test_the_catalog_is_fetched_again_after_a_limit(slept):
    route = respx.get(BASE + CATALOG_PATH).mock(
        side_effect=[
            httpx.Response(429, headers={"Retry-After": "10"}),
            httpx.Response(200, json={"catalogRevision": "rev", "units": [], "memories": []}),
        ]
    )

    with CatalogClient(BASE) as client:
        assert client.fetch_catalog().catalog_revision == "rev"

    assert (route.call_count, slept) == (2, [10.0])


@respx.mock
def test_a_catalog_that_stays_limited_is_the_same_error_as_before(slept):
    respx.get(BASE + CATALOG_PATH).respond(
        429, json={"error": {"code": "RATE_LIMIT_EXCEEDED", "message": "slow down"}}
    )

    with (
        CatalogClient(BASE, retry=RetryPolicy(max_retries=1)) as client,
        pytest.raises(LabApiError, match="429 RATE_LIMIT_EXCEEDED: slow down"),
    ):
        client.fetch_catalog()

    assert slept == [1.0]
