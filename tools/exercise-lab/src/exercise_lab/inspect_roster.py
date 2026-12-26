"""詳細再生に出るユニットの呼び名。

戦術演習ではユニット定義IDのまま呼ぶ。複合戦術演習では同じユニットが複数の編成に入れるので、
味方に出撃順の番号を、2回目以降の登場には回数も付ける（`UNIT_A@1`・`UNIT_A@3#2`）。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

# メモリー起点のスコアをまとめるユニット別の行。
MEMORY_KEY = "MEMORY"
# スキル使用に結びつかない継続ダメージ（毒など）のスキル別の行。後ろに付与者の呼び名が付く。
CONTINUOUS_DAMAGE_PREFIX = "CONTINUOUS_DAMAGE:"


class BattleRoster:
    """1試行に出たユニットと、戦闘中IDから呼び名への対応。"""

    def __init__(self, response: Mapping[str, Any]) -> None:
        self.combined = "stages" in response["result"]
        self._units: list[Mapping[str, Any]] = (
            response["unitRoster"] if self.combined else response["initialState"]["units"]
        )
        self._by_id = {unit["battleUnitId"]: unit for unit in self._units}

    def name(self, battle_unit: str | None) -> str | None:
        unit = None if battle_unit is None else self._by_id.get(battle_unit)
        if unit is None:
            return battle_unit
        return unit["unitDefinitionId"] + self.suffix(battle_unit)

    def suffix(self, battle_unit: str | None) -> str:
        """どの編成の何回目の登場か。戦術演習と敵では空。"""
        unit = None if battle_unit is None else self._by_id.get(battle_unit)
        if not self.combined or unit is None or unit["side"] != "ALLY":
            return ""
        appearance = unit["appearanceNumber"]
        return formation_suffix(unit["formationNumber"]) + (
            f"#{appearance}" if appearance > 1 else ""
        )

    def side(self, battle_unit: str) -> str:
        side = self._by_id.get(battle_unit, {}).get("side")
        if side is not None:
            return side
        return "ENEMY" if battle_unit.startswith("enemy:") else "ALLY"

    def in_battle(self, battle_unit: str, formation: int) -> bool:
        """味方のユニットが、出撃中の編成にいるか。"""
        if not self.combined:
            return battle_unit.startswith("ally:")
        unit = self._by_id.get(battle_unit, {})
        return unit.get("side") == "ALLY" and unit["formationNumber"] == formation

    def matching(self, wanted: set[str]) -> set[str]:
        """絞り込みの指定に、当たる呼び名を足す。

        定義IDだけならすべての登場に、編成番号まで（`UNIT_A@3`）なら何回目の登場でも、その編成の
        1体に当たる（1編成に同じユニットは入れない）。当たるユニットがいなくても指定は残す
        （空は「絞り込まない」の意味になる）。
        """
        found = set()
        for battle_unit, unit in self._by_id.items():
            name = unit["unitDefinitionId"] + self.suffix(battle_unit)
            if not wanted.isdisjoint({unit["unitDefinitionId"], name.partition("#")[0]}):
                found.add(name)
        return wanted | found

    def rows(self) -> list[dict[str, Any]]:
        fields = ("unitDefinitionId", "side", "formationNumber", "appearanceNumber")
        return [
            {"unitId": self.name(unit["battleUnitId"])} | {field: unit[field] for field in fields}
            for unit in self._units
        ]


def formation_suffix(formation: int) -> str:
    return f"@{formation}"


def _split(key: str) -> tuple[str, str]:
    plain, _, place = key.partition("@")
    if not place:
        return plain, ""
    formation, _, appearance = place.partition("#")
    return plain, f"編成{formation}" + (f"・{appearance}回目" if appearance else "")


def display_name(key: str) -> str:
    """表に出す呼び名。"""
    if key.startswith(CONTINUOUS_DAMAGE_PREFIX):
        parts = _split(key.removeprefix(CONTINUOUS_DAMAGE_PREFIX))
        return f"継続ダメージ（{'・'.join(filter(None, parts))}）"
    plain, place = _split(key)
    if plain == MEMORY_KEY:
        plain = "メモリー"
    return f"{plain}（{place}）" if place else plain
