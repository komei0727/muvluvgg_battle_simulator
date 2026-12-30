"""試行計画・実行設定・予算の値型。"""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Annotated, Any

import httpx
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PositiveFloat,
    PositiveInt,
    StringConstraints,
    field_validator,
    model_validator,
)

from ..api.client import DEFAULT_TIMEOUT_SECONDS, EvaluationHttpClient
from ..api.contracts import ExpectedSlot, FormatContract
from ..api.retry import RetryingTransport, RetryPolicy
from ..inputs.catalog import Catalog, CatalogClient
from ..models.formation import ConfigError

# 計画（`EvaluationPlan`）の保存形式。DBの保存形式（`storage.migrations`）とは別に数える。
PLAN_FORMAT_VERSION = 1
DEFAULT_BASE_URL = "http://localhost:3000"
# `targets` を書いて `defaultTarget` を省いたときに使う接続先の名前。
DEFAULT_TARGET = "local"
# HTTPクライアントが同時に開く接続の上限（httpx の既定値）。超えた要求は接続の空きを待つだけで、
# そのまま時間切れになり得る。
MAX_CONCURRENT_REQUESTS = 100
ConcurrentRequests = Annotated[int, Field(ge=1, le=MAX_CONCURRENT_REQUESTS)]
TargetName = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")]


class _Settings(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True, frozen=True)


def _check_base_url(value: str) -> str:
    # 接続先は計画に保存されて resume でも書き換えられないので、保存前に確かめる。
    # 送信時（HTTPクライアントの生成時）に初めて壊れていると分かっても直せない。
    try:
        url = httpx.URL(value)
        url.port  # noqa: B018 - 不正なポートはここで InvalidURL になる
    except (httpx.InvalidURL, TypeError) as error:
        raise ValueError(f"baseUrl {value!r} はURLとして読めない: {error}") from error
    if url.scheme not in ("http", "https") or not url.host:
        raise ValueError(f"baseUrl {value!r} は http(s)://<ホスト>[:<ポート>] で書く")
    return value


class ApiTarget(_Settings):
    """名前付きの接続先1つ。`max*` の `None` は、その形式の契約の既定値。"""

    base_url: str = Field(alias="baseUrl")
    max_cases_per_request: PositiveInt | None = Field(default=None, alias="maxCasesPerRequest")
    max_runs_per_request: PositiveInt | None = Field(default=None, alias="maxRunsPerRequest")
    max_concurrent_requests: ConcurrentRequests = Field(default=1, alias="maxConcurrentRequests")
    timeout_seconds: PositiveFloat = Field(default=DEFAULT_TIMEOUT_SECONDS, alias="timeoutSeconds")
    # キーを要らない接続先へ渡さないよう、書いた接続先にだけ送る。
    send_access_key: bool = Field(default=False, alias="sendAccessKey")

    @field_validator("base_url")
    @classmethod
    def _base_url_is_an_http_origin(cls, value: str) -> str:
        return _check_base_url(value)


@dataclass(frozen=True)
class ApiConnection:
    """コマンドの1回の実行で使う接続先。`ExecutionSettings.connection` で選ぶ。"""

    # 設定の `targets` の名前。`baseUrl` を直接書いた設定では `None`。
    name: str | None
    base_url: str
    max_cases_per_request: int | None
    max_runs_per_request: int | None
    # 応答を待たずに重ねて送ってよい要求の数。1なら1件ずつ送る。
    max_concurrent_requests: int
    timeout_seconds: float
    send_access_key: bool
    retry_policy: RetryPolicy

    @property
    def label(self) -> str:
        return self.base_url if self.name is None else f"{self.name}（{self.base_url}）"

    def access_key(self, configured: str | None) -> str | None:
        """この接続先へ送ってよいアクセスキー。送らない接続先では `None`。"""
        return configured if self.send_access_key else None

    def http_client(self, *, access_key: str | None = None) -> EvaluationHttpClient:
        """アクセスキーは秘密値なので計画・DBへ保存せず、実行のたびに渡す。"""
        return EvaluationHttpClient(
            self.base_url,
            timeout_seconds=self.timeout_seconds,
            access_key=self.access_key(access_key),
        )

    def fetch_catalog(self, *, access_key: str | None = None) -> Catalog:
        with CatalogClient(
            self.base_url,
            timeout_seconds=self.timeout_seconds,
            access_key=self.access_key(access_key),
            retry=self.retry_policy,
        ) as client:
            return client.fetch_catalog()


class ExecutionSettings(_Settings):
    """接続先・要求の上限・再送の方針。

    接続先は、名前付きで `targets` に並べるか、1つだけを直接（`baseUrl` など）書く。どちらかの
    書き方だけを使い、実行時に `connection` で1つに決める。

    要求あたりの上限はAPIの配備設定（`*_EVALUATION_MAX_CASES` 等）で変わり、形式ごとにも
    違う。`None` は「その形式の契約の既定値」を意味し、計画の作成時に確定する。
    """

    base_url: str | None = Field(
        default=None, alias="baseUrl", description=f"省略時は {DEFAULT_BASE_URL}"
    )
    max_cases_per_request: PositiveInt | None = Field(default=None, alias="maxCasesPerRequest")
    max_runs_per_request: PositiveInt | None = Field(default=None, alias="maxRunsPerRequest")
    max_concurrent_requests: ConcurrentRequests | None = Field(
        default=None, alias="maxConcurrentRequests", description="省略時は1（1件ずつ送る）"
    )
    timeout_seconds: PositiveFloat | None = Field(
        default=None, alias="timeoutSeconds", description=f"省略時は {DEFAULT_TIMEOUT_SECONDS:g}秒"
    )
    default_target: TargetName | None = Field(
        default=None, alias="defaultTarget", description=f"省略時は {DEFAULT_TARGET}"
    )
    targets: dict[TargetName, ApiTarget] | None = None
    # 再送できる失敗（通信断・混雑）が連続してよい回数。成功した要求で数え直す。
    max_retries: int = Field(default=3, ge=0, alias="maxRetries")
    retry_backoff_seconds: float = Field(default=1.0, ge=0, alias="retryBackoffSeconds")
    # 1件も完了しない応答（期限到達の部分応答）が連続してよい回数。
    max_consecutive_no_progress: PositiveInt = Field(default=3, alias="maxConsecutiveNoProgress")
    # 実行環境を初回から固定したいときに指定する。省略すると最初の応答で確定する。
    expected_catalog_revision: str | None = Field(default=None, alias="expectedCatalogRevision")
    expected_engine_revision: str | None = Field(default=None, alias="expectedEngineRevision")

    @field_validator("base_url")
    @classmethod
    def _base_url_is_an_http_origin(cls, value: str | None) -> str | None:
        return None if value is None else _check_base_url(value)

    @model_validator(mode="after")
    def _one_way_to_write_the_connection(self) -> ExecutionSettings:
        if self.targets is None:
            if self.default_target is not None:
                raise ValueError("defaultTarget は targets と一緒に書く")
            return self
        direct = [
            alias
            for alias, value in (
                ("baseUrl", self.base_url),
                ("maxCasesPerRequest", self.max_cases_per_request),
                ("maxRunsPerRequest", self.max_runs_per_request),
                ("maxConcurrentRequests", self.max_concurrent_requests),
                ("timeoutSeconds", self.timeout_seconds),
            )
            if value is not None
        ]
        if direct:
            raise ValueError(
                f"targets を書いたら {', '.join(direct)} は接続先ごとに targets の中へ書く"
            )
        if not self.targets:
            raise ValueError("targets に接続先を1つ以上書く")
        if self.default_target is None and DEFAULT_TARGET not in self.targets:
            raise ValueError(
                f"targets に {DEFAULT_TARGET} が無い。省略時に使う接続先を defaultTarget に書く"
            )
        if self.default_target is not None and self.default_target not in self.targets:
            raise ValueError(
                f"defaultTarget {self.default_target} が targets に無い"
                f"（あるのは {', '.join(self.targets)}）"
            )
        return self

    @property
    def retry_policy(self) -> RetryPolicy:
        return RetryPolicy(self.max_retries, self.retry_backoff_seconds)

    def connection(self, target: str | None = None) -> ApiConnection:
        """使う接続先を決める。`target` を省くと `defaultTarget`、無ければ直接書いた接続先。"""
        if self.targets is None:
            if target is not None:
                raise ConfigError(
                    f"接続先 {target!r} を選べない: この設定には名前付きの接続先"
                    "（execution.api.targets、評価設定では api.targets）が無い。"
                    "--target を付けなければ、保存された接続先"
                    f"（{self.base_url or DEFAULT_BASE_URL}）を使う"
                )
            # キーを送るかを書けない形なので、これまでどおり渡されたキーを送る。
            chosen = ApiTarget(
                base_url=self.base_url or DEFAULT_BASE_URL,
                max_cases_per_request=self.max_cases_per_request,
                max_runs_per_request=self.max_runs_per_request,
                max_concurrent_requests=self.max_concurrent_requests or 1,
                timeout_seconds=self.timeout_seconds or DEFAULT_TIMEOUT_SECONDS,
                send_access_key=True,
            )
            name = None
        else:
            name = target if target is not None else self.default_target or DEFAULT_TARGET
            if name not in self.targets:
                raise ConfigError(
                    f"接続先 {name!r} が設定に無い（あるのは {', '.join(self.targets)}）"
                )
            chosen = self.targets[name]
        return ApiConnection(
            name=name,
            base_url=chosen.base_url,
            max_cases_per_request=chosen.max_cases_per_request,
            max_runs_per_request=chosen.max_runs_per_request,
            max_concurrent_requests=chosen.max_concurrent_requests,
            timeout_seconds=chosen.timeout_seconds,
            send_access_key=chosen.send_access_key,
            retry_policy=self.retry_policy,
        )

    def http_client(
        self, *, access_key: str | None = None, target: str | None = None
    ) -> EvaluationHttpClient:
        """選んだ接続先のURL・タイムアウトで評価APIのクライアントを作る。"""
        return self.connection(target).http_client(access_key=access_key)

    @contextmanager
    def reading_transport(
        self, *, access_key: str | None = None, target: str | None = None
    ) -> Iterator[RetryingTransport]:
        """プレビュー・詳細再生などの読み取り用。混雑・通信断なら待って送り直す。"""
        with self.http_client(access_key=access_key, target=target) as client:
            yield RetryingTransport(client, self.retry_policy)

    def fetch_catalog(self, *, access_key: str | None = None, target: str | None = None) -> Catalog:
        """選んだ接続先の Catalog。失敗は `LabApiError`。"""
        return self.connection(target).fetch_catalog(access_key=access_key)

    def pinned_to(self, catalog: Catalog) -> ExecutionSettings:
        """入力の解決に使った Catalog の版を、最初の要求から求める。

        実行環境は最初の応答で確定するので、固定しないと、解決してから最初の応答までに
        変わった Catalog の結果を受け入れてしまう。
        """
        expected = self.expected_catalog_revision
        if expected is not None and expected != catalog.catalog_revision:
            raise ConfigError(
                f"expectedCatalogRevision（{expected}）が、取得した Catalog"
                f"（{catalog.catalog_revision}）と一致しない"
            )
        return self.model_copy(update={"expected_catalog_revision": catalog.catalog_revision})

    def resolved_for(self, contract: FormatContract) -> ExecutionSettings:
        """省略した値を既定値で埋める。計画だけを見れば、どう送るかが決まるようにする。"""

        def limits(source: ExecutionSettings | ApiTarget) -> Mapping[str, Any]:
            return {
                "max_cases_per_request": source.max_cases_per_request
                or contract.default_max_cases_per_request,
                "max_runs_per_request": source.max_runs_per_request
                or contract.default_max_runs_per_request,
            }

        if self.targets is not None:
            targets = {
                name: target.model_copy(update=limits(target))
                for name, target in self.targets.items()
            }
            return self.model_copy(update={"targets": targets})
        return self.model_copy(
            update={
                "base_url": self.base_url or DEFAULT_BASE_URL,
                "timeout_seconds": self.timeout_seconds or DEFAULT_TIMEOUT_SECONDS,
                "max_concurrent_requests": self.max_concurrent_requests or 1,
                **limits(self),
            }
        )


class Budget(_Settings):
    """送信してよい試行数（再送を含む）の上限。"""

    max_submitted_runs: PositiveInt = Field(alias="maxSubmittedRuns")


@dataclass(frozen=True)
class PlannedCase:
    case_id: str
    # 解決済み入力のJSON（`ResolvedInput` の保存形式、`schemaVersion` 付き）。由来情報も持つ。
    input_snapshot: dict[str, Any]
    # 実際に送る対戦条件（`caseId` / `runIndices` を除く）。再開時はこれだけを送る。
    match_request: dict[str, Any]
    expected_slots: tuple[ExpectedSlot, ...]
    run_indices: tuple[int, ...]
    match_fingerprint: str


@dataclass(frozen=True)
class EvaluationPlan:
    evaluation_id: str
    contract: FormatContract
    seed: str
    settings: ExecutionSettings
    budget: Budget
    cases: tuple[PlannedCase, ...]
    created_at: str

    @property
    def planned_runs(self) -> int:
        return sum(len(case.run_indices) for case in self.cases)
