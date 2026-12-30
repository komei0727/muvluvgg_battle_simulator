"""複合戦術演習の1〜3編成を1つの候補として、初期設定から比較まで探索できる。"""

import json
from pathlib import Path

import pytest

from combined import ENCOUNTER_ID, ENEMIES
from combined_search import (
    ATTACK,
    CONFIG,
    CRITICAL,
    FORMATIONS,
    FRONT,
    SPEED,
    UNITS,
    change,
    failure,
    init,
    invoke,
    run,
    serve,
    start,
    unit,
    write_config,
    write_formation,
)
from mlgg_lab_common.experiments.layout import open_search
from mlgg_lab_common.interactive.rounds import ReplaceMemory, RoundInput

SECOND_MEMORY = {"kind": "replaceMemory", "formationNumber": 2, "index": 0, "memoryId": "MEM_Z"}
SWAP_SECOND = {"kind": "swapMemories", "formationNumber": 2, "first": 0, "second": 1}


# -- 初期設定 --------------------------------------------------------------------


def test_the_named_starts_become_candidates_with_their_sortie_order(workspace):
    directory, created = init(workspace)

    assert [(s["startId"], s["formationIds"]) for s in created["initialCandidates"]] == [
        ("baseline", ["first", "second", "third"]),
        ("reversed", ["third", "second", "first"]),
    ]
    listed = invoke("search", "candidates", directory)["candidates"]
    assert [row["labels"] for row in listed] == [["baseline"], ["reversed"]]
    baseline = listed[0]
    assert baseline["candidateId"] == created["initialCandidates"][0]["candidateId"]
    formations = baseline["candidate"]["formations"]
    assert [f["memoryDefinitionIds"] for f in formations] == [
        ["MEM_Y"],
        ["MEM_Y", "MEM_Z"],
        ["MEM_Z"],
    ]
    assert baseline["effectiveGears"] == [[[], [SPEED]], [[SPEED]], [[]]]
    with open_search(Path(directory)) as store:
        problem = store.load_problem()
    assert problem.fixed["encounterId"] == ENCOUNTER_ID
    assert [u["unitDefinitionId"] for u in problem.fixed["encounterUnits"]] == ENEMIES
    # 目的を省くと、1日に挑戦できる5回のうちのベスト。
    assert problem.method.settings["objective"] == {"metric": "EXPECTED_DAILY_BEST", "bestOf": 5}


@pytest.mark.parametrize(
    ("changes", "expected"),
    [
        ({"gear": {"mode": "ADJUSTABLE"}}, "ギア"),
        ({"constraints": {"statOrder": []}}, "statOrder"),
        ({"enemy": {"unitDefinitionId": "UNIT_TEX", "position": FRONT}}, "enemy"),
        ({"encounter": "ENC_UNKNOWN"}, "ENC_UNKNOWN"),
        ({"starts": [start("baseline", *["first"] * 4)]}, "formations"),
        ({"starts": [start("x", "first"), start("x", "second")]}, "重複"),
        ({"starts": [start("c-0123456789abcdef01234567", "first")]}, "ラベル"),
        ({"starts": [{"id": "x", "formations": [FORMATIONS["first"]]}]}, "library"),
        ({"space": {"fixedUnits": [{"unitDefinitionId": "UNIT_A"}]}}, "formationSpaces"),
        (
            {"space": CONFIG["space"] | {"allowDuplicateUnits": True}},
            "allowDuplicateUnits",
        ),
        ({"formationSpaces": [{"formationNumber": 1}, {"formationNumber": 1}]}, "重複"),
        ({"formationSpaces": [{"formationNumber": 2}], "starts": [start("x", "first")]}, "2"),
        ({"appearances": {"default": 1}}, "UNIT_B が 2 編成にいる"),
        ({"trainingOverrides": {"UNIT_TEX": {"level": 300}}}, "trainingOverrides"),
        ({"space": CONFIG["space"] | {"unitPool": [*UNITS, "UNIT_TEX"]}}, "UNIT_TEX"),
        ({"space": {}}, "unitPool"),
    ],
)
def test_settings_the_mode_cannot_honour_are_rejected(workspace, changes, expected):
    message = failure("search", "init", write_config(workspace, **changes))

    assert expected in message
    assert not (workspace / "searches").exists()


def test_omitted_pools_are_the_entries_of_every_start(workspace):
    directory, _ = init(workspace, space=None, moves={"moveUnits": True})

    with open_search(Path(directory)) as store:
        problem = store.load_problem()
    assert problem.space.unit_pool == UNITS
    assert [s.memory_pool for s in problem.formation_spaces] == [["MEM_Y", "MEM_Z"]] * 3


# -- ギア ----------------------------------------------------------------------


def test_gears_written_in_a_start_are_used_wherever_the_unit_goes(workspace):
    write_formation(
        workspace, "first", {"units": [unit("UNIT_C", gears=[ATTACK])], "memoryDefinitionIds": []}
    )
    write_formation(workspace, "third", {"units": [unit("UNIT_A")], "memoryDefinitionIds": []})
    directory, created = init(workspace, starts=[start("baseline", "first", "second", "third")])
    assert any("UNIT_C" in w and "起点の編成に書いたギア" in w for w in created["warnings"])

    swap = {"kind": "replaceUnit", "formationNumber": 3, "index": 0, "unitId": "UNIT_C"}
    server = serve()
    invoke(
        "search",
        "round",
        directory,
        "-",
        payload={
            "id": "r",
            "runs": 1,
            "proposals": [{"parentId": "baseline", "operations": [swap]}],
        },
    )
    [case] = server.requests[0]["cases"]
    sent = [case["allyFormations"][n]["units"][0]["enhancement"] for n in (0, 2)]
    assert [s["gears"] for s in sent] == [[ATTACK], [ATTACK]]
    assert [s["level"] for s in sent] == [220, 220]


def formation_of(uid, **extra):
    return {"units": [unit(uid, **extra)], "memoryDefinitionIds": []}


@pytest.mark.parametrize("written", ["second", "third"])
@pytest.mark.parametrize("gears", [[CRITICAL], []])
def test_a_reappearance_without_gears_wears_the_gears_written_elsewhere(workspace, written, gears):
    # 手持ちの記録（SPEED）と違うギアを、片方の編成にだけ書く。書く側が先でも後でも同じ。
    write_formation(workspace, "second", formation_of("UNIT_B"))
    write_formation(workspace, "third", formation_of("UNIT_B"))
    write_formation(workspace, written, formation_of("UNIT_B", gears=gears))

    directory, created = init(
        workspace, starts=[start("baseline", "second", "third"), start("x", "first")]
    )

    [warning] = [w for w in created["warnings"] if "起点の編成に書いたギア" in w]
    assert "UNIT_B" in warning
    baseline, other = invoke("search", "candidates", directory)["candidates"]
    assert baseline["effectiveGears"] == [[gears], [gears]]
    # 別の起点の編成でも、省略したユニットは同じギアになる。
    assert other["effectiveGears"] == [[[], gears]]


def test_written_gears_work_without_player_data(workspace):
    write_formation(workspace, "second", formation_of("UNIT_B", gears=[ATTACK]))
    directory, created = init(workspace, inputs={"formationsDir": "formations"})
    [warning] = [w for w in created["warnings"] if "学園レベルを全系統1" in w]
    assert "起点の編成に書いたギア" in warning

    server = serve()
    invoke("search", "round", directory, "-", payload={
        "id": "r", "candidateIds": ["baseline"], "runs": 1,
    })  # fmt: skip
    [case] = server.requests[0]["cases"]
    assert case["allyFormations"][1]["units"][0]["enhancement"]["gears"] == [ATTACK]


def test_units_recorded_with_few_gears_are_named_in_one_warning(workspace):
    # ギアは固定なので、記録の少ないユニットを候補に入れると、その状態のまま低く評価される。
    _, created = init(workspace)

    [warning] = [w for w in created["warnings"] if "ギアの記録が少ない" in w]
    assert "UNIT_B（1個）" in warning and "UNIT_C（0個）" in warning
    # 記録そのものが無いユニットには、別の注意が出る。
    assert "UNIT_A" not in warning


def test_gears_written_in_a_start_count_as_the_gears_of_the_unit(workspace):
    three = [ATTACK, CRITICAL, SPEED]
    write_formation(workspace, "third", formation_of("UNIT_C", gears=three))
    _, created = init(workspace)

    [warning] = [w for w in created["warnings"] if "ギアの記録が少ない" in w]
    assert "UNIT_B（1個）" in warning and "UNIT_C" not in warning


def test_two_different_written_gears_for_one_unit_are_rejected(workspace):
    write_formation(workspace, "second", formation_of("UNIT_B", gears=[CRITICAL]))
    write_formation(workspace, "third", formation_of("UNIT_B", gears=[ATTACK]))

    message = failure("search", "init", write_config(workspace))
    assert "UNIT_B" in message and "ギア" in message
    assert "起点 baseline の編成2" in message and "起点 baseline の編成3" in message


# -- 変更案 --------------------------------------------------------------------


def test_an_operation_changes_only_the_numbered_formation(workspace):
    directory, _ = init(workspace)

    [entry] = invoke(
        "search", "propose", directory, "-", payload=change(SWAP_SECOND, label="swapped")
    )["proposals"]

    assert entry["status"] == "REGISTERED"
    assert entry["diff"] == {
        "formationOrder": None,
        "unitMoves": [],
        "formations": [
            {
                "formationNumber": 2,
                "beforeFormationNumber": 2,
                "units": [],
                "memories": {"before": ["MEM_Y", "MEM_Z"], "after": ["MEM_Z", "MEM_Y"]},
            }
        ],
    }
    rows = invoke("search", "candidates", directory)["candidates"]
    by_label = {row["labels"][0]: row["candidate"]["formations"] for row in rows}
    assert by_label["swapped"][0] == by_label["baseline"][0]
    assert by_label["swapped"][2] == by_label["baseline"][2]


@pytest.mark.parametrize(
    ("operation", "expected"),
    [
        ({"kind": "swapMemories", "first": 0, "second": 1}, "formationNumber"),
        ({"kind": "setGears", "formationNumber": 1, "index": 0, "gears": []}, "ギア"),
        (
            {"kind": "replaceGear", "formationNumber": 1, "index": 0, "gearIndex": 0, "gear": None},
            "ギア",
        ),
        ({"kind": "moveMemory", "formationNumber": 2, "index": 0, "destination": 9}, "編成2"),
        (SECOND_MEMORY, "重複"),
        ({"kind": "replaceUnit", "formationNumber": 1, "index": 0, "unitId": "UNIT_B"}, "重複"),
    ],
)
def test_a_broken_change_is_rejected_with_its_reason(workspace, operation, expected):
    directory, _ = init(workspace)

    [entry] = invoke("search", "propose", directory, "-", payload=change(operation), code=1)[
        "proposals"
    ]

    assert entry["status"] == "REJECTED"
    assert any(expected in p for p in entry["problems"])


def test_a_formation_number_beyond_the_parent_is_rejected(workspace):
    directory, _ = init(workspace, starts=[start("baseline", "first", "second")])
    operation = SWAP_SECOND | {"formationNumber": 3}

    [entry] = invoke("search", "propose", directory, "-", payload=change(operation), code=1)[
        "proposals"
    ]
    assert "編成3" in entry["problems"][0]


def test_per_formation_spaces_and_the_appearance_limit_judge_changes(workspace):
    directory, _ = init(
        workspace,
        starts=[start("baseline", "first", "second", "third")],
        appearances={"units": {"UNIT_A": 1}},
        formationSpaces=[
            {"formationNumber": 1, "fixedUnits": [{"unitDefinitionId": "UNIT_A"}]},
            {"formationNumber": 2, "memoryPool": ["MEM_Y", "MEM_Z"], "minMemories": 2},
        ],
    )

    def problems(operation):
        [entry] = invoke(
            "search", "propose", directory, "-", "--dry-run", payload=change(operation), code=1
        )["proposals"]
        return entry["problems"]

    replace = {"kind": "replaceUnit", "index": 0}
    assert problems(replace | {"formationNumber": 1, "unitId": "UNIT_C"}) == [
        "編成1: 固定ユニット UNIT_A が無い"
    ]
    assert problems(replace | {"formationNumber": 3, "unitId": "UNIT_A"}) == [
        "ユニット UNIT_A が 2 編成にいる（登場回数の上限 1）"
    ]


# -- 評価 ----------------------------------------------------------------------


def comparison(directory):
    return invoke("compare", directory, "--baseline", "baseline", "--json")


ROUND = {
    "id": "pilot",
    "candidateIds": ["baseline"],
    "proposals": [{"parentId": "baseline", "operations": [SWAP_SECOND]}],
}


def test_a_changed_memory_is_compared_by_the_total_score_of_all_formations(workspace):
    directory, _ = init(workspace)
    server = serve()

    done = invoke("search", "round", directory, "-", payload=ROUND)

    assert done["openRound"] is None and done["budget"]["submitted"] == 10
    for case in server.requests[0]["cases"]:
        assert case["encounterId"] == ENCOUNTER_ID
        assert len(case["allyFormations"]) == 3
    row = next(r for r in comparison(directory)["comparisons"] if r["pairedRuns"])
    assert row["pairedRuns"] == 5
    with (
        open_search(Path(directory)) as store,
        store.open_evaluation(store.rounds()[0].evaluation_id) as repo,
    ):
        cases = {r.candidate_id: r.case_id for r in store.requests()}
        totals = [
            r.observation["totalScore"]
            for r in repo.results()
            if r.case_id == cases[row["candidateId"]]
        ]
    assert row["meanScore"]["candidate"] == pytest.approx(sum(totals) / 5)
    # 比較の表も出せる。
    table = run("compare", directory, "--baseline", "baseline")
    assert table.exit_code == 0, table.output


def test_starts_with_different_numbers_of_formations_are_compared_as_a_whole(workspace):
    directory, _ = init(
        workspace, starts=[start("baseline", "first", "second"), start("x", "first")]
    )
    serve()
    command = {"id": "r", "candidateIds": ["baseline", "x"]}
    invoke("search", "round", directory, "-", payload=command)

    [row] = comparison(directory)["comparisons"]
    assert row["pairedRuns"] == 5
    [difference] = row["changes"]["formations"]
    assert difference["formationNumber"] == 2
    assert difference["before"]["memoryDefinitionIds"] == ["MEM_Y", "MEM_Z"]
    assert difference["after"] is None


def test_an_interrupted_round_ends_with_the_same_comparison(workspace):
    straight, _ = init(workspace, "straight")
    serve()
    invoke("search", "round", straight, "-", payload=ROUND)

    paused, _ = init(workspace, "paused")
    server = serve(complete_limit=2)
    stopped = invoke("search", "round", paused, "-", "--max-requests", 1, payload=ROUND, code=2)
    assert stopped["openRound"]["completedRuns"] == 2
    server.complete_limit = None
    resumed = invoke("search", "resume", paused)

    assert resumed["openRound"] is None

    def without_references(result):
        for row in result["comparisons"]:
            row.pop("representativeTrials")
        return result

    assert without_references(comparison(paused)) == without_references(comparison(straight))


def test_completed_trials_are_reused_and_the_budget_stops_the_round(workspace):
    directory, _ = init(
        workspace,
        starts=[start("baseline", "first", "second", "third")],
        execution=CONFIG["execution"] | {"budget": {"maxSubmittedRuns": 25}},
    )
    server = serve()
    command = {"id": "a", "candidateIds": ["baseline"]}
    invoke("search", "round", directory, "-", payload=command)
    again = invoke("search", "round", directory, "-", payload=command | {"id": "b", "runs": 8})

    assert again["budget"]["submitted"] == 8
    assert [c["runIndices"] for c in server.requests[1]["cases"]] == [[5, 6, 7]]
    # 確認の取り置き（10試行）を割り込む指示は送らない。
    over = run("search", "round", directory, "-", payload=command | {"id": "c", "runs": 20})
    assert over.exit_code == 1
    assert json.loads(over.stdout)["execution"]["stopReason"] == "BUDGET_EXHAUSTED"
    assert len(server.requests) == 2

    planned = invoke("search", "plan", directory, "--count", 1, "--runs", 5, "--format", "json")
    assert planned["fits"] is True


# -- 対応していないコマンド --------------------------------------------------------


@pytest.mark.parametrize(
    "args",
    [
        ("search", "show", "DIR", "baseline"),
        ("search", "stat-plans", "DIR", "--parent", "baseline"),
        ("search", "repair", "DIR", "-"),
        ("search", "target-rate", "DIR", "--candidate", "baseline"),
        ("search", "candidates", "DIR", "--parent", "baseline", "--kind", "memory"),
    ],
)
def test_commands_that_read_one_formation_say_they_are_unsupported(workspace, args):
    directory, _ = init(workspace)

    message = failure(*(directory if a == "DIR" else a for a in args), payload=change(SWAP_SECOND))
    assert "複合戦術演習" in message and "対応していない" in message


# -- 戦術演習の入出力 --------------------------------------------------------------


def test_operations_without_a_formation_number_are_dumped_as_before():
    operation = ReplaceMemory(index=0, memoryId="MEM_Y")

    # 送信済みの指示の照合はこの出力のハッシュで行うので、項目が増えてはならない。
    assert operation.model_dump(mode="json", by_alias=True) == {
        "kind": "replaceMemory",
        "index": 0,
        "memoryId": "MEM_Y",
    }
    command = RoundInput.model_validate(
        {
            "id": "r",
            "proposals": [
                {
                    "parentId": "c",
                    "operations": [
                        {"kind": "setGears", "index": 0, "gears": None},
                        SECOND_MEMORY,
                    ],
                }
            ],
        }
    )
    [dumped] = command.model_dump(mode="json", by_alias=True)["proposals"]
    assert dumped["operations"] == [{"kind": "setGears", "index": 0, "gears": None}, SECOND_MEMORY]
