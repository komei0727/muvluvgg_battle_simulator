"""`total-war-lab account generate`: 設定と乱数の種から、仮想の所持・育成を作る。"""

from collections import Counter

import pytest
from total_war_accounts import (
    FIRE,
    LAST,
    MEMORIES,
    ROLES,
    UNITS,
    account,
    catalog,
    generate,
    kind,
    memories,
    memory,
    policy,
    pool,
    profile,
    rate,
    read,
    unit,
)

from mlgg_lab_common.inputs.player_data import load_player_data, resolved_level
from mlgg_lab_common.models.formation import ATTRIBUTES, UNIT_TYPES

OLD = {u["unitDefinitionId"] for u in UNITS if u["unitDefinitionId"].startswith("UNIT_OLD")}


def everything(**changes):
    owned = {
        "standard": kind(rate(1), rate(5)),
        "limited": kind(rate(1), rate(5)),
        "distributed": kind(rate(1), rate(5)),
    }
    paid = {"standard": rate(1), "limited": rate(1), "paid": rate(1)}
    return profile(units=owned, memories=paid, **changes)


def test_who_is_owned_follows_the_kind_the_release_date_and_the_favorites(tmp_path):
    generate(tmp_path)

    # 恒常は早いものだけ。限定と希少属性は同じ扱いで、一覧にあるものだけ。敵は入らない。
    assert pool(tmp_path) == OLD | {"UNIT_LIMITED_STRONG", "UNIT_CLEVER_STRONG", "UNIT_GIFT"}
    assert memories(tmp_path) == {"MEM_PAID_STRONG", "MEM_EVENT_OLD", "MEM_GIFT"}


def test_the_rate_changes_evenly_between_the_first_release_and_the_base_date(tmp_path):
    many = [unit(f"UNIT_MID_{n}", "2026-07-02") for n in range(400)]
    ends = [unit("UNIT_FIRST", "2026-01-01"), unit("UNIT_LAST", "2026-12-31")]
    generate(tmp_path, found=catalog([*many, *ends], []), favorites={})

    assert 160 < len(pool(tmp_path) - {"UNIT_FIRST"}) < 240
    ranks = {u["rank"] for u in read(tmp_path, "player-data.json")["units"].values()}
    assert ranks == {3, 5}


def test_nothing_released_after_the_base_date_is_owned(tmp_path):
    generate(tmp_path, asOf="2026-11-30", profiles={"light": everything()})

    assert not any(uid.startswith("UNIT_NEW") for uid in pool(tmp_path))
    assert "MEM_EVENT_NEW" not in memories(tmp_path)
    assert read(tmp_path)["asOf"] == "2026-11-30"


def test_the_latest_release_is_the_default_base_date(tmp_path):
    generate(tmp_path)
    assert read(tmp_path)["asOf"] == LAST


def test_a_memory_needs_the_unit_whose_affection_unlocks_it(tmp_path):
    units = [u for u in UNITS if u["unitDefinitionId"] != "UNIT_GIFT"]
    gift = unit("UNIT_GIFT", kind="LIMITED")
    generate(tmp_path, found=catalog([*units, gift]))

    assert "UNIT_GIFT" not in pool(tmp_path)
    assert "MEM_GIFT" not in memories(tmp_path)


@pytest.mark.parametrize(("level", "owned"), [(20, True), (21, False)])
def test_a_team_memory_needs_enough_characters_of_the_team(tmp_path, level, owned):
    team = [
        unit("UNIT_X", affiliations=["AFF_T"], characterName="X"),
        # 同じキャラクターの別の姿は、もう1人とは数えない。
        unit("UNIT_X2", affiliations=["AFF_T"], characterName="X"),
        unit("UNIT_Y", affiliations=["AFF_T"], characterName="Y"),
        unit("UNIT_Z", LAST, affiliations=["AFF_T"], characterName="Z"),
    ]
    needs = {"affiliationId": "AFF_T", "level": level}
    generate(tmp_path, found=catalog([*UNITS, *team], [*MEMORIES, memory("MEM_TEAM", needs=needs)]))

    assert ("MEM_TEAM" in memories(tmp_path)) is owned


def test_the_same_settings_make_the_same_account(tmp_path):
    half = profile(
        units={k: kind(rate(0.5), rate(3)) for k in ("standard", "limited", "distributed")},
        rankSpread=2,
        gears={
            "trained": 5,
            "slots": 9,
            "otherSlots": 2,
            "quality": [
                {"tier": "III", "grade": "S", "weight": 1},
                {"tier": "II", "grade": "B", "weight": 1},
            ],
        },
    )
    first, second = tmp_path / "1", tmp_path / "2"
    first.mkdir()
    second.mkdir()
    accounts = [account(), account(id="a2", seed="s2")]
    for place in (first, second):
        generate(place, profiles={"light": half}, accounts=accounts)

    for name in ("account.json", "player-data.json"):
        assert read(first, name) == read(second, name)
    assert pool(first) != pool(first, "a2")
    units = read(first, "player-data.json")["units"].values()
    assert len({u["rank"] for u in units}) > 1
    assert len({g["grade"] for u in units for g in u["gears"] if g}) == 2


def test_a_richer_profile_with_the_same_seed_owns_everything_the_poorer_one_does(tmp_path):
    def with_rate(value):
        return profile(
            units={k: kind(rate(value), rate(3)) for k in ("standard", "limited", "distributed")}
        )

    accounts = [account(profile="poor"), account(id="a2", profile="rich")]
    generate(tmp_path, profiles={"poor": with_rate(0.3), "rich": with_rate(0.7)}, accounts=accounts)

    assert pool(tmp_path) < pool(tmp_path, "a2")


def test_the_gear_policy_does_not_change_what_is_owned(tmp_path):
    accounts = [account(), account(id="a2", gearPolicy="speed")]
    generate(tmp_path, accounts=accounts)

    assert pool(tmp_path) == pool(tmp_path, "a2")
    one, two = (read(tmp_path, "player-data.json", name)["units"] for name in ("a1", "a2"))
    assert {uid: u["rank"] for uid, u in one.items()} == {uid: u["rank"] for uid, u in two.items()}
    stats = {g["stat"] for u in two.values() for g in u["gears"] if g}
    assert stats == {"ACTION_SPEED", "MAXIMUM_HP", "DEFENSE"}


def gears(tmp_path):
    units = read(tmp_path, "player-data.json")["units"]
    return {uid: Counter(g["stat"] for g in u["gears"] if g) for uid, u in units.items()}


def test_trained_units_get_full_gears_and_the_others_a_few(tmp_path):
    generate(tmp_path)

    found = gears(tmp_path)
    assert sorted(sum(c.values()) for c in found.values()) == [2] * (len(found) - 5) + [9] * 5
    assert all(c == FIRE for c in found.values() if sum(c.values()) == 9)
    # 枠が足りないときは、方針に書いた順に付ける。
    assert all(c == {"CRITICAL_RATE": 2} for c in found.values() if sum(c.values()) == 2)


def test_trained_units_are_shared_between_the_roles_as_the_policy_says(tmp_path):
    shares = {"PHYSICAL_ATTACKER": 3, "TANK": 2, "EN_ATTACKER": 0, "SUPPORT": 0, "CONTROL": 0}
    generate(
        tmp_path, gearPolicies={"fire": policy(**shares)}, accounts=[account(gearPolicy="fire")]
    )

    roles = {u["unitDefinitionId"]: u.get("role") for u in UNITS}
    trained = [uid for uid, c in gears(tmp_path).items() if sum(c.values()) == 9]
    assert Counter(roles[uid] for uid in trained) == {"PHYSICAL_ATTACKER": 3, "TANK": 2}
    # 同じ役割の中では、一覧にあるものが先。
    assert {"UNIT_LIMITED_STRONG", "UNIT_CLEVER_STRONG"} <= set(trained)


def test_a_role_that_runs_out_of_units_leaves_its_share_to_the_others(tmp_path):
    shares = {role: 0 for role in ROLES} | {"TANK": 9, "SUPPORT": 1}
    generate(tmp_path, gearPolicies={"fire": policy(**shares)})

    trained = [uid for uid, c in gears(tmp_path).items() if sum(c.values()) == 9]
    assert sum("TANK" in uid for uid in trained) == 4
    assert sum("SUPPORT" in uid for uid in trained) == 1


def test_the_training_is_player_data_that_every_lab_can_read(tmp_path):
    generate(tmp_path)

    data = load_player_data(tmp_path / "accounts/a1/player-data.json")
    assert set(data.units) == pool(tmp_path)
    assert data.academy_levels.unit_types["PHYSICAL"] == 120
    assert resolved_level(data.units["UNIT_GIFT"], data) == 370
    assert data.units["UNIT_GIFT"].rank == 2
    assert data.units["UNIT_LIMITED_STRONG"].rank == 3


def test_the_training_has_every_slot_and_level_that_the_ui_requires(tmp_path):
    """UI（`persistence.ts` の `parsePlayerData`）は、枠や系統が欠けたデータを丸ごと断る。"""
    own = account(id="a2", academyLevels={})
    generate(tmp_path, accounts=[account(), own])

    for account_id in ("a1", "a2"):
        data = read(tmp_path, "player-data.json", account_id)
        # 空き枠は、付けたギアの後ろに `null` で並ぶ。
        filled = {tuple(g is not None for g in u["gears"]) for u in data["units"].values()}
        assert filled == {(True,) * 9, (True,) * 2 + (False,) * 7}
        assert set(data["academyLevels"]["unitTypes"]) == set(UNIT_TYPES)
        assert set(data["academyLevels"]["attributes"]) == set(ATTRIBUTES)
    assert set(data["academyLevels"]["unitTypes"].values()) == {1}


def test_an_account_can_have_its_own_level_and_academy(tmp_path):
    own = account(id="a2", levelLink=320, academyLevels={"attributes": {"SHY": 90}})
    generate(tmp_path, accounts=[account(), own])

    data = load_player_data(tmp_path / "accounts/a2/player-data.json")
    assert data.level_link.level == 320
    assert data.academy_levels.attributes["SHY"] == 90
    assert data.academy_levels.unit_types["PHYSICAL"] == 1
    assert pool(tmp_path) == pool(tmp_path, "a2")


def test_the_account_records_what_it_was_made_from(tmp_path):
    summary = generate(tmp_path)

    document = read(tmp_path)
    assert document["catalogRevision"] == "cat-1"
    assert document["account"]["seed"] == "s1"
    assert document["profile"]["gears"]["trained"] == 5
    assert document["gearPolicy"]["TANK"]["gears"] == FIRE
    [made] = summary["accounts"]
    assert made["units"]["total"] == {"owned": 23, "of": 45}
    assert made["units"]["standard"] == {"owned": 20, "of": 40}
    assert made["units"]["limited"] == {"owned": 2, "of": 4}
    assert made["memories"]["paid"] == {"owned": 1, "of": 2}
    assert made["accountDir"] == str(tmp_path / "accounts/a1")
    assert made["warnings"] == []


def test_too_few_units_for_three_formations_is_a_warning(tmp_path):
    none = {k: kind(rate(0), rate(0)) for k in ("limited", "distributed")}
    few = profile(units={"standard": kind(rate(0.2, 0), rate(0))} | none)
    [made] = generate(tmp_path, profiles={"light": few})["accounts"]
    assert "15体" in made["warnings"][0]


def test_one_account_can_be_made_alone_and_a_dry_run_writes_nothing(tmp_path):
    accounts = [account(), account(id="a2")]
    made = generate(tmp_path, "--dry-run", accounts=accounts)
    assert [a["id"] for a in made["accounts"]] == ["a1", "a2"]
    assert not (tmp_path / "accounts").exists()

    generate(tmp_path, "--only", "a2", accounts=accounts)
    assert [p.name for p in (tmp_path / "accounts").iterdir()] == ["a2"]
    assert "nope" in generate(tmp_path, "--only", "nope", accounts=accounts, code=1)


def test_an_account_is_never_overwritten_with_a_different_one(tmp_path):
    generate(tmp_path)
    before = read(tmp_path)
    # 同じ中身なら、何度実行してもよい。
    generate(tmp_path)

    # 先頭が新しくても、1つでも作れなければ何も書かない。
    accounts = [account(id="a0"), account(seed="s2")]
    assert "a1" in generate(tmp_path, accounts=accounts, code=1)
    assert read(tmp_path) == before
    assert not (tmp_path / "accounts/a0").exists()


def test_a_server_without_the_labels_is_refused(tmp_path):
    bare = [u for u in UNITS if u["unitDefinitionId"] != "UNIT_GIFT"]
    bare.append(unit("UNIT_GIFT") | {"acquisition": None})
    assert "UNIT_GIFT" in generate(tmp_path, found=catalog(bare), code=1)
    assert not (tmp_path / "accounts").exists()


@pytest.mark.parametrize(
    ("odd_unit", "odd_memory"),
    [
        ({"kind": "RENTAL"}, {}),
        ({"role": "HEALER"}, {}),
        ({}, {"kind": "RENTAL"}),
    ],
)
def test_a_label_the_settings_do_not_know_is_refused(tmp_path, odd_unit, odd_memory):
    found = catalog(
        [*UNITS, unit("UNIT_ODD", **odd_unit)], [*MEMORIES, memory("MEM_ODD", **odd_memory)]
    )
    assert "_ODD" in generate(tmp_path, found=found, code=1)


@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"favorites": {"units": ["UNIT_NOPE"]}}, "UNIT_NOPE"),
        ({"favorites": {"units": ["UNIT_ENEMY"]}}, "UNIT_ENEMY"),
        ({"favorites": {"memories": ["MEM_NOPE"]}}, "MEM_NOPE"),
        ({"accounts": [account(profile="nope")]}, "nope"),
        ({"accounts": [account(gearPolicy="nope")]}, "nope"),
        ({"accounts": [account(), account(seed="s2")]}, "重複"),
        ({"accounts": []}, "accounts"),
        ({"accounts": [account(id="../a")]}, "id"),
        ({"gearPolicies": {"fire": policy({"ATTACK": 4})}}, "ATTACK"),
        (
            {
                "gearPolicies": {
                    "fire": policy({"ATTACK": 3, "DEFENSE": 3, "MAXIMUM_HP": 3, "ACTION_SPEED": 1})
                }
            },
            "9",
        ),
        ({"gearPolicies": {"fire": {"TANK": {"share": 1, "gears": FIRE}}}}, "SUPPORT"),
        ({"gearPolicies": {"fire": policy(**{role: 0 for role in ROLES})}}, "share"),
        ({"academyLevels": {"unitTypes": {"NOPE": 1}}}, "NOPE"),
        ({"accounts": [account(academyLevels={"attributes": {"NOPE": 1}})]}, "NOPE"),
        ({"profiles": {"light": profile(rankSpread=-1)}}, "rankSpread"),
        (
            {"profiles": {"light": profile(memories={k: rate(2) for k in ("standard", "paid")})}},
            "early",
        ),
        ({"asOf": "2025-01-01"}, "2025-01-01"),
    ],
)
def test_a_setting_that_cannot_work_is_refused(tmp_path, changes, reason):
    assert reason in generate(tmp_path, code=1, **changes)
