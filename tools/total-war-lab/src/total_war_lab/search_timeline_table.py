"""行動の流れ（`search_timeline`）を、1スキル1行の文にする。"""

from __future__ import annotations

from collections.abc import Iterator, Mapping, Sequence
from typing import Any

from rich.console import Console
from rich.text import Text

_SIDE = {"OWN": "自", "OPPONENT": "相"}
_STATUS = {"STUN": "気絶", "FREEZE": "凍結", "BLIND": "暗闇"}
_WAIT = {
    "STUNNED": "気絶",
    "FROZEN": "凍結",
    "NO_USABLE_ACTIVE_SKILL": "使えるASが無い",
}
_CONTINUOUS = {"BURN": "炎上", "POISON": "毒", "FIXED": "固定"}
_STOPPED = {
    "ACTOR_DEFEATED": "戦闘不能",
    "OWNER_DEFEATED": "戦闘不能",
    "ACTIVATION_CONDITION_UNMET": "発動条件を満たさなくなった",
    "STUNNED": "気絶",
    "FROZEN": "凍結",
}
_LEGEND = (
    "自 = 自分、相 = 相手。盾 = シールドとサブユニットが受けた分。"
    "PSの割り込みは次の行に出し、スキルの行には割り込みの後の分も合わせる。"
    "残りは、そのスキルで最後に当たったか回復した後のHP"
)


def print_timeline(timeline: Sequence[Mapping[str, Any]], completed: int, console: Console) -> None:
    lines = ["行動の流れ", _LEGEND]
    if not timeline:
        lines.append(f"指定したターンの行動は無い（この試合は{completed}ターンで終わった）")
    for turn in timeline:
        lines.append(f"ターン{turn['turn']}" if turn["turn"] else "戦闘開始時")
        lines.extend(_line(entry) for entry in turn["entries"])
    for line in lines:
        console.print(Text(line), soft_wrap=True)


def _line(entry: Mapping[str, Any]) -> str:
    match entry["kind"]:
        case "DEPLOYED":
            return f"  {_SIDE[entry['side']]}の編成{entry['formationNumber']}が出撃"
        case "FORMATION_DEFEATED":
            return f"  {_SIDE[entry['side']]}の編成{entry['formationNumber']}が全滅"
        case "ORDER":
            name = "の並べ替え" if entry["reordered"] else f"（{entry['cycle']}周目）"
            return f"  行動順{name}: " + " > ".join(map(_waiting, entry["units"]))
        case "WAIT":
            reason = _WAIT.get(entry["reason"], entry["reason"])
            return f"  {_name(entry['unit'])} 待機（{reason}）"
        case "NOT_USED":
            return f"  {_skill(entry)} 使えず（{_STOPPED.get(entry['reason'], entry['reason'])}）"
        case "SKILL":
            return f"  {_skill(entry)}{_outcome(entry)}"
        case "PASSIVE":
            return f"    {_skill(entry)}{_outcome(entry)}"
        case "MEMORY":
            memory = entry["memoryDefinitionId"]
            return f"    {_SIDE[entry['side']]}のメモリー {memory}{_outcome(entry)}"
        case _:
            return f"    {_outside(entry)}{_outcome(entry)}"


def _outside(entry: Mapping[str, Any]) -> str:
    cause = entry["cause"]
    if cause is not None:
        return f"継続ダメージ（{_CONTINUOUS.get(cause, cause)}）"
    return "継続回復" if any(found["healed"] for found in entry["results"]) else "スキルの外"


def _name(unit: Mapping[str, str]) -> str:
    return _SIDE[unit["side"]] + unit["unitDefinitionId"].removeprefix("UNIT_")


def _skill(entry: Mapping[str, Any]) -> str:
    # スキルのIDは、ふつうユニットのIDで始まる。同じ名前を2度書かない。
    unit = entry["unit"]["unitDefinitionId"].removeprefix("UNIT_")
    name = entry["skillDefinitionId"].removeprefix("SKL_").removeprefix(f"{unit}_")
    return f"{_name(entry['unit'])} {name}"


def _waiting(unit: Mapping[str, Any]) -> str:
    kind = "" if unit["actionKind"] in (None, "AS") else f"（{unit['actionKind']}）"
    return f"{_name(unit)} {unit['speed']:.0f}{kind}"


def _outcome(entry: Mapping[str, Any]) -> str:
    parts = list(_parts(entry))
    reason = entry["interrupted"]
    stopped = "" if reason is None else f"【途中で{_STOPPED.get(reason, reason)}】"
    return (" → " + "、".join(parts) if parts else "") + stopped


def _parts(entry: Mapping[str, Any]) -> Iterator[str]:
    for found in entry["results"]:
        told = []
        if found["hits"]:
            told.append(_damage(found))
        elif found["evaded"]:
            told.append("回避")
        if found["healed"]:
            told.append(f"回復{_amount(found['healed'])}")
        if found["hits"] or found["healed"]:
            told.append(f"残り{_amount(found['hpAfter'])}")
        told += ["致死耐え"] if found["survived"] else []
        told += ["撃破"] if found["defeated"] else []
        told += [_STATUS[status] for status in found["statuses"]]
        if found["stunExtended"]:
            told.append("気絶を延長（残り{before}→{after}回）".format(**found["stunExtended"]))
        if told:
            yield " ".join([_name(found["unit"]), *told])
    if entry["missed"]:
        yield "暗闇で不発"


def _damage(found: Mapping[str, Any]) -> str:
    notes = []
    if found["absorbed"]:
        notes.append(f"盾{_amount(found['absorbed'])}")
    if found["hits"] > 1:
        notes.append(f"{found['hits']}発")
    if found["evaded"]:
        notes.append(f"{found['evaded']}回避")
    return _amount(found["damage"]) + (f"（{'・'.join(notes)}）" if notes else "")


def _amount(value: float) -> str:
    return f"{value / 10_000:.1f}万" if value >= 10_000 else f"{value:,.0f}"
