"""立案AI同士の対戦: 条件をそろえて案を集め、総当たりで採点する。"""

import copy
import json
import shutil
from itertools import product
from math import prod

import pytest
import respx
from total_war_league import (
    CONFIG,
    PLANS,
    open_league,
    search_dir,
    submit,
    submit_all,
    write_guide,
    write_league,
)
from total_war_search import CATALOG, URL, FightServer, WinServer, invoke, run, serve, serve_replays
from total_war_search import CONFIG as SEARCH

from mlgg_lab_common.experiments.layout import open_search
from mlgg_lab_common.inputs.catalog import CATALOG_PATH
from mlgg_lab_common.models import ConfigError
from total_war_lab.league_report import SIGNIFICANCE, chance_without_difference

# 1番手: UNIT_B（swapped）> UNIT_D（other）> UNIT_A（team）。
STRONG = {"UNIT_A": 1, "UNIT_B": 9, "UNIT_D": 5, "UNIT_E": 4, "UNIT_F": 0}


@pytest.fixture
def api():
    with respx.mock:
        yield


def refused(*args):
    result = run(*args)
    assert result.exit_code == 1, (result.output, result.exception)
    return result.stderr


def problem_of(directory):
    with open_search(directory) as store:
        return store.load_problem()


def test_every_participant_gets_the_same_search(tmp_path, api):
    serve(WinServer(STRONG))

    league = open_league(tmp_path)

    same = [problem_of(search_dir(league, "r1", who)) for who in ("fast", "wall", "blind")]
    assert same[0] == same[1] == same[2]
    # 同じ条件の回でも、立案に使う seed は変える。同じだと、回を重ねても同じ運で案を選ぶ。
    other = problem_of(search_dir(league, "r2", "fast"))
    seeds = [
        (
            p.execution.candidate_seed,
            p.execution.battle_seed,
            p.method.settings["trials"]["confirmationSeed"],
        )
        for p in (same[0], other)
    ]
    assert len({seed for found in seeds for seed in found}) == 6
    assert other.space == same[0].space
    status = invoke("league", "status", league)
    assert status["rounds"][0]["participants"][0] == {
        "id": "fast",
        "account": None,
        "searchDir": str(search_dir(league, "r1", "fast")),
        "knowledge": str(league / "guides" / "fast" / "knowledge.md"),
        "strategy": str(league / "guides" / "fast" / "strategies" / "speed.md"),
        "submittedBattles": 0,
        "budget": 2000,
        "submitted": False,
    }
    blind = status["rounds"][0]["participants"][2]
    assert (blind["knowledge"], blind["strategy"]) == (None, None)


def test_the_guide_is_frozen_when_the_league_starts(tmp_path, api):
    serve(WinServer(STRONG))
    league = open_league(tmp_path)

    write_guide(tmp_path / "guide", knowledge="# 書き換えた知識\n")

    assert "速い側" in (league / "guides" / "fast" / "knowledge.md").read_text()


def test_a_renamed_strategy_is_another_guide(tmp_path, api):
    serve(WinServer(STRONG))
    other = write_guide(tmp_path / "other")
    (other / "strategies" / "absorb.md").rename(other / "strategies" / "wait.md")
    seats = [{"id": "a", "guide": "guide"}, {"id": "b", "guide": "guide"}]

    league = open_league(tmp_path, participants=[*seats, {"id": "c", "guide": "other"}])

    seats = json.loads((league / "league.json").read_text())["participants"]
    first, same, renamed = (seat["guideDigest"] for seat in seats)
    assert first == same != renamed


def test_a_league_that_could_not_be_finished_leaves_nothing(tmp_path, api, monkeypatch):
    serve(WinServer(STRONG))
    path = write_league(tmp_path)

    def fail(store):
        raise ConfigError("止まった")

    monkeypatch.setattr("total_war_lab.league_store.ensure_start_labels", fail)

    assert "止まった" in refused("league", "init", path)
    assert list((tmp_path / "leagues").iterdir()) == []


@pytest.mark.parametrize(
    ("changes", "message"),
    [
        ({"participants": CONFIG["participants"][:1]}, "at least 2"),
        ({"participants": [{"id": "a"}, {"id": "A"}]}, "participants: 同じものがある"),
        ({"rounds": [CONFIG["rounds"][0]] * 2}, "rounds: 同じものがある"),
        ({"participants": [{"id": "a", "strategy": "speed"}, {"id": "b"}]}, "guide も書く"),
        (
            {"participants": [{"id": "a", "guide": "guide", "strategy": "none"}, {"id": "b"}]},
            "作戦 none",
        ),
        ({"participants": [{"id": "a", "guide": "nowhere"}, {"id": "b"}]}, "knowledge.md"),
        ({"id": "../x"}, "id"),
    ],
)
def test_a_wrong_condition_stops_before_anything_is_made(tmp_path, api, changes, message):
    serve(WinServer(STRONG))

    assert message in refused("league", "init", write_league(tmp_path, **changes))

    assert not (tmp_path / "leagues").exists() or not list((tmp_path / "leagues").iterdir())


def test_a_league_is_not_overwritten(tmp_path, api):
    serve(WinServer(STRONG))
    open_league(tmp_path)

    assert "既にある" in refused("league", "init", tmp_path / "league.yaml")


def test_rounds_on_different_servers_are_refused(tmp_path, api):
    serve(WinServer(STRONG))
    path = write_league(
        tmp_path,
        rounds=[{"id": "r1", "search": "evaluation.yaml"}, {"id": "r2", "search": "second.yaml"}],
    )
    text = (tmp_path / "evaluation.yaml").read_text()
    (tmp_path / "second.yaml").write_text(text.replace("localhost:3000", "localhost:3001"))

    assert "execution.api" in refused("league", "init", path)


def test_a_submission_is_not_shown_to_anyone(tmp_path, api):
    serve(WinServer(STRONG))
    league = open_league(tmp_path)
    invoke("search", "propose", search_dir(league, "r1", "fast"), "-", payload=PLANS)

    found = submit(league, "r1", "fast", "swapped")

    assert found["waiting"] == ["r1/wall", "r1/blind", "r2/fast", "r2/wall", "r2/blind"]
    status = run("league", "status", league).stdout
    assert json.loads(status)["rounds"][0]["participants"][0]["submitted"] is True
    # 注意は、全員が知っている条件のもの。
    rounds = [{k: v for k, v in r.items() if k != "warnings"} for r in json.loads(status)["rounds"]]
    for text in (json.dumps(found), json.dumps(rounds)):
        assert "UNIT_" not in text and "swapped" not in text and "c-" not in text


def test_a_submission_can_be_replaced_only_on_purpose(tmp_path, api):
    serve(WinServer(STRONG))
    league = open_league(tmp_path)
    submit(league, "r1", "fast", "team")

    assert "--replace" in submit(league, "r1", "fast", "team", code=1)
    submit(league, "r1", "fast", "team", "--replace")


def test_the_reason_of_a_plan_is_shown_only_after_the_scoring(tmp_path, api):
    serve(WinServer(STRONG))
    league = submit_all(open_league(tmp_path))

    found = submit(league, "r1", "fast", "swapped", "--replace", "--reason", "先に動く")

    assert "先に動く" not in json.dumps(found, ensure_ascii=False)
    assert "先に動く" not in run("league", "status", league).stdout
    score(league)
    plans = {(p["round"], p["participant"]): p for p in shown(league)["plans"]}
    assert len(plans) == 6
    assert plans["r1", "fast"]["reason"] == "先に動く"
    assert plans["r2", "fast"]["reason"] is None
    lead, _ = plans["r1", "fast"]["formations"]
    assert [u["unitDefinitionId"] for u in lead["units"]] == ["UNIT_B", "UNIT_C"]
    assert lead["units"][1]["position"] == {"column": 0, "row": "REAR"}
    assert lead["memoryDefinitionIds"] == []
    assert "先に動く" in run("league", "show", league).stdout


def test_a_search_with_other_conditions_cannot_submit(tmp_path, api):
    serve(WinServer(STRONG))
    league = open_league(tmp_path)
    richer = invoke("search", "init", tmp_path / "evaluation.yaml", "--id", "mine")["searchDir"]
    target = search_dir(league, "r1", "fast")
    shutil.rmtree(target)
    shutil.copytree(richer, target)

    assert "条件が違う" in submit(league, "r1", "fast", "team", code=1)


@pytest.mark.parametrize(
    ("where", "message"),
    [(("r9", "fast", "team"), "r9"), (("r1", "who", "team"), "who"), (("r1", "fast", "x"), "x")],
)
def test_an_unknown_name_cannot_submit(tmp_path, api, where, message):
    serve(WinServer(STRONG))

    assert message in submit(open_league(tmp_path), *where, code=1)


def score(league, *flags, code=0):
    result = run("league", "score", league, *flags)
    assert result.exit_code == code, (result.output, result.exception)
    return result.stderr


def shown(league):
    return invoke("league", "show", league, "--format", "json")


def test_nothing_is_scored_until_everyone_has_submitted(tmp_path, api):
    server = serve(WinServer(STRONG))
    league = open_league(tmp_path)
    submit(league, "r1", "fast", "team")

    message = score(league, code=1)

    assert "r1/wall" in message and "r2/blind" in message and "r1/fast" not in message
    assert server.requests == []
    assert "全員が提出していない" in refused("league", "show", league)
    submit_all(league, rounds=("r2",))
    for who in ("wall", "blind"):
        submit(league, "r1", who, "team")
    assert "league score" in refused("league", "show", league)


def test_every_pair_is_fought_from_both_sides_on_a_seed_nobody_planned_with(tmp_path, api):
    server = serve(WinServer(STRONG))
    league = submit_all(open_league(tmp_path))
    planned = {
        seed
        for round_id in ("r1", "r2")
        for problem in [problem_of(search_dir(league, round_id, "fast"))]
        for seed in (
            problem.execution.battle_seed,
            problem.method.settings["trials"]["confirmationSeed"],
        )
    }

    score(league)

    # 同じ案が続いても同じ運を2度数えないように、回ごとに変える。
    seeds = {request["seed"] for request in server.requests}
    assert len(seeds) == 2 and not seeds & planned
    leads = {
        tuple(
            case[side][0]["units"][0]["unitDefinitionId"][-1]
            for side in ("allyFormations", "enemyFormations")
        )
        for request in server.requests
        for case in request["cases"]
    }
    assert leads == {("A", "B"), ("B", "A"), ("A", "D"), ("D", "A"), ("B", "D"), ("D", "B")}
    # 3組 × 両陣営 × 8試行 × 2回。
    assert server.executed_runs == 96
    # 自分の育成で戦う。
    sent = server.requests[0]["cases"][0]["allyFormations"][0]["enhancement"]
    assert sent["academyLevels"]["attributes"]["SHY"] == 40


def test_the_seed_of_the_scoring_is_not_known_before(tmp_path, api):
    seeds = []
    for name in ("a", "b"):
        server = serve(WinServer(STRONG))
        (tmp_path / name).mkdir()
        score(submit_all(open_league(tmp_path / name)))
        seeds.append(server.requests[0]["seed"])

    assert seeds[0] != seeds[1]


def test_a_stopped_scoring_goes_on_with_the_same_seed(tmp_path, api):
    server = serve(WinServer(STRONG, script=["ok", "interrupt"]))
    league = submit_all(open_league(tmp_path))

    assert "続きから" in score(league, code=130)
    assert "採点が終わっていない" in refused("league", "show", league)
    assert "採点を始めた" in submit(league, "r1", "fast", "team", "--replace", code=1)
    score(league)

    # 中断した2つ目の要求だけを送り直す。
    assert [r["seed"] for r in server.requests[1:]] == [server.requests[1]["seed"]] * 2
    assert len(server.requests) == 3
    assert [row["id"] for row in shown(league)["standings"]] == ["fast", "wall", "blind"]


def test_the_dry_run_only_counts(tmp_path, api):
    server = serve(WinServer(STRONG))
    league = submit_all(open_league(tmp_path))

    assert "96 戦" in score(league, "--dry-run")

    assert server.requests == [] and not (league / "scoring").exists()


def test_a_changed_catalog_needs_a_new_scoring(tmp_path, api):
    server = serve(WinServer(STRONG))
    league = submit_all(open_league(tmp_path))
    score(league)
    before = shown(league)["seeds"]
    server.engine_revision = "eng-2"

    score(league, "--new-scoring")

    found = shown(league)
    assert found["version"]["engineRevision"] == "eng-2"
    assert set(found["seeds"].values()).isdisjoint(before.values())
    assert server.executed_runs == 192
    score(league, "--new-scoring")
    assert sorted(p.name for p in (league / "scoring").iterdir()) == ["0001", "0002", "0003"]
    # 終わっていれば、もう送らない。
    score(league)
    assert server.executed_runs == 288


def test_the_rounds_are_scored_on_one_engine(tmp_path, api):
    server = serve(WinServer(STRONG, script=["ok", ("engine", "eng-2")]))
    league = submit_all(open_league(tmp_path))

    result = run("league", "score", league)

    assert result.exit_code not in (0, 1)
    assert "--new-scoring" in result.stderr
    score(league, "--new-scoring")
    assert shown(league)["version"]["engineRevision"] == "eng-2"
    assert server.engine_revision == "eng-2"


def test_a_scoring_stopped_inside_a_round_is_not_shown(tmp_path, api):
    execution = copy.deepcopy(SEARCH["execution"])
    execution["api"]["maxRunsPerRequest"] = 8
    serve(WinServer(STRONG, script=["ok"] * 7 + ["interrupt"]))
    league = submit_all(open_league(tmp_path, search={"execution": execution}))
    score(league, code=130)

    assert "採点が終わっていない" in refused("league", "show", league)

    manifest = json.loads((league / "scoring/0001/r2/manifest.json").read_text())
    assert manifest["counters"]["completedTrials"] == 8


def test_a_catalog_changed_since_the_planning_needs_a_word(tmp_path, api):
    server = serve(WinServer(STRONG))
    league = submit_all(open_league(tmp_path))
    changed = CATALOG.model_copy(update={"catalog_revision": "test-2"})
    respx.get(URL + CATALOG_PATH).respond(200, json=changed.model_dump(mode="json", by_alias=True))
    server.catalog_revision = "test-2"

    message = score(league, code=1)

    assert "test → test-2" in message and not (league / "scoring").exists()
    score(league, "--new-scoring")
    assert shown(league)["version"]["catalogRevision"] == "test-2"


def test_two_same_plans_are_even(tmp_path, api):
    server = serve(WinServer(STRONG))
    league = submit_all(open_league(tmp_path), dict.fromkeys(("fast", "wall", "blind"), "team"))

    score(league)

    assert {row["score"]["value"] for row in shown(league)["standings"]} == {0.5}
    # 送る中身が同じ対戦は1度だけ評価する。
    assert server.executed_runs == 16


def test_the_ranking_the_strategies_and_the_losses(tmp_path, api):
    serve(WinServer(STRONG))
    # fast は2回目に、いちばん弱い案を出す（blind と同じ案になる）。
    choices = {"fast": ("swapped", "team"), "wall": "other", "blind": "team"}
    league = submit_all(open_league(tmp_path), choices)
    score(league)

    found = shown(league)

    rows = {row["id"]: row for row in found["standings"]}
    assert [row["id"] for row in found["standings"]] == ["wall", "fast", "blind"]
    assert [r["score"] for r in rows["fast"]["rounds"]] == [1.0, 0.25]
    assert [r["score"] for r in rows["wall"]["rounds"]] == [0.5, 1.0]
    assert [r["score"] for r in rows["blind"]["rounds"]] == [0.0, 0.25]
    assert rows["wall"]["score"]["value"] == 0.75
    assert (rows["fast"]["wins"], rows["fast"]["losses"], rows["fast"]["even"]) == (2, 1, 1)
    assert (rows["fast"]["strategy"], rows["fast"]["planner"]) == ("speed", "ai-1")
    # 区間は回をまたいだばらつきから求める。2回だけでは広い。
    low, high = rows["wall"]["score"]["confidenceInterval95"]
    assert low < 0.5 < high
    strategies = {row["strategy"]: row["score"]["value"] for row in found["strategies"]}
    assert strategies == {"absorb": 0.75, "speed": 0.625, None: 0.125}
    pair = next(
        m for m in found["matchups"] if (m["participant"], m["opponent"]) == ("fast", "wall")
    )
    assert [r["winRate"]["value"] for r in pair["rounds"]] == [1.0, 0.0]
    assert [r["result"] for r in pair["rounds"]] == ["WIN", "LOSE"]
    assert pair["winRate"] == 0.5
    assert [(m["round"], m["participant"], m["opponent"]) for m in found["losses"]] == [
        ("r1", "blind", "fast"),
        ("r1", "blind", "wall"),
        ("r1", "wall", "fast"),
        ("r2", "blind", "wall"),
        ("r2", "fast", "wall"),
    ]


def test_a_strategy_is_not_measured_against_itself(tmp_path, api):
    serve(WinServer(STRONG))
    seats = [
        {"id": "fast", "guide": "guide", "strategy": "speed"},
        {"id": "also", "guide": "guide", "strategy": "speed"},
        {"id": "blind"},
    ]
    choices = {"fast": "swapped", "also": "other", "blind": "team"}
    league = submit_all(open_league(tmp_path, participants=seats), choices)
    score(league)

    strategies = {row["strategy"]: row for row in shown(league)["strategies"]}

    assert strategies["speed"]["score"]["value"] == 1.0
    assert strategies["speed"]["participants"] == ["fast", "also"]


def test_planning_on_another_engine_is_noted(tmp_path, api):
    server = serve(WinServer(STRONG))
    league = open_league(tmp_path)
    command = {"id": "p1", "candidateIds": ["team"], "runs": 2}
    invoke("search", "round", search_dir(league, "r1", "fast"), "-", payload=command)
    submit_all(league)
    server.engine_revision = "eng-2"
    score(league)

    found = shown(league)

    [note] = found["notes"]
    assert "fast" in note and "eng-1" in note
    [row] = [row for row in found["standings"] if row["id"] == "fast"]
    assert [r["submittedBattles"] for r in row["rounds"]] == [8, 0]


def test_the_tables_show_the_same_numbers(tmp_path, api):
    serve(WinServer(STRONG))
    league = submit_all(open_league(tmp_path))
    score(league)

    table = run("league", "show", league).stdout
    markdown = run("league", "show", league, "--format", "markdown").stdout

    for text in (table, markdown):
        for part in ("順位", "作戦ごとの成績", "対戦表", "負け越した対戦", "speed", "100.0%"):
            assert part in text
    assert "| fast" in markdown


def compared(league, before, after):
    return invoke(
        "league", "compare", league, "--before", before, "--after", after, "--format", "json"
    )


def rounds_of(count):
    return [{"id": f"r{n}", "search": "evaluation.yaml"} for n in range(1, count + 1)]


def test_a_changed_procedure_is_compared_with_the_one_before(tmp_path, api):
    serve(WinServer(STRONG))
    league = open_league(tmp_path, rounds=rounds_of(6))
    choices = {"fast": "swapped", "wall": "team", "blind": "other"}
    submit_all(league, choices, rounds=[f"r{n}" for n in range(1, 7)])
    score(league)

    found = compared(league, "wall", "fast")

    # blind には fast が全勝、wall が全敗。直接対決も fast が全勝。
    for name in ("versusOthers", "headToHead"):
        assert (found[name]["before"], found[name]["after"], found[name]["delta"]) == (0, 1, 1)
        # 6回とも同じ向きになるのは、差が無ければ 2/64。
        assert found[name]["pValue"] == 0.03125
        assert found[name]["verdict"] == "BETTER"
        assert [r[name]["delta"] for r in found["rounds"]] == [1.0] * 6
    assert (found["verdict"], found["judgedBy"]) == ("BETTER", "versusOthers")
    # 作戦も違うので、手引きの差とは言い切れない。
    assert any("作戦" in note for note in found["notes"])
    assert compared(league, "fast", "wall")["verdict"] == "WORSE"
    text = run("league", "compare", league, "--before", "wall", "--after", "fast").stdout
    assert "上" in text and "+100.0" in text and "3.1%" in text
    # 判定だけを読んで採用しないように、確かめていないことを結果に添える。
    [limit] = [note for note in found["notes"] if "左右対称" in note]
    assert "平均" in limit and "+100.0〜+100.0ポイント" in limit
    assert "左右対称" in text


class CycleServer(WinServer):
    """1番手の先頭のユニットどうしの相性（`beats` の組）で勝敗が決まる。"""

    def __init__(self, beats):
        super().__init__(dict.fromkeys(STRONG, 0))
        self.beats = beats

    def _observe(self, path, seed, case, match, run_index):
        ally, enemy = (
            match[side][0]["units"][0]["unitDefinitionId"][-1]
            for side in ("allyFormations", "enemyFormations")
        )
        outcome = (
            "ALLY_WIN"
            if (ally, enemy) in self.beats
            else "ALLY_LOSE"
            if (enemy, ally) in self.beats
            else "DRAW"
        )
        return super()._observe(path, seed, case, match, run_index) | {"outcome": outcome}


@pytest.mark.parametrize(
    ("beats", "verdict", "opposite"),
    [
        # 直接対決では after（B）が勝つが、共通の相手（D）には before（A）だけが勝つ。
        ({("B", "A"), ("A", "D"), ("D", "B")}, "WORSE", True),
        # 直接対決では after が勝つが、共通の相手への成績は同じ。
        ({("B", "A"), ("A", "D"), ("B", "D")}, "UNDECIDED", False),
    ],
)
def test_a_change_is_judged_against_the_same_opponents(tmp_path, api, beats, verdict, opposite):
    serve(CycleServer(beats))
    league = open_league(tmp_path, rounds=rounds_of(6))
    choices = {"fast": "swapped", "wall": "team", "blind": "other"}
    submit_all(league, choices, rounds=[f"r{n}" for n in range(1, 7)])
    score(league)

    found = compared(league, "wall", "fast")

    assert found["verdict"] == found["versusOthers"]["verdict"] == verdict
    assert found["headToHead"]["verdict"] == "BETTER"
    # 添える差の範囲は、判定に使った相手のもの。
    shown = any("-100.0〜-100.0ポイント" in note for note in found["notes"])
    assert shown is (verdict == "WORSE")
    assert any("直接対決では逆" in note for note in found["notes"]) is opposite
    table = run("league", "compare", league, "--before", "wall", "--after", "fast").stdout
    assert "ほかの参加者" in table and "直接対決" in table


@pytest.mark.parametrize("count", range(1, 11))
@pytest.mark.parametrize("sizes", [(1.0,), (1.0, 0.0), (0.9, 0.2, 0.05), (1 / 3, 2 / 3)])
def test_the_same_procedure_is_rarely_called_different(count, sizes):
    """手順が同じで、差の向きが同じ確率で＋と−になるとき、どの大きさの並びでも、断定するのは5%以下。"""
    found = [sizes[n % len(sizes)] for n in range(count)]

    decided = [
        chance_without_difference([sign * size for sign, size in zip(signs, found, strict=True)])
        <= SIGNIFICANCE
        for signs in product((1, -1), repeat=count)
    ]

    assert sum(decided) / len(decided) <= 0.05


def test_a_lopsided_difference_is_not_covered():
    """9割の回で +0.1、1割の回で -0.9 なら、平均の差は0でも「差がある」と判定しやすい。

    検定が確かめるのは手順に差が無いことで、平均の差が0であることではない。だから、判定には
    この前提を必ず添える。
    """
    chances = {0.1: 0.9, -0.9: 0.1}

    decided = sum(
        prod(chances[delta] for delta in deltas)
        for deltas in product(chances, repeat=6)
        if chance_without_difference(deltas) <= SIGNIFICANCE
    )

    assert decided > 0.5


def test_the_chance_is_counted_over_all_signs():
    assert chance_without_difference([0.0, 0.0]) == 1.0
    # ±0.3 ±0.2 ±0.1 の8通りのうち、合計の大きさが0.4以上なのは4通り。
    assert chance_without_difference([0.3, 0.2, -0.1]) == 0.5
    assert chance_without_difference([-0.3, -0.2, 0.1]) == 0.5
    # 数ポイントの小さい差も、つぶさずに数える。
    assert chance_without_difference([0.04, 0.03, -0.01]) == 0.5
    # 回が多くても、数え上げが終わる。
    assert chance_without_difference([0.01 * n for n in range(1, 61)]) < 1e-12


def test_a_difference_without_a_changed_guide_is_only_noise(tmp_path, api):
    serve(WinServer(STRONG))
    seats = [{"id": name, "guide": "guide", "strategy": "speed"} for name in ("old", "new")]
    league = open_league(tmp_path, participants=seats)
    submit_all(league, {"old": "team", "new": "swapped"})
    score(league)

    notes = compared(league, "old", "new")["notes"]
    assert any("手引きの中身が同じ" in note for note in notes)


@pytest.mark.parametrize(("count", "chance"), [(1, 1.0), (3, 0.25), (5, 0.0625)])
def test_a_few_rounds_cannot_decide(tmp_path, api, count, chance):
    serve(WinServer(STRONG))
    league = open_league(tmp_path, rounds=rounds_of(count))
    choices = {"fast": "swapped", "wall": "team", "blind": "other"}
    submit_all(league, choices, rounds=[f"r{n}" for n in range(1, count + 1)])
    score(league)

    found = compared(league, "wall", "fast")

    # 全部の回で差が最大でも、断定しない。
    assert (found["versusOthers"]["delta"], found["versusOthers"]["pValue"]) == (1.0, chance)
    assert found["verdict"] == "UNDECIDED"
    assert any("6回" in note for note in found["notes"])
    assert not any("左右対称" in note for note in found["notes"])


def test_the_limit_shows_the_range_of_the_judged_rounds(tmp_path, api):
    serve(WinServer(STRONG))
    league = open_league(tmp_path, rounds=rounds_of(7), participants=CONFIG["participants"][:2])
    submit_all(league, {"fast": "swapped", "wall": "team"}, rounds=[f"r{n}" for n in range(1, 7)])
    # 最後の回だけ同じ案なので、差が無い。
    submit_all(league, {"fast": "team", "wall": "team"}, rounds=["r7"])
    score(league)

    found = compared(league, "wall", "fast")

    assert (found["verdict"], found["judgedBy"]) == ("BETTER", "headToHead")
    assert any("+0.0〜+100.0ポイント" in note for note in found["notes"])


def test_two_participants_have_no_others(tmp_path, api):
    serve(WinServer(STRONG))
    league = open_league(tmp_path, participants=CONFIG["participants"][:2])
    submit_all(league, {"fast": "swapped", "wall": "team"})
    score(league)

    found = compared(league, "wall", "fast")
    assert found["versusOthers"] is None and found["judgedBy"] == "headToHead"
    assert found["verdict"] == found["headToHead"]["verdict"]
    assert any("ほかの参加者がいない" in note for note in found["notes"])
    text = run("league", "compare", league, "--before", "wall", "--after", "fast").stdout
    assert "直接対決" in text
    assert "同じ" in refused("league", "compare", league, "--before", "fast", "--after", "fast")


# 1番手・2番手の強さの引き算で進む。blind（A→B+C）は、fast（B+C→A）と相打ちにならない強さにする。
POWERS = {"UNIT_A": 3, "UNIT_B": 4, "UNIT_C": 2, "UNIT_D": 1, "UNIT_E": 5, "UNIT_F": 0}


def test_a_lost_battle_is_replayed(tmp_path, api):
    server = serve(FightServer(POWERS))
    league = submit_all(open_league(tmp_path))
    score(league)
    sent = serve_replays(server)

    found = invoke(
        "league", "inspect", league, "--round", "r1", "--participant", "wall",
        "--result", "lose", "--format", "json",
    )  # fmt: skip

    # wall は D→B+C（1→6）。どちらの相手にも、初戦を落として負ける。
    assert (found["round"], found["participant"], found["result"]) == ("r1", "wall", "LOSE")
    assert found["opponent"]["id"] in ("fast", "blind")
    assert found["bouts"][0]["winner"] == "OPPONENT"
    assert found["trial"]["seed"] == shown(league)["seeds"]["r1"]
    assert str(league / "scoring" / "0001" / "traces") in found["tracePath"]
    # 自分が敵側についた試合も、自分の側から読む。
    enemy = invoke(
        "league", "inspect", league, "--round", "r1", "--participant", "wall",
        "--opponent", "blind", "--side", "enemy", "--format", "json",
    )  # fmt: skip
    assert (enemy["side"], enemy["result"]) == ("ENEMY", "LOSE")
    assert sent[-1]["enemyFormations"][0]["units"][0]["unitDefinitionId"] == "UNIT_D"
    where = ("league", "inspect", league, "--round", "r1", "--participant", "wall")
    text = run(*where).stdout
    assert "採点" in text and "wall 対" in text and "行動の流れ" not in text
    assert "ターン1" in run(*where, "--timeline").stdout
    assert "--turns" in refused(*where, "--turns", "x")


def test_an_unknown_opponent_is_not_replayed(tmp_path, api):
    serve(FightServer(POWERS))
    league = submit_all(open_league(tmp_path))
    score(league)

    where = ("league", "inspect", league, "--round", "r1", "--participant", "wall")
    assert "nobody" in refused(*where, "--opponent", "nobody")
    assert "wall" in refused(*where, "--opponent", "wall")


def test_the_assumptions_of_the_conditions_are_told(tmp_path, api):
    serve(WinServer(STRONG))

    status = invoke("league", "init", write_league(tmp_path))

    # 相手 weak には手持ちデータの指定が無い。
    assert any("weak" in found for found in status["rounds"][0]["warnings"])
