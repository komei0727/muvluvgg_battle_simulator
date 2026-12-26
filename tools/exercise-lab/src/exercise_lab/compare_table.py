"""compare の結果を表（端末の表・GitHub 形式の markdown）にする。

値はすべて `compare_candidates` の集計（JSON と同じもの）から取り、ここで集計し直さない。
基準の行の期待値・1戦平均だけは、基準の全試行での値（`baseline_summary`）を使う。
編成ごとの差の列は複合戦術演習だけ、付与先一致率の列は集計（`search target-rate`）が
1件でもあるときだけ出す。
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from rich.console import Console
from rich.table import Table
from rich.text import Text

from .inputs.combined import MAX_FORMATIONS
from .search_target_rate_table import constraint_lines
from .table_output import print_unclipped

NAME_PREFIX_LENGTH = 12
_MINUS = "−"


def verdict(interval: Sequence[float] | None) -> str:
    """差の95%区間が0より上なら「上」、下なら「下」、0にかかれば「判別不能」。"""
    if interval is None:
        return "—"
    low, high = interval
    if low > 0:
        return "上"
    if high < 0:
        return "下"
    return "判別不能"


def _stopped_verdict(
    current: str, stop: Mapping[str, Any], best_of: int, other_baseline: str | None
) -> str:
    """途中で落とした候補の判定。

    表の判定は、完了した試行すべてでの best-of 期待値の差から決まる。落とした根拠（指標・戦数）が
    それと違って「上」等になるときは、根拠の方を書く。`other_baseline` は、落としたときの基準が
    この比較の基準と違うときの名前。落とした根拠はこの比較の差ではないので、判定は残して添える。
    """
    if other_baseline is None and stop["metric"] == "expectedBest" and current == "下":
        return f"下（{stop['runs']}戦で打ち切り）"
    metric = "1戦平均" if stop["metric"] == "meanScore" else f"{best_of}戦ベスト期待値"
    reason = f"{stop['runs']}戦の{metric}が下"
    if other_baseline is not None:
        return f"{current}（{other_baseline} との比較で打ち切り: {reason}）"
    return f"打ち切り（{reason}）"


def candidate_name(cid: str, labels: Mapping[str, Sequence[str]]) -> str:
    """表での候補の名前。ラベルが無ければ候補IDの先頭。"""
    names = labels.get(cid)
    return ", ".join(names) if names else cid[:NAME_PREFIX_LENGTH]


def _formation_deltas(formations: Sequence[Mapping[str, Any]]) -> list[float | None]:
    """出撃順の編成ごとの差。起点か候補に無い編成と、対応する試行が無い候補では `None`。"""
    deltas = [formation["scoreDelta"] for formation in formations]
    return [*deltas, *[None] * (MAX_FORMATIONS - len(deltas))]


def compare_rows(
    result: Mapping[str, Any],
    baseline_summary: Mapping[str, Any],
    labels: Mapping[str, Sequence[str]],
    *,
    omit_empty: bool = False,
) -> list[dict[str, Any]]:
    """基準を先頭に、残りを候補の best-of 期待値の高い順（無いものは最後）に並べる。

    `omit_empty` なら、この段階で基準と対応する試行が0件の候補を省く。
    `formationDeltas` は複合戦術演習の編成ごとの差で、戦術演習では `None`。
    """

    def name(cid: str) -> str:
        return candidate_name(cid, labels)

    baseline_id = result["baselineId"]
    combined = "formations" in baseline_summary
    rows = [
        {
            "candidateId": baseline_id,
            "name": name(baseline_id),
            "baseline": True,
            "pairedRuns": baseline_summary["runs"],
            "expectedBest": baseline_summary["expectedBest"],
            "delta": None,
            "interval": None,
            "meanDelta": None,
            "meanInterval": None,
            "formationDeltas": _formation_deltas([]) if combined else None,
            "verdict": "基準",
        }
    ]
    comparisons = [
        row for row in result["comparisons"] if not (omit_empty and row["pairedRuns"] == 0)
    ]
    ordered = sorted(
        comparisons,
        key=lambda row: (
            row["expectedBest"]["candidate"] is None,
            -(row["expectedBest"]["candidate"] or 0),
            row["candidateId"],
        ),
    )
    stopped = result.get("stoppedEarly", {})
    for row in ordered:
        best = row["expectedBest"]
        judged = verdict(best["confidenceInterval95"])
        stop = stopped.get(row["candidateId"])
        if stop is not None:
            other = None if stop["baselineId"] == baseline_id else name(stop["baselineId"])
            judged = _stopped_verdict(judged, stop, result["bestOf"], other)
        rows.append(
            {
                "candidateId": row["candidateId"],
                "name": name(row["candidateId"]),
                "baseline": False,
                "pairedRuns": row["pairedRuns"],
                "expectedBest": best["candidate"],
                "delta": best["delta"],
                "interval": best["confidenceInterval95"],
                "meanDelta": row["meanScore"]["delta"],
                "meanInterval": row["meanScore"]["confidenceInterval95"],
                "formationDeltas": _formation_deltas(row["formations"]) if combined else None,
                "verdict": judged,
            }
        )
    return rows


def empty_candidate_count(result: Mapping[str, Any]) -> int:
    """この段階で基準と対応する試行が0件の候補の数。"""
    return sum(1 for row in result["comparisons"] if row["pairedRuns"] == 0)


def footer_lines(
    result: Mapping[str, Any], warnings: Sequence[str], *, omitted: int = 0
) -> list[str]:
    lines = [
        f"{result['phase']} / seed `{result['seed']}` / bestOf {result['bestOf']} / "
        f"ブートストラップ {result['bootstrapSamples']:,}回"
    ]
    if omitted:
        lines.append(
            f"この段階で基準と対応する試行の無い候補 {omitted:,}件は省いた"
            "（--candidate で指定すると表に出る）"
        )
    lines.extend(f"注意: {warning}" for warning in warnings)
    return lines


def _columns(
    rows: Sequence[Mapping[str, Any]],
    result: Mapping[str, Any],
    *,
    delta: Callable[[float | None], str],
    interval: Callable[[str, str], str],
    line_break: str,
) -> list[tuple[str, bool, list[str]]]:
    """表の列（見出し・数値の列か・行ごとの値）。差と区間の書き方だけが出力先で違う。"""

    def deltas(values: Sequence[float | None]) -> list[str]:
        return [delta(value) for value in values]

    def intervals(key: str) -> list[str]:
        return [
            "—" if row[key] is None else interval(delta(row[key][0]), delta(row[key][1]))
            for row in rows
        ]

    columns = [
        ("案", False, [row["name"] for row in rows]),
        ("試行", True, [str(row["pairedRuns"]) for row in rows]),
        (
            f"{result['bestOf']}戦ベスト期待値",
            True,
            [format_integer(row["expectedBest"]) for row in rows],
        ),
        ("差", True, deltas([row["delta"] for row in rows])),
        ("95%区間", True, intervals("interval")),
        ("1戦平均の差", True, deltas([row["meanDelta"] for row in rows])),
        ("1戦平均の95%区間", True, intervals("meanInterval")),
    ]
    by_formation = [row["formationDeltas"] for row in rows]
    if all(values is not None for values in by_formation):
        columns.extend(
            (f"編成{number}", True, deltas(values))
            for number, values in enumerate(zip(*by_formation, strict=True), start=1)
        )
    columns.append(("判定", False, [row["verdict"] for row in rows]))
    if "targetRates" in result:
        rates = result["targetRates"]
        columns.append(
            (
                "付与先一致率",
                False,
                [line_break.join(constraint_lines(rates.get(row["candidateId"]))) for row in rows],
            )
        )
    return columns


def format_integer(value: float | None) -> str:
    return "—" if value is None else f"{_round(value):,}"


def format_signed(value: float | None) -> str:
    if value is None:
        return "—"
    rounded = _round(value)
    return f"+{rounded:,}" if value >= 0 else f"{_MINUS}{abs(rounded):,}"


def format_man(value: float | None) -> str:
    """万単位に丸めた差。"""
    if value is None:
        return "—"
    rounded = _round(value / 10_000)
    return f"+{rounded:,}万" if value >= 0 else f"{_MINUS}{abs(rounded):,}万"


def _round(value: float) -> int:
    return int(Decimal(repr(value)).quantize(Decimal(1), rounding=ROUND_HALF_UP))


def markdown_cell(value: str) -> str:
    # GitHub の表では `|` が列の区切りになる。ラベルに含まれても列がずれないようにする。
    return value.replace("\\", "\\\\").replace("|", "\\|")


def render_markdown(
    rows: Sequence[Mapping[str, Any]],
    result: Mapping[str, Any],
    *,
    warnings: Sequence[str],
    omitted: int = 0,
) -> str:
    """notes.md へそのまま貼れる GitHub 形式の表。差は万単位に丸める。"""
    columns = _columns(
        rows,
        result,
        delta=format_man,
        interval=lambda low, high: f"{low}〜{high}",
        line_break="<br>",
    )
    lines = [
        "| " + " | ".join(header for header, _, _ in columns) + " |",
        "|" + "|".join("---:" if numeric else "---" for _, numeric, _ in columns) + "|",
    ]
    for cells in zip(*(values for _, _, values in columns), strict=True):
        lines.append("| " + " | ".join(map(markdown_cell, cells)) + " |")
    lines.append("")
    lines.extend(f"- {line}" for line in footer_lines(result, warnings, omitted=omitted))
    return "\n".join(lines)


def print_table(
    rows: Sequence[Mapping[str, Any]],
    result: Mapping[str, Any],
    *,
    warnings: Sequence[str],
    omitted: int = 0,
    console: Console | None = None,
) -> None:
    """端末向けの表。差は整数のまま出す。"""
    # ラベル・注記は利用者の書いた文字列なので、Rich のマークアップとして解釈させない。
    table = Table(
        caption=Text("\n".join(footer_lines(result, warnings, omitted=omitted))),
        caption_justify="left",
    )
    columns = _columns(
        rows,
        result,
        delta=format_signed,
        interval=lambda low, high: f"[{low}, {high}]",
        line_break="\n",
    )
    for header, numeric, _ in columns:
        table.add_column(header, justify="right" if numeric else "left")
    for cells in zip(*(values for _, _, values in columns), strict=True):
        table.add_row(*map(Text, cells))
    print_unclipped(console or Console(), table)
