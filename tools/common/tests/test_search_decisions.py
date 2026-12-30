"""ラウンドの結果から手法が下した判断の保存。"""

import sqlite3

import pytest

from mlgg_lab_common.experiments.layout import open_search
from mlgg_lab_common.experiments.search_store import SearchStorageError, StoredDecision

from .test_search_runner import drop_matchups, make_search


def test_a_decision_is_kept_and_the_first_one_wins(tmp_path):
    directory, store, _ = make_search(tmp_path)
    with store:
        first = store.save_decision("r-8", "digest", {"stopped": ["c-1"]})
        again = store.save_decision("r-8", "digest", {"stopped": []})
        assert first == again == StoredDecision("r-8", "digest", {"stopped": ["c-1"]})
        store.save_decision("r-16", "digest", {"stopped": []})

    with open_search(directory) as reopened:
        assert [d.submission_id for d in reopened.decisions()] == ["r-8", "r-16"]


def test_a_search_saved_before_decisions_existed_opens_and_gets_the_table(tmp_path):
    directory, store, _ = make_search(tmp_path)
    with store:
        path = store.path
    with sqlite3.connect(path) as db:
        db.execute("DROP TABLE round_decisions")
        db.execute("DROP TABLE instructions")
        drop_matchups(db)
        db.execute("PRAGMA user_version = 3")

    with open_search(directory) as migrated:
        assert migrated.decisions() == []
        migrated.save_decision("r-8", "digest", {})
        assert len(migrated.decisions()) == 1
        assert migrated.register_instruction("r", "digest") == "digest"


def test_an_instruction_keeps_the_digest_it_was_first_registered_with(tmp_path):
    _, store, _ = make_search(tmp_path)
    with store:
        assert store.instructions() == {}
        assert store.register_instruction("r", "first") == "first"
        assert store.register_instruction("r", "second") == "first"
        assert store.instructions() == {"r": "first"}


def test_a_snapshot_reads_an_old_search_without_changing_the_file(tmp_path):
    directory, store, _ = make_search(tmp_path)
    with store:
        path, search_id = store.path, store.search_id()
        [candidate, *_] = [proposal.candidate_id for proposal in store.proposals()]
    with sqlite3.connect(path) as db:
        db.execute("DROP TABLE round_decisions")
        db.execute("DROP TABLE instructions")
        drop_matchups(db)
        db.execute("PRAGMA user_version = 3")
    before = path.read_bytes()

    with open_search(directory, snapshot=True) as copied:
        assert (copied.search_id(), copied.decisions()) == (search_id, [])
        assert copied.evaluations_dir == directory / "evaluations"
        # 写しへの書き込みは、写しの中だけに残る。
        copied.add_labels(candidate, ["only-in-the-copy"])
        assert copied.labels() == {"only-in-the-copy": candidate}

    assert path.read_bytes() == before


def test_a_snapshot_refuses_what_is_not_a_search(tmp_path):
    with pytest.raises(FileNotFoundError):
        open_search(tmp_path, snapshot=True)
    (tmp_path / "search.sqlite3").write_text("探索のDBではない" * 100, encoding="utf-8")
    with pytest.raises(SearchStorageError):
        open_search(tmp_path, snapshot=True)
