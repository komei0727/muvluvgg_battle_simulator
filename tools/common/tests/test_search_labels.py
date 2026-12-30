"""候補のラベルと、試行を送らずに受理済みの提案として候補を登録する保存操作。"""

import sqlite3

import pytest

from mlgg_lab_common.experiments.layout import open_search
from mlgg_lab_common.experiments.search_store import SearchStorageError
from mlgg_lab_common.search import operations as ops
from mlgg_lab_common.search.candidate import Origin
from mlgg_lab_common.testing import FakeEvaluationServer

from .test_search_runner import START, S, drop_matchups, make_search, run

NEXT = ops.replace_unit(START, 1, "UNIT_C")
ORIGIN = Origin(kind="PROPOSED", parents=(S,), operations=("replaceUnit",))


def test_a_registered_proposal_is_accepted_with_its_labels(tmp_path):
    _, store, _ = make_search(tmp_path)
    with store:
        store.register_candidate(NEXT, ORIGIN, labels=["新A"])

        accepted = [p for p in store.proposals() if p.accepted]
        assert [p.candidate_id for p in accepted] == [S, NEXT.candidate_id]
        assert accepted[1].origin == ORIGIN
        assert store.labels() == {"新A": NEXT.candidate_id}


def test_registering_the_same_candidate_again_keeps_one_proposal_and_adds_the_label(tmp_path):
    _, store, _ = make_search(tmp_path)
    with store:
        store.register_candidate(NEXT, ORIGIN, labels=["新A"])
        store.register_candidate(NEXT, ORIGIN, labels=["new-a"])

        assert [p.candidate_id for p in store.proposals()].count(NEXT.candidate_id) == 1
        assert store.labels() == {"新A": NEXT.candidate_id, "new-a": NEXT.candidate_id}


def test_a_registered_candidate_can_be_sent_in_a_later_round(tmp_path):
    _, store, method = make_search(tmp_path)
    with store:
        store.register_candidate(NEXT, ORIGIN, labels=[])
        run(store, method, FakeEvaluationServer(), max_steps=1)
        assert NEXT.candidate_id in {p.candidate_id for p in store.proposals() if p.accepted}


def test_labels_are_unique_and_can_be_moved_explicitly(tmp_path):
    _, store, _ = make_search(tmp_path)
    with store:
        store.register_candidate(NEXT, ORIGIN, labels=["新A"])
        with pytest.raises(SearchStorageError, match="新A"):
            store.add_labels(S, ["新A"])
        assert store.labels() == {"新A": NEXT.candidate_id}

        store.set_label("新A", S)
        assert store.labels() == {"新A": S}


@pytest.mark.parametrize("label", ["c-abc", "", " 新A", "新A ", "a" * 65, "改\n行"])
def test_labels_that_could_be_mistaken_or_are_unreadable_are_rejected(tmp_path, label):
    _, store, _ = make_search(tmp_path)
    with store, pytest.raises(SearchStorageError):
        store.set_label(label, S)


def test_a_label_must_point_to_a_registered_candidate(tmp_path):
    _, store, _ = make_search(tmp_path)
    with store, pytest.raises(SearchStorageError, match="登録されていない"):
        store.set_label("新A", NEXT.candidate_id)


def test_a_search_saved_before_labels_existed_opens_and_gets_the_table(tmp_path):
    directory, store, _ = make_search(tmp_path)
    with store:
        path = store.path
    with sqlite3.connect(path) as db:
        db.execute("DROP TABLE round_decisions")
        db.execute("DROP TABLE instructions")
        db.execute("DROP TABLE labels")
        drop_matchups(db)
        db.execute("PRAGMA user_version = 2")

    with open_search(directory) as migrated:
        assert migrated.labels() == {}
        migrated.set_label("起点", S)
        assert migrated.labels() == {"起点": S}
