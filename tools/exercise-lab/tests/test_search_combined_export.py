"""複合戦術演習の `search export-formation`: 候補を編成ごとのファイルに分けて書き出す。"""

import copy

import pytest
import yaml

from combined_search import (
    ATTACK,
    CRITICAL,
    FORMATIONS,
    PLAYER_DATA,
    SPEED,
    change,
    failure,
    init,
    invoke,
    run,
    serve,
    start,
    unit,
    write_formation,
)

LIBRARY_NOTE = "コトハに攻撃力を寄せる"
MOVES = {"replaceMemories": True, "reorderMemories": True, "reorderFormations": True}
OPERATIONS = [
    {"kind": "swapMemories", "formationNumber": 2, "first": 0, "second": 1},
    {"kind": "swapFormations", "formationNumbers": [1, 3]},
]


def adopt(directory, *operations):
    payload = change(*(operations or OPERATIONS), label="採用案")
    return invoke("search", "propose", directory, "-", payload=payload)["proposals"][0]


def export(workspace, directory, *flags, candidate="採用案", name="saya"):
    args = ("search", "export-formation", directory, candidate, "--as", name)
    return (*args, "--formations-dir", workspace / "formations", *flags)


def written(workspace, name):
    return yaml.safe_load((workspace / "formations" / f"{name}.yaml").read_text(encoding="utf-8"))


def test_each_formation_becomes_its_own_file_that_starts_the_same_candidate(workspace):
    directory, _ = init(workspace, moves=MOVES)
    cid = adopt(directory)["candidateId"]

    result = invoke(*export(workspace, directory, "--note", LIBRARY_NOTE))

    ids = ["saya-1", "saya-2", "saya-3"]
    assert (result["candidateId"], result["labels"]) == (cid, ["採用案"])
    assert [
        (f["formationNumber"], f["formationId"], f["status"]) for f in result["formations"]
    ] == [(number, name, "WRITTEN") for number, name in enumerate(ids, start=1)]
    # 出撃順と、一緒に採用した組。
    assert result["start"] == start("saya", *ids)
    assert [written(workspace, name)["note"] for name in ids] == [
        f"{LIBRARY_NOTE}（複合戦術演習の出撃順 {n}/3: saya-1 → saya-2 → saya-3）" for n in (1, 2, 3)
    ]
    source = (workspace / "formations" / "saya-2.yaml").read_text(encoding="utf-8")
    assert f"探索 s の候補 {cid}（採用案）の編成2" in source

    _, again = init(workspace, "s2", starts=[result["start"]])
    [candidate] = again["initialCandidates"]
    assert candidate["candidateId"] == cid


def test_the_exported_formations_reproduce_the_saved_trials(workspace):
    directory, _ = init(workspace, moves=MOVES)
    adopt(directory)
    server = serve()
    payload = {"id": "r1", "candidateIds": ["採用案"], "runs": 3}
    invoke("search", "round", directory, "-", payload=payload)
    result = invoke(*export(workspace, directory))

    second, _ = init(workspace, "s2", starts=[result["start"]])
    invoke("search", "round", second, "-", payload=payload | {"candidateIds": ["saya"]})

    first, again = (request["cases"][0] for request in server.requests)
    assert first["allyFormations"] == again["allyFormations"]


def test_gears_the_player_data_does_not_have_are_written_in_every_formation(workspace):
    # UNIT_B は1番目の編成にだけギアを書いた。UNIT_C は設定で補った。
    first = copy.deepcopy(FORMATIONS["first"])
    first["units"][1]["gears"] = [ATTACK]
    write_formation(workspace, "first", first)
    directory, _ = init(
        workspace,
        trainingOverrides={"UNIT_C": {"gears": [CRITICAL], "level": 200}},
        starts=[start("baseline", "first", "second", "third")],
    )

    result = invoke(*export(workspace, directory, candidate="baseline"))

    gears = {
        name: {u["unitDefinitionId"]: u.get("gears") for u in written(workspace, name)["units"]}
        for name in ("saya-1", "saya-2", "saya-3")
    }
    assert gears == {
        "saya-1": {"UNIT_A": None, "UNIT_B": [ATTACK]},
        "saya-2": {"UNIT_B": [ATTACK]},
        "saya-3": {"UNIT_C": [CRITICAL]},
    }
    assert [f["gearUnitIds"] for f in result["formations"]] == [["UNIT_B"], ["UNIT_B"], ["UNIT_C"]]
    [note] = result["notes"]
    assert "UNIT_C のレベル" in note


def test_a_search_that_did_not_record_written_gears_gets_every_gear_written(workspace, monkeypatch):
    from exercise_lab import combined_search_config

    monkeypatch.setattr(combined_search_config, "WRITTEN_GEARS_SETTING", "unknown")
    directory, _ = init(workspace)

    invoke(*export(workspace, directory, candidate="baseline"))
    [unit_b] = written(workspace, "saya-2")["units"]
    assert unit_b["gears"] == PLAYER_DATA["units"]["UNIT_B"]["gears"] == [SPEED]


def test_nothing_is_written_when_one_file_exists_with_other_content(workspace):
    directory, _ = init(workspace)
    write_formation(workspace, "saya-3", {"units": [unit("UNIT_A")], "memoryDefinitionIds": []})

    message = failure(*export(workspace, directory, candidate="baseline"))

    assert "saya-3" in message
    assert not (workspace / "formations" / "saya-1.yaml").exists()


def test_exporting_the_same_formations_again_changes_nothing(workspace):
    directory, _ = init(workspace)
    invoke(*export(workspace, directory, candidate="baseline"))
    (workspace / "formations" / "saya-2.yaml").unlink()

    again = invoke(*export(workspace, directory, candidate="baseline"))
    assert [f["status"] for f in again["formations"]] == [
        "ALREADY_REGISTERED",
        "WRITTEN",
        "ALREADY_REGISTERED",
    ]


def test_a_dry_run_prints_every_file_without_writing(workspace):
    directory, _ = init(workspace)

    result = run(*export(workspace, directory, "--dry-run", candidate="baseline"))

    documents = list(yaml.safe_load_all(result.stdout))
    assert [[u["unitDefinitionId"] for u in d["units"]] for d in documents] == [
        ["UNIT_A", "UNIT_B"],
        ["UNIT_B"],
        ["UNIT_C"],
    ]
    assert all(f"# saya-{n}.yaml" in result.stdout for n in (1, 2, 3))
    assert not list((workspace / "formations").glob("saya*"))


@pytest.mark.parametrize("name", ["saya", "a{0}{b}"])
def test_a_single_formation_is_numbered_too(workspace, name):
    directory, _ = init(workspace, starts=[start("solo", "first")])

    result = invoke(*export(workspace, directory, candidate="solo", name=name))
    assert result["start"] == start(name, f"{name}-1")
    assert written(workspace, f"{name}-1")["note"] == f"複合戦術演習の出撃順 1/1: {name}-1"
