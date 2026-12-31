"""編成プールの総当たり。足りない組だけを評価し、相性表と均衡をまとめる。"""

import json

import numpy as np
import pytest
import respx
import yaml
from total_war_search import (
    CATALOG,
    FORMATIONS,
    FRONT,
    REAR,
    SPEED,
    URL,
    WinServer,
    run,
    serve,
    unit,
)

from mlgg_lab_common.inputs.catalog import CATALOG_PATH
from mlgg_lab_common.models import FormationSpec
from mlgg_lab_common.storage.layout import open_evaluation
from mlgg_lab_common.testing import catalog_of_references
from total_war_lab import environment_store
from total_war_lab.environment_config import Combine, Conditions
from total_war_lab.environment_pool import Entry, combine, sent_formations
from total_war_lab.environment_report import support_rate

# 第1編成の先頭どうしの、じゃんけん（A→B→E→A）。Fはどれにも負けるが、Eにだけ勝つ。
BEATS = {
    ("UNIT_A", "UNIT_B"),
    ("UNIT_B", "UNIT_E"),
    ("UNIT_E", "UNIT_A"),
    ("UNIT_A", "UNIT_F"),
    ("UNIT_B", "UNIT_F"),
    ("UNIT_F", "UNIT_E"),
}
CONFIG = {
    "id": "pool",
    "formationsDir": "formations",
    "conditions": {"level": 400},
    "solo": {"runs": 4, "entries": [{"library": n} for n in ("first", "second", "rival")]},
    "seed": "s1",
    "budget": {"maxSubmittedRuns": 5000},
    "api": {"baseUrl": URL, "retryBackoffSeconds": 0},
    "output": {"environmentsDir": "environments"},
}
FOUR = [{"library": n} for n in ("first", "second", "rival", "weak")]


class RelationServer(WinServer):
    """先頭のユニットの相性で勝敗が決まる。レベルが違えば、高い方が必ず勝つ。"""

    def __init__(self, beats=BEATS, *, upsets=(), **options):
        super().__init__({}, **options)
        self.beats = beats
        # レベルの低い側が勝つ組（低い側, 高い側）。
        self.upsets = upsets

    def _observe(self, path, seed, case, match, run_index):
        ally, enemy = (match[side][0]["units"][0] for side in ("allyFormations", "enemyFormations"))
        levels = [u.get("enhancement", {}).get("level") for u in (ally, enemy)]
        pair = ally["unitDefinitionId"], enemy["unitDefinitionId"]
        if levels[0] != levels[1]:
            low_first = levels[0] < levels[1]
            upset = (pair if low_first else pair[::-1]) in self.upsets
            outcome = "ALLY_WIN" if low_first == upset else "ALLY_LOSE"
        elif callable(self.beats):
            outcome = self.beats(*pair, run_index)
        else:
            outcome = (
                "ALLY_WIN"
                if pair in self.beats
                else "ALLY_LOSE"
                if pair[::-1] in self.beats
                else "DRAW"
            )
        self.strength = {pair[0]: 1, pair[1]: 0} if pair[0] != pair[1] else {pair[0]: 0}
        return super()._observe(path, seed, case, match, run_index) | {"outcome": outcome}


@pytest.fixture
def pool(tmp_path):
    library = tmp_path / "formations"
    library.mkdir()
    for name, body in FORMATIONS.items():
        write_formation(tmp_path, name, body)
    return tmp_path


def write_formation(root, name, body):
    (root / "formations" / f"{name}.yaml").write_text(yaml.safe_dump(body), encoding="utf-8")


def config(root, **changes):
    path = root / "environment.yaml"
    body = {k: v for k, v in (CONFIG | changes).items() if v is not None}
    path.write_text(yaml.safe_dump(body, allow_unicode=True), encoding="utf-8")
    return path


def solo(entries, **changes):
    return CONFIG["solo"] | {"entries": entries} | changes


def evaluate(path, *options, code=0):
    result = run("environment", "run", path, *options)
    assert result.exit_code == code, (result.output, result.exception)
    return result.output


def shown(path):
    result = run("environment", "show", path, "--format", "json")
    assert result.exit_code == 0, (result.output, result.exception)
    return json.loads(result.stdout)


def ranking(document, section="solo", index=0):
    rows = document["sections"][section]["levelGaps"][index]["ranking"]
    return {row["id"]: row for row in rows}


@respx.mock
def test_every_pair_is_fought_from_both_sides_under_the_same_conditions(pool):
    server = serve(RelationServer())
    path = config(
        pool,
        conditions={
            "level": 400,
            "academyLevels": {"unitTypes": {}, "attributes": {"SHY": 40}},
            "memoryDefinitionIds": ["MEM_Y"],
        },
    )

    evaluate(path)

    cases = [case for request in server.requests for case in request["cases"]]
    leads = sorted(
        tuple(
            c[side][0]["units"][0]["unitDefinitionId"][-1]
            for side in ("allyFormations", "enemyFormations")
        )
        for c in cases
    )
    assert leads == [("A", "B"), ("A", "E"), ("B", "A"), ("B", "E"), ("E", "A"), ("E", "B")]
    for case in cases:
        assert case["runIndices"] == [0, 1, 2, 3]
        for side in ("allyFormations", "enemyFormations"):
            [formation] = case[side]
            assert formation["memoryDefinitionIds"] == ["MEM_Y"]
            assert formation["enhancement"]["academyLevels"]["attributes"]["SHY"] == 40
            assert {u["enhancement"]["level"] for u in formation["units"]} == {400}


@respx.mock
def test_a_cycle_shares_the_equilibrium_and_names_the_weakness(pool):
    serve(RelationServer())
    path = config(pool, solo=solo(FOUR, runs=8))

    evaluate(path)

    document = shown(path)
    rows = ranking(document)
    assert {name: round(row["share"], 3) for name, row in rows.items()} == {
        "first": 0.333,
        "second": 0.333,
        "rival": 0.333,
        "weak": 0,
    }
    assert rows["first"]["kind"] == "STRONG"
    assert rows["first"]["supportRate"] == 1
    [weakness] = rows["first"]["weakAgainst"]
    assert (weakness["id"], weakness["winRate"]["value"]) == ("rival", 0)
    assert (weakness["winRate"]["hits"], weakness["winRate"]["total"]) == (0, 16)
    # 均衡には入らないが、有力な rival にだけ勝つ。
    assert rows["weak"]["kind"] == "COUNTER"
    assert [o["id"] for o in rows["weak"]["strongAgainst"]] == ["rival"]
    assert rows["weak"]["winRateVsEquilibrium"] == pytest.approx(1 / 3)
    assert rows["weak"]["meanWinRate"] == pytest.approx(1 / 3)
    matrix = document["sections"]["solo"]["levelGaps"][0]["winRates"]
    assert matrix == [[0.5, 1, 0, 1], [0, 0.5, 1, 1], [1, 0, 0.5, 0], [0, 0, 1, 0.5]]


@respx.mock
def test_an_added_formation_costs_only_its_own_pairs(pool):
    server = serve(RelationServer())
    evaluate(config(pool))
    before = server.executed_runs
    assert before == 3 * 2 * 4

    # 並びを変えても、評価済みの組は使い回す。
    path = config(pool, solo=solo(list(reversed(FOUR))))
    dry = evaluate(path, "--dry-run")
    assert "全 48 戦のうち評価済み 24 戦・残り 24 戦" in dry
    assert server.executed_runs == before
    evaluate(path)

    added = [case for request in server.requests[1:] for case in request["cases"]]
    assert server.executed_runs - before == 3 * 2 * 4
    for case in added:
        leads = [
            case[side][0]["units"][0]["unitDefinitionId"]
            for side in ("allyFormations", "enemyFormations")
        ]
        assert "UNIT_F" in leads
    assert shown(path)["sections"]["solo"]["complete"]

    sent = len(server.requests)
    evaluate(path)
    assert len(server.requests) == sent


@respx.mock
def test_more_runs_add_only_the_new_runs(pool):
    server = serve(RelationServer())
    evaluate(config(pool))

    evaluate(config(pool, solo=solo(CONFIG["solo"]["entries"], runs=6)))

    added = [c["runIndices"] for request in server.requests[1:] for c in request["cases"]]
    assert added == [[4, 5]] * 6


@respx.mock
def test_a_changed_formation_is_evaluated_again(pool):
    server = serve(RelationServer())
    path = config(pool)
    evaluate(path)
    before = server.executed_runs

    write_formation(pool, "first", FORMATIONS["first"] | {"memoryDefinitionIds": []})
    assert shown(path)["sections"]["solo"]["missingBattles"] == 16
    evaluate(path)

    assert server.executed_runs - before == 16


@respx.mock
def test_a_run_that_ran_out_of_budget_continues(pool):
    server = serve(RelationServer())
    small = config(pool, budget={"maxSubmittedRuns": 10})

    output = evaluate(small, code=3)

    assert "BUDGET_EXHAUSTED" in output
    done = server.executed_runs
    assert 0 < done <= 10
    waiting = shown(small)["sections"]["solo"]
    assert (waiting["complete"], waiting["missingBattles"]) == (False, 24 - done)
    evaluate(config(pool))
    assert server.executed_runs == 24


@respx.mock
def test_an_interrupted_run_continues(pool):
    server = serve(RelationServer(script=["interrupt"]))
    path = config(pool)

    assert "続きから進む" in evaluate(path, code=130)

    evaluate(path)
    assert shown(path)["sections"]["solo"]["complete"]
    assert server.executed_runs <= 48


@respx.mock
def test_level_gaps_fight_the_same_formation_too(pool):
    serve(RelationServer())
    path = config(pool, solo=solo(CONFIG["solo"]["entries"], levelGaps=[50, -50]))

    evaluate(path)

    even, higher, lower = shown(path)["sections"]["solo"]["levelGaps"]
    assert [found["opponentLevel"] for found in (even, higher, lower)] == [400, 450, 350]
    assert higher["winRates"] == [[0.0] * 3] * 3
    assert lower["winRates"] == [[1.0] * 3] * 3
    assert (even["value"], higher["value"], lower["value"]) == pytest.approx((0.5, 0, 1))
    assert {row["winRateVsPeers"] for row in higher["ranking"]} == {0}


@respx.mock
def test_an_equilibrium_is_unique_only_if_both_sides_are(pool):
    # 自分は first だけが勝つので1通り。相手はどれを選んでも負けるので、どう混ぜてもよい。
    beaten = {("UNIT_A", other) for other in ("UNIT_A", "UNIT_B", "UNIT_E")}
    serve(RelationServer(upsets=beaten))
    path = config(pool, solo=CONFIG["solo"] | {"levelGaps": [50]})
    evaluate(path)

    gap = shown(path)["sections"]["solo"]["levelGaps"][1]

    first = next(row for row in gap["ranking"] if row["id"] == "first")
    assert (first["share"], first["maxShare"]) == (1, 1)
    assert not gap["uniqueEquilibrium"]
    assert gap["opponentShares"] == [
        {"id": name, "share": pytest.approx(1 / 3), "maxShare": pytest.approx(1)}
        for name in ("first", "rival", "second")
    ]


@respx.mock
def test_the_usual_opponent_does_not_react_to_the_level_gap(pool):
    # 格下の first は second にだけ勝つ。相手がレベル差をふまえるなら、second は選ばない。
    serve(RelationServer(upsets={("UNIT_A", "UNIT_B")}))
    path = config(pool, solo=solo(CONFIG["solo"]["entries"], levelGaps=[50]))

    evaluate(path)

    document = shown(path)
    assert ranking(document, index=1)["first"]["winRateVsPeers"] == pytest.approx(1 / 3)
    assert ranking(document, index=1)["first"]["winRateVsEquilibrium"] == pytest.approx(0)


def wins(table):
    """8試行のうち何回勝つか。勝つ試行は、組ごとに位置をずらす。"""

    def outcome(ally, enemy, run_index):
        key = (ally, enemy) if (ally, enemy) in table else (enemy, ally)
        offset, count = 3 * sorted(table).index(key), table[key]
        first_wins = (run_index + offset) % 8 < count
        return "ALLY_WIN" if first_wins == (key == (ally, enemy)) else "ALLY_LOSE"

    return outcome


@respx.mock
def test_weaknesses_are_listed_from_the_worst(pool):
    table = {("UNIT_A", "UNIT_B"): 2, ("UNIT_A", "UNIT_E"): 0, ("UNIT_A", "UNIT_F"): 3,
             ("UNIT_B", "UNIT_E"): 8, ("UNIT_B", "UNIT_F"): 8, ("UNIT_E", "UNIT_F"): 8}  # fmt: skip
    serve(RelationServer(wins(table)))
    path = config(pool, solo=solo(FOUR, runs=8))
    evaluate(path)

    rows = ranking(shown(path))

    assert [o["id"] for o in rows["first"]["weakAgainst"]] == ["rival", "second", "weak"]
    assert (rows["second"]["kind"], rows["first"]["kind"]) == ("STRONG", "OTHER")


@respx.mock
def test_a_narrow_win_over_a_strong_formation_is_not_a_counter(pool):
    # weak は有力な rival に 5/8 で勝つが、95%区間は50%をまたぐ。
    table = {("UNIT_A", "UNIT_B"): 8, ("UNIT_B", "UNIT_E"): 8, ("UNIT_E", "UNIT_A"): 8,
             ("UNIT_A", "UNIT_F"): 8, ("UNIT_B", "UNIT_F"): 8, ("UNIT_F", "UNIT_E"): 5}  # fmt: skip
    serve(RelationServer(wins(table)))
    path = config(pool, solo=solo(FOUR, runs=8))
    evaluate(path)

    rows = ranking(shown(path))

    assert rows["rival"]["kind"] == "STRONG"
    assert (rows["weak"]["kind"], rows["weak"]["strongAgainst"]) == ("OTHER", [])


@respx.mock
def test_a_formation_that_usually_remains_is_strong_even_without_a_share(pool):
    # 均衡は1通りで rival は入らないが、試行を選び直すと入ることの方が多い。
    table = {("UNIT_A", "UNIT_B"): 1, ("UNIT_A", "UNIT_E"): 6, ("UNIT_A", "UNIT_F"): 5,
             ("UNIT_B", "UNIT_E"): 5, ("UNIT_B", "UNIT_F"): 1, ("UNIT_E", "UNIT_F"): 6}  # fmt: skip
    serve(RelationServer(wins(table)))
    path = config(pool, solo=solo(FOUR, runs=8))
    evaluate(path)

    document = shown(path)
    rival = ranking(document)["rival"]

    assert document["sections"]["solo"]["levelGaps"][0]["uniqueEquilibrium"]
    assert (rival["share"], rival["maxShare"]) == (0, 0)
    assert 0.5 < rival["supportRate"] < 1
    assert rival["kind"] == "STRONG"


@respx.mock
def test_a_formation_of_another_equilibrium_is_strong_too(pool):
    # first は、偏りのいちばん少ない均衡には入らず、残る率も半分に届かないが、別の均衡には入る。
    table = {("UNIT_A", "UNIT_B"): 4, ("UNIT_A", "UNIT_E"): 1, ("UNIT_A", "UNIT_F"): 7,
             ("UNIT_B", "UNIT_E"): 5, ("UNIT_B", "UNIT_F"): 3, ("UNIT_E", "UNIT_F"): 8}  # fmt: skip
    serve(RelationServer(wins(table)))
    path = config(pool, solo=solo(FOUR, runs=8))
    evaluate(path)

    document = shown(path)
    first = ranking(document)["first"]

    assert (first["share"], first["maxShare"]) == pytest.approx((0, 0.25))
    # 同格の相手も同じ立場なので、相手が選びうる編成にも数える。
    opponents = document["sections"]["solo"]["levelGaps"][0]["opponentShares"]
    assert {found["id"] for found in opponents} == {"first", "second", "rival", "weak"}
    assert first["supportRate"] < 0.5
    assert first["kind"] == "STRONG"


def test_the_support_counts_every_equilibrium():
    # 1つ目は、偏りのいちばん少ない均衡には入らないが、1割までは混ぜられる。
    rates = np.array([[0.875, 0.3125], [0.875, 0.9375], [0.875, 0.78125]])
    assert support_rate(np.stack([rates] * 4)) == pytest.approx([1, 1, 1])


@respx.mock
def test_draws_count_half_and_the_side_is_averaged(pool):
    # 先手（味方側）が必ず勝つなら五分。片方の陣営でだけ引き分けるなら、その半分。
    def ally_first(ally, enemy, run_index):
        return "DRAW" if (ally, enemy) == ("UNIT_A", "UNIT_B") else "ALLY_WIN"

    serve(RelationServer(ally_first))
    path = config(pool)
    evaluate(path)

    matrix = shown(path)["sections"]["solo"]["levelGaps"][0]["winRates"]
    assert matrix == [[0.5, 0.25, 0.5], [0.75, 0.5, 0.5], [0.5, 0.5, 0.5]]


@respx.mock
def test_an_unsettled_table_shows_how_often_each_formation_remains(pool):
    # first は second に、4試行のうち3つで勝つ。
    def mostly(ally, enemy, run_index):
        first_wins = run_index != 0
        return "ALLY_WIN" if (ally == "UNIT_A") == first_wins else "ALLY_LOSE"

    serve(RelationServer(mostly))
    path = config(pool, solo=solo(FOUR[:2]))
    evaluate(path)

    rows = ranking(shown(path))
    assert (rows["first"]["share"], rows["second"]["share"]) == (1, 0)
    assert 0 < rows["second"]["supportRate"] < 0.5 < rows["first"]["supportRate"] < 1.01
    assert shown(path) == shown(path)


THREE_TEAMS = {"runs": 2, "combine": {"top": 3, "maxTeams": 6}}


@respx.mock
def test_teams_are_built_from_the_best_formations_in_every_order(pool):
    server = serve(RelationServer({("UNIT_A", "UNIT_B"), ("UNIT_A", "UNIT_E"), ("UNIT_A", "UNIT_F"),
                                   ("UNIT_B", "UNIT_E"), ("UNIT_B", "UNIT_F"),
                                   ("UNIT_E", "UNIT_F")}))  # fmt: skip
    path = config(pool, solo=solo(FOUR), teams=THREE_TEAMS)
    before = run("environment", "run", path, "--dry-run").output
    assert "1編成の評価が終わるまで数は決まらない" in before

    evaluate(path)

    document = shown(path)
    teams = document["sections"]["teams"]
    assert len(teams["entries"]) == 6
    assert {frozenset(name.split(" > ")) for name in teams["entries"]} == {
        frozenset({"first", "second", "rival"})
    }
    assert {row["share"] for name, row in ranking(document, "teams").items()
            if not name.startswith("first")} == {0}  # fmt: skip
    solo_runs = 6 * 2 * 4
    assert server.executed_runs == solo_runs + 15 * 2 * 2


def entry(name, *units):
    formation = FormationSpec(
        units=[unit(u, p) for u, p in zip(units, (FRONT, REAR), strict=False)]
    )
    return Entry(name, (formation,), ())


def test_teams_are_taken_from_the_highest_ranks_first():
    ranked = [
        entry("1", "A"),
        entry("2", "A", "B"),
        entry("3", "C"),
        entry("4", "D"),
        entry("5", "E"),
    ]

    def sets(**settings):
        made = combine(ranked, Combine(**settings))
        assert len(made) == len({e.id for e in made})
        return list(dict.fromkeys("".join(sorted(e.id.split(" > "))) for e in made))

    # 1 と 2 は同じユニットを使うので、一緒には出せない。
    assert sets(top=4, maxTeams=60) == ["134", "234"]
    assert sets(top=5, maxTeams=60) == ["134", "135", "234", "145", "235", "245", "345"]
    assert sets(top=5, maxTeams=17) == ["134", "135"]
    first = combine(ranked, Combine(top=4, maxTeams=6))
    assert [e.id for e in first][:2] == ["1 > 3 > 4", "1 > 4 > 3"]
    assert [f.units[0].unit_definition_id for f in first[1].formations] == ["A", "D", "C"]


@respx.mock
def test_a_written_team_is_not_added_twice(pool):
    serve(RelationServer())
    names = ("second", "first", "rival")
    mine = {"id": "mine", "formations": [{"library": n} for n in names]}
    path = config(pool, teams=THREE_TEAMS | {"entries": [mine]})

    evaluate(path)

    teams = shown(path)["sections"]["teams"]["entries"]
    assert teams[0] == "mine" and len(teams) == 6
    assert "second > first > rival" not in teams


@respx.mock
def test_a_written_team_cannot_take_the_name_of_a_different_built_team(pool):
    server = serve(RelationServer())
    name = "first > second > rival"

    def named(*order):
        mine = {"id": name, "formations": [{"library": n} for n in order]}
        return config(pool, teams=THREE_TEAMS | {"entries": [mine]})

    # 1編成の評価を終えてから止まると、直すまで結果も見られない。
    output = evaluate(named("rival", "second", "first"), code=1)
    assert f"teams.entries の {name} は" in output
    assert server.executed_runs == 0

    # 中身も同じなら、同じ作戦を先に書いただけ。
    path = named("first", "second", "rival")
    evaluate(path)
    teams = shown(path)["sections"]["teams"]["entries"]
    assert teams.count(name) == 1 and len(teams) == 6


@respx.mock
@pytest.mark.parametrize("name", ["b > c", "b >", "> b"])
def test_names_that_hide_the_order_cannot_be_combined(pool, name):
    # つなげた名前からは、どこまでが1つの編成か分からず、違う作戦と同じ名前にもなる。
    write_formation(pool, name, {"units": [unit("UNIT_D", gears=[])]})
    server = serve(RelationServer())
    entries = solo([{"library": n} for n in ("first", "second", name)])

    output = evaluate(config(pool, solo=entries, teams=THREE_TEAMS), code=1)

    assert f"combine に使う編成の名前に「 > 」は使えない: {name}" in output
    assert server.executed_runs == 0
    # 作戦を作らないなら、名前をつなげない。
    evaluate(config(pool, solo=entries))


@respx.mock
@pytest.mark.parametrize("combined", [True, False])
def test_written_teams_are_checked_before_any_battle(pool, combined):
    server = serve(RelationServer())
    same = [{"id": n, "formations": [{"library": "first"}]} for n in ("one", "two")]
    teams = {"runs": 2, "entries": same} | ({"combine": THREE_TEAMS["combine"]} if combined else {})

    output = evaluate(config(pool, teams=teams), code=1)

    assert "one と two は、この条件では同じ編成になる" in output
    assert server.executed_runs == 0


@respx.mock
def test_the_budget_covers_both_tables(pool):
    server = serve(RelationServer())
    path = config(pool, teams=THREE_TEAMS, budget={"maxSubmittedRuns": 30})

    output = evaluate(path, code=3)

    assert "BUDGET_EXHAUSTED" in output
    assert 24 < server.executed_runs <= 30


@respx.mock
def test_another_seed_evaluates_everything_again(pool):
    server = serve(RelationServer())
    evaluate(config(pool))
    other = config(pool, seed="s2")
    assert shown(other)["sections"]["solo"]["missingBattles"] == 24

    evaluate(other)

    assert server.executed_runs == 48


@respx.mock
def test_teams_never_share_a_unit_and_say_when_none_can_be_made(pool):
    write_formation(pool, "twin", {"units": [unit("UNIT_A", gears=[SPEED])]})
    serve(RelationServer())
    entries = [{"library": n} for n in ("first", "second", "twin")]
    path = config(pool, solo=solo(entries), teams=THREE_TEAMS)

    result = run("environment", "run", path)

    assert result.exit_code == 1
    message = "同じユニットを使わない3編成の組み合わせが無い"
    assert message in result.output
    # 1編成どうしの結果は、作戦を作れなくても見られる。
    document = shown(path)
    assert document["sections"]["solo"]["complete"]
    assert any(message in note for note in document["notes"])
    assert message in evaluate(path, "--dry-run")


@respx.mock
def test_written_teams_need_no_solo_results(pool):
    server = serve(RelationServer())
    entries = [
        {"id": "ab", "formations": [{"library": "first"}, {"library": "second"}]},
        {"id": "ba", "formations": [{"library": "second"}, {"library": "first"}]},
    ]
    path = config(pool, solo=None, teams={"runs": 3, "entries": entries})

    evaluate(path)

    assert server.executed_runs == 6
    assert ranking(shown(path), "teams")["ab"]["share"] == 1


@respx.mock
def test_results_of_another_version_are_not_mixed(pool):
    server = serve(RelationServer(verify_expected=True))
    evaluate(config(pool))
    server.engine_revision = "eng-2"
    path = config(pool, solo=solo(FOUR))

    output = evaluate(path, code=4)

    assert "ENVIRONMENT_MISMATCH" in output and "--new-version" in output
    assert server.executed_runs == 24
    # 新しい版では全部の組を評価し直す。
    evaluate(path, "--new-version")
    assert server.executed_runs == 24 + 48
    assert shown(path)["version"]["engineRevision"] == "eng-2"

    # 前の版へ戻したときは、前の版の結果を使う。版を確かめる1戦だけ余分に送る。
    server.engine_revision = "eng-1"
    evaluate(path, "--new-version")
    assert server.executed_runs == 24 + 48 + 1 + 24
    assert shown(path)["version"]["engineRevision"] == "eng-1"


@respx.mock
def test_a_new_catalog_stops_before_any_battle(pool):
    server = serve(RelationServer())
    path = config(pool)
    evaluate(path)
    sent = len(server.requests)
    other = catalog_of_references({"formations": FORMATIONS}, category="PLAYABLE")
    changed = other.model_copy(update={"catalog_revision": "cat-2"})
    respx.get(URL + CATALOG_PATH).respond(200, json=changed.model_dump(mode="json", by_alias=True))

    result = run("environment", "run", config(pool, solo=solo(FOUR)))

    assert result.exit_code == 1
    assert "--new-version" in result.output
    assert len(server.requests) == sent


@respx.mock
def test_unknown_units_stop_before_any_battle(pool):
    server = serve(RelationServer())
    write_formation(pool, "odd", {"units": [unit("UNIT_NOPE")], "memoryDefinitionIds": ["MEM_NO"]})

    result = run("environment", "run", config(pool, solo=solo([*FOUR, {"library": "odd"}])))

    assert result.exit_code == 1
    assert "UNIT_NOPE" in result.output and "MEM_NO" in result.output
    assert not server.requests


@pytest.mark.parametrize(
    ("changes", "message"),
    [
        ({"solo": None}, "solo か teams"),
        ({"solo": solo(FOUR[:1])}, "at least 2"),
        ({"solo": solo([*FOUR, FOUR[0]])}, "solo.entries: 同じものがある: first"),
        ({"solo": solo(FOUR, levelGaps=[0])}, "同格"),
        ({"solo": solo(FOUR, levelGaps=[50, 50])}, "同じ差"),
        ({"solo": solo(FOUR, levelGaps=[-400])}, "レベルが1未満"),
        ({"solo": None, "teams": THREE_TEAMS}, "solo も書く"),
        ({"teams": {"runs": 2}}, "entries を2つ以上か、combine"),
        ({"id": "../out"}, "id"),
    ],
)
def test_settings_that_cannot_be_evaluated_are_refused(pool, changes, message):
    result = run("environment", "show", config(pool, **changes))

    assert result.exit_code == 1
    assert message in result.output


def test_two_formations_that_become_the_same_are_refused(pool):
    write_formation(pool, "copy", FORMATIONS["first"] | {"memoryDefinitionIds": []})
    entries = [{"library": "first"}, {"library": "copy"}]
    same = {"level": 400, "memoryDefinitionIds": []}

    result = run("environment", "show", config(pool, solo=solo(entries), conditions=same))

    assert result.exit_code == 1
    assert "first と copy は、この条件では同じ編成になる" in result.output


@respx.mock
def test_uneven_gears_and_repeated_units_are_pointed_out(pool):
    write_formation(pool, "geared", {"units": [unit("UNIT_D", gears=[SPEED])]})
    entries = [{"library": "first"}, {"library": "geared"}]
    again = {"id": "again", "formations": [{"library": "first"}, {"library": "first"}]}
    other = {"id": "other", "formations": [{"library": "geared"}]}
    path = config(pool, solo=solo(entries), teams={"runs": 2, "entries": [again, other]})

    notes = "\n".join(shown(path)["notes"])

    assert "ギアの無いユニットがいる編成: first・again" in notes
    assert "again: UNIT_A が2回以上出撃する" in notes


@respx.mock
def test_conflicting_results_are_not_averaged(pool, monkeypatch):
    serve(RelationServer())
    path = config(pool)
    evaluate(path)
    # 同じ対戦をもう一度評価したら勝敗が違った、という状態を作る。
    serve(RelationServer({(b, a) for a, b in BEATS}))
    read = environment_store.EnvironmentStore.read
    with monkeypatch.context() as patch:
        patch.setattr(
            environment_store.EnvironmentStore,
            "read",
            lambda self, seed: environment_store.StoredBattles(latest=read(self, seed).latest),
        )
        run("environment", "run", path)

    result = run("environment", "show", path)

    assert result.exit_code == 1
    assert "勝敗が違う" in result.output


@respx.mock
def test_the_tables_show_the_ranking_the_gaps_and_the_matrix(pool):
    serve(RelationServer())
    path = config(pool, solo=solo(FOUR, runs=8, levelGaps=[50, -50]))
    evaluate(path)

    table = run("environment", "show", path).stdout
    markdown = run("environment", "show", path, "--format", "markdown").stdout

    for text in (table, markdown):
        assert "1編成どうし: 順位（同格、レベル400）" in text
        assert "特定の相手に強い" in text
        assert "相手+50 いつもの相手" in text
        assert "相手のレベル450（+50）" in text
        assert "Catalog test・エンジン eng-1" in text
    lines = markdown.splitlines()
    assert next(line for line in lines if line.startswith("| weak ")).split("|")[2:5] == [
        " 特定の相手に強い ",
        " 0.0% ",
        " 0% ",
    ]
    changes = next(line for line in lines if line.startswith("| 両者が均衡で選んだとき"))
    assert [cell.strip() for cell in changes.split("|")[2:5]] == ["0.0%", "50.0%", "100.0%"]


def test_the_catalog_of_the_tests_has_every_unit():
    assert all(CATALOG.unit(u["unitDefinitionId"]) for f in FORMATIONS.values() for u in f["units"])


@respx.mock
def test_two_runs_do_not_work_on_the_same_environment(pool):
    server = serve(RelationServer())
    path = config(pool)
    evaluate(path)
    sent = len(server.requests)
    [directory] = (pool / "environments/pool/evaluations").iterdir()

    with open_evaluation(directory) as repository, repository.exclusive_run():
        result = run("environment", "run", config(pool, solo=solo(FOUR)))

    assert result.exit_code == 1
    assert "別の environment run が実行している" in result.output
    assert len(server.requests) == sent


def test_formations_are_compared_as_they_are_sent():
    def leveled(level, **extra):
        formation = FormationSpec(units=[unit("UNIT_A", level=level, **extra)])
        return Entry(str(level), (formation,), ())

    conditions = Conditions(level=400)
    assert sent_formations(leveled(10), conditions) == sent_formations(leveled(20), conditions)
    assert sent_formations(leveled(10), conditions) != sent_formations(
        leveled(10, gears=[SPEED]), conditions
    )


@respx.mock
def test_formations_that_are_all_even_are_classified_alike_in_any_order(pool):
    serve(RelationServer({}))
    for entries in (FOUR, FOUR[::-1]):
        path = config(pool, solo=solo(entries))
        evaluate(path)
        document = shown(path)
        rows = ranking(document)
        assert {row["kind"] for row in rows.values()} == {"STRONG"}
        assert {row["supportRate"] for row in rows.values()} == {1}
        assert [row["share"] for row in rows.values()] == pytest.approx([0.25] * 4)
        assert [row["maxShare"] for row in rows.values()] == pytest.approx([1] * 4)
        assert not document["sections"]["solo"]["levelGaps"][0]["uniqueEquilibrium"]
        # 値がすべて同じなら、順位も書いた順に依らない。
        assert list(rows) == sorted(rows)
        assert "25.0%（最大100.0%）" in run("environment", "show", path).stdout
