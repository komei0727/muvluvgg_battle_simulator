"""要求の送信。応答を、返ってきた順に1件ずつ呼び出し元のスレッドへ渡す。

並べるのはHTTPの送受信だけにする。予算の確保・応答の検証・DBへの保存は、呼び出し元のスレッドだけで
行う（SQLiteの接続はスレッドをまたげず、予算は送る前に確保した順に数えるため）。
"""

from __future__ import annotations

import threading
from dataclasses import dataclass
from queue import SimpleQueue

from ..api.client import EvaluationTransport, HttpExchange
from ..api.contracts import EvaluationRequest


@dataclass(frozen=True)
class SentRequest:
    attempt_id: int
    request: EvaluationRequest
    # 送った時点での、1件も完了しない応答の連続回数。
    no_progress: int


class RequestDispatcher:
    """`concurrent=False` なら、`receive` が呼び出し元のスレッドで1件ずつ送る。"""

    def __init__(self, transport: EvaluationTransport, path: str, *, concurrent: bool) -> None:
        self._transport = transport
        self._path = path
        self._concurrent = concurrent
        self._answers: SimpleQueue[tuple[SentRequest, HttpExchange | BaseException]] = SimpleQueue()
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
        if not self._concurrent:
            self._in_flight[sent.attempt_id] = sent
            return
        # 応答を待たずに止める（2回目の Ctrl-C）とき、プロセスの終了を待たせないよう daemon にする。
        thread = threading.Thread(target=self._exchange, args=(sent,), daemon=True)
        try:
            # 先に登録する。始めた後にすると、その間の中断で、送った要求の応答を待たずに止まる。
            self._in_flight[sent.attempt_id] = sent
            thread.start()
        except BaseException:
            if thread.ident is None:
                # 始まっていないなら応答は来ない。待ち続けないように外す。
                self._in_flight.pop(sent.attempt_id, None)
            raise

    def receive(self) -> tuple[SentRequest, HttpExchange]:
        """次に返ってきた応答を待つ。送信中の例外は、ここで呼び出し元へ伝える。"""
        if not self._concurrent:
            _, sent = self._in_flight.popitem()
            return sent, self._transport.post_json(self._path, sent.request.body())
        sent, answer = self._answers.get()
        self._in_flight.pop(sent.attempt_id, None)
        if isinstance(answer, BaseException):
            raise answer
        return sent, answer

    def _exchange(self, sent: SentRequest) -> None:
        answer: HttpExchange | BaseException
        try:
            answer = self._transport.post_json(self._path, sent.request.body())
        except BaseException as error:
            answer = error
        self._answers.put((sent, answer))
