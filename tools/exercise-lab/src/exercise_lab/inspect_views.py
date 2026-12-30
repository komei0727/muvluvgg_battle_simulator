"""inspect --view の表示。詳細再生の要約（`inspect_trials`）から表を組み立てる。

- `opening-order`: 試行ごとに、1ターン目の最初の行動キュー（はじめの行動順）。複合戦術演習では、
  編成ごとに出撃して最初の行動キュー。
- `damage-by-unit`: ユニットごとのスコアと割合。メモリー起点はメモリーの行にまとめる。
- `damage-by-skill`: スキル（メモリー）ごとのスコアと割合。
- `effects`・`critical`・`skill-uses`: 効果の付与・会心・スキルの使用の回数
  （`inspect_count_views`）。

値はすべて詳細再生のトレースから集計する。スコアは、内訳の合計が試行のスコア（編成で絞ったときは、その編成の
スコア）と一致することを確かめる。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Literal

from rich.console import Console
from rich.table import Table
from rich.text import Text

from mlgg_lab_common.cli.table_output import print_unclipped
from mlgg_lab_common.models import ConfigError

from .inspect_count_views import (
    COUNT_VIEWS,
    CountView,
    build_counts,
    count_footnotes,
    count_table,
    count_title,
)
from .inspect_roster import display_name
from .search_preview import floored_speed, format_speed

View = Literal["opening-order", "damage-by-unit", "damage-by-skill"] | CountView
_FIELDS = {"damage-by-unit": "scoreByUnit", "damage-by-skill": "scoreBySkill"}
_SIDES = {"ALLY": "味方", "ENEMY": "敵"}
_MINUS = "−"


def build_view(result: Mapping[str, Any], view: View) -> dict[str, Any]:
    """`inspect_trials(..., include_views=True)` の結果から、表示1つ分の値を作る（JSON と同じ）。"""
    trials = result["trials"]
    has_baseline = bool(trials) and "baseline" in trials[0]
    base = {
        "view": view,
        "seed": result["seed"],
        "phase": result["phase"],
        "notes": list(result.get("notes", [])),
    }
    formation = result.get("formationNumber")
    if formation is not None:
        base["formationNumber"] = formation
    if view == "opening-order":
        return base | {"trials": [table for item in trials for table in _openings(item)]}
    if view in COUNT_VIEWS:
        return base | {"hasBaseline": has_baseline} | build_counts(trials, view, has_baseline)
    return base | _damage(trials, _FIELDS[view], has_baseline, formation)


def _openings(item: Mapping[str, Any]) -> list[dict[str, Any]]:
    """試行1件の行動順。複合戦術演習では編成ごとに分け、同じ番号の編成どうしで並べる。"""
    orders = [item[side]["openingOrder"] for side in ("candidate", "baseline") if side in item]
    run_index = {"runIndex": item["candidate"]["trial"]["runIndex"]}
    numbers = {entry.get("formationNumber") for order in orders for entry in order} - {None}
    if not numbers:
        return [run_index | _opening(*orders)]
    return [
        run_index
        | {"formationNumber": number}
        | _opening(
            *([entry for entry in order if entry["formationNumber"] == number] for order in orders)
        )
        for number in sorted(numbers)
    ]


def _opening(
    candidate: Sequence[Mapping[str, Any]],
    baseline_order: Sequence[Mapping[str, Any]] | None = None,
) -> dict[str, Any]:
    def row(entry: Mapping[str, Any]) -> dict[str, Any]:
        return {
            "order": entry["order"],
            "side": entry["side"],
            "unitId": entry["unitId"],
            "actionSpeed": entry["actionSpeed"],
            "flooredSpeed": floored_speed(entry["actionSpeed"]),
        }

    def empty(order: int) -> dict[str, Any]:
        return {"order": order} | dict.fromkeys(("side", "unitId", "actionSpeed", "flooredSpeed"))

    rows = [row(entry) for entry in candidate]
    if baseline_order is not None:
        baseline = [row(entry) for entry in baseline_order]
        # 編成の人数が違うと行動キューの長さも違う。長い方に合わせ、片側に無い順位は空にする。
        rows += [empty(index + 1) for index in range(len(rows), len(baseline))]
        for index, entry in enumerate(rows):
            other = baseline[index] if index < len(baseline) else None
            entry["baseline"] = (
                None
                if other is None
                else {key: other[key] for key in ("unitId", "side", "flooredSpeed")}
            )
    return {"rows": rows}


def _checked(replay: Mapping[str, Any], field: str, formation: int | None) -> dict[str, float]:
    values = dict(replay[field])
    result = replay["result"]
    total = result["totalScore"] if formation is None else result["stages"][formation - 1]["score"]
    if sum(values.values()) != total:
        raise ConfigError(
            f"試行 {replay['trial']['runIndex']} の内訳の合計 {sum(values.values())} が"
            f"{'試行' if formation is None else f'編成{formation}'}のスコア {total} と一致しない"
        )
    return values


def _share(value: float, total: float) -> float | None:
    # 編成ごとのスコアは負にもなる。そのときの割合は意味を持たない。
    return value / total if total > 0 else None


def _damage(
    trials: Sequence[Mapping[str, Any]], field: str, has_baseline: bool, formation: int | None
) -> dict[str, Any]:
    run_indices = [item["candidate"]["trial"]["runIndex"] for item in trials]
    candidate = [_checked(item["candidate"], field, formation) for item in trials]
    baseline = (
        [_checked(item["baseline"], field, formation) for item in trials] if has_baseline else []
    )
    keys = dict.fromkeys(key for values in [*candidate, *baseline] for key in values)

    def mean(series: Sequence[Mapping[str, float]], key: str | None = None) -> float:
        totals = [sum(values.values()) if key is None else values.get(key, 0) for values in series]
        return sum(totals) / len(totals)

    total = mean(candidate)
    baseline_total = mean(baseline) if has_baseline else None
    rows = []
    for key in keys:
        row: dict[str, Any] = {
            "key": key,
            "label": display_name(key),
            "values": {
                str(i): values.get(key, 0) for i, values in zip(run_indices, candidate, strict=True)
            },
            "mean": mean(candidate, key),
            "share": _share(mean(candidate, key), total),
        }
        if has_baseline:
            assert baseline_total is not None
            row["baseline"] = {
                "mean": mean(baseline, key),
                "share": _share(mean(baseline, key), baseline_total),
            }
            row["delta"] = row["mean"] - row["baseline"]["mean"]
        rows.append(row)
    rows.sort(key=lambda row: -row["mean"])
    summary: dict[str, Any] = {
        "values": {
            str(i): sum(values.values()) for i, values in zip(run_indices, candidate, strict=True)
        },
        "mean": total,
    }
    if has_baseline:
        summary["baseline"] = baseline_total
    return {"runIndices": run_indices, "rows": rows, "total": summary}


# -- 出力 ------------------------------------------------------------------------


def _round(value: float) -> int:
    return int(Decimal(repr(value)).quantize(Decimal(1), rounding=ROUND_HALF_UP))


def _integer(value: float) -> str:
    return f"{_round(value):,}"


def _signed(value: float) -> str:
    rounded = _round(value)
    return f"+{rounded:,}" if rounded >= 0 else f"{_MINUS}{abs(rounded):,}"


def _percent(value: float | None) -> str:
    return "—" if value is None else f"{value * 100:.1f}%"


def _tables(view: Mapping[str, Any]) -> list[tuple[str, list[str], list[list[str]], int]]:
    """（見出し・列名・行・右寄せを始める列）の並び。端末の表と markdown で共有する。"""
    if view["view"] == "opening-order":
        tables = []
        for item in view["trials"]:
            with_baseline = any("baseline" in row for row in item["rows"])
            header = ["順", "陣営", "ユニット", "速度（エンジン）", "速度（切り捨て）"]
            if with_baseline:
                header += ["基準の陣営", "基準のユニット", "基準の速度（切り捨て）"]
            rows = []
            for row in item["rows"]:
                cells = (
                    ["—", "—", "—", "—"]
                    if row["unitId"] is None
                    else [
                        _SIDES.get(row["side"], row["side"]),
                        display_name(row["unitId"]),
                        format_speed(row["actionSpeed"]),
                        str(row["flooredSpeed"]),
                    ]
                )
                cells.insert(0, str(row["order"]))
                if with_baseline:
                    other = row.get("baseline")
                    cells += (
                        ["—", "—", "—"]
                        if other is None
                        else [
                            _SIDES.get(other["side"], other["side"]),
                            display_name(other["unitId"]),
                            str(other["flooredSpeed"]),
                        ]
                    )
                rows.append(cells)
            number = item.get("formationNumber")
            place = "" if number is None else f"・編成{number}"
            tables.append((f"試行 {item['runIndex']}{place} のはじめの行動順", header, rows, 3))
        return tables

    if view["view"] in COUNT_VIEWS:
        return [(_scoped_title(count_title(view), view), *count_table(view))]

    runs = view["runIndices"]
    multiple = len(runs) > 1
    with_baseline = "baseline" in view["total"]
    header = ["項目"]
    header += [f"試行{i}" for i in runs] + ["平均"] if multiple else ["スコア"]
    header.append("割合")
    if with_baseline:
        header += ["基準", "基準の割合", "差"]

    def cells(label: str, values: Mapping[str, float], mean: float, share: float | None) -> list:
        line = [label]
        if multiple:
            line += [_integer(values[str(i)]) for i in runs]
        line += [_integer(mean), _percent(share)]
        return line

    rows = []
    for row in view["rows"]:
        line = cells(row["label"], row["values"], row["mean"], row["share"])
        if with_baseline:
            line += [
                _integer(row["baseline"]["mean"]),
                _percent(row["baseline"]["share"]),
                _signed(row["delta"]),
            ]
        rows.append(line)
    total = view["total"]
    line = cells("合計", total["values"], total["mean"], _share(total["mean"], total["mean"]))
    if with_baseline:
        line += [
            _integer(total["baseline"]),
            _percent(_share(total["baseline"], total["baseline"])),
            _signed(total["mean"] - total["baseline"]),
        ]
    rows.append(line)
    title = "ユニット別のスコア" if view["view"] == "damage-by-unit" else "スキル別のスコア"
    return [(_scoped_title(title, view), header, rows, 1)]


def _scoped_title(title: str, view: Mapping[str, Any]) -> str:
    runs_label = "・".join(str(i) for i in view["runIndices"])
    scope = [view["phase"], f"seed {view['seed']}", f"試行 {runs_label}"]
    if "formationNumber" in view:
        scope.append(f"編成{view['formationNumber']}")
    return f"{title}（{' / '.join(scope)}）"


def _footer(view: Mapping[str, Any]) -> list[str]:
    """表の下に出す、読み方と注意。"""
    lines = count_footnotes(view) if view["view"] in COUNT_VIEWS else []
    return [*lines, *(f"注意: {note['message']}" for note in view.get("notes", []))]


def print_view(view: Mapping[str, Any], *, console: Console | None = None) -> None:
    """端末向けの表。端末でない出力先でも値を切らない。"""
    console = console or Console()
    for title, header, rows, right_from in _tables(view):
        # 見出しは表の幅で折り返さないよう、表の外に1行で出す。
        console.print(Text(title), soft_wrap=True)
        table = Table()
        for index, name in enumerate(header):
            table.add_column(name, justify="right" if index >= right_from else "left")
        for row in rows:
            # ユニット・スキルのIDは Rich のマークアップとして解釈させない。
            table.add_row(*(Text(cell) for cell in row))
        print_unclipped(console, table)
    for line in _footer(view):
        console.print(Text(line), soft_wrap=True)


def render_markdown(view: Mapping[str, Any]) -> str:
    """notes.md へそのまま貼れる GitHub 形式の表。"""
    blocks = []
    for title, header, rows, right_from in _tables(view):
        align = ["---:" if index >= right_from else "---" for index in range(len(header))]
        lines = [
            "| " + " | ".join(header) + " |",
            "|" + "|".join(align) + "|",
            *("| " + " | ".join(cell.replace("|", "\\|") for cell in row) + " |" for row in rows),
        ]
        blocks.append("\n".join([*lines, "", f"- {title}"]))
    notes = [f"- {line}" for line in _footer(view)]
    if notes:
        blocks.append("\n".join(notes))
    return "\n\n".join(blocks)
