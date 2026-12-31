"""`search brief`: コマンドを動かせないAIへ渡す、総力戦の立案の依頼文。"""

import json

import pytest
import respx
from total_war_search import CONFIG, FRONT, URL, invoke, run, write_config
from total_war_stats import GEAR_CATALOG, PreviewServer, stats_of

from mlgg_lab_common.inputs.catalog import CATALOG_PATH

UNITS = {
    "UNIT_A": "アオイ",
    "UNIT_B": "ベル",
    "UNIT_C": "クララ",
    "UNIT_D": "ドロシー",
    "UNIT_E": "エマ",
    "UNIT_F": "フィオナ",
}
MEMORIES = {"MEM_X": "ゆめ", "MEM_Y": "うた"}
CATALOG = GEAR_CATALOG.model_copy(
    update={
        "units": [
            u.model_copy(
                update={
                    "display_name": UNITS[u.unit_definition_id],
                    "attribute": "SHY",
                    "sub_attribute": "SMART" if u.unit_definition_id == "UNIT_A" else None,
                    "unit_type": "ENERGY",
                    "position_aptitudes": ["BACK"]
                    if u.unit_definition_id == "UNIT_C"
                    else ["FRONT", "BACK"],
                }
            )
            for u in GEAR_CATALOG.units
        ],
        "memories": [
            m.model_copy(
                update={"display_name": {"MEM_X": "ゆめ", "MEM_Y": "うた"}[m.memory_definition_id]}
            )
            for m in GEAR_CATALOG.memories
        ],
    }
)


def serve_catalog(catalog):
    body = catalog.model_dump(mode="json", by_alias=True)
    respx.get(URL + CATALOG_PATH).respond(200, json=body)


@pytest.fixture
def previews():
    with respx.mock:
        server = PreviewServer().serve()
        respx.get(URL + CATALOG_PATH).respond(
            200, json=CATALOG.model_dump(mode="json", by_alias=True)
        )
        yield server


@pytest.fixture
def raw(tmp_path):
    for kind, names in (("units", UNITS.values()), ("memories", MEMORIES.values())):
        (tmp_path / "raw" / kind).mkdir(parents=True)
        for name in names:
            body = (
                f"名前：{name}\nHP：12345\n\nスキル1\n- スキル種別：EXスキル\n- 効果：{name}の技"
                if kind == "units"
                else f"名前：{name}\n\n効果１：{name}の効果"
            )
            (tmp_path / "raw" / kind / f"{name}.md").write_text(body, encoding="utf-8")
    return tmp_path / "raw"


def init(tmp_path, **changes):
    return invoke("search", "init", write_config(tmp_path, **changes), "--id", "s")["searchDir"]


def brief(directory, raw, *options, code=0):
    out = raw.parent / "brief.md"
    result = run(
        "search",
        "brief",
        directory,
        "--parent",
        "team",
        "--raw-dir",
        raw,
        "--output",
        out,
        *options,
    )
    assert result.exit_code == code, (result.output, result.exception)
    if code:
        return result.output
    return json.loads(result.stdout), out.read_text(encoding="utf-8")


def test_the_brief_lists_what_may_be_used_with_effects_and_measured_stats(tmp_path, previews, raw):
    _, text = brief(init(tmp_path), raw)

    # 範囲にあるものは、ID・名前・効果・自分の育成で測った能力値まで載せる。
    for uid in ("UNIT_A", "UNIT_B", "UNIT_C", "UNIT_D"):
        assert uid in text and f"{UNITS[uid]}の技" in text
    assert "ゆめの効果" in text and "うたの効果" in text
    row = next(line for line in text.splitlines() if line.startswith("| UNIT_A "))
    assert "シャイ（スマート）" in row and "| 300 |" in row
    # 原文の能力値は育成後の値と違うので載せない。
    assert "12345" not in text


def test_the_stats_of_the_units_are_free_of_formation_bonuses(tmp_path, previews, raw):
    directory = init(tmp_path)

    def row():
        _, text = brief(directory, raw)
        return next(line for line in text.splitlines() if line.startswith("| UNIT_C "))

    plain = row()
    # 1体だけの編成にも付くボーナスがある。
    previews.defense_bonus = 1.3
    assert row() == plain
    # UNIT_C には育成を書いていないので、既定の育成になる。
    stats = stats_of({"unitDefinitionId": "UNIT_C", "position": FRONT})
    assert (
        f"| {int(stats['maximumHp'])} | {int(stats['attack'])} | {int(stats['defense'])} |" in plain
    )


def test_the_shape_of_the_start_is_required_of_every_plan(tmp_path, previews, raw):
    appearances = {"default": 1, "units": {"UNIT_B": 2}}
    _, text = brief(init(tmp_path, appearances=appearances), raw, "--count", "4")

    # 数を増減する変更はできないので、起点と同じ数を求める。
    assert "編成1: ユニット1体・メモリー1件" in text
    assert "編成2: ユニット2体・メモリー0件" in text
    assert "同じユニットを入れてよいのは1編成まで" in text
    assert "ベル（UNIT_B） を入れてよいのは2編成まで" in text
    assert "4案" in text and "狙いの違う案" in text


def test_a_single_plan_is_not_asked_to_differ_from_others(tmp_path, previews, raw):
    _, text = brief(init(tmp_path), raw, "--count", "1")
    assert "1案" in text and "狙いの違う案" not in text


def test_nothing_about_opponents_starts_or_known_formations_is_written_unasked(
    tmp_path, previews, raw
):
    summary, text = brief(init(tmp_path), raw)

    assert summary["includes"] == []
    for hidden in ("rival", "weak", "team", "UNIT_E", "UNIT_F", "エマ", "フィオナ"):
        assert hidden not in text


def test_opponents_are_written_only_when_asked_and_never_by_name(tmp_path, previews, raw):
    summary, text = brief(init(tmp_path), raw, "--include-opponents")

    assert summary["includes"] == ["相手の編成"]
    assert "相手1（当たりやすさ 75%）" in text and "相手2（当たりやすさ 25%）" in text
    assert "エマ" in text and "フィオナ" in text and "うた" in text
    # 参加者の名前が入り得る id は書かない。
    assert "rival" not in text and "weak" not in text
    # 能力値は、相手の編成の並びのまま測る。
    row = next(line for line in text.splitlines() if "UNIT_E" in line)
    assert "前衛左" in row and "| 260 |" in row
    # 育成を書いていない相手は、評価と同じ既定のレベルで戦う。
    weak = text.split("### 相手2")[1]
    assert "| 200 |" in next(line for line in weak.splitlines() if "UNIT_F" in line)


def section(text, title):
    return text.split(f"\n## {title}")[1].split("\n## ")[0]


def test_the_effects_only_an_opponent_has_are_written_apart(tmp_path, previews, raw):
    space = CONFIG["space"] | {"memoryPool": ["MEM_X"]}
    directory = init(tmp_path, space=space)

    _, text = brief(directory, raw)
    assert "エマの技" not in text and "うたの効果" not in text

    _, text = brief(directory, raw, "--include-opponents")
    theirs = section(text, "相手だけが使うユニットとメモリー")
    assert "自分の編成には入れられない" in theirs
    assert "エマの技" in theirs and "フィオナの技" in theirs and "うたの効果" in theirs
    # 自分も使えるものは、自分の一覧にだけ載せる。
    assert "アオイの技" not in theirs and text.count("アオイの技") == 1

    _, text = brief(directory, raw, "--include-opponents", "--no-effects")
    assert "相手だけが使う" not in text


def test_no_section_is_written_when_the_opponents_have_nothing_of_their_own(
    tmp_path, previews, raw
):
    space = CONFIG["space"] | {"unitPool": list(UNITS)}

    _, text = brief(init(tmp_path, space=space), raw, "--include-opponents")

    assert "相手だけが使う" not in text


def test_a_missing_text_of_an_opponent_is_named(tmp_path, previews, raw):
    (raw / "units" / "エマ.md").unlink()

    summary, _ = brief(init(tmp_path), raw, "--include-opponents")

    assert summary["warnings"] == ["原文が無いので効果文を確かめていない: 1件 エマ（UNIT_E）"]


def test_the_stats_of_both_sides_are_measured_the_same_way(tmp_path, previews, raw):
    # 編成とメモリーの補正は、自分の一覧の値に入っていないので、相手の値にも入れない。
    previews.defense_bonus = 1.3
    _, text = brief(init(tmp_path), raw, "--include-opponents", "--include-start")

    sent = {"unitDefinitionId": "UNIT_F", "position": FRONT}
    stats = stats_of(sent)
    row = next(line for line in section(text, "予想される相手").splitlines() if "UNIT_F" in line)
    assert (
        f"| {int(stats['maximumHp'])} | {int(stats['attack'])} | {int(stats['defense'])} |" in row
    )

    def cells(title):
        rows = [line for line in section(text, title).splitlines() if "UNIT_A" in line]
        return [cell.strip() for cell in rows[0].split("|")][-7:]

    assert cells("いまの編成") == cells("使ってよいユニット")
    for title in ("予想される相手", "いまの編成", "使ってよいユニット"):
        assert "補正が掛かる前" in section(text, title)


def test_the_start_is_written_only_when_asked(tmp_path, previews, raw):
    summary, text = brief(init(tmp_path), raw, "--include-start")

    assert summary["includes"] == ["起点の編成"]
    start = text.split("## いまの編成")[1].split("\n## ")[0]
    assert "アオイ" in start and "後衛左" in start and "ゆめ" in start


def test_strategies_and_knowledge_are_copied_under_the_brief(tmp_path, previews, raw):
    strategy, knowledge = tmp_path / "speed.md", tmp_path / "knowledge.md"
    strategy.write_text("# 速度で初戦を取る\n\n## ねらい\n\n先に動く。\n", encoding="utf-8")
    knowledge.write_text(
        "# 総力戦の知識\n\n速い方が有利。\n\n```bash\n# 例\n```\n", encoding="utf-8"
    )

    summary, text = brief(init(tmp_path), raw, "--strategy", strategy, "--knowledge", knowledge)

    assert summary["includes"] == ["作戦: 速度で初戦を取る", "知識: 総力戦の知識"]
    # 貼り付けた文書の見出しが、依頼文の章と並ばない。
    assert "### 速度で初戦を取る\n\n#### ねらい" in text
    assert "速い方が有利。" in text
    headings = [line for line in text.splitlines() if line.startswith("# ")]
    # コードの中の「#」は見出しではないので、そのまま写す。
    assert headings == ["# 総力戦の編成の立案", "# 例"]


@pytest.mark.parametrize("move", ["replaceUnits", "moveUnits", "replaceMemories"])
def test_a_search_that_keeps_part_of_the_start_needs_the_start_in_the_brief(
    tmp_path, previews, raw, move
):
    directory = init(tmp_path, moves=CONFIG["moves"] | {move: False})

    assert "--include-start" in brief(directory, raw, code=1)
    _, text = brief(directory, raw, "--include-start")
    assert "変えない" in text


def test_different_ranges_per_formation_are_shown(tmp_path, previews, raw):
    spaces = [{"formationNumber": 2, "unitPool": ["UNIT_B", "UNIT_C"], "memoryPool": []}]
    _, text = brief(init(tmp_path, formationSpaces=spaces), raw)

    rows = {line.split("|")[1].strip(): line for line in text.splitlines() if line[:3] == "| U"}
    assert rows["UNIT_A"].rstrip(" |").endswith("1")
    assert rows["UNIT_B"].rstrip(" |").endswith("1・2")


def test_the_range_of_a_formation_the_start_does_not_have_is_left_out(tmp_path, previews, raw):
    longer = {"id": "three", "formations": [{"library": n} for n in ("first", "second", "weak")]}
    space = CONFIG["space"] | {"unitPool": ["UNIT_A", "UNIT_B", "UNIT_C", "UNIT_F"]}
    spaces = [{"formationNumber": 3, "unitPool": ["UNIT_D", "UNIT_F"]}]
    changes = {"starts": [*CONFIG["starts"], longer], "space": space, "formationSpaces": spaces}
    _, text = brief(init(tmp_path, **changes), raw)

    assert "UNIT_C" in text and "UNIT_D" not in text and "使える編成" not in text


def test_the_brief_is_written_into_a_new_directory(tmp_path, previews, raw):
    out = tmp_path / "new" / "work" / "brief.md"
    options = ("--parent", "team", "--raw-dir", raw, "--output", out)
    assert run("search", "brief", init(tmp_path), *options).exit_code == 0
    assert out.exists()


def test_fixed_entries_and_positions_are_shown(tmp_path, previews, raw):
    space = CONFIG["space"] | {
        "allowDuplicateUnits": False,
        "allowedPositions": [FRONT, {"column": 0, "row": "REAR"}],
    }
    spaces = [
        {
            "formationNumber": 1,
            "fixedUnits": [{"unitDefinitionId": "UNIT_A", "position": FRONT}],
            "fixedMemories": [{"memoryDefinitionId": "MEM_X"}],
        }
    ]
    _, text = brief(init(tmp_path, space=space, formationSpaces=spaces), raw)

    assert "必ず入れるユニット: アオイ（UNIT_A） 前衛左" in text
    assert "必ず入れるメモリー: ゆめ（MEM_X）" in text
    assert "置いてよい配置: 前衛左・後衛左" in text


def test_a_missing_text_is_named_and_effects_can_be_left_out(tmp_path, previews, raw):
    directory = init(tmp_path)
    (raw / "units" / "ドロシー.md").unlink()

    summary, text = brief(directory, raw)
    assert summary["warnings"] == ["原文が無いので効果文を確かめていない: 1件 ドロシー（UNIT_D）"]
    summary, text = brief(directory, raw, "--no-effects")
    assert summary["warnings"] == []
    assert "アオイの技" not in text and "UNIT_D" in text


def test_a_brief_without_the_raw_texts_says_how_to_go_on(tmp_path, previews, raw):
    directory = init(tmp_path)
    result = run(
        "search", "brief", directory, "--parent", "team", "--output", tmp_path / "b.md",
        "--raw-dir", tmp_path / "nowhere",
    )  # fmt: skip
    assert result.exit_code == 1
    assert "--raw-dir" in result.output and "--no-effects" in result.output
    assert not (tmp_path / "b.md").exists()


def test_a_unit_of_another_catalog_version_stops_the_brief(tmp_path, previews, raw):
    directory = init(tmp_path)
    other = CATALOG.model_copy(update={"catalog_revision": "newer"})
    serve_catalog(other)

    assert "newer" in brief(directory, raw, code=1)
