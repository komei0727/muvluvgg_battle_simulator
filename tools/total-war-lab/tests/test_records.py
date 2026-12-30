"""対戦記録の読み込み・検証・一覧。"""

import json

import pytest
import respx
from total_war_records import lineup, record, seen, write_records
from total_war_search import CATALOG, URL, run

from mlgg_lab_common.inputs.catalog import CATALOG_PATH
from mlgg_lab_common.models import ConfigError
from total_war_lab.records import load_record, load_records


def load(tmp_path, body):
    return load_record(write_records(tmp_path, r1=body) / "r1.yaml")


def test_a_record_keeps_what_was_seen_and_leaves_the_rest_unknown(tmp_path):
    body = record(winner=None, note="速い")
    body["sides"][1]["formations"][0]["units"][0]["stats"] = {
        "maximumHp": 90000,
        "actionSpeed": 512,
        "criticalRate": 35.5,
    }

    found = load(tmp_path, body)

    rival = found.side("rival")
    unit = rival.formations[0].units[0]
    assert (found.id, found.winner, found.note) == ("r1", None, "速い")
    assert unit.stats.written() == {"maximumHp": 90000, "actionSpeed": 512, "criticalRate": 35.5}
    assert unit.stats.attack is None
    assert rival.formations[0].units[1].stats is None
    # 書いていないレベルは陣営のレベル。
    assert rival.level_of(unit) == 260


def broken(change):
    body = record()
    change(body)
    return body


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        (lambda r: r["sides"].pop(), "sides"),
        (lambda r: r["sides"][1].update(player="me"), "player"),
        (lambda r: r.update(winner="other"), "winner"),
        (lambda r: r.update(date="1月5日"), "date"),
        (lambda r: r.update(round=0), "round"),
        (lambda r: r["sides"][0]["formations"].extend([lineup(seen("UNIT_A"))] * 3), "formations"),
        (
            lambda r: r["sides"][0]["formations"][0]["units"].append(seen("UNIT_B")),
            "配置が重複",
        ),
        (
            lambda r: r["sides"][1]["formations"][0]["units"].append(
                seen("UNIT_E", {"column": 1, "row": "FRONT"})
            ),
            "R-TWR-01 #3",
        ),
        (
            lambda r: r["sides"][0]["formations"][0].update(memoryDefinitionIds=["MEM_X"] * 2),
            "R-TWR-01 #4",
        ),
        (lambda r: r["sides"][0]["formations"][0]["units"][0].update(gears=[]), "gears"),
        (
            lambda r: r["sides"][0]["formations"][0]["units"][0].update(stats={"attack": -1}),
            "attack",
        ),
        (lambda r: r["sides"][0]["formations"][0]["units"][0].update(stats={}), "stats"),
    ],
)
def test_a_broken_record_is_refused_with_the_reason(tmp_path, change, reason):
    with pytest.raises(ConfigError, match=reason) as error:
        load(tmp_path, broken(change))
    assert "r1.yaml" in str(error.value)


def test_a_draw_and_a_repeated_formation_member_are_accepted(tmp_path):
    # 別の編成への再登場は許可する（R-TWR-01 #3）。
    assert load(tmp_path, record(winner="DRAW")).winner == "DRAW"


def test_a_player_cannot_be_named_as_the_draw(tmp_path):
    body = record(winner=None)
    body["sides"][1]["player"] = "DRAW"
    with pytest.raises(ConfigError, match="DRAW"):
        load(tmp_path, body)


def test_records_are_read_from_the_oldest(tmp_path):
    write_records(
        tmp_path,
        a=record(date="2027-01-06", round=2),
        b=record(date="2027-01-05", round=2),
        c=record(date="2027-01-05", round=1),
    )
    assert [r.id for r in load_records(tmp_path)] == ["c", "b", "a"]


def test_a_missing_directory_is_an_error(tmp_path):
    with pytest.raises(ConfigError, match="nowhere"):
        load_records(tmp_path / "nowhere")


def invoke(*args, code=0):
    result = run("record", *args)
    assert result.exit_code == code, (result.output, result.exception)
    return result


def test_the_list_shows_each_match(tmp_path):
    write_records(tmp_path, r1=record(), r2=record(round=2, winner="DRAW"))

    [first, second] = json.loads(
        invoke("list", "--records-dir", tmp_path, "--format", "json").stdout
    )["records"]

    assert first == {
        "id": "r1",
        "date": "2027-01-05",
        "round": 1,
        "players": ["me", "rival"],
        "winner": "rival",
    }
    assert second["winner"] == "DRAW"
    assert "rival" in invoke("list", "--records-dir", tmp_path).stdout


def test_the_list_can_be_limited_to_a_player(tmp_path):
    other = record()
    other["sides"][1]["player"], other["winner"] = "third", "third"
    write_records(tmp_path, r1=record(), r2=other)

    found = json.loads(
        invoke("list", "--records-dir", tmp_path, "--player", "third", "--format", "json").stdout
    )
    assert [r["id"] for r in found["records"]] == ["r2"]


def test_check_reports_every_problem_of_every_record(tmp_path):
    unknown = record()
    unknown["sides"][0]["formations"][0]["units"][0]["unitDefinitionId"] = "UNIT_NOPE"
    unknown["sides"][1]["formations"][0]["memoryDefinitionIds"] = ["MEM_NOPE"]
    write_records(tmp_path, good=record(), bad=record(round=0), unknown=unknown)
    with respx.mock:
        respx.get(URL + CATALOG_PATH).respond(
            200, json=CATALOG.model_dump(mode="json", by_alias=True)
        )
        result = invoke("check", "--records-dir", tmp_path, "--base-url", URL, code=1)

    assert "1件" in result.stdout
    assert all(word in result.stderr for word in ("bad.yaml", "UNIT_NOPE", "MEM_NOPE"))


def test_the_player_view_separates_used_units_from_unknown_ones(tmp_path):
    late = record(date="2027-01-06", round=2)
    late["sides"][1]["formations"] = [
        lineup(seen("UNIT_E", stats={"actionSpeed": 500}), memories=["MEM_X"])
    ]
    write_records(tmp_path, r1=record(), r2=late)

    found = json.loads(
        invoke("player", "rival", "--records-dir", tmp_path, "--format", "json").stdout
    )

    units = {unit["unitDefinitionId"]: unit for unit in found["units"]}
    assert units["UNIT_E"] == {
        "unitDefinitionId": "UNIT_E",
        "records": ["r1", "r2"],
        "level": 260,
        "stats": {"actionSpeed": 500},
        "statsFrom": "r2",
    }
    assert (units["UNIT_F"]["records"], units["UNIT_F"]["stats"]) == (["r1"], None)
    assert found["memories"] == [
        {"memoryDefinitionId": "MEM_Y", "records": ["r1"]},
        {"memoryDefinitionId": "MEM_X", "records": ["r2"]},
    ]
    table = invoke("player", "rival", "--records-dir", tmp_path).stdout
    assert "不明" in table


def test_an_unknown_player_is_an_error(tmp_path):
    write_records(tmp_path, r1=record())
    assert "nobody" in invoke("player", "nobody", "--records-dir", tmp_path, code=1).stderr
