"""`compare` の相手別の成績: どの相手に負けていて、試合のどこで差がつくか。"""

import pytest
import respx
from total_war_search import SWAP, FightServer, change, invoke, run, serve, write_config

# rival は5と1、weak は1。起点は3と4、入れ替えた並びは4と3。
# rival の1番手は4回に1回だけ強く、そのとき起点は1番手・2番手とも負ける。
POWERS = {
    "UNIT_A": 3,
    "UNIT_B": 4,
    "UNIT_C": 0,
    "UNIT_D": 20,
    "UNIT_E": lambda i: 9 if i % 4 == 0 else 5,
    "UNIT_F": 1,
}
ACE = change(
    {"kind": "replaceUnit", "formationNumber": 1, "index": 0, "unitId": "UNIT_D"}, label="ace"
)


@pytest.fixture
def api():
    with respx.mock:
        yield


def played(tmp_path, *proposals, runs=8, **changes):
    serve(FightServer(POWERS))
    directory = invoke("search", "init", write_config(tmp_path, **changes), "--id", "s")[
        "searchDir"
    ]
    labels = [p["label"] for p in proposals]
    if proposals:
        invoke("search", "propose", directory, "-", payload=list(proposals))
    command = {"id": "r1", "candidateIds": ["team", *labels], "runs": runs}
    invoke("search", "round", directory, "-", payload=command)
    return directory


def compared(directory, *extra):
    return invoke("compare", directory, "--baseline", "team", "--format", "json", *extra)


def table(text, title):
    """`title` の表の、見出しと罫線を除いた行。"""
    rows = text.split(title, 1)[1].split("└", 1)[0].splitlines()
    return [[c.strip() for c in row.split("│")[1:-1]] for row in rows if row.startswith("│")]


def test_the_record_against_each_opponent_is_returned(tmp_path, api):
    result = compared(played(tmp_path, ACE))

    rival, weak = result["baselineByOpponent"]
    assert (rival["id"], rival["weight"], rival["runs"]) == ("rival", 3.0, 8)
    # rival には8試行のうち6試行で、どちらの陣営でも勝つ。
    assert (rival["winRate"]["hits"], rival["winRate"]["total"]) == (12, 16)
    assert rival["winRateAsAlly"]["value"] == rival["winRateAsEnemy"]["value"] == 0.75
    low, high = rival["winRate"]["confidenceInterval95"]
    assert low < 0.75 < high
    # 1番手は必ず負ける。勝つのは2番手の2人抜き。
    assert rival["firstBoutWinRate"]["value"] == 0
    assert rival["streakRate"]["value"] == 1
    assert (rival["opponentStreakRate"]["hits"], rival["opponentStreakRate"]["total"]) == (4, 16)
    assert weak["winRate"]["value"] == 1
    assert result["baselineWeakestOpponent"] == "rival"

    [row] = result["comparisons"]
    against = {o["id"]: o for o in row["byOpponent"]}
    assert against["rival"]["candidate"]["winRate"]["value"] == 1
    assert against["rival"]["baseline"]["winRate"]["value"] == 0.75
    assert against["rival"]["delta"] == 0.25
    assert against["weak"]["delta"] == 0
    assert against["rival"]["confidenceInterval95"][1] > 0.25


def test_the_weakest_opponent_is_the_one_with_the_lowest_rate(tmp_path, api):
    # 重みの小さい相手でも、勝率が低ければ最も苦手な相手になる。
    serve(FightServer(POWERS | {"UNIT_F": 30}))
    opponents = [
        {"id": "easy", "weight": 9, "formations": [{"library": "rival"}]},
        {"id": "hard", "weight": 1, "formations": [{"library": "weak"}]},
    ]
    directory = invoke("search", "init", write_config(tmp_path, opponents=opponents), "--id", "s")[
        "searchDir"
    ]
    invoke("search", "round", directory, "-", payload={
        "id": "r1", "candidateIds": ["team"], "runs": 4,
    })  # fmt: skip

    assert compared(directory)["baselineWeakestOpponent"] == "hard"


def test_the_tables_show_every_opponent_of_the_named_candidates(tmp_path, api):
    directory = played(tmp_path, ACE, SWAP)

    text = run("compare", directory, "--baseline", "team", "--candidate", "ace").stdout

    header, *rows = [
        [c.strip() for c in line.split("│" if "│" in line else "┃")[1:-1]]
        for line in text.splitlines()
        if "team（基準）" in line or "ace" in line or ("案" in line and "┃" in line)
    ]
    assert header[-1] == "最も苦手な相手"
    assert rows[0][-1] == "rival 75.0%"
    wins = table(text, "相手別の勝率")
    assert [row[:2] for row in wins] == [
        ["team（基準）", "rival"], ["team（基準）", "weak"], ["ace", "rival"], ["ace", "weak"],
    ]  # fmt: skip
    assert wins[0][2:4] == ["8", "75.0%"] and wins[0][5:8] == ["—"] * 3
    assert wins[2][3] == "100.0%" and wins[2][5] == "+25.0"
    flows = table(text, "試合の流れ")
    assert flows[0][3].startswith("0.0%（0/16）")
    assert flows[0][5].startswith("25.0%（4/16）")
    assert "swapped" not in text


def test_the_tables_show_which_formation_beats_which(tmp_path, api):
    directory = played(tmp_path, ACE, SWAP)

    text = run("compare", directory, "--baseline", "team", "--candidate", "ace").stdout

    header = next(line for line in text.splitlines() if "自分の編成" in line)
    assert [c.strip() for c in header.split("┃")[1:-1]] == [
        "案", "相手", "自分の編成", "相手の編成1", "相手の編成2",
    ]  # fmt: skip
    rows = table(text, "編成どうしの勝敗")
    # rival の1番手には、起点の1番手は必ず負け、2番手は4回に3回勝つ。
    assert rows[0] == ["team（基準）", "rival", "編成1", "0.0%（0/16）", "—"]
    assert rows[1] == ["team（基準）", "rival", "編成2", "75.0%（12/16）", "100.0%（12/12）"]
    # weak は1編成だけで、起点の1番手に必ず負ける。戦わなかった2番手は出さない。
    assert rows[2] == ["team（基準）", "weak", "編成1", "100.0%（16/16）", "—"]
    assert rows[3][0] == "ace"
    assert {row[0] for row in rows} == {"team（基準）", "ace"}


def test_the_json_names_the_candidates(tmp_path, api):
    result = compared(played(tmp_path, ACE, SWAP))

    assert result["baselineLabels"] == ["team"]
    assert sorted(row["labels"][0] for row in result["comparisons"]) == ["ace", "swapped"]


def test_without_named_candidates_only_the_baseline_is_broken_down(tmp_path, api):
    text = run("compare", played(tmp_path, ACE), "--baseline", "team").stdout

    assert {row[0] for row in table(text, "相手別の勝率")} == {"team（基準）"}
    assert "--candidate" in text


def test_try_breaks_down_the_new_candidate(tmp_path, api):
    serve(FightServer(POWERS))
    directory = invoke("search", "init", write_config(tmp_path), "--id", "s")["searchDir"]

    text = run(
        "search", "try", directory, "-", "--baseline", "team", "--round-id", "t1", payload=ACE
    ).stdout

    assert {row[0] for row in table(text, "相手別の勝率")} == {"team（基準）", "ace"}


def test_a_single_opponent_is_not_called_the_weakest(tmp_path, api):
    only = [{"id": "rival", "formations": [{"library": "rival"}]}]

    text = run("compare", played(tmp_path, opponents=only), "--baseline", "team").stdout

    assert "最も苦手な相手" not in text
    assert [row[1] for row in table(text, "相手別の勝率")] == ["rival"]


def test_nothing_is_broken_down_before_the_first_trial(tmp_path, api):
    serve(FightServer(POWERS))
    directory = invoke("search", "init", write_config(tmp_path), "--id", "s")["searchDir"]

    result = compared(directory)
    assert (result["baselineByOpponent"], result["baselineWeakestOpponent"]) == ([], None)
    assert "相手別の勝率" not in run("compare", directory, "--baseline", "team").stdout
