"""総力戦の `search report`（notes.md の結果の節）と `search export-formation`。"""

from pathlib import Path

import pytest
import respx
import yaml
from total_war_search import (
    CONFIG,
    SPEED,
    SWAP,
    FightServer,
    change,
    invoke,
    run,
    serve,
    write_config,
)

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


def init(tmp_path, *proposals, **changes):
    directory = invoke("search", "init", write_config(tmp_path, **changes), "--id", "s")[
        "searchDir"
    ]
    if proposals:
        invoke("search", "propose", directory, "-", payload=list(proposals))
    return Path(directory)


def play(directory, name, *candidates, code=0, flags=(), **command):
    payload = {"id": name, "candidateIds": list(candidates)} | command
    return invoke("search", "round", directory, "-", *flags, payload=payload, code=code)


def section(directory, *flags, baseline="team"):
    result = run("search", "report", directory, "--baseline", baseline, "--dry-run", *flags)
    assert result.exit_code == 0, (result.output, result.exception)
    return result.stdout


def part(text, heading):
    return text.split(f"### {heading}\n", 1)[1].split("\n### ", 1)[0]


def rows(text, title=None):
    """表の中身。`title` があれば、その太字の見出しの表だけ。"""
    if title is not None:
        text = text.split(f"**{title}**", 1)[1].split("\n**", 1)[0]
    lines = [line for line in text.splitlines() if line.startswith("|")]
    return [[c.strip() for c in line.split(" | ")] for line in (x.strip("| ") for x in lines[2:])]


# -- 結果の節 --------------------------------------------------------------------


def test_the_report_says_which_opponent_is_lost_and_how(tmp_path, api):
    serve(FightServer(POWERS))
    directory = init(tmp_path, SWAP, ACE)
    play(directory, "r1", "team", "swapped", "ace", runs=8)
    play(directory, "c1", "team", "ace", runs=4, phase="confirmation")

    text = section(directory)

    opponents = rows(part(text, "相手"))
    assert opponents[0] == ["rival", "3（75%）", "1", "UNIT_E（前0・Lv260）", "MEM_Y"]
    assert [row[:3] for row in opponents[1:]] == [
        ["rival", "3（75%）", "2"],
        ["weak", "1（25%）", "1"],
    ]
    screening = part(text, "一次試行")
    assert rows(screening)[0][:3] == ["team（基準）", "8", "81.2%"]
    assert rows(screening)[1][:4] == ["ace", "8", "100.0%", "+18.8"]
    wins = rows(screening, "相手別の勝率")
    assert [row[:4] for row in wins[:2]] == [
        ["team（基準）", "rival", "8", "75.0%"], ["team（基準）", "weak", "8", "100.0%"],
    ]  # fmt: skip
    bouts = rows(screening, "編成どうしの勝敗")
    assert bouts[1] == ["team（基準）", "rival", "編成2", "75.0%（12/16）", "100.0%（12/12）"]
    losses = rows(screening, "最も多い負け方")
    assert losses[0] == ["team", "rival", "4/16", "自1-相1 負け → 自2-相1 負け", "4", "0（味方側）"]
    # 負けていない相手と、負けの無い案は出さない。
    assert {row[0] for row in losses} == {"team", "swapped"}
    assert rows(part(text, "確認試行"))[1][0] == "ace"
    assert "重み付きの勝率（引き分けは 0.5勝）" in part(text, "設定")
    assert "送った戦 128 / 2,000" in part(text, "予算")
    # ace は1番手が代わっている。
    assert any("UNIT_D" in " ".join(row) for row in rows(part(text, "出撃順の編成")))


def test_the_section_is_written_between_the_marks(tmp_path, api):
    serve(FightServer(POWERS))
    directory = init(tmp_path)
    play(directory, "r1", "team", runs=2)

    first = invoke("search", "report", directory, "--baseline", "team")
    assert first == {"path": str(directory / "notes.md"), "status": "CREATED"}
    notes = directory / "notes.md"
    notes.write_text(notes.read_text(encoding="utf-8") + "\n手で書いた考察\n", encoding="utf-8")
    play(directory, "r2", "team", runs=4)

    assert invoke("search", "report", directory, "--baseline", "team")["status"] == "UPDATED"
    assert "手で書いた考察" in notes.read_text(encoding="utf-8")
    assert invoke("search", "report", directory, "--baseline", "team")["status"] == "UNCHANGED"


def test_battles_that_are_still_missing_are_counted_one_by_one(tmp_path, api):
    server = serve(FightServer(POWERS, complete_limit=10))
    directory = init(tmp_path)
    play(directory, "r1", "team", runs=4, flags=("--max-requests", "1"), code=2)
    server.complete_limit = None
    invoke("search", "resume", directory, "--close-partial")

    # 16戦のうち10戦が終わっている。同じ番号のほかの対戦が終わっていても、埋まったことにしない。
    assert "まだ 6戦埋まっていない（team 6）" in section(directory)

    play(directory, "r2", "team", runs=4)
    assert "埋まっていない" not in section(directory)


def test_a_long_comparison_is_cut_but_confirmed_candidates_stay(tmp_path, api):
    serve(FightServer(POWERS))
    directory = init(tmp_path, SWAP, ACE)
    play(directory, "r1", "team", "swapped", "ace", runs=8)
    play(directory, "c1", "team", "swapped", runs=4, phase="confirmation")

    screening = part(section(directory, "--top", "1"), "一次試行")

    assert [row[0] for row in rows(screening)[:3]] == ["team（基準）", "ace", "swapped"]
    third = change({"kind": "replaceUnit", "formationNumber": 2, "index": 0, "unitId": "UNIT_D"})
    invoke("search", "propose", directory, "-", payload=third | {"label": "third"})
    play(directory, "r3", "third", runs=8)
    screening = part(section(directory, "--top", "1"), "一次試行")
    assert "差の上位に入らない候補 1件は省いた" in screening


def test_a_confirmed_candidate_can_be_the_baseline_when_the_start_was_not_confirmed(tmp_path, api):
    serve(FightServer(POWERS))
    directory = init(tmp_path, SWAP, ACE)
    play(directory, "r1", "team", "swapped", "ace", runs=8)
    play(directory, "c1", "ace", "swapped", runs=4, phase="confirmation")

    # 確認試行をしていない起点を基準にすると、確認した案の成績も出ない。
    assert "基準 team の試行が無いので比べられない" in part(section(directory), "確認試行")
    confirmed = part(section(directory, baseline="ace"), "確認試行")
    assert [row[0] for row in rows(confirmed)[:2]] == ["ace（基準）", "swapped"]
    assert rows(confirmed)[0][1:3] == ["4", "100.0%"]


def test_a_report_before_the_first_trial_says_so(tmp_path, api):
    serve(FightServer(POWERS))

    text = section(init(tmp_path, SWAP))

    assert "この段階の試行はまだ無い" in part(text, "一次試行")
    assert "ラウンドはまだ無い" in part(text, "ラウンド")


# -- 書き出し --------------------------------------------------------------------


def test_an_adopted_candidate_starts_the_next_search(tmp_path, api):
    serve(FightServer(POWERS))
    directory = init(tmp_path, SWAP)
    library = tmp_path / "formations"

    exported = invoke(
        "search", "export-formation", directory, "swapped", "--as", "adopted",
        "--formations-dir", library, "--note", "速い順",
    )  # fmt: skip

    assert [f["formationId"] for f in exported["formations"]] == ["adopted-1", "adopted-2"]
    text = (library / "adopted-1.yaml").read_text(encoding="utf-8")
    assert "`total-war-lab search export-formation`" in text
    saved = yaml.safe_load(text)
    assert saved["note"] == "速い順（総力戦の出撃順 1/2: adopted-1 → adopted-2）"
    assert [u["unitDefinitionId"] for u in saved["units"]] == ["UNIT_B", "UNIT_C"]

    cid = exported["candidateId"]
    config = write_config(tmp_path, starts=[exported["start"]])
    [again] = invoke("search", "init", config, "--id", "s2")["initialCandidates"]
    assert again["candidateId"] == cid


def test_gears_written_in_the_start_are_exported(tmp_path, api):
    serve(FightServer(POWERS))
    config = write_config(tmp_path, inputs=CONFIG["inputs"])
    first = tmp_path / "formations" / "first.yaml"
    body = yaml.safe_load(first.read_text(encoding="utf-8"))
    body["units"][0]["gears"] = [SPEED | {"grade": "S"}]
    first.write_text(yaml.safe_dump(body), encoding="utf-8")
    directory = invoke("search", "init", config, "--id", "s")["searchDir"]

    invoke(
        "search", "export-formation", directory, "team", "--as", "kept",
        "--formations-dir", tmp_path / "formations",
    )  # fmt: skip

    saved = yaml.safe_load((tmp_path / "formations" / "kept-1.yaml").read_text(encoding="utf-8"))
    assert saved["units"][0]["gears"] == [SPEED | {"grade": "S"}]
