"""`search report`: `notes.md` の結果の節を探索DBから作り、目印の外は変えない。"""

import hashlib
import json
import os
import sqlite3
from pathlib import Path

import httpx
import pytest

from mlgg_lab_common.interactive.notes_file import BEGIN, END
from scored_server import ScoredServer
from stat_search_engine import ATTACK_S, SPEED_A, SPEED_D, URL, aim, init, invoke, order

EVALUATION_PATH = "/api/v1/tactical-exercise-evaluations"
# 起点（MEM_PLAIN）とのスコア差。
DELTAS = {
    "MEM_PLAIN": lambda i: 0,
    "MEM_RATIO": lambda i: -50_000 - i,
    "MEM_SLOW": lambda i: 20_000 + i,
    "MEM_CAP": lambda i: 50_000 + i,
}
SETTINGS = (
    "moves: { replaceMemories: true, replaceUnits: true, moveUnits: true }\n"
    "space: { unitPool: [UNIT_A, UNIT_B, UNIT_C, UNIT_OUT],"
    " memoryPool: [MEM_PLAIN, MEM_RATIO, MEM_SLOW, MEM_CAP] }\n"
)


@pytest.fixture
def server(api):
    fake = ScoredServer(DELTAS)

    def answer(request):
        exchange = fake.post_json(EVALUATION_PATH, json.loads(request.content))
        return httpx.Response(exchange.status or 200, content=exchange.body)

    api.post(URL + EVALUATION_PATH).mock(side_effect=answer)
    return fake


def memory(label, memory_id, parent="team"):
    return change(
        label, {"kind": "replaceMemory", "index": 0, "memoryId": memory_id}, parent=parent
    )


def change(label, *operations, parent="team"):
    return {"parent": parent, "label": label, "operations": list(operations)}


def start(tmp_path, *changes, gears=None, **options) -> Path:
    directory = init(
        tmp_path,
        gears or {},
        **{
            "memories": "MEM_PLAIN",
            "settings": SETTINGS,
            "objective": "metric: EXPECTED_DAILY_BEST, bestOf: 2",
            "trials": "screeningRuns: 4, finalists: 1, confirmationRuns: 6",
        }
        | options,
    )
    changes = changes or (
        memory("bad", "MEM_RATIO"),
        memory("fine", "MEM_SLOW"),
        memory("good", "MEM_CAP"),
    )
    invoke("search", "propose", directory, "-", payload=list(changes))
    return Path(directory)


def play(directory, name, *candidates, flags=(), code=0, **command):
    payload = {"id": name, "candidateIds": list(candidates), **command}
    return invoke("search", "round", directory, "-", *flags, payload=payload, code=code)


def report(directory, *flags, baseline="team", code=0):
    return invoke("search", "report", directory, "--baseline", baseline, *flags, code=code)


def section(directory, *flags, **options):
    return report(directory, "--dry-run", *flags, **options).stdout


def notes(directory):
    return (directory / "notes.md").read_bytes()


def part(text, heading):
    """見出しから、次の同じ深さの見出しまで。"""
    return text.split(f"### {heading}\n", 1)[1].split("\n### ", 1)[0]


def table(text):
    return [line for line in text.splitlines() if line.startswith("|")]


def names(text):
    return [line.split(" | ")[0].removeprefix("| ") for line in table(text)[2:]]


def compare(directory, *flags):
    return invoke("compare", directory, "--baseline", "team", "--format", "markdown", *flags).stdout


def snapshot(directory):
    """探索ディレクトリの全ファイル（`notes.md` を除く）の中身と更新時刻。"""
    return {
        str(path.relative_to(directory)): (
            hashlib.sha256(path.read_bytes()).hexdigest(),
            path.stat().st_mtime_ns,
        )
        for path in directory.rglob("*")
        if path.is_file() and path.name != "notes.md"
    }


# -- ファイルの書き換え ----------------------------------------------------------


def test_a_missing_file_is_created_with_the_headings_and_the_markers(tmp_path, server):
    directory = start(tmp_path)

    result = json.loads(report(directory).stdout)

    assert result == {"path": str(directory / "notes.md"), "status": "CREATED"}
    text = notes(directory).decode()
    headings = [line for line in text.splitlines() if line.startswith(("# ", "## "))]
    assert headings[1:] == ["## ルール", "## 起点", "## 結果", "## 採用案"]
    assert text.index("## 結果") < text.index(BEGIN) < text.index(END) < text.index("## 採用案")


def test_everything_outside_the_markers_stays_byte_for_byte(tmp_path, server):
    directory = start(tmp_path)
    before = "# 手書き  \r\n\r\n末尾の空白 \t\n".encode() + b"\xff\n"
    after = "\r\n  \n## 採用案\n改行で終わらない  ".encode()
    path = directory / "notes.md"
    path.write_bytes(before + BEGIN.encode() + b"\nold\n" + END.encode() + after)

    assert json.loads(report(directory).stdout)["status"] == "UPDATED"

    written = notes(directory)
    assert written.startswith(before + BEGIN.encode())
    assert written.endswith(END.encode() + after)
    assert b"old" not in written
    inside = written[len(before) + len(BEGIN) : -len(END) - len(after)].decode()
    assert inside.strip() == section(directory).strip()


def test_the_file_changes_only_when_trials_are_added(tmp_path, server):
    directory = start(tmp_path)
    play(directory, "r1", "team", "good", runs=2)
    report(directory)
    path = directory / "notes.md"
    path.write_bytes(
        notes(directory).replace("## 採用案\n".encode(), "## 採用案\n\n手書き。\n".encode())
    )
    first, os_time = notes(directory), path.stat().st_mtime_ns

    assert json.loads(report(directory).stdout)["status"] == "UNCHANGED"
    assert (notes(directory), path.stat().st_mtime_ns) == (first, os_time)

    play(directory, "r2", "team", "good", runs=4)
    assert json.loads(report(directory).stdout)["status"] == "UPDATED"
    second = notes(directory)
    head, tail = first.split(BEGIN.encode())[0], first.split(END.encode())[1]
    assert second != first and "手書き。".encode() in tail
    assert second.startswith(head + BEGIN.encode()) and second.endswith(END.encode() + tail)


@pytest.mark.parametrize(
    "content",
    [
        "# 目印なし\n",
        f"{BEGIN}\n",
        f"{END}\n",
        f"{END}\n{BEGIN}\n",
        f"{BEGIN}\n{END}\n{BEGIN}\n{END}\n",
        f"{BEGIN}\n{BEGIN}\n{END}\n",
        "",
    ],
    ids=["none", "begin", "end", "reversed", "twice", "two-begins", "empty"],
)
def test_a_file_without_exactly_one_pair_of_markers_is_left_alone(tmp_path, server, content):
    directory = start(tmp_path)
    (directory / "notes.md").write_text(content, encoding="utf-8")

    output = report(directory, code=1).output

    assert notes(directory) == content.encode()
    assert BEGIN in output and END in output


def test_a_label_that_looks_like_a_marker_does_not_break_the_next_run(tmp_path, server):
    directory = start(tmp_path, memory(f"x {END}", "MEM_CAP"))
    report(directory)

    assert json.loads(report(directory).stdout)["status"] == "UNCHANGED"


def test_a_linked_file_is_written_through_and_keeps_its_permissions(tmp_path, server):
    directory = start(tmp_path)
    real = tmp_path / "elsewhere.md"
    real.write_text(f"{BEGIN}\n{END}\n", encoding="utf-8")
    real.chmod(0o600)
    (directory / "notes.md").symlink_to(real)

    report(directory)

    assert (directory / "notes.md").is_symlink()
    assert "### 設定" in real.read_text(encoding="utf-8")
    assert os.stat(real).st_mode & 0o777 == 0o600


# -- 読み取りだけ -----------------------------------------------------------------


def test_dry_run_prints_the_section_and_writes_nothing(tmp_path, server):
    directory = start(tmp_path)

    text = section(directory)

    assert "### 設定" in text and BEGIN not in text
    assert not (directory / "notes.md").exists()


def test_the_search_is_not_changed_and_the_api_is_not_called(tmp_path, api, server):
    directory = start(tmp_path)
    play(directory, "r1", "team", "good")
    # 決定の表と、起点のラベルを付ける前に作った探索。通常のコマンドは開いたときに書き足す。
    with sqlite3.connect(directory / "search.sqlite3") as db:
        db.execute("DROP TABLE round_decisions")
        db.execute("DROP TABLE instructions")
        db.execute("DELETE FROM labels WHERE label = 'team'")
        db.execute("ALTER TABLE round_requests DROP COLUMN opponent_id")
        db.execute("ALTER TABLE round_requests DROP COLUMN side")
        db.execute("PRAGMA user_version = 3")
    before, calls = snapshot(directory), len(api.calls)

    text = section(directory)
    report(directory)

    assert snapshot(directory) == before
    assert len(api.calls) == calls
    assert names(part(text, "一次試行"))[0] == "team"


# -- 設定と候補 ------------------------------------------------------------------


def test_the_settings_are_summarized_with_the_warnings(tmp_path, server):
    directory = start(
        tmp_path,
        memory("good", "MEM_CAP"),
        gear="mode: ADJUSTABLE, adjustableUnitIds: [UNIT_A, UNIT_B], allowedStats: [ACTION_SPEED],"
        " appliesTo: CHANGED, resourceLimits: [{ stat: ACTION_SPEED, tier: III, maxCount: 4 }]",
        settings=SETTINGS + "trainingOverrides: { UNIT_C: { level: 300, rank: 3,"
        " gears: [{ stat: ATTACK, tier: III, grade: S }], module: { hp: { fixed: 100 } } } }\n",
        statOrder=[order("UNIT_A", "UNIT_B", cid="speed")],
        targeting=[aim("UNIT_A", cid="buff", required=False)],
        memories="MEM_PLAIN",
    )

    text = part(section(directory), "設定")

    assert "相手: `UNIT_E`（前1）" in text
    assert "起点: team（`c-" in text
    assert "指標: 2戦ベスト期待値" in text
    assert "`speed`: ACTION_SPEED の順に [UNIT_A → UNIT_B]" in text
    assert "`buff`（任意）: SKL_B_PS1 TGT_TOP の相手が UNIT_A" in text
    for word in ("UNIT_A・UNIT_B", "ACTION_SPEED", "変えたギア", "4個まで"):
        assert word in text
    assert "在庫" not in text
    assert "UNIT_C: レベル 300、ランク 3、ギア ATTACK III S、モジュール hp fixed 100" in text


def test_a_plain_search_says_what_is_not_set(tmp_path, server):
    directory = start(
        tmp_path, memory("good", "MEM_CAP"), gear="mode: FIXED", objective="metric: MEAN_SCORE"
    )

    text = part(section(directory), "設定")

    assert "指標: 1戦平均" in text
    assert "制約: なし" in text
    assert "ギア: 固定" in text
    assert "育成の上書き: なし" in text


def test_the_warnings_of_the_search_are_listed_once(tmp_path, server):
    fast = {"kind": "setGears", "index": 2, "gears": [SPEED_A] * 3}
    directory = start(
        tmp_path,
        change("fast", fast),
        gears={"UNIT_OUT": [SPEED_A] * 3},
        statOrder=[order("UNIT_C", "UNIT_A")],
    )
    [warning] = [
        w
        for w in json.loads(invoke("search", "status", directory).stdout)["warnings"]
        if "order" in w
    ]
    play(directory, "r1", "team", runs=2)

    text = section(directory)

    assert text.count(warning) == 1 and warning in part(text, "設定")


def test_each_candidate_shows_its_change_from_the_start(tmp_path, server):
    directory = start(
        tmp_path,
        memory("mem", "MEM_CAP"),
        change("gear", {"kind": "setGears", "index": 0, "gears": [SPEED_D, ATTACK_S]}),
        change("unit", {"kind": "replaceUnit", "index": 1, "unitId": "UNIT_OUT"}),
        change(
            "order",
            {"kind": "replaceUnit", "index": 0, "unitId": "UNIT_OUT"},
            {"kind": "replaceUnit", "index": 1, "unitId": "UNIT_A"},
            {"kind": "replaceUnit", "index": 0, "unitId": "UNIT_B"},
        ),
        change("place", {"kind": "swapPositions", "first": 0, "second": 1}),
        # 親が起点でなくても、起点からの変更をすべて書く。
        change("child", {"kind": "setGears", "index": 0, "gears": []}, parent="mem"),
        gears={"UNIT_A": [SPEED_A, ATTACK_S], "UNIT_OUT": [SPEED_D]},
    )

    rows = {
        line.split(" | ")[0].removeprefix("| "): line
        for line in table(part(section(directory), "候補"))
    }

    assert "起点そのもの" in rows["team"]
    assert "メモリー1枠: MEM_PLAIN → MEM_CAP" in rows["mem"]
    assert "UNIT_A: −ACTION_SPEED III A、+ACTION_SPEED III D" in rows["gear"]
    assert "2枠: UNIT_B → UNIT_OUT" in rows["unit"]
    assert "並び: UNIT_B → UNIT_A → UNIT_C" in rows["order"]
    assert "UNIT_A の配置: 前0 → 後1" in rows["place"]
    assert "UNIT_B の配置: 後1 → 前0" in rows["place"]
    assert "MEM_CAP<br>UNIT_A: −ACTION_SPEED III A、−ATTACK III S" in rows["child"]
    with sqlite3.connect(directory / "search.sqlite3") as db:
        [cid] = db.execute("SELECT candidate_id FROM labels WHERE label = 'mem'").fetchone()
    assert f"`{cid}`" in rows["mem"]


def test_a_search_with_two_starts_compares_each_candidate_with_its_own_start(tmp_path, server):
    directory = start(
        tmp_path,
        memory("from-other", "MEM_CAP", parent="other"),
        other_start_gears={"UNIT_A": [SPEED_A]},
        gears={"UNIT_A": [SPEED_A]},
        start_gears={"UNIT_A": []},
    )

    rows = {
        line.split(" | ")[0].removeprefix("| "): line
        for line in table(part(section(directory), "候補"))
    }

    assert "起点そのもの" in rows["other"]
    assert "| other | メモリー1枠: MEM_PLAIN → MEM_CAP |" in rows["from-other"]


def test_pipes_in_labels_do_not_break_the_tables(tmp_path, server):
    directory = start(tmp_path, memory("a|b", "MEM_CAP"))
    play(directory, "r1", "team", "a|b", runs=2)

    text = section(directory)

    assert r"| a\|b | `c-" in part(text, "候補")
    assert r"| a\|b | 2 |" in part(text, "一次試行")


# -- ラウンドと予算 ----------------------------------------------------------------


def test_the_rounds_the_environment_and_the_budget_are_listed(tmp_path, server):
    directory = start(tmp_path)
    play(directory, "pick", "team", "good", runs=3)
    play(directory, "confirm", "team", "good", phase="confirmation")

    text = section(directory)

    rounds = part(text, "ラウンド")
    assert table(rounds)[2:] == [
        "| pick | 一次 | 2 | 6 | 完了 |",
        "| confirm | 確認 | 2 | 12 | 完了 |",
    ]
    assert f"engineRevision `{server.engine_revision}`" in rounds
    assert f"catalogRevision `{server.catalog_revision}`" in rounds
    budget = part(text, "予算")
    assert "送った試行 18 / 40" in budget and "残り 22" in budget


def test_an_open_round_is_the_first_thing_in_the_section(tmp_path, server):
    directory = start(tmp_path, budget=200)
    play(
        directory, "r1", "team", "good", "fine", runs=30,
        flags=["--max-requests", 1, "--max-runs-per-request", 20], code=2,
    )  # fmt: skip

    text = section(directory)

    assert text.index("途中の結果") < text.index("### ")
    assert "r1" in text.split("### ")[0] and "20/90" in text.split("### ")[0]
    assert "| r1 | 一次 | 3 | 20/90 | 開いている |" in part(text, "ラウンド")

    invoke("search", "resume", directory)
    assert "途中の結果" not in section(directory)


def test_trials_left_out_when_a_round_was_closed_are_reported_until_they_are_filled(
    tmp_path, server
):
    directory = start(tmp_path, budget=200)
    play(
        directory, "r1", "team", "good", runs=30,
        flags=["--max-requests", 1, "--max-runs-per-request", 20], code=2,
    )  # fmt: skip
    invoke("search", "resume", directory, "--close-partial")

    text = section(directory)
    assert "40試行" in text.split("### ")[0]
    assert "| r1 | 一次 | 2 | 20/60 | 未完了のまま閉じた |" in part(text, "ラウンド")

    play(directory, "r2", "team", "good", runs=30)
    assert "途中の結果" not in section(directory)


# -- 比較 ------------------------------------------------------------------------


def test_the_comparison_is_the_one_compare_prints(tmp_path, server):
    directory = start(tmp_path)
    play(directory, "r1", "team", "good", "bad", runs=4)
    play(directory, "c1", "team", "good", phase="confirmation")

    text = section(directory)

    assert compare(directory).strip() == part(text, "一次試行").strip()
    assert compare(directory, "--phase", "confirmation").strip() == part(text, "確認試行").strip()
    assert names(part(text, "一次試行")) == ["team", "good", "bad"]


def test_a_search_without_results_says_so(tmp_path, server):
    directory = start(tmp_path)

    text = section(directory)

    assert "試行はまだ無い" in part(text, "一次試行")
    assert "試行はまだ無い" in part(text, "確認試行")
    assert "ラウンドはまだ無い" in part(text, "ラウンド")
    # 試行が無くても、登録した候補は分かる。
    assert names(part(text, "候補")) == ["team", "bad", "fine", "good"]
    assert "付与先一致率" not in text


def test_screening_only_leaves_the_confirmation_empty(tmp_path, server):
    directory = start(tmp_path)
    play(directory, "r1", "team", "good", runs=4)

    text = section(directory)

    assert table(part(text, "一次試行")) and not table(part(text, "確認試行"))


def test_a_baseline_without_trials_cannot_be_compared(tmp_path, server):
    directory = start(tmp_path)
    play(directory, "r1", "good", "fine", runs=4)

    text = part(section(directory), "一次試行")

    assert not table(text)
    assert "team の試行が無い" in text and "2件" in text


def test_top_omits_the_rest_but_keeps_the_confirmed_candidates(tmp_path, server):
    directory = start(tmp_path)
    play(directory, "r1", "team", "good", "fine", "bad", runs=4)
    play(directory, "c1", "team", "bad", phase="confirmation")

    text = section(directory, "--top", 1)

    screening = part(text, "一次試行")
    assert names(screening) == ["team", "good", "bad"]
    assert table(screening) == [
        line for line in table(compare(directory)) if not line.startswith("| fine ")
    ]
    assert "1件は省いた" in screening
    assert "fine の +2万（2戦ベスト期待値、4試行）" in screening
    assert names(part(text, "確認試行")) == ["team", "bad"]
    # 比較の表に出た候補は、候補の表でも必ず引ける。
    assert names(part(text, "候補")) == ["team", "good", "bad"]
    assert "ほかに登録済みの候補が 1件" in part(text, "候補")


def test_the_mean_objective_keeps_the_best_means(tmp_path, server):
    """1戦平均が目的なら、5戦ベストの順で上位に入らない案も省かない。"""
    server.deltas = DELTAS | {"MEM_RATIO": lambda i: 400_000 if i == 0 else -120_000}
    directory = start(tmp_path, objective="metric: MEAN_SCORE, bestOf: 4")
    play(directory, "r1", "team", "good", "bad", "fine", runs=4)
    assert names(compare(directory))[1] == "bad"

    screening = part(section(directory, "--top", 1), "一次試行")

    assert names(screening) == ["team", "good"]
    assert "2件は省いた" in screening and "（1戦平均、4試行）" in screening


def test_top_is_chosen_by_the_difference_when_the_paired_trials_differ(tmp_path, server):
    """対応する試行が候補ごとに違うと、期待値の順と差の順は一致しない。"""
    directory = start(tmp_path)
    play(directory, "r1", "team", "good", runIndices=[0, 1])
    # 起点のスコアが高い番号だけを試したので、差は小さくても期待値は good より高い。
    play(directory, "r2", "team", "fine", runIndices=[10, 11])
    assert names(compare(directory)) == ["team", "fine", "good"]

    screening = part(section(directory, "--top", 1), "一次試行")

    assert names(screening) == ["team", "good"]
    assert "fine の +2万（2戦ベスト期待値、2試行）" in screening
    # 残す候補は差で選んでも、並びは compare と同じ。
    assert names(part(section(directory), "一次試行")) == ["team", "fine", "good"]


def test_confirmed_candidates_without_paired_trials_are_kept(tmp_path, server):
    directory = start(tmp_path)
    play(directory, "r1", "team", "good", runIndices=[0, 1])
    play(directory, "r2", "bad", "fine", runIndices=[2, 3])
    play(directory, "c1", "team", phase="confirmation", runIndices=[0, 1])
    play(directory, "c2", "bad", phase="confirmation", runIndices=[2, 3, 4])

    text = section(directory, "--top", 1)

    confirmation = part(text, "確認試行")
    assert names(confirmation) == ["team", "bad"]
    assert "| bad | 0 | — | — | — | — | — |" in confirmation
    assert "比べられない: bad（3試行）" in confirmation
    assert "2件は省いた" in confirmation
    # 確認した候補は、一次の試行が対応しなくても残す。確認していない fine は省く。
    screening = part(text, "一次試行")
    assert names(screening) == ["team", "good", "bad"]
    assert "比べられない: bad（2試行）" in screening and "1件は省いた" in screening
    assert names(part(text, "候補")) == ["team", "good", "bad"]


def test_confirmed_candidates_are_listed_even_if_the_baseline_was_not_confirmed(tmp_path, server):
    directory = start(tmp_path)
    play(directory, "r1", "team", "good", runs=4)
    play(directory, "c1", "bad", phase="confirmation", runIndices=[0, 1])

    text = section(directory, "--top", 1)

    confirmation = part(text, "確認試行")
    assert not table(confirmation)
    assert names(part(text, "一次試行")) == ["team", "good", "bad"]
    assert "team の試行が無い" in confirmation and "bad（2試行）" in confirmation
    assert "bad" in names(part(text, "候補"))


def test_candidates_confirmed_without_screening_stay_in_the_screening_table(tmp_path, server):
    directory = start(tmp_path)
    play(directory, "r1", "team", "good", "fine", runs=4)
    play(directory, "c1", "team", "bad", phase="confirmation")

    screening = part(section(directory, "--top", 1), "一次試行")

    assert names(screening) == ["team", "good", "bad"]
    assert "| bad | 0 | — | — | — | — | — |" in screening
    assert "比べられない: bad（この段階の試行なし）" in screening
    # 残した候補は、試行が無くて省いた件数にも、上位に入らず省いた件数にも数えない。
    assert "試行の無い候補" not in screening
    assert "差の上位に入らない候補 1件は省いた" in screening


def test_candidates_confirmed_without_screening_are_named_without_a_baseline(tmp_path, server):
    directory = start(tmp_path)
    play(directory, "r1", "good", runs=4)
    play(directory, "c1", "team", "bad", phase="confirmation")

    screening = part(section(directory), "一次試行")

    assert not table(screening)
    assert "この段階の試行がある候補 1件" in screening
    assert "確認試行をした候補: bad（この段階の試行なし）" in screening


def test_candidates_stopped_early_keep_their_verdict(tmp_path, server):
    directory = start(
        tmp_path, trials="screeningRuns: 32, finalists: 1, confirmationRuns: 2", budget=400
    )
    play(
        directory, "s", "team", "bad", "good",
        flags=["--until-separated", "--baseline", "team"],
    )  # fmt: skip

    [bad] = [line for line in table(part(section(directory), "一次試行")) if "| bad |" in line]

    assert "下（8戦で打ち切り）" in bad


def test_an_unknown_baseline_is_an_error(tmp_path, server):
    directory = start(tmp_path)

    assert "nobody" in report(directory, baseline="nobody", code=1).output
    assert not (directory / "notes.md").exists()
