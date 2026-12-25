"""`search combine`: 軸ごとの候補の変更を合わせた案を作る。

各軸から1つずつ候補を選んだ組をすべて作り、`search repair` と同じ手順で判定して、制約か
在庫だけが崩れた組をギアの最少の変更で直す。登録はせず、試行も送らない。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from itertools import count, product
from math import prod
from typing import Any

from mlgg_lab_common.api.retry import RetryingTransport
from mlgg_lab_common.experiments.search_store import (
    MAX_LABEL_LENGTH,
    SearchStorageError,
    SqliteSearchStore,
    check_label,
)
from mlgg_lab_common.inputs.catalog import Catalog
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.search.candidate import Candidate
from mlgg_lab_common.search.operations import OperationError
from mlgg_lab_common.search.problem import SearchProblem

from .search_combine_changes import Changes, Combiner, changes_from, operations_to
from .search_constraint_judge import ConstraintJudge
from .search_labels import labels_by_candidate, resolve_candidates
from .search_propose import ProposeRequest
from .search_repair import as_request, blank_row, judge_and_repair
from .search_reports import trial_results
from .search_round import Operation, apply_operations, saved_candidates
from .search_stat_plans import StatPlanSettings

# 使えない組。
_BROKEN = ("CONFLICT", "UNREPAIRABLE")


@dataclass(frozen=True)
class Source:
    """軸に書かれた候補1つ。"""

    reference: str
    candidate_id: str
    # つなぐ名前に使うラベル。ラベルの無い候補は `None`。
    label: str | None
    changes: Changes

    @property
    def name(self) -> str:
        return self.label or self.candidate_id

    def dump(self) -> dict[str, Any]:
        return {
            "reference": self.reference,
            "candidateId": self.candidate_id,
            "label": self.label,
        }


@dataclass(frozen=True)
class Axes:
    base_reference: str
    base_id: str
    base: Candidate
    sources: list[list[Source]]


def read_axes(
    store: SqliteSearchStore, base: str, axes: Sequence[str], *, limit: int, label_prefix: str
) -> Axes:
    """指定を読む。API を呼ばずに分かる誤りは、ここですべて止める。"""
    check_label(f"{label_prefix}-1")
    if len(axes) < 2:
        raise ConfigError("--axis は2つ以上書く")
    listed = [[item.strip() for item in axis.split(",")] for axis in axes]
    for axis, references in zip(axes, listed, strict=True):
        if not all(references):
            raise ConfigError(f"--axis {axis}: 候補IDかラベルを , で区切って書く")
    [base_id, *resolved] = resolve_candidates(store, [base, *(ref for a in listed for ref in a)])
    ids = iter(resolved)
    pairs = [[(reference, next(ids)) for reference in references] for references in listed]
    for axis, chosen in zip(axes, pairs, strict=True):
        if len({cid for _, cid in chosen}) != len(chosen):
            raise ConfigError(f"--axis {axis}: 同じ候補を2度書いている")
    total = prod(map(len, listed))
    if total > limit:
        raise ConfigError(
            f"組が {total} 通り（{'×'.join(str(len(a)) for a in listed)}）あり、"
            f"上限 {limit} を超える（軸の候補を減らすか、--limit を増やす）"
        )
    problem, registered = store.load_problem(), saved_candidates(store)
    owners, labels = store.labels(), labels_by_candidate(store)
    start = registered[base_id]

    def source(reference: str, cid: str) -> Source:
        # ラベルで書いたならそのラベル、候補IDで書いたなら付いているラベルを使う。
        label = reference if reference in owners else next(iter(labels.get(cid, [])), None)
        return Source(
            reference, cid, label, changes_from(problem, start, label or cid, registered[cid])
        )

    return Axes(
        base, base_id, start, [[source(ref, cid) for ref, cid in chosen] for chosen in pairs]
    )


def combine(
    store: SqliteSearchStore,
    axes: Axes,
    judge: ConstraintJudge,
    transport: RetryingTransport,
    catalog: Catalog,
    settings: StatPlanSettings,
) -> dict[str, Any]:
    problem = store.load_problem()
    units = {unit.unit_definition_id: unit.display_name for unit in catalog.units}
    memories = {memory.memory_definition_id: memory.display_name for memory in catalog.memories}
    combiner = Combiner(
        problem,
        axes.base,
        axes.base_reference,
        lambda uid: units.get(uid, uid),
        lambda mid: memories.get(mid, mid),
    )
    registered = saved_candidates(store)
    built = [
        (sources, *combiner.combine([source.changes for source in sources]))
        for sources in product(*axes.sources)
    ]
    # 同じ編成になる組は1度だけ判定する。
    requests: dict[str, ProposeRequest] = {}
    plains = []
    labels = labels_by_candidate(store)
    for sources, candidate, _ in built:
        if candidate is None or (cid := candidate.candidate_id) in registered or cid in requests:
            continue
        used = {source.candidate_id for source in sources}
        parent_id, operations = _reach(problem, axes, registered, used, candidate)
        requests[cid] = ProposeRequest(
            parent=axes.base_reference
            if parent_id == axes.base_id
            else next(iter(labels.get(parent_id, [])), parent_id),
            note=f"combine: {' + '.join(source.name for source in sources)}",
            operations=operations,
        )
        plains.append(combiner.without_gears([source.changes for source in sources]))
    judged: dict[str, Any] = {"proposals": [], "notes": []}
    if requests:
        judged = judge_and_repair(
            store, list(requests.values()), judge, transport, catalog, settings, plains
        )
    results = dict(zip(requests, judged["proposals"], strict=True))

    namer = _Namer(store.labels(), settings.label_prefix)
    written: dict[str, str] = {}
    rows = []
    for sources, candidate, conflicts in built:
        row = blank_row("CONFLICT", axes.base_reference, axes.base_id)
        if candidate is not None:
            cid = candidate.candidate_id
            row = results.get(cid) or row | {
                "status": "REGISTERED", "requestedCandidateId": cid, "candidateId": cid,
            }  # fmt: skip
        cid = row["candidateId"]
        extra: dict[str, Any] = {"duplicateOf": None}
        if cid in registered:
            extra["status"] = "REGISTERED"
        elif cid in written:
            extra |= {"status": "DUPLICATE", "duplicateOf": written[cid]}
        elif cid is not None:
            written[cid] = extra["label"] = namer.name(sources)
        rows.append(
            {
                "sources": [source.dump() for source in sources],
                **row,
                "conflicts": [conflict.dump() for conflict in conflicts],
                "registered": None,
                **extra,
            }
        )
    _describe_registered(store, rows)
    return {
        "base": {"reference": axes.base_reference, "candidateId": axes.base_id},
        "axes": [[source.dump() for source in axis] for axis in axes.sources],
        "counts": dict(Counter(row["status"] for row in rows)),
        "combinations": rows,
        "notes": judged["notes"],
    }


def _reach(
    problem: SearchProblem,
    axes: Axes,
    registered: Mapping[str, Candidate],
    used: set[str],
    target: Candidate,
) -> tuple[str, list[Operation]]:
    """`target` を許した操作だけで作れる親の候補IDと、その操作。

    起点どうしの差は許していない操作のことがあるので、`--base` から作れなければ、組に使った
    候補、ほかの登録済みの候補の順に（それぞれ登録した順に）親を探す。軸の順には依らない。
    どこからも作れなければ `--base` からの操作を返し、判定が使えない理由を出す。
    """
    others = [cid for cid in registered if cid != axes.base_id]
    size = (len(target.units), len(target.memory_definition_ids))
    for cid in (axes.base_id, *sorted(others, key=lambda cid: cid not in used)):
        parent = registered[cid]
        if (len(parent.units), len(parent.memory_definition_ids)) != size:
            continue
        operations = operations_to(problem, parent, target)
        try:
            if apply_operations(problem, parent, operations) == target:
                return cid, operations
        except (ConfigError, OperationError):
            continue
    return axes.base_id, operations_to(problem, axes.base, target)


def combined_proposals(result: Mapping[str, Any]) -> list[dict[str, Any]]:
    """`search propose` へそのまま渡せる、新しく使える組の列。"""
    return [as_request(row) for row in result["combinations"] if row["label"] is not None]


def has_unusable(result: Mapping[str, Any]) -> bool:
    return any(row["status"] in _BROKEN for row in result["combinations"])


class _Namer:
    """元のラベルを `+` でつないだ名前。使えないときは `<prefix>-<連番>`。"""

    def __init__(self, labels: Mapping[str, str], prefix: str) -> None:
        # 名前を付けるのは未登録の候補だけなので、今あるラベルはどれも別の候補のもの。
        self._taken = set(labels)
        self._free = (_numbered(prefix, n) for n in count(1))

    def name(self, sources: Sequence[Source]) -> str:
        name = self._joined(sources)
        if name is None:
            name = next(label for label in self._free if label not in self._taken)
        self._taken.add(name)
        return name

    def _joined(self, sources: Sequence[Source]) -> str | None:
        if any(source.label is None for source in sources):
            return None
        name = "+".join(source.name for source in sources)
        try:
            check_label(name)
        except SearchStorageError:
            return None
        return None if name in self._taken else name


def _numbered(prefix: str, number: int) -> str:
    """`<prefix>-<連番>`。桁が増えて長さの上限を超えるときは、前半を縮める。"""
    suffix = f"-{number}"
    return prefix[: MAX_LABEL_LENGTH - len(suffix)] + suffix


def _describe_registered(store: SqliteSearchStore, rows: Sequence[dict[str, Any]]) -> None:
    ids = {row["candidateId"] for row in rows if row["status"] == "REGISTERED"}
    if not ids:
        return
    completed = Counter(trial.candidate_id for trial in trial_results(store, candidate_ids=ids))
    labels = labels_by_candidate(store)
    for row in rows:
        if row["status"] == "REGISTERED":
            cid = row["candidateId"]
            row["registered"] = {"labels": labels.get(cid, []), "completedRuns": completed[cid]}
