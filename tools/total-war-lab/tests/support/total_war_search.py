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


def fight(match, powers):
    """勝ち抜き戦を、編成の強さの引き算で進める。

    強さはユニットの `powers` の合計。大きい方が残り、相手の強さぶんだけ弱って次の編成と戦う。
    同じなら相打ち。戻り値は（勝敗, 戦闘履歴, 戦ごとの終わりの残りの強さ）。
    """
    sides = {"ALLY": "allyFormations", "ENEMY": "enemyFormations"}
    lines = {
        side: [sum(powers[u["unitDefinitionId"]] for u in f["units"]) for f in match[key]]
        for side, key in sides.items()
    }
    number = {side: 1 for side in sides}
    left = {side: line[0] for side, line in lines.items()}
    stages, remaining = [], []
    while all(number[side] <= len(lines[side]) for side in sides):
        low = min(left.values())
        beaten = [side for side in sides if left[side] == low]
        left = {side: value - low for side, value in left.items()}
        turn = len(stages) + 1
        stages.append(
            {
                "stageNumber": turn,
                "allyFormationNumber": number["ALLY"],
                "enemyFormationNumber": number["ENEMY"],
                "startTurn": turn,
                "endTurn": turn,
                "defeatedSides": beaten,
            }
        )
        remaining.append(dict(left))
        for side in beaten:
            number[side] += 1
            if number[side] <= len(lines[side]):
                left[side] = lines[side][number[side] - 1]
    alive = [side for side in sides if number[side] <= len(lines[side])]
    outcome = "DRAW" if not alive else "ALLY_WIN" if alive == ["ALLY"] else "ALLY_LOSE"
    return outcome, stages, remaining


class FightServer(FakeEvaluationServer):
    """勝ち抜き戦の流れまで決まる評価API。`powers` の値は、試行番号を受け取る関数でもよい。"""

    def __init__(self, powers, **options):
        super().__init__(catalog_revision=CATALOG.catalog_revision, **options)
        self.powers = powers

    def powers_at(self, run_index):
        return {u: p(run_index) if callable(p) else p for u, p in self.powers.items()}

    def _observe(self, path, seed, case, match, run_index):
        outcome, stages, _ = fight(match, self.powers_at(run_index))
        return super()._observe(path, seed, case, match, run_index) | result_of(outcome, stages)


def result_of(outcome, stages):
    reason = {"ALLY_WIN": "ENEMY_DEFEATED", "ALLY_LOSE": "ALLY_DEFEATED"}
    return {
        "outcome": outcome,
        "completionReason": reason.get(outcome, "SIMULTANEOUS_DEFEAT"),
        "completedTurn": len(stages),
        "stages": stages,
        "defeatedFormationCounts": {
            "ally": sum("ALLY" in stage["defeatedSides"] for stage in stages),
            "enemy": sum("ENEMY" in stage["defeatedSides"] for stage in stages),
        },
    }


def serve(server) -> FakeEvaluationServer:
    respx.get(URL + CATALOG_PATH).respond(200, json=CATALOG.model_dump(mode="json", by_alias=True))

    def evaluate(request):
        exchange = server.post_json(EVALUATION_PATH, json.loads(request.content))
        return httpx.Response(exchange.status or 200, content=exchange.body)

    respx.post(URL + EVALUATION_PATH).mock(side_effect=evaluate)
    return server


SIMULATION_PATH = "/api/v1/total-war-simulations"


def hit_points(powers, uid):
    return 100 * powers[uid] + 100


def unit_summaries(server, payload, roster):
    """同じ試行を評価APIで実行したときと同じ、ユニットごとの結果。`roster` にも出撃の有無を写す。"""
    match = {key: payload[key] for key in ("allyFormations", "enemyFormations")}
    replay = payload["replay"]
    observed = server._observe(
        EVALUATION_PATH, replay["seed"], {"caseId": "replay"}, match, replay["runIndex"]
    )
    summaries = []
    for entry, found in zip(roster, observed["units"], strict=True):
        assert entry["unitDefinitionId"] == found["unitDefinitionId"]
        entry |= {key: found[key] for key in ("deployed", "reappearance")}
        summaries.append(
            {"battleUnitId": entry["battleUnitId"]}
            | {k: v for k, v in found.items() if k not in ("unitIndex", "unitDefinitionId")}
        )
    return summaries


def replay_response(server, payload, *, unit_changes=None, **changes):
    """`fight` と同じ流れの詳細ログ。残った編成のHPは、残りの強さに比例して減る。

    敵味方のどちらも、編成が倒れてから次の編成が出るまでの間に HP が5だけ回復する。
    """
    powers = server.powers_at(payload["replay"]["runIndex"])
    outcome, stages, remaining = fight(payload, powers)
    keys = {"ALLY": "allyFormations", "ENEMY": "enemyFormations"}
    roster, ids = [], {}
    for side, key in keys.items():
        serial = 0
        for number, formation in enumerate(payload[key], start=1):
            for placed in formation["units"]:
                serial += 1
                uid = placed["unitDefinitionId"]
                name = f"{side.lower()}:{serial}"
                ids.setdefault((side, number), []).append(name)
                roster.append(
                    {
                        "battleUnitId": name,
                        "unitDefinitionId": uid,
                        "side": side,
                        "formationNumber": number,
                    }
                )
    full = {u["battleUnitId"]: hit_points(powers, u["unitDefinitionId"]) for u in roster}
    now = dict(full)
    line = {k: sum(powers[u["unitDefinitionId"]] for u in roster if u["battleUnitId"] in v)
            for k, v in ids.items()}  # fmt: skip
    summaries = unit_summaries(server, payload, roster)
    summaries[0] |= unit_changes or {}
    events, transitions = [], []

    def record(kind, details, delta=None, **extra):
        event = {"sequence": len(events) + 1, "type": kind, "turnNumber": 1, "details": details}
        event |= extra
        if delta is not None:
            event["stateTransitionIndex"] = len(transitions)
            transitions.append({"causedBySequence": event["sequence"], "delta": delta})
        events.append(event)

    def set_hp(name, value):
        before, now[name] = now[name], value
        return {"units": {name: {"hp": {"before": before, "after": value}}}}

    def strike(side, number, share):
        """相手の先頭のユニットが、この編成の全員を1回ずつ攻撃する。"""
        attacker = ids[{"ALLY": "ENEMY", "ENEMY": "ALLY"}[side], 1][0]
        by = {"sourceUnitId": attacker, "skillUseId": f"use:{len(events)}"}
        record("SKILL_USE_STARTED", {"skillDefinitionId": "SKL_FAKE_AS1"}, **by)
        for name in ids[side, number]:
            before, after = now[name], full[name] * share
            details = {
                "targetUnitId": name,
                "hitPointDamage": before - after,
                "typedShieldAbsorbed": 0,
                "untypedShieldAbsorbed": 0,
                "subUnitAbsorbed": 0,
                "hpAfter": after,
                "defeated": after == 0,
            }
            record("DAMAGE_APPLIED", details, set_hp(name, after), **by)

    def state(name):
        found = next(u for u in roster if u["battleUnitId"] == name)
        return found | {"hp": {"current": now[name], "maximum": full[name]}}

    initial = [state(name) for side in keys for name in ids[side, 1]]
    record("BATTLE_STARTED", {})
    for stage, left in zip(stages, remaining, strict=True):
        numbers = {"ALLY": stage["allyFormationNumber"], "ENEMY": stage["enemyFormationNumber"]}
        for side, number in numbers.items():
            share = left[side] / line[side, number] if line[side, number] else 0
            strike(side, number, share)
        for side in stage["defeatedSides"]:
            record("FORMATION_DEFEATED", {"side": side, "formationNumber": numbers[side]})
        for side, number in numbers.items():
            if side not in stage["defeatedSides"]:
                for name in ids[side, number]:
                    details = {"targetUnitId": name, "appliedAmount": 5, "hpAfter": now[name] + 5}
                    record("HEAL_APPLIED", details, set_hp(name, now[name] + 5))
        for side in stage["defeatedSides"]:
            if (side, numbers[side] + 1) in ids:
                added = [state(name) for name in ids[side, numbers[side] + 1]]
                details = {"side": side, "formationNumber": numbers[side] + 1}
                record("FORMATION_DEPLOYED", details, {"addedUnits": added})
    return {
        "catalogRevision": payload["replay"]["expectedCatalogRevision"],
        "result": result_of(outcome, stages) | changes,
        "unitRoster": roster,
        "unitSummaries": summaries,
        "initialState": {"units": initial},
        "events": events,
        "stateTransitions": transitions,
    }


def serve_replays(server, **changes):
    """再生APIを立て、受け取った要求の一覧を返す。`changes` は `result` の、
    `unit_changes` は味方の先頭のユニットの結果の上書き。"""
    sent = []

    def replay(request):
        payload = json.loads(request.content)
        sent.append(payload)
        return httpx.Response(200, json=replay_response(server, payload, **changes))

    respx.post(URL + SIMULATION_PATH).mock(side_effect=replay)
    return sent
