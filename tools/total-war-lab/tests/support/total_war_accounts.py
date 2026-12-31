"""仮想アカウントのテスト用のCatalogと設定。"""

import json

import httpx
import respx
import yaml
from total_war_search import run

from mlgg_lab_common.inputs.catalog import CATALOG_PATH, Catalog

URL = "http://localhost:3917"
ROLES = ("PHYSICAL_ATTACKER", "EN_ATTACKER", "TANK", "SUPPORT", "CONTROL")
FIRST, LAST = "2026-01-01", "2026-12-01"


def unit(uid, released=FIRST, kind="STANDARD", **extra):
    return {
        "unitDefinitionId": uid,
        "displayName": uid,
        "category": "PLAYABLE",
        "characterName": uid,
        "role": "PHYSICAL_ATTACKER",
        "attribute": "CUTE",
        "acquisition": {"releasedOn": released, "kind": kind},
    } | extra


def memory(mid, released=FIRST, kind="STANDARD", paid=False, needs=None):
    acquisition = {"releasedOn": released, "kind": kind, "paid": paid}
    if needs is not None:
        acquisition["requiredAffection"] = needs
    return {"memoryDefinitionId": mid, "displayName": mid, "acquisition": acquisition}


# 早い恒常・遅い恒常を役割ごとに、限定・希少属性・配布を少しずつ。
UNITS = [
    *(unit(f"UNIT_OLD_{role}_{n}", role=role) for role in ROLES for n in range(4)),
    *(unit(f"UNIT_NEW_{role}_{n}", LAST, role=role) for role in ROLES for n in range(4)),
    unit("UNIT_LIMITED", kind="LIMITED"),
    unit("UNIT_LIMITED_STRONG", kind="LIMITED"),
    unit("UNIT_COMICAL", attribute="COMICAL"),
    unit("UNIT_CLEVER_STRONG", attribute="CLEVER"),
    unit("UNIT_GIFT", kind="DISTRIBUTED"),
    unit("UNIT_ENEMY") | {"category": "EXERCISE_ENEMY", "acquisition": None},
]
MEMORIES = [
    memory("MEM_PAID", kind="LIMITED", paid=True),
    memory("MEM_PAID_STRONG", kind="LIMITED", paid=True),
    memory("MEM_EVENT_OLD", kind="LIMITED"),
    memory("MEM_EVENT_NEW", LAST, kind="LIMITED"),
    memory("MEM_GIFT", needs={"unitDefinitionId": "UNIT_GIFT", "level": 10}),
]


def catalog(units=UNITS, memories=MEMORIES, revision="cat-1"):
    return Catalog.model_validate(
        {"catalogRevision": revision, "units": units, "memories": memories}
    )


def rate(early, late=None, favorite=None):
    found = {"early": early, "late": early if late is None else late}
    return found if favorite is None else found | {"favorite": favorite}


def kind(own, rank):
    return {"own": own, "rank": rank}


QUALITY = [{"tier": "III", "grade": "A", "weight": 1}]


def profile(**changes):
    """恒常は早いものだけを必ず持ち、限定・有償は一覧にあるものだけを必ず持つ。"""
    return {
        "units": {
            "standard": kind(rate(1, 0), rate(5, 0)),
            "limited": kind(rate(0, 0, 1), rate(0, 0, 3)),
            "distributed": kind(rate(1), rate(2)),
        },
        "rankSpread": 0,
        "memories": {"standard": rate(1), "limited": rate(1, 0), "paid": rate(0, 0, 1)},
        "gears": {"trained": 5, "slots": 9, "otherSlots": 2, "quality": QUALITY},
    } | changes


FIRE = {"CRITICAL_RATE": 3, "CRITICAL_DAMAGE_BONUS": 3, "ATTACK": 3}
SPEED = {"ACTION_SPEED": 3, "MAXIMUM_HP": 3, "DEFENSE": 3}


def policy(gears=FIRE, **shares):
    return {role: {"share": shares.get(role, 1), "gears": gears} for role in ROLES}


def account(**changes):
    return {"id": "a1", "profile": "light", "gearPolicy": "fire", "seed": "s1"} | changes


def config(**changes):
    return {
        "favorites": {
            "units": ["UNIT_LIMITED_STRONG", "UNIT_CLEVER_STRONG"],
            "memories": ["MEM_PAID_STRONG"],
        },
        "profiles": {"light": profile()},
        "gearPolicies": {"fire": policy(), "speed": policy(SPEED)},
        "levelLink": 370,
        "academyLevels": {"unitTypes": {"PHYSICAL": 120}, "attributes": {"CUTE": 110}},
        "accounts": [account()],
        "api": {"baseUrl": URL},
        "output": {"accountsDir": "accounts"},
    } | changes


def generate(tmp_path, *args, code=0, found=None, **changes):
    path = tmp_path / "accounts.yaml"
    path.write_text(
        yaml.safe_dump(config(**changes), allow_unicode=True, sort_keys=False), encoding="utf-8"
    )
    body = (found or catalog()).model_dump(mode="json", by_alias=True)
    with respx.mock:
        respx.get(URL + CATALOG_PATH).mock(return_value=httpx.Response(200, json=body))
        result = run("account", "generate", str(path), *args)
    assert result.exit_code == code, (result.output, result.exception)
    return json.loads(result.stdout) if code == 0 else result.output


def read(tmp_path, name="account.json", account_id="a1"):
    return json.loads((tmp_path / "accounts" / account_id / name).read_text(encoding="utf-8"))


def pool(tmp_path, account_id="a1"):
    return set(read(tmp_path, account_id=account_id)["space"]["unitPool"])


def memories(tmp_path, account_id="a1"):
    return set(read(tmp_path, account_id=account_id)["space"]["memoryPool"])
