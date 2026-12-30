"""compare の表形式: JSON と同じ集計から、基準を先頭に期待値の順で並べる。"""

import json

import httpx
import pytest
import respx
from typer.testing import CliRunner

from exercise_lab.cli import app
from exercise_lab.compare_table import (
    compare_rows,
    empty_candidate_count,
    format_man,
    format_signed,
    render_markdown,
)
from mlgg_lab_common.cli.table_output import verdict
from mlgg_lab_common.inputs.catalog import CATALOG_PATH
from mlgg_lab_common.testing import FakeEvaluationServer

URL = "http://localhost:3000"
EVALUATION_PATH = "/api/v1/tactical-exercise-evaluations"
BASE = "c-14d4e53c9e325b70793070b5"


def metric(baseline, candidate, interval):
    return {
        "baseline": baseline,
        "candidate": candidate,
        "delta": None if baseline is None or candidate is None else candidate - baseline,
        "confidenceInterval95": interval,
    }


RESULT = {
    "baselineId": BASE,
    "baselineRuns": 96,
    "phase": "confirmation",
    "seed": "olga-onsen-confirmation-1",
    "bestOf": 5,
    "rankedBy": "expectedBest",
    "bootstrapSamples": 1000,
    "comparisons": [
        {
            "candidateId": "c-35425bb8c1cfac687439b69d",
            "pairedRuns": 96,
            "expectedBest": metric(179_022_821.6, 180_442_527.6, [-2_508_330.8, 5_341_983.3]),
            "meanScore": metric(160_691_654.3, 161_148_336.5, [-3_833_237.4, 5_201_845.4]),
        },
        {
            "candidateId": "c-4b6373495593cd25edb35126",
            "pairedRuns": 96,
            "expectedBest": metric(179_022_821.6, 178_478_225.4, [-2_917_357.7, -1.0]),
            "meanScore": metric(160_691_654.3, 161_034_293.0, [-2_701_135.0, 3_336_490.2]),
        },
        {
            "candidateId": "c-882895e8064fc497bfc20162",
            "pairedRuns": 96,
            "expectedBest": metric(179_022_821.6, 181_733_136.7, [709_436.1, 4_821_934.2]),
            "meanScore": metric(160_691_654.3, 163_291_939.9, [-460_212.3, 5_612_903.7]),
        },
        {
            "candidateId": "c-000000000000000000000000",
            "pairedRuns": 1,
            "expectedBest": metric(None, None, None),
            "meanScore": metric(160_691_654.3, 150_000_000.0, None),
        },
    ],
}
BASELINE = {"runs": 96, "expectedBest": 179_022_821.6, "meanScore": 160_691_654.3}


def test_the_baseline_comes_first_and_the_rest_follow_the_expected_best():
    rows = compare_rows(RESULT, BASELINE, {})

    assert [row["candidateId"] for row in rows] == [
        BASE,
        "c-882895e8064fc497bfc20162",
        "c-35425bb8c1cfac687439b69d",
        "c-4b6373495593cd25edb35126",
        "c-000000000000000000000000",
    ]
    assert rows[0] | {"label": None} == {
        "candidateId": BASE,
        "label": None,
        "name": "c-14d4e53c9e",
        "baseline": True,
        "pairedRuns": 96,
        "expectedBest": 179_022_821.6,
        "delta": None,
        "interval": None,
        "meanDelta": None,
        "meanInterval": None,
        "formationDeltas": None,
        "verdict": "基準",
    }
    assert rows[1]["delta"] == pytest.approx(2_710_315.1)
    assert rows[1]["verdict"] == "上"
    assert rows[3]["verdict"] == "下"
    assert rows[4]["verdict"] == "—"


@pytest.mark.parametrize(
    ("interval", "expected"),
    [
        ([1.0, 2.0], "上"),
        ([0.0, 2.0], "判別不能"),
        ([-2.0, 0.0], "判別不能"),
        ([-2.0, -1.0], "下"),
        ([-1.0, 1.0], "判別不能"),
        (None, "—"),
    ],
)
def test_the_verdict_needs_the_whole_interval_on_one_side_of_zero(interval, expected):
    assert verdict(interval) == expected


def test_labels_name_the_rows_and_unlabelled_rows_use_the_id_prefix():
    labels = {
        BASE: ["olga-carry"],
        "c-882895e8064fc497bfc20162": ["起点メモリー／YMEJR", "採用"],
    }

    rows = compare_rows(RESULT, BASELINE, labels)

    assert [row["name"] for row in rows[:3]] == [
        "olga-carry",
        "起点メモリー／YMEJR, 採用",
        "c-35425bb8c1",
    ]


def test_markdown_rounds_differences_to_ten_thousands_for_notes():
    text = render_markdown(
        compare_rows(RESULT, BASELINE, {}),
        RESULT,
        warnings=["UNIT_X は手持ちデータに無い"],
    )

    lines = text.splitlines()
    assert lines[0] == (
        "| 案 | 試行 | 5戦ベスト期待値 | 差 | 95%区間 | 1戦平均の差 | 1戦平均の95%区間 | 判定 |"
    )
    assert lines[1] == "|---|---:|---:|---:|---:|---:|---:|---|"
    assert lines[2] == "| c-14d4e53c9e | 96 | 179,022,822 | — | — | — | — | 基準 |"
    assert lines[3] == (
        "| c-882895e806 | 96 | 181,733,137 | +271万 | +71万〜+482万 | +260万 | −46万〜+561万 | 上 |"
    )
    assert lines[5] == (
        "| c-4b63734955 | 96 | 178,478,225 | −54万 | −292万〜−0万 | +34万 | −270万〜+334万 | 下 |"
    )
    assert lines[6] == "| c-0000000000 | 1 | — | — | — | −1,069万 | — | — |"
    assert (
        "- confirmation / seed `olga-onsen-confirmation-1` / bestOf 5 / ブートストラップ 1,000回"
        in lines
    )
    assert "- 注意: UNIT_X は手持ちデータに無い" in lines


@pytest.mark.parametrize(("value", "shown"), [(-0.4, "−0"), (0.0, "+0"), (0.4, "+0")])
def test_the_sign_comes_from_the_value_before_rounding(value, shown):
    """`−0` は0より下と読める。`+0` は0ちょうどかもしれないので、丸めていない JSON で確かめる。"""
    assert format_signed(value) == shown
    assert format_man(value) == f"{shown}万"


def invoke(*args, payload=None, code=0):
    result = CliRunner().invoke(
        app, list(map(str, args)), input=None if payload is None else json.dumps(payload)
    )
    assert result.exit_code == code, (result.output, result.exception)
    return result.stdout


@respx.mock
def test_the_cli_prints_a_table_by_default_and_both_json_spellings_match(tmp_path):
    formations = tmp_path / "formations"
    formations.mkdir()
    for name, column in (("first", 0), ("second", 1), ("third", 2)):
        (formations / f"{name}.yaml").write_text(
            f"units: [{{unitDefinitionId: UNIT_A, position: {{column: {column}, row: REAR}}}}]\n"
            "memoryDefinitionIds: [MEM_A]\n",
            encoding="utf-8",
        )
    config = tmp_path / "evaluation.yaml"
    config.write_text(
        """\
enemy: {unitDefinitionId: UNIT_E, position: {column: 0, row: FRONT}}
starts: [first, second, third]
inputs: {formationsDir: formations}
objective: {metric: EXPECTED_DAILY_BEST, bestOf: 2}
trials: {screeningRuns: 4, finalists: 1, confirmationRuns: 2, confirmationSeed: holdout}
execution: {candidateSeed: choices, battleSeed: pilot, budget: {maxSubmittedRuns: 40}}
output: {searchesDir: searches}
""",
        encoding="utf-8",
    )
    respx.get(URL + CATALOG_PATH).respond(
        200,
        json={
            "catalogRevision": "cat-1",
            "units": [
                {"unitDefinitionId": uid, "displayName": uid, "category": category}
                for uid, category in (("UNIT_A", "PLAYABLE"), ("UNIT_E", "EXERCISE_ENEMY"))
            ],
            "memories": [{"memoryDefinitionId": "MEM_A", "displayName": "MEM_A"}],
        },
    )
    server = FakeEvaluationServer()
    respx.post(URL + EVALUATION_PATH).mock(
        side_effect=lambda request: httpx.Response(
            200, content=server.post_json(EVALUATION_PATH, json.loads(request.content)).body
        )
    )
    directory = json.loads(invoke("search", "init", config))["searchDir"]
    invoke(
        "search",
        "round",
        directory,
        "-",
        payload={"id": "pilot", "candidateIds": ["first", "second"]},
    )

    legacy = invoke("compare", directory, "--baseline", "first", "--json")
    explicit = invoke("compare", directory, "--baseline", "first", "--format", "json")
    assert legacy == explicit
    # JSON は試行の無い候補も省かない。
    assert [row["pairedRuns"] for row in json.loads(legacy)["comparisons"]] == [4, 0]
    table = invoke("compare", directory, "--baseline", "first")
    assert "first" in table and "second" in table and "判定" in table
    assert "third" not in table
    markdown = invoke("compare", directory, "--baseline", "first", "--format", "markdown")
    assert markdown.splitlines()[2].startswith("| first | 4 |")
    assert "| third |" not in markdown
    assert "- screening / seed `pilot` / bestOf 2 / ブートストラップ 1,000回" in markdown
    assert (
        "- この段階で基準と対応する試行の無い候補 1件は省いた（--candidate で指定すると表に出る）"
        in markdown
    )
    named = invoke(
        "compare", directory, "--baseline", "first", "--candidate", "third", "--format", "markdown"
    )
    assert "| third | 0 | — | — | — | — | — | — |" in named.splitlines()
    assert "省いた" not in named
    invoke("compare", directory, "--baseline", "first", "--json", "--format", "table", code=1)


def test_markdown_escapes_pipes_in_labels_so_the_columns_stay_aligned():
    labels = {BASE: ["A|B"]}

    line = render_markdown(
        compare_rows(RESULT, BASELINE, labels), RESULT, warnings=[]
    ).splitlines()[2]

    assert line == r"| A\|B | 96 | 179,022,822 | — | — | — | — | 基準 |"


def test_the_terminal_table_prints_labels_and_warnings_as_plain_text():
    from io import StringIO

    from rich.console import Console

    from exercise_lab.compare_table import print_table

    labels = {BASE: ["[/red]"], "c-882895e8064fc497bfc20162": ["[red]案"]}
    buffer = StringIO()
    print_table(
        compare_rows(RESULT, BASELINE, labels),
        RESULT,
        warnings=["[bold]注意[/bold]"],
        console=Console(file=buffer, width=200),
    )

    output = buffer.getvalue()
    assert "[/red]" in output
    assert "[red]案" in output
    assert "[bold]注意[/bold]" in output


def test_rows_without_paired_runs_are_omitted_only_when_asked():
    empty = {
        "candidateId": "c-ffffffffffffffffffffffff",
        "pairedRuns": 0,
        "expectedBest": metric(None, None, None),
        "meanScore": metric(None, None, None),
    }
    result = RESULT | {"comparisons": [*RESULT["comparisons"], empty]}

    kept = compare_rows(result, BASELINE, {})
    omitted = compare_rows(result, BASELINE, {}, omit_empty=True)

    assert kept[-1]["candidateId"] == "c-ffffffffffffffffffffffff"
    assert [row["candidateId"] for row in omitted] == [row["candidateId"] for row in kept[:-1]]
    # 試行はあるが期待値の出ない候補（対応試行が bestOf 未満）は省かない。
    assert omitted[-1]["candidateId"] == "c-000000000000000000000000"
    assert empty_candidate_count(result) == 1


def _render(console_options):
    from io import StringIO

    from rich.console import Console

    from exercise_lab.compare_table import print_table

    buffer = StringIO()
    print_table(
        compare_rows(RESULT, BASELINE, {}),
        RESULT,
        warnings=[],
        console=Console(file=buffer, width=80, **console_options),
    )
    return buffer.getvalue()


def test_the_table_is_widened_instead_of_clipped_when_the_output_is_not_a_terminal():
    output = _render({})

    assert "…" not in output
    assert "181,733,137" in output
    assert "[+709,436, +4,821,934]" in output
    assert "1戦平均の95%区間" in output
    assert "[−460,212, +5,612,904]" in output
    assert "5戦ベスト期待値" in output


def test_a_terminal_keeps_its_own_width():
    from rich.cells import cell_len

    output = _render({"force_terminal": True, "color_system": None})

    assert max(cell_len(line) for line in output.splitlines()) <= 80
