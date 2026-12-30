"""候補ラベル: 候補ID（`c-` + 16進）の代わりに人が付けた名前で候補を指す。"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping, Sequence

from ..experiments.search_store import (
    SearchStorageError,
    SqliteSearchStore,
    check_label,
)
from ..models import ConfigError
from .rounds import saved_candidates
from .starts import start_ids

# ラベルの無い候補を表に出すときの、候補IDの長さ。
NAME_PREFIX_LENGTH = 12


def resolve_candidate(
    reference: str, registered: Mapping[str, object], labels: Mapping[str, str]
) -> str | None:
    """候補IDかラベルを候補IDにする。どちらでもなければ `None`。"""
    if reference in registered:
        return reference
    return labels.get(reference)


def resolve_candidates(store: SqliteSearchStore, references: Sequence[str]) -> list[str]:
    """候補IDかラベルの並びを候補IDにする。見つからないものがあれば全部挙げて止める。

    起点の編成IDなのにラベルになっていないものは、付けられなかった理由も添える。
    """
    registered = saved_candidates(store)
    labels = store.labels()
    resolved = [resolve_candidate(ref, registered, labels) for ref in references]
    missing = [ref for ref, cid in zip(references, resolved, strict=True) if cid is None]
    if missing:
        reasons = {
            formation_id: message for formation_id, message in _start_label_problems(store, labels)
        }
        raise ConfigError(
            "候補IDにもラベルにも無い: "
            + ", ".join(
                ref if ref not in reasons else f"{ref}（{reasons[ref]}）" for ref in missing
            )
        )
    return [cid for cid in resolved if cid is not None]


def labels_by_candidate(store: SqliteSearchStore) -> dict[str, list[str]]:
    grouped: dict[str, list[str]] = defaultdict(list)
    for label, cid in store.labels().items():
        grouped[cid].append(label)
    return grouped


def _starts(store: SqliteSearchStore) -> list[tuple[str, str]]:
    problem = store.load_problem()
    names = start_ids(problem)
    if not names:
        return []
    return [(name, start.candidate_id) for name, start in zip(names, problem.starts, strict=True)]


def ensure_start_labels(store: SqliteSearchStore) -> None:
    """起点の候補へ、その名前（編成ID・起点の id）をラベルとして付ける（無ければ）。

    ラベルの表より前に作った探索も、開いたときにここで補う。付けられない編成ID（ラベルに
    使えない名前、別の候補に付いているラベル）は付けず、`start_label_problems` が理由を返す。
    """
    labels = store.labels()
    for formation_id, cid in _starts(store):
        if formation_id in labels:
            continue
        try:
            check_label(formation_id)
        except SearchStorageError:
            continue
        store.add_labels(cid, [formation_id])
        labels[formation_id] = cid


def start_label_problems(store: SqliteSearchStore) -> list[str]:
    """起点の編成IDがその起点のラベルになっていない理由。"""
    return [message for _, message in _start_label_problems(store, store.labels())]


def _start_label_problems(
    store: SqliteSearchStore, labels: Mapping[str, str]
) -> list[tuple[str, str]]:
    problems = []
    for formation_id, cid in _starts(store):
        owner = labels.get(formation_id)
        if owner == cid:
            continue
        try:
            check_label(formation_id)
            reason = (
                f"ラベル {formation_id} は既に候補 {owner} に付いている"
                if owner is not None
                else "ラベルが無い"
            )
        except SearchStorageError as error:
            reason = str(error)
        problems.append(
            (
                formation_id,
                f"起点 {formation_id}（{cid}）にラベル {formation_id} を付けられない: {reason}",
            )
        )
    return problems


def candidate_name(cid: str, labels: Mapping[str, Sequence[str]]) -> str:
    """表での候補の名前。ラベルが無ければ候補IDの先頭。"""
    names = labels.get(cid)
    return ", ".join(names) if names else cid[:NAME_PREFIX_LENGTH]
