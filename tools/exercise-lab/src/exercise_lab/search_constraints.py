"""行動順・付与先の制約の判定。

能力値・行動キュー・対象選択は開始時点プレビューの答えだけを使い、ここで計算し直さない。
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
from typing import Any, NamedTuple

from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.search.constraints import ConstraintResult, ConstraintStatus, identity

from .search_constraint_models import (
    StatConstraints,
    StatOrderConstraint,
    TargetingConstraint,
    required_gap,
)
from .search_preview import floored_speed

Name = Callable[[str], str]
Preview = Mapping[str, Any]

# 浮動小数の誤差だけの差を、差がある・足りないと読まないための許容幅（値に対する比）。
_TOLERANCE = 1e-9
_COMBAT_STATS = {
    "ATTACK": "attack",
    "DEFENSE": "defense",
    "ACTION_SPEED": "actionSpeed",
    "CRITICAL_RATE": "criticalRate",
    "CRITICAL_DAMAGE_BONUS": "criticalDamageBonus",
    "AFFINITY_BONUS": "affinityBonus",
}


class _Ranked(NamedTuple):
    unit_id: str
    value: float


def _number(value: float) -> str:
    return f"{value:.10g}"


def _slack(value: float) -> float:
    return _TOLERANCE * max(1.0, abs(value))


# -- 能力値の順 ----------------------------------------------------------------


def stat_value(stat: str, unit: Mapping[str, Any]) -> float:
    return (
        unit["hp"]["maximum"] if stat == "MAXIMUM_HP" else unit["combatStats"][_COMBAT_STATS[stat]]
    )


def _ranking(stat: str, preview: Preview) -> list[_Ranked]:
    """味方を値の大きい順に並べる。速度は最初の行動キューの順と切り捨て後の値。"""
    allies = {u["battleUnitId"]: u for u in preview["units"] if u["side"] == "ALLY"}
    if stat == "ACTION_SPEED":
        return [
            _Ranked(
                allies[entry["battleUnitId"]]["unitDefinitionId"],
                floored_speed(entry["actionSpeed"]),
            )
            for entry in preview["actionQueue"]
            if entry["battleUnitId"] in allies
        ]
    ranked = [_Ranked(u["unitDefinitionId"], stat_value(stat, u)) for u in allies.values()]
    return sorted(ranked, key=lambda row: -row.value)


def _run(unit_ids: Sequence[str], name: Name) -> str:
    return " → ".join(map(name, unit_ids))


def _stat_order_expected(constraint: StatOrderConstraint, name: Name) -> str:
    if constraint.sequence is not None:
        runs = " か ".join(f"[{_run(run, name)}]" for run in constraint.sequence)
        return f"{constraint.stat} の順に {runs}"
    unit_id, end = (
        (constraint.highest, "大") if constraint.highest is not None else (constraint.lowest, "小")
    )
    assert unit_id is not None
    return f"{name(unit_id)} の {constraint.stat} が最{end}"


def stat_order_result(
    constraint: StatOrderConstraint, preview: Preview, name: Name = identity
) -> ConstraintResult:
    ranking = _ranking(constraint.stat, preview)
    actual = " → ".join(f"{name(row.unit_id)} {_number(row.value)}" for row in ranking)
    if constraint.sequence is not None:
        margin, message = _judge_runs(constraint, ranking, name)
    else:
        margin, message = _judge_end(constraint, ranking, name)
    return ConstraintResult(
        constraint.id,
        "STAT_ORDER",
        "SATISFIED" if message is None else "VIOLATED",
        _stat_order_expected(constraint, name),
        actual,
        message,
        margin,
    )


def _absent(stat: str, unit_ids: Sequence[str], name: Name) -> str:
    where = "最初の行動順" if stat == "ACTION_SPEED" else "編成"
    return f"{'・'.join(map(name, unit_ids))} が{where}にいない"


def run_windows(
    constraint: StatOrderConstraint, run: Sequence[str], ids: Sequence[str]
) -> list[list[int]]:
    """値の大きい順に並べた味方 `ids` の中で、`run` が間を空けずに現れる位置。"""
    count = len(ids)
    if len(run) > count:
        return []
    firsts = range(count if constraint.wraps else count - len(run) + 1)
    windows = [[(first + offset) % count for offset in range(len(run))] for first in firsts]
    return [window for window in windows if [ids[i] for i in window] == list(run)]


def _judge_runs(
    constraint: StatOrderConstraint, ranking: list[_Ranked], name: Name
) -> tuple[float | None, str | None]:
    """並びのどれかが現れるか。余裕（満たすとき）と、満たさない理由を返す。"""
    ids = [row.unit_id for row in ranking]
    reasons = []
    for run in constraint.sequence or []:
        absent = [uid for uid in dict.fromkeys(run) if uid not in ids]
        if absent:
            reasons.append(f"[{_run(run, name)}] は {_absent(constraint.stat, absent, name)}")
            continue
        matched = run_windows(constraint, run, ids)
        if not matched:
            reasons.append(f"[{_run(run, name)}] の並びが無い")
            continue
        for window in matched:
            # 並びの味方と値の近い相手。同じ値なら順が入れ替わり得るので、並びの外の味方でも
            # 並びに割り込む。同じユニットどうしは入れ替わっても並びが変わらない。
            gaps = [
                (abs(ranking[i].value - other.value), ranking[i], other)
                for i in window
                for other in ranking
                if other.unit_id != ranking[i].unit_id
            ]
            if not gaps:
                # 味方が同じユニットだけなら、割り込む相手も入れ替わる相手もいない。
                return None, None
            gap, member, other = min(gaps, key=lambda item: item[0])
            if gap > _slack(member.value):
                return gap, None
            same = "切り捨て後の値" if constraint.stat == "ACTION_SPEED" else "値"
            pair = [uid for uid in ids if uid in (member.unit_id, other.unit_id)]
            reasons.append(
                f"[{_run(run, name)}] は {' と '.join(map(name, dict.fromkeys(pair)))} の"
                f"{same}が同じ {_number(member.value)} で、順が決まらない"
            )
    return None, "。".join(reasons)


def _judge_end(
    constraint: StatOrderConstraint, ranking: list[_Ranked], name: Name
) -> tuple[float | None, str | None]:
    """指定したユニットが最大（最小）か。いちばん近い相手との差と、満たさない理由を返す。"""
    unit_id = constraint.highest if constraint.highest is not None else constraint.lowest
    assert unit_id is not None
    own = [row.value for row in ranking if row.unit_id == unit_id]
    if not own:
        return None, _absent(constraint.stat, [unit_id], name)
    rivals = [
        row
        for row in ranking
        if row.unit_id != unit_id and (constraint.among is None or row.unit_id in constraint.among)
    ]
    if not rivals:
        return None, None
    if constraint.highest is not None:
        rival = max(rivals, key=lambda row: row.value)
        gap = max(own) - rival.value
    else:
        rival = min(rivals, key=lambda row: row.value)
        gap = rival.value - min(own)
    if gap <= _slack(rival.value):
        side = "上" if constraint.highest is not None else "下"
        return gap, (
            f"{name(unit_id)} の {constraint.stat} が {name(rival.unit_id)} "
            f"{_number(rival.value)} を{side}回らない（差 {_number(gap)}）"
        )
    return gap, _short_of_margin(constraint.margin, gap, rival.value, name(rival.unit_id))


def _short_of_margin(margin: float | str, gap: float, rival: float, rival_name: str) -> str | None:
    needed = required_gap(margin, rival)
    if gap >= needed - _slack(needed):
        return None
    return f"{rival_name} との差 {_number(gap)} が余裕 {_number(needed)} に足りない"


# -- 付与先 --------------------------------------------------------------------


def owner_resolutions(constraint: TargetingConstraint, preview: Preview) -> list[dict[str, Any]]:
    """制約の持ち主が持つ、能力値で対象を選ぶ指定（スキル・指定では絞らない）。"""
    return [
        entry
        for entry in preview["targetResolutions"]
        if entry["side"] == constraint.side
        and constraint.owner in (entry.get("unitDefinitionId"), entry.get("memoryDefinitionId"))
    ]


def owner_is_present(
    constraint: TargetingConstraint, preview: Preview, memory_ids: Sequence[str]
) -> bool:
    return any(
        unit["side"] == constraint.side and unit["unitDefinitionId"] == constraint.owner
        for unit in preview["units"]
    ) or (constraint.side == "ALLY" and constraint.owner in memory_ids)


def matching_resolutions(constraint: TargetingConstraint, preview: Preview) -> list[dict[str, Any]]:
    """制約が指す指定。指すものが無い・1つに決まらないときは `ConfigError`。"""
    owned = owner_resolutions(constraint, preview)
    in_skill = [
        entry
        for entry in owned
        if constraint.skill is None or entry.get("skillDefinitionId") == constraint.skill
    ]
    where = constraint.owner if constraint.skill is None else constraint.skill
    if not in_skill:
        known = dict.fromkeys(e["skillDefinitionId"] for e in owned if e.get("skillDefinitionId"))
        raise ConfigError(
            f"制約 {constraint.id}: {where} に能力値で対象を選ぶ指定が無い"
            + (f"（{constraint.owner} で指定のあるスキル: {', '.join(known)}）" if known else "")
        )
    bindings = list(dict.fromkeys(entry["targetBindingId"] for entry in in_skill))
    if constraint.binding is None:
        # 同じ指定IDが別の効果列（チャージ解放など）にあるときも、どれを指すか決まらない。
        places = {
            (entry.get("sequence"), entry.get("triggeredEffectIndex"), entry["targetBindingId"])
            for entry in in_skill
        }
        if len(places) > 1:
            raise ConfigError(
                f"制約 {constraint.id}: {where} の指定が1つに決まらないので binding を書く"
                f"（{', '.join(bindings)}）"
            )
        return in_skill
    matched = [entry for entry in in_skill if entry["targetBindingId"] == constraint.binding]
    if not matched:
        raise ConfigError(
            f"制約 {constraint.id}: {where} に指定 {constraint.binding} が無い"
            f"（あるもの: {', '.join(bindings)}）"
        )
    return matched


def _targeting_expected(constraint: TargetingConstraint, name: Name) -> str:
    source = constraint.owner if constraint.skill is None else constraint.skill
    binding = "" if constraint.binding is None else f" {constraint.binding}"
    return f"{source}{binding} の相手が {'・'.join(map(name, constraint.to))}"


def targeting_result(
    constraint: TargetingConstraint,
    preview: Preview,
    name: Name = identity,
    *,
    memory_ids: Sequence[str] = (),
) -> ConstraintResult:
    def result(
        status: ConstraintStatus,
        actual: str | None = None,
        message: str | None = None,
        margin: float | None = None,
    ) -> ConstraintResult:
        return ConstraintResult(
            constraint.id,
            "TARGETING",
            status,
            _targeting_expected(constraint, name),
            actual,
            message,
            margin,
            constraint.required,
        )

    if not owner_is_present(constraint, preview, memory_ids):
        return result("NOT_APPLICABLE", message=f"{name(constraint.owner)} が編成にいない")
    unit_ids = {unit["battleUnitId"]: unit["unitDefinitionId"] for unit in preview["units"]}
    actual, reasons, margins, undecided = [], [], [], False
    for entry in matching_resolutions(constraint, preview):
        opening = entry.get("openingSelections")
        if not opening and entry["contextDependent"]:
            undecided = True
            continue
        selections = opening or [entry]
        chosen = [
            "・".join(name(unit_ids[uid]) for uid in selection["selectedUnitIds"]) or "なし"
            for selection in selections
        ]
        actual.append(
            f"{' → '.join(chosen)}（{'開始時に発動済み' if opening else '最初の行動の直前'}）"
        )
        for selection, names in zip(selections, chosen, strict=True):
            margin, reason = _judge_selection(constraint, selection, unit_ids, names, name)
            if margin is not None:
                margins.append(margin)
            if reason is not None:
                reasons.append(reason)
    shown = "、".join(actual) or None
    if reasons:
        return result(
            "VIOLATED", shown, "。".join(dict.fromkeys(reasons)), min(margins, default=None)
        )
    if undecided:
        return result("NOT_JUDGED", shown, "発動の契機で対象が決まるため、開始時点では判定できない")
    return result("SATISFIED", shown, margin=min(margins, default=None))


def _judge_selection(
    constraint: TargetingConstraint,
    selection: Mapping[str, Any],
    unit_ids: Mapping[str, str],
    chosen: str,
    name: Name,
) -> tuple[float | None, str | None]:
    """1回の選択を判定し、余裕（求められるとき）と満たさない理由を返す。"""
    accepted = set(constraint.to)
    selected = selection["selectedUnitIds"]
    if not any(unit_ids[uid] in accepted for uid in selected):
        return None, f"{chosen} が選ばれる"
    candidates = selection["candidateUnitIds"]
    # 値の差が選択の余裕になるのは、値だけで並び、上から順に選ばれているとき。
    if (
        "candidateValues" not in selection
        or selection.get("precedingOrderKeys")
        or set(candidates[: len(selected)]) != set(selected)
    ):
        if constraint.margin == 0:
            return None, None
        return None, (
            "候補の並びが能力値だけでは決まらないため、余裕を確かめられない（margin を 0 にする）"
        )
    rows = list(zip(candidates, selection["candidateValues"], strict=True))
    own = next(value for uid, value in rows if unit_ids[uid] in accepted)
    rivals = [(uid, value) for uid, value in rows if unit_ids[uid] not in accepted]
    if len(rivals) < len(selected):
        # `to` の外の候補が枠の数に足りず、値がどう変わっても誰かが選ばれる。
        return None, None
    # 選ばれる枠をすべて `to` の外が占めるのは、この相手に抜かれたとき。
    rival, value = rivals[len(selected) - 1]
    key = selection["candidateValueKey"]
    gap = value - own if key.startswith("LOWEST_") or key == "SLOWEST" else own - value
    return gap, _short_of_margin(constraint.margin, gap, value, name(unit_ids[rival]))


# -- まとめ --------------------------------------------------------------------


def stat_constraint_results(
    constraints: StatConstraints,
    preview: Preview,
    memory_ids: Sequence[str],
    name: Name = identity,
) -> list[ConstraintResult]:
    return [
        *(stat_order_result(item, preview, name) for item in constraints.stat_order),
        *(
            targeting_result(item, preview, name, memory_ids=memory_ids)
            for item in constraints.targeting
        ),
    ]


def unjudged_results(constraints: StatConstraints, reason: str) -> list[ConstraintResult]:
    """プレビューを呼ばないときの、判定していないことを示す結果。"""
    return [
        *(
            ConstraintResult(
                item.id,
                "STAT_ORDER",
                "NOT_JUDGED",
                _stat_order_expected(item, identity),
                message=reason,
            )
            for item in constraints.stat_order
        ),
        *(
            ConstraintResult(
                item.id,
                "TARGETING",
                "NOT_JUDGED",
                _targeting_expected(item, identity),
                message=reason,
                required=item.required,
            )
            for item in constraints.targeting
        ),
    ]


def describe_problem(result: ConstraintResult) -> str:
    """満たさない理由の1文。能力値の順は、実際の並びが無いと直し方が分からないので添える。"""
    order = f"（実際: {result.actual}）" if result.kind == "STAT_ORDER" and result.actual else ""
    return result.problem() + order


def blocking_problems(results: Iterable[ConstraintResult]) -> list[str]:
    return [describe_problem(result) for result in results if result.blocks]
