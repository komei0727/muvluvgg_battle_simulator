"""負けた試合から、知識の項目ごとの検証と更新案を残す。"""

import copy
import json

import pytest
import respx
import yaml
from total_war_league import KNOWLEDGE, open_league, submit_all, write_guide
from total_war_search import WinServer, invoke, run, serve

from total_war_lab.knowledge_items import items_of

STRONG = {"UNIT_A": 1, "UNIT_B": 9, "UNIT_D": 5, "UNIT_E": 4, "UNIT_F": 0}
LOST = {"round": "r1", "participant": "blind", "opponent": "fast"}
WON = {"round": "r1", "participant": "fast", "opponent": "wall"}
REVIEW = {
    "guide": "fast",
    "checks": [
        {
            "source": "knowledge.md",
            "quote": "差が小さいうちは五分に近い",
            "verdict": "CONTRADICTED",
            "reason": "速い案が全勝した",
            "evidence": [LOST, WON],
        },
        {
            "source": "strategies/speed.md",
            "quote": "最初の戦で先に動く",
            "verdict": "SUPPORTED",
            "reason": "初戦に勝った",
            "evidence": [WON],
        },
    ],
    "proposals": [
        {
            "kind": "REVISE",
            "source": "knowledge.md",
            "quote": "速い側が勝ちやすい",
            "text": "- 速い側が勝つ。",
            "reason": "五分にならなかった",
            "evidence": [WON],
        },
        {
            "kind": "ADD",
            "source": "knowledge.md",
            "section": "仮説: 相性",
            "text": "- 出撃順を先に決める。",
            "reason": "順番だけで変わった",
            "evidence": [LOST],
        },
        {
            "kind": "REMOVE",
            "source": "knowledge.md",
            "quote": "4体以下の編成は弱い",
            "reason": "1体の編成が勝った",
            "evidence": [LOST],
        },
    ],
}


@pytest.fixture
def league(tmp_path):
    with respx.mock:
        serve(WinServer(STRONG))
        directory = submit_all(open_league(tmp_path))
        result = run("league", "score", directory)
        assert result.exit_code == 0, result.output
        yield directory


def written(league, **changes):
    path = league.parent / "review.yaml"
    body = {k: v for k, v in (copy.deepcopy(REVIEW) | changes).items() if v is not None}
    path.write_text(yaml.safe_dump(body, allow_unicode=True), encoding="utf-8")
    return path


def reviewed(league, **changes):
    return invoke("league", "review", league, written(league, **changes))


def refused(league, **changes):
    result = run("league", "review", league, written(league, **changes))
    assert result.exit_code == 1, result.output
    assert not (league / "reviews").exists()
    return result.stderr


def check(**changes):
    return [REVIEW["checks"][0] | changes]


def proposal(index, **changes):
    body = REVIEW["proposals"][index] | changes
    return [{k: v for k, v in body.items() if v is not None}]


def test_the_items_are_the_claims_of_the_file():
    found = [(item.section, item.text) for item in items_of(KNOWLEDGE)]

    assert found == [
        ("知識", "前置き。2行目。"),
        ("検証済み", "速い側が勝ちやすい。差が小さいうちは五分に近い。"),
        ("検証済み", "4体以下の編成は弱い。"),
        ("仮説: 相性", "盾役は速攻に強い | 70%"),
    ]


def test_the_same_item_is_found_after_it_was_wrapped_again():
    one, wrapped, table, aligned = items_of(
        "- use the new path 速い\n\n- use the new\n  path\n  速い\n\n"
        "| 項目 | 値 |\n|---|---|\n| 盾役 | 70% |\n| 盾役 |   70%   |\n"
    )

    assert wrapped.text == "use the new path速い"
    assert one.key == wrapped.key
    assert table.key == aligned.key


def test_the_numbers_come_from_the_scoring(league):
    found = reviewed(league)

    first, second = found["checks"]
    # 引用は項目の一部でよい。記録には、項目の全体と見出しを残す。
    assert first["item"] == "速い側が勝ちやすい。差が小さいうちは五分に近い。"
    assert first["section"] == "検証済み"
    lost, won = first["evidence"]
    assert (lost["winRate"]["value"], lost["result"]) == (0.0, "LOSE")
    assert (won["winRate"]["value"], won["result"]) == (1.0, "WIN")
    assert second["source"] == "strategies/speed.md"
    assert found["version"] == {"catalogRevision": "test", "engineRevision": "eng-1"}
    assert found["guideDigest"]
    revise, add, remove = found["proposals"]
    assert (revise["item"], revise["text"]) == (first["item"], "- 速い側が勝つ。")
    assert (add["section"], add["item"]) == ("仮説: 相性", None)
    assert remove["item"] == "4体以下の編成は弱い。"
    assert json.loads((league / "reviews" / "fast.json").read_text()) == found


def test_the_proposals_are_written_for_approval_and_nothing_else_changes(league, tmp_path):
    reviewed(league)

    text = (league / "reviews" / "fast.md").read_text()
    assert "承認" in text
    for part in ("速い側が勝つ。", "出撃順を先に決める。", "4体以下の編成は弱い。", "100.0%"):
        assert part in text
    assert (tmp_path / "guide" / "knowledge.md").read_text() == KNOWLEDGE
    assert (league / "guides" / "fast" / "knowledge.md").read_text() == KNOWLEDGE


def test_evidence_that_decides_nothing_is_named(tmp_path):
    with respx.mock:
        serve(WinServer(STRONG))
        same = dict.fromkeys(("fast", "wall", "blind"), "team")
        league = submit_all(open_league(tmp_path), same)
        run("league", "score", league)

        found = reviewed(league, proposals=None)

    assert len(found["warnings"]) == 2
    assert "五分" in found["warnings"][0] and "差が小さい" in found["warnings"][0]


@pytest.mark.parametrize(
    ("changes", "message"),
    [
        ({"checks": None, "proposals": None}, "checks か proposals"),
        ({"guide": "blind"}, "手引きなし"),
        ({"guide": "nobody"}, "nobody"),
        ({"checks": check(source="../secret.md")}, "../secret.md"),
        ({"checks": check(quote="書いていない文")}, "書いていない文"),
        ({"checks": check(quote="。")}, "4つ"),
        # 2つの項目に当てはまる。
        ({"checks": check(source="strategies/ways.md", quote="先に動く")}, "2つの項目"),
        ({"checks": check(evidence=[])}, "evidence"),
        ({"checks": check(evidence=[LOST | {"round": "r9"}])}, "r9"),
        ({"checks": check(evidence=[LOST | {"opponent": "blind"}])}, "blind"),
        ({"checks": check() + check(quote="速い側が勝ちやすい")}, "2回"),
        ({"proposals": proposal(0, text=None)}, "text"),
        ({"proposals": proposal(0, quote=None)}, "quote"),
        ({"proposals": proposal(1, section="無い見出し")}, "無い見出し"),
        ({"proposals": proposal(1, section=None)}, "section"),
        ({"proposals": proposal(2, text="- 残す")}, "text"),
    ],
)
def test_a_wrong_review_is_not_saved(league, changes, message):
    assert message in refused(league, **changes)


def test_the_history_finds_the_items_that_did_not_hold(league, tmp_path):
    reviewed(league)
    # 1つ目の項目は、その後に書き直した。
    now = write_guide(tmp_path / "now", KNOWLEDGE.replace("五分に近い", "分からない"))

    found = invoke(
        "league", "history", "--leagues-dir", league.parent, "--guide", now, "--format", "json"
    )

    first, second = found["items"]
    assert first["item"].startswith("速い側")
    assert (first["contradicted"], first["supported"], first["unclear"]) == (1, 0, 0)
    assert first["current"] is False
    assert (second["source"], second["supported"], second["current"]) == (
        "strategies/speed.md", 1, True,
    )  # fmt: skip
    assert first["checks"][0]["league"] == "lg"
    unchecked = [(row["source"], row["item"]) for row in found["unchecked"]]
    assert ("knowledge.md", "4体以下の編成は弱い。") in unchecked
    assert ("knowledge.md", "速い側が勝ちやすい。差が小さいうちは分からない。") in unchecked
    assert not [row for row in unchecked if row == ("strategies/speed.md", second["item"])]
    text = run("league", "history", "--leagues-dir", league.parent).stdout
    assert "速い側が勝ちやすい" in text and "外れた" in text


def test_the_guides_of_one_league_are_reviewed_apart(league):
    reviewed(league)
    other = check(verdict="SUPPORTED", reason="こちらでは五分だった")
    reviewed(league, guide="wall", checks=other, proposals=None)

    assert "出撃順を先に決める。" in (league / "reviews" / "fast.md").read_text()
    assert "こちらでは五分だった" in (league / "reviews" / "wall.md").read_text()
    found = invoke("league", "history", "--leagues-dir", league.parent, "--format", "json")
    [item] = [row for row in found["items"] if row["item"].startswith("速い側")]
    assert (item["contradicted"], item["supported"]) == (1, 1)
    assert {found["guide"] for found in item["checks"]} == {"fast", "wall"}

    # 同じ参加者の手引きは、書き直したものに置き換える。
    reviewed(league, checks=check(verdict="UNCLEAR"), proposals=None)
    found = invoke("league", "history", "--leagues-dir", league.parent, "--format", "json")
    [item] = found["items"]
    assert (item["contradicted"], item["supported"], item["unclear"]) == (0, 1, 1)


def test_a_history_of_another_form_is_refused(league):
    reviewed(league)
    path = league / "reviews" / "fast.json"
    path.write_text(path.read_text().replace('"schemaVersion": 1', '"schemaVersion": 2'))

    result = run("league", "history", "--leagues-dir", league.parent)

    assert result.exit_code == 1 and "schemaVersion" in result.stderr


def test_a_history_without_reviews_says_so(tmp_path):
    (tmp_path / "leagues").mkdir()
    result = run("league", "history", "--leagues-dir", tmp_path / "leagues")
    assert result.exit_code == 0
    assert "検証の記録は無い" in result.stdout
    assert run("league", "history", "--leagues-dir", tmp_path / "x").exit_code == 1
