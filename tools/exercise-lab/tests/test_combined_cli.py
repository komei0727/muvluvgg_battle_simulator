"""`exercise-lab` の評価コマンドで複合戦術演習を扱う。戦術演習と同じコマンドが、評価設定の
`format`（保存後は計画の形式）で動きを決める。"""

import csv
import dataclasses
import io
import json

import httpx
import respx
import typer
from jsonschema import Draft202012Validator
from typer.testing import CliRunner

from combined import CATALOG_BODY, ENCOUNTER_ID, ENEMIES, catalog
from exercise_lab.cli import LAB
from exercise_lab.cli import app as real_app
from mlgg_lab_common.cli import EXIT_INPUT_ERROR, EXIT_OK, register_evaluation_commands
from mlgg_lab_common.inputs.catalog import CATALOG_PATH, LabApiError
from mlgg_lab_common.testing import FakeEvaluationServer

runner = CliRunner()
BASE_URL = "http://localhost:3000"
MATCH = f"""\
encounterId: {ENCOUNTER_ID}
allyFormations:
  - units:
      - {{ unitDefinitionId: UNIT_A, position: {{ column: 0, row: FRONT }} }}
      - {{ unitDefinitionId: UNIT_B, position: {{ column: 1, row: FRONT }} }}
    memoryDefinitionIds: [MEM_Z]
  - units: [{{ unitDefinitionId: UNIT_C, position: {{ column: 0, row: FRONT }} }}]
  - units: [{{ unitDefinitionId: UNIT_A, position: {{ column: 0, row: FRONT }} }}]
"""


def app_with(server, load_catalog=lambda settings, access_key: catalog()):
    app = typer.Typer()
    lab = dataclasses.replace(
        LAB,
        transport_factory=lambda s, k: server,
        sleep=lambda s: None,
        catalog_loader=load_catalog,
    )
    register_evaluation_commands(app, lab)
    return app


def write_config(tmp_path, match=MATCH):
    (tmp_path / "match.yaml").write_text(match, encoding="utf-8")
    path = tmp_path / "evaluation.yaml"
    path.write_text(
        "format: COMBINED_EXERCISE\nseed: cex-1\nbudget: { maxSubmittedRuns: 100 }\n"
        "output: { evaluationsDir: out }\n"
        "cases:\n  - { caseId: three, match: match.yaml, runs: 6 }\n",
        encoding="utf-8",
    )
    return path


def test_evaluate_status_summarize_and_export_a_combined_exercise(tmp_path):
    keys = []

    def load(settings, access_key):
        keys.append((settings.base_url, access_key))
        return catalog()

    server = FakeEvaluationServer(encounters={ENCOUNTER_ID: ENEMIES})
    result = runner.invoke(
        app_with(server, load),
        [
            "evaluate",
            str(write_config(tmp_path)),
            "--evaluation-id",
            "c",
            "--max-requests",
            "1",
            "--access-key",
            "k",
        ],
        catch_exceptions=False,
    )
    assert result.exit_code == EXIT_OK, result.output
    # 固定編成は、評価と同じ接続先・同じキーで取る。
    assert keys == [(BASE_URL, "k")]

    def refuse(settings, access_key):
        raise AssertionError("保存済みの評価は Catalog を読まない")

    evaluation = str(tmp_path / "out/c")
    offline = app_with(None, refuse)
    assert runner.invoke(app_with(server, refuse), ["resume", evaluation]).exit_code == EXIT_OK
    status = json.loads(runner.invoke(offline, ["status", evaluation, "--json"]).output)
    assert status["format"] == "COMBINED_EXERCISE"
    assert status["counters"]["completedTrials"] == 6

    summary = json.loads(runner.invoke(offline, ["summarize", evaluation, "--json"]).output)
    (case,) = summary["cases"]
    assert [f["formationNumber"] for f in case["statistics"]["formations"]] == [1, 2, 3]
    assert case["statistics"]["expectedBest"]["value"] is not None
    assert ENCOUNTER_ID in case["match"]
    text = runner.invoke(offline, ["summarize", evaluation]).output
    assert "5回のうちのベスト" in text and "編成3" in text

    assert runner.invoke(offline, ["export", evaluation]).exit_code == EXIT_OK
    exported = (tmp_path / "out/c/exports/trials.csv").read_text()
    rows = list(csv.DictReader(io.StringIO(exported)))
    assert len(rows) == 6
    for row in rows:
        parts = [int(row[f"formation{n}_score"]) for n in (1, 2, 3)]
        assert sum(parts) == int(row["total_score"])


def test_an_unknown_encounter_and_an_unreachable_catalog_are_input_errors(tmp_path):
    unknown = write_config(tmp_path, MATCH.replace(ENCOUNTER_ID, "ENC_NOPE"))
    result = runner.invoke(app_with(None), ["evaluate", str(unknown)])
    assert result.exit_code == EXIT_INPUT_ERROR
    assert "ENC_NOPE" in result.output

    def unreachable(settings, access_key):
        raise LabApiError("APIへ到達できない")

    result = runner.invoke(app_with(None, unreachable), ["evaluate", str(write_config(tmp_path))])
    assert result.exit_code == EXIT_INPUT_ERROR
    assert "APIへ到達できない" in result.output
    assert not (tmp_path / "out").exists()


def test_other_formats_are_still_refused(tmp_path):
    path = write_config(tmp_path)
    path.write_text(path.read_text().replace("COMBINED_EXERCISE", "TOTAL_WAR"))

    result = runner.invoke(app_with(None), ["evaluate", str(path)])

    assert result.exit_code == EXIT_INPUT_ERROR
    assert "TACTICAL_EXERCISE" in result.output and "COMBINED_EXERCISE" in result.output


@respx.mock
def test_the_schemas_cover_the_match_and_the_evaluation(tmp_path):
    respx.get(f"{BASE_URL}{CATALOG_PATH}").mock(return_value=httpx.Response(200, json=CATALOG_BODY))
    result = runner.invoke(real_app, ["schema", "--out", str(tmp_path)])
    assert result.exit_code == 0, result.output

    def read(name):
        schema = json.loads((tmp_path / name).read_text(encoding="utf-8"))
        Draft202012Validator.check_schema(schema)
        return Draft202012Validator(schema)

    evaluation = read("combined-exercise.evaluation.schema.json")
    assert evaluation.schema["properties"]["format"]["const"] == "COMBINED_EXERCISE"
    match = read("combined-exercise.match.schema.json")

    def unit(uid):
        return {"unitDefinitionId": uid, "position": {"column": 0, "row": "FRONT"}}

    def document(*formations, encounter=ENCOUNTER_ID):
        return {"encounterId": encounter, "allyFormations": list(formations)}

    a = {"units": [unit("UNIT_A")]}
    assert match.is_valid(document({"library": "first"}, a, a))
    assert not match.is_valid(document())
    assert not match.is_valid(document(a, a, a, a))
    assert not match.is_valid(document(a, encounter="ENC_NOPE"))
    assert not match.is_valid(document({"units": [unit("UNIT_BOSS")]}))
    assert not match.is_valid(document(a | {"memoryDefinitionIds": ["MEM_Z", "MEM_Z"]}))


@respx.mock
def test_the_catalog_is_read_from_the_chosen_target_with_its_key_rule(tmp_path):
    remote = respx.get(f"https://remote.test{CATALOG_PATH}").mock(
        return_value=httpx.Response(200, json=CATALOG_BODY)
    )
    local = respx.get(f"{BASE_URL}{CATALOG_PATH}").mock(
        return_value=httpx.Response(200, json=CATALOG_BODY)
    )
    config = write_config(tmp_path)
    config.write_text(
        config.read_text(encoding="utf-8")
        + "api:\n  targets:\n"
        + f'    local: {{ baseUrl: "{BASE_URL}" }}\n'
        + '    remote: { baseUrl: "https://remote.test", sendAccessKey: true }\n',
        encoding="utf-8",
    )

    def plan_only(name, *args):
        command = ["evaluate", str(config), "--plan-only", "--evaluation-id", name]
        result = runner.invoke(real_app, [*command, "--access-key", "secret", *args])
        assert result.exit_code == EXIT_OK, result.output

    plan_only("r", "--target", "remote")
    assert remote.calls.last.request.headers["Authorization"] == "Bearer secret"
    assert not local.called
    plan_only("l")
    assert "Authorization" not in local.calls.last.request.headers
