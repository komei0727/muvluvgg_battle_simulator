"""inspect --view のうち、回数を数える表（`effects`・`critical`・`skill-uses`）。

回数は再生の要約が全イベントから数えたもので、`--event-limit` の影響を受けない。
試行が複数なら1戦あたりの平均にする。会心率と効果量の平均は、試行ごとの割合を平均せず、全試行の合計から求める。
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from typing import Any, Literal

from .inspect_roster import display_name

CountView = Literal["effects", "critical", "skill-uses"]
COUNT_VIEWS: tuple[CountView, ...] = ("effects", "critical", "skill-uses")
# 表に出す付与の行数。1戦で数百行になるので、残りは件数だけを書く（JSON は省かない）。
EFFECT_ROWS = 50

_TITLES = {
    "effects": "効果の付与",
    "critical": "ユニット別の会心",
    "skill-uses": "スキルの使用回数",
}
_SKILL_TYPES = {"EX": 0, "AS": 1, "PS": 2}
_MINUS = "−"

Values = dict[str, float | None]


def build_counts(
    trials: Sequence[Mapping[str, Any]], view: CountView, has_baseline: bool
) -> dict[str, Any]:
    """表の値。片側にしか無い行は、もう片側を0回にする（率と効果量は値なし）。"""
    read, keys, count_field, finish = _READERS[view]
    candidate = _totals([item["candidate"] for item in trials], read, keys)
    baseline = _totals([item["baseline"] for item in trials], read, keys) if has_baseline else {}
    rows = []
    for key in dict.fromkeys([*candidate, *baseline]):
        values = finish(candidate.get(key, (0, 0)), len(trials))
        row: dict[str, Any] = dict(zip(keys, key, strict=True)) | values
        if has_baseline:
            other = finish(baseline.get(key, (0, 0)), len(trials))
            row["baseline"] = other
            row["delta"] = {name: _difference(values[name], other[name]) for name in values}
        rows.append(row)
    if view == "skill-uses":
        # ユニットは出た順のまま、その中を EX・AS・PS の順に並べる。
        units = {unit: i for i, unit in enumerate(dict.fromkeys(row["unitId"] for row in rows))}
        rows.sort(
            key=lambda row: (
                units[row["unitId"]],
                _SKILL_TYPES.get(row["skillType"], len(_SKILL_TYPES)),
                row["skillId"],
            )
        )
    else:
        rows.sort(
            key=lambda row: (
                # 付与は行が多く途中で切るので、起点と比べるときは差の大きい行を先に出す。
                -abs(row["delta"]["count"]) if view == "effects" and has_baseline else 0,
                -row[count_field],
                *(row[name] or "" for name in keys),
            )
        )
    return {"runIndices": [item["candidate"]["trial"]["runIndex"] for item in trials], "rows": rows}


def _totals(
    replays: Sequence[Mapping[str, Any]],
    read: Callable[[Mapping[str, Any]], list[tuple[Mapping[str, Any], float, float]]],
    keys: Sequence[str],
) -> dict[tuple, tuple[float, float]]:
    """行のキーごとの、全試行の（回数, もう1つの合計）。"""
    totals: dict[tuple, tuple[float, float]] = {}
    for replay in replays:
        for row, count, extra in read(replay):
            key = tuple(row[name] for name in keys)
            before = totals.get(key, (0, 0))
            totals[key] = (before[0] + count, before[1] + extra)
    return totals


def _difference(value: float | None, other: float | None) -> float | None:
    return None if value is None or other is None else value - other


def _effect_values(total: tuple[float, float], runs: int) -> Values:
    count, magnitude = total
    return {"count": count / runs, "magnitude": magnitude / count if count else None}


def _critical_values(total: tuple[float, float], runs: int) -> Values:
    checks, hits = total
    return {
        "checks": checks / runs,
        "hits": hits / runs,
        "rate": hits / checks if checks else None,
    }


def _use_values(total: tuple[float, float], runs: int) -> Values:
    return {"count": total[0] / runs}


# 見方ごとの、要約からの読み方・行のキー・並べる回数・表の値への直し方。
_READERS: dict[str, tuple[Callable, tuple[str, ...], str, Callable]] = {
    "effects": (
        lambda replay: [(r, r["count"], r["magnitudeTotal"]) for r in replay["effectGrants"]],
        ("source", "effectId", "target"),
        "count",
        _effect_values,
    ),
    "critical": (
        lambda replay: [
            ({"unitId": unit}, row["checks"], row["hits"])
            for unit, row in replay["critical"].items()
        ],
        ("unitId",),
        "checks",
        _critical_values,
    ),
    "skill-uses": (
        lambda replay: [(r, r["count"], 0) for r in replay["skillUses"]],
        ("unitId", "skillType", "skillId"),
        "count",
        _use_values,
    ),
}


# -- 出力 ------------------------------------------------------------------------


def _number(value: float | None, digits: int = 2) -> str:
    if value is None:
        return "—"
    text = f"{abs(value):,.{digits}f}".rstrip("0").rstrip(".")
    return f"{_MINUS}{text}" if value < 0 and text != "0" else text


def _signed(value: float | None, digits: int = 2) -> str:
    text = _number(value, digits)
    return text if value is None or text.startswith(_MINUS) else f"+{text}"


def _rate(value: float | None) -> str:
    return "—" if value is None else f"{value * 100:.1f}%"


def _rate_difference(value: float | None) -> str:
    if value is None:
        return "—"
    points = f"{abs(value) * 100:.1f}pt"
    return f"{_MINUS if value < 0 else '+'}{points}"


def _name(key: str | None) -> str:
    return "不明" if key is None else display_name(key)


def _magnitude(value: float | None) -> str:
    # 割合（0.15）と固定値（シールド量など）が混ざるので、小数は4桁まで残す。
    return _number(value, 4)


def count_table(view: Mapping[str, Any]) -> tuple[list[str], list[list[str]], int]:
    """（列名・行・右寄せを始める列）。"""
    rows = view["rows"]
    compared = view["hasBaseline"]
    per_battle = "（1戦平均）" if len(view["runIndices"]) > 1 else ""
    if view["view"] == "effects":
        header = ["付与元", "効果", "付与先", f"付与回数{per_battle}", "効果量の平均"]
        header += ["基準の付与回数", "基準の効果量", "回数の差", "効果量の差"] if compared else []
        lines = []
        for row in rows[:EFFECT_ROWS]:
            line = [_name(row["source"]), row["effectId"], _name(row["target"])]
            line += [_number(row["count"]), _magnitude(row["magnitude"])]
            if compared:
                base, delta = row["baseline"], row["delta"]
                line += [_number(base["count"]), _magnitude(base["magnitude"])]
                line += [_signed(delta["count"]), _signed(delta["magnitude"], 4)]
            lines.append(line)
        return header, lines, 3
    if view["view"] == "critical":
        header = ["ユニット", f"判定回数{per_battle}", f"会心{per_battle}", "会心率"]
        if compared:
            header += ["基準の判定回数", "基準の会心", "基準の会心率"]
            header += ["判定回数の差", "会心の差", "会心率の差"]
        lines = []
        for row in rows:
            line = [_name(row["unitId"])]
            for values in [row, row["baseline"]] if compared else [row]:
                line += [_number(values["checks"]), _number(values["hits"]), _rate(values["rate"])]
            if compared:
                delta = row["delta"]
                line += [_signed(delta["checks"]), _signed(delta["hits"])]
                line.append(_rate_difference(delta["rate"]))
            lines.append(line)
        return header, lines, 1
    header = ["ユニット", "種別", "スキル", f"使用回数{per_battle}"]
    header += ["基準", "差"] if compared else []
    lines = []
    for row in rows:
        line = [_name(row["unitId"]), row["skillType"] or "—", row["skillId"]]
        line.append(_number(row["count"]))
        if compared:
            line += [_number(row["baseline"]["count"]), _signed(row["delta"]["count"])]
        lines.append(line)
    return header, lines, 3


def count_title(view: Mapping[str, Any]) -> str:
    return _TITLES[view["view"]]


def count_footnotes(view: Mapping[str, Any]) -> list[str]:
    """表の読み方と、省いた件数。"""
    if view["view"] == "critical":
        return ["判定回数には、必ず会心になる攻撃と、会心にならない攻撃も入る"]
    if view["view"] == "skill-uses":
        return ["一度も使わなかったスキルは行に出ない"]
    notes = ["付与した回数（かけ直しも1回）で、効いている時間は数えない"]
    if omitted := view["rows"][EFFECT_ROWS:]:
        compared = view["hasBaseline"]
        counts = f"付与 {_number(sum(row['count'] for row in omitted))}回"
        if compared:
            counts += f"、基準 {_number(sum(row['baseline']['count'] for row in omitted))}回"
        order = "回数の差が大きい順" if compared else "回数の多い順"
        notes.append(
            f"{order}に{EFFECT_ROWS}行を出し、残りの{len(omitted):,}行（{counts}）を省いた。"
            "--unit・--effect で絞るか、--format json で全部を見る"
        )
    return notes
