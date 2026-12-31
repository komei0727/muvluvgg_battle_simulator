"""`raw/` の原文の読み込みと、効果文の検索。"""

import pytest

from mlgg_lab_common.inputs.source_texts import SourceTextError, load_source_texts
from mlgg_lab_common.workspace import default_raw_dir

UNIT = """名前：【テスト】A
会心率：20%
HP：100

スキル1
- スキル種別：EXスキル
- スキル名：シールドの歌
- 威力：150
- 効果：敵単体を攻撃する。
さらに以下を付与する
・対象が味方の場合：攻撃力を１０%上昇

スキル2
- スキル種別：パッシブスキル
- 効果：自身のEXゲージを1加算する
"""


def write(tmp_path, name, text):
    directory = tmp_path / "units"
    directory.mkdir(exist_ok=True)
    (directory / name).write_text(text, encoding="utf-8")
    return directory


def test_only_the_effect_text_is_searched(tmp_path):
    texts = load_source_texts(write(tmp_path, "a.md", UNIT))
    text = texts["【テスト】A"]

    assert text.body == UNIT.strip()
    # 続きの行も効果文に含む。
    assert text.mentions("攻撃力を")
    assert text.mentions("exゲージ")
    # 全角・半角の違いは問わない。
    assert text.mentions("10%")
    # 能力値・スキル名・威力の行は効果文ではない。
    assert not text.mentions("会心率")
    assert not text.mentions("シールド")
    assert not text.mentions("150")


def test_memory_effects_are_numbered(tmp_path):
    body = (
        "名前：心の色\n\n効果１：会心率を上昇させる\n効果２：以下を上昇させる\n・シャイ属性：5%\n"
    )
    text = load_source_texts(write(tmp_path, "m.md", body))["心の色"]

    assert text.mentions("会心率")
    assert text.mentions("シャイ")
    assert not text.mentions("心の色")


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        (UNIT, UNIT[UNIT.index("スキル1") :].strip()),
        ("名前：心の色\n\n効果１：会心率を上昇させる\n", "効果１：会心率を上昇させる"),
        ("名前：まだ書きかけ\nHP：100\n", "名前：まだ書きかけ\nHP：100"),
    ],
)
def test_the_skills_leave_out_the_stats_before_them(tmp_path, body, expected):
    (text,) = load_source_texts(write(tmp_path, "a.md", body)).values()

    assert text.skills == expected


def test_a_missing_directory_says_where_it_looked(tmp_path):
    with pytest.raises(SourceTextError, match="units"):
        load_source_texts(tmp_path / "units")


def test_a_directory_without_texts_is_an_error(tmp_path):
    (tmp_path / "units").mkdir()

    with pytest.raises(SourceTextError, match="原文"):
        load_source_texts(tmp_path / "units")


def test_a_text_without_a_name_is_an_error(tmp_path):
    with pytest.raises(SourceTextError, match=r"broken\.md"):
        load_source_texts(write(tmp_path, "broken.md", "効果１：x\n"))


def test_two_texts_of_the_same_name_are_an_error(tmp_path):
    write(tmp_path, "a.md", UNIT)

    with pytest.raises(SourceTextError, match="【テスト】A"):
        load_source_texts(write(tmp_path, "b.md", UNIT))


def test_the_default_place_is_next_to_the_tools_workspace(tmp_path):
    tools = tmp_path / "tools"
    tools.mkdir()
    (tools / "pyproject.toml").write_text("[tool.uv.workspace]\nmembers = []\n", encoding="utf-8")

    assert default_raw_dir(tools) == tmp_path / "raw"
    assert default_raw_dir(tmp_path) is None
