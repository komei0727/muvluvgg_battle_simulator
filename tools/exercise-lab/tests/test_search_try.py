"""`search try`: 案の検証・見積もり・登録・一次試行・比較を、1つのコマンドで終える。"""

import json

import httpx
import pytest

import combined_search
from mlgg_lab_common.api.preview import EXERCISE_PREVIEW_PATH
from scored_server import ScoredServer
from stat_search_engine import URL, init, invoke, order

EVALUATION_PATH = "/api/v1/tactical-exercise-evaluations"
DELTAS = {
    "MEM_PLAIN": lambda i: 0,
    # 8戦で落ちる。
    "MEM_RATIO": lambda i: -50_000 - i,
    "MEM_SLOW": lambda i: 10_000 if i % 2 else -10_000,
    "MEM_CAP": lambda i: 50_000 + i,
}
OPEN = """\
moves: { replaceMemories: true }
space: { memoryPool: [MEM_PLAIN, MEM_RATIO, MEM_SLOW, MEM_CAP] }
"""


@pytest.fixture
def server(api):
    fake = ScoredServer(DELTAS)

    def answer(request):
        exchange = fake.post_json(EVALUATION_PATH, json.loads(request.content))
        return httpx.Response(exchange.status or 200, content=exchange.body)

    api.post(URL + EVALUATION_PATH).mock(side_effect=answer)
    return fake


def change(label, memory_id, parent="team"):
    operation = {"kind": "replaceMemory", "index": 0, "memoryId": memory_id}
    return {"parent": parent, "label": label, "operations": [operation]}


BAD, SLOW, GOOD = change("bad", "MEM_RATIO"), change("slow", "MEM_SLOW"), change("good", "MEM_CAP")
OUTSIDE = change("外", "MEM_OUT")


def start(path, budget=400, **options):
    settings = {
        "memories": "MEM_PLAIN",
        "settings": OPEN,
        "trials": "screeningRuns: 16, finalists: 1, confirmationRuns: 2",
    }
    return init(path, {}, budget=budget, **settings | options)


def execute(directory, *proposals, flags=(), code=0, round_id="r", baseline="team"):
    return invoke(
        "search", "try", directory, *(["-"] if proposals else []),
        "--baseline", baseline, "--round-id", round_id, *flags,
        payload=list(proposals) if proposals else None, code=code,
    )  # fmt: skip


def attempt(directory, *proposals, flags=(), **options):
    result = execute(directory, *proposals, flags=("--format", "json", *flags), **options)
    return json.loads(result.stdout)


def status(directory):
    return json.loads(invoke("search", "status", directory).stdout)


def compared(directory, *candidates):
    flags = [flag for cid in candidates for flag in ("--candidate", cid)]
    return json.loads(invoke("compare", directory, "--baseline", "team", *flags, "--json").stdout)


def without_times(value):
    if isinstance(value, dict):
        return {k: without_times(v) for k, v in value.items() if k != "caseId"}
    return [without_times(v) for v in value] if isinstance(value, list) else value


def assert_untouched(directory, server):
    now = status(directory)
    assert (now["candidateCount"], now["rounds"], server.requests) == (1, [], [])


# -- 個別のコマンドとの一致 ----------------------------------------------------------


@pytest.mark.parametrize("until", [False, True], ids=["そのまま", "until-separated"])
def test_the_result_matches_running_the_commands_one_by_one(tmp_path, server, until):
    one, apart = start(tmp_path / "one"), start(tmp_path / "apart")
    separated = ["--until-separated"] if until else []

    result = attempt(one, BAD, SLOW, GOOD, flags=separated)
    sent = server.sent()
    server.requests.clear()
    proposed = json.loads(
        invoke("search", "propose", apart, "-", payload=[BAD, SLOW, GOOD]).stdout
    )["proposals"]
    command = {"id": "r", "candidateIds": ["team", "bad", "slow", "good"]}
    flags = [*separated, "--baseline", "team"] if until else []
    executed = json.loads(invoke("search", "round", apart, "-", *flags, payload=command).stdout)

    assert result["status"] == "COMPLETED"
    assert result["proposals"] == proposed
    assert result["execution"] == executed["execution"]
    assert (sent, result["sentRuns"]) == (server.sent(), server.sent())
    assert result["budget"] == executed["budget"]
    expected = compared(apart, "bad", "slow", "good")
    assert without_times(result["comparison"]) == without_times(expected)


def test_the_same_instruction_can_be_sent_again_with_search_round(tmp_path, server):
    directory = start(tmp_path)
    attempt(directory, GOOD)
    sent = server.sent()

    command = {"id": "r", "candidateIds": ["team", "good"]}
    invoke("search", "round", directory, "-", payload=command)

    assert server.sent() == sent


def test_the_table_shows_the_comparison_and_what_was_dropped_and_sent(tmp_path, server):
    output = execute(
        start(tmp_path), BAD, OUTSIDE, GOOD, flags=["--until-separated", "--skip-rejected"]
    ).stdout

    assert "5戦ベスト期待値" in output and "打ち切り（8戦の1戦平均が下）" in output
    assert "除いた案（外）" in output and "MEM_OUT は使用可能プールに無い" in output
    assert "途中で落とした案（bad）: 8戦" in output
    assert "送った試行: 40" in output
    assert "残りの予算: 360" in output


def test_registered_candidates_are_tried_and_finished_trials_are_reused(tmp_path, server):
    directory = start(tmp_path)
    attempt(directory, GOOD)
    server.requests.clear()

    result = attempt(directory, BAD, flags=["--candidate", "good"], round_id="r2")

    assert server.sent() == result["sentRuns"] == 16
    assert len(result["comparison"]["comparisons"]) == 2


def test_everything_already_evaluated_sends_nothing_and_still_compares(tmp_path, server):
    directory = start(tmp_path)
    attempt(directory, GOOD, SLOW)
    server.requests.clear()

    result = attempt(directory, flags=["--candidate", "good"], round_id="again")

    assert (server.requests, result["sentRuns"]) == ([], 0)
    assert result["execution"]["stopReason"] == "ALREADY_COMPLETE"
    [row] = result["comparison"]["comparisons"]
    assert row["pairedRuns"] == 16


# -- 送る前に止める ---------------------------------------------------------------


def test_a_shortage_registers_and_sends_nothing_and_says_how_many_fit(tmp_path, server):
    """3案×16＋確認4＝68。残り40なら、16戦のまま2案（起点を含む）まで。"""
    directory = start(tmp_path, budget=40)

    result = attempt(directory, BAD, GOOD, SLOW, code=1)
    output = execute(directory, BAD, GOOD, SLOW, code=1).stdout

    assert result["status"] == "SHORTAGE"
    assert result["plan"]["reduceTo"]["candidates"] == 2
    assert (result["comparison"], result["execution"]) == (None, None)
    assert "1件も登録・送信していない" in output and "上から2案まで" in output
    assert_untouched(directory, server)


def test_the_confirmation_counts_in_the_budget_as_in_search_plan(tmp_path, server):
    """一次試行の32は残り34に収まるが、確認の4を足すと収まらない。"""
    directory = start(tmp_path, budget=34)
    plan = json.loads(
        invoke(
            "search", "plan", directory, "--candidate", "team", "--proposals", "-",
            "--format", "json", payload=[GOOD], code=1,
        ).stdout
    )  # fmt: skip

    result = attempt(directory, GOOD, code=1)

    assert result["plan"] == plan
    assert_untouched(directory, server)


def test_the_confirmation_settings_can_be_lowered(tmp_path, server):
    """`trials` を使い終えた後の探索でも、次の確認に要る数を指定して進める。"""
    directory = start(tmp_path, budget=36)
    larger = ["--confirmation-runs", 16]

    assert attempt(directory, GOOD, flags=larger, code=1)["status"] == "SHORTAGE"
    assert attempt(directory, GOOD)["status"] == "COMPLETED"


def test_a_rejected_proposal_stops_everything(tmp_path, server):
    directory = start(tmp_path)

    result = attempt(directory, GOOD, OUTSIDE, code=1)

    assert result["status"] == "REJECTED"
    [row] = result["rejected"]
    assert row["name"] == "外" and "MEM_OUT" in row["problems"][0]
    assert "--skip-rejected" in execute(directory, GOOD, OUTSIDE, code=1).stdout
    assert_untouched(directory, server)


def test_skip_rejected_goes_on_without_it_and_its_children(tmp_path, server):
    child = change("子", "MEM_SLOW", parent="外")

    result = attempt(start(tmp_path), OUTSIDE, child, GOOD, flags=["--skip-rejected"])

    assert [row["name"] for row in result["rejected"]] == ["外", "子"]
    assert [row["status"] for row in result["proposals"]] == ["REJECTED", "REJECTED", "REGISTERED"]
    assert len(result["comparison"]["comparisons"]) == 1


def test_nothing_left_after_skipping_is_a_rejection(tmp_path, server):
    directory = start(tmp_path)

    result = attempt(directory, OUTSIDE, flags=["--skip-rejected"], code=1)

    assert result["status"] == "REJECTED"
    assert_untouched(directory, server)


def test_a_dry_run_saves_nothing(tmp_path, server):
    directory = start(tmp_path)

    result = attempt(directory, GOOD, flags=["--dry-run"])

    assert result["status"] == "DRY_RUN"
    assert result["proposals"][0]["status"] == "DRY_RUN"
    assert result["proposals"][0]["diff"]["memories"]["after"] == ["MEM_CAP"]
    assert result["plan"]["screening"]["plannedRuns"] == 32
    assert_untouched(directory, server)
    assert "収まる" in execute(directory, GOOD, flags=["--dry-run"]).stdout


@pytest.mark.parametrize(
    ("proposals", "options", "expected"),
    [
        ([], {}, "比べる案"),
        ([GOOD], {"baseline": "none"}, "none"),
        ([GOOD], {"flags": ["--candidate", "none"]}, "none"),
        ([GOOD], {"round_id": "だめ"}, "round-id"),
    ],
    ids=["案が無い", "起点が無い", "候補が無い", "IDの形"],
)
def test_wrong_arguments_register_nothing(tmp_path, server, proposals, options, expected):
    directory = start(tmp_path)

    assert expected in execute(directory, *proposals, code=1, **options).output
    assert_untouched(directory, server)


@pytest.mark.parametrize("until", [False, True])
def test_a_used_round_id_with_other_candidates_registers_nothing(tmp_path, server, until):
    directory = start(tmp_path)
    attempt(directory, GOOD, flags=["--until-separated"] if until else [])
    sent = server.sent()

    for flags in ([], ["--until-separated"]):
        output = execute(directory, SLOW, flags=flags, code=1).output
        assert "同じ指示IDに異なる内容" in output

    assert (status(directory)["candidateCount"], server.sent()) == (2, sent)


# -- 行動順の制約 ----------------------------------------------------------------


def previews(api):
    return sum(call.request.url.path == EXERCISE_PREVIEW_PATH for call in api.calls)


def test_a_broken_constraint_is_a_rejection_and_is_judged_once(tmp_path, api, server):
    """MEM_SLOW は最も遅い UNIT_C を +150 し、B → C の順を崩す。"""
    directory = start(tmp_path, statOrder=[order("UNIT_B", "UNIT_C")])
    before = previews(api)

    result = attempt(directory, SLOW, GOOD, flags=["--skip-rejected"])

    assert [row["name"] for row in result["rejected"]] == ["slow"]
    assert previews(api) - before == 2
    # 制約は判定済みなので、「判定していない」とは書かない。
    assert result["plan"]["notes"] == []


# -- 中断と再実行 -----------------------------------------------------------------


@pytest.mark.parametrize("until", [False, True], ids=["そのまま", "until-separated"])
def test_resuming_and_running_the_same_command_finishes_it(tmp_path, server, until):
    flags = ["--max-runs-per-request", 8, *(["--until-separated"] if until else [])]
    whole = start(tmp_path / "whole")
    expected = attempt(whole, BAD, GOOD, flags=flags)
    sent = server.sent()
    server.requests.clear()
    directory = start(tmp_path / "parts")

    paused = attempt(directory, BAD, GOOD, flags=[*flags, "--max-requests", 2], code=2)
    text = execute(directory, BAD, GOOD, flags=flags, code=1).output
    invoke("search", "resume", directory)
    result = attempt(directory, BAD, GOOD, flags=flags)

    assert (paused["status"], paused["comparison"]) == ("STOPPED", None)
    assert "search resume" in text
    assert [row["status"] for row in result["proposals"]] == ["ALREADY_REGISTERED"] * 2
    assert status(directory)["candidateCount"] == 3
    assert (server.sent(), result["sentRuns"]) == (sent, sent)
    assert without_times(result["comparison"]) == without_times(expected["comparison"])


def test_a_started_instruction_is_not_stopped_by_the_estimate(tmp_path, server):
    """落とした案の残りは送らないので、始めた指示の続きを、その分の見積もりで止めない。"""
    directory = start(tmp_path, budget=52)
    flags = ["--until-separated", "--max-runs-per-request", 8]
    attempt(directory, BAD, GOOD, flags=[*flags, "--max-requests", 3], code=2)
    invoke("search", "resume", directory)
    larger = ["--confirmation-runs", 20]

    result = attempt(directory, BAD, GOOD, flags=[*flags, *larger])

    assert result["status"] == "COMPLETED"


# -- 複合戦術演習 -----------------------------------------------------------------


def test_combined_formations_are_tried_as_whole_formations(workspace):
    directory, _ = combined_search.init(workspace)
    server = combined_search.serve()
    second = {
        "formationNumber": 2,
        "units": [combined_search.unit("UNIT_C")],
        "memoryDefinitionIds": ["MEM_Z", "MEM_Y"],
    }

    result = combined_search.invoke(
        "search", "try", directory, "-", "--baseline", "baseline", "--round-id", "r",
        "--format", "json", payload={"parent": "baseline", "label": "替え", "formations": [second]},
    )  # fmt: skip
    table = combined_search.run(
        "search", "try", directory, "--candidate", "替え", "--baseline", "baseline",
        "--round-id", "again",
    )  # fmt: skip

    assert (result["status"], result["sentRuns"]) == ("COMPLETED", 10)
    assert len(result["comparison"]["comparisons"][0]["formations"]) == 3
    assert len(server.requests) == 1
    assert "編成3" in table.stdout


def test_the_short_table_is_refused_before_anything_is_sent(tmp_path, server):
    directory = start(tmp_path)

    refused = invoke(
        "search", "try", directory, "-", "--baseline", "team", "--round-id", "r", "--short",
        payload=[GOOD], code=1,
    )  # fmt: skip

    assert "--short" in refused.output
    assert not server.requests
