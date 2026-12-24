"""`search stat-plans`: 行動順・付与先の制約を満たすギア案の列挙。"""

import ctypes
import json
import math
from pathlib import Path

import httpx
import pytest
import respx
from typer.testing import CliRunner

from exercise_lab import search_stat_program
from exercise_lab.cli import app
from mlgg_lab_common.api.preview import (
    EVALUATION_ENVIRONMENT_PATH,
    EXERCISE_PREVIEW_PATH,
    FORMATION_STAT_PREVIEW_PATH,
)
from mlgg_lab_common.inputs.catalog import CATALOG_PATH

URL = "http://localhost:3000"
NAMES = {"UNIT_A": "アー", "UNIT_B": "ビー", "UNIT_C": "シー", "UNIT_OUT": "ソト"}
BASE_SPEED = {"UNIT_A": 1100.0, "UNIT_B": 1080.0, "UNIT_C": 1060.0, "UNIT_E": 300.0}
BASE_ATTACK = {"UNIT_A": 1000.0, "UNIT_B": 950.0, "UNIT_C": 900.0, "UNIT_E": 1.0}
POINTS = {
    "ACTION_SPEED": {("III", "A"): 6, ("III", "D"): 2, ("II", "D"): 1.5},
    "ATTACK": {("III", "S"): 3.33, ("III", "A"): 2.75, ("II", "D"): 0.75},
}
SPEED_A = {"stat": "ACTION_SPEED", "tier": "III", "grade": "A"}
SPEED_D = {"stat": "ACTION_SPEED", "tier": "III", "grade": "D"}
ATTACK_S = {"stat": "ATTACK", "tier": "III", "grade": "S"}
ATTACK_A = {"stat": "ATTACK", "tier": "III", "grade": "A"}
CRIT = {"stat": "CRITICAL_RATE", "tier": "III", "grade": "A"}
CRIT_DAMAGE = {"stat": "CRITICAL_DAMAGE_BONUS", "tier": "III", "grade": "A"}
AFFINITY = {"stat": "AFFINITY_BONUS", "tier": "III", "grade": "A"}


# -- 偽のエンジン ----------------------------------------------------------------


def start_stats(unit):
    """開始時の効果が乗る前の能力値。ギアの効果は同じ能力の中で足し算になる。"""
    uid = unit["unitDefinitionId"]
    points = {"ACTION_SPEED": 0.0, "ATTACK": 0.0}
    for gear in unit.get("enhancement", {}).get("gears", []):
        if gear["stat"] in points:
            points[gear["stat"]] += POINTS[gear["stat"]][gear["tier"], gear["grade"]]
    return {
        "attack": BASE_ATTACK[uid] * (1 + points["ATTACK"] / 100),
        "defense": 5,
        "actionSpeed": BASE_SPEED[uid] * (1 + points["ACTION_SPEED"] / 100),
        "criticalRate": 15,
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


@pytest.fixture
def api():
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
                    for mid in ("MEM_SLOW", "MEM_RATIO", "MEM_CAP")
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


def init(
    tmp_path: Path,
    gears: dict[str, list],
    *,
    memories: str = "",
    gear: str = "mode: ADJUSTABLE",
    player_data: bool = True,
    **sections,
) -> str:
    """UNIT_A・UNIT_B・UNIT_C の編成を起点に、`gears` を手持ちとして探索を作る。"""
    inputs = tmp_path / "inputs"
    inputs.mkdir(parents=True)
    (inputs / "team.yaml").write_text(
        f"""\
units:
  - {{ unitDefinitionId: UNIT_A, position: {{ column: 0, row: FRONT }} }}
  - {{ unitDefinitionId: UNIT_B, position: {{ column: 1, row: REAR }} }}
  - {{ unitDefinitionId: UNIT_C, position: {{ column: 2, row: REAR }} }}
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
starts: [team]
inputs: {{ formationsDir: inputs{player} }}
gear: {{ {gear} }}
{overrides}objective: {{ metric: MEAN_SCORE }}
trials: {{ screeningRuns: 2, finalists: 1, confirmationRuns: 2, confirmationSeed: holdout }}
execution: {{ candidateSeed: gen, battleSeed: pilot, budget: {{ maxSubmittedRuns: 40 }} }}
output: {{ searchesDir: searches }}
constraints: {json.dumps(sections)}
""",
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


def plans(directory, *flags, code=0):
    result = invoke(
        "search",
        "stat-plans",
        directory,
        "--parent",
        "team",
        "--format",
        "json",
        *flags,
        code=code,
    )
    return json.loads(result.stdout)


def order_of(plan):
    return "".join(row["unitDefinitionId"][-1] for row in plan["actionOrder"])


def added(plan):
    return {
        change["unitDefinitionId"]: sorted(
            f"{g['stat']} {g['tier']}-{g['grade']}" for g in change["added"]
        )
        for change in plan["gearChanges"]
    }


# -- 速度順 --------------------------------------------------------------------


def test_the_fewest_gear_changes_come_first_for_each_order(tmp_path, api):
    directory = init(
        tmp_path, {"UNIT_OUT": [SPEED_A, SPEED_A, SPEED_A]}, statOrder=[order("UNIT_B", "UNIT_A")]
    )

    result = plans(directory)

    # 起点は A 1100 → B 1080 → C 1060。B を1個で前に出すのが最少で、C の位置ごとに1件ずつ出る。
    assert [(order_of(p), p["gearEdits"]) for p in result["plans"]] == [("BAC", 1), ("CBA", 3)]
    first = result["plans"][0]
    assert added(first) == {"UNIT_B": ["ACTION_SPEED III-A"]}
    assert first["operations"] == [{"kind": "setGears", "index": 1, "gears": [SPEED_A]}]
    assert [row["flooredSpeed"] for row in first["actionOrder"]] == [1144, 1100, 1060]
    assert [(m["fromUnitDefinitionId"], m["toUnitDefinitionId"]) for m in first["gearMoves"]] == [
        ("UNIT_OUT", "UNIT_B")
    ]
    assert (result["parent"]["satisfied"], result["complete"], result["reasons"]) == (
        False,
        True,
        [],
    )


def test_ties_break_by_the_smaller_stat_change(tmp_path, api):
    directory = init(
        tmp_path, {"UNIT_OUT": [SPEED_A, SPEED_D]}, statOrder=[order("UNIT_B", "UNIT_A")]
    )

    # B は III-D（+2%）でも 1101 になり、A の 1100 を上回る。
    plan = plans(directory)["plans"][0]
    assert (order_of(plan), plan["gearEdits"]) == ("BAC", 1)
    assert added(plan) == {"UNIT_B": ["ACTION_SPEED III-D"]}


def test_a_start_that_satisfies_the_constraints_is_reported_without_an_empty_plan(tmp_path, api):
    directory = init(tmp_path, {}, statOrder=[order("UNIT_A", "UNIT_B")])

    result = plans(directory)

    assert result["parent"]["satisfied"] is True
    assert result["plans"] == []
    assert (
        "すでに制約を満たす" in invoke("search", "stat-plans", directory, "--parent", "team").output
    )


def test_other_orders_are_still_listed_when_the_start_satisfies(tmp_path, api):
    directory = init(tmp_path, {"UNIT_OUT": [SPEED_A]}, statOrder=[order("UNIT_A", "UNIT_B")])

    result = plans(directory)

    # 起点と同じ ABC の案は、操作があっても出さない。
    assert [order_of(p) for p in result["plans"]] == ["CAB"]


def test_gears_already_worn_can_be_moved_or_taken_off(tmp_path, api):
    # A 1166 → B 1080。A のギアを外しても 1100 で足りず、B へ移すと 1144。
    directory = init(tmp_path, {"UNIT_A": [SPEED_A]}, statOrder=[order("UNIT_B", "UNIT_A")])

    [plan] = plans(directory)["plans"]

    assert plan["gearEdits"] == 2
    assert {c["unitDefinitionId"]: (c["removed"], c["added"]) for c in plan["gearChanges"]} == {
        "UNIT_A": ([SPEED_A], []),
        "UNIT_B": ([], [SPEED_A]),
    }


def test_units_that_may_not_be_adjusted_keep_their_gears(tmp_path, api):
    directory = init(
        tmp_path,
        {"UNIT_A": [SPEED_A], "UNIT_OUT": [SPEED_A, SPEED_A]},
        gear="mode: ADJUSTABLE, adjustableUnitIds: [UNIT_B]",
        statOrder=[order("UNIT_B", "UNIT_A")],
    )

    [plan] = plans(directory)["plans"]

    assert added(plan) == {"UNIT_B": ["ACTION_SPEED III-A"] * 2}


def test_the_gear_policy_limits_what_may_be_added(tmp_path, api):
    directory = init(
        tmp_path,
        {"UNIT_OUT": [SPEED_A, SPEED_D], "UNIT_B": [CRIT]},
        gear="mode: ADJUSTABLE, appliesTo: CHANGED, allowedStats: [ACTION_SPEED], "
        "allowedGrades: [A]",
        statOrder=[order("UNIT_B", "UNIT_A")],
    )

    [plan] = plans(directory)["plans"]

    assert added(plan) == {"UNIT_B": ["ACTION_SPEED III-A"]}
    assert plan["operations"][0]["gears"] == [CRIT, SPEED_A]


def test_without_player_data_any_allowed_gear_can_be_used(tmp_path, api):
    directory = init(tmp_path, {}, player_data=False, statOrder=[order("UNIT_B", "UNIT_A")])

    assert added(plans(directory)["plans"][0]) == {"UNIT_B": ["ACTION_SPEED III-D"]}


@pytest.mark.parametrize("below", [5e-5, 1e-6, 1e-8])
@pytest.mark.parametrize("moved", ["UNIT_B", "UNIT_C"])
def test_a_speed_just_below_a_whole_number_is_floored(tmp_path, api, monkeypatch, below, moved):
    """ギアを付けた味方の速度が整数の直前でも、切り捨て後の値で順を作れる。"""
    speed = {"UNIT_A": 1100.0, "UNIT_B": 1000.0, "UNIT_C": 900.0, "UNIT_E": 300.0}
    # B は 1101.99… → 1101 で A の上、C は 1099.99… → 1099 で A の下に来る。
    speed[moved] = ((1102 if moved == "UNIT_B" else 1100) - below) / 1.06
    monkeypatch.setitem(globals(), "BASE_SPEED", speed)
    run = ("UNIT_B", "UNIT_A") if moved == "UNIT_B" else ("UNIT_A", "UNIT_C", "UNIT_B")
    if moved == "UNIT_C":
        speed["UNIT_B"] = 1050.0
    directory = init(tmp_path, {"UNIT_OUT": [SPEED_A]}, statOrder=[order(*run)])

    [plan] = plans(directory)["plans"]

    assert added(plan) == {moved: ["ACTION_SPEED III-A"]}


def test_a_speed_just_below_a_whole_number_does_not_round_up(tmp_path, api, monkeypatch):
    speed = {"UNIT_A": 1101.0, "UNIT_B": (1102 - 1e-7) / 1.06, "UNIT_C": 900.0, "UNIT_E": 300.0}
    monkeypatch.setitem(globals(), "BASE_SPEED", speed)
    directory = init(tmp_path, {"UNIT_OUT": [SPEED_A]}, statOrder=[order("UNIT_B", "UNIT_A")])

    # 切り捨てると B も 1101 で、A と順が決まらない。
    result = plans(directory, code=1)
    assert (result["complete"], result["reasons"][0]["shortage"]) == (True, pytest.approx(1))


# -- 付与先 --------------------------------------------------------------------


@pytest.mark.parametrize(("gap", "code"), [(1e-4, 0), (0.0, 1)])
def test_a_tiny_lead_is_enough_but_a_tie_is_not(tmp_path, api, monkeypatch, gap, code):
    attack = BASE_ATTACK | {"UNIT_B": (1000.0 + gap) / 1.0333}
    monkeypatch.setitem(globals(), "BASE_ATTACK", attack)
    directory = init(tmp_path, {"UNIT_OUT": [ATTACK_S]}, targeting=[aim("UNIT_B")])

    result = plans(directory, code=code)

    assert (len(result["plans"]), result["complete"]) == (1 - code, True)


def test_a_tie_won_by_the_candidate_order_is_a_plan(tmp_path, api, monkeypatch):
    """同じ値なら候補の順で先の A が選ばれるので、並ぶだけで足りる。"""
    attack = BASE_ATTACK | {"UNIT_A": 1000.0 / 1.0333, "UNIT_B": 1000.0}
    monkeypatch.setitem(globals(), "BASE_ATTACK", attack)
    directory = init(tmp_path, {"UNIT_OUT": [ATTACK_S]}, targeting=[aim("UNIT_A")])

    [plan] = plans(directory)["plans"]

    assert added(plan) == {"UNIT_A": ["ATTACK III-S"]}


@pytest.fixture
def near_equal_gears(monkeypatch):
    """III-A の攻撃力が III-S にごく近い。A に付けると S は B と同じ値、A は 5e-7 だけ下になる。"""
    points = POINTS["ATTACK"] | {("III", "A"): 3.33 - 5e-10 * 103.33}
    monkeypatch.setitem(POINTS, "ATTACK", points)
    attack = BASE_ATTACK | {"UNIT_A": 1000.0 / 1.0333, "UNIT_B": 1000.0}
    monkeypatch.setitem(globals(), "BASE_ATTACK", attack)


def test_a_close_loss_does_not_decide_who_wins_a_tie(near_equal_gears, tmp_path, api):
    """起点では B がわずかに高いから選ばれている。同じ値なら、候補の順で先の A が選ばれる。"""
    worn = [CRIT] * 3 + [CRIT_DAMAGE] * 3 + [AFFINITY] * 2 + [ATTACK_A]
    directory = init(tmp_path, {"UNIT_A": worn, "UNIT_OUT": [ATTACK_S]}, targeting=[aim("UNIT_A")])

    [plan] = plans(directory)["plans"]

    assert added(plan) == {"UNIT_A": ["ATTACK III-S"]}


def test_a_close_win_is_a_plan_even_when_a_tie_is_lost(near_equal_gears, tmp_path, api):
    """起点は同じ値で、候補の順で先の A が選ばれている。A を 5e-7 下げるだけで B が選ばれる。"""
    worn = [CRIT] * 3 + [CRIT_DAMAGE] * 3 + [AFFINITY] * 2 + [ATTACK_S]
    directory = init(tmp_path, {"UNIT_A": worn, "UNIT_OUT": [ATTACK_A]}, targeting=[aim("UNIT_B")])

    changes = [plan["statChangePercent"] for plan in plans(directory)["plans"]]

    assert changes == [pytest.approx(0, abs=1e-6)]


def test_solver_messages_stay_out_of_the_json_output(tmp_path, api, monkeypatch, capfd):
    """ソルバーは Python を通さず、標準出力へ直接書くことがある。"""
    solve, libc = search_stat_program.milp, ctypes.CDLL(None)

    def noisy(*args, **kwargs):
        libc.printf(b"solver message\n")
        return solve(*args, **kwargs)

    monkeypatch.setattr(search_stat_program, "milp", noisy)
    plans(init(tmp_path, {"UNIT_OUT": [ATTACK_S] * 2}, targeting=[aim("UNIT_B")]))

    libc.fflush(None)
    captured = capfd.readouterr()
    assert "solver message" not in captured.out
    assert "solver message" in captured.err


@pytest.mark.parametrize("stock", [[ATTACK_S], [ATTACK_S, ATTACK_A]])
def test_a_loss_by_a_rounding_error_only_rules_out_those_gears(tmp_path, api, monkeypatch, stock):
    """計算の誤差だけ B に届かない組み合わせを、調べ切れなかったことにはしない。"""
    attack = BASE_ATTACK | {"UNIT_A": 1000.0 / 1.0333, "UNIT_B": math.nextafter(1000.0, 1001.0)}
    monkeypatch.setitem(globals(), "BASE_ATTACK", attack)
    directory = init(tmp_path, {"UNIT_OUT": stock}, targeting=[aim("UNIT_A")])

    result = plans(directory, code=0 if len(stock) == 2 else 1)

    assert result["complete"] is True
    assert [plan["gearEdits"] for plan in result["plans"]] == [2] * (len(stock) - 1)


def test_the_target_of_a_buff_is_moved_with_attack_gears(tmp_path, api):
    directory = init(
        tmp_path,
        {"UNIT_OUT": [ATTACK_S, ATTACK_S, ATTACK_A]},
        targeting=[aim("UNIT_B")],
    )

    result = plans(directory)

    # B 950 → A 1000 を上回るには +5.27% 以上。2個（3.33 + 2.75 = 6.08%）で足りる。
    [plan] = result["plans"]
    assert result["stats"] == ["ATTACK"]
    assert added(plan) == {"UNIT_B": ["ATTACK III-A", "ATTACK III-S"]}
    assert [(t["constraintId"], t["selected"]) for t in plan["targets"]] == [("aim", [["UNIT_B"]])]
    # 攻撃力だけを動かすので、行動順は変わらない。
    assert order_of(plan) == "ABC"


def test_a_ratio_buff_at_the_opening_is_taken_into_account(tmp_path, api):
    """B の攻撃力には+30%が乗るので、A を選ばせるには B の 1235 を超える必要がある。"""
    directory = init(
        tmp_path,
        {"UNIT_B": [ATTACK_S, ATTACK_S, ATTACK_S], "UNIT_C": [ATTACK_A]},
        memories="MEM_RATIO",
        targeting=[aim("UNIT_B", margin=250)],
    )

    result = plans(directory)

    # B は 950 × 1.0999 × 1.3 = 1358.4、余裕は 358.4。すでに満たす。
    assert result["parent"]["satisfied"] is True
    assert result["parent"]["constraints"][0]["margin"] == pytest.approx(358.3765)


def test_a_ratio_buff_changes_how_many_gears_are_needed(tmp_path, api):
    directory = init(
        tmp_path,
        {"UNIT_OUT": [ATTACK_S, ATTACK_S, ATTACK_S]},
        memories="MEM_RATIO",
        # B は 1235。余裕 315 には 1315 = +6.48% が要り、倍率を見込めば2個（+6.66%）で足りる。
        targeting=[aim("UNIT_B", margin=315)],
    )

    [plan] = plans(directory)["plans"]

    assert plan["gearEdits"] == 2
    assert plan["constraints"][0]["status"] == "SATISFIED"


def test_order_and_target_are_met_together_within_the_slots(tmp_path, api):
    worn = [CRIT, CRIT, CRIT, CRIT_DAMAGE, CRIT_DAMAGE, CRIT_DAMAGE]
    directory = init(
        tmp_path,
        {"UNIT_B": worn, "UNIT_OUT": [SPEED_A, ATTACK_S, ATTACK_S, ATTACK_A]},
        statOrder=[order("UNIT_B", "UNIT_A")],
        targeting=[aim("UNIT_B")],
    )

    result = plans(directory)

    assert sorted(result["stats"]) == ["ACTION_SPEED", "ATTACK"]
    [plan] = result["plans"]
    assert added(plan) == {"UNIT_B": ["ACTION_SPEED III-A", "ATTACK III-A", "ATTACK III-S"]}
    assert {c["status"] for c in plan["constraints"]} == {"SATISFIED"}
    # 9枠を使い切るので、ほかの能力のギアは1個も外さない。
    assert plan["droppedGears"] == []


def test_stat_narrows_the_gears_that_move(tmp_path, api):
    directory = init(
        tmp_path,
        {"UNIT_OUT": [SPEED_A, ATTACK_S, ATTACK_S]},
        statOrder=[order("UNIT_B", "UNIT_A")],
        targeting=[aim("UNIT_B")],
    )

    result = plans(directory, "--stat", "ACTION_SPEED", code=1)

    assert result["stats"] == ["ACTION_SPEED"]
    [reason] = result["reasons"]
    assert reason["constraintIds"] == ["aim"]
    assert (
        "--stat"
        in invoke(
            "search", "stat-plans", directory, "--parent", "team", "--stat", "DEFENSE", code=1
        ).output
    )


def test_an_optional_target_does_not_limit_the_plans(tmp_path, api):
    directory = init(
        tmp_path,
        {"UNIT_OUT": [SPEED_A]},
        statOrder=[order("UNIT_B", "UNIT_A")],
        targeting=[aim("UNIT_C", required=False)],
    )

    result = plans(directory)

    assert result["stats"] == ["ACTION_SPEED"]
    [plan] = result["plans"]
    assert {c["id"]: c["status"] for c in plan["constraints"]} == {
        "order": "SATISFIED",
        "aim": "VIOLATED",
    }


# -- 枠と `--removable` ----------------------------------------------------------


FULL = [CRIT, CRIT, CRIT, CRIT_DAMAGE, CRIT_DAMAGE, CRIT_DAMAGE, AFFINITY, AFFINITY, AFFINITY]


def test_other_gears_are_given_up_only_when_named_and_in_the_written_order(tmp_path, api):
    directory = init(
        tmp_path,
        {"UNIT_B": FULL, "UNIT_OUT": [SPEED_A]},
        statOrder=[order("UNIT_B", "UNIT_A")],
    )

    blocked = plans(directory, code=1)
    assert blocked["plans"] == []
    assert blocked["reasons"][0]["constraintIds"] == ["order"]

    [plan] = plans(
        directory, "--removable", "UNIT_B=CRITICAL_DAMAGE_BONUS:III-A,CRITICAL_RATE:III-A"
    )["plans"]
    assert plan["droppedGears"] == [{"unitDefinitionId": "UNIT_B", "gear": CRIT_DAMAGE}]
    # 外して付けるのは1個の入れ替えと数える。
    assert plan["gearEdits"] == 1
    assert len(plan["operations"][0]["gears"]) == 9


@pytest.mark.parametrize(
    ("value", "reason"),
    [
        ("UNIT_B", "UNIT=STAT:III-A"),
        ("UNIT_Q=CRITICAL_RATE:III-A", "UNIT_Q"),
        ("UNIT_B=CRITICAL_RATE:III-S", "付けていない"),
        ("UNIT_B=ACTION_SPEED:III-A", "動かす能力"),
        ("UNIT_C=CRITICAL_RATE:III-A", "調整してよい"),
    ],
)
def test_a_wrong_removable_is_an_input_error(tmp_path, api, value, reason):
    directory = init(
        tmp_path,
        {"UNIT_B": [CRIT, SPEED_A], "UNIT_C": [CRIT]},
        gear="mode: ADJUSTABLE, adjustableUnitIds: [UNIT_A, UNIT_B]",
        statOrder=[order("UNIT_B", "UNIT_A")],
    )

    output = invoke(
        "search", "stat-plans", directory, "--parent", "team", "--removable", value, code=1
    ).output
    assert reason in output


# -- 開始時のバフの相手が変わる場合 ------------------------------------------------


def test_a_plan_may_change_who_the_opening_buff_lands_on(tmp_path, api):
    """最も遅い味方に+150。起点では C が 1210 になり、C → A → B の順。"""
    directory = init(
        tmp_path,
        {"UNIT_OUT": [SPEED_A]},
        memories="MEM_SLOW",
        statOrder=[order("UNIT_B", "UNIT_C")],
    )

    result = plans(directory)

    # C に1個付けると C 1123 で B 1080 が最も遅くなり、+150 は B に移って 1230 → 1123 → 1100。
    first = result["plans"][0]
    assert (first["gearEdits"], order_of(first)) == (1, "BCA")
    assert added(first) == {"UNIT_C": ["ACTION_SPEED III-A"]}
    assert result["complete"] is True


def test_the_smallest_stat_change_wins_across_buff_targets(tmp_path, api, monkeypatch):
    """同じ行動順を、+150の相手が違う2通りの3個の変更で作れるとき、変化の小さい方を出す。"""
    speed = {"UNIT_A": 1113.0, "UNIT_B": 1046.0, "UNIT_C": 1085.0, "UNIT_E": 300.0}
    monkeypatch.setitem(globals(), "BASE_SPEED", speed)
    speed_2d = {"stat": "ACTION_SPEED", "tier": "II", "grade": "D"}
    directory = init(
        tmp_path,
        {"UNIT_B": [speed_2d], "UNIT_C": [SPEED_D], "UNIT_OUT": [SPEED_A, SPEED_D, SPEED_D]},
        memories="MEM_SLOW",
        statOrder=[{**order("UNIT_B", "UNIT_C"), "wrap": True}],
    )

    [plan] = [p for p in plans(directory)["plans"] if order_of(p) == "ABC"]

    # +150 を A に向ける案は 7.87%、B に残して A を速くする案は 9.48%。
    assert plan["gearEdits"] == 3
    assert plan["statChangePercent"] == pytest.approx(7.8745, abs=1e-3)
    assert sorted(added(plan)) == ["UNIT_B", "UNIT_C"]


def test_the_buff_target_itself_can_be_the_constraint(tmp_path, api):
    directory = init(
        tmp_path,
        {"UNIT_OUT": [SPEED_D, SPEED_D]},
        memories="MEM_SLOW",
        targeting=[{"id": "slow", "owner": "MEM_SLOW", "to": ["UNIT_B"]}],
    )

    result = plans(directory)

    assert result["stats"] == ["ACTION_SPEED"]
    assert result["plans"][0]["gearEdits"] == 1
    assert all(p["targets"][0]["selected"] == [["UNIT_B"]] for p in result["plans"])


# -- 満たせない理由 --------------------------------------------------------------


def test_the_shortage_is_reported_when_one_constraint_cannot_be_met(tmp_path, api):
    directory = init(tmp_path, {"UNIT_OUT": [ATTACK_S]}, targeting=[aim("UNIT_B")])

    result = plans(directory, code=1)

    assert (result["plans"], result["complete"]) == ([], True)
    [reason] = result["reasons"]
    # B は 950 × 1.0333 = 981.635 まで。A の 1000 に 18.365 足りない。
    assert (reason["kind"], reason["constraintIds"]) == ("CONSTRAINT_UNREACHABLE", ["aim"])
    assert reason["shortage"] == pytest.approx(18.365, abs=0.05)
    assert "ビー の攻撃力" in reason["message"] and "18.4" in reason["message"]


def test_constraints_that_conflict_are_named_together(tmp_path, api):
    directory = init(
        tmp_path,
        {"UNIT_OUT": [SPEED_A]},
        statOrder=[
            order("UNIT_B", "UNIT_A", cid="b-a"),
            {"id": "c-b", "stat": "ACTION_SPEED", "highest": "UNIT_C", "among": ["UNIT_B"]},
        ],
        targeting=[aim("UNIT_A", cid="fine")],
    )

    result = plans(directory, code=1)

    # 速度ギア1個では、B と C のどちらか片方しか前に出せない。
    [reason] = result["reasons"]
    assert (reason["kind"], reason["constraintIds"]) == ("CONSTRAINTS_CONFLICT", ["b-a", "c-b"])


def test_the_edit_limit_is_named_as_the_reason(tmp_path, api):
    directory = init(
        tmp_path,
        {"UNIT_OUT": [ATTACK_S, ATTACK_S]},
        targeting=[aim("UNIT_B")],
    )

    assert plans(directory, "--max-edits", 2)["plans"][0]["gearEdits"] == 2
    result = plans(directory, "--max-edits", 1, code=1)
    [reason] = result["reasons"]
    assert reason["kind"] == "MAX_EDITS"
    assert "2個" in reason["message"]


def test_a_selector_gears_cannot_move_is_named_as_the_reason(tmp_path, api):
    directory = init(
        tmp_path,
        {"UNIT_OUT": [SPEED_A]},
        targeting=[aim("UNIT_B", binding="TGT_WEAK")],
    )

    [reason] = plans(directory, code=1)["reasons"]

    assert reason["constraintIds"] == ["aim"]
    assert "LOWEST_HP_RATIO" in reason["message"]


def test_running_out_of_time_is_reported(tmp_path, api):
    directory = init(tmp_path, {"UNIT_OUT": [SPEED_A] * 3}, statOrder=[order("UNIT_B", "UNIT_A")])

    result = plans(directory, "--time-limit", 0, code=1)

    assert result["complete"] is False
    assert result["incompleteReasons"][0]["kind"] == "TIME_LIMIT"
    # 調べ切れていないので、満たせないとは言わない。
    assert result["reasons"] == []


@pytest.mark.parametrize("stock", [2, 3])
def test_a_wrong_estimate_is_never_reported_as_impossible(tmp_path, api, stock):
    """見積もりがプレビューと合わずに案を捨てたら、解が無い証拠にはならない。"""
    directory = init(
        tmp_path,
        {"UNIT_OUT": [ATTACK_S] * stock},
        memories="MEM_CAP",
        targeting=[aim("UNIT_B")],
    )

    result = plans(directory, code=1)

    # 見積もりでは2個で 1013 になるが、実際は 990 止まり。測り直した値では在庫が足りない。
    assert (result["plans"], result["complete"], result["reasons"]) == ([], False, [])
    [reason] = result["incompleteReasons"]
    assert reason["kind"] == "ESTIMATE_MISMATCH"
    assert "ビー" in reason["message"]


def test_an_order_lost_to_a_wrong_estimate_is_not_dropped_silently(tmp_path, api):
    """B を先頭にする見込みの案が、頭打ちで起点と同じ順のままだったとき。"""
    lowest = {"id": "low", "stat": "ACTION_SPEED", "lowest": "UNIT_C", "margin": 0}
    directory = init(tmp_path, {"UNIT_OUT": [SPEED_A]}, memories="MEM_CAP", statOrder=[lowest])

    result = json.loads(
        CliRunner()
        .invoke(app, ["search", "stat-plans", directory, "--parent", "team", "--format", "json"])
        .stdout
    )

    assert (result["parent"]["satisfied"], result["plans"]) == (True, [])
    assert [reason["kind"] for reason in result["incompleteReasons"]] == ["ESTIMATE_MISMATCH"]


def test_a_broken_formation_constraint_cannot_be_fixed_with_gears(tmp_path, api):
    directory = init(
        tmp_path,
        {"UNIT_OUT": [SPEED_A]},
        statOrder=[order("UNIT_B", "UNIT_A")],
        placement=[{"id": "a-rear", "unit": "UNIT_A", "row": "REAR"}],
    )

    [reason] = plans(directory, code=1)["reasons"]

    assert reason["kind"] == "NOT_FIXABLE_WITH_GEARS"
    assert "a-rear" in reason["message"]


# -- 入力の誤り ----------------------------------------------------------------


def test_a_search_without_required_stat_constraints_is_an_input_error(tmp_path, api):
    directory = init(tmp_path, {}, targeting=[aim("UNIT_B", required=False)])

    assert (
        "statOrder" in invoke("search", "stat-plans", directory, "--parent", "team", code=1).output
    )


def test_a_search_with_fixed_gears_is_an_input_error(tmp_path, api):
    directory = init(tmp_path, {}, gear="mode: FIXED", statOrder=[order("UNIT_B", "UNIT_A")])

    assert (
        "ADJUSTABLE" in invoke("search", "stat-plans", directory, "--parent", "team", code=1).output
    )


# -- 出力 ----------------------------------------------------------------------


def test_the_proposals_file_goes_straight_into_propose(tmp_path, api):
    directory = init(tmp_path, {"UNIT_OUT": [SPEED_A] * 3}, statOrder=[order("UNIT_B", "UNIT_A")])
    # 使われているラベルは飛ばす。
    invoke("search", "label", directory, "team", "speed-1")
    out = tmp_path / "work" / "proposals.json"

    result = plans(directory, "--label-prefix", "speed", "--proposals-out", out)

    assert [p["label"] for p in result["plans"]] == ["speed-2", "speed-3"]
    proposals = json.loads(out.read_text(encoding="utf-8"))
    assert [p["parent"] for p in proposals] == ["team", "team"]
    registered = json.loads(invoke("search", "propose", directory, out).stdout)["proposals"]
    assert [row["status"] for row in registered] == ["REGISTERED", "REGISTERED"]
    assert [row["candidateId"] for row in registered] == [p["candidateId"] for p in result["plans"]]
    # 登録した後にもう一度作っても、同じ候補には同じラベルを使う。
    again = plans(directory, "--label-prefix", "speed")
    assert [p["label"] for p in again["plans"]] == ["speed-2", "speed-3"]


def test_an_unusable_label_prefix_is_an_input_error(tmp_path, api):
    directory = init(tmp_path, {}, statOrder=[order("UNIT_B", "UNIT_A")])

    invoke("search", "stat-plans", directory, "--parent", "team", "--label-prefix", "c-x", code=1)


def test_the_limit_keeps_the_best_plans(tmp_path, api):
    directory = init(tmp_path, {"UNIT_OUT": [SPEED_A] * 3}, statOrder=[order("UNIT_B", "UNIT_A")])

    result = plans(directory, "--limit", 1)

    assert [order_of(p) for p in result["plans"]] == ["BAC"]
    assert result["limitReached"] is True


def test_the_table_shows_order_target_margin_and_gears(tmp_path, api):
    directory = init(
        tmp_path,
        {"UNIT_B": [CRIT], "UNIT_OUT": [SPEED_A, ATTACK_S, ATTACK_S]},
        statOrder=[order("UNIT_B", "UNIT_A")],
        targeting=[aim("UNIT_B")],
    )

    output = invoke("search", "stat-plans", directory, "--parent", "team").output

    for text in ("plan-1", "ビー 1144", "→ アー 1100", "aim: ビー", "+ACTION_SPEED III A"):
        assert text in output
