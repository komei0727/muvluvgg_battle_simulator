"""`total-war-lab opponent predict`: 対戦記録から、重み付きの相手の一覧と、相手の側の探索を作る。"""

import json
from pathlib import Path

import pytest
import respx
import yaml
from total_war_prediction import FIRST, MATCH, THIRD, predict, rival_record, write_prediction
from total_war_search import FORMATIONS, WinServer, invoke, run, serve, write_config
from total_war_stats import PreviewServer, gear, stats_of

from mlgg_lab_common.search.problem import SearchProblem
from total_war_lab.search_cli import open_total_war_search
from total_war_lab.search_config import load_search_config


@pytest.fixture
def api():
    with respx.mock:
        yield PreviewServer().serve()


def written(tmp_path):
    return json.loads((tmp_path / "predictions/p1/opponents.json").read_text(encoding="utf-8"))


def order_of(opponent):
    return [f["units"][0]["unitDefinitionId"][-1] for f in opponent["formations"]]


def test_the_previous_lineup_and_its_orders_become_weighted_opponents(tmp_path, api):
    summary = predict(tmp_path)

    opponents = {o["id"]: o for o in written(tmp_path)["opponents"]}
    assert {name: "".join(order_of(o)) for name, o in opponents.items()} == {
        "same": "EFB",
        "moved-132": "EBF",
        "moved-213": "FEB",
        "moved-231": "FBE",
        "moved-312": "BEF",
        "moved-321": "BFE",
    }
    assert opponents["same"]["weight"] == 3
    # 並べ替えの重みは、出た並びで等分する。
    assert opponents["moved-213"]["weight"] == pytest.approx(0.4)
    assert summary["opponentsFile"] == str(tmp_path / "predictions/p1/opponents.json")


def test_every_opponent_carries_the_training_that_was_seen(tmp_path, api):
    predict(tmp_path)

    for opponent in written(tmp_path)["opponents"]:
        for formation in opponent["formations"]:
            assert formation["academyLevels"] == {"unitTypes": {}, "attributes": {}}
            [unit] = formation["units"]
            if unit["unitDefinitionId"] == "UNIT_E":
                training = {k: unit[k] for k in ("level", "gears", "module")}
                value = stats_of(unit | {"enhancement": training}, memories=["MEM_Y"])["attack"]
                assert value == pytest.approx(FIRST["units"][0]["stats"]["attack"], abs=1)
            assert unit["level"] == 260


def test_what_was_seen_and_what_was_filled_are_kept_apart(tmp_path, api):
    predict(tmp_path)
    document = written(tmp_path)

    units = document["prediction"]["units"]
    assert units["UNIT_E"]["source"] == "r1 の編成1"
    assert units["UNIT_E"]["observed"] == FIRST["units"][0]["stats"]
    assert units["UNIT_E"]["assumed"] == []
    [reproduced] = units["UNIT_E"]["reproduced"]
    assert reproduced["opponentIds"] == [opponent["id"] for opponent in document["opponents"]]
    assert reproduced["stats"] == pytest.approx(units["UNIT_E"]["observed"], abs=1)
    assert units["UNIT_F"]["reproduced"] == []
    assert "source" not in units["UNIT_F"]
    assert "actionSpeed" in units["UNIT_F"]["assumed"]
    assert any("UNIT_F" in warning for warning in document["warnings"])
    assert document["prediction"]["records"] == ["r1"]


def test_the_latest_match_is_the_previous_one_unless_a_record_is_named(tmp_path, api):
    late = rival_record(THIRD, date="2027-01-06", round=2)
    records = {"z": MATCH, "a": late}
    same = {"id": "same", "kind": "previous"}
    old = {"id": "old", "kind": "previous", "record": "z"}

    predict(tmp_path, records=records, scenarios=[same, old])

    assert [order_of(o) for o in written(tmp_path)["opponents"]] == [["B"], ["E", "F", "B"]]


def test_the_orders_can_be_chosen(tmp_path, api):
    moved = {"id": "moved", "kind": "reordered", "orders": [[2, 1, 3]]}
    predict(tmp_path, scenarios=[moved])
    [opponent] = written(tmp_path)["opponents"]
    assert (opponent["id"], opponent["weight"]) == ("moved-213", 1)


@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"scenarios": [{"id": "a", "kind": "reordered", "orders": [[1, 1, 2]]}]}, "1, 1, 2"),
        ({"scenarios": [{"id": "a", "kind": "reordered", "orders": [[1, 2, 3]]}]}, "1, 2, 3"),
        ({"scenarios": [{"id": "a", "kind": "previous"}] * 2}, "重複"),
        ({"scenarios": []}, "scenarios"),
        ({"scenarios": [{"id": "a", "kind": "previous", "record": "nope"}]}, "nope"),
        ({"player": "nobody"}, "nobody"),
        ({"scenarios": [{"id": "a", "kind": "formations"}]}, "formations"),
        ({"pool": {"units": ["UNIT_NOPE"]}}, "UNIT_NOPE"),
        ({"pool": {"memories": ["MEM_NOPE"]}}, "MEM_NOPE"),
        ({"searches": [{"id": "x"}]}, "against"),
        ({"searches": [{"id": "x", "against": "me", "opponents": [
            {"id": "o", "formations": [{"library": "weak"}]}]}]}, "against"),
        ({"searches": [{"id": "../x", "against": "me"}]}, "id"),
    ],
)  # fmt: skip
def test_a_setting_that_cannot_be_predicted_is_refused(tmp_path, api, changes, reason):
    assert reason in predict(tmp_path, code=1, **changes)
    assert not (tmp_path / "predictions").exists()


def test_a_single_formation_cannot_be_reordered(tmp_path, api):
    message = predict(tmp_path, records={"r1": rival_record(FIRST)}, code=1)
    assert "並べ替え" in message


def test_the_first_round_uses_written_lineups_at_the_expected_level(tmp_path, api):
    message = predict(
        tmp_path,
        records={},
        level=280,
        assumptions={"gears": [gear("ACTION_SPEED")]},
        scenarios=[{"id": "typical", "kind": "formations", "formations": [{"library": "rival"}]}],
    )

    [opponent] = written(tmp_path)["opponents"]
    [unit] = opponent["formations"][0]["units"]
    assert (unit["unitDefinitionId"], unit["level"]) == ("UNIT_E", 280)
    assert unit["gears"] == [gear("ACTION_SPEED")]
    assert opponent["formations"][0]["memoryDefinitionIds"] == ["MEM_Y"]
    assert any("対戦記録が無い" in warning for warning in message["warnings"])


def test_a_written_gear_wins_over_the_estimate(tmp_path, api):
    write_prediction(tmp_path)
    body = {"units": [FORMATIONS["rival"]["units"][0] | {"gears": [gear("DEFENSE")]}]}
    (tmp_path / "formations/special.yaml").write_text(yaml.safe_dump(body), encoding="utf-8")
    predict(
        tmp_path,
        scenarios=[
            {"id": "special", "kind": "formations", "formations": [{"library": "special"}]},
            {"id": "same", "kind": "previous"},
        ],
    )
    special, same = written(tmp_path)["opponents"]
    assert special["formations"][0]["units"][0]["gears"] == [gear("DEFENSE")]
    assert same["formations"][0]["units"][0]["gears"] == [gear("ACTION_SPEED")]


def test_a_prediction_is_never_overwritten(tmp_path, api):
    predict(tmp_path)
    before = written(tmp_path)
    assert "上書きしない" in predict(tmp_path, code=1, level=300)
    assert written(tmp_path) == before


def test_dry_run_writes_nothing(tmp_path, api):
    summary = predict(tmp_path, "--dry-run")
    assert summary["opponents"][0]["id"] == "same"
    assert not (tmp_path / "predictions").exists()


def test_the_prediction_can_be_searched_against_as_it_is(tmp_path, api):
    predict(tmp_path)
    server = serve(WinServer({"UNIT_A": 5, "UNIT_B": 1, "UNIT_E": 3, "UNIT_F": 9}))
    config = write_config(tmp_path, opponents=None, opponentsFile="predictions/p1/opponents.json")

    directory = invoke("search", "init", config, "--id", "s")["searchDir"]
    invoke("search", "round", directory, "-", payload={
        "id": "r1", "candidateIds": ["team"], "runs": 2,
    })  # fmt: skip
    result = invoke("compare", directory, "--baseline", "team", "--format", "json")

    assert len(result["opponents"]) == 6
    # 自分の先頭は UNIT_A（5）。UNIT_F が先頭の2通り（重み0.4ずつ）にだけ負ける。
    assert result["baselineWinRate"] == pytest.approx(1 - 0.8 / 5)
    assert server.executed_runs == 2 * 6 * 2
    provenance = saved_problem(directory).provenance
    assert any("UNIT_F" in warning for warning in provenance.warnings)
    assert "OPPONENTS_FILE" in [source.role for source in provenance.sources]


def test_the_file_is_added_to_the_written_opponents(tmp_path, api):
    predict(tmp_path, scenarios=[{"id": "same", "kind": "previous"}])
    serve(WinServer({}))
    weak = {"id": "weak", "formations": [{"library": "weak"}]}
    file = "predictions/p1/opponents.json"
    config = write_config(tmp_path, opponents=[weak], opponentsFile=file)
    directory = Path(invoke("search", "init", config, "--id", "s")["searchDir"])
    assert directory.is_dir()

    clash = write_config(tmp_path, opponents=[weak | {"id": "same"}], opponentsFile=file)
    result = run("search", "init", clash, "--id", "t")
    assert (result.exit_code, "same" in result.stderr) == (1, True), result.stderr
    missing = write_config(tmp_path, opponents=None)
    assert "opponents" in run("search", "init", missing, "--id", "u").stderr


def test_an_unreadable_opponents_file_is_refused(tmp_path, api):
    serve(WinServer({}))
    config = write_config(tmp_path, opponents=None, opponentsFile="broken.json")
    for text in ("{", '{"schemaVersion": 2, "opponents": []}', "[]"):
        (tmp_path / "broken.json").write_text(text, encoding="utf-8")
        result = run("search", "init", config, "--id", "s")
        assert (result.exit_code, "broken.json" in result.stderr) == (1, True), result.output


def test_the_other_side_can_search_against_our_previous_lineup(tmp_path, api):
    summary = predict(
        tmp_path,
        pool={"units": ["UNIT_C"], "memories": ["MEM_X"]},
        searches=[{"id": "counter", "against": "me"}],
    )
    [path] = summary["searchConfigs"]
    config = load_search_config(Path(path))
    assert config.space.unit_pool == ["UNIT_E", "UNIT_F", "UNIT_B", "UNIT_C"]
    assert config.space.memory_pool == ["MEM_Y", "MEM_X"]

    serve(WinServer({"UNIT_E": 1, "UNIT_A": 5}))
    directory = invoke("search", "init", path, "--id", "s")["searchDir"]
    assert Path(directory).parent == tmp_path / "searches"
    invoke("search", "round", directory, "-", payload={
        "id": "r1", "candidateIds": ["previous"], "runs": 2,
    })  # fmt: skip
    result = invoke("compare", directory, "--baseline", "previous", "--format", "json")
    assert [o["id"] for o in result["opponents"]] == ["me"]
    assert result["baselineWinRate"] == 0
    # 相手の側の育成は、予測した相手と同じ。
    problem = saved_problem(directory)
    trained = problem.training.units["UNIT_E"]
    first = written(tmp_path)["opponents"][0]["formations"][0]["units"][0]
    assert trained.model_dump(mode="json", by_alias=True, exclude_none=True) == {
        # 既定のランク（LR+5）は、手持ちデータを通ると明示される。
        "rank": 5
    } | {k: first[k] for k in ("level", "gears", "module")}


def saved_problem(directory) -> SearchProblem:
    with open_total_war_search(Path(directory)) as store:
        return store.load_problem()


def test_our_side_of_the_counter_search_uses_our_player_data(tmp_path, api):
    write_prediction(tmp_path)
    write_config(tmp_path)  # own.json: UNIT_A は300レベルで速度ギア1個
    predict(tmp_path, searches=[{"id": "counter", "against": "me", "playerData": "own.json"}])
    text = (tmp_path / "predictions/p1/searches/counter-opponents.json").read_text("utf-8")
    [me] = json.loads(text)["opponents"]
    [unit] = me["formations"][0]["units"]
    assert (unit["level"], len(unit["gears"])) == (300, 1)


def test_the_best_lineup_can_be_searched_against_typical_opponents(tmp_path, api):
    typical = {"id": "typical", "formations": [{"library": "weak"}]}
    summary = predict(tmp_path, searches=[{"id": "best", "opponents": [typical]}])
    [path] = summary["searchConfigs"]
    text = Path(path).with_name("best-opponents.json").read_text("utf-8")
    [opponent] = json.loads(text)["opponents"]
    assert opponent["id"] == "typical"


def test_names_that_become_the_same_opponent_are_refused(tmp_path, api):
    moved = {"id": "moved", "kind": "reordered", "orders": [[2, 1, 3]]}
    clash = {"id": "moved-213", "kind": "previous"}
    assert "moved-213" in predict(tmp_path, code=1, scenarios=[moved, clash])


def test_a_written_module_reaches_the_other_side_in_the_same_unit(tmp_path, api):
    # 手持ちデータは割合をパーセントで持つ。
    module = {"attack": {"fixed": 5000, "ratio": 0.12}}
    # 使ったメモリーが1つも無ければ、入れ替えるメモリーも無い。
    summary = predict(
        tmp_path,
        records={"r1": rival_record(THIRD)},
        training={"UNIT_B": {"module": module}},
        scenarios=[{"id": "same", "kind": "previous"}],
        searches=[{"id": "best", "opponents": [
            {"id": "typical", "formations": [{"library": "weak"}]}]}],
    )  # fmt: skip
    serve(WinServer({}))
    directory = invoke("search", "init", summary["searchConfigs"][0], "--id", "s")["searchDir"]

    trained = saved_problem(directory).training.units["UNIT_B"]
    assert trained.module.model_dump(exclude_none=True) == module


def test_a_written_gear_is_checked_with_the_stats_that_were_seen(tmp_path, api):
    """探索が使う育成での能力値と、見えた値との差を、相手ごとに残す。"""
    write_prediction(tmp_path)
    place = FIRST["units"][0]["position"]
    for name, stat in (("slow", "DEFENSE"), ("slower", "MAXIMUM_HP")):
        body = {"units": [{"unitDefinitionId": "UNIT_E", "position": place,
                           "gears": [gear(stat)]}]}  # fmt: skip
        (tmp_path / f"formations/{name}.yaml").write_text(yaml.safe_dump(body), encoding="utf-8")

    def scenario(name):
        return {"id": name, "kind": "formations", "formations": [{"library": name}]}

    predict(
        tmp_path,
        scenarios=[
            {"id": "same", "kind": "previous"},
            scenario("slow"),
            scenario("slow") | {"id": "again"},
            scenario("slower"),
        ],
    )

    document = written(tmp_path)
    basis = document["prediction"]["units"]["UNIT_E"]
    by_opponent = {tuple(r["opponentIds"]): r["stats"] for r in basis["reproduced"]}
    assert list(by_opponent) == [("same",), ("slow", "again"), ("slower",)]
    seen_speed = basis["observed"]["actionSpeed"]
    assert by_opponent["same",]["actionSpeed"] == pytest.approx(seen_speed, abs=1)
    # 書いたギアに速度は無いので、7%遅い。
    assert by_opponent["slow", "again"]["actionSpeed"] == pytest.approx(seen_speed / 1.07, abs=1)
    assert by_opponent["slower",]["maximumHp"] > basis["observed"]["maximumHp"] + 1000
    speed = [w for w in document["warnings"] if "UNIT_E" in w and "行動速度" in w]
    assert [("slow・again" in w, "slower" in w) for w in speed] == [(True, False), (False, True)]


def test_a_unit_used_only_with_written_gears_shows_only_those(tmp_path, api):
    write_prediction(tmp_path)
    body = {"units": [{k: v for k, v in FIRST["units"][0].items() if k != "stats"}
                      | {"gears": [gear("ACTION_SPEED")]}]}  # fmt: skip
    (tmp_path / "formations/exact.yaml").write_text(yaml.safe_dump(body), encoding="utf-8")
    predict(
        tmp_path,
        scenarios=[{"id": "exact", "kind": "formations", "formations": [{"library": "exact"}]}],
    )
    document = written(tmp_path)
    [only] = document["prediction"]["units"]["UNIT_E"]["reproduced"]
    assert only["opponentIds"] == ["exact"]
    assert only["stats"] == pytest.approx(FIRST["units"][0]["stats"], abs=1)
    assert not [w for w in document["warnings"] if "になる" in w]
