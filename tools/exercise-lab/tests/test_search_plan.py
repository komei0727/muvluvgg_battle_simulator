"""`search plan`: 送る前に、必要な試行数と予算の残りを見積もる。"""

import json
import sqlite3
from pathlib import Path
from statistics import median

import httpx
import pytest

from exercise_lab.search_cli import open_exercise_search
from mlgg_lab_common.interactive.plan import CandidateLoad, TrialBudget
from mlgg_lab_common.testing import FakeEvaluationServer
from stat_search_engine import URL, init, invoke, order

EVALUATION_PATH = "/api/v1/tactical-exercise-evaluations"
MEMORIES = ("MEM_PLAIN", "MEM_RATIO", "MEM_SLOW", "MEM_CAP")


def start(tmp_path, **options):
    """メモリー1件（PLAIN）の起点 `team` を持ち、ほかの3件へ替えられる探索。"""
    return init(
        tmp_path,
        {},
        **{
            "memories": "MEM_PLAIN",
            "settings": "moves: { replaceMemories: true }\n"
            f"space: {{ memoryPool: [{', '.join(MEMORIES)}] }}\n",
        }
        | options,
    )


def change(label, memory_id, parent="team"):
    operation = {"kind": "replaceMemory", "index": 0, "memoryId": memory_id}
    return {"parent": parent, "label": label, "operations": [operation]}


RATIO, SLOW, CAP = (
    change("ratio", "MEM_RATIO"),
    change("slow", "MEM_SLOW"),
    change("cap", "MEM_CAP"),
)


def register(directory, *changes):
    invoke("search", "propose", directory, "-", payload=list(changes))


@pytest.fixture
def server(api):
    fake = FakeEvaluationServer()
    api.post(URL + EVALUATION_PATH).mock(
        side_effect=lambda r: httpx.Response(
            200, content=fake.post_json(EVALUATION_PATH, json.loads(r.content)).body
        )
    )
    return fake


def play(directory, name, *candidates, code=0, flags=(), **command):
    payload = {"id": name, "candidateIds": list(candidates), **command}
    return json.loads(
        invoke("search", "round", directory, "-", *flags, payload=payload, code=code).stdout
    )


def plan(directory, *flags, code=0, payload=None):
    result = invoke(
        "search", "plan", directory, *flags, "--format", "json", code=code, payload=payload
    )
    return json.loads(result.stdout)


def named(*labels):
    return [part for label in labels for part in ("--candidate", label)]


def counts(rows):
    return {row["name"]: (row["reusedRuns"], row["plannedRuns"]) for row in rows}


# -- 送る数 ------------------------------------------------------------------------


def test_the_plan_sends_what_the_same_round_would_send(tmp_path, server):
    directory = start(tmp_path)
    register(directory, RATIO, SLOW, CAP)
    play(directory, "r1", "team", runs=4)
    play(directory, "r2", "ratio", runIndices=[1, 5])
    sent = len(server.requests)

    result = plan(directory, *named("team", "ratio", "slow"), "--runs", 4)

    assert counts(result["screening"]["candidates"]) == {
        "team": (4, 0), "ratio": (1, 3), "slow": (0, 4),
    }  # fmt: skip
    assert (result["screening"]["reusedRuns"], result["screening"]["plannedRuns"]) == (5, 7)
    dry = play(directory, "r3", "team", "ratio", "slow", runs=4, flags=["--dry-run"])["execution"]
    assert [
        (row["candidateId"], row["reusedRuns"], row["plannedRuns"]) for row in dry["candidates"]
    ] == [
        (row["candidateId"], row["reusedRuns"], row["plannedRuns"])
        for row in result["screening"]["candidates"]
    ]
    # 確認の候補1つと起点1つが2戦ずつ。
    assert result["confirmation"]["plannedRuns"] == 4
    assert result["budget"] == {
        "total": 40, "submitted": 6, "remaining": 34, "reservedForConfirmation": 4,
        "planned": 11, "after": 23, "shortage": 0, "limitedBy": None,
    }  # fmt: skip
    assert (result["fits"], result["reduceTo"]) == (True, None)
    assert len(server.requests) == sent


def test_the_settings_give_the_defaults_and_nothing_is_called_or_saved(tmp_path, api):
    directory = start(tmp_path, trials="screeningRuns: 3, finalists: 2, confirmationRuns: 5")
    called = len(api.calls)
    before = invoke("search", "status", directory).stdout

    result = plan(directory, "--candidate", "team", "--count", 2)

    assert result["screening"]["runs"] == 3
    assert (result["confirmation"]["finalists"], result["confirmation"]["runs"]) == (2, 5)
    assert (result["screening"]["plannedRuns"], result["confirmation"]["plannedRuns"]) == (9, 15)
    changed = plan(
        directory, "--count", 2, "--runs", 1, "--finalists", 4, "--confirmation-runs", 6,
    )  # fmt: skip
    assert changed["screening"]["plannedRuns"] == 2
    assert changed["confirmation"]["plannedRuns"] == 6 * (4 + 1)
    assert len(api.calls) == called
    assert invoke("search", "status", directory).stdout == before


def test_proposals_are_counted_once_and_rejected_ones_are_left_out(tmp_path, server):
    directory = start(tmp_path)
    register(directory, RATIO)
    play(directory, "r1", "ratio", runs=1)
    proposals = tmp_path / "work.json"
    proposals.write_text(
        json.dumps(
            [
                RATIO | {"label": None},  # 登録済みと同じ内容
                SLOW,
                SLOW | {"label": "again"},  # 前の案と同じ内容
                change("child", "MEM_CAP", parent="slow"),  # 前の案を親にした案
                change("outside", "MEM_UNKNOWN"),
            ]
        ),
        encoding="utf-8",
    )

    result = plan(directory, "--candidate", "team", "--proposals", proposals)

    assert counts(result["screening"]["candidates"]) == {
        "team": (0, 2), "ratio": (1, 1), "slow": (0, 2), "child": (0, 2),
    }  # fmt: skip
    assert [row["status"] for row in result["screening"]["candidates"]] == [
        "REGISTERED", "REGISTERED", "NEW", "NEW",
    ]  # fmt: skip
    [rejected] = result["rejected"]
    assert rejected["name"] == "outside" and "MEM_UNKNOWN" in rejected["problems"][0]
    # 標準入力でも渡せる。
    assert plan(directory, "--proposals", "-", payload=[SLOW])["screening"]["plannedRuns"] == 2


def test_stat_constraints_are_not_judged_and_the_plan_says_so(tmp_path, api):
    directory = start(tmp_path, statOrder=[order("UNIT_C", "UNIT_A")])

    result = plan(directory, "--proposals", "-", payload=[SLOW])

    assert result["screening"]["plannedRuns"] == 2
    assert any("判定していない" in note for note in result["notes"])
    assert plan(directory, *named("team"))["notes"] == []


# -- 確認試行 ----------------------------------------------------------------------


def test_finished_confirmation_runs_are_deducted_per_candidate(tmp_path, server):
    directory = start(
        tmp_path, trials="screeningRuns: 2, finalists: 2, confirmationRuns: 4", budget=100
    )
    register(directory, RATIO, SLOW, CAP)
    play(directory, "r1", "team", "ratio", phase="confirmation", runs=4)
    play(directory, "r2", "slow", phase="confirmation", runs=1)

    # 確認へ残る候補は決まっていないので、足りない数の多い候補が残るとみなす。
    every = plan(directory, *named("team", "ratio", "slow", "cap"))["confirmation"]
    assert counts(every["starts"]) == {"team": (4, 0)}
    assert (every["finalistReusedRuns"], every["finalistPlannedRuns"]) == (1, 3 + 4)
    done = plan(directory, *named("ratio", "slow"))["confirmation"]
    assert (done["finalistReusedRuns"], done["finalistPlannedRuns"]) == (5, 3)
    # 指定した候補だけでは枠が埋まらないとき、残りの枠は新しい候補とみなす。
    one = plan(directory, *named("ratio"))["confirmation"]
    assert (one["finalistReusedRuns"], one["finalistPlannedRuns"]) == (4, 4)


def test_a_new_cycle_after_confirmation_still_needs_its_own_confirmation(tmp_path, server):
    """`round` の確保は送信済みの確認試行をすべて引くので、次の候補の確認には足りない。"""
    directory = start(tmp_path, budget=10)
    register(directory, RATIO, SLOW, CAP)
    play(directory, "r1", "team", "ratio", phase="confirmation")

    result = plan(directory, *named("slow", "cap"), "--runs", 3, code=1)

    assert result["budget"]["reservedForConfirmation"] == 0
    assert result["confirmation"]["plannedRuns"] == 2
    assert (result["budget"]["shortage"], result["budget"]["limitedBy"]) == (2, "TOTAL")
    # 確認まで含めない `round` は、同じ指示を通す。
    dry = play(directory, "r2", "slow", "cap", runs=3, flags=["--dry-run"])
    assert dry["execution"]["stopReason"] == "DRY_RUN"


# -- 予算 --------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("budget", "shortage"),
    [
        pytest.param(12, 0, id="ちょうど"),
        pytest.param(11, 1, id="1戦不足"),
        pytest.param(9, 3, id="確認のぶんだけ足りない"),
    ],
)
def test_a_plan_beyond_the_budget_fails_with_the_shortage(tmp_path, api, budget, shortage):
    directory = start(tmp_path, budget=budget)

    # 一次 4案×2戦 + 確認（1候補 + 起点）×2戦 = 12戦。
    result = plan(directory, "--count", 4, "--runs", 2, code=1 if shortage else 0)

    assert (result["budget"]["shortage"], result["fits"]) == (shortage, not shortage)
    if not shortage:
        assert result["budget"]["after"] == 0
        return
    best = result["reduceTo"]
    assert plan(directory, "--count", best["candidates"], "--runs", 2)["fits"]
    plan(directory, "--count", best["candidates"] + 1, "--runs", 2, code=1)
    assert plan(directory, "--count", 4, "--runs", best["runs"])["fits"]
    plan(directory, "--count", 4, "--runs", best["runs"] + 1, code=1)


def test_reduced_numbers_count_reused_runs_in_the_written_order(tmp_path, server):
    directory = start(tmp_path, budget=16)
    register(directory, RATIO, SLOW, CAP)
    play(directory, "r1", "team", runs=3)
    listed = named("team", "ratio", "slow", "cap")

    # 残り13のうち確認に4。一次には9まで。
    result = plan(directory, *listed, "--runs", 4, code=1)

    assert result["screening"]["plannedRuns"] == 13
    assert result["reduceTo"] == {"candidates": 3, "runs": 3}
    assert plan(directory, *listed[:6], "--runs", 4)["fits"]
    assert plan(directory, *listed, "--runs", 3)["budget"]["after"] == 0


def test_fewer_finalists_do_not_free_what_round_reserves(tmp_path, api):
    """確認を減らして見積もっても、`search round` は設定の確保を残して止める。"""
    directory = start(
        tmp_path, trials="screeningRuns: 2, finalists: 3, confirmationRuns: 5", budget=30
    )
    flags = ("--count", 6, "--finalists", 1)

    result = plan(directory, *flags, code=1)

    assert (result["screening"]["plannedRuns"], result["confirmation"]["plannedRuns"]) == (12, 10)
    assert (result["budget"]["shortage"], result["budget"]["limitedBy"]) == (2, "ROUND_RESERVE")
    assert result["reduceTo"] == {"candidates": 5, "runs": 1}
    assert "search round" in invoke("search", "plan", directory, *flags, code=1).stdout


def test_confirmation_alone_beyond_the_budget_cannot_be_fixed_by_the_first_pass(tmp_path, api):
    directory = start(tmp_path, budget=3)

    assert plan(directory, "--count", 4, code=1)["reduceTo"] == {"candidates": 0, "runs": None}
    assert "確認試行だけで" in invoke("search", "plan", directory, "--count", 4, code=1).stdout


def test_reductions_match_an_exhaustive_search():
    def fits(budget, loads, runs):
        return budget.totals(loads, runs).shortage == 0

    loads = [
        CandidateLoad(is_start=True, screened=(0, 1, 2), confirmed=2),
        CandidateLoad(screened=(1, 4), confirmed=5),
        CandidateLoad(),
        CandidateLoad(screened=(0, 1, 2, 3, 4, 5), confirmed=5),
        CandidateLoad(confirmed=3),
        CandidateLoad(),
    ]
    for remaining in range(60):
        for reserve in (0, 7, 15):
            for finalists in (1, 3):
                budget = TrialBudget(remaining, reserve, finalists, 5, start_runs=3)
                if fits(budget, loads, 6):
                    continue
                best = budget.reduce(loads, 6)
                assert best["candidates"] == max(
                    (k for k in range(1, 6) if fits(budget, loads[:k], 6)), default=0
                )
                assert best["runs"] == max(
                    (r for r in range(1, 6) if fits(budget, loads, r)), default=None
                )


# -- 目安 --------------------------------------------------------------------------


def test_the_estimates_are_missing_without_results(tmp_path, server):
    directory = start(tmp_path)

    result = plan(directory, "--count", 3)

    assert (result["detectableDifference"], result["duration"]) == (None, None)
    assert result["screening"]["plannedRuns"] == 6
    table = invoke("search", "plan", directory, "--count", 3).stdout
    assert table.count("まだ出せない") == 2


@pytest.mark.parametrize("metric", ["MEAN_SCORE", "EXPECTED_DAILY_BEST"])
def test_the_detectable_difference_scales_the_measured_intervals(tmp_path, server, metric):
    directory = start(tmp_path, budget=200, objective=f"metric: {metric}")
    register(directory, RATIO, SLOW, CAP)
    play(directory, "r1", "team", "ratio", runs=25)
    play(directory, "r2", "slow", runs=16)
    play(directory, "r3", "cap", runs=15)  # 16戦に満たないので使わない

    result = plan(directory, "--count", 1, "--runs", 64, "--confirmation-runs", 100, code=1)

    report = json.loads(invoke("compare", directory, "--baseline", "team", "--json").stdout)
    key = "meanScore" if metric == "MEAN_SCORE" else "expectedBest"
    widths = []
    for row in report["comparisons"]:
        if row["pairedRuns"] >= 16:
            low, high = row[key]["confidenceInterval95"]
            widths.append((high - low) / 2 * row["pairedRuns"] ** 0.5)
    assert len(widths) == 2
    found = result["detectableDifference"]
    assert found["screening"] == {"runs": 64, "halfWidth": pytest.approx(median(widths) / 8)}
    assert found["confirmation"] == {"runs": 100, "halfWidth": pytest.approx(median(widths) / 10)}
    assert (found["baseline"], found["candidates"], found["metric"]) == ("team", 2, metric)
    # 5戦に満たない試行数では、5戦ベストの期待値そのものが出ない。
    few = plan(directory, "--count", 1, "--runs", 4)["detectableDifference"]["screening"]
    assert (few["halfWidth"] is None) == (metric == "EXPECTED_DAILY_BEST")


def test_the_duration_uses_the_rounds_that_completed(tmp_path, server):
    directory = start(tmp_path, budget=100)
    register(directory, RATIO)
    play(directory, "r1", "team", runs=6)
    play(directory, "r2", "team", phase="confirmation", runs=4)
    server.script = [("status", 422, "INVALID_COMMAND")]
    play(directory, "r3", "ratio", runs=2, code=2)
    invoke("search", "resume", directory, "--close-partial")
    for number, seconds in ((1, 30), (2, 20), (3, 9)):
        path = Path(directory) / "evaluations" / f"round-{number:05d}" / "evaluation.sqlite3"
        with sqlite3.connect(path) as db:
            db.execute(
                "UPDATE sessions SET started_at = '2026-12-25T00:00:00.000+00:00',"
                f" finished_at = '2026-12-25T00:00:{seconds:02d}.000+00:00'"
            )

    result = plan(directory, "--count", 3, "--runs", 4)

    # 10試行に50秒。完了しなかった3つ目のラウンドは数えない。
    assert result["duration"] == {
        "secondsPerRun": 5.0,
        "measuredRuns": 10,
        "screeningSeconds": 60.0,
        "confirmationSeconds": 10.0,
        "totalSeconds": 70.0,
    }
    assert "約2分" in invoke("search", "plan", directory, "--count", 3, "--runs", 4).stdout


# -- 使い方の誤り・表 --------------------------------------------------------------


def test_misuse_is_an_error(tmp_path, server):
    directory = start(tmp_path)
    register(directory, RATIO)

    def error(*flags, payload=None):
        return invoke("search", "plan", directory, *flags, payload=payload, code=1).stderr

    assert "--candidate" in error()
    assert "nobody" in error("--candidate", "nobody")
    assert "MEM_UNKNOWN" in error("--proposals", "-", payload=[change("x", "MEM_UNKNOWN")])
    server.complete_limit = 1
    play(directory, "r1", "team", "ratio", code=2, flags=["--max-requests", 1])
    assert "resume" in error("--count", 1)


def test_the_table_names_the_candidates_and_the_way_to_fit(tmp_path, server):
    directory = start(tmp_path, budget=16)
    register(directory, RATIO)
    play(directory, "r1", "team", runs=3)

    text = invoke(
        "search", "plan", directory, *named("team", "ratio"), "--count", 2, "--runs", 4, code=1
    ).stdout

    for part in ("team", "ratio", "まだ無い案 ×2", "不足 4", "上から3案まで", "3戦まで"):
        assert part in text, text


def test_labels_are_printed_as_written(tmp_path, api):
    directory = start(tmp_path)
    register(directory, change("[red]案", "MEM_RATIO"))

    assert "[red]案" in invoke("search", "plan", directory, *named("[red]案")).stdout


def test_a_plan_does_not_hold_the_search_open(tmp_path, api):
    directory = start(tmp_path)
    plan(directory, *named("team"))
    with open_exercise_search(Path(directory)) as store:
        assert store.sessions() == [] and store.rounds() == []
