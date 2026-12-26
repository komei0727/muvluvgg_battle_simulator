"""複合戦術演習の探索コマンドのテストで共有する、設定・起点の編成・偽の評価API。"""

import copy
import json
from pathlib import Path

import httpx
import respx
import yaml
from typer.testing import CliRunner

from combined import ENCOUNTER_ID, ENEMIES
from exercise_lab.cli import app
from mlgg_lab_common.testing import FakeEvaluationServer

URL = "http://localhost:3000"
EVALUATION_PATH = "/api/v1/combined-exercise-evaluations"
SPEED = {"stat": "ACTION_SPEED", "tier": "III", "grade": "A"}
ATTACK = {"stat": "ATTACK", "tier": "III", "grade": "S"}
CRITICAL = {"stat": "CRITICAL_RATE", "tier": "II", "grade": "S"}
PLAYER_DATA = {
    "schemaVersion": 1,
    "academyLevels": {"unitTypes": {}, "attributes": {"SHY": 40}},
    "units": {"UNIT_B": {"level": 260, "gears": [SPEED]}, "UNIT_C": {"level": 220, "gears": []}},
}
UNITS = ["UNIT_A", "UNIT_B", "UNIT_C"]
FRONT, REAR = {"column": 0, "row": "FRONT"}, {"column": 0, "row": "REAR"}


def unit(uid, position=FRONT, **extra):
    return {"unitDefinitionId": uid, "position": position} | extra


FORMATIONS = {
    "first": {"units": [unit("UNIT_A"), unit("UNIT_B", REAR)], "memoryDefinitionIds": ["MEM_Y"]},
    "second": {"units": [unit("UNIT_B")], "memoryDefinitionIds": ["MEM_Y", "MEM_Z"]},
    "third": {"units": [unit("UNIT_C")], "memoryDefinitionIds": ["MEM_Z"]},
}


def start(start_id, *formation_ids):
    return {"id": start_id, "formations": [{"library": f} for f in formation_ids]}


CONFIG = {
    "encounter": ENCOUNTER_ID,
    "starts": [
        start("baseline", "first", "second", "third"),
        start("reversed", "third", "second", "first"),
    ],
    "inputs": {"formationsDir": "formations", "playerData": "player-data.json"},
    "moves": {
        "replaceUnits": True,
        "moveUnits": True,
        "replaceMemories": True,
        "reorderMemories": True,
    },
    "space": {"unitPool": UNITS, "memoryPool": ["MEM_Y", "MEM_Z"]},
    "trials": {
        "screeningRuns": 5,
        "finalists": 1,
        "confirmationRuns": 5,
        "confirmationSeed": "holdout",
    },
    "execution": {
        "candidateSeed": "gen",
        "battleSeed": "pilot",
        "budget": {"maxSubmittedRuns": 200},
    },
    "output": {"searchesDir": "searches"},
}


def write_formation(tmp_path, name, body):
    (tmp_path / "formations" / f"{name}.yaml").write_text(yaml.safe_dump(body), encoding="utf-8")


def write_config(tmp_path, **changes) -> Path:
    config = copy.deepcopy(CONFIG) | changes
    path = tmp_path / "evaluation.yaml"
    path.write_text(
        yaml.safe_dump({k: v for k, v in config.items() if v is not None}), encoding="utf-8"
    )
    return path


def run(*args, payload=None):
    return CliRunner().invoke(
        app, list(map(str, args)), input=None if payload is None else json.dumps(payload)
    )


def invoke(*args, payload=None, code=0):
    result = run(*args, payload=payload)
    assert result.exit_code == code, (result.output, result.exception)
    return json.loads(result.stdout)


def failure(*args, payload=None):
    result = run(*args, payload=payload)
    assert result.exit_code == 1, (result.output, result.exception)
    return result.output


def init(tmp_path, search_id="s", **changes):
    result = invoke("search", "init", write_config(tmp_path, **changes), "--id", search_id)
    return result["searchDir"], result


def serve(**options) -> FakeEvaluationServer:
    server = FakeEvaluationServer(encounters={ENCOUNTER_ID: ENEMIES}, **options)

    def evaluate(request):
        exchange = server.post_json(EVALUATION_PATH, json.loads(request.content))
        return httpx.Response(200, content=exchange.body)

    respx.post(URL + EVALUATION_PATH).mock(side_effect=evaluate)
    return server


def change(*operations, parent="baseline", **extra):
    return {"parent": parent, "operations": list(operations)} | extra
