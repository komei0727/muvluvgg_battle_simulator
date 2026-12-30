"""`search plan` の表の出力。値は `interactive.plan.plan_search` の結果をそのまま写す。"""

from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from math import ceil
from typing import Any

from rich.console import Console
from rich.table import Table
from rich.text import Text

from .table_output import print_unclipped

_STATUS_LABELS = {"REGISTERED": "登録済み", "NEW": "未登録"}
_UNKNOWN = "まだ出せない"


@dataclass(frozen=True)
class SearchTableFormat:
    """見積もりと一括の試行の表で、形式ごとに違う書き方。"""

    # 見積もりの `detectableDifference` から、目的の値の名前を作る。
    objective: Callable[[Mapping[str, Any]], str]
    # 目的の値の差の区間の半幅を、単位を付けて書く。
    width: Callable[[float], str]
    # 試行番号の数え方と、送信・予算の数え方。1試行が複数の対戦になる形式では、違うものを数える。
    trial: str = "戦"
    sent: str = "試行"


def _battles(result: Mapping[str, Any]) -> str:
    """相手が複数ある形式で、試行番号1つにつき行う対戦の数。"""
    return f" × {result['matchups']}対戦" if "matchups" in result else ""


def print_search_plan(
    result: Mapping[str, Any], form: SearchTableFormat, console: Console | None = None
) -> None:
    console = console or Console()
    screening = result["screening"]
    table = Table(
        title=f"一次試行（1案 {screening['runs']}{form.trial}{_battles(result)}）", show_footer=True
    )
    for header, footer in (
        ("案", f"合計 {screening['candidateCount']:,}案"),
        ("登録", ""),
        ("再利用", f"{screening['reusedRuns']:,}"),
        ("送る", f"{screening['plannedRuns']:,}"),
    ):
        table.add_column(
            header, footer, justify="right" if header in ("再利用", "送る") else "left"
        )
    # ラベルは利用者の書いた文字列なので、Rich のマークアップとして解釈させない。
    for row in screening["candidates"]:
        table.add_row(
            Text(row["name"]),
            _STATUS_LABELS[row["status"]],
            f"{row['reusedRuns']:,}",
            f"{row['plannedRuns']:,}",
        )
    if count := screening["unspecifiedCandidates"]:
        table.add_row(
            f"まだ無い案 ×{count:,}",
            "-",
            "0",
            f"{count * screening['runs'] * result.get('matchups', 1):,}",
        )
    print_unclipped(console, table)
    for line in _lines(result, form):
        console.print(Text(line), soft_wrap=True)


def _lines(result: Mapping[str, Any], form: SearchTableFormat) -> Iterator[str]:
    confirmation, budget = result["confirmation"], result["budget"]
    reused = confirmation["reusedRuns"]
    yield (
        f"確認試行: 送る {confirmation['plannedRuns']:,}（残りの候補{confirmation['finalists']}案と"
        f"起点{len(confirmation['starts'])}案 × {confirmation['runs']}{form.trial}"
        + _battles(result)
        + (f"、評価済み {reused:,} を除く" if reused else "")
        + "）"
    )
    yield (
        f"予算: 上限 {budget['total']:,}、送信済み {budget['submitted']:,}、"
        f"この計画 {budget['planned']:,}、"
        + (
            f"終わった後の残り {budget['after']:,}"
            if result["fits"]
            else f"不足 {budget['shortage']:,}"
        )
    )
    if not result["fits"]:
        yield from _shortage_lines(result, form)
    yield from _difference_lines(result["detectableDifference"], form)
    yield f"所要時間の目安: {_duration(result['duration'], form)}"
    for row in result["rejected"]:
        yield f"数えていない案（{row['name']}）: {'; '.join(row['problems'])}"
    for note in result["notes"]:
        yield f"注意: {note}"


def _shortage_lines(result: Mapping[str, Any], form: SearchTableFormat) -> Iterator[str]:
    screening, budget, best = result["screening"], result["budget"], result["reduceTo"]
    if budget["limitedBy"] == "ROUND_RESERVE":
        yield (
            f"search round は、設定の確認試行のぶん {budget['reservedForConfirmation']:,} を"
            "残して一次試行を止める（--finalists・--confirmation-runs を減らしても変わらない）"
        )
    if not best["candidates"] and best["runs"] is None:
        yield (
            "確認試行だけで残りの予算を超える"
            if result["confirmation"]["plannedRuns"] > budget["remaining"]
            else f"一次試行は1{form.trial}も送れない"
        )
        return
    yield (
        f"収めるには: {screening['runs']}{form.trial}のまま、"
        + (f"上から{best['candidates']:,}案まで" if best["candidates"] else "1案も送れない")
        + f" / {screening['candidateCount']:,}案のまま、"
        + (
            f"{best['runs']:,}{form.trial}まで"
            if best["runs"] is not None
            else f"1{form.trial}も送れない"
        )
    )


def _difference_lines(estimate: Mapping[str, Any] | None, form: SearchTableFormat) -> Iterator[str]:
    title = "見分けられる差の目安"
    unknown = f"{_UNKNOWN}（起点と16{form.trial}以上そろった候補が無い）"
    if estimate is None:
        yield f"{title}: {unknown}"
        return
    metric = form.objective(estimate)
    if "formations" not in estimate:
        yield (
            f"{title}: {_widths(estimate, form)}（{metric}の差の95%区間の半幅。"
            f"{estimate['baseline']} と比べた{estimate['candidates']:,}案の中央値）"
        )
        return
    yield f"{title}（{metric}の差の95%区間の半幅。最も近い起点と比べた案の中央値）:"
    for row in estimate["formations"]:
        value = f"{_widths(row, form)}（{row['candidates']:,}案）" if row["candidates"] else unknown
        yield f"  編成{row['formationNumber']}から変えた案: {value}"


def _widths(estimate: Mapping[str, Any], form: SearchTableFormat) -> str:
    return "、".join(
        f"{label} {phase['runs']:,}{form.trial}で "
        + (_UNKNOWN if phase["halfWidth"] is None else f"±{form.width(phase['halfWidth'])}")
        for label, phase in (
            ("一次", estimate["screening"]),
            ("確認", estimate["confirmation"]),
        )
    )


def _duration(estimate: Mapping[str, Any] | None, form: SearchTableFormat) -> str:
    if estimate is None:
        return f"{_UNKNOWN}（完了したラウンドが無い）"
    return (
        f"{_time(estimate['totalSeconds'])}（一次 {_time(estimate['screeningSeconds'])}、"
        f"確認 {_time(estimate['confirmationSeconds'])}。"
        f"1{form.sent} {estimate['secondsPerRun']:.2f}秒、"
        f"{estimate['measuredRuns']:,}{form.sent}の実績）"
    )


def _time(seconds: float) -> str:
    if seconds < 60:
        return f"約{ceil(seconds)}秒"
    minutes = ceil(seconds / 60)
    hours, rest = divmod(minutes, 60)
    return f"約{minutes}分" if not hours else f"約{hours}時間{rest}分"
