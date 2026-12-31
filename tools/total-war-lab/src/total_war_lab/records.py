"""総力戦の対戦記録（1試合1ファイルの YAML）。

ゲームで見えた値だけを書く。見えない項目（モジュール・ギア・会心ダメージ・属性ダメージ）を書く場所は
作らず、推定した値と混ざらないようにする。能力値は戦闘開始時のもの（基礎値に編成の補正が掛かった値）。

ほかの参加者の名前と編成が入るので、gitignore 対象の `tools/data/` に置く。
"""

from __future__ import annotations

import datetime
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any

from pydantic import Field, FiniteFloat, StrictInt, ValidationError, model_validator

from mlgg_lab_common.inputs.catalog import PLAYABLE, Catalog, formation_reference_errors
from mlgg_lab_common.inputs.resolution import raise_if_invalid, repeated_entry_errors
from mlgg_lab_common.inputs.yaml_io import load_yaml_mapping
from mlgg_lab_common.models import ConfigError, FormationSpec, FormationUnitSpec, Position, Spec
from mlgg_lab_common.models.formation import MAX_FORMATION_UNITS, MAX_MEMORIES, validate_positions

from .inputs import MAX_FORMATIONS, TOTAL_WAR_POOL_RULE

DRAW = "DRAW"
STAT_LABELS = {
    "maximumHp": "HP",
    "attack": "攻撃力",
    "defense": "防御力",
    "actionSpeed": "行動速度",
    "criticalRate": "会心率",
}

Level = Annotated[StrictInt, Field(ge=1)]
_Stat = Annotated[FiniteFloat, Field(ge=0)]


class ObservedStats(Spec):
    """戦闘開始時の能力値。読めた項目だけを書く。会心率はパーセント。"""

    maximum_hp: _Stat | None = Field(default=None, alias="maximumHp")
    attack: _Stat | None = None
    defense: _Stat | None = None
    action_speed: _Stat | None = Field(default=None, alias="actionSpeed")
    critical_rate: _Stat | None = Field(default=None, alias="criticalRate")

    @model_validator(mode="after")
    def check_not_empty(self) -> ObservedStats:
        if not self.written():
            raise ValueError("能力値が1つも無い。読めなければ stats ごと省く")
        return self

    def written(self) -> dict[str, float]:
        return self.model_dump(by_alias=True, exclude_none=True)


class RecordedUnit(Spec):
    unit_definition_id: str = Field(alias="unitDefinitionId", min_length=1)
    position: Position
    # 陣営のレベルと違うときだけ書く。
    level: Level | None = None
    stats: ObservedStats | None = None


class RecordedFormation(Spec):
    units: list[RecordedUnit] = Field(min_length=1, max_length=MAX_FORMATION_UNITS)
    memory_definition_ids: list[str] = Field(
        default_factory=list, alias="memoryDefinitionIds", max_length=MAX_MEMORIES
    )

    def to_formation(self) -> FormationSpec:
        return FormationSpec(
            units=[
                FormationUnitSpec(unitDefinitionId=u.unit_definition_id, position=u.position)
                for u in self.units
            ],
            memoryDefinitionIds=list(self.memory_definition_ids),
        )


class RecordedSide(Spec):
    # 記録の中で参加者を見分ける名前。
    player: str = Field(min_length=1)
    # 予測したレベル。分からなければ省く。
    level: Level | None = None
    # 出撃順。
    formations: list[RecordedFormation] = Field(min_length=1, max_length=MAX_FORMATIONS)

    def level_of(self, unit: RecordedUnit) -> int | None:
        return self.level if unit.level is None else unit.level

    def specs(self) -> list[FormationSpec]:
        return [formation.to_formation() for formation in self.formations]


class MatchFile(Spec):
    date: datetime.date
    round: StrictInt = Field(ge=1)
    sides: list[RecordedSide] = Field(min_length=2, max_length=2)
    # 勝った参加者。引き分けは DRAW、分からなければ省く。
    winner: str | None = None
    note: str | None = None

    @model_validator(mode="after")
    def check_players(self) -> MatchFile:
        players = self.players()
        if len(set(players)) < len(players):
            raise ValueError(f"sides: 両陣営の player が同じ: {players[0]}")
        if DRAW in players:
            raise ValueError(f"sides: player に {DRAW} は使えない（引き分けを表す）")
        if self.winner is not None and self.winner not in (*players, DRAW):
            raise ValueError(
                f"winner は {' / '.join((*players, DRAW))} のどれかにする: {self.winner}"
            )
        return self

    def players(self) -> list[str]:
        return [side.player for side in self.sides]


class MatchRecord(MatchFile):
    # ファイル名から拡張子を除いたもの。
    id: str

    def side(self, player: str) -> RecordedSide:
        return next(side for side in self.sides if side.player == player)


@dataclass(frozen=True)
class Sighting:
    """ある参加者が、ある試合で1体を最初に出撃させたところ。

    2回目以降の登場は基礎値が下がる（R-TWR-02）ので、能力値の推定には使わない。
    """

    record: MatchRecord
    side: RecordedSide
    formation_number: int
    unit_index: int

    @property
    def formation(self) -> RecordedFormation:
        return self.side.formations[self.formation_number - 1]

    @property
    def unit(self) -> RecordedUnit:
        return self.formation.units[self.unit_index]

    @property
    def level(self) -> int | None:
        return self.side.level_of(self.unit)

    @property
    def observed(self) -> dict[str, float]:
        return {} if self.unit.stats is None else self.unit.stats.written()

    @property
    def where(self) -> str:
        return f"{self.record.id} の編成{self.formation_number}"


def load_record(path: Path) -> MatchRecord:
    try:
        written = MatchFile.model_validate(load_yaml_mapping(path))
    except ValidationError as error:
        raise ConfigError(f"{path}: {error}") from error
    record = MatchRecord(id=path.stem, **{name: getattr(written, name) for name in _MATCH_FIELDS})
    errors = []
    for where, formation in _formations(record):
        validate_positions(formation, f"{path}: {where}")
        errors.extend(
            f"{path}: {error}"
            for error in repeated_entry_errors(
                formation, where, unit_rule="R-TWR-01 #3", memory_rule="R-TWR-01 #4"
            )
        )
    raise_if_invalid(errors)
    return record


_MATCH_FIELDS = tuple(MatchFile.model_fields)


def record_paths(directory: Path) -> list[Path]:
    if not directory.is_dir():
        raise ConfigError(f"対戦記録のディレクトリが無い: {directory}")
    return sorted(directory.glob("*.yaml"))


def load_records(directory: Path) -> list[MatchRecord]:
    """古い順。"""
    return in_order([load_record(path) for path in record_paths(directory)])


def in_order(records: Sequence[MatchRecord]) -> list[MatchRecord]:
    return sorted(records, key=lambda record: (record.date, record.round, record.id))


def records_of(records: Sequence[MatchRecord], player: str) -> list[MatchRecord]:
    return [record for record in records if player in record.players()]


def catalog_errors(record: MatchRecord, catalog: Catalog) -> list[str]:
    return [
        f"{record.id}: {error}"
        for where, formation in _formations(record)
        for error in formation_reference_errors(
            formation, where, catalog, required_category=PLAYABLE, rule=TOTAL_WAR_POOL_RULE
        )
    ]


def _formations(record: MatchRecord) -> list[tuple[str, FormationSpec]]:
    return [
        (f"sides[{index}].formations[{number}]", formation)
        for index, side in enumerate(record.sides)
        for number, formation in enumerate(side.specs())
    ]


def sightings(records: Sequence[MatchRecord], player: str) -> dict[str, list[Sighting]]:
    """ユニットごとの、試合の古い順の登場。1試合につき最初の登場だけを数える。"""
    found: dict[str, list[Sighting]] = {}
    for record in records_of(records, player):
        side = record.side(player)
        counted = set()
        for number, formation in enumerate(side.formations, start=1):
            for index, unit in enumerate(formation.units):
                uid = unit.unit_definition_id
                if uid not in counted:
                    counted.add(uid)
                    found.setdefault(uid, []).append(Sighting(record, side, number, index))
    return found


def measured(sightings_of_unit: Sequence[Sighting]) -> Sighting | None:
    """能力値を書いた、いちばん新しい登場。"""
    return next((s for s in reversed(sightings_of_unit) if s.observed), None)


def player_view(records: Sequence[MatchRecord], player: str) -> dict[str, Any]:
    """ある参加者について記録から分かること。推定した値は含めない。"""
    own = records_of(records, player)
    if not own:
        raise ConfigError(f"{player} の対戦記録が無い")
    units = []
    for uid, found in sightings(own, player).items():
        with_stats = measured(found)
        units.append(
            {
                "unitDefinitionId": uid,
                "records": [sighting.record.id for sighting in found],
                "level": found[-1].level,
                "stats": None if with_stats is None else with_stats.observed,
                "statsFrom": None if with_stats is None else with_stats.record.id,
            }
        )
    memories: dict[str, list[str]] = {}
    for record in own:
        for formation in record.side(player).formations:
            for memory in formation.memory_definition_ids:
                used = memories.setdefault(memory, [])
                if record.id not in used:
                    used.append(record.id)
    return {
        "player": player,
        "records": [record.id for record in own],
        "units": units,
        "memories": [{"memoryDefinitionId": m, "records": used} for m, used in memories.items()],
    }
