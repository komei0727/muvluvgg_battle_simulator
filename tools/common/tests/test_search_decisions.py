"""ラウンドの結果から手法が下した判断の保存。"""

import sqlite3

from mlgg_lab_common.experiments.layout import open_search
from mlgg_lab_common.experiments.search_store import StoredDecision

from .test_search_runner import make_search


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
        db.execute("PRAGMA user_version = 3")

    with open_search(directory) as migrated:
        assert migrated.decisions() == []
        migrated.save_decision("r-8", "digest", {})
        assert len(migrated.decisions()) == 1
