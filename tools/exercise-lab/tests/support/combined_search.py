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


# -- 単発APIの再生 ---------------------------------------------------------------

REPLAY_PATH = "/api/v1/combined-exercise-simulations"


def event(sequence, kind, details=None, *, turn=1, **extra):
    return {
        "sequence": sequence,
        "type": kind,
        "turnNumber": turn,
        "details": details or {},
    } | extra


def roster_of(formations, enemies):
    """応答の `unitRoster`。`formations` は編成ごとのユニット定義IDの並び。"""
    rows, seen = [], []
    for number, units in enumerate(formations, start=1):
        for uid in units:
            seen.append(uid)
            rows.append((f"ally:{len(seen)}", uid, "ALLY", number, seen.count(uid)))
    rows += [(f"enemy:{i}", uid, "ENEMY", 1, 1) for i, uid in enumerate(enemies, start=1)]
    keys = ("battleUnitId", "unitDefinitionId", "side", "formationNumber", "appearanceNumber")
    return [dict(zip(keys, row, strict=True)) | {"boss": row[1] == "UNIT_BOSS"} for row in rows]


def serve_replays(server, *, stage_shift=None):
    """保存した試行と同じ結果を返す単発API。

    編成ごとに、はじめの行動順を1つと、先頭のユニットのAS（編成のスコアの全部）だけを記録する。
    `stage_shift` を渡すと、合計を変えずに編成1から2へスコアを移す。
    """
    sent = []

    def replay(request):
        payload = json.loads(request.content)
        sent.append(payload)
        spec = payload["replay"]
        match = {key: payload[key] for key in ("allyFormations", "encounterId")}
        case = match | {"caseId": "replay", "runIndices": [spec["runIndex"]]}
        body = server.post_json(EVALUATION_PATH, {"seed": spec["seed"], "cases": [case]}).body
        run = json.loads(body)["cases"][0]["runs"][0]
        if stage_shift is not None:
            run["stages"][0]["score"] -= stage_shift
            run["stages"][1]["score"] += stage_shift
        roster = roster_of(
            [[u["unitDefinitionId"] for u in f["units"]] for f in match["allyFormations"]],
            server.encounters[match["encounterId"]],
        )
        states = [row | {"combatStats": {"attack": 100 * row["formationNumber"]}} for row in roster]
        events, transitions, total = [], [], 0

        def add(kind, details, **extra):
            events.append(event(len(events) + 1, kind, details, **extra))

        for stage in run["stages"]:
            number, turn = stage["formationNumber"], stage["startTurn"]
            own = [row for row in states if row["side"] == "ALLY"]
            own = [row for row in own if row["formationNumber"] == number]
            if number > 1:
                transitions.append({"delta": {"addedUnits": own}})
                add(
                    "FORMATION_DEPLOYED",
                    {"side": "ALLY", "formationNumber": number},
                    turn=turn,
                    stateTransitionIndex=len(transitions) - 1,
                )
            order = [*own, *(row for row in states if row["side"] == "ENEMY")]
            queue = [
                {"battleUnitId": row["battleUnitId"], "actionSpeed": 1000 - i}
                for i, row in enumerate(order)
            ]
            add("ACTION_QUEUE_CREATED", {"cycleNumber": 1, "reservations": queue}, turn=turn)
            actor, use = own[0]["battleUnitId"], {"skillUseId": f"use:{number}"}
            skill = {"skillDefinitionId": f"SKL_{own[0]['unitDefinitionId']}_AS1"}
            add("SKILL_USE_STARTING", skill | {"actorUnitId": actor}, turn=turn, **use)
            add("SKILL_USE_STARTED", skill, turn=turn, sourceUnitId=actor, **use)
            total += stage["score"]
            add("EXERCISE_SCORE_ACCUMULATED", {"totalScore": total}, turn=turn, **use)
        body = {
            "catalogRevision": server.catalog_revision,
            "result": {key: run[key] for key in run if key not in ("units", "allyUnitBreaks")},
            "unitRoster": roster,
            "initialState": {
                "units": [r for r in states if r["side"] == "ENEMY" or r["formationNumber"] == 1]
            },
            "stateTransitions": transitions,
            "events": events,
        }
        return httpx.Response(200, json=body)

    respx.post(URL + REPLAY_PATH).mock(side_effect=replay)
    return sent
