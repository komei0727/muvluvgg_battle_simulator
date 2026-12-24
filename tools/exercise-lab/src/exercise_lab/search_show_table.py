"""`search show` の表の出力。値は `search_show.show_candidates` の結果をそのまま写す。"""

from __future__ import annotations

from typing import Any

from rich.console import Console
from rich.markup import escape
from rich.table import Table

from .search_preview import format_speed
from .table_output import print_unclipped

GEAR_SOURCE_LABELS = {
    "CANDIDATE": "候補の上書き",
    "TRAINING_OVERRIDE": "設定の補い",
    "PLAYER_DATA": "手持ちデータ",
    "DEFAULT": "既定値（記録なし）",
}
CONSTRAINT_STATUS_LABELS = {
    "SATISFIED": "満たす",
    "VIOLATED": "違反",
    "NOT_APPLICABLE": "対象外",
    "NOT_JUDGED": "判定なし",
}
SIDE_LABELS = {"ALLY": "味方", "ENEMY": "敵"}
ROW_LABELS = {"FRONT": "前", "REAR": "後"}


def _position(position: dict[str, Any]) -> str:
    return f"{ROW_LABELS.get(position['row'], position['row'])}{position['column']}"


def _gears(gears: list[dict[str, Any]]) -> str:
    if not gears:
        return "なし"
    return ", ".join(f"{gear['stat']} {gear['tier']} {gear['grade']}" for gear in gears)


def _move_source(move: dict[str, Any]) -> str:
    if move["fromUnitDefinitionId"] is None:
        return "手持ちに無い"
    return move["fromDisplayName"] + ("" if move["fromInFormation"] else "（編成外）")


def _number(value: Any) -> str:
    if value is None:
        return "—"
    if isinstance(value, float) and not value.is_integer():
        return f"{value:,.2f}"
    return f"{value:,.0f}"


def _optional(value: Any) -> str:
    return "既定" if value is None else str(value)


_ENVIRONMENT_SOURCES = {"SEARCH_RECORD": "探索の記録", "CURRENT_SERVER": "今のサーバー"}


def _selected_and_basis(row: dict[str, Any]) -> tuple[str, str]:
    """付与先と、それがどの時点の値か。開始時に発動した指定は実際に選ばれた相手を出す。"""
    if row["shownSelection"] == "openingSelections":
        # 同じ指定が戦闘開始時とターン開始時の両方で発動すれば、発生順に並べる。
        chosen = " → ".join(
            ", ".join(selection["selected"]) or "なし" for selection in row["openingSelections"]
        )
        return chosen, "開始時に発動済み"
    if row["contextDependent"]:
        return "契機しだい（開始時点では解決しない）", "-"
    return ", ".join(row["beforeFirstAction"]["selected"]) or "なし", "最初の行動の直前"


def print_show_tables(result: dict[str, Any], console: Console | None = None) -> None:
    console = console or Console()
    for entry in result["candidates"]:
        source = _ENVIRONMENT_SOURCES[entry["environment"]["source"]]
        trial = f"seed {result['seed']} / 試行 {result['runIndex']} / 環境: {source}"
        console.rule(f"{entry['candidateId']}（{trial}）")

        units = Table(title="ユニット")
        for column in ("位置", "ユニット", "Lv", "ランク", "ギア", "ギアの出どころ"):
            units.add_column(column)
        for column in ("最大HP", "攻撃", "防御", "速度", "会心率"):
            units.add_column(column, justify="right")
        for row in entry["units"]:
            stats = row["combatStats"]
            units.add_row(
                _position(row["position"]),
                row["displayName"],
                _optional(row["level"]),
                _optional(row["rank"]),
                _gears(row["gears"]),
                GEAR_SOURCE_LABELS.get(row["gearSource"], row["gearSource"]),
                _number(row["maximumHp"]),
                _number(stats["attack"]),
                _number(stats["defense"]),
                _number(stats["actionSpeed"]),
                _number(stats["criticalRate"]),
            )
        print_unclipped(console, units)

        if entry["gearMoves"]:
            moves = Table(title="ギアの移動（手持ちデータの記録から）")
            for column in ("移動元", "ギア", "個数", "移動先"):
                moves.add_column(column, justify="right" if column == "個数" else "left")
            for move in entry["gearMoves"]:
                moves.add_row(
                    _move_source(move),
                    _gears([move["gear"]]),
                    str(move["count"]),
                    # 同じユニットを複数枠に置けるので、配置でも枠を示す。
                    f"{_position(entry['units'][move['toUnitIndex']]['position'])} "
                    f"{move['toDisplayName']}",
                )
            print_unclipped(console, moves)

        order = Table(title="はじめの行動順")
        order.add_column("順", justify="right")
        order.add_column("陣営")
        order.add_column("ユニット")
        order.add_column("速度（エンジン）", justify="right")
        order.add_column("速度（切り捨て）", justify="right")
        for row in entry["actionOrder"]:
            order.add_row(
                str(row["order"]),
                SIDE_LABELS.get(row["side"], str(row["side"])),
                row["displayName"],
                # 小数点以下を丸めると、切り捨て前の差（1099.9 と 1099.1 など）が見えなくなる。
                # 有効数字10桁は浮動小数の誤差（…0000000002）だけを落とす。
                format_speed(row["actionSpeed"]),
                str(row["flooredSpeed"]),
            )
        print_unclipped(console, order)

        if entry["targetResolutions"]:
            targets = Table(title="能力値で対象を選ぶ指定の付与先")
            for column in ("持ち主", "スキル", "指定", "種類", "選ばれたユニット", "時点"):
                targets.add_column(column)
            for row in entry["targetResolutions"]:
                skill = row.get("skillDefinitionId") or (
                    f"{row['memoryDefinitionId']}#{row['triggeredEffectIndex']}"
                )
                kind = row.get("skillType") or "メモリー"
                selected, basis = _selected_and_basis(row)
                targets.add_row(
                    f"{SIDE_LABELS.get(row['side'], row['side'])} {row['owner']}",
                    f"{skill}（{kind}）",
                    row["targetBindingId"],
                    ", ".join(row["orderKeys"]),
                    selected,
                    basis,
                )
            print_unclipped(console, targets)

        if entry["constraints"]:
            constraints = Table(title="制約")
            for column in ("制約", "結果", "条件", "実際", "余裕", "理由"):
                constraints.add_column(column, justify="right" if column == "余裕" else "left")
            for row in entry["constraints"]:
                constraints.add_row(
                    row["id"] + ("" if row["required"] else "（任意）"),
                    CONSTRAINT_STATUS_LABELS[row["status"]],
                    # 並びの `[…]` を rich の書式指定と読ませない。
                    escape(row["expected"].replace(" か [", "\nか [")),
                    (row["actual"] or "-").replace(" → ", "\n→ "),
                    "-" if row["margin"] is None else f"{row['margin']:.10g}",
                    escape(row["message"] or "-"),
                )
            print_unclipped(console, constraints)

        for note in entry["notes"]:
            console.print(f"[yellow]注意[/]: {note['message']}")
