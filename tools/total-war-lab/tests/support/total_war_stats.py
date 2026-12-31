"""開始時ステータスのプレビューAPIの偽物。育成から能力値への式はラボには無く、ここにだけある。"""

import json
import math

import httpx
import respx
from total_war_search import CATALOG, URL

from mlgg_lab_common.api.client import HttpExchange
from mlgg_lab_common.inputs.catalog import CATALOG_PATH, CatalogGearEffect

PERCENT = {
    ("III", "S"): 7,
    ("III", "A"): 6,
    ("III", "B"): 4.5,
    ("II", "A"): 3,
}
STATS = ("MAXIMUM_HP", "ATTACK", "DEFENSE", "ACTION_SPEED", "CRITICAL_RATE")
HIDDEN = ("CRITICAL_DAMAGE_BONUS", "AFFINITY_BONUS")
GEAR_CATALOG = CATALOG.model_copy(
    update={
        "gear_effects": [
            CatalogGearEffect.model_validate(
                {
                    "stat": stat,
                    "values": [
                        {"tier": tier, "grade": grade, "percentagePoints": value}
                        for (tier, grade), value in PERCENT.items()
                    ],
                }
            )
            for stat in (*STATS, *HIDDEN)
        ]
    }
)
# (HP, 攻撃力, 防御力, 行動速度, 会心率)。
BASE = {
    "UNIT_A": (52000, 41000, 20000, 420, 12),
    "UNIT_B": (61000, 30000, 26000, 380, 10),
    "UNIT_C": (45000, 47000, 18000, 450, 20),
    "UNIT_D": (50000, 40000, 20000, 400, 10),
    "UNIT_E": (48000, 45000, 19000, 440, 15),
    "UNIT_F": (70000, 28000, 30000, 350, 8),
}
MODULE = {"hp": 4288, "attack": 3216, "defense": 1790}
GROWTH = {"hp": 120, "attack": 90, "defense": 50}


def gear(stat, tier="III", grade="S"):
    return {"stat": stat, "tier": tier, "grade": grade}


def total(gears, stat):
    return sum(PERCENT[g["tier"], g["grade"]] for g in gears if g["stat"] == stat)


def stats_of(unit, *, memories=(), academy=1):
    """要求の1体の能力値。編成の補正はメモリー1件につき2%、後列は5%減る。"""
    training = unit.get("enhancement", {})
    levels, gears = training.get("level", 200) - 200, training.get("gears", [])
    *body, speed, critical = BASE[unit["unitDefinitionId"]]
    bonus = 1 + 0.02 * len(memories) - (0.05 if unit["position"]["row"] == "REAR" else 0)
    found = {}
    for value, name, stat in zip(body, MODULE, STATS, strict=False):
        module = training.get("module", {}).get(name, {})
        added = value + levels * GROWTH[name] + (academy - 1) * 40
        added -= (5 - training.get("rank", 5)) * 500
        added += module.get("fixed", MODULE[name])
        found[name] = added * (1 + module.get("ratio", 0.1) + total(gears, stat) / 100) * bonus
    return {
        "maximumHp": found["hp"],
        "attack": found["attack"],
        "defense": found["defense"],
        "actionSpeed": (speed + levels * 0.4) * (1 + total(gears, "ACTION_SPEED") / 100) * bonus,
        "criticalRate": critical + total(gears, "CRITICAL_RATE") + len(memories),
    }


class PreviewServer:
    """`EvaluationTransport` と同じ口。受け取った要求を `requests` に残す。"""

    def __init__(self):
        self.requests = []
        # 1体でも付く編成ボーナス（クレバーの人数ボーナス）の倍率。
        self.defense_bonus = 1

    def serve(self):
        """`respx` に、このサーバーと Catalog を立てる。"""
        respx.get(URL + CATALOG_PATH).respond(
            200, json=GEAR_CATALOG.model_dump(mode="json", by_alias=True)
        )

        def preview(request):
            path = request.url.path
            exchange = self.post_json(path, json.loads(request.content))
            return httpx.Response(200, content=exchange.body)

        respx.post(URL + "/api/v1/formation-stat-previews").mock(side_effect=preview)
        return self

    def post_json(self, path, payload):
        self.requests.append(payload)
        assert path == "/api/v1/formation-stat-previews"
        assert payload["enemyFormation"] == {"units": [], "memoryDefinitionIds": []}
        formation = payload["allyFormation"]
        # 学園レベルの無い編成は、強化計算をしない。
        levels = formation.get("enhancement", {}).get("academyLevels", {}).get("unitTypes", {})
        academy = levels.get("PHYSICAL", 1)
        units = []
        for unit in formation["units"]:
            stats = stats_of(unit, memories=formation["memoryDefinitionIds"], academy=academy)
            front = unit | {"position": {"column": 0, "row": "FRONT"}}
            before = stats_of(front, academy=academy)
            stats["defense"] *= self.defense_bonus
            units.append(
                {
                    "side": "ALLY",
                    "unitDefinitionId": unit["unitDefinitionId"],
                    "maximumHp": stats.pop("maximumHp"),
                    "combatStats": stats,
                    "enhancedBaseStats": before,
                }
            )
        body = {"schemaVersion": 1, "catalogRevision": "test", "units": units}
        return HttpExchange(200, json.dumps(body), None, "t0", "t1")

    def get_json(self, path):
        raise AssertionError(path)


def shown(unit, training, **context):
    """この育成で戦ったときに、画面に出る能力値（端数は切り捨て）。"""
    stats = stats_of(unit | {"enhancement": training}, **context)
    return {k: round(v, 1) if k == "criticalRate" else math.floor(v) for k, v in stats.items()}
