"""形式別アダプターの契約。

共通基盤は候補・探索範囲・ギア条件の共通の制約だけを持ち、形式ごとの固定条件の解釈・
対戦入力の組み立て・形式固有の合法性検証は各ラボのアダプターが持つ
（各ラボの `search_space`）。

アダプターが組み立てる入力は、評価計画（段階2）へそのまま渡せる解決済み入力
（`ResolvedInput` かつ `EvaluableInput`）である。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Protocol, cast

from ..evaluation.plan import EvaluableInput
from ..inputs.catalog import Catalog
from ..models.formation import FormationSpec

if TYPE_CHECKING:
    from .problem import Matchup, SearchProblem


class MatchupAdapter(Protocol):
    """相手が複数ある形式のアダプターが、`FormatSearchAdapter` のほかに持つ口。"""

    def build_matchup_input(
        self, problem: SearchProblem, own: list[FormationSpec], matchup: Matchup
    ) -> EvaluableInput:
        """候補の編成列を、`matchup` の陣営に置いてその相手と戦わせる対戦入力を作る。"""
        ...


class FormatSearchAdapter(Protocol):
    format: str

    def fixed_problems(self, fixed: Mapping[str, Any]) -> list[str]:
        """固定条件が形式の契約を満たさない理由（満たせば空）。"""
        ...

    def build_input(
        self, problem: SearchProblem, ally: FormationSpec | list[FormationSpec]
    ) -> EvaluableInput:
        """味方編成と固定条件から解決済みの対戦入力を作る。成立しなければ `ConfigError`。

        `ally` は `materialize` が返した形のまま渡る（編成を並べる形式だけが編成列）。
        """
        ...

    def catalog_problems(self, problem: SearchProblem, catalog: Catalog) -> list[str]:
        """使用可能プール・固定条件の参照をCatalogと突き合わせた問題（事前検証）。"""
        ...


def build_trial_input(
    adapter: FormatSearchAdapter,
    problem: SearchProblem,
    ally: FormationSpec | list[FormationSpec],
    matchup: Matchup | None,
) -> EvaluableInput:
    """試行の中の1戦の対戦入力。相手が1つに決まる形式では `matchup` が `None`。"""
    if matchup is None:
        return adapter.build_input(problem, ally)
    return cast(MatchupAdapter, adapter).build_matchup_input(
        problem, cast("list[FormationSpec]", ally), matchup
    )
