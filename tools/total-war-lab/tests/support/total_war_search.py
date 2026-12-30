"""総力戦の探索のテストで共有する、設定・編成・偽の評価API。"""

import copy
import json
from pathlib import Path

import httpx
import respx
import yaml
from typer.testing import CliRunner

from mlgg_lab_common.inputs.catalog import CATALOG_PATH
from mlgg_lab_common.testing import FakeEvaluationServer, catalog_of_references
from total_war_lab.cli import app

URL = "http://localhost:3000"
EVALUATION_PATH = "/api/v1/total-war-evaluations"
SPEED = {"stat": "ACTION_SPEED", "tier": "III", "grade": "A"}
FRONT, REAR = {"column": 0, "row": "FRONT"}, {"column": 0, "row": "REAR"}


def unit(uid, position=FRONT, **extra):
    return {"unitDefinitionId": uid, "position": position} | extra


FORMATIONS = {
    "first": {"units": [unit("UNIT_A")], "memoryDefinitionIds": ["MEM_X"]},
    "second": {"units": [unit("UNIT_B"), unit("UNIT_C", REAR)], "memoryDefinitionIds": []},
    "rival": {"units": [unit("UNIT_E")], "memoryDefinitionIds": ["MEM_Y"]},
    "weak": {"units": [unit("UNIT_F")], "memoryDefinitionIds": []},
}
CATALOG = catalog_of_references(
    {"formations": FORMATIONS, "extra": [unit("UNIT_D")]}, category="PLAYABLE"
)
OWN_DATA = {
    "schemaVersion": 1,
    "academyLevels": {"unitTypes": {}, "attributes": {"SHY": 40}},
    "units": {"UNIT_A": {"level": 300, "gears": [SPEED]}},
}
RIVAL_DATA = {
    "schemaVersion": 1,
    "academyLevels": {"unitTypes": {}, "attributes": {"SHY": 10}},
    "units": {"UNIT_E": {"level": 260, "gears": []}},
}
CONFIG = {
    "opponents": [
        {
            "id": "rival",
            "weight": 3,
            "formations": [{"library": "rival"}, {"library": "weak"}],
            "playerData": "rival.json",
        },
        {"id": "weak", "formations": [{"library": "weak"}]},
    ],
    "starts": [{"id": "team", "formations": [{"library": "first"}, {"library": "second"}]}],
    "inputs": {"formationsDir": "formations", "playerData": "own.json"},
    "moves": {
        "replaceUnits": True,
        "moveUnits": True,
        "replaceMemories": True,
        "reorderFormations": True,
    },
    "space": {
        "unitPool": ["UNIT_A", "UNIT_B", "UNIT_C", "UNIT_D"],
        "memoryPool": ["MEM_X", "MEM_Y"],
    },
    "trials": {
        "screeningRuns": 32,
        "finalists": 1,
        "confirmationRuns": 8,
        "confirmationSeed": "holdout",
    },
    "execution": {
        "candidateSeed": "gen",
        "battleSeed": "pilot",
        "budget": {"maxSubmittedRuns": 2000},
        "api": {"baseUrl": URL, "retryBackoffSeconds": 0},
    },
    "output": {"searchesDir": "searches"},
}


def write_config(tmp_path, **changes) -> Path:
    library = tmp_path / "formations"
    library.mkdir(exist_ok=True)
    for name, body in FORMATIONS.items():
        (library / f"{name}.yaml").write_text(yaml.safe_dump(body), encoding="utf-8")
    for name, data in (("own", OWN_DATA), ("rival", RIVAL_DATA)):
        (tmp_path / f"{name}.json").write_text(json.dumps(data), encoding="utf-8")
    config = {k: v for k, v in (copy.deepcopy(CONFIG) | changes).items() if v is not None}
    path = tmp_path / "evaluation.yaml"
    path.write_text(yaml.safe_dump(config, allow_unicode=True), encoding="utf-8")
    return path


def run(*args, payload=None):
    return CliRunner().invoke(
        app, list(map(str, args)), input=None if payload is None else json.dumps(payload)
    )


def invoke(*args, payload=None, code=0):
    result = run(*args, payload=payload)
    assert result.exit_code == code, (result.output, result.exception)
    return json.loads(result.stdout)


def change(*operations, parent="team", **extra):
    return {"parent": parent, "operations": list(operations)} | extra


SWAP = change({"kind": "reorderFormations", "order": [2, 1]}, label="swapped")


class WinServer(FakeEvaluationServer):
    """`strength`（1番手の先頭のユニットごとの強さ）で勝敗が決まる。同じ強さなら引き分け。

    関数を渡すと、試行番号ごとに強さを変えられる。
    """

    def __init__(self, strength, **options):
        super().__init__(catalog_revision=CATALOG.catalog_revision, **options)
        self.strength = strength

    def _observe(self, path, seed, case, match, run_index):
        def lead(side):
            value = self.strength[match[side][0]["units"][0]["unitDefinitionId"]]
            return value(run_index) if callable(value) else value

        ally, enemy = lead("allyFormations"), lead("enemyFormations")
        outcome = "DRAW" if ally == enemy else "ALLY_WIN" if ally > enemy else "ALLY_LOSE"
        return super()._observe(path, seed, case, match, run_index) | {"outcome": outcome}


def serve(server) -> FakeEvaluationServer:
    respx.get(URL + CATALOG_PATH).respond(200, json=CATALOG.model_dump(mode="json", by_alias=True))

    def evaluate(request):
        exchange = server.post_json(EVALUATION_PATH, json.loads(request.content))
        return httpx.Response(exchange.status or 200, content=exchange.body)

    respx.post(URL + EVALUATION_PATH).mock(side_effect=evaluate)
    return server
