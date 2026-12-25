"""再送できる失敗（通信断・混雑）のとき、待って同じ要求を送り直す。

`RetryingTransport` は、送り直しても結果が変わらない読み取り（開始時点プレビュー・能力値の
プレビュー・実行環境・Catalog・詳細再生）のためにある。評価の送信には使わない。1回ごとに
送信予算と履歴へ数える必要があり、`evaluation.runner` が自分で再送する。
"""

from __future__ import annotations

import sys
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from .client import EvaluationTransport, Failure, HttpExchange, classify_exchange

_REASON_LENGTH = 200


@dataclass(frozen=True)
class RetryPolicy:
    # 再送できる失敗が連続してよい回数。成功した要求で数え直す。
    max_retries: int = 3
    # サーバーが待ち時間を指定しないときの、最初の間隔。続けて失敗するたびに倍にする。
    backoff_seconds: float = 1.0

    def backoff(self, retry: int) -> float:
        """`retry` 回目（1始まり）の再送の前に待つ秒数。"""
        return self.backoff_seconds * 2 ** (retry - 1)


def report_wait(failure: Failure, seconds: float, retry: int, max_retries: int) -> None:
    """待つことを標準エラーへ1行で知らせる。標準出力の表・JSONには混ぜない。"""
    # 中継サーバーのエラーページは複数行のHTMLのことがある。
    reason = " ".join(failure.message.split())[:_REASON_LENGTH]
    print(
        f"{seconds:g}秒待って送り直す（{retry}/{max_retries}回目）: {reason}",
        file=sys.stderr,
        flush=True,
    )


class RetryingTransport(EvaluationTransport):
    """`inner` へ送り、再送できる失敗なら待って送り直す。上限を超えたら最後の失敗を返す。"""

    def __init__(self, inner: EvaluationTransport, policy: RetryPolicy) -> None:
        self._inner = inner
        self._policy = policy
        # 再送のために待った時間の合計。計算の時間の上限から除くために使う。
        self.waited_seconds = 0.0

    def post_json(self, path: str, payload: dict[str, Any]) -> HttpExchange:
        return self._send(lambda: self._inner.post_json(path, payload))

    def get_json(self, path: str) -> HttpExchange:
        return self._send(lambda: self._inner.get_json(path))

    def _send(self, send: Callable[[], HttpExchange]) -> HttpExchange:
        retry = 0
        while True:
            exchange = send()
            failure = classify_exchange(exchange)
            if failure is None or not failure.retryable or retry >= self._policy.max_retries:
                return exchange
            retry += 1
            seconds = exchange.retry_after
            if seconds is None:
                seconds = self._policy.backoff(retry)
            report_wait(failure, seconds, retry, self._policy.max_retries)
            started = time.monotonic()
            time.sleep(seconds)
            self.waited_seconds += time.monotonic() - started
