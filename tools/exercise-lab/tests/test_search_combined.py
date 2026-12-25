"""複合戦術演習の1〜3編成を1つの候補として、初期設定から比較まで探索できる。"""

import copy
import json
from pathlib import Path

import httpx
import pytest
import respx
import yaml
from typer.testing import CliRunner

from combined import CATALOG_BODY, ENCOUNTER_ID, ENEMIES
from exercise_lab.cli import app
from exercise_lab.search_round import ReplaceMemory, RoundInput
from mlgg_lab_common.experiments.layout import open_search
from mlgg_lab_common.inputs.catalog import CATALOG_PATH
from mlgg_lab_common.testing import FakeEvaluationServer

URL = "http://localhost:3000"
EVALUATION_PATH = "/api/v1/combined-exercise-evaluations"
SPEED = {"stat": "ACTION_SPEED", "tier": "III", "grade": "A"}
ATTACK = {"stat": "ATTACK", "tier": "III", "grade": "S"}
CRITICAL = {"stat": "CRITICAL_RATE", "tier": "II", "grade": "S"}
PLAYER_DATA = {
    "schemaVersion": 1,
    "academyLevels": {"unitTypes": {}, "attributes": {"SHY": 40}},
    "units": {"UNIT_B": {"level": 260, "gears": [SPEED]}, "UNIT_C": {"level": 220, "gears": []}},
}
UNITS = ["UNIT_A", "UNIT_B", "UNIT_C"]
FRONT, REAR = {"column": 0, "row": "FRONT"}, {"column": 0, "row": "REAR"}


def unit(uid, position=FRONT, **extra):
    return {"unitDefinitionId": uid, "position": position} | extra


FORMATIONS = {
    "first": {"units": [unit("UNIT_A"), unit("UNIT_B", REAR)], "memoryDefinitionIds": ["MEM_Y"]},
    "second": {"units": [unit("UNIT_B")], "memoryDefinitionIds": ["MEM_Y", "MEM_Z"]},
    "third": {"units": [unit("UNIT_C")], "memoryDefinitionIds": ["MEM_Z"]},
}


def start(start_id, *formation_ids):
    return {"id": start_id, "formations": [{"library": f} for f in formation_ids]}


CONFIG = {
    "encounter": ENCOUNTER_ID,
    "starts": [
        start("baseline", "first", "second", "third"),
        start("reversed", "third", "second", "first"),
    ],
    "inputs": {"formationsDir": "formations", "playerData": "player-data.json"},
    "moves": {
        "replaceUnits": True,
        "moveUnits": True,
        "replaceMemories": True,
        "reorderMemories": True,
    },
    "space": {"unitPool": UNITS, "memoryPool": ["MEM_Y", "MEM_Z"]},
    "trials": {
        "screeningRuns": 5,
        "finalists": 1,
        "confirmationRuns": 5,
        "confirmationSeed": "holdout",
    },
    "execution": {
        "candidateSeed": "gen",
        "battleSeed": "pilot",
        "budget": {"maxSubmittedRuns": 200},
    },
    "output": {"searchesDir": "searches"},
}


@pytest.fixture
def workspace(tmp_path):
    (tmp_path / "formations").mkdir()
    for name, body in FORMATIONS.items():
        write_formation(tmp_path, name, body)
    (tmp_path / "player-data.json").write_text(json.dumps(PLAYER_DATA), encoding="utf-8")
    with respx.mock:
        respx.get(URL + CATALOG_PATH).respond(200, json=CATALOG_BODY)
        yield tmp_path


def write_formation(tmp_path, name, body):
    (tmp_path / "formations" / f"{name}.yaml").write_text(yaml.safe_dump(body), encoding="utf-8")


def write_config(tmp_path, **changes) -> Path:
    config = copy.deepcopy(CONFIG) | changes
    path = tmp_path / "evaluation.yaml"
    path.write_text(
        yaml.safe_dump({k: v for k, v in config.items() if v is not None}), encoding="utf-8"
    )
    return path


def run(*args, payload=None):
    return CliRunner().invoke(
        app, list(map(str, args)), input=None if payload is None else json.dumps(payload)
    )


def invoke(*args, payload=None, code=0):
    result = run(*args, payload=payload)
    assert result.exit_code == code, (result.output, result.exception)
    return json.loads(result.stdout)


def failure(*args, payload=None):
    result = run(*args, payload=payload)
    assert result.exit_code == 1, (result.output, result.exception)
    return result.output


def init(tmp_path, search_id="s", **changes):
    result = invoke("search", "init", write_config(tmp_path, **changes), "--id", search_id)
    return result["searchDir"], result


def serve(**options) -> FakeEvaluationServer:
    server = FakeEvaluationServer(encounters={ENCOUNTER_ID: ENEMIES}, **options)

    def evaluate(request):
        exchange = server.post_json(EVALUATION_PATH, json.loads(request.content))
        return httpx.Response(200, content=exchange.body)

    respx.post(URL + EVALUATION_PATH).mock(side_effect=evaluate)
    return server


def change(*operations, parent="baseline", **extra):
    return {"parent": parent, "operations": list(operations)} | extra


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
        "formations": [
            {
                "formationNumber": 2,
                "units": [],
                "memories": {"before": ["MEM_Y", "MEM_Z"], "after": ["MEM_Z", "MEM_Y"]},
            }
        ]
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
        ("search", "combine", "DIR", "--base", "baseline", "--axis", "baseline"),
        ("search", "target-rate", "DIR", "--candidate", "baseline"),
        ("search", "export-formation", "DIR", "baseline", "--as", "x", "--formations-dir", "DIR"),
        ("search", "report", "DIR", "--baseline", "baseline"),
        ("search", "candidates", "DIR", "--parent", "baseline", "--kind", "memory"),
        ("inspect", "DIR", "--candidate", "baseline", "--run-index", "0"),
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
