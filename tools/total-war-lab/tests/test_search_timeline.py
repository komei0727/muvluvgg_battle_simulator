"""`inspect --timeline`: 詳細ログから、行動の流れを1スキル1行に縮める。"""

import io
import json

import pytest
from rich.console import Console

from total_war_lab.search_timeline import Turns, read_timeline
from total_war_lab.search_timeline_table import print_timeline

ROSTER = [
    {"battleUnitId": "ally:1", "unitDefinitionId": "UNIT_HERO", "side": "ALLY"},
    {"battleUnitId": "ally:2", "unitDefinitionId": "UNIT_AIDE", "side": "ALLY"},
    {"battleUnitId": "enemy:1", "unitDefinitionId": "UNIT_BOSS", "side": "ENEMY"},
    {"battleUnitId": "enemy:2", "unitDefinitionId": "UNIT_WALL", "side": "ENEMY"},
]


def event(kind, turn=1, source=None, use=None, targets=(), **details):
    found = {"type": kind, "turnNumber": turn, "targetUnitIds": list(targets), "details": details}
    if source is not None:
        found["sourceUnitId"] = source
    if use is not None:
        found["skillUseId"] = use
    return found


def skill(unit, name, use, turn=1):
    return event("SKILL_USE_STARTED", turn, unit, use, skillDefinitionId=name)


def passive(unit, name, use, turn=1):
    return event("PASSIVE_ACTIVATED", turn, unit, use, actorUnitId=unit, skillDefinitionId=name)


def hit(target, damage, left, use=None, turn=1, kind="DAMAGE_APPLIED", shield=0, **extra):
    return event(
        kind, turn, None, use, [target], targetUnitId=target, hitPointDamage=damage, hpAfter=left,
        typedShieldAbsorbed=shield, untypedShieldAbsorbed=0, subUnitAbsorbed=0,
        defeated=left == 0, **extra,
    )  # fmt: skip


def read(*events, turns=None, own="ALLY"):
    return read_timeline({"unitRoster": ROSTER, "events": list(events)}, own, turns or Turns())


def text_of(timeline, completed=3):
    out = io.StringIO()
    print_timeline(timeline, completed, Console(file=out, width=400))
    return [line.strip() for line in out.getvalue().splitlines()]


def test_hits_are_gathered_by_target_even_when_a_passive_cuts_in():
    [turn] = read(
        skill("ally:1", "SKL_HERO_AS1", "u1"),
        hit("enemy:1", 100, 900, "u1", shield=30),
        passive("enemy:1", "SKL_BOSS_PS1", "u2"),
        hit("ally:1", 40, 60, "u2"),
        hit("enemy:1", 900, 0, "u1"),
        hit("enemy:2", 5, 7, "u1"),
    )

    first, second = turn["entries"]
    assert (first["kind"], first["skillDefinitionId"]) == ("SKILL", "SKL_HERO_AS1")
    assert first["unit"] == {"side": "OWN", "unitDefinitionId": "UNIT_HERO"}
    boss, wall = first["results"]
    assert boss["unit"] == {"side": "OPPONENT", "unitDefinitionId": "UNIT_BOSS"}
    assert (boss["hits"], boss["damage"], boss["absorbed"]) == (2, 1000, 30)
    assert (boss["hpAfter"], boss["defeated"]) == (0, True)
    assert (wall["hits"], wall["damage"], wall["defeated"]) == (1, 5, False)
    assert (second["kind"], second["results"][0]["damage"]) == ("PASSIVE", 40)


def test_evasions_misses_survivals_heals_and_stuns_are_told():
    [turn] = read(
        skill("ally:1", "SKL_HERO_EX", "u1"),
        event("EVASION_ACTIVATED", 1, "ally:1", "u1", ["enemy:1"], targetUnitId="enemy:1"),
        event("LETHAL_DAMAGE_SURVIVED", 1, "ally:1", "u1", ["enemy:2"], battleUnitId="enemy:2"),
        hit("enemy:2", 99, 1, "u1"),
        event("EFFECT_APPLIED", 1, "ally:1", "u1", ["enemy:2"], targetUnitId="enemy:2",
              effectKind="APPLY_STATUS", statusKind="STUN"),
        event("EFFECT_APPLIED", 1, "ally:1", "u1", ["ally:1"], targetUnitId="ally:1",
              effectKind="APPLY_STAT_MOD"),
        event("HEAL_APPLIED", 1, "ally:1", "u1", ["ally:2"], targetUnitId="ally:2",
              appliedAmount=20, hpAfter=80),
        event("EFFECT_MISSED", 1, "ally:1", "u1", skillDefinitionId="SKL_HERO_EX"),
        event("SKILL_USE_INTERRUPTED", 1, "ally:1", "u1", reason="ACTOR_DEFEATED"),
    )  # fmt: skip

    [entry] = turn["entries"]
    boss, wall, aide = entry["results"]
    assert (boss["evaded"], boss["hits"]) == (1, 0)
    assert (wall["survived"], wall["statuses"], wall["hpAfter"]) == (True, ["STUN"], 1)
    assert (aide["healed"], aide["hpAfter"]) == (20, 80)
    assert (entry["missed"], entry["interrupted"]) == (1, "ACTOR_DEFEATED")
    [_, line] = [li for li in text_of([turn]) if li][-2:]
    assert line == (
        "自HERO EX → 相BOSS 回避、相WALL 99 残り1 致死耐え 気絶、自AIDE 回復20 残り80、暗闇で不発"
        "【途中で戦闘不能】"
    )


def test_a_skill_stopped_before_its_use_is_told_as_unused():
    stopped = {"actorUnitId": "ally:1", "skillDefinitionId": "SKL_HERO_AS1"}
    [turn] = read(
        passive("enemy:1", "SKL_BOSS_PS1", "u2"),
        hit("ally:1", 40, 0, "u2"),
        event("SKILL_USE_INTERRUPTED", 1, "ally:1", "u1", reason="ACTOR_DEFEATED", **stopped),
    )

    assert turn["entries"][-1] == {
        "kind": "NOT_USED",
        "unit": {"side": "OWN", "unitDefinitionId": "UNIT_HERO"},
        "skillDefinitionId": "SKL_HERO_AS1",
        "reason": "ACTOR_DEFEATED",
    }
    assert "自HERO AS1 使えず（戦闘不能）" in text_of([turn])


def test_a_unit_that_falls_without_damage_is_told_once():
    [turn] = read(
        passive("ally:1", "SKL_HERO_PS2", "u1"),
        event("UNIT_DEFEATED", 1, "ally:1", "u1", ["ally:1"], unitId="ally:1"),
        hit("ally:2", 9, 0, None, kind="CONTINUOUS_DAMAGE_APPLIED", continuousDamageKind="BURN"),
        event("UNIT_DEFEATED", 1, None, None, ["ally:2"], unitId="ally:2"),
    )

    cost, burn = turn["entries"]
    assert (cost["results"][0]["defeated"], cost["results"][0]["hits"]) == (True, 0)
    assert cost["results"][0]["hpAfter"] == 0
    assert burn["results"][0]["defeated"]
    assert "自HERO PS2 → 自HERO 撃破" in text_of([turn])


def test_the_order_of_each_cycle_shows_the_speeds():
    line_up = [
        {"battleUnitId": "enemy:1", "reservedActionKind": "EX", "actionSpeed": 1200.6},
        {"battleUnitId": "ally:1", "reservedActionKind": "AS", "actionSpeed": 1100},
    ]
    after = [{"battleUnitId": "ally:1", "actionSpeed": 1100}]
    [turn] = read(
        event("ACTION_QUEUE_CREATED", cycleNumber=2, reservations=line_up),
        event("ACTION_QUEUE_REORDERED", before=[], after=after),
        event("ACTION_WAITED", 1, "ally:1", actorUnitId="ally:1", waitReason="STUNNED"),
    )

    order, again, wait = turn["entries"]
    assert (order["kind"], order["cycle"], order["reordered"]) == ("ORDER", 2, False)
    assert [(u["unitDefinitionId"], u["actionKind"], u["speed"]) for u in order["units"]] == [
        ("UNIT_BOSS", "EX", 1200.6), ("UNIT_HERO", "AS", 1100),
    ]  # fmt: skip
    assert again["reordered"] and again["units"][0]["actionKind"] is None
    assert (wait["kind"], wait["reason"]) == ("WAIT", "STUNNED")
    text = text_of([turn])
    assert "行動順（2周目）: 相BOSS 1201（EX） > 自HERO 1100" in text
    assert "行動順の並べ替え: 自HERO 1100" in text
    assert "自HERO 待機（気絶）" in text


def test_formations_and_damage_outside_a_skill_are_told():
    timeline = read(
        event("FORMATION_DEFEATED", 1, side="ENEMY", formationNumber=1),
        event("FORMATION_DEPLOYED", 2, side="ENEMY", formationNumber=2),
        hit("ally:1", 12000, 34567, None, 2, "CONTINUOUS_DAMAGE_APPLIED",
            continuousDamageKind="BURN"),
        event("HEAL_APPLIED", 2, None, None, ["ally:1"], targetUnitId="ally:1",
              appliedAmount=5, hpAfter=34572),
    )  # fmt: skip

    assert [turn["turn"] for turn in timeline] == [1, 2]
    text = text_of(timeline)
    assert "相の編成1が全滅" in text and "相の編成2が出撃" in text
    assert "継続ダメージ（炎上） → 自HERO 1.2万 残り3.5万" in text
    assert "継続回復 → 自HERO 回復5 残り3.5万" in text


def test_every_healed_unit_is_told_with_what_is_left():
    def heal(unit, amount, left):
        return event("HEAL_APPLIED", 1, "ally:1", "u1", [unit], targetUnitId=unit,
                     appliedAmount=amount, hpAfter=left)  # fmt: skip

    [turn] = read(
        skill("ally:1", "SKL_HERO_AS1", "u1"),
        # 致死耐えに付いた回復のように、攻撃を受けた相手が同じスキルの中で回復することもある。
        hit("enemy:1", 50, 1, "u1"),
        heal("enemy:1", 7, 8),
        heal("ally:1", 10, 60),
        heal("ally:2", 12000, 34000),
        heal("ally:2", 1000, 35000),
    )

    assert (
        "自HERO AS1 → 相BOSS 50 回復7 残り8、自HERO 回復10 残り60、自AIDE 回復1.3万 残り3.5万"
        in text_of([turn])
    )


def test_a_longer_stun_on_a_stunned_unit_is_told():
    def longer(before, after):
        return event("STUN_DURATION_CHANGED", 1, "ally:1", "u1", ["enemy:1"],
                     battleUnitId="enemy:1", remainingBefore=before, remainingAfter=after,
                     reason="REGRANT_EXTENDED")  # fmt: skip

    [turn] = read(skill("ally:1", "SKL_HERO_AS1", "u1"), longer(1, 2), longer(2, 3))

    [found] = turn["entries"][0]["results"]
    assert found["stunExtended"] == {"before": 1, "after": 3}
    assert "自HERO AS1 → 相BOSS 気絶を延長（残り1→3回）" in text_of([turn])


def test_a_heal_of_a_full_unit_is_left_out():
    full = event("HEAL_APPLIED", 1, None, None, ["ally:1"], targetUnitId="ally:1",
                 appliedAmount=0, hpAfter=100)  # fmt: skip

    assert read(full) == []


def test_a_memory_is_told_only_when_it_does_something_to_a_unit():
    memory = {"memoryDefinitionId": "MEM_BOMB", "sourceSide": "ENEMY"}
    [turn] = read(
        event("MEMORY_TRIGGERED", 1, None, "m1", **memory),
        event("MEMORY_TRIGGERED", 1, None, "m2", **memory),
        hit("ally:1", 7, 93, "m2"),
    )

    [entry] = turn["entries"]
    assert (entry["kind"], entry["side"]) == ("MEMORY", "OPPONENT")
    assert entry["memoryDefinitionId"] == "MEM_BOMB"
    assert "相のメモリー MEM_BOMB → 自HERO 7 残り93" in text_of([turn])


def test_the_enemy_side_is_told_as_the_own_side():
    [turn] = read(skill("enemy:1", "SKL_BOSS_AS1", "u1"), own="ENEMY")

    assert turn["entries"][0]["unit"]["side"] == "OWN"


@pytest.mark.parametrize(
    ("text", "expected"), [("0", [0]), ("2", [2]), ("1-2", [1, 2]), ("2-9", [2, 3])]
)
def test_only_the_asked_turns_are_shown(text, expected):
    events = [skill("ally:1", "SKL_HERO_AS1", f"u{turn}", turn) for turn in range(4)]

    assert [turn["turn"] for turn in read(*events, turns=Turns.parse(text))] == expected


def test_the_timeline_is_plain_json():
    timeline = read(skill("ally:1", "SKL_HERO_AS1", "u1"), hit("enemy:1", 1, 2, "u1"))

    assert json.loads(json.dumps(timeline)) == timeline
