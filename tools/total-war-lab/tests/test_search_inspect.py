"""`inspect`: 代表的な試合を選んで再生し、編成ごとの決着と残りを出す。"""

import json
from pathlib import Path

import pytest
import respx
from total_war_search import FightServer, invoke, run, serve, serve_replays, write_config

# 起点は3と4、rival は5と1、weak は1。rival の1番手は、試行番号を4で割った余りで強さが変わる。
# 0: 9（起点は1番手・2番手とも負ける）、1〜3: 5（起点の2番手が2人抜きする）。
POWERS = {
    "UNIT_A": 3,
    "UNIT_B": 4,
    "UNIT_C": 0,
    "UNIT_E": lambda i: 9 if i % 4 == 0 else 5,
    "UNIT_F": 1,
}


@pytest.fixture
def api():
    with respx.mock:
        yield


def played(tmp_path, server=None, runs=8):
    server = serve(server or FightServer(POWERS))
    directory = invoke("search", "init", write_config(tmp_path), "--id", "s")["searchDir"]
    command = {"id": "r1", "candidateIds": ["team"], "runs": runs}
    invoke("search", "round", directory, "-", payload=command)
    return directory, server


def inspected(directory, *flags):
    return invoke("inspect", directory, "--candidate", "team", "--format", "json", *flags)


def failure(directory, *flags):
    result = run("inspect", directory, "--candidate", "team", *flags)
    assert result.exit_code == 1
    return result.output


def test_the_most_common_battle_against_the_weakest_opponent_is_replayed(tmp_path, api):
    directory, server = played(tmp_path)
    sent = serve_replays(server)

    found = inspected(directory)

    assert found["opponent"] == {"id": "rival", "weight": 3.0, "chosen": "WEAKEST"}
    # 16戦のうち、強い1番手に当たらない12戦が同じ流れになる。
    common, rare = found["courses"]
    assert (common["result"], common["battles"], common["share"]) == ("WIN", 12, 0.75)
    assert common["text"] == "自1-相1 負け → 自2-相1 勝ち → 自2-相2 勝ち"
    assert (rare["result"], rare["battles"]) == ("LOSE", 4)
    assert rare["text"] == "自1-相1 負け → 自2-相1 負け"
    assert rare["example"] == {"runIndex": 0, "side": "ALLY"}
    assert (found["trial"]["runIndex"], found["side"], found["result"]) == (1, "ALLY", "WIN")
    [payload] = sent
    assert payload["replay"]["runIndex"] == 1
    assert payload["replay"]["seed"] == "pilot"
    assert json.loads(Path(found["tracePath"]).read_text())["events"]


def test_each_bout_tells_the_turns_and_what_is_left(tmp_path, api):
    directory, server = played(tmp_path)
    serve_replays(server)

    first, second, third = inspected(directory)["bouts"]

    assert (first["own"], first["opponent"], first["winner"]) == (1, 1, "OPPONENT")
    assert (first["startTurn"], first["endTurn"]) == (1, 1)
    # 5のうち3を削られて2が残り、最大600のHPは240。次の編成が出る前に5だけ回復する。
    assert first["remaining"] == {
        "own": {"alive": 0, "units": 1, "hp": 0, "maximumHp": 400},
        "opponent": {"alive": 1, "units": 1, "hp": 245, "maximumHp": 600},
    }
    # 2番手は2体。4のうち2が残る。UNIT_B は最大500、UNIT_C は最大100。
    assert second["remaining"]["own"] == {"alive": 2, "units": 2, "hp": 310, "maximumHp": 600}
    assert second["remaining"]["opponent"]["alive"] == 0
    assert (third["own"], third["opponent"], third["winner"]) == (2, 2, "OWN")
    assert third["remaining"]["own"]["alive"] == 2


def test_a_result_can_be_asked_for(tmp_path, api):
    directory, server = played(tmp_path)
    sent = serve_replays(server)

    found = inspected(directory, "--result", "lose")

    assert (found["result"], found["trial"]["runIndex"]) == ("LOSE", 0)
    assert sent[0]["replay"]["runIndex"] == 0
    # 展開の一覧は、どの結果も含む全試合のまま。
    assert [c["battles"] for c in found["courses"]] == [12, 4]
    assert found["battles"] == 16


def test_the_enemy_side_is_shown_from_the_candidates_view(tmp_path, api):
    directory, server = played(tmp_path)
    sent = serve_replays(server)

    found = inspected(directory, "--side", "enemy", "--opponent", "rival")

    [payload] = sent
    lead = payload["enemyFormations"][0]["units"][0]["unitDefinitionId"]
    assert (lead, found["side"], found["battles"]) == ("UNIT_A", "ENEMY", 8)
    assert found["opponent"]["chosen"] == "NAMED"
    assert [(b["own"], b["opponent"], b["winner"]) for b in found["bouts"]] == [
        (1, 1, "OPPONENT"), (2, 1, "OWN"), (2, 2, "OWN"),
    ]  # fmt: skip
    assert found["bouts"][0]["remaining"]["opponent"]["maximumHp"] == 600
    sides = {(u["side"], u["unitDefinitionId"]) for u in found["units"]}
    assert ("OWN", "UNIT_A") in sides and ("OPPONENT", "UNIT_E") in sides


def test_a_given_run_is_replayed_as_it_is(tmp_path, api):
    directory, server = played(tmp_path)
    sent = serve_replays(server)

    found = inspected(directory, "--run-index", 4, "--opponent", "weak", "--side", "enemy")

    assert (found["trial"]["runIndex"], found["side"]) == (4, "ENEMY")
    assert sent[0]["replay"]["runIndex"] == 4


def test_a_run_with_missing_battles_is_replayed_only_when_named(tmp_path, api):
    # 16戦のうち14戦で止まる。4つの対戦がそろうのは試行番号0と1だけ。
    server = serve(FightServer(POWERS, complete_limit=14))
    directory = invoke("search", "init", write_config(tmp_path), "--id", "s")["searchDir"]
    command = {"id": "r1", "candidateIds": ["team"], "runs": 4}
    invoke("search", "round", directory, "-", "--max-requests", 1, payload=command, code=2)
    server.complete_limit = None
    serve_replays(server)

    assert inspected(directory)["battles"] == 4
    named = inspected(directory, "--opponent", "rival", "--run-index", 3)
    assert (named["trial"]["runIndex"], named["battles"]) == (3, 4)


def test_the_usual_length_is_preferred_among_the_same_course(tmp_path, api):
    class Uneven(FightServer):
        """流れはどの試行も同じで、決着までのターンだけが違う。"""

        def _observe(self, path, seed, case, match, run_index):
            found = super()._observe(path, seed, case, match, run_index)
            return found | {"completedTurn": [15, 14, 5, 4, 3][run_index]}

    directory, server = played(tmp_path, server=Uneven(POWERS | {"UNIT_E": 5}), runs=5)
    serve_replays(server, completedTurn=5)

    found = inspected(directory)

    assert (found["trial"]["runIndex"], found["completedTurn"]) == (2, 5)


def test_a_replay_that_differs_from_the_saved_trial_is_refused(tmp_path, api):
    directory, server = played(tmp_path)
    serve_replays(server, outcome="DRAW", stages=[])

    message = failure(directory)

    assert "再生結果が一致しない" in message
    assert "outcome" in message and "stages" in message


@pytest.mark.parametrize(
    "changed",
    [
        {"finalHp": 123456},
        {"maximumHp": 123456},
        {"damageDealt": 1},
        {"damageTaken": 1},
        {"healingDone": 1},
        {"combatStatus": "UNKNOWN"},
    ],
)
def test_a_replay_with_other_unit_results_is_refused(tmp_path, api, changed):
    # 勝敗・決着ターン・編成の交代は同じで、ユニットの結果だけが違う。
    directory, server = played(tmp_path)
    serve_replays(server, unit_changes=changed)

    message = failure(directory)

    [name] = changed
    assert "再生結果が一致しない" in message
    assert f"units.{name}" in message
    assert not (Path(directory) / "traces").exists()


@pytest.mark.parametrize(
    ("flags", "expected"),
    [
        (("--opponent", "nobody"), "rival・weak"),
        (("--result", "draw"), "引き分け"),
        (("--run-index", "99"), "99"),
        (("--run-index", "1", "--result", "win"), "--run-index"),
        (("--phase", "confirmation"), "試行"),
    ],
)
def test_a_battle_that_is_not_there_is_named(tmp_path, api, flags, expected):
    directory, server = played(tmp_path)
    sent = serve_replays(server)

    assert expected in failure(directory, *flags)
    assert not sent


def test_the_text_says_where_the_battle_turned(tmp_path, api):
    directory, server = played(tmp_path)
    serve_replays(server)

    text = run("inspect", directory, "--candidate", "team", "--result", "lose").stdout

    assert "team" in text and "rival" in text
    assert "team 対 rival — 最も苦手な相手（勝率 75.0%）" in text
    assert "負けた4戦のうち4戦がこの流れ" in text
    rows = [[c.strip() for c in line.split("│")[1:-1]] for line in text.splitlines()
            if line.startswith("│")]  # fmt: skip
    assert ["負け", "自1-相1 負け → 自2-相1 負け", "4", "25.0%", "0（味方側）"] in rows
    assert ["1", "編成1", "編成1", "1", "負け", "全滅（0/1体）", "1/1体・HP 67%"] in rows
    assert "traces" in text


def test_inspect_adds_the_timeline_only_when_asked(tmp_path, api):
    directory, server = played(tmp_path)
    serve_replays(server)

    assert "timeline" not in inspected(directory)
    [turn] = inspected(directory, "--timeline")["timeline"]
    assert turn["turn"] == 1
    assert {"SKILL", "DEPLOYED", "FORMATION_DEFEATED"} <= {e["kind"] for e in turn["entries"]}
    # ターンを書けば、流れも出す。
    assert inspected(directory, "--turns", "1")["timeline"] == [turn]
    text = run("inspect", directory, "--candidate", "team", "--turns", "1").stdout
    assert "ターン1" in text and "SKL_FAKE_AS1" not in text and "FAKE_AS1" in text
    nothing = run("inspect", directory, "--candidate", "team", "--turns", "9").stdout
    assert "指定したターンの行動は無い" in nothing


@pytest.mark.parametrize("turns", ["x", "2-1", "-1", "1-", ""])
def test_a_wrong_turn_is_refused_before_the_replay(tmp_path, api, turns):
    directory, server = played(tmp_path)
    sent = serve_replays(server)

    result = run("inspect", directory, "--candidate", "team", f"--turns={turns}")

    assert result.exit_code == 1 and "--turns" in result.output
    assert not sent
