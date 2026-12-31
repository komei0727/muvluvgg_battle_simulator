"""見えた能力値から、同じ能力値になる育成を作る。"""

import pytest
from total_war_records import REAR, lineup, record, seen, write_records
from total_war_stats import GEAR_CATALOG, PreviewServer, gear, shown, stats_of, total

from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.search.training import TrainingOverride
from total_war_lab.opponent_training import Assumptions, estimate_training
from total_war_lab.records import load_records

E = {
    "level": 260,
    "gears": [gear("ATTACK"), gear("ATTACK", "III", "A"), gear("ACTION_SPEED"),
              gear("ACTION_SPEED", "III", "B"), gear("CRITICAL_RATE", "II", "A"),
              gear("CRITICAL_DAMAGE_BONUS")],
}  # fmt: skip
F = {"level": 260, "gears": [gear("MAXIMUM_HP")] * 3 + [gear("ACTION_SPEED", "II", "A")]}
UNIT_E, UNIT_F = seen("UNIT_E"), seen("UNIT_F", REAR)
LOOKS = {"memories": ["MEM_Y"], "academy": 130}


def with_stats(unit, training, only=None, **context):
    stats = shown(unit, training, **(LOOKS | context))
    return unit | {"stats": {k: v for k, v in stats.items() if only is None or k in only}}


def match_with(*formations, **changes):
    body = record(**changes)
    body["sides"][1]["formations"] = list(formations)
    return body


BOTH = match_with(
    lineup(with_stats(UNIT_E, E), with_stats(UNIT_F, F), memories=["MEM_Y"]), lineup(UNIT_E)
)


def estimate(tmp_path, unit_ids=("UNIT_E", "UNIT_F"), *, assumptions=None, level=None,
             overrides=None, server=None, **records):  # fmt: skip
    directory = write_records(tmp_path / "records", **(records or {"r1": BOTH}))
    return estimate_training(
        load_records(directory),
        "rival",
        list(unit_ids),
        GEAR_CATALOG,
        server or PreviewServer(),
        assumptions=assumptions or Assumptions(),
        level=level,
        overrides=overrides or {},
    )


def replayed(found, unit, *, memories=("MEM_Y",)):
    training = found.units[unit["unitDefinitionId"]].training
    request = training.model_dump(mode="json", by_alias=True, exclude_none=True)
    return stats_of(unit | {"enhancement": request}, memories=memories)


def test_the_training_gives_the_stats_that_were_seen(tmp_path):
    # 学園レベル130・HPと攻撃力のギアは記録に無い。
    found = estimate(tmp_path)

    for unit, truth in ((UNIT_E, E), (UNIT_F, F)):
        expected = shown(unit, truth, **LOOKS)
        for name, value in replayed(found, unit).items():
            assert value == pytest.approx(expected[name], abs=1), (unit, name)
        gears = [g.model_dump() for g in found.units[unit["unitDefinitionId"]].training.gears]
        for stat in ("ACTION_SPEED", "CRITICAL_RATE"):
            assert total(gears, stat) == total(truth["gears"], stat)
    assert found.units["UNIT_E"].source == "r1 の編成1"
    assert found.all_warnings() == []


def test_the_api_is_asked_twice_to_measure_and_once_to_confirm(tmp_path):
    server = PreviewServer()
    estimate(tmp_path, server=server)
    assert len(server.requests) == 3


def test_a_later_appearance_in_the_same_match_is_not_used(tmp_path):
    # 2回目の登場は基礎値が下がった値になる。
    faint = {"attack": 400, "actionSpeed": 5}
    body = match_with(
        lineup(with_stats(UNIT_E, E), memories=["MEM_Y"]), lineup(UNIT_E | {"stats": faint})
    )
    found = estimate(tmp_path, ["UNIT_E"], r1=body)
    assert replayed(found, UNIT_E)["attack"] == pytest.approx(
        shown(UNIT_E, E, **LOOKS)["attack"], abs=1
    )


def test_the_newest_match_with_stats_is_used(tmp_path):
    stronger = E | {"gears": [gear("ACTION_SPEED")] * 3}
    new = match_with(
        lineup(with_stats(UNIT_E, stronger), memories=["MEM_Y"]), date="2027-01-06", round=2
    )
    newest = match_with(lineup(UNIT_E), date="2027-01-07", round=3)

    found = estimate(tmp_path, ["UNIT_E"], r1=BOTH, r2=new, r3=newest)

    assert found.units["UNIT_E"].source == "r2 の編成1"
    assert total([g.model_dump() for g in found.units["UNIT_E"].training.gears],
                 "ACTION_SPEED") == 21  # fmt: skip


def test_an_unseen_unit_gets_the_middle_of_the_seen_ones_and_says_so(tmp_path):
    third = {"level": 260, "gears": [gear("ACTION_SPEED", "III", "A")]}
    seen_c = with_stats(seen("UNIT_C", {"column": 1, "row": "FRONT"}), third)
    body = match_with(
        lineup(with_stats(UNIT_E, E), with_stats(UNIT_F, F), seen_c, memories=["MEM_Y"])
    )

    found = estimate(tmp_path, ["UNIT_E", "UNIT_F", "UNIT_C", "UNIT_B"], r1=body)

    fixed = {u: found.units[u].training.module.attack.fixed for u in found.units}
    assert fixed["UNIT_B"] == sorted(fixed[u] for u in ("UNIT_E", "UNIT_F", "UNIT_C"))[1]
    # 速度ギアの合計は 11.5・3・6。
    assert [g.grade for g in found.units["UNIT_B"].training.gears] == ["A"]
    assert found.units["UNIT_B"].training.level == 260
    assert found.units["UNIT_B"].source is None
    assert any("UNIT_B" in w and "中央値" in w for w in found.all_warnings())


def test_a_stat_that_was_not_read_is_filled_and_named(tmp_path):
    partly = with_stats(UNIT_E, E, only=("actionSpeed",))
    body = match_with(lineup(partly, with_stats(UNIT_F, F), memories=["MEM_Y"]))

    found = estimate(tmp_path, r1=body)

    e, f = found.units["UNIT_E"].training, found.units["UNIT_F"].training
    assert total([g.model_dump() for g in e.gears], "ACTION_SPEED") == 11.5
    assert e.module.hp.fixed == f.module.hp.fixed
    [warning] = found.all_warnings()
    assert all(word in warning for word in ("UNIT_E", "HP", "攻撃力", "防御力", "会心率"))
    assert "行動速度" not in warning


def test_without_any_stats_only_the_level_and_the_assumed_gears_are_used(tmp_path):
    found = estimate(
        tmp_path,
        r1=record(),
        assumptions=Assumptions.model_validate(
            {"gears": [gear("ACTION_SPEED")], "academyLevels": {"unitTypes": {"PHYSICAL": 100}}}
        ),
    )
    training = found.units["UNIT_E"].training
    assert (training.level, training.module) == (260, None)
    assert [g.stat for g in training.gears] == ["ACTION_SPEED"]
    assert found.academy_levels.unit_types == {"PHYSICAL": 100}
    assert any("能力値の記録が無い" in warning for warning in found.all_warnings())


def test_the_assumed_academy_levels_do_not_change_the_seen_stats(tmp_path):
    levels = {"unitTypes": {"PHYSICAL": 90}}
    found = estimate(tmp_path, assumptions=Assumptions.model_validate({"academyLevels": levels}))
    request = found.units["UNIT_E"].training.model_dump(
        mode="json", by_alias=True, exclude_none=True
    )
    again = stats_of(UNIT_E | {"enhancement": request}, memories=["MEM_Y"], academy=90)
    assert again["attack"] == pytest.approx(shown(UNIT_E, E, **LOOKS)["attack"], abs=1)


def test_gears_that_cannot_be_seen_are_assumed_only_when_asked(tmp_path):
    hidden = [gear("CRITICAL_DAMAGE_BONUS")] * 3 + [gear("AFFINITY_BONUS")]
    found = estimate(tmp_path, assumptions=Assumptions.model_validate({"hiddenGears": hidden}))
    stats = [g.stat for g in found.units["UNIT_E"].training.gears]
    assert (stats.count("CRITICAL_DAMAGE_BONUS"), stats.count("AFFINITY_BONUS")) == (3, 1)

    with pytest.raises(ValueError, match="hiddenGears"):
        Assumptions.model_validate({"hiddenGears": [gear("ATTACK")]})
    with pytest.raises(ValueError, match="3"):
        Assumptions.model_validate({"hiddenGears": [gear("AFFINITY_BONUS")] * 4})


def test_hidden_gears_only_fill_the_slots_that_are_left(tmp_path):
    full = {"level": 260, "gears": [gear("ACTION_SPEED")] * 3 + [gear("CRITICAL_RATE")] * 3}
    body = match_with(lineup(with_stats(UNIT_E, full), memories=["MEM_Y"]))
    hidden = [gear("CRITICAL_DAMAGE_BONUS")] * 3 + [gear("AFFINITY_BONUS")] * 3

    found = estimate(
        tmp_path,
        ["UNIT_E"],
        r1=body,
        assumptions=Assumptions.model_validate({"hiddenGears": hidden}),
    )

    stats = [g.stat for g in found.units["UNIT_E"].training.gears]
    assert (len(stats), stats.count("AFFINITY_BONUS")) == (9, 0)
    [warning] = found.all_warnings()
    assert "UNIT_E" in warning and "3 個" in warning


def test_stats_that_no_training_explains_are_reported(tmp_path):
    odd = with_stats(UNIT_E, E)
    odd["stats"]["actionSpeed"] = 900
    found = estimate(tmp_path, ["UNIT_E"], r1=match_with(lineup(odd, memories=["MEM_Y"])))
    [warning] = found.all_warnings()
    assert all(word in warning for word in ("UNIT_E", "行動速度", "900", "レベル"))


def test_the_next_level_replaces_the_level_of_the_side(tmp_path):
    body = match_with(
        lineup(with_stats(UNIT_E, E), with_stats(UNIT_F, F | {"level": 230}) | {"level": 230},
               memories=["MEM_Y"])
    )  # fmt: skip
    found = estimate(tmp_path, ["UNIT_E", "UNIT_F", "UNIT_B"], r1=body, level=280)

    # 陣営と違うレベルを書いたユニットは、そのまま。
    levels = {uid: unit.training.level for uid, unit in found.units.items()}
    assert levels == {"UNIT_E": 280, "UNIT_F": 230, "UNIT_B": 280}
    # 速度ギアは、記録のときのレベルで合わせる。
    gears = [g.model_dump() for g in found.units["UNIT_E"].training.gears]
    assert total(gears, "ACTION_SPEED") == 11.5


def test_a_level_is_required_somewhere(tmp_path):
    body = match_with(lineup(with_stats(UNIT_E, E), memories=["MEM_Y"]))
    del body["sides"][1]["level"]
    with pytest.raises(ConfigError, match="レベル"):
        estimate(tmp_path, ["UNIT_E"], r1=body)
    assert estimate(tmp_path, ["UNIT_E"], r1=body, level=260).units["UNIT_E"].training.level == 260


def test_a_written_training_wins_over_the_estimate(tmp_path):
    override = TrainingOverride.model_validate({"gears": [gear("DEFENSE")]})
    found = estimate(tmp_path, overrides={"UNIT_E": override})
    training = found.units["UNIT_E"].training
    assert ([g.stat for g in training.gears], training.level) == (["DEFENSE"], 260)
    assert any("UNIT_E" in w and "training" in w for w in found.all_warnings())


def without_levels(*formations):
    body = match_with(*formations)
    del body["sides"][1]["level"]
    return body


def test_the_written_level_of_a_unit_is_enough_to_read_its_stats(tmp_path):
    level = {"UNIT_E": TrainingOverride.model_validate({"level": 260})}
    body = without_levels(lineup(with_stats(UNIT_E, E), UNIT_F, memories=["MEM_Y"]))

    found = estimate(tmp_path, ["UNIT_E"], r1=body, overrides=level)

    assert found.units["UNIT_E"].training.level == 260
    for name, value in replayed(found, UNIT_E).items():
        assert value == pytest.approx(shown(UNIT_E, E, **LOOKS)[name], abs=1), name


def test_the_level_of_the_match_wins_over_the_level_written_for_the_next_one(tmp_path):
    level = {"UNIT_E": TrainingOverride.model_validate({"level": 300})}
    found = estimate(tmp_path, ["UNIT_E"], overrides=level)
    then = found.units["UNIT_E"].training.model_copy(update={"level": 260})
    request = then.model_dump(mode="json", by_alias=True, exclude_none=True)
    again = stats_of(UNIT_E | {"enhancement": request}, memories=["MEM_Y"])
    assert found.units["UNIT_E"].training.level == 300
    assert again["attack"] == pytest.approx(shown(UNIT_E, E, **LOOKS)["attack"], abs=1)
    assert not [w for w in found.all_warnings() if "になる" in w]


def test_the_level_of_a_unit_wins_over_the_level_of_the_next_match(tmp_path):
    level = {"UNIT_E": TrainingOverride.model_validate({"level": 260})}
    body = without_levels(lineup(with_stats(UNIT_E, E), memories=["MEM_Y"]))
    found = estimate(tmp_path, ["UNIT_E"], r1=body, overrides=level, level=300)
    assert replayed(found, UNIT_E)["attack"] == pytest.approx(
        shown(UNIT_E, E, **LOOKS)["attack"], abs=1
    )


def test_the_written_rank_is_used_to_read_the_stats(tmp_path):
    rank = {"UNIT_E": TrainingOverride.model_validate({"rank": 2})}
    found = estimate(tmp_path, ["UNIT_E"], overrides=rank)
    assert replayed(found, UNIT_E)["attack"] == pytest.approx(
        shown(UNIT_E, E, **LOOKS)["attack"], abs=1
    )


def test_a_written_level_does_not_hide_that_no_training_explains_the_stats(tmp_path):
    odd = with_stats(UNIT_E, E)
    odd["stats"]["actionSpeed"] = 900
    level = {"UNIT_E": TrainingOverride.model_validate({"level": 300})}
    found = estimate(
        tmp_path, ["UNIT_E"], r1=match_with(lineup(odd, memories=["MEM_Y"])), overrides=level
    )
    [warning] = [w for w in found.all_warnings() if "行動速度" in w]
    assert "記録の値とレベルを確かめる" in warning


def test_a_written_training_is_checked_as_it_is_used(tmp_path):
    override = {"UNIT_E": TrainingOverride.model_validate({"gears": [gear("ATTACK")]})}
    found = estimate(tmp_path, overrides=override)

    unit = found.units["UNIT_E"]
    replay = replayed(found, UNIT_E)
    assert unit.reproduced == pytest.approx(replay)
    assert unit.reproduced["actionSpeed"] < unit.observed["actionSpeed"] - 10
    [warning] = [w for w in found.all_warnings() if "UNIT_E" in w and "行動速度" in w]
    assert "training" in warning and "最も近い" not in warning
