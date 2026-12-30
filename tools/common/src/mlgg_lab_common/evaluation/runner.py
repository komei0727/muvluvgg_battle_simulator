"""評価の実行と再開。

    保存済み計画 → 結果の無い試行を抽出 → 上限・予算に合わせて次の要求を作る
      → 予算を確保して要求を保存 → 送信 → 応答を検証・保存 → 繰り返す

再開は同じ関数をもう一度呼ぶだけでよい。状態の正本はDBにあり、元の編成YAML・育成JSONは
読み直さない。前回の実行が送信中のまま終わった要求は放棄扱いにし（送信数には残す）、
結果の無い試行だけを同じseed・試行番号で送り直す。

どこで止まっても、止まった理由（`StopReason`）を返してDBの実行履歴にも残す。

- 再送できる失敗（通信断・混雑）は `max_retries` 回まで続けて再送する（間隔は倍々。応答に
  `Retry-After` があれば、その秒数以上待つ）。
- 入力不正・実行ガード・応答不整合・実行環境の不一致・結果の衝突は記録して止まる。
- 1件も完了しない応答が `max_consecutive_no_progress` 回続いたら止まる。
- 接続先（`target`）は実行ごとに選べる。試行の結果は接続先に依らず、Catalog・エンジンの版と
  seed・試行番号で決まるので、版が同じなら途中で替えても残りだけを送ればよい。版が違う接続先
  では、結果を保存せずに止まる。
- 送信予算が尽きたら止まる。どの経路も有限回で終わる。

接続先の `max_concurrent_requests` が2以上なら、応答を待たずに次の要求も送る。結果は変わらない。

- 実行環境が確定するまでと、再送できる失敗の後は、1件だけ送って通ることを確かめる。
- 再送できる失敗は、送信中の応答がそろうのを待ってから送り直す。同時に送った分の失敗はまとめて
  1回と数える（サーバーが止まると送信中の全件が失敗し、数えるとすぐ上限になるため）。1件も完了
  しない応答も同じ。
- 止まるときは新しい要求を出さず、送信中の応答を保存してから止まる。Ctrl-C と予期しない例外も
  同じで、その間に（もう一度）Ctrl-C を押すと待たずに止まる。

Ctrl-C は、応答か再送を待っている間と、次の要求を送る前にだけ受け取る（`InterruptGate`）。応答を
検証・保存している間に押されたら、その応答を保存してから止まる。

通信失敗・未完了・実行エラーは結果として保存しない（敗北・引き分け・スコア0へ変換しない）。
"""

from __future__ import annotations

import json
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass
from enum import StrEnum
from functools import partial

from ..api.client import (
    EvaluationTransport,
    Failure,
    FailureKind,
    HttpExchange,
    classify_exchange,
)
from ..api.contracts import (
    EvaluationRequest,
    ExecutionEnvironment,
    RequestCase,
    ResponseContractError,
    validate_response,
)
from ..api.retry import report_wait
from ..storage.repository import (
    EnvironmentMismatchError,
    EvaluationBusyError,
    EvaluationRepository,
    ResultConflictError,
)
from .batching import split_pending
from .budget import BudgetExhaustedError, Counters, remaining_runs
from .dispatch import RequestDispatcher, SentRequest
from .interrupts import InterruptGate
from .models import ApiConnection, EvaluationPlan


class StopReason(StrEnum):
    COMPLETED = "COMPLETED"
    BUDGET_EXHAUSTED = "BUDGET_EXHAUSTED"
    REQUEST_LIMIT_REACHED = "REQUEST_LIMIT_REACHED"
    RETRY_LIMIT_REACHED = "RETRY_LIMIT_REACHED"
    NO_PROGRESS_LIMIT_REACHED = "NO_PROGRESS_LIMIT_REACHED"
    INVALID_INPUT = "INVALID_INPUT"
    EXECUTION_ERROR = "EXECUTION_ERROR"
    RESPONSE_INVALID = "RESPONSE_INVALID"
    ENVIRONMENT_MISMATCH = "ENVIRONMENT_MISMATCH"
    RESULT_CONFLICT = "RESULT_CONFLICT"
    UNAUTHORIZED = "UNAUTHORIZED"
    ENDPOINT_UNAVAILABLE = "ENDPOINT_UNAVAILABLE"


_STOP_ON_FAILURE = {
    FailureKind.INVALID_INPUT: StopReason.INVALID_INPUT,
    FailureKind.ENVIRONMENT_MISMATCH: StopReason.ENVIRONMENT_MISMATCH,
    FailureKind.EXECUTION_ERROR: StopReason.EXECUTION_ERROR,
    FailureKind.UNAUTHORIZED: StopReason.UNAUTHORIZED,
    FailureKind.ENDPOINT_UNAVAILABLE: StopReason.ENDPOINT_UNAVAILABLE,
}


@dataclass(frozen=True)
class RequestProgress:
    """要求1回を終えた時点の状況。実行中の表示に使う（保存はしない）。"""

    # この実行で、応答（失敗を含む）まで終えた要求の数。
    requests: int
    counters: Counters
    # この要求で新たに保存した結果の数。失敗した要求では0。
    new_results: int
    # 失敗した要求なら分類（`FailureKind` か `RESPONSE_INVALID` 等）と内容。
    failure: str | None = None


ProgressCallback = Callable[[RequestProgress], None]


@dataclass(frozen=True)
class RunReport:
    stop_reason: StopReason
    detail: str | None
    counters: Counters
    # この実行で送った要求の数。
    requests: int


__all__ = ["EvaluationBusyError", "RequestProgress", "RunReport", "StopReason", "run_evaluation"]


def run_evaluation(
    repository: EvaluationRepository,
    transport: EvaluationTransport,
    *,
    sleep: Callable[[float], None] = time.sleep,
    max_requests: int | None = None,
    on_progress: ProgressCallback | None = None,
    max_runs_per_request: int | None = None,
    shrink_on_partial: bool = False,
    target: str | None = None,
    expected_environment: ExecutionEnvironment | None = None,
) -> RunReport:
    """実行する。同じ評価実行を別の実行が実行中なら `EvaluationBusyError`（何も送らない）。

    `target` は計画の設定にある接続先の名前で、要求の上限と履歴に使う。`transport` は同じ名前で
    作ったもの（`plan.settings.http_client(target=…)`）を渡す。

    `expected_environment` は、この評価実行の外で確定済みの実行環境。Catalog・エンジンの版は要求に
    付け、違う接続先では1試行も実行させない。乱数導出の版は要求で指定できず応答で初めて分かる
    ので、保存の前にも照合する。

    排他は送信中の要求を放棄扱いにする前に取る。後から来た実行が、動いている実行の
    要求を放棄にして同じ試行を二重に送らないようにするため。
    """
    if max_runs_per_request is not None and max_runs_per_request < 1:
        raise ValueError("要求あたりの試行数は1以上")
    with InterruptGate() as gate, repository.exclusive_run():
        return _EvaluationRun(
            repository,
            transport,
            gate,
            sleep,
            max_requests,
            on_progress,
            max_runs_per_request,
            shrink_on_partial,
            target,
            expected_environment,
        ).run()


@dataclass(frozen=True)
class _Stop:
    reason: StopReason
    detail: str | None = None


class _EvaluationRun:
    def __init__(
        self,
        repository: EvaluationRepository,
        transport: EvaluationTransport,
        gate: InterruptGate,
        sleep: Callable[[float], None],
        max_requests: int | None,
        on_progress: ProgressCallback | None,
        max_runs_per_request: int | None,
        shrink_on_partial: bool,
        target: str | None,
        expected_environment: ExecutionEnvironment | None,
    ) -> None:
        self.repository = repository
        self.gate = gate
        self.sleep = sleep
        self.max_requests = max_requests
        self.on_progress = on_progress
        self.shrink_on_partial = shrink_on_partial
        self.expected_environment = expected_environment
        self.plan = repository.load_plan()
        self.settings = self.plan.settings
        self.connection = self.settings.connection(target)
        self.max_runs_per_request = (
            self._shrunk_before(max_runs_per_request) if shrink_on_partial else max_runs_per_request
        )
        self.dispatcher = RequestDispatcher(
            transport,
            self.plan.contract.path,
            gate,
            concurrent=self.connection.max_concurrent_requests > 1,
        )
        repository.abandon_in_flight()
        self.session = repository.start_session()
        self.requests = 0
        self.answered = 0
        self.retries = 0
        self.no_progress = 0
        self.no_progress_counted = 0
        # 送り直す前に待つ秒数と、その理由。送信中の応答がそろってから待つ。
        self.pause: tuple[float, Failure] | None = None

    def _shrunk_before(self, max_runs_per_request: int | None) -> int:
        partial_sizes = (
            _next_partial_cap(attempt.completed_runs, attempt.run_count)
            for attempt in self.repository.attempts()
            if attempt.completed_runs is not None
            and attempt.completed_runs < attempt.run_count
            # 遅い接続先に合わせて縮めた数を、別の接続先へ持ち越さない。
            and attempt.base_url in (None, self.connection.base_url)
        )
        initial_cap = max_runs_per_request or self.plan.contract.default_max_runs_per_request
        return min(initial_cap, min(partial_sizes, default=initial_cap))

    def run(self) -> RunReport:
        try:
            stop = self._run()
        except BaseException as error:
            self._save_in_flight(error)
            raise
        self.repository.finish_session(self.session, stop.reason.value, stop.detail)
        return RunReport(stop.reason, stop.detail, self.repository.counters(), self.requests)

    def _run(self) -> _Stop:
        stopped: _Stop | None = None
        while True:
            blocked: _Stop | None = None
            while (
                stopped is None
                and blocked is None
                and self.pause is None
                and len(self.dispatcher) < self._concurrency()
            ):
                blocked = self._send_next()
            if len(self.dispatcher):
                settled = self._settle(*self.dispatcher.receive())
                stopped = stopped or settled
                continue
            # 送信中が無いので、送れない理由は応答を待っても変わらない。
            stop = stopped or blocked
            if stop is not None:
                return stop
            if self.pause is not None:
                seconds, failure = self.pause
                report_wait(failure, seconds, self.retries, self.settings.max_retries)
                self.gate.allow(partial(self.sleep, seconds))
                self.pause = None

    def _save_in_flight(self, cause: BaseException) -> None:
        """`cause` で止まる前に、送信中の応答を保存する。

        残して抜けると、次の実行が放棄扱いにして、サーバーで動いている試行を重ねて送る。
        """
        waiting = len(self.dispatcher)
        if waiting:
            again = "もう一度 " if isinstance(cause, KeyboardInterrupt) else ""
            print(
                f"送信中の {waiting} 要求の応答を待ってから止める"
                f"（{again}Ctrl-C を押すと待たずに止める）",
                file=sys.stderr,
                flush=True,
            )
        while len(self.dispatcher):
            try:
                self._settle(*self.dispatcher.receive())
            except Exception as error:
                # 止まる原因は `cause` なので、残りの受信を続け、ほかの例外は添えるだけにする。
                cause.add_note(f"送信中だったほかの要求の処理でも例外が起きた: {error!r}")

    def _environment(self) -> ExecutionEnvironment | None:
        """確定済みの実行環境。"""
        return self.repository.environment() or self.expected_environment

    def _concurrency(self) -> int:
        known = self._environment() is not None
        return self.connection.max_concurrent_requests if known and self.retries == 0 else 1

    def _send_next(self) -> _Stop | None:
        """次の要求を送る。送れないなら、その理由（送信中が無ければ停止理由）を返す。"""
        in_flight = self.dispatcher.trials()
        pending = [trial for trial in self.repository.pending_trials() if trial not in in_flight]
        if not pending:
            return _Stop(StopReason.COMPLETED)
        if self.max_requests is not None and self.requests >= self.max_requests:
            return _Stop(
                StopReason.REQUEST_LIMIT_REACHED, f"この実行の要求数上限 {self.max_requests}"
            )
        budget = self.plan.budget.max_submitted_runs
        remaining = remaining_runs(budget, self.repository.counters())
        if remaining == 0:
            return _Stop(
                StopReason.BUDGET_EXHAUSTED,
                f"送信予算 {budget} 試行を使い切った（未完了 {len(pending)} 試行）",
            )
        cap = min(remaining, self.max_runs_per_request or remaining)
        request = _next_request(self.plan, self._environment(), self.connection, pending, cap)
        self.gate.check()
        try:
            attempt = self.repository.reserve_attempt(
                self.session,
                request,
                target_name=self.connection.name,
                base_url=self.connection.base_url,
            )
        except BudgetExhaustedError as error:  # pragma: no cover - 直前に残りを見ている
            return _Stop(StopReason.BUDGET_EXHAUSTED, str(error))
        self.requests += 1
        self.dispatcher.send(SentRequest(attempt, request, self.no_progress_counted))
        return None

    # -- 応答の処理 --------------------------------------------------------------

    def _settle(self, sent: SentRequest, exchange: HttpExchange) -> _Stop | None:
        """応答1件を検証して保存する。実行を止める内容なら停止理由を返す。"""
        self.answered += 1
        failure = classify_exchange(exchange)
        if failure is not None:
            return self._settle_failure(sent, exchange, failure)
        if self.pause is None:
            self.retries = 0

        try:
            validated = validate_response(sent.request, json.loads(exchange.body or ""))
        except (ValueError, ResponseContractError) as error:
            self.repository.record_failure(
                sent.attempt_id, exchange, "RESPONSE_INVALID", None, str(error)
            )
            self._notify(0, f"RESPONSE_INVALID: {error}")
            return _Stop(StopReason.RESPONSE_INVALID, str(error))
        try:
            outcome = self.repository.record_success(
                sent.attempt_id,
                exchange,
                validated,
                expected_environment=self.expected_environment,
            )
        except EnvironmentMismatchError as error:
            self._notify(0, f"ENVIRONMENT_MISMATCH: {error}")
            return _Stop(
                StopReason.ENVIRONMENT_MISMATCH, _mismatch_detail(self.connection, str(error))
            )
        except ResultConflictError as error:
            self._notify(0, f"RESULT_CONFLICT: {error}")
            return _Stop(StopReason.RESULT_CONFLICT, str(error))
        self._notify(outcome.new_results)
        if self.shrink_on_partial and validated.incomplete:
            cap = _next_partial_cap(len(validated.completed), sent.request.run_count)
            # 縮める前に送った要求の応答で、上限を戻さない。
            self.max_runs_per_request = min(cap, self.max_runs_per_request or cap)

        if outcome.new_results > 0:
            self.no_progress = 0
        elif self.no_progress == 0 or sent.no_progress_counted == self.no_progress_counted:
            # 続いている間は、最後に数えた後に送った要求だけを数える。連続回数で見分けると、成功で
            # 0へ戻った前後の要求を取り違えるので、通算で比べる。
            self.no_progress += 1
            self.no_progress_counted += 1
            if self.no_progress >= self.settings.max_consecutive_no_progress:
                return _Stop(
                    StopReason.NO_PROGRESS_LIMIT_REACHED,
                    f"1件も完了しない応答が {self.no_progress} 回続いた"
                    "（要求あたりの試行数を減らすか、サーバーの期限を延ばす）",
                )
        return None

    def _settle_failure(
        self, sent: SentRequest, exchange: HttpExchange, failure: Failure
    ) -> _Stop | None:
        self.repository.record_failure(
            sent.attempt_id, exchange, failure.kind.value, failure.code, failure.message
        )
        self._notify(0, f"{failure.kind.value}: {failure.message}")
        if not failure.retryable:
            message = failure.message
            if failure.kind is FailureKind.ENVIRONMENT_MISMATCH:
                message = _mismatch_detail(self.connection, message)
            return _Stop(_STOP_ON_FAILURE[failure.kind], message)
        if self.pause is None:
            self.retries += 1
            if self.retries > self.settings.max_retries:
                return _Stop(
                    StopReason.RETRY_LIMIT_REACHED,
                    f"再送できる失敗が {self.retries} 回続いた: {failure.message}",
                )
        seconds = max(self.settings.retry_policy.backoff(self.retries), exchange.retry_after or 0)
        if self.pause is None or seconds > self.pause[0]:
            self.pause = (seconds, failure)
        return None

    def _notify(self, new_results: int, failure: str | None = None) -> None:
        if self.on_progress is not None:
            self.on_progress(
                RequestProgress(self.answered, self.repository.counters(), new_results, failure)
            )


def _mismatch_detail(connection: ApiConnection, message: str) -> str:
    return f"接続先 {connection.label} の版が違う: {message}"


def _next_partial_cap(completed: int, submitted: int) -> int:
    return max(1, completed or submitted // 2)


def _next_request(
    plan: EvaluationPlan,
    environment: ExecutionEnvironment | None,
    connection: ApiConnection,
    pending: list[tuple[str, int]],
    remaining: int,
) -> EvaluationRequest:
    settings = plan.settings
    max_cases = connection.max_cases_per_request or plan.contract.default_max_cases_per_request
    max_runs = connection.max_runs_per_request or plan.contract.default_max_runs_per_request
    batch = split_pending(pending, max_cases=max_cases, max_runs=min(max_runs, remaining))[0]
    cases = {case.case_id: case for case in plan.cases}
    return EvaluationRequest(
        contract=plan.contract,
        seed=plan.seed,
        cases=tuple(
            RequestCase(
                case_id=case_id,
                match_request=cases[case_id].match_request,
                run_indices=run_indices,
                expected_slots=cases[case_id].expected_slots,
            )
            for case_id, run_indices in batch
        ),
        # 環境が確定した後は、その環境以外では1試行も実行させない。
        expected_catalog_revision=(
            environment.catalog_revision if environment else settings.expected_catalog_revision
        ),
        expected_engine_revision=(
            environment.engine_revision if environment else settings.expected_engine_revision
        ),
    )
