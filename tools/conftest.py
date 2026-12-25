"""全パッケージのテストが共有する部品。"""

import time

import pytest


@pytest.fixture
def slept(monkeypatch):
    """`time.sleep` を、`time.monotonic` だけを進める偽物に替える。待った秒数の列を返す。"""
    waits: list[float] = []
    now = time.monotonic
    monkeypatch.setattr(time, "monotonic", lambda: now() + sum(waits))
    monkeypatch.setattr(time, "sleep", waits.append)
    return waits
