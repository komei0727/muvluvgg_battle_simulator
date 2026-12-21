"""候補ラベル: 候補ID（`c-` + 16進）の代わりに人が付けた名前で候補を指す。"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping, Sequence

from mlgg_lab_common.experiments.search_store import (
    SearchStorageError,
    SqliteSearchStore,
    check_label,
)
from mlgg_lab_common.models import ConfigError

from .search_round import saved_candidates


def resolve_candidate(
    reference: str, registered: Mapping[str, object], labels: Mapping[str, str]
) -> str | None:
    """候補IDかラベルを候補IDにする。どちらでもなければ `None`。"""
    if reference in registered:
        return reference
    return labels.get(reference)


def resolve_candidates(store: SqliteSearchStore, references: Sequence[str]) -> list[str]:
    """候補IDかラベルの並びを候補IDにする。見つからないものがあれば全部挙げて止める。"""
    registered = saved_candidates(store)
    labels = store.labels()
    resolved = [resolve_candidate(ref, registered, labels) for ref in references]
    missing = [ref for ref, cid in zip(references, resolved, strict=True) if cid is None]
    if missing:
        raise ConfigError(f"候補IDにもラベルにも無い: {', '.join(missing)}")
    return [cid for cid in resolved if cid is not None]


def labels_by_candidate(store: SqliteSearchStore) -> dict[str, list[str]]:
    grouped: dict[str, list[str]] = defaultdict(list)
    for label, cid in store.labels().items():
        grouped[cid].append(label)
    return grouped


def ensure_start_labels(store: SqliteSearchStore) -> None:
    """起点の候補へ、その編成IDをラベルとして付ける（無ければ）。

    ラベルの表より前に作った探索も、開いたときにここで補う。編成IDが既に別の候補のラベルに
    なっているか、ラベルに使えない名前なら付けない。
    """
    problem = store.load_problem()
    formation_ids = problem.method.settings.get("starts")
    if not isinstance(formation_ids, list):
        return
    labels = store.labels()
    for formation_id, start in zip(formation_ids, problem.starts, strict=True):
        if formation_id in labels:
            continue
        try:
            check_label(formation_id)
        except SearchStorageError:
            continue
        store.add_labels(start.candidate_id, [formation_id])
        labels[formation_id] = start.candidate_id
