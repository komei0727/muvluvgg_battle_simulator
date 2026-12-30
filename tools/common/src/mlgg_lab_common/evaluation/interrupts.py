"""Ctrl-C を受け取る場所を、途中で抜けてもよい所だけにする。

`KeyboardInterrupt` はどの行の間にも割り込む。応答の受け取りから保存までの間で割り込むと、届いた
応答を失うか、もう届かない応答を待ち続ける。そのため実行中は押された回数だけを控え、`allow` の中で
だけ例外にする。
"""

from __future__ import annotations

import signal
import threading
from collections.abc import Callable
from types import FrameType, TracebackType
from typing import Self


class InterruptGate:
    """`with` の間、Ctrl-C を `allow` の中まで遅らせる。

    受け取る前に `with` が終われば、終わった所で伝える。別の例外で終わるときは、その例外を優先する。
    Ctrl-C を無視しているプロセスと、シグナルが届かないメインスレッド以外では、何も変えない。
    """

    def __init__(self) -> None:
        self._previous: Callable[[int, FrameType | None], object] | None = None
        self._pressed = 0
        self._open = False

    def __enter__(self) -> Self:
        previous = signal.getsignal(signal.SIGINT)
        if callable(previous) and threading.current_thread() is threading.main_thread():
            self._previous = previous
            signal.signal(signal.SIGINT, self._press)
        return self

    def __exit__(
        self,
        kind: type[BaseException] | None,
        error: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        if self._previous is None:
            return
        signal.signal(signal.SIGINT, self._previous)
        if kind is None:
            self._deliver(None)

    def allow[T](self, action: Callable[[], T]) -> T:
        """`action` の間と、その前に押された Ctrl-C を受け取る。

        `action` が終わった直後にも割り込むので、戻り値は失われうる。
        """
        self._open = True
        try:
            self._deliver(None)
            return action()
        finally:
            self._open = False

    def check(self) -> None:
        """押されていれば、ここで受け取る。"""
        self.allow(lambda: None)

    def _press(self, _signal: int, frame: FrameType | None) -> None:
        self._pressed += 1
        if self._open:
            self._deliver(frame)

    def _deliver(self, frame: FrameType | None) -> None:
        while self._pressed and self._previous is not None:
            self._pressed -= 1
            # 例外で抜けると `allow` の後始末の前にも割り込めるので、伝える前に閉じる。
            self._open = False
            self._previous(signal.SIGINT, frame)
            self._open = True
