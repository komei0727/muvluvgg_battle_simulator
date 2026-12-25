"""`search round --until-separated`: 起点を下回ると分かった案を、一次試行の途中で落とす。"""

import json
from pathlib import Path

import httpx
import pytest

from exercise_lab import search_until_separated
from exercise_lab.search_cli import open_exercise_search
from exercise_lab.search_until_separated import checkpoints
from mlgg_lab_common.testing import FakeEvaluationServer
from stat_search_engine import URL, init, invoke

EVALUATION_PATH = "/api/v1/tactical-exercise-evaluations"
BASE = 1_000_000
# 起点とのスコア差（試行番号 → 差）。起点は MEM_PLAIN。
DELTAS = {
    "MEM_PLAIN": lambda i: 0,
    # 8戦で落ちる。
    "MEM_RATIO": lambda i: -50_000 - i,
    # 8戦では差が無く、16戦で落ちる。
    "MEM_SLOW": lambda i: (10_000 if i % 2 else -10_000) if i < 8 else -500_000,
    # 良い案。
    "MEM_CAP": lambda i: 50_000 + i,
}
# 8戦の差の95%区間は0より下で、99%区間は0をまたぐ。
BORDERLINE = [-10_000, -9_000, -8_000, -7_000, -6_000, 9_000, -4_000, -3_000]


class ScoredServer(FakeEvaluationServer):
    """スコアがメモリーと試行番号だけで決まる評価API。"""

    def __init__(self, deltas=DELTAS, **options):
        super().__init__(**options)
        self.deltas = deltas

    def _observe(self, path, seed, case, match, run_index):
        run = super()._observe(path, seed, case, match, run_index)
        [memory] = match["allyFormation"]["memoryDefinitionIds"]
        # 試行ごとに起点のスコアも動かし、対応のある差だけが揃っているようにする。
        score = BASE + run_index * 7_919 % 100_000 + self.deltas[memory](run_index)
        return run | {"totalScore": score}

    def sent(self):
        return sum(len(case["runIndices"]) for r in self.requests for case in r["cases"])


@pytest.fixture
def server(api):
    fake = ScoredServer()

    def answer(request):
        exchange = fake.post_json(EVALUATION_PATH, json.loads(request.content))
        return httpx.Response(exchange.status or 200, content=exchange.body)

    api.post(URL + EVALUATION_PATH).mock(side_effect=answer)
    return fake


def change(label, memory_id):
    operation = {"kind": "replaceMemory", "index": 0, "memoryId": memory_id}
    return {"parent": "team", "label": label, "operations": [operation]}


CHANGES = (change("bad", "MEM_RATIO"), change("late", "MEM_SLOW"), change("good", "MEM_CAP"))


def start(tmp_path, *changes, budget=400, **options):
    directory = init(
        tmp_path,
        {},
        memories="MEM_PLAIN",
        settings="moves: { replaceMemories: true }\n"
        "space: { memoryPool: [MEM_PLAIN, MEM_RATIO, MEM_SLOW, MEM_CAP] }\n",
        budget=budget,
        **{"trials": "screeningRuns: 32, finalists: 1, confirmationRuns: 2"} | options,
    )
    invoke("search", "propose", directory, "-", payload=list(changes or CHANGES))
    return directory


def play(directory, *candidates, flags=(), until=True, baseline="team", code=0, **command):
    payload = {"id": "s", "candidateIds": list(candidates or ("team", "bad", "late", "good"))}
    options = ["--until-separated", "--baseline", baseline] if until else []
    result = invoke(
        "search", "round", directory, "-", *options, *flags, payload=payload | command, code=code
    )
    return json.loads(result.stdout)


def refuse(directory, *candidates, flags=("--until-separated", "--baseline", "team"), **command):
    payload = {"id": "s", "candidateIds": list(candidates or ("team", "bad"))} | command
    return invoke("search", "round", directory, "-", *flags, payload=payload, code=1).output


def sent_by_label(directory, result):
    with open_exercise_search(Path(directory)) as store:
        names = {cid: label for label, cid in store.labels().items()}
    return {names[r["candidateId"]]: r["sentRuns"] for r in result["execution"]["candidates"]}


def stopped(result):
    rows = result["execution"]["untilSeparated"]["stopped"]
    return {row["labels"][0]: row["runs"] for row in rows}


def comparison(directory, *flags):
    return json.loads(invoke("compare", directory, "--baseline", "team", "--json", *flags).stdout)


# -- 判定 ------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("runs", "expected"),
    [(5, (5,)), (8, (8,)), (9, (8, 9)), (16, (8, 16)), (20, (8, 16, 20)), (32, (8, 16, 32))],
)
def test_the_checkpoints_are_8_16_and_the_limit(runs, expected):
    assert checkpoints(runs) == expected


def test_worse_candidates_stop_and_the_others_reach_the_limit(tmp_path, server):
    directory = start(tmp_path)

    result = play(directory)

    assert stopped(result) == {"bad": 8, "late": 16}
    assert sent_by_label(directory, result) == {"team": 32, "bad": 8, "late": 16, "good": 32}
    summary = result["execution"]["untilSeparated"]
    assert (result["execution"]["sentRuns"], summary["skippedRuns"]) == (88, 24 + 16)
    assert summary["checkpoints"] == [8, 16, 32]
    bad, late = summary["stopped"]
    assert (bad["roundId"], late["roundId"]) == ("s-8", "s-16")
    assert bad["delta"] == pytest.approx(-50_003.5)
    assert bad["confidenceInterval99"][0] < bad["delta"] < bad["confidenceInterval99"][1] < 0
    assert (bad["skippedRuns"], late["skippedRuns"]) == (24, 16)
    # 時点ごとに1つのラウンドとして残り、予算は送った数だけ減る。
    assert [(r["roundId"], r["plannedRuns"]) for r in result["rounds"]] == [
        ("s-8", 32), ("s-16", 24), ("s-32", 32),
    ]  # fmt: skip
    assert result["budget"]["submitted"] == server.sent() == 88
    assert json.loads(invoke("search", "status", directory).stdout)["stoppedCandidates"] == [
        bad, late,
    ]  # fmt: skip


def test_the_daily_best_objective_decides_when_it_is_the_metric(tmp_path, server):
    """平均は起点より低くても、日次ベストの期待値が上なら落とさない。"""
    server.deltas = DELTAS | {"MEM_RATIO": lambda i: 300_000 if i % 4 == 0 else -400_000}
    mean = start(tmp_path / "mean", CHANGES[0], objective="metric: MEAN_SCORE")
    best = start(tmp_path / "best", CHANGES[0], objective="metric: EXPECTED_DAILY_BEST, bestOf: 5")

    assert stopped(play(mean, "team", "bad")) == {"bad": 16}
    assert stopped(play(best, "team", "bad")) == {}


def test_a_candidate_below_zero_only_at_95_percent_goes_on(tmp_path, server):
    server.deltas = DELTAS | {"MEM_RATIO": lambda i: BORDERLINE[i] if i < 8 else 0}
    directory = start(tmp_path, CHANGES[0])

    result = play(directory, "team", "bad", flags=["--max-requests", 1], code=2)
    [row] = comparison(directory)["comparisons"]
    assert row["pairedRuns"] == 8 and row["meanScore"]["confidenceInterval95"][1] < 0
    assert result["execution"]["untilSeparated"]["stopped"] == []

    invoke("search", "resume", directory)
    assert stopped(play(directory, "team", "bad")) == {}


def test_everything_stopping_ends_the_round_without_the_baseline(tmp_path, server):
    directory = start(tmp_path)

    result = play(directory, "team", "bad")

    assert sent_by_label(directory, result) == {"team": 8, "bad": 8}
    assert result["execution"]["untilSeparated"]["skippedRuns"] == 48
    sent = server.sent()
    again = play(directory, "team", "bad")
    assert server.sent() == sent
    assert again["execution"]["untilSeparated"] == result["execution"]["untilSeparated"]


@pytest.mark.parametrize(
    ("runs", "sent"),
    [
        pytest.param(8, {"team": 8, "bad": 8, "late": 8, "good": 8}, id="8"),
        pytest.param(16, {"team": 16, "bad": 8, "late": 16, "good": 16}, id="16"),
        pytest.param(20, {"team": 20, "bad": 8, "late": 16, "good": 20}, id="20"),
    ],
)
def test_a_smaller_limit_uses_only_the_checkpoints_below_it(tmp_path, server, runs, sent):
    directory = start(tmp_path)

    result = play(directory, runs=runs)

    assert sent_by_label(directory, result) == sent
    assert result["rounds"][-1]["roundId"] == f"s-{runs}"


def test_finished_trials_are_reused_and_judged_only_up_to_the_checkpoint(tmp_path, server):
    directory = start(tmp_path)
    play(directory, "team", until=False, id="before", runs=32)
    play(directory, "late", until=False, id="partial", runs=12)
    server.requests.clear()

    result = play(directory, "team", "late", "good")

    assert stopped(result) == {"late": 16}
    assert sent_by_label(directory, result) == {"team": 0, "late": 4, "good": 32}
    [late] = result["execution"]["untilSeparated"]["stopped"]
    assert late["skippedRuns"] == 16


def test_a_checkpoint_already_finished_sends_nothing_and_still_decides(tmp_path, server):
    directory = start(tmp_path)
    play(directory, "team", "bad", "good", until=False, id="before", runs=8)
    server.requests.clear()

    result = play(directory, "team", "bad", "good")

    assert stopped(result) == {"bad": 8}
    assert [r["roundId"] for r in result["rounds"]] == ["before", "s-16", "s-32"]
    assert server.sent() == 48


def test_proposals_in_the_instruction_are_registered_once(tmp_path, server):
    directory = start(tmp_path, CHANGES[2])
    operation = {"kind": "replaceMemory", "index": 0, "memoryId": "MEM_RATIO"}
    proposals = [{"parentId": "team", "operations": [operation]}]

    result = play(directory, "team", "good", proposals=proposals)

    [row] = result["execution"]["untilSeparated"]["stopped"]
    assert (row["labels"], row["runs"]) == ([], 8)
    assert result["candidateCount"] == 3


# -- 中断と再実行 -----------------------------------------------------------------


def outcome(directory):
    status = json.loads(invoke("search", "status", directory).stdout)
    return comparison(directory), status["stoppedCandidates"]


def without_references(value):
    """評価実行・送信の分け方に依る参照を除く。"""
    if isinstance(value, dict):
        return {k: without_references(v) for k, v in value.items() if k != "caseId"}
    return [without_references(v) for v in value] if isinstance(value, list) else value


@pytest.fixture
def uninterrupted(tmp_path, server):
    directory = start(tmp_path / "whole")
    play(directory)
    result = without_references(outcome(directory)), server.sent()
    server.requests.clear()
    return result


# 1要求に8試行ずつ送ると、8戦・16戦・32戦の時点に4・3・4要求がかかる。
@pytest.mark.parametrize("limit", [1, 3, 4, 5, 7, 8, 10])
@pytest.mark.parametrize("resume", [True, False], ids=["resumeしてから", "同じ指示だけで"])
def test_stopping_anywhere_and_sending_again_gives_the_same_result(
    tmp_path, server, uninterrupted, limit, resume
):
    directory = start(tmp_path / "parts")
    flags = ["--max-runs-per-request", 8]

    paused = play(directory, flags=[*flags, "--max-requests", limit], code=2)
    assert len(server.requests) == limit and paused["openRound"] is not None
    if resume:
        invoke("search", "resume", directory, *flags)
    play(directory, flags=flags)

    assert (without_references(outcome(directory)), server.sent()) == uninterrupted


@pytest.mark.parametrize("at", [0, 1])
def test_a_break_between_checkpoints_continues_from_the_next_one(
    tmp_path, server, uninterrupted, monkeypatch, at
):
    """判定の前（保存なし）と、判定を保存した直後で止まったとき。"""
    directory = start(tmp_path / "parts")
    decide = search_until_separated.UntilSeparated.decide

    def broken(self, runs):
        if at:
            decide(self, runs)
        raise KeyboardInterrupt

    monkeypatch.setattr(search_until_separated.UntilSeparated, "decide", broken)
    assert play(directory, code=130)["execution"]["stopReason"] == "INTERRUPTED"
    monkeypatch.undo()
    play(directory)

    assert (without_references(outcome(directory)), server.sent()) == uninterrupted


def test_the_saved_decision_stands_after_more_trials_are_added(tmp_path, server):
    """欠けたまま閉じた時点は判定せずに進み、後から埋まっても判定し直さない。"""
    directory = start(tmp_path)
    play(directory, "team", "bad", flags=["--max-runs-per-request", 8, "--max-requests", 1], code=2)
    invoke("search", "resume", directory, "--close-partial")

    result = play(directory, "team", "bad")

    assert stopped(result) == {"bad": 16}
    assert stopped(play(directory, "team", "bad")) == {"bad": 16}


def test_the_same_id_with_another_instruction_sends_nothing(tmp_path, server):
    directory = start(tmp_path)
    play(directory, "team", "bad", "good")
    sent = server.sent()

    for command in ({"runs": 40}, {"candidateIds": ["team", "good"]}):
        assert "同じ指示IDに異なる内容" in refuse(directory, "team", "bad", "good", **command)
    assert "同じ指示IDに異なる内容" in refuse(
        directory, "team", "bad", "good", flags=("--until-separated", "--baseline", "good")
    )
    assert server.sent() == sent


@pytest.mark.parametrize(("first", "second"), [(5, 6), (6, 5), (8, 9), (5, 32), (32, 5)])
def test_the_original_id_identifies_the_instruction_whatever_the_checkpoints(
    tmp_path, server, first, second
):
    """時点の ID が重ならない変更も、元の指示 ID で見分ける。"""
    directory = start(tmp_path)
    play(directory, "team", "bad", runs=first)
    sent = server.sent()

    assert "s: 同じ指示IDに異なる内容" in refuse(directory, runs=second)
    dry = refuse(
        directory, runs=second, flags=("--until-separated", "--baseline", "team", "--dry-run")
    )
    assert "s: 同じ指示IDに異なる内容" in dry
    assert server.sent() == sent
    play(directory, "team", "bad", runs=first)


def test_an_id_is_not_shared_with_an_ordinary_round(tmp_path, server):
    directory = start(tmp_path)
    play(directory, "team", "bad", runs=5)
    play(directory, "good", until=False, id="plain", runs=1)
    sent = server.sent()

    assert "s: 同じ指示IDに異なる内容" in refuse(directory, flags=(), runs=6)
    assert "plain: 同じ指示IDに異なる内容" in refuse(directory, id="plain")
    assert server.sent() == sent


def test_an_instruction_refused_before_sending_can_be_corrected_with_the_same_id(tmp_path, server):
    directory = start(tmp_path, budget=60)
    play(directory, "team", "bad", code=1)
    play(directory, "team", "bad", flags=["--dry-run"], runs=5)

    assert stopped(play(directory, "team", "bad", runs=20)) == {"bad": 8}


def test_a_checkpoint_id_used_by_another_round_is_refused_before_sending(tmp_path, server):
    directory = start(tmp_path)
    play(directory, "team", until=False, id="s-16", runs=1)
    sent = server.sent()

    assert "s-16" in refuse(directory)
    assert server.sent() == sent


# -- 予算・見積もり ----------------------------------------------------------------


# 4案×32戦。確認用に、確認の候補1つと起点の2戦ずつを残す。
@pytest.mark.parametrize(("budget", "code"), [(132, 0), (131, 1)])
def test_the_budget_must_cover_the_case_where_nothing_stops(tmp_path, server, budget, code):
    directory = start(tmp_path, budget=budget)

    result = play(directory, code=code)

    if code:
        assert result["execution"]["stopReason"] == "BUDGET_EXHAUSTED"
        assert server.sent() == 0 and result["rounds"] == []
    else:
        assert result["budget"]["remaining"] == 132 - 88


def test_a_dry_run_returns_the_most_it_can_send(tmp_path, server):
    directory = start(tmp_path)
    play(directory, "team", until=False, id="before", runs=10)
    sent = server.sent()

    result = play(directory, flags=["--dry-run"])

    assert result["dryRun"] and result["execution"]["stopReason"] == "DRY_RUN"
    assert result["execution"]["plannedRuns"] == 4 * 32 - 10
    assert result["execution"]["untilSeparated"]["checkpoints"] == [8, 16, 32]
    assert server.sent() == sent and len(result["rounds"]) == 1
    # 落ちた案は、残りの見積もりに入れない（16戦の判定はまだなので、late は入る）。
    play(directory, flags=["--max-runs-per-request", 8, "--max-requests", 4], code=2)
    invoke("search", "resume", directory)
    assert play(directory, flags=["--dry-run"])["execution"]["plannedRuns"] == 3 * 16


# -- 指定の誤り ------------------------------------------------------------------


def test_misuse_is_refused_before_sending(tmp_path, server):
    directory = start(tmp_path)

    assert "確認試行" in refuse(directory, phase="confirmation")
    assert "runIndices" in refuse(directory, runIndices=[0, 1])
    assert "good" in refuse(directory, flags=("--until-separated", "--baseline", "good"))
    assert "--baseline" in refuse(directory, flags=("--until-separated",))
    assert "--until-separated" in refuse(directory, flags=("--baseline", "team"))
    assert "起点のほかに" in refuse(directory, "team")
    assert server.requests == []


# -- 表示 ------------------------------------------------------------------------


def test_compare_marks_stopped_candidates_until_they_get_more_trials(tmp_path, server):
    directory = start(tmp_path, objective="metric: EXPECTED_DAILY_BEST, bestOf: 5")
    play(directory)

    markdown = invoke("compare", directory, "--baseline", "team", "--format", "markdown").stdout
    assert "| 下（8戦で打ち切り） |" in markdown and "| 下（16戦で打ち切り） |" in markdown
    assert "8戦で打ち切り" in invoke("compare", directory, "--baseline", "team").stdout
    assert sorted(s["runs"] for s in comparison(directory)["stoppedEarly"].values()) == [8, 16]

    # ふつうのラウンドで続きから足せば、ほかの案と同じ扱いに戻る。
    server.requests.clear()
    play(directory, "bad", "late", until=False, id="more", runs=32)
    assert server.sent() == 24 + 16
    assert "stoppedEarly" not in comparison(directory)


def verdicts(directory, *flags):
    lines = invoke("compare", directory, "--baseline", "team", "--format", "markdown", *flags)
    cells = [line.split(" | ") for line in lines.stdout.splitlines() if line.startswith("| ")]
    return {row[0].removeprefix("| "): (row[1], row[-1].removesuffix(" |")) for row in cells}


def test_a_candidate_with_more_finished_trials_is_marked_until_new_ones_are_added(tmp_path, server):
    """判定前からあった試行は、判定の後に足した試行とみなさない。"""
    directory = start(tmp_path, objective="metric: EXPECTED_DAILY_BEST, bestOf: 5")
    play(directory, "team", "bad", until=False, id="before", runs=32)

    assert stopped(play(directory, "team", "bad")) == {"bad": 8}
    assert verdicts(directory)["bad"] == ("32", "下（8戦で打ち切り）")
    # 同じ試行をそろえ直すだけの指示では、試行は増えない。
    play(directory, "bad", until=False, id="same", runs=32)
    assert verdicts(directory)["bad"] == ("32", "下（8戦で打ち切り）")
    play(directory, "team", "bad", until=False, id="more", runs=33)
    assert verdicts(directory)["bad"] == ("33", "下")


def test_the_mark_names_the_metric_when_the_column_does_not_show_the_reason(tmp_path, server):
    """表の判定は常に best-of 期待値の差なので、平均で落とした案に「上」と添えない。"""
    server.deltas = DELTAS | {"MEM_RATIO": lambda i: 50_000 if i % 2 else -450_000}
    mean = start(tmp_path / "mean", CHANGES[0], objective="metric: MEAN_SCORE, bestOf: 8")
    play(mean, "team", "bad")

    [row] = comparison(mean)["comparisons"]
    assert row["expectedBest"]["confidenceInterval95"][0] > 0
    assert verdicts(mean)["bad"] == ("8", "打ち切り（8戦の1戦平均が下）")
    [mark] = comparison(mean)["stoppedEarly"].values()
    assert mark["metric"] == "meanScore" and mark["confidenceInterval99"][1] < 0 > mark["delta"]


def test_the_mark_keeps_the_saved_result_when_later_trials_disagree(tmp_path, server):
    """先頭8戦では下でも、評価済みの32戦では下と言えない案。"""
    server.deltas = DELTAS | {"MEM_RATIO": lambda i: -50_000 if i < 8 else 50_000}
    directory = start(tmp_path, CHANGES[0], objective="metric: EXPECTED_DAILY_BEST, bestOf: 5")
    play(directory, "team", "bad", until=False, id="before", runs=32)
    play(directory, "team", "bad")

    assert verdicts(directory)["bad"] == ("32", "打ち切り（8戦の5戦ベスト期待値が下）")


def test_another_baseline_keeps_its_own_verdict_and_names_the_one_used_to_stop(tmp_path, server):
    """`good` との比較で落とした案を `team` と比べても、`team` を下回ったとは読ませない。"""
    server.deltas = DELTAS | {"MEM_RATIO": lambda i: 20_000, "MEM_CAP": lambda i: 50_000}
    directory = start(tmp_path, objective="metric: MEAN_SCORE, bestOf: 5")
    play(directory, "team", "bad", until=False, id="before", runs=8)
    play(directory, "good", "bad", baseline="good")

    assert verdicts(directory)["bad"] == ("8", "上（good との比較で打ち切り: 8戦の1戦平均が下）")
    [mark] = comparison(directory)["stoppedEarly"].values()
    assert mark["baselineId"] != comparison(directory)["baselineId"]

    # 表の書式として読まれる文字を含むラベルでも、列と表示が崩れない。
    invoke("search", "label", directory, "good", "[red]a|b")
    row = invoke("compare", directory, "--baseline", "team", "--format", "markdown").stdout
    assert "上（good, [red]a\\|b との比較で打ち切り" in row
    assert (
        "[red]a|b との比較で打ち切り" in invoke("compare", directory, "--baseline", "team").stdout
    )


def test_the_decision_against_the_compared_baseline_is_preferred(tmp_path, server):
    server.deltas = DELTAS | {"MEM_CAP": lambda i: 50_000}
    directory = start(tmp_path, objective="metric: EXPECTED_DAILY_BEST, bestOf: 5")
    play(directory, "team", "bad")
    play(directory, "good", "bad", id="later", baseline="good")

    assert verdicts(directory)["bad"] == ("8", "下（8戦で打ち切り）")
