"""`search combine`: 軸ごとの候補の変更を合わせた案を作る。

各軸から1つずつ候補を選んだ組をすべて作り、`search repair` と同じ手順で判定して、制約だけが
崩れた組をギアの最少の変更で直す。登録はせず、試行も送らない。

複合戦術演習では、編成ごとに変更を合わせ、出撃順の選択肢も軸の1つとして掛け合わせる。ギアは
固定なので、崩れた組は直さずに理由を出す。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from itertools import count, permutations, product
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
from mlgg_lab_common.interactive.changes import Changes, Combiner, changes_from, operations_to
from mlgg_lab_common.interactive.formation_changes import (
    CombinedChanges,
    CombinedCombiner,
    combined_changes_from,
    combined_operations_to,
)
from mlgg_lab_common.interactive.formation_diff import (
    Order,
    difference_lines,
    formation_changes,
    formation_size,
)
from mlgg_lab_common.interactive.labels import labels_by_candidate, resolve_candidates
from mlgg_lab_common.interactive.propose import ProposeRequest, requested_candidate
from mlgg_lab_common.interactive.rounds import Operation, saved_candidates
from mlgg_lab_common.interactive.settings import SearchMoves
from mlgg_lab_common.interactive.trials import trial_results
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.search.candidate import Candidate, CombinedCandidate, SearchCandidate
from mlgg_lab_common.search.constraints import check_candidate
from mlgg_lab_common.search.operations import OperationError
from mlgg_lab_common.search.problem import SearchProblem

from .search_constraint_judge import ConstraintJudge
from .search_repair import as_request, blank_row, judge_and_repair
from .search_space import EXERCISE_CHANGES, adapter_for
from .search_stat_plans import StatPlanSettings, require_adjustable

# 使えない組。
_BROKEN = ("CONFLICT", "UNREPAIRABLE")


@dataclass(frozen=True)
class Source:
    """軸に書かれた候補1つか、出撃順1つ。"""

    reference: str
    # 出撃順では `None`。
    candidate_id: str | None
    # つなぐ名前に使うラベル。ラベルの無い候補は `None`。
    label: str | None
    changes: Changes | CombinedChanges
    # 出撃順の軸の、基準の編成番号を並べたもの。
    formation_order: Order | None = None

    @property
    def name(self) -> str:
        return self.label or self.candidate_id or self.reference

    def dump(self) -> dict[str, Any]:
        order = self.formation_order
        return {
            "reference": self.reference,
            "candidateId": self.candidate_id,
            "label": self.label,
            **({} if order is None else {"formationOrder": list(order)}),
        }


@dataclass(frozen=True)
class Axes:
    base_reference: str
    base_id: str
    base: SearchCandidate
    sources: list[list[Source]]


def read_axes(
    store: SqliteSearchStore,
    base: str,
    axes: Sequence[str],
    *,
    limit: int,
    label_prefix: str,
    formation_orders: str | None = None,
) -> Axes:
    """指定を読む。API を呼ばずに分かる誤りは、ここですべて止める。"""
    check_label(f"{label_prefix}-1")
    if formation_orders is None and len(axes) < 2:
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
    problem, registered = store.load_problem(), saved_candidates(store)
    owners, labels = store.labels(), labels_by_candidate(store)
    start = registered[base_id]
    orders = [] if formation_orders is None else [_order_sources(start, formation_orders)]
    sizes = [len(axis) for axis in (*listed, *orders)]
    total = prod(sizes)
    if total > limit:
        raise ConfigError(
            f"組が {total} 通り（{'×'.join(map(str, sizes))}）あり、"
            f"上限 {limit} を超える（軸の候補を減らすか、--limit を増やす）"
        )

    def source(reference: str, cid: str) -> Source:
        # ラベルで書いたならそのラベル、候補IDで書いたなら付いているラベルを使う。
        label = reference if reference in owners else next(iter(labels.get(cid, [])), None)
        name, candidate = label or cid, registered[cid]
        changes: Changes | CombinedChanges
        if isinstance(start, CombinedCandidate):
            assert isinstance(candidate, CombinedCandidate)
            changes = combined_changes_from(
                problem, start, name, candidate, orders_are_given=bool(orders)
            )
        else:
            changes = changes_from(problem, start, name, candidate)
        return Source(reference, cid, label, changes)

    chosen_sources = [[source(ref, cid) for ref, cid in chosen] for chosen in pairs]
    return Axes(base, base_id, start, [*chosen_sources, *orders])


def _order_sources(base: SearchCandidate, text: str) -> list[Source]:
    """`--formation-orders` の出撃順。`all` は起点の並びも含む全通り。"""
    if not isinstance(base, CombinedCandidate):
        raise ConfigError("--formation-orders は複合戦術演習の探索でだけ指定する")
    count = len(base.formations)
    every = list(permutations(range(1, count + 1)))
    if text.strip() == "all":
        orders = every
    else:
        known = {"".join(map(str, order)): order for order in every}
        names = [item.strip() for item in text.split(",")]
        for name in names:
            if name not in known:
                raise ConfigError(
                    f"--formation-orders {name}: all か、起点の編成番号 1〜{count} を1度ずつ"
                    f"出撃順に並べたもの（例: {''.join(map(str, every[-1]))}）を , で区切って書く"
                )
        if len(set(names)) != len(names):
            raise ConfigError(f"--formation-orders {text}: 同じ出撃順を2度書いている")
        orders = [known[name] for name in names]
    sources = []
    for order in orders:
        label = f"順{''.join(map(str, order))}"
        changes = CombinedChanges(label, order)
        sources.append(Source(label, None, label, changes, formation_order=order))
    return sources


def combine(
    store: SqliteSearchStore,
    axes: Axes,
    judge: ConstraintJudge,
    transport: RetryingTransport,
    catalog: Catalog,
    settings: StatPlanSettings,
) -> dict[str, Any]:
    problem = store.load_problem()
    if problem.is_combined and settings.removable:
        require_adjustable(problem)
    units = {unit.unit_definition_id: unit.display_name for unit in catalog.units}
    memories = {memory.memory_definition_id: memory.display_name for memory in catalog.memories}

    def unit_name(uid: str) -> str:
        return units.get(uid, uid)

    def memory_name(mid: str) -> str:
        return memories.get(mid, mid)

    combiner_type = CombinedCombiner if problem.is_combined else Combiner
    combiner = combiner_type(problem, axes.base, axes.base_reference, unit_name, memory_name)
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
        if isinstance(combiner, Combiner):
            plains.append(combiner.without_gears([source.changes for source in sources]))
    judged: dict[str, Any] = {"proposals": [], "notes": []}
    if problem.is_combined:
        judged["proposals"] = [
            _judged_as_is(problem, request, registered, store.labels())
            for request in requests.values()
        ]
    elif requests:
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
        if problem.is_combined:
            diff = None if candidate is None else formation_changes(problem, axes.base, candidate)
            extra |= {
                "diff": diff,
                "diffLines": [] if diff is None else difference_lines(diff, unit_name, memory_name),
            }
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


def _judged_as_is(
    problem: SearchProblem,
    request: ProposeRequest,
    registered: Mapping[str, SearchCandidate],
    labels: Mapping[str, str],
) -> dict[str, Any]:
    """ギアの固定された複合戦術演習の案の判定。`judge_and_repair` の1件と同じ形で返す。"""
    request, parent_id, candidate, problems = requested_candidate(
        problem, EXERCISE_CHANGES, request, registered, labels
    )
    if candidate is not None:
        problems = check_candidate(problem, adapter_for(problem), candidate)
    cid = None if candidate is None else candidate.candidate_id
    return blank_row("UNREPAIRABLE" if problems else "OK", request.parent, parent_id) | {
        "note": request.note,
        "requestedCandidateId": cid,
        "candidateId": None if problems else cid,
        "problems": problems,
        "operations": [
            op.model_dump(mode="json", by_alias=True) for op in request.operations or []
        ],
    }


def _reach(
    problem: SearchProblem,
    axes: Axes,
    registered: Mapping[str, SearchCandidate],
    used: set[str | None],
    target: SearchCandidate,
) -> tuple[str, list[Operation]]:
    """`target` を許した操作だけで作れる親の候補IDと、その操作。

    起点どうしの差は許していない操作のことがあるので、`--base` から作れなければ、組に使った
    候補、ほかの登録済みの候補の順に（それぞれ登録した順に）親を探す。軸の順には依らない。
    どこからも作れなければ `--base` からの操作を返し、判定が使えない理由を出す。
    """
    moves = EXERCISE_CHANGES.moves(problem)
    others = [cid for cid in registered if cid != axes.base_id]
    for cid in (axes.base_id, *sorted(others, key=lambda cid: cid not in used)):
        parent = registered[cid]
        for operations in _operations_to(moves, parent, target):
            try:
                if EXERCISE_CHANGES.apply(problem, parent, operations) == target:
                    return cid, operations
            except (ConfigError, OperationError):
                continue
    return axes.base_id, next(_operations_to(moves, axes.base, target))


def _operations_to(
    moves: SearchMoves, parent: SearchCandidate, target: SearchCandidate
) -> Iterator[list[Operation]]:
    """`parent` を `target` にする操作の書き方。操作だけでは作れない大きさの違いがあれば空。"""
    if isinstance(target, CombinedCandidate):
        assert isinstance(parent, CombinedCandidate)
        if len(parent.formations) == len(target.formations):
            yield from combined_operations_to(moves, parent, target)
        return
    assert isinstance(parent, Candidate)
    if formation_size(parent) == formation_size(target):
        yield operations_to(moves, parent, target)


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
