"""複合戦術演習の候補どうしの差を取り出し、1つの候補に合わせる（`search combine` の計算の部分）。

候補の差は同じ番号の編成どうしで読み、編成ごとに1編成の形式と同じ規則で合わせる。出撃順は、
編成の中身を合わせた後に当てる。
"""

from __future__ import annotations

from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass, replace
from itertools import permutations

from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.search.candidate import Candidate, CombinedCandidate
from mlgg_lab_common.search.problem import SearchProblem

from .search_combine_changes import Changes, Combiner, Conflict, changes_from, operations_to
from .search_formation_diff import Order, formation_orders, formation_size, unchanged_order
from .search_round import Operation, ReorderFormations


@dataclass(frozen=True)
class CombinedChanges:
    """基準の候補から見た、1つの候補か出撃順の変更。"""

    reference: str
    # 基準の編成番号を新しい出撃順に並べたもの。`None` は出撃順を変えない。
    order: Order | None = None
    # 基準の編成番号順の変更。出撃順だけの変更では空。
    formations: tuple[Changes, ...] = ()


def combined_changes_from(
    problem: SearchProblem,
    base: CombinedCandidate,
    reference: str,
    candidate: CombinedCandidate,
    *,
    orders_are_given: bool,
) -> CombinedChanges:
    """候補の変更。

    `orders_are_given`（出撃順を別に指定している）でなければ、基準を並べ替えただけの候補を
    出撃順の変更とみなす。ほかの軸の編成の変更と掛け合わせられるようにするため。
    """
    if len(base.formations) != len(candidate.formations):
        raise ConfigError(
            f"{reference}: 編成の数が --base と違うので組み合わせられない"
            f"（{len(candidate.formations)} と {len(base.formations)}）"
        )
    if not orders_are_given and candidate != base:
        for order in permutations(unchanged_order(base)):
            if tuple(base.formations[number - 1] for number in order) == candidate.formations:
                return CombinedChanges(reference, order)
    formations = []
    pairs = zip(base.formations, candidate.formations, strict=True)
    for number, (before, after) in enumerate(pairs, start=1):
        try:
            formations.append(changes_from(problem, before, reference, after))
        except ConfigError as error:
            raise ConfigError(f"編成{number}: {error}") from error
    return CombinedChanges(reference, formations=tuple(formations))


class CombinedCombiner:
    """軸ごとの変更を基準の候補へ合わせる。結果は渡す順に依らない。"""

    def __init__(
        self,
        problem: SearchProblem,
        base: CombinedCandidate,
        base_reference: str,
        unit_name: Callable[[str], str],
        memory_name: Callable[[str], str],
    ) -> None:
        self._base = base
        self._combiners = [
            Combiner(problem, formation, base_reference, unit_name, memory_name)
            for formation in base.formations
        ]

    def combine(
        self, changes: Sequence[CombinedChanges]
    ) -> tuple[CombinedCandidate | None, list[Conflict]]:
        """合わせた候補。ぶつかる変更があれば候補は `None` で、ぶつかった変更をすべて返す。"""
        ordered = [(change.reference, change.order) for change in changes if change.order]
        conflicts = []
        if len({order for _, order in ordered}) > 1:
            conflicts.append(
                Conflict(
                    "FORMATION_ORDER",
                    "出撃順を違う内容へ変えている",
                    tuple((reference, "-".join(map(str, order))) for reference, order in ordered),
                )
            )
        formations: list[Candidate] = []
        for index, combiner in enumerate(self._combiners):
            formation, found = combiner.combine(
                [c.formations[index] for c in changes if c.formations]
            )
            conflicts += [replace(conflict, formation_number=index + 1) for conflict in found]
            if formation is not None:
                formations.append(formation)
        if conflicts:
            return None, conflicts
        order = ordered[0][1] if ordered else unchanged_order(self._base)
        return CombinedCandidate(formations=tuple(formations[n - 1] for n in order)), []


def combined_operations_to(
    problem: SearchProblem, base: CombinedCandidate, target: CombinedCandidate
) -> Iterator[list[Operation]]:
    """`base` を `target` にする操作の書き方。変更の少ない並びから順に返す。

    探索が許していない操作を含むことがある。ユニットかメモリーの数が違う編成を対応させる
    書き方は無いので飛ばす。

    編成をまたいで動いたユニットも `replaceUnit` で書ける。起点の編成に書いたギアは
    育成条件へ写してあり、候補の枠はギアを持たないので、動いた先でも同じギアになる。
    """
    for order in formation_orders(base, target):
        pairs = [
            (number, base.formations[number - 1], formation)
            for number, formation in zip(order, target.formations, strict=True)
        ]
        if any(formation_size(before) != formation_size(after) for _, before, after in pairs):
            continue
        operations: list[Operation] = [
            operation.model_copy(update={"formation_number": number})
            for number, before, after in sorted(pairs, key=lambda pair: pair[0])
            for operation in operations_to(problem, before, after)
        ]
        if order != unchanged_order(base):
            operations.append(ReorderFormations(order=order))
        yield operations
