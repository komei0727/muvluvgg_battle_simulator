"""speed_plans.py の最小限のテスト。

fixture は Olga 演習（olga-onsen-memory-speed-20261221）の起点の手持ちデータを写したもの。
編成の5人はギア全体をそのまま持ち、編成外の速度ギアは UNIT_GEAR_HOLDER_* にまとめてある
（編成外のギアは在庫として数えるだけで、誰が持つかは結果に影響しない）。

実行: リポジトリのルートで
    mise exec -- uv run --project tools pytest .claude/skills/muvluvgg-exercise-search/scripts
"""

import importlib.util
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
_spec = importlib.util.spec_from_file_location("speed_plans", HERE / "speed_plans.py")
speed_plans = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(speed_plans)

OLGA_ARGS = [
    "--player-data", str(HERE / "fixtures/olga-onsen-player-data.json"),
    "--catalog-src", str(REPO / "apps/api/catalog-src"),
    "--unit", "E=UNIT_ELENA_MOODMAKER",
    "--unit", "J=UNIT_JUNKA_CHILDHOOD",
    "--unit", "M=UNIT_MERU_BESIDE",
    "--unit", "Y=UNIT_SAYA_BUNNY",
    "--unit", "R=UNIT_SUIRAN_CHAOS",
    "--fixed", "Y",
    "--require", "RY",
    "--require", "RMY",
    "--drop", "J=CRITICAL_DAMAGE_BONUS:II-C,AFFINITY_BONUS:II-A",
    "--memory", "MEM_OJOSAMA_MANNERS",
]  # fmt: skip


def _olga_rule(order):
    y = order.index("Y")
    return order[y - 1] == "R" or (order[y - 1] == "M" and order[y - 2] == "R")


def test_reproduces_olga_adopted_plan():
    result = speed_plans.run([*OLGA_ARGS, "--order", "YMEJR"])

    plan = result["plans"][0]
    assert plan["order"] == "YMEJR"
    assert plan["speeds"] == {"Y": 1113, "M": 1101, "E": 1100, "J": 1098, "R": 1090}
    assert plan["openingSpeeds"] == {"Y": 1193, "M": 1181, "E": 1180, "J": 1178, "R": 1170}
    assert plan["gearEdits"] == 2
    assert plan["speedGears"]["M"] == ["II-B", "II-C", "III-A"]
    assert plan["speedGears"]["E"] == ["II-S", "III-A"]


def test_starting_gears_need_no_edit():
    result = speed_plans.run(OLGA_ARGS)

    assert result["startOrder"] == "YJMER"
    assert result["plans"][0]["order"] == "YJMER"
    assert result["plans"][0]["gearEdits"] == 0
    assert result["plans"][0]["operations"] == []
    assert all(_olga_rule(p["order"]) for p in result["plans"])


def test_peaceful_days_reaches_cute_allies_too():
    result = speed_plans.run([*OLGA_ARGS, "--memory", "MEM_PEACEFUL_DAYS"])

    # 沙耶・翠蘭（アグレッシブ）とエレーナ・純夏（キュート）が+70、めるは+0。
    assert result["openingBonuses"] == {"E": 150, "J": 150, "M": 80, "Y": 150, "R": 150}
