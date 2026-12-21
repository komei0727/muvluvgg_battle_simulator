"""inspect: 記録した実行環境で再生できなければ今のサーバーの環境で再生し、結果の照合で判断する。"""

import json
from pathlib import Path

import httpx
import respx
from typer.testing import CliRunner

from exercise_lab.cli import app
from mlgg_lab_common.inputs.catalog import CATALOG_PATH
from mlgg_lab_common.testing import FakeEvaluationServer

URL = "http://localhost:3000"
EVALUATION_PATH = "/api/v1/tactical-exercise-evaluations"
ENVIRONMENT_PATH = "/api/v1/evaluation-environment"
SIMULATION_PATH = "/api/v1/tactical-exercises"


def run(*args, code=0):
    result = CliRunner().invoke(app, list(map(str, args)))
    assert result.exit_code == code, (result.output, result.exception)
    return result


def searched(tmp_path: Path, server: FakeEvaluationServer) -> tuple[str, str]:
    """1候補を2試行だけ評価した探索。"""
    config = tmp_path / "evaluation.yaml"
    config.write_text(
        """enemy: {unitDefinitionId: UNIT_E, position: {column: 0, row: FRONT}}
starts: [first]
inputs: {formationsDir: formations}
moves: {replaceMemories: true}
space: {memoryPool: [MEM_A]}
objective: {metric: EXPECTED_DAILY_BEST, bestOf: 2}
trials: {screeningRuns: 2, finalists: 1, confirmationRuns: 2, confirmationSeed: holdout}
execution:
  candidateSeed: choices
  battleSeed: pilot
  budget: {maxSubmittedRuns: 24}
output: {searchesDir: searches}
""",
        encoding="utf-8",
    )
    formations = tmp_path / "formations"
    formations.mkdir()
    (formations / "first.yaml").write_text(
        "units: [{unitDefinitionId: UNIT_A, position: {column: 0, row: REAR}}]\n"
        "memoryDefinitionIds: [MEM_A]\n",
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
    respx.post(URL + EVALUATION_PATH).mock(
        side_effect=lambda request: httpx.Response(
            200, content=server.post_json(EVALUATION_PATH, json.loads(request.content)).body
        )
    )
    start = json.loads(run("search", "init", config).stdout)
    directory = start["searchDir"]
    [candidate] = [row["candidateId"] for row in start["initialCandidates"]]
    CliRunner().invoke(
        app,
        ["search", "round", directory, "-"],
        input=json.dumps({"id": "pilot", "candidateIds": [candidate]}),
    )
    return directory, candidate


def environment_of(server: FakeEvaluationServer) -> dict:
    return {
        "catalogRevision": server.catalog_revision,
        "engineRevision": server.engine_revision,
        "seedDerivationVersion": server.seed_derivation_version,
    }


def mock_environment(server: FakeEvaluationServer):
    return respx.get(URL + ENVIRONMENT_PATH).mock(
        side_effect=lambda request: httpx.Response(200, json=environment_of(server))
    )


def mock_replay(server: FakeEvaluationServer, *, score_shift: int = 0) -> list[dict]:
    """今のサーバーの環境を名指す再生だけを受け付ける。`score_shift` で結果をずらす。"""
    sent: list[dict] = []

    def replay(request):
        payload = json.loads(request.content)
        spec = payload["replay"]
        sent.append(spec)
        expected = {
            "expectedCatalogRevision": server.catalog_revision,
            "expectedEngineRevision": server.engine_revision,
            "expectedSeedDerivationVersion": server.seed_derivation_version,
        }
        wrong = [key for key, value in expected.items() if spec[key] != value]
        if wrong:
            return httpx.Response(
                422,
                json={
                    "error": {
                        "code": "INVALID_COMMAND",
                        "message": "environment mismatch",
                        "violations": [{"path": f"/replay/{key}"} for key in wrong],
                    }
                },
            )
        formations = {key: payload[key] for key in ("allyFormation", "enemyFormation")}
        evaluated = server.post_json(
            EVALUATION_PATH,
            {
                "seed": spec["seed"],
                "cases": [formations | {"caseId": "replay", "runIndices": [spec["runIndex"]]}],
            },
        )
        saved = json.loads(evaluated.body)["cases"][0]["runs"][0]
        score = saved["totalScore"] + score_shift
        return httpx.Response(
            200,
            json={
                "result": {
                    key: saved[key] for key in ("breakCount", "completedTurn", "completionReason")
                }
                | {"totalScore": score},
                "catalogRevision": server.catalog_revision,
                "initialState": {"units": []},
                "stateTransitions": [],
                "events": [
                    {
                        "sequence": 1,
                        "turnNumber": 1,
                        "type": "EXERCISE_SCORE_ACCUMULATED",
                        "details": {"totalScore": score},
                    }
                ],
            },
        )

    respx.post(URL + SIMULATION_PATH).mock(side_effect=replay)
    return sent


@respx.mock
def test_inspect_replays_with_the_recorded_environment_without_a_note(tmp_path):
    server = FakeEvaluationServer()
    directory, candidate = searched(tmp_path, server)
    sent = mock_replay(server)
    environment = mock_environment(server)

    view = json.loads(
        run(
            "inspect", directory, "--candidate", candidate, "--run-index", 0,
            "--view", "damage-by-unit", "--format", "json",
        ).stdout
    )  # fmt: skip

    assert view["notes"] == []
    assert environment.call_count == 0
    assert [spec["expectedEngineRevision"] for spec in sent] == ["eng-1"]


@respx.mock
def test_inspect_switches_to_the_current_environment_and_notes_it(tmp_path):
    server = FakeEvaluationServer()
    directory, candidate = searched(tmp_path, server)
    server.engine_revision = "eng-redeployed"
    sent = mock_replay(server)
    environment = mock_environment(server)
    args = ["inspect", directory, "--candidate", candidate, "--run-index", 0, "--run-index", 1]

    view = json.loads(run(*args, "--view", "damage-by-unit", "--format", "json").stdout)

    # 記録した環境は1度だけ試し、今の環境は1度だけ読んで以後の試行にも使う。
    assert [spec["expectedEngineRevision"] for spec in sent] == [
        "eng-1",
        "eng-redeployed",
        "eng-redeployed",
    ]
    assert environment.call_count == 1
    [note] = view["notes"]
    assert note["kind"] == "ENVIRONMENT_CHANGED"
    assert note["differences"] == ["engineRevision: 'eng-1' → 'eng-redeployed'"]
    assert "eng-redeployed" in note["message"]

    table = run(*args, "--view", "damage-by-unit").stdout
    assert "注意: " in table and "eng-redeployed" in table.split("注意: ")[1]

    # --view なしの JSON は従来の形のまま。注意は標準エラーに出す。
    plain = run(*args)
    assert "notes" not in json.loads(plain.stdout)
    assert "注意: " in plain.stderr and "eng-redeployed" in plain.stderr


@respx.mock
def test_inspect_stops_when_the_current_environment_gives_a_different_result(tmp_path):
    server = FakeEvaluationServer()
    directory, candidate = searched(tmp_path, server)
    server.engine_revision = "eng-redeployed"
    mock_replay(server, score_shift=1)
    mock_environment(server)

    output = run("inspect", directory, "--candidate", candidate, "--run-index", 0, code=1).output

    assert "一致しない" in output and "totalScore" in output
    # 結果が変わった理由の手がかりとして、環境が違うことも書く。
    assert "eng-redeployed" in output


@respx.mock
def test_inspect_does_not_replay_when_the_seed_derivation_changed(tmp_path):
    server = FakeEvaluationServer()
    directory, candidate = searched(tmp_path, server)
    server.seed_derivation_version = "OTHER_DERIVATION_V2"
    sent = mock_replay(server)
    mock_environment(server)

    output = run("inspect", directory, "--candidate", candidate, "--run-index", 0, code=1).output

    assert "seedDerivationVersion" in output
    # 記録した環境で1度試しただけで、今の環境では再生しない。
    assert len(sent) == 1


@respx.mock
def test_inspect_also_follows_a_changed_catalog_revision(tmp_path):
    server = FakeEvaluationServer()
    directory, candidate = searched(tmp_path, server)
    server.catalog_revision = "cat-2"
    mock_replay(server)
    mock_environment(server)

    view = json.loads(
        run(
            "inspect", directory, "--candidate", candidate, "--run-index", 0,
            "--view", "damage-by-unit", "--format", "json",
        ).stdout
    )  # fmt: skip

    [note] = view["notes"]
    assert note["differences"] == ["catalogRevision: 'cat-1' → 'cat-2'"]
