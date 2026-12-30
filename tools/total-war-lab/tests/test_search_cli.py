"""`total-war-lab search` と `compare`。起点の評価から案の比較まで、コマンドだけで進める。"""

import json
import sqlite3
from contextlib import closing
from pathlib import Path

import pytest
import respx
from total_war_search import SWAP, WinServer, change, invoke, run, serve, write_config

STRONG = {"UNIT_A": 0, "UNIT_B": 9, "UNIT_D": 1, "UNIT_E": 5, "UNIT_F": 1}


@pytest.fixture
def api():
    with respx.mock:
        yield


def init(tmp_path, **changes):
    return invoke("search", "init", write_config(tmp_path, **changes), "--id", "s")["searchDir"]


def compare(directory, *extra):
    return invoke("compare", directory, "--baseline", "team", "--format", "json", *extra)


def test_a_search_goes_from_the_start_to_the_comparison(tmp_path, api):
    server = serve(WinServer(STRONG))
    directory = init(tmp_path)

    plan = invoke(
        "search", "plan", directory, "--candidate", "team", "--proposals", "-",
        "--runs", "8", "--format", "json", payload=SWAP,
    )  # fmt: skip
    # 2候補 × 8試行 × 相手2組 × 両陣営。確認試行は1候補と起点の8試行ずつ。
    assert (plan["screening"]["plannedRuns"], plan["confirmation"]["plannedRuns"]) == (64, 64)

    [entry] = invoke("search", "propose", directory, "-", payload=SWAP)["proposals"]
    command = {"id": "r1", "candidateIds": ["team", "swapped"], "runs": 8}
    done = invoke("search", "round", directory, "-", payload=command)
    assert done["budget"]["submitted"] == server.executed_runs == 64

    result = compare(directory)
    [row] = result["comparisons"]
    assert (row["candidateId"], row["pairedRuns"]) == (entry["candidateId"], 8)
    # 起点は両方の相手に負け、入れ替えた並びは両方に勝つ。
    assert (row["winRate"]["baseline"], row["winRate"]["candidate"]) == (0.0, 1.0)
    assert row["winRate"]["delta"] == 1.0
    assert row["winRate"]["confidenceInterval95"][0] > 0
    assert result["opponents"] == [{"id": "rival", "weight": 3.0}, {"id": "weak", "weight": 1.0}]
    assert result["battlesPerRun"] == 4

    # 確認試行は別の seed で送る。
    confirm = command | {"id": "c1", "phase": "confirmation"}
    invoke("search", "round", directory, "-", payload=confirm)
    assert compare(directory, "--phase", "confirmation")["seed"] == "holdout"
    assert {r["seed"] for r in server.requests} == {"pilot", "holdout"}


def test_the_weights_and_draws_decide_the_rate(tmp_path, api):
    # 起点の1番手は UNIT_A。rival には負け、weak とは引き分ける。
    serve(WinServer(STRONG | {"UNIT_A": 1}))
    directory = init(tmp_path, objective={"drawValue": 0.4})

    invoke("search", "round", directory, "-", payload={
        "id": "r1", "candidateIds": ["team"], "runs": 2,
    })  # fmt: skip

    assert compare(directory)["baselineWinRate"] == pytest.approx(0.4 / 4)


def test_try_registers_and_compares_and_drops_the_worse_one(tmp_path, api):
    server = serve(WinServer(STRONG | {"UNIT_A": 9, "UNIT_B": 0}))
    directory = init(tmp_path)

    options = ("--baseline", "team", "--round-id", "t1", "--until-separated")
    outcome = invoke("search", "try", directory, "-", *options, "--format", "json", payload=SWAP)

    [stopped] = outcome["execution"]["untilSeparated"]["stopped"]
    assert (stopped["labels"], stopped["runs"]) == (["swapped"], 8)
    assert stopped["skippedRuns"] == (32 - 8) * 4
    assert server.executed_runs == 2 * 8 * 4
    text = run("compare", directory, "--baseline", "team").stdout
    assert "swapped" in text and "下（8試行で打ち切り）" in text
    assert "相手の重み: rival 75%・weak 25%" in text


def test_an_interrupted_round_is_resumed_and_partial_runs_are_not_compared(tmp_path, api):
    server = serve(WinServer(STRONG, complete_limit=10))
    directory = init(tmp_path)
    command = {"id": "r1", "candidateIds": ["team"], "runs": 4}

    invoke("search", "round", directory, "-", "--max-requests", "1", payload=command, code=2)
    server.complete_limit = None
    # 終わった試行だけで閉じると、相手のそろわない番号が残る。
    invoke("search", "resume", directory, "--close-partial")
    partial = compare(directory)
    assert partial["baselineRuns"] + partial["baselinePartialRuns"] <= 4
    assert partial["baselinePartialRuns"] > 0

    invoke("search", "round", directory, "-", payload=command | {"id": "r2"})
    whole = compare(directory)
    assert (whole["baselineRuns"], whole["baselinePartialRuns"]) == (4, 0)
    assert server.executed_runs == 16


@pytest.mark.parametrize(
    ("kind", "count"),
    [
        ("order", 1),
        # 編成1の1枠に3体、編成2の2枠にそれぞれ2体（同じ編成には重ねられない）。
        ("unit", 3 + 2 * 2),
        # 編成1のメモリー1枠に1件。編成2にメモリーは無い。
        ("memory", 1),
    ],
)
def test_the_changes_that_can_be_made_are_listed(tmp_path, api, kind, count):
    serve(WinServer(STRONG))
    directory = init(tmp_path)

    found = invoke("search", "candidates", directory, "--parent", "team", "--kind", kind)

    assert found["total"] == count, json.dumps(found["rejected"], ensure_ascii=False)
    # 列挙した案は、そのまま登録できる。
    proposal = found["candidates"][0]["proposal"]
    [entry] = invoke("search", "propose", directory, "-", payload=change(*proposal["operations"]))[
        "proposals"
    ]
    assert entry["candidateId"] == found["candidates"][0]["candidateId"]


def test_the_plan_table_counts_the_battles(tmp_path, api):
    serve(WinServer(STRONG | {"UNIT_A": lambda i: 9 if i % 2 else 0}))
    directory = init(tmp_path)
    invoke("search", "propose", directory, "-", payload=SWAP)
    command = {"id": "r1", "candidateIds": ["team", "swapped"], "runs": 16}
    invoke("search", "round", directory, "-", payload=command)

    text = run("search", "plan", directory, "--candidate", "swapped").stdout

    assert "一次試行（1案 32試行 × 4対戦）" in text
    assert "勝率の差の95%区間の半幅" in text and "ポイント" in text


@pytest.mark.parametrize(
    ("first", "second", "verdict"),
    [(0, 9, "上"), (9, 0, "下"), (9, 9, "判別不能")],
)
def test_the_table_says_which_side_the_difference_falls(tmp_path, api, first, second, verdict):
    serve(WinServer(STRONG | {"UNIT_A": first, "UNIT_B": second}))
    directory = init(tmp_path)
    invoke("search", "propose", directory, "-", payload=SWAP)
    command = {"id": "r1", "candidateIds": ["team", "swapped"], "runs": 8}
    invoke("search", "round", directory, "-", payload=command)

    lines = run("compare", directory, "--baseline", "team").stdout.splitlines()

    [row] = [line for line in lines if "swapped" in line]
    assert row.split("│")[-2].strip() == verdict


def test_a_drop_against_another_baseline_is_named_as_such(tmp_path, api):
    # 1番手の強さは swapped < team < strong。strong との比較で swapped を落とす。
    serve(WinServer(STRONG | {"UNIT_A": 5, "UNIT_B": 0, "UNIT_D": 9}))
    directory = init(tmp_path)
    strong = change(
        {"kind": "replaceUnit", "formationNumber": 1, "index": 0, "unitId": "UNIT_D"},
        label="strong",
    )
    invoke("search", "propose", directory, "-", payload=[SWAP, strong])
    command = {"id": "r1", "candidateIds": ["team", "swapped", "strong"], "runs": 16}
    options = ("--until-separated", "--baseline", "strong")
    invoke("search", "round", directory, "-", *options, payload=command)

    def verdict(baseline):
        lines = run("compare", directory, "--baseline", baseline).stdout.splitlines()
        [row] = [line for line in lines if "swapped" in line]
        return row.split("│")[-2].strip()

    assert verdict("strong") == "下（8試行で打ち切り）"
    assert verdict("team") == "下（strong との比較で打ち切り: 8試行の勝率が下）"


def test_a_search_of_another_format_is_not_opened(tmp_path, api):
    serve(WinServer(STRONG))
    directory = Path(init(tmp_path))
    with closing(sqlite3.connect(directory / "search.sqlite3")) as connection, connection:
        [(document,)] = connection.execute("SELECT problem_json FROM search").fetchall()
        problem = json.loads(document) | {"format": "COMBINED_EXERCISE"}
        problem.pop("matchups")
        connection.execute(
            "UPDATE search SET format = 'COMBINED_EXERCISE', problem_json = ?",
            [json.dumps(problem)],
        )

    result = run("search", "status", directory)

    assert result.exit_code == 1
    assert "総力戦の探索ディレクトリが必要" in result.output
