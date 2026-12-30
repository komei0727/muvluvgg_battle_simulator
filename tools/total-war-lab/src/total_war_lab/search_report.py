"""総力戦の `search report`: 探索DBから `notes.md` の結果の節（GitHub 形式の markdown）を作る。

数値はすべて `compare` と同じ集計から取る。同じ内容の探索からは同じ文字列になるよう、作成時刻や
実行中かどうかは書かない。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.interactive.labels import candidate_name, labels_by_candidate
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
from mlgg_lab_common.interactive.trials import candidate_trials
from mlgg_lab_common.models import FormationUnitSpec
from mlgg_lab_common.search.problem import SearchProblem

from .search_comparison import (
    SUMMARY_NUMERIC,
    Comparison,
    compare_phase,
    phase_notes,
    summary_table,
)
from .search_courses import SIDE_TEXT, course_of, group_by_course
from .search_opponent_tables import points, render_opponent_markdown
from .search_space import FixedOpponent, read_fixed

# 予算とラウンドは、送った戦闘の数で数える（1試行は相手の数 × 両陣営の戦闘）。
_SENT = "戦"
# 相手別の成績と負け方まで出す候補の数。確認試行をした候補は、これに数えず必ず出す。
_BROKEN_DOWN = 5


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
    confirmation = comparisons.get("confirmation")
    confirmed = {
        row["candidateId"]
        for row in ([] if confirmation is None else confirmation.result["comparisons"])
        if row["candidateRuns"]
    }
    shown: dict[str, None] = {}
    tables = []
    for phase, name in PHASES:
        if phase in comparisons:
            text, candidate_ids = _comparison(store, comparisons[phase], top, confirmed)
            tables.append((f"{name}試行", text))
            shown.update(dict.fromkeys(candidate_ids))
    parts = [progress_part(store, status, labels, sent=_SENT)]
    for heading, body in (
        ("設定", _settings(problem, labels, comparisons["screening"].result)),
        ("相手", _opponents(read_fixed(problem.fixed).opponents)),
        ("候補", candidates_part(store, problem, labels, [baseline_id, *shown], top)),
        ("出撃順の編成", formations_part(store, problem, labels, [baseline_id, *confirmed])),
        ("ラウンド", rounds_part(store, problem, status, sent=_SENT)),
        *tables,
        ("予算", budget_part(status["budget"], sent=_SENT)),
    ):
        parts.append(f"### {heading}\n\n{body}")
    return "\n\n".join(filter(None, parts)) + "\n"


def _settings(problem: SearchProblem, labels: Labels, result: Mapping[str, Any]) -> str:
    starts = dict.fromkeys(start.candidate_id for start in problem.starts)
    lines = [
        "- 起点: " + "、".join(start_text(problem, cid, labels) for cid in starts),
        f"- 比べる基準: {candidate_name(result['baselineId'], labels)}",
        f"- 指標: 重み付きの勝率（引き分けは {result['drawValue']:g}勝）。1試行は "
        f"{result['battlesPerRun']}戦（相手 {len(result['opponents'])}組 × 両陣営）",
        f"- 登場できる編成の数: {appearances_text(problem)}",
        f"- ギア: {gear_policy_text(problem)}",
        overrides_text(problem),
    ]
    if result["warnings"]:
        lines.append(nested_list("注意", result["warnings"]))
    return "\n".join(lines)


def _opponents(opponents: Sequence[FixedOpponent]) -> str:
    total = sum(opponent.weight for opponent in opponents)
    return markdown_table(
        ["相手", "重み", "編成", "ユニット", "メモリー"],
        [
            [
                opponent.id,
                f"{opponent.weight:g}（{opponent.weight / total:.0%}）",
                str(number),
                "、".join(map(_unit, formation.units)),
                "、".join(formation.memory_definition_ids) or "なし",
            ]
            for opponent in opponents
            for number, formation in enumerate(opponent.formations, start=1)
        ],
        numeric=(1, 2),
    )


def _unit(unit: FormationUnitSpec) -> str:
    level = "" if unit.level is None else f"・Lv{unit.level}"
    return f"{unit.unit_definition_id}（{place_text(unit.position)}{level}）"


def _comparison(
    store: SqliteSearchStore, comparison: Comparison, top: int, confirmed: set[str]
) -> tuple[str, list[str]]:
    """1つの段階の表と、そこに出した候補。"""
    result, labels = comparison.result, comparison.labels
    baseline = candidate_name(result["baselineId"], labels)
    evaluated = [row for row in result["comparisons"] if row["candidateRuns"]]
    if not evaluated and not result["baselineRuns"]:
        return "この段階の試行はまだ無い。", []
    if not result["baselineRuns"]:
        return (
            f"基準 {baseline} の試行が無いので比べられない"
            f"（この段階の試行がある候補 {len(evaluated)}件）。"
        ), []
    paired = [row for row in result["comparisons"] if row["pairedRuns"]]
    # `comparisons` は差の大きい順に並んでいる。
    kept = [
        row for index, row in enumerate(paired) if index < top or row["candidateId"] in confirmed
    ]
    broken_down = {
        row["candidateId"]
        for index, row in enumerate(kept)
        if index < _BROKEN_DOWN or row["candidateId"] in confirmed
    }
    header, rows = summary_table(comparison, kept)
    notes = phase_notes(result)
    if len(kept) > len(broken_down):
        notes.append(
            f"相手別の成績は、差の上位{_BROKEN_DOWN}件と確認試行をした候補だけに出す"
            "（ほかの候補は `compare --candidate` で出る）"
        )
    omitted = [row for row in paired if row not in kept]
    if omitted:
        best = omitted[0]
        notes.append(
            f"差の上位に入らない候補 {len(omitted):,}件は省いた（`--top` で数を変えられる）。"
            f"省いた中で最も良い差は {candidate_name(best['candidateId'], labels)} の "
            f"{points(best['winRate']['delta'])}（{best['pairedRuns']}試行）"
        )
    unpaired = [row for row in result["comparisons"] if not row["pairedRuns"]]
    if lost := [row for row in unpaired if row["candidateId"] in confirmed]:
        listed = "、".join(candidate_name(row["candidateId"], labels) for row in lost)
        notes.append(f"基準と対応する試行が無く、比べられない: {listed}")
    if rest := len(unpaired) - len(lost):
        notes.append(f"この段階で基準と対応する試行の無い候補 {rest:,}件は省いた")
    text = "\n\n".join(
        filter(
            None,
            [
                markdown_table(header, rows, numeric=SUMMARY_NUMERIC),
                "\n".join(f"- {note}" for note in notes),
                render_opponent_markdown(result, labels, broken_down),
                _losses(store, comparison, [result["baselineId"], *broken_down]),
            ],
        )
    )
    return text, [row["candidateId"] for row in kept]


def _losses(store: SqliteSearchStore, comparison: Comparison, candidates: Sequence[str]) -> str:
    """相手ごとの、最も多い負け方。負けが無ければ空。"""
    result = comparison.result
    trials = candidate_trials(store, result["seed"], set(candidates))
    order = [result["baselineId"], *(row["candidateId"] for row in result["comparisons"])]
    rows = []
    for cid in (cid for cid in order if cid in trials):
        for opponent in result["opponents"]:
            battles = [
                (course_of(matchup.side, observation), (index, matchup.side))
                for index, trial in sorted(trials[cid].complete.items())
                for matchup, observation in trial.items()
                if matchup.opponent_id == opponent["id"]
            ]
            lost = [battle for battle in battles if battle[0].result == "LOSE"]
            if not lost:
                continue
            common = group_by_course(lost)[0]
            index, side = common.battles[0]
            rows.append(
                [
                    candidate_name(cid, comparison.labels),
                    opponent["id"],
                    f"{len(lost)}/{len(battles)}",
                    common.course.text(),
                    str(len(common.battles)),
                    f"{index}（{SIDE_TEXT[side]}）",
                ]
            )
    if not rows:
        return ""
    header = ["案", "相手", "負けた戦", "流れ", "この流れの戦", "例（試行番号）"]
    return "\n\n".join(
        [
            "**最も多い負け方**",
            markdown_table(header, rows, numeric=(2, 4)),
            "- 自1-相2 は、自分の編成1と相手の編成2の戦。試合の中身は "
            "`inspect --candidate <案> --opponent <相手> --result lose` で出る",
        ]
    )
