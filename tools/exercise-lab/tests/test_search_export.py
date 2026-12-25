"""`search export-formation`: 候補をギアの変更ごと編成ライブラリへ書き、次の探索の起点にする。"""

import json
from pathlib import Path

import pytest
import yaml

from mlgg_lab_common.api.preview import EXERCISE_PREVIEW_PATH
from mlgg_lab_common.inputs.library import load_formation_library_entry
from stat_search_engine import ATTACK_S, CRIT, SPEED_A, URL, init, invoke

OUT = {"UNIT_OUT": [SPEED_A, SPEED_A]}
MOVES = "moves: { replaceUnits: true, replaceMemories: true, moveUnits: true }\n"
SPACE = (
    "space: { unitPool: [UNIT_A, UNIT_B, UNIT_C, UNIT_OUT], memoryPool: [MEM_PLAIN, MEM_CAP] }\n"
)


def search(tmp_path, gears, **options):
    options = {"memories": "MEM_PLAIN", "settings": MOVES + SPACE} | options
    return init(tmp_path, gears, **options)


def gears(index, *items):
    return {"kind": "setGears", "index": index, "gears": list(items)}


def propose(directory, *operations, label="採用案", parent="team", code=0):
    request = {"parent": parent, "label": label, "operations": list(operations)}
    result = invoke("search", "propose", directory, "-", payload=request, code=code)
    return json.loads(result.stdout)["proposals"][0]


def export(tmp_path, directory, *flags, candidate="採用案", formation="carry", code=0):
    return invoke(
        "search",
        "export-formation",
        directory,
        candidate,
        "--as",
        formation,
        "--formations-dir",
        tmp_path / "inputs",
        *flags,
        code=code,
    )


def restart(tmp_path, *, gear="mode: ADJUSTABLE", start="carry", code=0):
    """同じ設定で、起点とギア条件だけを替えた探索。"""
    lines = (tmp_path / "evaluation.yaml").read_text(encoding="utf-8").splitlines()
    replaced = [
        f"starts: [{start}]"
        if line.startswith("starts:")
        else f"gear: {{ {gear} }}"
        if line.startswith("gear:")
        else line
        for line in lines
    ]
    config = tmp_path / "next.yaml"
    config.write_text("\n".join(replaced) + "\n", encoding="utf-8")
    result = invoke("search", "init", config, code=code)
    return json.loads(result.stdout)["searchDir"] if code == 0 else result.output


def sent(api, directory, label):
    """`search show` がその候補について送る味方の編成。"""
    invoke("search", "show", directory, label)
    route = next(r for r in api.routes if r.calls and EXERCISE_PREVIEW_PATH in str(r.pattern))
    return json.loads(route.calls.last.request.content)["allyFormation"]


def registered(directory):
    result = invoke("search", "candidates", directory)
    return {
        label: entry
        for entry in json.loads(result.stdout)["candidates"]
        for label in entry["labels"]
    }


@pytest.mark.parametrize(
    ("owned", "operations"),
    [
        pytest.param(OUT, [gears(0, SPEED_A)], id="編成の外のユニットから"),
        pytest.param(
            {"UNIT_B": [SPEED_A, CRIT]}, [gears(0, SPEED_A), gears(1, CRIT)], id="編成の中から"
        ),
    ],
)
def test_the_exported_formation_starts_the_same_candidate(tmp_path, api, owned, operations):
    directory = search(tmp_path, owned)
    adopted = propose(directory, *operations)

    result = json.loads(export(tmp_path, directory, "--note", "狙い").stdout)

    assert (result["status"], result["candidateId"]) == ("WRITTEN", adopted["candidateId"])
    again = restart(tmp_path)
    before, after = registered(directory)["採用案"], registered(again)["carry"]
    assert after["candidateId"] == before["candidateId"]
    assert after["effectiveGears"] == before["effectiveGears"]
    assert sent(api, again, "carry") == sent(api, directory, "採用案")


def test_only_changed_units_carry_gears_and_the_source_is_recorded(tmp_path, api):
    directory = search(tmp_path, {**OUT, "UNIT_B": [CRIT]})
    adopted = propose(directory, gears(0, SPEED_A), gears(2))

    path = Path(json.loads(export(tmp_path, directory, "--note", "狙い").stdout)["path"])

    text = path.read_text(encoding="utf-8")
    document = yaml.safe_load(text)
    assert document["note"] == "狙い"
    assert document["memoryDefinitionIds"] == ["MEM_PLAIN"]
    assert [unit.get("gears") for unit in document["units"]] == [[SPEED_A], None, []]
    assert all(set(u) <= {"unitDefinitionId", "position", "gears"} for u in document["units"])
    header = "\n".join(line for line in text.splitlines() if line.startswith("#"))
    for source in (Path(directory).name, adopted["candidateId"], "採用案"):
        assert source in header


def test_overridden_gears_are_written_and_other_overrides_are_noted(tmp_path, api):
    overrides = (
        "trainingOverrides:\n"
        f"  UNIT_A: {{ gears: [{json.dumps(ATTACK_S)}] }}\n"
        "  UNIT_B: { level: 300, rank: 3 }\n"
        "  UNIT_OUT: { level: 300 }\n"
    )
    directory = search(tmp_path, {}, settings=MOVES + SPACE + overrides)

    result = json.loads(export(tmp_path, directory, candidate="team").stdout)

    entry = load_formation_library_entry(tmp_path / "inputs", "carry")
    assert [None if u.gears is None else len(u.gears) for u in entry.units] == [1, None, None]
    assert result["gearUnitIds"] == ["UNIT_A"]
    # 補ったギアは編成に書くので、次の探索で設定し直すのは残りの育成だけ。
    [training] = result["notes"]
    assert "UNIT_B" in training and "レベル・ランク" in training
    # 編成にいないユニットの上書きは、この編成には要らない。
    assert "UNIT_OUT" not in training


def test_the_exported_start_can_vary_only_the_memories_with_fixed_gears(tmp_path, api):
    directory = search(tmp_path, OUT)
    propose(directory, gears(0, SPEED_A))
    export(tmp_path, directory)

    again = restart(tmp_path, gear="mode: FIXED")

    swap = {"kind": "replaceMemory", "index": 0, "memoryId": "MEM_CAP"}
    propose(again, swap, parent="carry", label="メモリー")
    assert registered(again)["メモリー"]["effectiveGears"][0] == [SPEED_A]
    changed = propose(again, gears(0), parent="carry", label="ギア", code=1)
    assert changed["status"] == "REJECTED"


def test_allowed_stats_apply_to_changes_from_the_exported_start(tmp_path, api):
    directory = search(tmp_path, {**OUT, "UNIT_B": [CRIT, CRIT]})
    propose(directory, gears(0, CRIT), gears(1, CRIT))
    export(tmp_path, directory)

    again = restart(tmp_path, gear="mode: ADJUSTABLE, allowedStats: [ACTION_SPEED]")

    propose(again, gears(0, CRIT, SPEED_A), parent="carry", label="速度")
    moved = propose(again, gears(0, CRIT, CRIT), gears(1), parent="carry", label="会心", code=1)
    assert moved["problems"] == [
        "units[0]（UNIT_A）.gears[1]: 能力 CRITICAL_RATE は許可されていない"
    ]


def test_a_start_may_have_more_gears_than_owned(tmp_path, api):
    # 手持ちの速度ギアは OUT の1個だけ。
    search(tmp_path, {"UNIT_OUT": [SPEED_A]})
    path = tmp_path / "inputs" / "team.yaml"
    text = path.read_text(encoding="utf-8")
    for row in ("FRONT", "REAR"):
        text = text.replace(f"row: {row} }}", f"row: {row} }}, gears: [{json.dumps(SPEED_A)}]")
    path.write_text(text, encoding="utf-8")

    assert registered(restart(tmp_path, start="team"))["team"]["effectiveGears"] == [[SPEED_A]] * 3


def test_written_gears_need_the_academy_levels(tmp_path, api):
    search(tmp_path, {}, start_gears={"UNIT_A": []})
    config = tmp_path / "evaluation.yaml"
    text = config.read_text(encoding="utf-8")
    config.write_text(text.replace(", playerData: inputs/player-data.json", ""), encoding="utf-8")

    output = restart(tmp_path, gear="mode: FIXED", start="team", code=1)

    assert "academyLevels" in output and "手持ちデータを渡す" in output


def test_an_existing_file_is_never_overwritten(tmp_path, api):
    directory = search(tmp_path, OUT)
    propose(directory, gears(0, SPEED_A))
    export(tmp_path, directory, "--note", "狙い")
    path = tmp_path / "inputs" / "carry.yaml"
    before = path.read_bytes()

    same = json.loads(export(tmp_path, directory, "--note", "狙い").stdout)
    assert same["status"] == "ALREADY_REGISTERED"
    other = export(tmp_path, directory, "--note", "狙い", candidate="team", code=1)
    assert "内容の違う" in other.output
    renamed = export(tmp_path, directory, "--note", "別の狙い", code=1)
    assert "note" in renamed.output

    assert path.read_bytes() == before


def test_a_dry_run_prints_the_file_without_writing_it(tmp_path, api):
    directory = search(tmp_path, OUT)
    propose(directory, gears(0, SPEED_A))

    printed = export(tmp_path, directory, "--dry-run").stdout

    assert not (tmp_path / "inputs" / "carry.yaml").exists()
    export(tmp_path, directory)
    assert (tmp_path / "inputs" / "carry.yaml").read_text(encoding="utf-8") == printed
    conflict = export(tmp_path, directory, "--dry-run", candidate="team", code=1)
    assert "内容の違う" in conflict.output


@pytest.mark.parametrize("name", ["../carry", "c-carry", " carry"])
def test_an_id_that_cannot_be_a_start_is_refused(tmp_path, api, name):
    directory = search(tmp_path, OUT)

    export(tmp_path, directory, candidate="team", formation=name, code=1)

    assert sorted(p.name for p in (tmp_path / "inputs").iterdir()) == [
        "player-data.json",
        "team.yaml",
    ]


def test_the_default_destination_is_the_shared_library(tmp_path, api, monkeypatch):
    directory = search(tmp_path, OUT)
    root = tmp_path / "tools"
    root.mkdir()
    (root / "pyproject.toml").write_text("[tool.uv.workspace]\nmembers = []\n", encoding="utf-8")
    monkeypatch.chdir(root)

    invoke("search", "export-formation", directory, "team", "--as", "carry")

    assert (root / "data/inputs/formations/carry.yaml").is_file()
    monkeypatch.chdir(tmp_path)
    outside = invoke("search", "export-formation", directory, "team", "--as", "x", code=1)
    assert "--formations-dir" in outside.output


def test_exporting_does_not_call_the_api(tmp_path, api):
    directory = search(tmp_path, OUT)
    api.reset()

    export(tmp_path, directory, candidate="team")

    assert not any(route.calls for route in api.routes), URL
