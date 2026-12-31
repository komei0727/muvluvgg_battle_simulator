"""対戦の参加者ごとに、仮想アカウント（所持・育成）を割り当てる。"""

import json

import pytest
import respx
from total_war_league import (
    open_league,
    search_dir,
    submit,
    write_account,
    write_league,
)
from total_war_search import CATALOG, WinServer, invoke, run, serve

from mlgg_lab_common.experiments.layout import open_search
from mlgg_lab_common.inputs.catalog import Catalog
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.search.problem import SearchSpace
from total_war_lab.account_files import load_account
from total_war_lab.league_accounts import starting_formations

STRONG = {"UNIT_A": 1, "UNIT_B": 9, "UNIT_C": 2, "UNIT_D": 5, "UNIT_E": 4, "UNIT_F": 0}
SEARCH = "evaluation.yaml"


@pytest.fixture
def api():
    with respx.mock:
        yield serve(WinServer(STRONG))


@pytest.fixture
def accounts(tmp_path):
    write_account(tmp_path, "rich", ["UNIT_B", "UNIT_C", "UNIT_F"], ["MEM_X", "MEM_Y"], level=390)
    write_account(tmp_path, "poor", ["UNIT_D", "UNIT_A"], ["MEM_Y"], level=310)


def rounds(*assigned):
    return [{"id": f"r{n}", "search": SEARCH} | found for n, found in enumerate(assigned, start=1)]


def league_of(tmp_path, *assigned, **changes):
    return open_league(tmp_path, accountsDir="accounts", rounds=rounds(*assigned), **changes)


def problem_of(directory):
    with open_search(directory) as store:
        return store.load_problem()


def start_units(problem):
    return [[slot.unit_definition_id for slot in f.units] for f in problem.starts[0].formations]


def test_an_account_decides_what_a_participant_owns_and_how_it_is_trained(tmp_path, api, accounts):
    league = league_of(tmp_path, {"account": "rich", "accounts": {"blind": "poor"}})

    fast, wall, blind = (problem_of(search_dir(league, "r1", s)) for s in ("fast", "wall", "blind"))
    # 比べる2人には、同じアカウントなら同じ条件の探索を作る。
    assert fast == wall
    assert fast.space.unit_pool == ["UNIT_B", "UNIT_C", "UNIT_F"]
    assert fast.space.memory_pool == ["MEM_X", "MEM_Y"]
    assert blind.space.unit_pool == ["UNIT_D", "UNIT_A"]
    trained = fast.training.for_unit("UNIT_B")
    assert (trained.level, trained.rank, len(trained.gears)) == (390, 4, 1)
    assert blind.training.for_unit("UNIT_A").level == 310
    assert fast.training.academy_levels.attributes == {"SHY": 77}
    # 起点は、持っているユニットとメモリーから作る。
    assert sorted(start_units(fast)[0]) == ["UNIT_B", "UNIT_C", "UNIT_F"]
    assert sorted(start_units(blind)[0]) == ["UNIT_A", "UNIT_D"]
    # 所持・育成のほかの条件は、全員で同じ。
    for name in ("fixed", "matchups", "execution"):
        assert getattr(fast, name) == getattr(blind, name)


def test_an_account_can_change_from_round_to_round(tmp_path, api, accounts):
    league = league_of(tmp_path, {"account": "rich"}, {"account": "poor"}, {})

    pools = [problem_of(search_dir(league, f"r{n}", "fast")).space.unit_pool for n in range(1, 4)]
    assert pools[0] == ["UNIT_B", "UNIT_C", "UNIT_F"]
    assert pools[1] == ["UNIT_D", "UNIT_A"]
    # 割り当てない回は、探索の設定のまま。
    assert pools[2] == ["UNIT_A", "UNIT_B", "UNIT_C", "UNIT_D"]


def test_a_participant_without_an_account_uses_the_search_config(tmp_path, api, accounts):
    league = league_of(tmp_path, {"accounts": {"fast": "poor"}})

    assert problem_of(search_dir(league, "r1", "wall")).space.unit_pool[0] == "UNIT_A"
    [found] = invoke("league", "status", league)["rounds"]
    assert [p["account"] for p in found["participants"]] == ["poor", None, None]


def test_the_training_written_in_the_search_config_does_not_reach_an_account(
    tmp_path, api, accounts
):
    search = {
        "trainingOverrides": {"UNIT_B": {"level": 1}},
        "inputs": {
            "formationsDir": "formations",
            "playerData": "own.json",
            "academyLevels": {"attributes": {"SHY": 1}},
        },
    }
    league = league_of(tmp_path, {"account": "rich", "accounts": {}}, search=search)

    problem = problem_of(search_dir(league, "r1", "fast"))
    assert problem.training.for_unit("UNIT_B").level == 390
    assert problem.training.academy_levels.attributes == {"SHY": 77}


@pytest.mark.parametrize(
    ("written", "rich", "poor"),
    [
        ({"units": {"UNIT_A": 1, "UNIT_B": 2}}, {"UNIT_B": 2}, {"UNIT_A": 1}),
        ({"units": {"UNIT_A": 1}}, None, {"UNIT_A": 1}),
        ({"default": 1, "units": {"UNIT_A": 2}}, {}, {"UNIT_A": 2}),
    ],
)
def test_only_the_limits_of_owned_units_are_kept(tmp_path, api, accounts, written, rich, poor):
    assigned = {"account": "rich", "accounts": {"blind": "poor"}}
    league = league_of(tmp_path, assigned, search={"appearances": written})

    for name, expected in (("fast", rich), ("blind", poor)):
        limits = problem_of(search_dir(league, "r1", name)).appearances
        if expected is None:
            assert limits is None
        else:
            assert (limits.units, limits.default) == (expected, written.get("default"))


def test_an_account_without_memories_cannot_replace_them(tmp_path, api):
    write_account(tmp_path, "bare", ["UNIT_A"], [])
    league = league_of(tmp_path, {"account": "bare"})

    problem = problem_of(search_dir(league, "r1", "fast"))
    assert problem.space.memory_pool == []
    assert problem.method.settings["moves"]["replaceMemories"] is False


def test_the_notes_say_whose_account_they_are_about(tmp_path, api, accounts):
    league = league_of(tmp_path, {"account": "rich", "accounts": {"blind": "poor"}})

    [found] = invoke("league", "status", league)["rounds"]
    few = [note for note in found["warnings"] if "ギアの記録が少ない" in note]
    assert [note.split(":")[0] for note in few] == ["fast・wall", "blind"]
    # 全員に当てはまる注意は、1回だけ出す。
    [shared] = [note for note in found["warnings"] if "相手 weak" in note]
    assert shared.startswith("相手 weak")


def test_a_plan_is_submitted_and_scored_with_its_own_training(tmp_path, api, accounts):
    league = finished(league_of(tmp_path, {"account": "rich", "accounts": {"blind": "poor"}}))

    text = (league / "submissions" / "r1" / "blind.json").read_text(encoding="utf-8")
    [formation] = json.loads(text)["formations"]
    assert {unit["level"] for unit in formation["units"]} == {310}
    found = invoke("league", "show", league, "--format", "json")
    assert found["conditions"]["rounds"][0]["accounts"] == {
        "fast": "rich", "wall": "rich", "blind": "poor",
    }  # fmt: skip


def finished(league):
    status = invoke("league", "status", league)
    for found in status["rounds"]:
        for seat in found["participants"]:
            start = "team" if seat["account"] is None else "account"
            submit(league, found["id"], seat["id"], start)
    result = run("league", "score", league)
    assert result.exit_code == 0, (result.output, result.exception)
    return league


def test_a_search_of_another_account_cannot_submit(tmp_path, api, accounts):
    league = league_of(tmp_path, {"account": "rich", "accounts": {"blind": "poor"}})
    target = search_dir(league, "r1", "blind")
    target.rename(tmp_path / "away")
    search_dir(league, "r1", "fast").rename(target)

    assert "条件が違う" in submit(league, "r1", "blind", "account", code=1)


def notes_of(league, before, after):
    flags = ("--before", before, "--after", after, "--format", "json")
    return invoke("league", "compare", league, *flags)["notes"]


def test_comparing_different_accounts_is_noted(tmp_path, api, accounts):
    # 名前だけが違う、中身の同じアカウント。
    write_account(tmp_path, "twin", ["UNIT_B", "UNIT_C", "UNIT_F"], ["MEM_X", "MEM_Y"], level=390)
    league = finished(
        league_of(
            tmp_path,
            {"account": "rich", "accounts": {"blind": "poor"}},
            {"account": "rich", "accounts": {"blind": "twin"}},
            {"accounts": {"blind": "poor"}},
        )
    )

    [note] = [note for note in notes_of(league, "wall", "blind") if "アカウント" in note]
    assert "r1（rich と poor）" in note and "r3（なし と poor）" in note and "r2" not in note
    assert not any("アカウント" in note for note in notes_of(league, "fast", "wall"))
    shown = invoke("league", "show", league, "--format", "json")["notes"]
    [note] = [note for note in shown if "アカウント" in note]
    assert "r1・r3" in note


def test_a_verdict_between_different_accounts_is_not_about_the_procedure(tmp_path, api, accounts):
    # 6回とも、UNIT_B を持つ rich が勝つ。
    assigned = {"account": "rich", "accounts": {"wall": "poor", "blind": "poor"}}
    league = finished(league_of(tmp_path, *[assigned] * 6))

    def compared(after):
        flags = ("league", "compare", league, "--before", "wall", "--after", after)
        return invoke(*flags, "--format", "json"), "".join(run(*flags).stdout.split())

    # 手順の差を確かめたように読める説明は、同じアカウントのときだけ出す。
    about_procedure = ("変更の良し悪しは", "2人の手順に差が")
    found, text = compared("fast")
    assert found["verdict"] == "BETTER"
    assert found["differentAccounts"] == [f"r{n}" for n in range(1, 7)]
    [limit] = [note for note in found["notes"] if "左右対称" in note]
    assert "所持・育成と手順を合わせた成績" in limit
    assert not any(part in text for part in about_procedure)

    found, text = compared("blind")
    assert found["differentAccounts"] == []
    assert all(part in text for part in about_procedure)


def test_the_accounts_are_in_the_tables(tmp_path, api, accounts):
    league = finished(league_of(tmp_path, {"account": "rich", "accounts": {"blind": "poor"}}, {}))

    for output in ("table", "markdown"):
        text = run("league", "show", league, "--format", output).stdout
        assert "回ごとのアカウント" in text and "rich" in text and "poor" in text


def test_a_league_without_accounts_shows_none(tmp_path, api):
    league = finished(open_league(tmp_path))

    record = json.loads((league / "league.json").read_text(encoding="utf-8"))
    assert "accounts" not in record["rounds"][0] or record["rounds"][0]["accounts"] == {}
    assert "アカウント" not in run("league", "show", league).stdout


def test_a_league_made_before_accounts_can_still_be_read(tmp_path, api):
    league = open_league(tmp_path)
    path = league / "league.json"
    record = json.loads(path.read_text(encoding="utf-8"))
    for found in record["rounds"]:
        found.pop("accounts", None)
    path.write_text(json.dumps(record), encoding="utf-8")

    submit(league, "r1", "fast", "team")
    assert invoke("league", "status", league)["rounds"][0]["participants"][0]["submitted"]


@pytest.mark.parametrize(
    ("assigned", "changes", "message"),
    [
        ({"account": "nope"}, {}, "nope"),
        ({"account": "../rich"}, {}, "account"),
        ({"accounts": {"who": "rich"}}, {}, "who"),
        ({"account": "gone"}, {}, "UNIT_GONE"),
        ({"account": "torn"}, {}, "UNIT_D"),
        ({"account": "none"}, {}, "ユニット"),
        (
            {"account": "rich"},
            {"search": {"formationSpaces": [{"formationNumber": 1, "maxUnits": 3}]}},
            "formationSpaces",
        ),
    ],
)
def test_an_account_that_cannot_be_used_stops_the_league(
    tmp_path, api, accounts, assigned, changes, message
):
    write_account(tmp_path, "gone", ["UNIT_GONE"])
    write_account(tmp_path, "none", [])
    torn = write_account(tmp_path, "torn", ["UNIT_A", "UNIT_D"]) / "player-data.json"
    data = json.loads(torn.read_text(encoding="utf-8"))
    del data["units"]["UNIT_D"]
    torn.write_text(json.dumps(data), encoding="utf-8")
    path = write_league(tmp_path, accountsDir="accounts", rounds=rounds(assigned), **changes)

    result = run("league", "init", path)
    assert result.exit_code == 1 and message in result.stderr, (result.output, result.exception)
    assert not (tmp_path / "leagues").exists() or not list((tmp_path / "leagues").iterdir())


def big_catalog(count, aptitudes=(["FRONT"], ["BACK"], ["FRONT", "BACK"], ["BACK"])):
    units = [
        CATALOG.units[0].model_dump(by_alias=True)
        | {
            "unitDefinitionId": f"UNIT_{n:02}",
            "positionAptitudes": aptitudes[n % len(aptitudes)],
        }
        for n in range(count)
    ]
    memories = [
        {
            "memoryDefinitionId": f"MEM_{n}",
            "displayName": "",
            "acquisition": {"releasedOn": "2026-01-01", "kind": "LIMITED", "paid": n >= 4},
        }
        for n in range(8)
    ]
    return Catalog.model_validate({"catalogRevision": "c", "units": units, "memories": memories})


def start_of(tmp_path, count, **space):
    catalog = big_catalog(20)
    units = [f"UNIT_{n:02}" for n in range(count)]
    memories = [f"MEM_{n}" for n in range(8)]
    # 育てたユニットは、所持の一覧の後ろの方にいる。
    path = write_account(tmp_path, "a", units, memories, trained=units[-15:])
    limits = SearchSpace.model_validate({"unitPool": ["X"], **space})
    return units, starting_formations(load_account(path), catalog, limits)


@pytest.mark.parametrize(("count", "sizes"), [(20, [5] * 3), (13, [5] * 2), (4, [4]), (1, [1])])
def test_the_start_uses_the_trained_units_once_each(tmp_path, count, sizes):
    units, formations = start_of(tmp_path, count)

    used = [unit.unit_definition_id for f in formations for unit in f.units]
    assert [len(f.units) for f in formations] == sizes
    assert len(set(used)) == len(used)
    assert set(used) <= set(units[-15:])


def test_the_start_puts_units_where_they_fit(tmp_path):
    _, formations = start_of(tmp_path, 20)

    fits = {u.unit_definition_id: u.position_aptitudes for u in big_catalog(20).units}
    for formation in formations:
        places = [(u.position.column, u.position.row) for u in formation.units]
        assert len(set(places)) == 5
        wrong = [
            u.unit_definition_id
            for u in formation.units
            if {"FRONT": "FRONT", "REAR": "BACK"}[u.position.row] not in fits[u.unit_definition_id]
        ]
        assert wrong == []


def test_a_unit_that_fits_anywhere_leaves_room_for_the_others(tmp_path):
    # 先に育てた3体はどこにも置け、後の2体は前衛にしか置けない。
    anywhere, front = ["FRONT", "BACK"], ["FRONT"]
    catalog = big_catalog(5, aptitudes=(anywhere, anywhere, anywhere, front, front))
    path = write_account(tmp_path, "a", [f"UNIT_{n:02}" for n in range(5)])
    limits = SearchSpace.model_validate({"unitPool": ["X"]})

    [formation] = starting_formations(load_account(path), catalog, limits)

    assert [unit.position.row for unit in formation.units[3:]] == ["FRONT", "FRONT"]


def test_the_start_takes_the_paid_memories_first(tmp_path):
    _, formations = start_of(tmp_path, 20)
    for formation in formations:
        assert formation.memory_definition_ids == [f"MEM_{n}" for n in (4, 5, 6, 7, 0, 1)]


def test_the_start_stays_within_the_limits_of_the_search(tmp_path):
    allowed = [{"column": c, "row": "FRONT"} for c in range(3)]
    _, formations = start_of(tmp_path, 20, allowedPositions=allowed, maxUnits=4, maxMemories=2)

    assert [len(f.units) for f in formations] == [3, 3, 3]
    assert {u.position.row for f in formations for u in f.units} == {"FRONT"}
    assert {len(f.memory_definition_ids) for f in formations} == {2}


def test_a_directory_that_is_not_an_account_is_named(tmp_path):
    (tmp_path / "x").mkdir()
    with pytest.raises(ConfigError, match="account generate"):
        load_account(tmp_path / "x")
