"""`exercise-lab units` / `memories` の、属性・効果文・ギア数・探索プールでの検索。"""

import copy
import json

import httpx
import pytest
import respx
import yaml
from typer.testing import CliRunner

import combined_search
from exercise_lab.cli import app
from exercise_lab.combined_search_config import load_search_config
from exercise_lab.search_pool import load_search_pool
from mlgg_lab_common.inputs.catalog import CATALOG_PATH
from mlgg_lab_common.interactive.combined_settings import formation_spaces, load_combined_starts

BASE_URL = "http://localhost:3000"
GEAR = {"stat": "ATTACK", "tier": "III", "grade": "S"}


def entry(uid, name, attribute, role, aptitudes, category="PLAYABLE"):
    return {
        "unitDefinitionId": uid,
        "displayName": name,
        "characterName": name,
        "category": category,
        "attribute": attribute,
        "unitType": "ENERGY",
        "role": role,
        "positionAptitudes": aptitudes,
    }


CATALOG = {
    "catalogRevision": "r1",
    "units": [
        entry("UNIT_A", "アオイ", "SHY", "SUPPORT", ["FRONT", "BACK"]),
        entry("UNIT_B", "ベル", "SHY", "SUPPORT", ["FRONT"]),
        entry("UNIT_C", "クララ", "CUTE", "TANK", ["BACK"]),
        # 演習の敵は、元になったユニットと表示名が同じ。
        entry("UNIT_A_TEX", "アオイ", "SHY", "SUPPORT", ["BACK"], "EXERCISE_ENEMY"),
    ],
    "memories": [
        {"memoryDefinitionId": "MEM_Y", "displayName": "ゆめ"},
        {"memoryDefinitionId": "MEM_Z", "displayName": "ずっと"},
    ],
}

EXERCISE_CONFIG = {
    "enemy": {"unitDefinitionId": "UNIT_A_TEX", "position": {"column": 0, "row": "FRONT"}},
    "starts": ["first"],
    "inputs": {"formationsDir": "formations"},
    "space": {"unitPool": ["UNIT_A", "UNIT_C"], "memoryPool": ["MEM_Z"]},
    "objective": {"metric": "MEAN_SCORE"},
    **{key: combined_search.CONFIG[key] for key in ("trials", "execution", "output")},
}


@pytest.fixture(autouse=True)
def _catalog(monkeypatch):
    monkeypatch.setenv("COLUMNS", "250")
    with respx.mock:
        respx.get(BASE_URL + CATALOG_PATH).mock(return_value=httpx.Response(200, json=CATALOG))
        yield


@pytest.fixture
def raw(tmp_path):
    texts = {
        "units": {
            "アオイ": "味方の会心率を上昇させる",
            "クララ": "自身にシールドを与える",
        },
        "memories": {"ゆめ": "会心率を上昇させる", "ずっと": "攻撃力を上昇させる"},
    }
    for kind, entries in texts.items():
        (tmp_path / "raw" / kind).mkdir(parents=True)
        for name, effect in entries.items():
            (tmp_path / "raw" / kind / f"{name}.md").write_text(
                f"名前：{name}\n会心率：20%\n\n効果１：{effect}\n", encoding="utf-8"
            )
    return tmp_path / "raw"


def run(*args):
    return CliRunner().invoke(app, [*map(str, args), "--base-url", BASE_URL])


def ids(*args):
    """`--yaml` の出力から、見つかったIDを読む。"""
    result = run(*args, "--yaml")
    assert result.exit_code == 0, result.output
    entries = yaml.safe_load(result.stdout)
    return [e if isinstance(e, str) else e["unitDefinitionId"] for e in entries]


def failure(*args):
    result = run(*args)
    assert result.exit_code == 1, result.output
    assert isinstance(result.exception, SystemExit)
    return result.output


def write_yaml(path, body):
    path.write_text(yaml.safe_dump(body), encoding="utf-8")
    return path


def row(output, needle):
    [line] = [line for line in output.splitlines() if needle in line]
    return [cell.strip() for cell in line.strip("│┃").split("│")]


# -- 属性・タイプ・ロール・配置適性 -------------------------------------------------


def test_units_are_found_by_attribute_role_and_aptitude():
    conditions = ["units", "--attribute", "SHY", "--role", "SUPPORT", "--aptitude", "BACK"]

    assert ids(*conditions) == ["UNIT_A", "UNIT_A_TEX"]
    assert ids(*conditions, "--category", "PLAYABLE") == ["UNIT_A"]


def test_the_table_shows_attribute_and_type():
    result = run("units", "--type", "ENERGY", "--grep", "クララ")

    assert result.exit_code == 0, result.output
    assert {"attribute", "type"} <= set(result.output.split())
    assert {"CUTE", "ENERGY"} <= set(row(result.output, "UNIT_C"))


def test_a_value_the_catalog_does_not_have_lists_the_ones_it_has():
    message = failure("units", "--aptitude", "REAR")

    assert "--aptitude REAR" in message
    assert "BACK" in message
    assert "FRONT" in message


def test_no_match_repeats_every_condition():
    message = failure("units", "--attribute", "CUTE", "--role", "SUPPORT")

    assert "--attribute CUTE" in message
    assert "--role SUPPORT" in message


# -- 効果文 --------------------------------------------------------------------


def test_units_are_found_by_effect_text_and_those_without_a_text_are_named(raw):
    result = run("units", "--text", "会心率", "--raw-dir", raw)

    assert result.exit_code == 0, result.output
    assert "units (1)" in result.output
    assert row(result.output, "PLAYABLE")[0] == "UNIT_A"
    [note] = [line for line in result.output.splitlines() if "原文が無い" in line]
    assert "2件" in note
    assert "ベル（UNIT_B）" in note
    # 表示名が同じでも、演習の敵に元のユニットの原文を当てはめない。
    assert "アオイ（UNIT_A_TEX）" in note


def test_memories_are_found_by_effect_text(raw):
    assert ids("memories", "--text", "会心率", "--raw-dir", raw) == ["MEM_Y"]


def test_only_units_that_meet_the_other_conditions_are_reported_without_a_text(raw):
    result = run("units", "--text", "シールド", "--attribute", "CUTE", "--raw-dir", raw)

    assert result.exit_code == 0, result.output
    assert "原文が無い" not in result.output


def test_no_match_still_names_the_ones_without_a_text(raw):
    message = failure("units", "--text", "存在しない", "--grep", "ベル", "--raw-dir", raw)

    assert "--text 存在しない" in message
    assert "ベル（UNIT_B）" in message


def test_detail_prints_the_text_as_written(raw):
    path = raw / "units" / "アオイ.md"
    path.write_text(
        "名前：アオイ\n\n効果１：[red]攻撃[/]する" + "あ" * 300 + "\n", encoding="utf-8"
    )

    result = run("units", "--grep", "アオイ", "--detail", "--raw-dir", raw)

    assert result.exit_code == 0, result.output
    assert "効果１：[red]攻撃[/]する" + "あ" * 300 in result.output
    assert "アオイ（UNIT_A_TEX）" in result.output


def test_memory_detail_prints_the_text(raw):
    result = run("memories", "--grep", "ゆめ", "--detail", "--raw-dir", raw)

    assert result.exit_code == 0, result.output
    assert "効果１：会心率を上昇させる" in result.output


@pytest.mark.parametrize("command", ["units", "memories"])
def test_detail_and_yaml_cannot_be_combined(command, raw):
    assert "--yaml" in failure(command, "--detail", "--yaml", "--raw-dir", raw)


@pytest.mark.parametrize("command", ["units", "memories"])
@pytest.mark.parametrize("option", [["--text", "会心率"], ["--detail"]])
def test_a_missing_raw_directory_is_explained(command, option, tmp_path, monkeypatch):
    message = failure(command, *option, "--raw-dir", tmp_path / "none")
    assert "none" in message
    assert "--raw-dir" in message

    monkeypatch.chdir(tmp_path)  # tools/ の外では既定の置き場所が決まらない。
    assert "--raw-dir" in failure(command, *option)
    assert run(command).exit_code == 0


# -- ギアの数 -------------------------------------------------------------------


def test_gear_counts_tell_no_record_from_no_gears(tmp_path):
    data = {
        "schemaVersion": 1,
        "academyLevels": {"unitTypes": {}, "attributes": {}},
        "units": {
            "UNIT_A": {"level": 297, "gears": [GEAR, None, GEAR]},
            "UNIT_B": {"level": 200, "gears": [None] * 9},
        },
    }
    path = tmp_path / "player-data.json"
    path.write_text(json.dumps(data), encoding="utf-8")

    result = run("units", "--player-data", path, "--category", "PLAYABLE")

    assert result.exit_code == 0, result.output
    assert row(result.output, "UNIT_A")[-2:] == ["297", "2"]
    assert row(result.output, "UNIT_B")[-2:] == ["200", "0"]
    assert row(result.output, "UNIT_C")[-2:] == ["-", "記録なし"]
    # 絞り込むのは --owned を付けたときだけ。
    assert ids("units", "--player-data", path, "--owned") == ["UNIT_A", "UNIT_B"]


# -- 探索プール -----------------------------------------------------------------


@pytest.fixture
def exercise(tmp_path):
    def write(**changes):
        body = copy.deepcopy(EXERCISE_CONFIG) | changes
        return write_yaml(tmp_path / "exercise.yaml", {k: v for k, v in body.items() if v})

    return write


def test_the_pool_of_an_exercise_search(exercise):
    # プールを書いた設定は、起点の編成ファイルをまだ作っていなくても読める。
    config = exercise()

    assert ids("units", "--pool", config) == ["UNIT_A", "UNIT_C"]
    assert ids("units", "--pool", config, "--attribute", "SHY") == ["UNIT_A"]
    assert ids("memories", "--pool", config) == ["MEM_Z"]
    result = run("units", "--pool", config)
    assert "クララ" in result.output
    assert "space.unitPool（2件）" in result.output


def test_an_omitted_pool_is_the_entries_of_the_starts(exercise, tmp_path):
    (tmp_path / "formations").mkdir()
    combined_search.write_formation(tmp_path, "first", combined_search.FORMATIONS["first"])
    config = exercise(space=None)

    assert ids("units", "--pool", config) == ["UNIT_A", "UNIT_B"]
    assert ids("memories", "--pool", config) == ["MEM_Y"]
    assert "起点の編成" in run("units", "--pool", config).output


def test_an_omitted_pool_with_unreadable_starts_is_explained(exercise):
    assert "first" in failure("units", "--pool", exercise(space=None))


def test_the_pool_of_a_combined_search(tmp_path):
    config = combined_search.write_config(tmp_path)

    assert ids("units", "--pool", config) == ["UNIT_A", "UNIT_B", "UNIT_C"]
    assert ids("memories", "--pool", config) == ["MEM_Y", "MEM_Z"]
    result = run("units", "--pool", config)
    assert "全編成: space.unitPool（3件）" in result.output
    assert "formations" not in result.output


def test_a_pool_per_formation_says_which_one_was_used(tmp_path):
    config = combined_search.write_config(
        tmp_path,
        space={"unitPool": ["UNIT_A", "UNIT_B"], "memoryPool": ["MEM_Y"]},
        formationSpaces=[{"formationNumber": 2, "unitPool": ["UNIT_B", "UNIT_C"]}],
    )

    result = run("units", "--pool", config)

    assert result.exit_code == 0, result.output
    assert "編成1・3: space.unitPool（2件）" in result.output
    assert "編成2: formationSpaces の unitPool（2件）" in result.output
    assert row(result.output, "アオイ")[-1] == "1・3"
    assert row(result.output, "ベル")[-1] == "1・2・3"
    assert row(result.output, "クララ")[-1] == "2"
    # メモリーは編成ごとに分けていない。
    assert "全編成: space.memoryPool（1件）" in run("memories", "--pool", config).output


def test_pool_entries_the_catalog_does_not_have_are_named(exercise):
    config = exercise(space={"unitPool": ["UNIT_A", "UNIT_TYPO"], "memoryPool": ["MEM_TYPO"]})

    result = run("units", "--pool", config)
    assert result.exit_code == 0, result.output
    assert "UNIT_TYPO" in result.output
    # 1件も合わなくても、理由が分かる。
    assert "MEM_TYPO" in failure("memories", "--pool", config)


def test_notes_stay_out_of_the_pasteable_output(exercise):
    config = exercise(space={"unitPool": ["UNIT_A", "UNIT_TYPO"]})

    result = run("units", "--pool", config, "--yaml")

    assert "UNIT_TYPO" not in result.stdout
    assert "UNIT_TYPO" in result.stderr


def test_a_file_that_is_not_a_search_config_is_explained(tmp_path):
    config = write_yaml(tmp_path / "x.yaml", {"unitPool": ["UNIT_A"]})

    assert "x.yaml" in failure("units", "--pool", config)


def test_the_listed_pool_is_the_one_the_search_uses(tmp_path):
    """`search init` が確定する範囲と、同じ優先順で読む。"""
    (tmp_path / "formations").mkdir()
    for name, body in combined_search.FORMATIONS.items():
        combined_search.write_formation(tmp_path, name, body)
    config_path = combined_search.write_config(
        tmp_path,
        space={"memoryPool": ["MEM_Y"]},
        moves={},
        formationSpaces=[{"formationNumber": 3, "unitPool": ["UNIT_C"], "memoryPool": []}],
    )
    config = load_search_config(config_path)
    starts, _ = load_combined_starts(config_path, config)
    spaces = formation_spaces(config, starts)

    for kind, field in (("unitPool", "unit_pool"), ("memoryPool", "memory_pool")):
        pool = load_search_pool(config_path, kind)
        listed = {n: r.ids for r in pool.ranges for n in r.formation_numbers}
        assert listed == {n: getattr(s, field) for n, s in enumerate(spaces, start=1)}


def test_an_error_shows_the_input_as_typed_on_one_line(monkeypatch):
    monkeypatch.setenv("COLUMNS", "40")

    [line] = failure("units", "--grep", "[red]" + "x" * 60).splitlines()

    assert "--grep [red]" + "x" * 60 in line
