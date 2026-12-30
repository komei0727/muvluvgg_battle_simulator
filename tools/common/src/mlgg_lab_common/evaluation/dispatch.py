"""要求の送信。応答を、返ってきた順に1件ずつ呼び出し元のスレッドへ渡す。

並べるのはHTTPの送受信だけにする。予算の確保・応答の検証・DBへの保存は、呼び出し元のスレッドだけで
行う（SQLiteの接続はスレッドをまたげず、予算は送る前に確保した順に数えるため）。
"""

from __future__ import annotations

import threading
from collections import deque
from dataclasses import dataclass
from queue import SimpleQueue

from ..api.client import EvaluationTransport, HttpExchange
from ..api.contracts import EvaluationRequest
from .interrupts import InterruptGate


@dataclass(frozen=True)
class SentRequest:
    attempt_id: int
    request: EvaluationRequest
    # 送った時点までに、1件も完了しない応答を数えた回数（成功しても0へ戻さない通算）。
    no_progress_counted: int


class RequestDispatcher:
    """`concurrent=False` なら、`receive` が呼び出し元のスレッドで1件ずつ送る。

    Ctrl-C は `gate` を通して、応答を待っている間にだけ受け取る。1件ずつ送るときは、その要求をやめて
    止まる（応答は受け取れない）。
    """

    def __init__(
        self,
        transport: EvaluationTransport,
        path: str,
        gate: InterruptGate,
        *,
        concurrent: bool,
    ) -> None:
        self._transport = transport
        self._path = path
        self._gate = gate
        self._concurrent = concurrent
        self._answers: deque[tuple[SentRequest, HttpExchange | BaseException]] = deque()
        # 応答が増えた知らせ。待っている間の中断で知らせを失っても、応答は `_answers` に残る。
        self._arrivals: SimpleQueue[None] = SimpleQueue()
        self._in_flight: dict[int, SentRequest] = {}

    def __len__(self) -> int:
        return len(self._in_flight)

    def trials(self) -> set[tuple[str, int]]:
        """応答を待っている試行。"""
        return {
            (case.case_id, run_index)
            for sent in self._in_flight.values()
            for case in sent.request.cases
            for run_index in case.run_indices
        }

    def send(self, sent: SentRequest) -> None:
        if self._concurrent:
            # 応答を待たずに止めるとき、プロセスの終了を待たせないよう daemon にする。
            threading.Thread(target=self._exchange, args=(sent,), daemon=True).start()
        # スレッドを始められなければ登録しない。来ない応答を待ち続けるため。
        self._in_flight[sent.attempt_id] = sent

    def receive(self) -> tuple[SentRequest, HttpExchange]:
        """次に返ってきた応答を待つ。送信中の例外は、ここで呼び出し元へ伝える。"""
        if not self._concurrent:
            _, sent = self._in_flight.popitem()
            return sent, self._gate.allow(
                lambda: self._transport.post_json(self._path, sent.request.body())
            )
        while not self._answers:
            self._gate.allow(self._arrivals.get)
        sent, answer = self._answers.popleft()
        del self._in_flight[sent.attempt_id]
        if isinstance(answer, BaseException):
            raise answer
        return sent, answer

    def _exchange(self, sent: SentRequest) -> None:
        answer: HttpExchange | BaseException
        try:
            answer = self._transport.post_json(self._path, sent.request.body())
        except BaseException as error:
            answer = error
        self._answers.append((sent, answer))
        self._arrivals.put(None)
