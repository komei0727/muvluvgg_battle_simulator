"""探索の設定に残した、起点の名前。"""

from __future__ import annotations

from mlgg_lab_common.search.problem import SearchProblem


def start_ids(problem: SearchProblem) -> list[str]:
    """起点の名前（`problem.starts` の順）。候補のラベルになる。記録が無ければ空。

    戦術演習では編成ID、複合戦術演習では設定に書いた起点の id。
    """
    saved = problem.method.settings.get("starts")
    if not isinstance(saved, list):
        return []
    return [start["id"] if isinstance(start, dict) else start for start in saved]
