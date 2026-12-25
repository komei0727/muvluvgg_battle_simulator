"""`search stat-plans`・`search repair` のテストが共有する、偽のエンジンと探索の作成。

能力値はギアの効果量の合計に比例し、開始時の効果はメモリーごとに決めた式で乗る。
テストごとの能力値は、このモジュールの `BASE_SPEED` などを差し替えて作る。
"""

import json
from contextlib import contextmanager
from pathlib import Path

import httpx
import respx
from typer.testing import CliRunner

from exercise_lab.cli import app
from mlgg_lab_common.api.preview import (
    EVALUATION_ENVIRONMENT_PATH,
    EXERCISE_PREVIEW_PATH,
    FORMATION_STAT_PREVIEW_PATH,
)
from mlgg_lab_common.inputs.catalog import CATALOG_PATH

URL = "http://localhost:3000"
NAMES = {"UNIT_A": "アー", "UNIT_B": "ビー", "UNIT_C": "シー", "UNIT_OUT": "ソト"}
BASE_SPEED = {
    "UNIT_A": 1100.0,
    "UNIT_B": 1080.0,
    "UNIT_C": 1060.0,
    "UNIT_OUT": 1040.0,
    "UNIT_E": 300.0,
}
BASE_ATTACK = {
    "UNIT_A": 1000.0,
    "UNIT_B": 950.0,
    "UNIT_C": 900.0,
    "UNIT_OUT": 850.0,
    "UNIT_E": 1.0,
}
POINTS = {
    "ACTION_SPEED": {("III", "A"): 6, ("III", "D"): 2, ("II", "D"): 1.5},
    "ATTACK": {("III", "S"): 3.33, ("III", "A"): 2.75, ("II", "D"): 0.75},
    "CRITICAL_RATE": {("III", "A"): 3.0, ("III", "D"): 2.0, ("II", "D"): 1.0},
}
SPEED_A = {"stat": "ACTION_SPEED", "tier": "III", "grade": "A"}
SPEED_D = {"stat": "ACTION_SPEED", "tier": "III", "grade": "D"}
ATTACK_S = {"stat": "ATTACK", "tier": "III", "grade": "S"}
ATTACK_A = {"stat": "ATTACK", "tier": "III", "grade": "A"}
CRIT = {"stat": "CRITICAL_RATE", "tier": "III", "grade": "A"}
CRIT_DAMAGE = {"stat": "CRITICAL_DAMAGE_BONUS", "tier": "III", "grade": "A"}
AFFINITY = {"stat": "AFFINITY_BONUS", "tier": "III", "grade": "A"}


def start_stats(unit):
    """開始時の効果が乗る前の能力値。ギアの効果は同じ能力の中で足し算になる。"""
    uid = unit["unitDefinitionId"]
    points = dict.fromkeys(POINTS, 0.0)
    for gear in unit.get("enhancement", {}).get("gears", []):
        if gear["stat"] in points:
            points[gear["stat"]] += POINTS[gear["stat"]][gear["tier"], gear["grade"]]
    return {
        "attack": BASE_ATTACK[uid] * (1 + points["ATTACK"] / 100),
        "defense": 5,
        "actionSpeed": BASE_SPEED[uid] * (1 + points["ACTION_SPEED"] / 100),
        "criticalRate": 15 + points["CRITICAL_RATE"],
        "criticalDamageBonus": 50,
        "affinityBonus": 25,
    }


def selection(units, stat, key, turn):
    ranked = sorted(units, key=lambda u: u["combatStats"][stat] * (-1 if "HIGH" in key else 1))
    return {
        "turnNumber": turn,
        "selectedUnitIds": [ranked[0]["battleUnitId"]],
        "candidateUnitIds": [u["battleUnitId"] for u in ranked],
        "candidateValues": [u["combatStats"][stat] for u in ranked],
        "candidateValueKey": key,
        "precedingOrderKeys": [],
        "fallbackDepth": 0,
    }


def exercise_preview(payload):
    """開始時の効果を乗せた盤面。

    - MEM_SLOW: 最も遅い味方の速度+150（戦闘開始時）
    - MEM_RATIO: UNIT_B の攻撃力+30%（戦闘開始時）
    - MEM_CAP: UNIT_B の攻撃力は990、速度は1090で頭打ち（直線の見積もりに乗らない効果）
    - UNIT_B の SKL_B_PS1: 攻撃力が最も高い味方を選ぶ（1ターン目開始時に発動済み）
    - UNIT_C の SKL_C_AS1: 攻撃力が最も高い味方を選ぶ（未発動）
    """
    allies = [
        {
            "battleUnitId": f"ally:{index + 1}",
            "unitDefinitionId": unit["unitDefinitionId"],
            "side": "ALLY",
            "formationPosition": unit["position"],
            "hp": {"current": 100, "maximum": 100},
            "combatStats": start_stats(unit),
            "effects": [],
        }
        for index, unit in enumerate(payload["allyFormation"]["units"])
    ]
    by_id = {u["battleUnitId"]: u for u in allies}
    resolutions = []
    for index, memory in enumerate(payload["allyFormation"]["memoryDefinitionIds"]):
        if memory == "MEM_RATIO":
            for unit in allies:
                if unit["unitDefinitionId"] == "UNIT_B":
                    unit["combatStats"]["attack"] *= 1.3
        if memory == "MEM_CAP":
            for unit in allies:
                if unit["unitDefinitionId"] == "UNIT_B":
                    for stat, top in (("attack", 990.0), ("actionSpeed", 1090.0)):
                        unit["combatStats"][stat] = min(top, unit["combatStats"][stat])
        if memory == "MEM_SLOW":
            chosen = selection(allies, "actionSpeed", "SLOWEST", 0)
            by_id[chosen["selectedUnitIds"][0]]["combatStats"]["actionSpeed"] += 150
            resolutions.append(
                {
                    "ownerKind": "MEMORY",
                    "side": "ALLY",
                    "memoryDefinitionId": memory,
                    "memoryIndex": index,
                    "sequence": "TRIGGERED_EFFECT",
                    "triggeredEffectIndex": 0,
                    "targetBindingId": "TGT_SLOWEST_ALLY",
                    "orderKeys": ["SLOWEST"],
                    "contextDependent": False,
                    **selection(allies, "actionSpeed", "SLOWEST", 1),
                    "openingSelections": [chosen],
                }
            )
    for owner in allies:
        skill = {"UNIT_B": "SKL_B_PS1", "UNIT_C": "SKL_C_AS1"}.get(owner["unitDefinitionId"])
        if skill is None:
            continue
        now = selection(allies, "attack", "HIGHEST_ATTACK", 1)
        for binding, extra in (("TGT_TOP", {}), ("TGT_WEAK", {"orderKeys": ["LOWEST_HP_RATIO"]})):
            entry = {
                "ownerKind": "UNIT",
                "side": "ALLY",
                "battleUnitId": owner["battleUnitId"],
                "unitDefinitionId": owner["unitDefinitionId"],
                "skillDefinitionId": skill,
                "skillType": skill[6:8],
                "sequence": "RESOLUTION",
                "targetBindingId": binding,
                "orderKeys": ["HIGHEST_ATTACK"],
                "contextDependent": False,
                **now,
                "openingSelections": [now] if skill == "SKL_B_PS1" else [],
            }
            if extra:
                entry |= extra | {
                    "candidateValues": [1.0] * len(allies),
                    "candidateValueKey": "LOWEST_HP_RATIO",
                    "openingSelections": [],
                }
            resolutions.append(entry)
    enemy = {
        "battleUnitId": "enemy:1",
        "unitDefinitionId": "UNIT_E",
        "side": "ENEMY",
        "formationPosition": payload["enemyFormation"]["units"][0]["position"],
        "hp": {"current": 100, "maximum": 100},
        "combatStats": start_stats({"unitDefinitionId": "UNIT_E"}),
        "effects": [],
    }
    queue = sorted([*allies, enemy], key=lambda u: -u["combatStats"]["actionSpeed"])
    return {
        "schemaVersion": 1,
        "catalogRevision": "cat-1",
        "turnNumber": 1,
        "units": [*allies, enemy],
        "actionQueue": [
            {
                "battleUnitId": u["battleUnitId"],
                "reservedActionKind": "AS",
                "actionSpeed": u["combatStats"]["actionSpeed"],
            }
            for u in queue
        ],
        "targetResolutions": resolutions,
    }


@contextmanager
def fake_api():
    with respx.mock(assert_all_called=False) as router:
        router.post(URL + EXERCISE_PREVIEW_PATH).mock(
            side_effect=lambda r: httpx.Response(200, json=exercise_preview(json.loads(r.content)))
        )

        def stats(request):
            payload = json.loads(request.content)
            return httpx.Response(
                200,
                json={
                    "schemaVersion": 1,
                    "catalogRevision": "cat-1",
                    "units": [
                        {
                            "side": side,
                            "unitDefinitionId": unit["unitDefinitionId"],
                            "formationPosition": unit["position"],
                            "maximumHp": 100,
                            "combatStats": start_stats(unit),
                        }
                        for side, key in (("ALLY", "allyFormation"), ("ENEMY", "enemyFormation"))
                        for unit in payload[key]["units"]
                    ],
                },
            )

        router.post(URL + FORMATION_STAT_PREVIEW_PATH).mock(side_effect=stats)
        router.get(URL + EVALUATION_ENVIRONMENT_PATH).respond(
            200,
            json={
                "catalogRevision": "cat-1",
                "engineRevision": "eng-1",
                "seedDerivationVersion": "V1",
            },
        )
        router.get(URL + CATALOG_PATH).respond(
            200,
            json={
                "catalogRevision": "cat-1",
                "units": [
                    {"unitDefinitionId": uid, "displayName": name, "category": "PLAYABLE"}
                    for uid, name in NAMES.items()
                ]
                + [
                    {
                        "unitDefinitionId": "UNIT_E",
                        "displayName": "敵",
                        "category": "EXERCISE_ENEMY",
                    }
                ],
                "memories": [
                    {"memoryDefinitionId": mid, "displayName": mid}
                    for mid in ("MEM_SLOW", "MEM_RATIO", "MEM_CAP", "MEM_PLAIN")
                ],
                "gearEffects": [
                    {
                        "stat": stat,
                        "application": "RATIO",
                        "values": [
                            {"tier": tier, "grade": grade, "percentagePoints": points}
                            for (tier, grade), points in table.items()
                        ],
                    }
                    for stat, table in POINTS.items()
                ],
            },
        )
        yield router


def invoke(*args, payload=None, code=0):
    result = CliRunner().invoke(
        app,
        list(map(str, args)),
        input=None if payload is None else json.dumps(payload),
        env={"COLUMNS": "250"},
    )
    assert result.exit_code == code, (result.output, result.exception)
    return result


def limits_of(gears: dict[str, list]) -> list[dict]:
    """効果量の表にある種類ごとに、`gears` の合計の数までとする資源の上限。"""
    listed = [gear for worn in gears.values() for gear in worn]
    kinds = [
        {"stat": stat, "tier": tier, "grade": grade}
        for stat, table in POINTS.items()
        for tier, grade in table
    ]
    return [kind | {"maxCount": listed.count(kind)} for kind in kinds]


def init(
    tmp_path: Path,
    gears: dict[str, list],
    *,
    memories: str = "",
    gear: str = "mode: ADJUSTABLE",
    player_data: bool = True,
    settings: str = "",
    objective: str = "metric: MEAN_SCORE",
    trials: str = "screeningRuns: 2, finalists: 1, confirmationRuns: 2",
    budget: int = 40,
    start_gears: dict[str, list] | None = None,
    other_start_gears: dict[str, list] | None = None,
    limited: bool = False,
    **sections,
) -> str:
    """UNIT_A・UNIT_B・UNIT_C の編成を起点に、`gears` を手持ちとして探索を作る。

    手持ちの数はギアの使い方を縛らない。`limited` は、編成全体で使えるギアを種類ごとに `gears` の
    合計の数までにする `resourceLimits` を設定へ足す（解き方のテストで、使えるギアを決めるため）。

    `start_gears` は起点の編成に書くギア。`other_start_gears` を渡すと、同じ編成でギアだけが違う
    2つ目の起点 `other` を足す。`settings` は設定へ足す行、`sections` は `constraints` の中身。
    """
    if limited:
        gear += f", resourceLimits: {json.dumps(limits_of(gears))}"
    inputs = tmp_path / "inputs"
    inputs.mkdir(parents=True)
    starts = {"team": start_gears or {}}
    if other_start_gears is not None:
        starts["other"] = other_start_gears
    for name, worn in starts.items():
        written = {uid: f", gears: {json.dumps(items)}" for uid, items in worn.items()}
        (inputs / f"{name}.yaml").write_text(
            f"""\
units:
  - {{ unitDefinitionId: UNIT_A, position: {{ column: 0, row: FRONT }}{written.get("UNIT_A", "")} }}
  - {{ unitDefinitionId: UNIT_B, position: {{ column: 1, row: REAR }}{written.get("UNIT_B", "")} }}
  - {{ unitDefinitionId: UNIT_C, position: {{ column: 2, row: REAR }}{written.get("UNIT_C", "")} }}
memoryDefinitionIds: [{memories}]
""",
            encoding="utf-8",
        )
    (inputs / "player-data.json").write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "academyLevels": {"unitTypes": {}, "attributes": {}},
                "units": {
                    uid: {"level": 200, "gears": gears.get(uid, [])}
                    for uid in ("UNIT_A", "UNIT_B", "UNIT_C", "UNIT_OUT")
                },
            }
        ),
        encoding="utf-8",
    )
    player = ", playerData: inputs/player-data.json" if player_data else ""
    overrides = "" if player_data else "trainingOverrides: { UNIT_A: { level: 200 } }\n"
    config = tmp_path / "evaluation.yaml"
    config.write_text(
        f"""\
enemy: {{ unitDefinitionId: UNIT_E, position: {{ column: 1, row: FRONT }} }}
starts: [{", ".join(starts)}]
inputs: {{ formationsDir: inputs{player} }}
gear: {{ {gear} }}
{overrides}objective: {{ {objective} }}
trials: {{ {trials}, confirmationSeed: holdout }}
execution: {{ candidateSeed: gen, battleSeed: pilot, budget: {{ maxSubmittedRuns: {budget} }} }}
output: {{ searchesDir: searches }}
constraints: {json.dumps(sections)}
{settings}""",
        encoding="utf-8",
    )
    return json.loads(invoke("search", "init", config).stdout)["searchDir"]


def order(*unit_ids, cid="order"):
    return {"id": cid, "stat": "ACTION_SPEED", "sequence": [list(unit_ids)], "wrap": False}


def aim(*unit_ids, cid="aim", **extra):
    return {
        "id": cid,
        "owner": "UNIT_B",
        "skill": "SKL_B_PS1",
        "binding": "TGT_TOP",
        "to": list(unit_ids),
    } | extra
