"""`total-war-lab opponent check`・`history`: 予測と、実際に出てきた編成を比べる。"""

import json

import pytest
import respx
from total_war_prediction import FIRST, SECOND, THIRD, predict, rival_record
from total_war_records import lineup, seen, write_records
from total_war_search import run
from total_war_stats import PreviewServer

NEXT = {"date": "2027-01-06", "round": 2}


@pytest.fixture
def api():
    with respx.mock:
        yield PreviewServer().serve()


def check(tmp_path, record="r2", *flags, code=0, prediction="p1"):
    result = run(
        "opponent", "check", tmp_path / "predictions" / prediction, "--record", record,
        "--records-dir", tmp_path / "records", *flags,
    )  # fmt: skip
    assert result.exit_code == code, (result.output, result.exception)
    return json.loads(result.stdout) if code == 0 else result.stderr


def after(tmp_path, *formations, **changes):
    """r1 から予測した後に、r2 で実際の編成が分かった。"""
    predict(tmp_path, **changes)
    write_records(tmp_path / "records", r2=rival_record(*formations, **NEXT))


def rates(result):
    names = ("sameFormations", "sameOrder", "exact", "units", "slots", "memories")
    return {name: result["overall"][name] for name in names}


def test_the_same_lineup_scores_the_weight_of_the_scenario_that_said_so(tmp_path, api):
    after(tmp_path, FIRST, SECOND, THIRD)
    result = check(tmp_path)

    # same の重み3と moved の重み2。並べ替えた5通りも、3つの編成そのものは当たっている。
    assert rates(result) == pytest.approx(
        {
            "sameFormations": 1,
            "sameOrder": 0.6,
            "exact": 0.6,
            "units": 1,
            # 132・213・321 は1つ、231・312 は1つも番号が合わない。
            "slots": 0.6 + 0.08 * 3 / 3,
            "memories": 1,
        }
    )
    by_id = {scenario["id"]: scenario for scenario in result["scenarios"]}
    assert (by_id["same"]["sameOrder"], by_id["moved"]["sameOrder"]) == (1, 0)
    assert (by_id["same"]["weight"], by_id["moved"]["weight"]) == pytest.approx((0.6, 0.4))
    assert result["closest"]["opponentId"] == "same"


def test_a_changed_position_is_not_exact(tmp_path, api):
    after(tmp_path, FIRST, lineup(seen("UNIT_F")), THIRD)
    overall = check(tmp_path)["overall"]
    assert (overall["sameOrder"], overall["exact"]) == (pytest.approx(0.6), 0)


def test_a_changed_memory_is_not_exact(tmp_path, api):
    after(tmp_path, FIRST, SECOND, lineup(seen("UNIT_B"), memories=["MEM_X"]))
    overall = check(tmp_path)["overall"]
    assert (overall["sameOrder"], overall["exact"]) == (pytest.approx(0.6), 0)
    # 実際のメモリーは MEM_Y と MEM_X。
    assert overall["memories"] == 0.5


def test_new_units_lower_the_unit_rate_and_are_named(tmp_path, api):
    after(tmp_path, lineup(seen("UNIT_C")), FIRST)
    result = check(tmp_path)
    assert (result["overall"]["units"], result["overall"]["sameFormations"]) == (0.5, 0)
    assert result["unexpectedUnits"] == ["UNIT_C"]


def test_the_result_is_saved_next_to_the_prediction_and_listed(tmp_path, api):
    after(tmp_path, FIRST, SECOND, THIRD)
    result = check(tmp_path)
    saved = json.loads((tmp_path / "predictions/p1/result.json").read_text("utf-8"))
    assert saved == result
    # 同じ記録なら、何度比べても同じ。
    assert check(tmp_path) == result

    history = run("opponent", "history", "--predictions-dir", tmp_path / "predictions",
                  "--format", "json")  # fmt: skip
    found = json.loads(history.stdout)
    [entry] = found["predictions"]
    assert (entry["id"], entry["record"], entry["player"]) == ("p1", "r2", "rival")
    assert found["average"] == {k: pytest.approx(v) for k, v in rates(result).items()}
    kinds = {scenario["kind"]: scenario for scenario in found["byKind"]}
    assert (kinds["previous"]["sameOrder"], kinds["reordered"]["sameOrder"]) == (1, 0)
    table = run("opponent", "history", "--predictions-dir", tmp_path / "predictions")
    assert "p1" in table.stdout


def test_an_unchecked_prediction_is_listed_as_waiting(tmp_path, api):
    predict(tmp_path)
    result = run("opponent", "history", "--predictions-dir", tmp_path / "predictions",
                 "--format", "json")  # fmt: skip
    found = json.loads(result.stdout)
    assert (found["predictions"][0]["record"], found["average"]) == (None, None)


def test_a_record_the_prediction_already_knew_cannot_grade_it(tmp_path, api):
    after(tmp_path, FIRST)
    assert "r1" in check(tmp_path, "r1", code=1)
    assert not (tmp_path / "predictions/p1/result.json").exists()


def test_a_record_without_the_player_cannot_grade_it(tmp_path, api):
    predict(tmp_path)
    other = rival_record(FIRST, **NEXT)
    other["sides"][1]["player"], other["winner"] = "third", None
    write_records(tmp_path / "records", r2=other)
    assert "rival" in check(tmp_path, code=1)
    assert "nope" in check(tmp_path, "nope", code=1)


def test_a_graded_prediction_is_not_graded_by_another_match(tmp_path, api):
    after(tmp_path, FIRST)
    before = check(tmp_path)
    write_records(tmp_path / "records", r3=rival_record(SECOND, date="2027-01-07", round=3))
    assert "r2" in check(tmp_path, "r3", code=1)
    assert json.loads((tmp_path / "predictions/p1/result.json").read_text("utf-8")) == before
