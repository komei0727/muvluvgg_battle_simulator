"""複合戦術演習の `inspect`: 編成番号と登場回数を区別して再生の要約を出す。"""

import pytest

from combined_search import (
    change,
    event,
    failure,
    init,
    invoke,
    roster_of,
    run,
    serve,
    serve_replays,
    start,
)
from exercise_lab.search_inspect import _summarize

SWAP_SECOND = {"kind": "swapMemories", "formationNumber": 2, "first": 0, "second": 1}


def searched(workspace, *references, **changes):
    """`references` を3試行ずつ評価した探索。"""
    directory, _ = init(workspace, **changes)
    if "changed" in references:
        invoke("search", "propose", directory, "-", payload=change(SWAP_SECOND, label="changed"))
    server = serve()
    payload = {"id": "r1", "candidateIds": list(references), "runs": 3}
    invoke("search", "round", directory, "-", payload=payload)
    return directory, server


def inspect(directory, candidate, *flags, run_index=0):
    return invoke("inspect", directory, "--candidate", candidate, "--run-index", run_index, *flags)


def stages_of(replay):
    return {stage["formationNumber"]: stage["score"] for stage in replay["result"]["stages"]}


# -- 再生と照合 ------------------------------------------------------------------


def test_a_saved_trial_is_replayed_with_the_same_total_and_formation_scores(workspace):
    directory, server = searched(workspace, "baseline", "changed")
    sent = serve_replays(server)

    [entry] = inspect(directory, "changed", "--baseline", "baseline", run_index=2)["trials"]

    assert [payload["replay"]["runIndex"] for payload in sent] == [2, 2]
    saved = invoke("compare", directory, "--baseline", "baseline", "--json")
    row = next(r for r in saved["comparisons"] if r["pairedRuns"])
    before, after = stages_of(entry["baseline"]), stages_of(entry["candidate"])
    assert sum(after.values()) == entry["candidate"]["result"]["totalScore"]
    assert before[1] == after[1] and before[2] != after[2]
    assert row["pairedRuns"] == 3
    assert [stage["score"] for stage in entry["delta"]["stages"]] == [
        after[number] - before[number] for number in (1, 2, 3)
    ]


def test_a_replay_with_other_formation_scores_is_refused(workspace):
    directory, server = searched(workspace, "baseline")
    serve_replays(server, stage_shift=1)

    output = failure("inspect", directory, "--candidate", "baseline", "--run-index", 0)

    assert "一致しない" in output and "stages" in output and "totalScore" not in output


def test_a_formation_only_one_side_has_makes_no_difference_value(workspace):
    directory, server = searched(
        workspace,
        "baseline",
        "x",
        starts=[start("baseline", "first", "second"), start("x", "first")],
    )
    serve_replays(server)

    [entry] = inspect(directory, "x", "--baseline", "baseline")["trials"]
    assert entry["delta"]["stages"][1] == {
        "formationNumber": 2,
        "score": None,
        "breakCount": None,
        "survivedTurns": None,
    }
    message = failure(
        "inspect", directory, "--candidate", "x", "--run-index", 0, "--formation", 2
    )  # fmt: skip
    assert "編成2" in message


# -- 編成番号での絞り込みと、登場の区別 --------------------------------------------------


def test_each_appearance_of_a_unit_has_its_own_row(workspace):
    # UNIT_B は1番目と2番目の編成にいる。
    directory, server = searched(workspace, "baseline")
    serve_replays(server)

    [entry] = inspect(directory, "baseline")["trials"]
    replay = entry["candidate"]

    scores = stages_of(replay)
    assert replay["scoreBySkill"] == {
        "SKL_UNIT_A_AS1@1": scores[1],
        "SKL_UNIT_B_AS1@2#2": scores[2],
        "SKL_UNIT_C_AS1@3": scores[3],
    }
    assert [
        (
            unit["unitId"],
            unit["unitDefinitionId"],
            unit["formationNumber"],
            unit["appearanceNumber"],
        )
        for unit in replay["units"]
        if unit["side"] == "ALLY"
    ] == [
        ("UNIT_A@1", "UNIT_A", 1, 1),
        ("UNIT_B@1", "UNIT_B", 1, 1),
        ("UNIT_B@2#2", "UNIT_B", 2, 2),
        ("UNIT_C@3", "UNIT_C", 3, 1),
    ]
    view = inspect(directory, "baseline", "--view", "damage-by-unit", "--format", "json")
    assert {row["key"]: row["label"] for row in view["rows"]} == {
        "UNIT_A@1": "UNIT_A（編成1）",
        "UNIT_B@2#2": "UNIT_B（編成2・2回目）",
        "UNIT_C@3": "UNIT_C（編成3）",
    }


def test_one_formation_can_be_picked_out(workspace):
    directory, server = searched(workspace, "baseline", "changed")
    serve_replays(server)

    [entry] = inspect(directory, "baseline", "--formation", 2)["trials"]
    replay = entry["candidate"]
    score = stages_of(replay)[2]
    assert replay["scoreBySkill"] == {"SKL_UNIT_B_AS1@2#2": score}
    assert [queue["formationNumber"] for queue in replay["actionQueues"]] == [2]
    assert sum(replay["scoreByTurn"].values()) == score

    flags = ["--baseline", "baseline", "--formation", 2, "--view", "damage-by-skill"]
    view = inspect(directory, "changed", *flags, "--format", "json")
    assert view["formationNumber"] == 2
    assert [row["key"] for row in view["rows"]] == ["SKL_UNIT_B_AS1@2#2"]
    assert view["total"]["baseline"] == score
    table = run("inspect", directory, "--candidate", "changed", "--run-index", 0, *flags)
    assert "編成2" in table.output.splitlines()[0]


def test_the_opening_order_is_shown_for_every_formation(workspace):
    directory, server = searched(workspace, "baseline", "reversed")
    serve_replays(server)
    flags = ["--view", "opening-order"]

    view = inspect(directory, "baseline", "--baseline", "reversed", *flags, "--format", "json")

    assert [(t["runIndex"], t["formationNumber"]) for t in view["trials"]] == [
        (0, 1),
        (0, 2),
        (0, 3),
    ]
    first = view["trials"][0]["rows"]
    assert [row["unitId"] for row in first][:2] == ["UNIT_A@1", "UNIT_B@1"]
    # 同じ番号の編成どうしで並べる。
    assert first[0]["baseline"]["unitId"] == "UNIT_C@1"
    text = run("inspect", directory, "--candidate", "baseline", "--run-index", 0, *flags).output
    assert "試行 0・編成2 のはじめの行動順" in text and "UNIT_B（編成2・2回目）" in text


def test_the_formation_option_needs_a_combined_search(tmp_path, api):
    from stat_search_engine import init as tactical_init

    directory = tactical_init(tmp_path, {})

    message = failure(
        "inspect", directory, "--candidate", "team", "--run-index", 0, "--formation", 1
    )  # fmt: skip
    assert "--formation" in message and "複合戦術演習" in message


# -- 要約の帰属 ------------------------------------------------------------------


def two_formations(*events, stages=(100, 250)):
    """編成1に UNIT_A、編成2に UNIT_A（2回目）と UNIT_B がいる試行。"""
    roster = roster_of([["UNIT_A"], ["UNIT_A", "UNIT_B"]], ["UNIT_ESCORT", "UNIT_BOSS"])
    states = [row | {"combatStats": {"attack": 10}} for row in roster]
    return {
        "result": {
            "totalScore": sum(stages),
            "stages": [
                {"formationNumber": n, "score": score} for n, score in enumerate(stages, start=1)
            ],
        },
        "unitRoster": roster,
        "initialState": {"units": [states[0], *states[3:]]},
        "stateTransitions": [{"delta": {"addedUnits": states[1:3]}}],
        "events": list(events),
    }


DEPLOYED = {"side": "ALLY", "formationNumber": 2}


def test_damage_left_by_an_earlier_formation_counts_for_the_formation_in_battle():
    body = two_formations(
        event(1, "MEMORY_TRIGGERED", {"memoryDefinitionId": "MEM_X"}, turn=0, skillUseId="m1"),
        event(2, "EXERCISE_SCORE_ACCUMULATED", {"totalScore": 100}, turn=0, parentSequence=1),
        event(3, "FORMATION_DEPLOYED", DEPLOYED, turn=6, stateTransitionIndex=0),
        event(4, "MEMORY_TRIGGERED", {"memoryDefinitionId": "MEM_X"}, turn=6, skillUseId="m2"),
        event(5, "EXERCISE_SCORE_ACCUMULATED", {"totalScore": 150}, turn=6, parentSequence=4),
        # 編成1のユニットが残した継続ダメージ。
        event(6, "CONTINUOUS_DAMAGE_APPLIED", {}, turn=6, sourceUnitId="ally:1"),
        event(7, "EXERCISE_SCORE_ACCUMULATED", {"totalScore": 350}, turn=6, parentSequence=6),
    )

    assert _summarize(body, set(), set(), 12)["scoreBySkill"] == {
        "MEM_X@1": 100,
        "MEM_X@2": 50,
        "CONTINUOUS_DAMAGE:UNIT_A@1": 200,
    }
    second = _summarize(body, set(), set(), 12, formation=2)
    assert second["scoreBySkill"] == {"MEM_X@2": 50, "CONTINUOUS_DAMAGE:UNIT_A@1": 200}
    assert second["scoreByUnit"] == {"MEMORY@2": 50, "UNIT_A@1": 200}
    assert second["memoryTriggers"] == {"MEM_X@2": 1}


def test_a_passive_skill_carries_the_appearance_of_its_owner():
    body = two_formations(
        event(1, "FORMATION_DEPLOYED", DEPLOYED, turn=6, stateTransitionIndex=0),
        event(
            2,
            "PASSIVE_ACTIVATED",
            {"skillDefinitionId": "SKL_A_PS1", "actorUnitId": "ally:2"},
            turn=6,
            skillUseId="p1",
            sourceUnitId="ally:2",
        ),
        event(3, "EXERCISE_SCORE_ACCUMULATED", {"totalScore": 9}, turn=6, skillUseId="p1"),
        stages=(0, 9),
    )

    assert _summarize(body, set(), set(), 12)["scoreBySkill"] == {"SKL_A_PS1@2#2": 9}


def test_events_name_the_appearance_and_a_unit_filter_accepts_the_plain_id():
    def applied(sequence, target, instance):
        details = {
            "effectActionDefinitionId": "ACT_X",
            "targetUnitId": target,
            "effectInstanceId": instance,
            "magnitude": 1,
        }
        return event(sequence, "EFFECT_APPLIED", details, turn=6, sourceUnitId="enemy:1")

    selection = {
        "skillDefinitionId": "SKL_X",
        "bindings": [{"targetBindingId": "TGT", "selectedTargetUnitIds": ["ally:3"]}],
    }
    body = two_formations(
        applied(1, "ally:1", "e1"),
        event(2, "FORMATION_DEPLOYED", DEPLOYED, turn=6, stateTransitionIndex=0),
        applied(3, "ally:2", "e2"),
        applied(4, "ally:3", "e3"),
        event(5, "TARGETS_SELECTED", selection, turn=6, sourceUnitId="ally:2"),
    )

    def targets(units, **options):
        rows = _summarize(body, units, set(), 12, **options)["effectEvents"]["events"]
        return [(row["formationNumber"], row["targetUnitId"]) for row in rows]

    assert targets({"UNIT_A"}) == [(1, "UNIT_A@1"), (2, "UNIT_A@2#2")]
    assert targets({"UNIT_A@2#2"}) == [(2, "UNIT_A@2#2")]
    # 1編成に同じユニットは1体なので、編成番号だけでも再登場を選べる。
    assert targets({"UNIT_A@2"}) == [(2, "UNIT_A@2#2")]
    assert targets({"UNIT_A@1"}) == [(1, "UNIT_A@1")]
    assert targets({"UNIT_B@1"}) == []
    assert targets(set(), formation=1) == [(1, "UNIT_A@1")]
    [selected] = _summarize(body, set(), set(), 12)["targetSelections"]["events"]
    # 退いた編成のユニットは、選択時の味方の攻撃力に出さない。
    assert [row["unitId"] for row in selected["allyAttackAtSelection"]] == [
        "UNIT_A@2#2",
        "UNIT_B@2",
    ]


@pytest.mark.parametrize("formation", [0, 4])
def test_the_formation_number_is_between_one_and_three(workspace, formation):
    directory, _ = init(workspace)

    result = run(
        "inspect", directory, "--candidate", "baseline", "--run-index", 0, "--formation", formation
    )
    assert result.exit_code == 2
