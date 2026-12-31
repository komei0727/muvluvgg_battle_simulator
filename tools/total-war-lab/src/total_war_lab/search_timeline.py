"""再生した詳細ログから、行動の流れを読む（`inspect --timeline`）。

1つのスキルが起こしたことは、間にPSが割り込んでも、そのスキルの項目へ集める。効果の付与・解除やゲージの
増減は載せない（どの試合でも数百件あり、流れが読めなくなる）。要るときは詳細ログを読む。
"""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from mlgg_lab_common.models import ConfigError, Side

# 行動を止めるか、攻撃を外させる状態。付いたことが、その後の流れを変える。
_TOLD_STATUSES = ("STUN", "FREEZE", "BLIND")
_ABSORBED = ("typedShieldAbsorbed", "untypedShieldAbsorbed", "subUnitAbsorbed")


@dataclass(frozen=True)
class Turns:
    """載せるターンの範囲。戦闘が始まるときの効果は0ターン目に入る。"""

    first: int = 0
    last: int | None = None

    @classmethod
    def parse(cls, text: str) -> Turns:
        found = re.fullmatch(r"(\d+)(?:-(\d+))?", text, re.ASCII)
        if found is None:
            raise ConfigError(f"--turns は 2 か 1-3 の形で書く: {text!r}")
        first = int(found[1])
        last = first if found[2] is None else int(found[2])
        if last < first:
            raise ConfigError(f"--turns の終わりが始まりより前になっている: {text!r}")
        return cls(first, last)

    def __contains__(self, turn: int) -> bool:
        return self.first <= turn and (self.last is None or turn <= self.last)


def read_timeline(
    response: Mapping[str, Any], own_side: Side, turns: Turns
) -> list[dict[str, Any]]:
    """ターンごとの項目。起きた順に並べる。"""
    return _Reader(response, own_side).read(turns)


class _Reader:
    def __init__(self, response: Mapping[str, Any], own_side: Side) -> None:
        self._events = response["events"]
        self._own_side = own_side
        self._units = {unit["battleUnitId"]: unit for unit in response["unitRoster"]}
        self._turns: dict[int, list[dict[str, Any]]] = {}
        # スキル・PS・メモリーの使用1回ごとの項目。
        self._uses: dict[str, dict[str, Any]] = {}
        # まだ何も起こしていないメモリー。起こしたときに初めて載せる。
        self._memories: dict[str, dict[str, Any]] = {}
        self._fallen: set[str] = set()
        self._handlers: dict[str, Callable[[Mapping[str, Any], Mapping[str, Any]], None]] = {
            "FORMATION_DEPLOYED": self._formation("DEPLOYED"),
            "FORMATION_DEFEATED": self._formation("FORMATION_DEFEATED"),
            "ACTION_QUEUE_CREATED": self._order,
            "ACTION_QUEUE_REORDERED": self._reordered,
            "ACTION_WAITED": self._waited,
            "SKILL_USE_STARTED": self._used("SKILL"),
            "PASSIVE_ACTIVATED": self._used("PASSIVE"),
            "MEMORY_TRIGGERED": self._memory,
            "SKILL_USE_INTERRUPTED": self._interrupted,
            "PASSIVE_INTERRUPTED": self._interrupted,
            "DAMAGE_APPLIED": self._damaged,
            "CONTINUOUS_DAMAGE_APPLIED": self._damaged,
            "EVASION_ACTIVATED": self._evaded,
            "EFFECT_MISSED": self._missed,
            "LETHAL_DAMAGE_SURVIVED": self._survived,
            "UNIT_DEFEATED": self._defeated,
            "HEAL_APPLIED": self._healed,
            "EFFECT_APPLIED": self._applied,
            "STUN_DURATION_CHANGED": self._stun_extended,
        }

    def read(self, turns: Turns) -> list[dict[str, Any]]:
        for event in self._events:
            handler = self._handlers.get(event["type"])
            if handler is not None and event["turnNumber"] in turns:
                handler(event, event["details"])
        return [{"turn": turn, "entries": entries} for turn, entries in self._turns.items()]

    def _add(self, event: Mapping[str, Any], entry: dict[str, Any]) -> dict[str, Any]:
        self._turns.setdefault(event["turnNumber"], []).append(entry)
        return entry

    def _side(self, side: str) -> str:
        return "OWN" if side == self._own_side else "OPPONENT"

    def _unit(self, battle_unit: str) -> dict[str, str]:
        unit = self._units[battle_unit]
        return {"side": self._side(unit["side"]), "unitDefinitionId": unit["unitDefinitionId"]}

    def _formation(self, kind: str) -> Callable[[Mapping[str, Any], Mapping[str, Any]], None]:
        def handle(event: Mapping[str, Any], details: Mapping[str, Any]) -> None:
            number = details["formationNumber"]
            side = self._side(details["side"])
            self._add(event, {"kind": kind, "side": side, "formationNumber": number})

        return handle

    def _order(self, event: Mapping[str, Any], details: Mapping[str, Any]) -> None:
        self._line_up(event, details["reservations"], details["cycleNumber"])

    def _reordered(self, event: Mapping[str, Any], details: Mapping[str, Any]) -> None:
        self._line_up(event, details["after"], None)

    def _line_up(self, event: Mapping[str, Any], waiting: Any, cycle: int | None) -> None:
        units = [
            self._unit(found["battleUnitId"])
            # 並べ替えのイベントには、行動の種類が無い。
            | {"actionKind": found.get("reservedActionKind"), "speed": found["actionSpeed"]}
            for found in waiting
        ]
        self._add(
            event, {"kind": "ORDER", "cycle": cycle, "reordered": cycle is None, "units": units}
        )

    def _waited(self, event: Mapping[str, Any], details: Mapping[str, Any]) -> None:
        unit = self._unit(details["actorUnitId"])
        self._add(event, {"kind": "WAIT", "unit": unit, "reason": details["waitReason"]})

    def _used(self, kind: str) -> Callable[[Mapping[str, Any], Mapping[str, Any]], None]:
        def handle(event: Mapping[str, Any], details: Mapping[str, Any]) -> None:
            entry = {
                "kind": kind,
                "unit": self._unit(event["sourceUnitId"]),
                "skillDefinitionId": details["skillDefinitionId"],
            }
            self._uses[event["skillUseId"]] = self._add(event, entry | _nothing_yet())

        return handle

    def _memory(self, event: Mapping[str, Any], details: Mapping[str, Any]) -> None:
        self._memories[event["skillUseId"]] = {
            "kind": "MEMORY",
            "side": self._side(details["sourceSide"]),
            "memoryDefinitionId": details["memoryDefinitionId"],
        } | _nothing_yet()

    def _entry(self, event: Mapping[str, Any]) -> dict[str, Any]:
        """このイベントを起こしたスキルなどの項目。"""
        use = event.get("skillUseId")
        if use in self._uses:
            return self._uses[use]
        if use in self._memories:
            self._uses[use] = self._add(event, self._memories.pop(use))
            return self._uses[use]
        # スキルの外で起きるのは、前に付いた継続ダメージ・継続回復など。
        cause = event["details"].get("continuousDamageKind")
        return self._add(event, {"kind": "OUTSIDE_SKILL", "cause": cause} | _nothing_yet())

    def _result(self, event: Mapping[str, Any], battle_unit: str) -> dict[str, Any]:
        results = self._entry(event)["results"]
        for found in results:
            if found["battleUnitId"] == battle_unit:
                return found
        found = {
            "battleUnitId": battle_unit,
            "unit": self._unit(battle_unit),
            "hits": 0,
            "damage": 0,
            "absorbed": 0,
            "evaded": 0,
            "healed": 0,
            "hpAfter": None,
            "defeated": False,
            "survived": False,
            "statuses": [],
            "stunExtended": None,
        }
        results.append(found)
        return found

    def _damaged(self, event: Mapping[str, Any], details: Mapping[str, Any]) -> None:
        found = self._result(event, details["targetUnitId"])
        found["hits"] += 1
        found["damage"] += details["hitPointDamage"]
        found["absorbed"] += sum(details[key] for key in _ABSORBED)
        found["hpAfter"] = details["hpAfter"]
        if details["defeated"]:
            found["defeated"] = True
            self._fallen.add(details["targetUnitId"])

    def _defeated(self, event: Mapping[str, Any], details: Mapping[str, Any]) -> None:
        # HPを払う効果などは、ダメージのイベント無しで倒れる。
        if details["unitId"] not in self._fallen:
            self._fallen.add(details["unitId"])
            self._result(event, details["unitId"]).update(defeated=True, hpAfter=0)

    def _evaded(self, event: Mapping[str, Any], details: Mapping[str, Any]) -> None:
        self._result(event, details["targetUnitId"])["evaded"] += 1

    def _survived(self, event: Mapping[str, Any], details: Mapping[str, Any]) -> None:
        self._result(event, details["battleUnitId"])["survived"] = True

    def _healed(self, event: Mapping[str, Any], details: Mapping[str, Any]) -> None:
        # HPが満タンの相手への回復も、イベントは出る。
        if not details["appliedAmount"]:
            return
        found = self._result(event, details["targetUnitId"])
        found["healed"] += details["appliedAmount"]
        found["hpAfter"] = details["hpAfter"]

    def _applied(self, event: Mapping[str, Any], details: Mapping[str, Any]) -> None:
        status = details.get("statusKind")
        if status in _TOLD_STATUSES:
            statuses = self._result(event, details["targetUnitId"])["statuses"]
            if status not in statuses:
                statuses.append(status)

    def _stun_extended(self, event: Mapping[str, Any], details: Mapping[str, Any]) -> None:
        # 気絶中の相手への付け直しは、長くなるときだけ、付与とは別のイベントになる。
        found = self._result(event, details["battleUnitId"])
        before = found["stunExtended"] or {"before": details["remainingBefore"]}
        found["stunExtended"] = before | {"after": details["remainingAfter"]}

    def _missed(self, event: Mapping[str, Any], details: Mapping[str, Any]) -> None:
        self._entry(event)["missed"] += 1

    def _interrupted(self, event: Mapping[str, Any], details: Mapping[str, Any]) -> None:
        if event["skillUseId"] in self._uses:
            self._uses[event["skillUseId"]]["interrupted"] = details["reason"]
            return
        # 使う直前のPSで倒れたときなどは、使い始めのイベントが無い。
        self._add(
            event,
            {
                "kind": "NOT_USED",
                "unit": self._unit(details["actorUnitId"]),
                "skillDefinitionId": details["skillDefinitionId"],
                "reason": details["reason"],
            },
        )


def _nothing_yet() -> dict[str, Any]:
    return {"results": [], "missed": 0, "interrupted": None}
