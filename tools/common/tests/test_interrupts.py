"""Ctrl-C の受け取り。実行を通した確認は `test_evaluation_concurrency.py` にある。"""

import signal

import pytest

from mlgg_lab_common.evaluation.interrupts import InterruptGate


@pytest.fixture
def handle_ctrl_c():
    """このプロセスの Ctrl-C の扱いを決める。"""
    previous = signal.getsignal(signal.SIGINT)
    yield lambda handler: signal.signal(signal.SIGINT, handler)
    signal.signal(signal.SIGINT, previous)


def press():
    signal.raise_signal(signal.SIGINT)


def test_each_press_is_delivered_once_and_only_where_it_is_allowed(handle_ctrl_c):
    handle_ctrl_c(signal.default_int_handler)
    passed = []

    with InterruptGate() as gate:
        press()
        press()
        passed.append("押しても続く")
        for _ in range(2):
            with pytest.raises(KeyboardInterrupt):
                gate.check()
        gate.check()

        with pytest.raises(KeyboardInterrupt):
            gate.allow(lambda: (press(), passed.append("ここへは来ない")))

    assert passed == ["押しても続く"]


def test_a_press_during_the_delivery_waits_for_the_next_place(handle_ctrl_c):
    delivered = []

    def handler(*_):
        delivered.append(None)
        if len(delivered) == 1:
            press()
        raise KeyboardInterrupt

    handle_ctrl_c(handler)

    with InterruptGate() as gate:
        with pytest.raises(KeyboardInterrupt):
            gate.allow(press)
        assert len(delivered) == 1

        with pytest.raises(KeyboardInterrupt):
            gate.check()
        assert len(delivered) == 2


def test_a_handler_that_does_not_raise_keeps_receiving_during_the_wait(handle_ctrl_c):
    delivered = []
    handle_ctrl_c(lambda *_: delivered.append(None))
    seen = []

    def wait():
        for _ in range(2):
            press()
            seen.append(len(delivered))
        return "答え"

    with InterruptGate() as gate:
        assert gate.allow(wait) == "答え"

    assert seen == [1, 2]
