"""ギアの許可を変えたギアだけに当て、候補を弾いた理由の内訳を返す。"""

import json
from pathlib import Path

import respx
from typer.testing import CliRunner

from exercise_lab.cli import app
from mlgg_lab_common.inputs.catalog import CATALOG_PATH

URL = "http://localhost:3000"
ATTACK = {"stat": "ATTACK", "tier": "III", "grade": "S"}
CRITICAL = {"stat": "CRITICAL_RATE", "tier": "III", "grade": "S"}
SPEED = "ACTION_SPEED"


def invoke(*args, code=0):
    result = CliRunner().invoke(app, list(map(str, args)))
    assert result.exit_code == code, (result.output, result.exception)
    return result


def init_search(tmp_path: Path, applies_to: str | None) -> str:
    inputs = tmp_path / "inputs"
    inputs.mkdir(parents=True)
    (inputs / "team.yaml").write_text(
        """\
units:
  - { unitDefinitionId: UNIT_A, position: { column: 0, row: FRONT } }
  - { unitDefinitionId: UNIT_B, position: { column: 1, row: REAR } }
memoryDefinitionIds: [MEM_A]
""",
        encoding="utf-8",
    )
    applies = "" if applies_to is None else f"\n  appliesTo: {applies_to}"
    config = tmp_path / "evaluation.yaml"
    config.write_text(
        f"""\
enemy: {{ unitDefinitionId: UNIT_E, position: {{ column: 1, row: FRONT }} }}
starts: [team]
inputs: {{ formationsDir: inputs }}
space: {{ unitPool: [UNIT_A, UNIT_B], memoryPool: [MEM_A] }}
gear:
  mode: ADJUSTABLE
  allowedStats: [{SPEED}]
  allowedTiers: [III]
  allowedGrades: [A]{applies}
trainingOverrides:
  UNIT_A: {{ gears: [{json.dumps(ATTACK)}, {json.dumps(ATTACK)}] }}
  UNIT_B: {{ gears: [{json.dumps(CRITICAL)}, {json.dumps(CRITICAL)}] }}
objective: {{ metric: MEAN_SCORE }}
trials: {{ screeningRuns: 2, finalists: 1, confirmationRuns: 2, confirmationSeed: holdout }}
execution: {{ candidateSeed: gen, battleSeed: pilot, budget: {{ maxSubmittedRuns: 40 }} }}
output: {{ searchesDir: searches }}
""",
        encoding="utf-8",
    )
    respx.get(URL + CATALOG_PATH).respond(
        200,
        json={
            "catalogRevision": "cat-1",
            "units": [
                {"unitDefinitionId": uid, "displayName": uid, "category": category}
                for uid, category in (
                    ("UNIT_A", "PLAYABLE"),
                    ("UNIT_B", "PLAYABLE"),
                    ("UNIT_E", "EXERCISE_ENEMY"),
                )
            ],
            "memories": [{"memoryDefinitionId": "MEM_A", "displayName": "MEM_A"}],
        },
    )
    return json.loads(invoke("search", "init", config).stdout)["searchDir"]


def gear_candidates(directory: str, *extra):
    result = invoke("search", "candidates", directory, "--parent", "team", "--kind", "gear", *extra)
    return json.loads(result.stdout), result.stderr


def sent_gears(entry, index):
    return entry["candidate"]["units"][index].get("gears")


@respx.mock
def test_changed_keeps_the_speed_gear_changes_of_units_holding_other_gears(tmp_path):
    directory = init_search(tmp_path, "CHANGED")

    output, stderr = gear_candidates(directory, "--limit", 100)

    proposals = output["candidates"]
    assert proposals and output["total"] == len(proposals)
    speed = {"stat": SPEED, "tier": "III", "grade": "A"}
    # 攻撃力のギアを残して速度を足す案・置き換える案・外す案が残る。
    assert any(sent_gears(e, 0) == [ATTACK, ATTACK, speed] for e in proposals)
    assert any(sent_gears(e, 0) == [speed, ATTACK] for e in proposals)
    assert any(sent_gears(e, 0) == [ATTACK] for e in proposals)
    assert any(sent_gears(e, 1) == [speed, CRITICAL] for e in proposals)
    assert "0件" not in stderr


@respx.mock
def test_all_rejects_every_change_and_explains_why(tmp_path):
    directory = init_search(tmp_path, None)

    output, stderr = gear_candidates(directory)

    assert output["candidates"] == [] and output["total"] == 0
    rejected = output["rejected"]
    reasons = {row["reason"]: row for row in rejected["reasons"]}
    assert "UNIT_A: 能力 ATTACK は許可されていない" in reasons
    assert "UNIT_B: 能力 CRITICAL_RATE は許可されていない" in reasons
    assert rejected["count"] >= max(row["count"] for row in rejected["reasons"])
    # 理由ごとに、弾いた変更の例を1つ添える（ユニット・ギアの番号は理由の文から除く）。
    example = reasons["UNIT_A: 能力 ATTACK は許可されていない"]["example"]
    assert example["operations"][0]["kind"] == "replaceGear"
    assert all("units[" not in reason for reason in reasons)
    # 件数の多い順。
    counts = [row["count"] for row in rejected["reasons"]]
    assert counts == sorted(counts, reverse=True)
    assert stderr.startswith("0件。主な理由: ")
    assert "能力 ATTACK は許可されていない" in stderr


@respx.mock
def test_no_proposal_at_all_still_explains_the_empty_result(tmp_path):
    # moves.moveUnits を有効にしていないので、配置の変更は1つも作られない（弾いた案も無い）。
    directory = init_search(tmp_path, "CHANGED")

    result = invoke("search", "candidates", directory, "--parent", "team", "--kind", "placement")

    output = json.loads(result.stdout)
    assert output["candidates"] == [] and output["total"] == 0
    assert output["rejected"] == {"count": 0, "reasons": []}
    assert result.stderr.startswith("0件。")
    assert "placement" in result.stderr and "moves" in result.stderr
