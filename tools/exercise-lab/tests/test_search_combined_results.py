"""複合戦術演習の `compare` の編成ごとの成績と、`search plan` の編成番号ごとの差の目安。"""

import pytest

from combined_search import change, init, invoke, run, serve, start
from exercise_lab.compare_table import compare_rows, format_man, format_signed, render_markdown

SWAP_FIRST = {"kind": "moveUnit", "formationNumber": 1, "index": 0}
FIRST = SWAP_FIRST | {"position": {"column": 2, "row": "FRONT"}}
SECOND = {"kind": "swapMemories", "formationNumber": 2, "first": 0, "second": 1}
THIRD = {
    "kind": "moveUnit",
    "formationNumber": 3,
    "index": 0,
    "position": {"column": 1, "row": "REAR"},
}
CHANGES = {"変更1": FIRST, "変更2": SECOND, "変更3": THIRD}


def play(directory, *references, name="r1", runs=8, code=0, **options):
    payload = {"id": name, "candidateIds": list(references), "runs": runs} | options
    return invoke("search", "round", directory, "-", payload=payload, code=code)


def register(directory):
    payload = [change(operation, label=label) for label, operation in CHANGES.items()]
    invoke("search", "propose", directory, "-", payload=payload)


def total_table(output):
    """markdown の出力のうち、合計の表の行。案の名前から、列の名前ごとの値を引く。"""
    table = [cells(line) for line in output.split("編成ごとの成績")[0].splitlines() if "|" in line]
    header, separator, *rows = table
    assert {len(row) for row in table} == {len(header)}
    assert [cell == "---:" for cell in separator] == [
        name not in ("案", "判定", "付与先一致率") for name in header
    ]
    return {row[0]: dict(zip(header, row, strict=True)) for row in rows}


def compared(directory, *references, baseline="baseline"):
    flags = [part for reference in references for part in ("--candidate", reference)]
    return invoke("compare", directory, "--baseline", baseline, *flags, "--json")


def by_label(directory, result):
    rows = invoke("search", "candidates", directory)["candidates"]
    names = {row["candidateId"]: row["labels"][0] for row in rows}
    return {names[row["candidateId"]]: row for row in result["comparisons"]}


def cells(line):
    return [cell.strip() for cell in line.strip().strip("|").split("|")]


def formation_table(text):
    """markdown の出力のうち、編成ごとの表の行。"""
    lines = text.split("編成ごとの成績")[1].splitlines()
    rows = [cells(line) for line in lines if line.startswith("|")]
    return rows[0], rows[2:]


# -- compare -------------------------------------------------------------------


def test_only_the_changed_formation_and_the_later_ones_differ_from_the_baseline(workspace):
    directory, _ = init(workspace)
    register(directory)
    serve()
    play(directory, "baseline", *CHANGES)

    rows = by_label(directory, compared(directory, *CHANGES))

    def same(label):
        return [row["baseline"] == row["candidate"] for row in rows[label]["formations"]]

    assert {label: same(label) for label in CHANGES} == {
        "変更1": [False, False, False],
        "変更2": [True, False, False],
        "変更3": [True, True, False],
    }
    assert [row["changed"] for row in rows["変更2"]["formations"]] == [False, True, False]
    assert "formationMismatches" not in compared(directory, *CHANGES)


def test_the_formation_scores_add_up_to_the_total(workspace):
    directory, _ = init(workspace)
    register(directory)
    serve()
    play(directory, "baseline", *CHANGES)

    for row in compared(directory, *CHANGES)["comparisons"]:
        assert [f["formationNumber"] for f in row["formations"]] == [1, 2, 3]
        for side in ("baseline", "candidate"):
            total = sum(f[side]["meanScore"] for f in row["formations"])
            assert total == pytest.approx(row["meanScore"][side])
        delta = sum(f["scoreDelta"] for f in row["formations"])
        assert delta == pytest.approx(row["meanScore"]["delta"])


def test_the_means_come_from_the_stages_of_the_paired_trials(workspace):
    directory, _ = init(workspace)
    register(directory)
    server = serve()
    observed = {}
    observe = server._observe

    def scripted(path, seed, case, match, run_index):
        result = observe(path, seed, case, match, run_index)
        for stage, turns, reason, breaks in zip(
            result["stages"],
            ((1, 5), (6, 6 + run_index % 2), (7 + run_index % 2, 11)),
            ("TURN_LIMIT_REACHED", "DEFEATED", "TURN_LIMIT_REACHED"),
            (4, run_index, 0),
            strict=True,
        ):
            stage["startTurn"], stage["endTurn"] = turns
            stage["endReason"], stage["breakCount"] = reason, breaks
        result["breakCount"] = 4 + run_index
        result["completedTurn"] = result["stages"][-1]["endTurn"]
        observed[case["caseId"], run_index] = result
        return result

    server._observe = scripted
    play(directory, "変更2", runs=8)
    play(directory, "baseline", name="r2", runs=4)

    [row] = compared(directory, "変更2")["comparisons"]
    # 対応する試行は、起点にもある0〜3だけ。
    second = row["formations"][1]["candidate"]
    assert row["pairedRuns"] == 4
    assert second["meanBreakCount"] == pytest.approx(1.5)
    assert second["meanSurvivedTurns"] == pytest.approx(1.5)
    assert second["defeatedRate"] == 1
    assert row["formations"][0]["candidate"]["defeatedRate"] == 0


def test_a_formation_one_side_does_not_have_is_missing_and_not_zero(workspace):
    directory, _ = init(
        workspace, starts=[start("baseline", "first", "second"), start("x", "first")]
    )
    serve()
    play(directory, "baseline", "x")

    [shorter] = compared(directory)["comparisons"]
    [longer] = compared(directory, baseline="x")["comparisons"]
    missing, added = shorter["formations"][1], longer["formations"][1]
    assert (missing["candidate"], missing["scoreDelta"]) == (None, None)
    assert missing["baseline"]["meanScore"] > 0
    assert (added["baseline"], added["scoreDelta"]) == (None, None)
    assert added["candidate"] == missing["baseline"]

    text = run("compare", directory, "--baseline", "baseline", "--format", "markdown").output
    header, rows = formation_table(text)
    assert header == ["案", "編成", "変更", "平均スコア", "差", "ブレイク", "生存ターン", "全滅"]
    assert [row[:2] for row in rows] == [
        ["baseline", "1"],
        ["baseline", "2"],
        ["x", "1"],
        ["x", "2"],
    ]
    assert rows[2][2:5:2] == ["同じ", "+0万"]
    assert rows[3][2:] == ["なし"] * 6
    text = run("compare", directory, "--baseline", "x", "--format", "markdown").output
    _, rows = formation_table(text)
    assert rows[2][2] == "追加" and rows[2][4] == "—"


def test_the_table_shows_which_formation_was_changed(workspace):
    directory, _ = init(workspace)
    register(directory)
    serve()
    play(directory, "baseline", *CHANGES)

    output = run("compare", directory, "--baseline", "baseline", "--format", "markdown").output
    _, rows = formation_table(output)
    changed = {(row[0], row[1]): row[2] for row in rows}
    assert [changed["baseline", n] for n in "123"] == ["基準"] * 3
    assert [changed["変更2", n] for n in "123"] == ["同じ", "変更", "同じ"]
    # 試行の無い候補（reversed）は、この表にも出さない。
    assert "reversed" not in {row[0] for row in rows}
    table = run("compare", directory, "--baseline", "baseline")
    assert table.exit_code == 0 and "編成ごとの成績" in table.output


def test_the_total_table_shows_the_difference_of_each_formation_in_the_same_row(workspace):
    directory, _ = init(workspace)
    register(directory)
    serve()
    play(directory, "baseline", *CHANGES)
    rows = by_label(directory, compared(directory, *CHANGES))

    output = run("compare", directory, "--baseline", "baseline", "--format", "markdown").output
    table = total_table(output)

    assert list(table["変更2"]) == [
        "案",
        "試行",
        "5戦ベスト期待値",
        "差",
        "95%区間",
        "1戦平均の差",
        "1戦平均の95%区間",
        "編成1",
        "編成2",
        "編成3",
        "判定",
    ]
    assert [table["baseline"][f"編成{n}"] for n in (1, 2, 3)] == ["—"] * 3
    plain = run("compare", directory, "--baseline", "baseline").output
    for label, row in rows.items():
        low, high = row["meanScore"]["confidenceInterval95"]
        assert table[label]["1戦平均の95%区間"] == f"{format_man(low)}〜{format_man(high)}"
        deltas = [formation["scoreDelta"] for formation in row["formations"]]
        assert [table[label][f"編成{n}"] for n in (1, 2, 3)] == [format_man(d) for d in deltas]
        # 端末でない出力先の表には、整数のまま切れずに出る。
        [line] = [
            line for line in plain.split("編成ごとの成績")[0].splitlines() if f" {label} " in line
        ]
        shown = [cell.strip() for cell in line.strip("│").split("│")]
        assert shown[6:10] == [
            f"[{format_signed(low)}, {format_signed(high)}]",
            *map(format_signed, deltas),
        ]


def test_a_formation_missing_on_either_side_has_no_difference_in_the_total_table(workspace):
    directory, _ = init(
        workspace, starts=[start("baseline", "first", "second"), start("x", "first")]
    )
    serve()
    play(directory, "baseline", "x")

    for baseline, other in (("baseline", "x"), ("x", "baseline")):
        output = run("compare", directory, "--baseline", baseline, "--format", "markdown").output
        row = total_table(output)[other]
        assert [row[f"編成{n}"] for n in (1, 2, 3)] == ["+0万", "—", "—"]


@pytest.mark.parametrize("runs", [0, 1])
def test_too_few_paired_trials_keep_the_columns_of_the_total_table(workspace, runs):
    directory, _ = init(workspace)
    serve()
    play(directory, "baseline")
    if runs:
        play(directory, "reversed", name="r2", runs=runs)

    flags = ("--baseline", "baseline", "--candidate", "reversed", "--format", "markdown")
    row = total_table(run("compare", directory, *flags).output)["reversed"]

    assert (row["試行"], row["1戦平均の95%区間"], row["判定"]) == (str(runs), "—", "—")
    assert [row[f"編成{n}"] == "—" for n in (1, 2, 3)] == [not runs] * 3


def test_stopped_marks_and_target_rates_do_not_shift_the_formation_columns():
    comparison = {
        "candidateId": "c-stopped",
        "pairedRuns": 8,
        "expectedBest": {"candidate": 1, "delta": -5, "confidenceInterval95": [-9, -1]},
        "meanScore": {"delta": -30_000, "confidenceInterval95": [-50_000, -10_000]},
        "formations": [{"scoreDelta": -40_000}, {"scoreDelta": 10_000}, {"scoreDelta": None}],
    }
    result = {
        "baselineId": "c-base",
        "phase": "screening",
        "seed": "s",
        "bestOf": 5,
        "bootstrapSamples": 1000,
        "comparisons": [comparison],
        "stoppedEarly": {
            "c-stopped": {"baselineId": "c-base", "metric": "expectedBest", "runs": 8}
        },
        "targetRates": {},
    }
    summary = {"runs": 8, "expectedBest": 6, "formations": []}

    text = render_markdown(compare_rows(result, summary, {}), result, warnings=[])
    row = total_table(text)["c-stopped"]

    assert row["1戦平均の95%区間"] == "−5万〜−1万"
    assert [row[f"編成{n}"] for n in (1, 2, 3)] == ["−4万", "+1万", "—"]
    assert (row["判定"], row["付与先一致率"]) == ("下（8戦で打ち切り）", "—")


def test_no_paired_trials_leaves_the_formations_empty(workspace):
    directory, _ = init(workspace)
    serve()
    play(directory, "baseline")

    [row] = compared(directory)["comparisons"]
    assert (row["pairedRuns"], row["formations"]) == (0, [])
    output = run("compare", directory, "--baseline", "baseline", "--candidate", "reversed")
    assert output.exit_code == 0, output.output


def drift(server, *, formation, memories, runs):
    """`memories` の2番目の編成を持つ要求でだけ、`formation` の成績が変わる評価API。"""
    observe = server._observe

    def drifted(path, seed, case, match, run_index):
        result = observe(path, seed, case, match, run_index)
        second = match["allyFormations"][1]["memoryDefinitionIds"]
        if second == memories and run_index in runs:
            result["stages"][formation - 1]["score"] += 1
            result["totalScore"] += 1
        return result

    server._observe = drifted


def test_a_formation_with_the_same_lineup_so_far_but_another_result_is_warned(workspace):
    directory, _ = init(workspace)
    register(directory)
    drift(serve(), formation=1, memories=["MEM_Z", "MEM_Y"], runs={2, 5})
    play(directory, "baseline", *CHANGES)

    result = compared(directory, "変更2", "変更3")
    [mismatch] = result["formationMismatches"]
    rows = invoke("search", "candidates", directory)["candidates"]
    ids = {row["labels"][0]: row["candidateId"] for row in rows}
    assert mismatch == {
        "candidateIds": [ids["baseline"], ids["変更2"]],
        "formationNumber": 1,
        "runIndices": [2, 5],
    }
    for flags in ([], ["--format", "markdown"]):
        output = run("compare", directory, "--baseline", "baseline", *flags).output
        # 端末の表の注記は、表の幅で折り返す。
        text = "".join(line.strip() for line in output.splitlines())
        [_, warning] = text.split("注意: baseline と 変更2 は編成1まで同じなのに")
        assert "（試行 2・5）" in warning and "評価の環境が混ざった" in warning
    # 比べていない候補の食い違いは出さない。
    assert "formationMismatches" not in compared(directory, "変更3")


def test_candidates_that_share_formations_are_checked_with_each_other(workspace):
    directory, _ = init(workspace)
    both = [FIRST, SECOND]
    register(directory)
    invoke("search", "propose", directory, "-", payload=change(*both, label="変更12"))
    drift(serve(), formation=1, memories=["MEM_Z", "MEM_Y"], runs={0})
    play(directory, "baseline", "変更1", "変更12")

    # 起点とはどちらも編成1から違うので、比べられるのは候補どうしだけ。
    [mismatch] = compared(directory, "変更1", "変更12")["formationMismatches"]
    assert (mismatch["formationNumber"], mismatch["runIndices"]) == (1, [0])


# -- search plan ---------------------------------------------------------------


def plan(directory, *flags):
    return invoke("search", "plan", directory, "--candidate", "baseline", *flags, "--format=json")


def test_the_detectable_difference_is_split_by_the_first_changed_formation(workspace):
    directory, _ = init(workspace)
    register(directory)
    both = change(SECOND, THIRD, label="変更23")
    invoke("search", "propose", directory, "-", payload=both)
    serve()
    play(directory, "baseline", "変更2", "変更3", "変更23", runs=16)

    estimate = plan(directory)["detectableDifference"]

    rows = {row["formationNumber"]: row for row in estimate["formations"]}
    # 編成2と3を変えた候補は、最も前の編成2に数える。
    assert {number: row["candidates"] for number, row in rows.items()} == {1: 0, 2: 2, 3: 1}
    assert rows[1]["screening"] is None and rows[1]["confirmation"] is None
    [third] = compared(directory, "変更3")["comparisons"]
    low, high = third["expectedBest"]["confidenceInterval95"]
    assert plan(directory, "--runs", 16)["detectableDifference"]["formations"][2]["screening"] == {
        "runs": 16,
        "halfWidth": pytest.approx((high - low) / 2),
    }
    text = run("search", "plan", directory, "--candidate", "baseline").output
    assert "編成1から変えた案: まだ出せない" in text
    assert "編成3から変えた案: 一次" in text and "1案" in text


def test_a_candidate_is_measured_against_the_start_closest_to_it(workspace):
    directory, _ = init(workspace)
    invoke(
        "search",
        "propose",
        directory,
        "-",
        payload=change(THIRD | {"index": 1}, parent="reversed", label="逆順の変更3"),
    )
    serve()
    play(directory, "baseline", "reversed", "逆順の変更3", runs=16)

    rows = plan(directory)["detectableDifference"]["formations"]
    # 起点どうしの違い（編成1から）は1組だけ数える。
    assert [row["candidates"] for row in rows] == [1, 0, 1]


def test_without_enough_trials_the_difference_is_still_unknown(workspace):
    directory, _ = init(workspace)
    register(directory)
    serve()
    play(directory, "baseline", "変更2", runs=8)

    assert plan(directory)["detectableDifference"] is None
    text = run("search", "plan", directory, "--candidate", "baseline").output
    assert "見分けられる差の目安: まだ出せない" in text
