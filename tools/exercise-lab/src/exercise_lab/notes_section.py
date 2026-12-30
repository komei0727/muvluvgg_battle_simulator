"""`search report`: 探索DBから `notes.md` の結果の節（GitHub 形式の markdown）を作る。

数値はすべて探索DBと `compare` と同じ集計から取る。同じ内容の探索からは同じ文字列になるよう、
作成時刻や実行中かどうかは書かない。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.interactive.labels import candidate_name, labels_by_candidate
from mlgg_lab_common.interactive.profile import Phase
from mlgg_lab_common.interactive.report_parts import (
    PHASES,
    Labels,
    appearances_text,
    budget_part,
    candidates_part,
    formations_part,
    gear_policy_text,
    markdown_table,
    nested_list,
    overrides_text,
    place_text,
    progress_part,
    rounds_part,
    start_text,
)
from mlgg_lab_common.models import Position
from mlgg_lab_common.search.constraints import composition_results
from mlgg_lab_common.search.problem import SearchProblem

from .compare_table import (
    compare_rows,
    empty_candidate_count,
    format_man,
    render_markdown,
)
from .search_comparison import Comparison, compare_phase, search_warnings
from .search_constraint_models import saved_stat_constraints
from .search_constraints import unjudged_results
from .search_formation_table import render_formation_markdown
from .search_target_rate_table import rate_text


def render_section(
    store: SqliteSearchStore, status: Mapping[str, Any], baseline_id: str, top: int
) -> str:
    """`status` は `search status` の中身。比較の表は `top` 件までにする。"""
    problem = store.load_problem()
    labels = labels_by_candidate(store)
    comparisons = {
        phase: compare_phase(store, baseline_id, (), phase)
        for phase, _ in PHASES
        if phase == "screening" or "trials" in problem.method.settings
    }
    confirmed = {
        row["candidateId"]
        for row in _comparisons(comparisons.get("confirmation"))
        if row["candidateRuns"]
    }
    shown: dict[str, None] = {}
    tables = []
    for phase, name in PHASES:
        if phase in comparisons:
            text, candidate_ids = _comparison(comparisons[phase], top, confirmed)
            tables.append((f"{name}試行", text))
            shown.update(dict.fromkeys(candidate_ids))

    parts = [progress_part(store, status, labels)]
    for heading, body in (
        ("設定", _settings(store, problem, labels, comparisons["screening"].result)),
        ("候補", candidates_part(store, problem, labels, [baseline_id, *shown], top)),
        ("出撃順の編成", formations_part(store, problem, labels, [baseline_id, *confirmed])),
        ("ラウンド", rounds_part(store, problem, status)),
        *tables,
        ("付与先一致率", _target_rates(comparisons)),
        ("予算", budget_part(status["budget"])),
    ):
        if body:
            parts.append(f"### {heading}\n\n{body}")
    return "\n\n".join(filter(None, parts)) + "\n"


# -- 設定 ------------------------------------------------------------------------


def _settings(
    store: SqliteSearchStore, problem: SearchProblem, labels: Labels, result: Mapping[str, Any]
) -> str:
    starts = dict.fromkeys(start.candidate_id for start in problem.starts)
    lines = [
        f"- 相手: {_enemy(problem)}",
        "- 起点: " + "、".join(start_text(problem, cid, labels) for cid in starts),
        f"- 比べる基準: {candidate_name(result['baselineId'], labels)}",
        f"- 指標: {_metric_name(result['rankedBy'], result['bestOf'])}",
    ]
    if problem.is_combined:
        lines.append(f"- 登場できる編成の数: {appearances_text(problem)}")
    else:
        constraints = _constraints(problem)
        lines.append(nested_list("制約", constraints) if constraints else "- 制約: なし")
    lines.append(f"- ギア: {gear_policy_text(problem)}")
    lines.append(overrides_text(problem))
    if warnings := search_warnings(store):
        lines.append(nested_list("注意", warnings))
    return "\n".join(lines)


def _enemy(problem: SearchProblem) -> str:
    if problem.is_combined:
        units = "、".join(
            f"{unit['unitDefinitionId']} {place_text(Position.model_validate(unit['position']))}"
            for unit in problem.fixed["encounterUnits"]
        )
        return f"`{problem.fixed['encounterId']}`（{units}）"
    enemy = problem.fixed["enemy"]
    return (
        f"`{enemy['unitDefinitionId']}`（{place_text(Position.model_validate(enemy['position']))}）"
    )


def _metric_name(ranked_by: str, best_of: int) -> str:
    return "1戦平均" if ranked_by == "meanScore" else f"{best_of}戦ベスト期待値"


def _constraints(problem: SearchProblem) -> list[str]:
    # 条件の文だけを使う。どの候補で判定しても同じなので、起点を渡す。
    results = [
        *unjudged_results(saved_stat_constraints(problem), ""),
        *composition_results(problem, problem.starts[0]),
    ]
    return [
        f"`{result.constraint_id}`{'' if result.required else '（任意）'}: {result.expected}"
        for result in results
    ]


# -- 比較 ------------------------------------------------------------------------


def _comparisons(comparison: Comparison | None) -> Sequence[Mapping[str, Any]]:
    return () if comparison is None else comparison.result["comparisons"]


def _comparison(comparison: Comparison, top: int, confirmed: set[str]) -> tuple[str, list[str]]:
    """`compare --format markdown` と同じ表と、そこに出した候補。"""
    result = comparison.result
    evaluated = [row for row in result["comparisons"] if row["candidateRuns"]]
    if not evaluated and not result["baselineRuns"]:
        return "この段階の試行はまだ無い。", []
    # 確認した候補は、この段階の試行や、基準と対応する試行が無くても省かない。
    unpaired = [
        row
        for row in result["comparisons"]
        if not row["pairedRuns"] and row["candidateId"] in confirmed
    ]
    unpaired_note = "、".join(
        candidate_name(row["candidateId"], comparison.labels)
        + (f"（{row['candidateRuns']}試行）" if row["candidateRuns"] else "（この段階の試行なし）")
        for row in unpaired
    )
    if not result["baselineRuns"]:
        name = candidate_name(result["baselineId"], comparison.labels)
        text = (
            f"基準 {name} の試行が無いので比べられない"
            f"（この段階の試行がある候補 {len(evaluated)}件）。"
        )
        if unpaired:
            text += f"\n\n- 確認試行をした候補: {unpaired_note}"
        return text, [row["candidateId"] for row in unpaired]
    paired = [row for row in result["comparisons"] if row["pairedRuns"]]
    rows = compare_rows(
        result | {"comparisons": paired + unpaired}, comparison.baseline_summary, comparison.labels
    )
    # `comparisons` は目的の値の差の順。表は期待値の順で、対応する試行が候補ごとに違うと
    # 差の順と一致しないので、残す候補は表の並びからは選ばない。
    kept = {row["candidateId"] for row in paired[:top]} | confirmed
    omitted = [row for row in rows if not row["baseline"] and row["candidateId"] not in kept]
    rows = [row for row in rows if row["baseline"] or row["candidateId"] in kept]
    # 探索全体の注意は「設定」に1度だけ書く。
    text = render_markdown(
        rows,
        result,
        warnings=comparison.phase_warnings,
        omitted=empty_candidate_count(result) - len(unpaired),
    )
    if comparison.combined:
        formations = render_formation_markdown(rows, result, comparison.baseline_summary)
        text += f"\n\n{formations}" if formations else ""
    if unpaired:
        text += f"\n- 基準と対応する試行が無く、比べられない: {unpaired_note}"
    if omitted:
        text += "\n" + _omission(omitted, result)
    return text, [row["candidateId"] for row in rows]


def _delta(row: Mapping[str, Any], ranked_by: str) -> float | None:
    return row["meanDelta"] if ranked_by == "meanScore" else row["delta"]


def _omission(omitted: Sequence[Mapping[str, Any]], result: Mapping[str, Any]) -> str:
    ranked_by = result["rankedBy"]
    text = f"- 差の上位に入らない候補 {len(omitted):,}件は省いた（`--top` で数を変えられる）"
    measured = [row for row in omitted if _delta(row, ranked_by) is not None]
    if not measured:
        return text
    best = max(measured, key=lambda row: _delta(row, ranked_by) or 0)
    return (
        f"{text}。省いた中で最も良い差は {best['name']} の {format_man(_delta(best, ranked_by))}"
        f"（{_metric_name(ranked_by, result['bestOf'])}、{best['pairedRuns']}試行）"
    )


def _target_rates(comparisons: Mapping[Phase, Comparison]) -> str:
    """集計済みの候補ごとの、狙った相手の割合と、実際に選ばれた相手。無ければ空。"""
    rows = [
        [
            name,
            candidate_name(cid, comparisons[phase].labels),
            rate["id"],
            "・".join(rate["to"]),
            rate_text(rate, entry["runs"]),
            "、".join(f"{t['unitDefinitionId']} {t['count']}" for t in rate["targets"]) or "—",
        ]
        for phase, name in PHASES
        if phase in comparisons
        for cid, entry in comparisons[phase].result.get("targetRates", {}).items()
        for rate in entry["rates"]
    ]
    if not rows:
        return ""
    return markdown_table(["段階", "案", "制約", "狙う相手", "一致率", "相手ごとの回数"], rows)
