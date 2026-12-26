"""compare の結果を表（端末の表・GitHub 形式の markdown）にする。

値はすべて `compare_candidates` の集計（JSON と同じもの）から取り、ここで集計し直さない。
基準の行の期待値・1戦平均だけは、基準の全試行での値（`baseline_summary`）を使う。
付与先一致率の列は、集計（`search target-rate`）が1件でもあるときだけ出す。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from rich.console import Console
from rich.table import Table
from rich.text import Text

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


def compare_rows(
    result: Mapping[str, Any],
    baseline_summary: Mapping[str, Any],
    labels: Mapping[str, Sequence[str]],
    *,
    omit_empty: bool = False,
) -> list[dict[str, Any]]:
    """基準を先頭に、残りを候補の best-of 期待値の高い順（無いものは最後）に並べる。

    `omit_empty` なら、この段階で基準と対応する試行が0件の候補を省く。
    """

    def name(cid: str) -> str:
        return candidate_name(cid, labels)

    baseline_id = result["baselineId"]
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


def _header(result: Mapping[str, Any]) -> list[str]:
    best_of = result["bestOf"]
    header = ["案", "試行", f"{best_of}戦ベスト期待値", "差", "95%区間", "1戦平均の差", "判定"]
    return [*header, "付与先一致率"] if "targetRates" in result else header


def _rate_cells(row: Mapping[str, Any], result: Mapping[str, Any], line_break: str) -> list[str]:
    """付与先一致率の欄。集計の無い比較では列ごと無い。"""
    if "targetRates" not in result:
        return []
    return [line_break.join(constraint_lines(result["targetRates"].get(row["candidateId"])))]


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
    lines = [
        "| " + " | ".join(_header(result)) + " |",
        "|---|---:|---:|---:|---:|---:|---|" + ("---|" if "targetRates" in result else ""),
    ]
    for row in rows:
        interval = row["interval"]
        cells = [
            markdown_cell(row["name"]),
            str(row["pairedRuns"]),
            format_integer(row["expectedBest"]),
            format_man(row["delta"]),
            "—" if interval is None else f"{format_man(interval[0])}〜{format_man(interval[1])}",
            format_man(row["meanDelta"]),
            markdown_cell(row["verdict"]),
            *map(markdown_cell, _rate_cells(row, result, "<br>")),
        ]
        lines.append("| " + " | ".join(cells) + " |")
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
    for index, header in enumerate(_header(result)):
        table.add_column(header, justify="right" if 1 <= index <= 5 else "left")
    for row in rows:
        interval = row["interval"]
        table.add_row(
            Text(row["name"]),
            str(row["pairedRuns"]),
            format_integer(row["expectedBest"]),
            format_signed(row["delta"]),
            "—"
            if interval is None
            else f"[{format_signed(interval[0])}, {format_signed(interval[1])}]",
            format_signed(row["meanDelta"]),
            Text(row["verdict"]),
            *map(Text, _rate_cells(row, result, "\n")),
        )
    print_unclipped(console or Console(), table)
