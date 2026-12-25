"""呼び出しの制限（429）に当たっても、探索のコマンドは待って続きから進む。"""

import json

import pytest

from rate_limit import limit
from stat_search_engine import CRIT, SPEED_A, init, invoke, order

GEARS = {"UNIT_OUT": [SPEED_A, SPEED_A, SPEED_A, CRIT]}
B_FIRST = {"statOrder": [order("UNIT_B", "UNIT_A")]}


def proposals(count):
    """B を前に出すギアを付けた案。偶数番は制約を満たさない。"""
    return [
        {
            "parent": "team",
            "label": f"案{number}",
            "operations": [
                {
                    "kind": "setGears",
                    "index": 1 if number % 2 else 2,
                    "gears": [SPEED_A] * (number // 2 + 1),
                }
            ],
        }
        for number in range(1, count + 1)
    ]


COMMANDS = {
    "propose": (["-"], proposals(5), 1),
    "repair": (["-", "--format", "json"], proposals(4), 0),
    "stat-plans": (["--parent", "team", "--format", "json"], None, 0),
}


def run(directory, name, *flags):
    args, payload, code = COMMANDS[name]
    return invoke("search", name, directory, *args, *flags, payload=payload, code=code)


@pytest.mark.parametrize("name", COMMANDS)
def test_a_limited_command_returns_what_it_returns_without_the_limit(tmp_path, api, slept, name):
    expected = run(init(tmp_path / "free", GEARS, **B_FIRST), name)
    directory = init(tmp_path / "limited", GEARS, **B_FIRST)
    assert slept == []
    refused = limit(api)

    # 待ち時間（1回10秒）を数えると、この上限では調べ切れない。
    flags = () if name == "propose" else ("--time-limit", "5")
    result = run(directory, name, *flags)

    assert json.loads(result.stdout) == json.loads(expected.stdout)
    assert len(refused) >= 2
    assert slept == [10.0] * len(refused)
    assert result.stderr.count("10秒") == len(refused)


def test_a_limit_that_does_not_lift_stops_with_nothing_registered(tmp_path, api, slept):
    directory = init(tmp_path, GEARS, settings="", **B_FIRST)
    before = invoke("search", "candidates", directory).stdout
    limit(api, every=1)

    result = invoke("search", "propose", directory, "-", payload=proposals(1), code=1)

    assert slept == [10.0] * 3
    assert "429 RATE_LIMIT_EXCEEDED" in result.stderr.splitlines()[-1]
    assert invoke("search", "candidates", directory).stdout == before


def test_creating_a_search_waits_for_the_limit(tmp_path, api, slept):
    refused = limit(api, every=2)

    init(tmp_path, GEARS, **B_FIRST)

    assert refused
    assert slept == [10.0] * len(refused)
