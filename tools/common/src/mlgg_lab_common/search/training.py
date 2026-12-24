"""探索問題の育成条件（`AllyTraining`）とギアの在庫台帳を、手持ちデータと設定の上書きから作る。

使用可能プールの全ユニットについて、手持ちデータ（`mlgg:player-data`）を1体ずつ解決して
写し取る。解決の規則（レベルリンク・ランク・ギア枠の空き・モジュール補正の単位変換）は
評価入力と同じ `inputs.player_data.apply_player_data` を使い、ここで書き直さない。
設定の上書き（`TrainingOverride`）は「編成へ明示した値」として同じ解決に渡すので、書いた
項目だけが手持ちデータより優先し、書かなかった項目は手持ちデータ（無ければAPIの既定値）の
ままになる。探索問題へ写した後は手持ちデータ・設定を読み直さない。
"""

from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence

from pydantic import Field, StrictInt, model_validator

from ..inputs.player_data import PlayerData, apply_player_data
from ..models.formation import (
    MAX_GEARS,
    AcademyLevels,
    FormationSpec,
    FormationUnitSpec,
    Gear,
    ModuleOverride,
    Position,
    Spec,
)
from .constraints import MAX_GEARS_PER_STAT
from .gear_ledger import GearKey, gear_key
from .problem import AllyTraining, GearStock, UnitTraining

_ANY_POSITION = Position(column=0, row="FRONT")
_LABELS = {"level": "レベル", "rank": "ランク", "gears": "ギア", "module": "モジュール"}
_SOURCE = "設定（trainingOverrides）"


class TrainingOverride(Spec):
    """1ユニット定義の育成の上書き。書いた項目だけが手持ちデータ・既定値より優先する。

    値域は評価APIの `UnitEnhancementRequest` と同じ（レベル1以上・ランク0〜5・ギア9件まで、
    同じ能力のギアは3件まで）。`StrictInt`: `true` や `"3"` を数値と黙って同一視しない。
    """

    level: StrictInt | None = Field(default=None, ge=1)
    rank: StrictInt | None = Field(default=None, ge=0, le=5)
    gears: list[Gear] | None = Field(default=None, max_length=MAX_GEARS)
    module: ModuleOverride | None = None

    @model_validator(mode="after")
    def check_gears_per_stat(self) -> TrainingOverride:
        # 何も書かない上書きは上書きなしと区別できない。手持ちデータの無い探索では強化計算
        # だけを有効にし、対象外のユニットまで評価が変わるので受け付けない。
        if not self.written():
            raise ValueError("育成の上書きには level・rank・gears・module のうち1項目以上を書く")
        over = [
            f"{stat} {count} 個"
            for stat, count in Counter(gear.stat for gear in self.gears or ()).items()
            if count > MAX_GEARS_PER_STAT
        ]
        if over:
            raise ValueError(f"同じ能力のギアは {MAX_GEARS_PER_STAT} 個まで（{', '.join(over)}）")
        return self

    def written(self) -> list[str]:
        return [label for key, label in _LABELS.items() if getattr(self, key) is not None]


def training_from_player_data(
    unit_ids: Sequence[str],
    data: PlayerData,
    *,
    academy_levels: AcademyLevels | None = None,
    overrides: Mapping[str, TrainingOverride] | None = None,
) -> tuple[AllyTraining, list[str]]:
    """プールのユニットの育成条件と、手持ちに無いユニット等の警告を返す。

    `academy_levels` を渡すと手持ちデータの学園レベルより優先する（編成へ明示したときと同じ）。
    `overrides` の項目は手持ちデータより優先する。手持ちに無いユニットを補ったときは
    「手持ちデータに無い」の警告を「設定で補った」に置き換え、記録のあるユニットを
    上書きしたときは、手持ちと違う育成で評価することを警告に残す。
    """
    overrides = overrides or {}
    units: dict[str, UnitTraining] = {}
    warnings: list[str] = []
    for unit_id in dict.fromkeys(unit_ids):
        override = overrides.get(unit_id)
        explicit = {} if override is None else override.model_dump(exclude_none=True)
        formation = FormationSpec(
            units=[FormationUnitSpec(unitDefinitionId=unit_id, position=_ANY_POSITION, **explicit)],
            academyLevels=academy_levels,
        )
        applied, unit_warnings = apply_player_data(formation, data)
        resolved = applied.units[0]
        training = UnitTraining(
            level=resolved.level, rank=resolved.rank, gears=resolved.gears, module=resolved.module
        )
        units[unit_id] = training
        written = [] if override is None else override.written()
        if not written:
            warnings.extend(unit_warnings)
        elif unit_id not in data.units:
            warnings.append(
                f"{unit_id} は手持ちデータに無いが、{'・'.join(written)}を{_SOURCE}で補った"
                f"（{_describe(training)}として評価する）"
            )
        else:
            warnings.append(
                f"{unit_id} の{'・'.join(written)}を{_SOURCE}で上書きした"
                "（手持ちデータと違う育成で評価する）"
            )
    return (
        AllyTraining(
            academyLevels=data.academy_levels if academy_levels is None else academy_levels,
            units=units,
        ),
        warnings,
    )


def gear_ledger_from_player_data(
    data: PlayerData, *, overrides: Mapping[str, TrainingOverride] | None = None
) -> list[GearStock]:
    """手持ちデータの全ユニット（使用可能プールの外も含む）のギアを、種類ごとに持ち主と数える。

    `overrides` で `gears` を書いたユニットは、記録の代わりに書いたギアを数える（育成条件と
    同じギアになる）。手持ちデータは装備中のギアしか持たないので、未装備のギアは入らない。
    """
    recorded = {
        unit_id: [gear for gear in stored.gears if gear is not None]
        for unit_id, stored in data.units.items()
    }
    recorded |= {
        unit_id: override.gears
        for unit_id, override in (overrides or {}).items()
        if override.gears is not None
    }
    owners: dict[GearKey, Counter[str]] = defaultdict(Counter)
    for unit_id in sorted(recorded):
        for gear in recorded[unit_id]:
            owners[gear_key(gear)][unit_id] += 1
    return [
        GearStock(stat=stat, tier=tier, grade=grade, owners=dict(counts))
        for (stat, tier, grade), counts in sorted(owners.items())
    ]


def training_from_overrides(
    overrides: Mapping[str, TrainingOverride],
) -> tuple[AllyTraining, list[str]]:
    """手持ちデータの無い探索の育成条件。書いた項目だけを持ち、残りはAPIの既定値のまま。

    レベル・ギア等の指定には強化計算が要るため、学園レベルは明示した空の学園レベル
    （全系統1）にする。上書きが無ければ従来どおり強化計算を使わない。
    """
    if not overrides:
        return AllyTraining(), []
    units = {
        unit_id: UnitTraining.model_validate(override.model_dump(by_alias=True))
        for unit_id, override in overrides.items()
    }
    warnings = [
        f"{unit_id} の{'・'.join(override.written())}を{_SOURCE}で補った"
        f"（{_describe(units[unit_id])}として評価する）"
        for unit_id, override in overrides.items()
        if override.written()
    ]
    warnings.append(f"手持ちデータが無いため、{_SOURCE}の強化計算は学園レベルを全系統1として行う")
    return AllyTraining(academyLevels=AcademyLevels(), units=units), warnings


def _describe(training: UnitTraining) -> str:
    level = "レベル200（既定）" if training.level is None else f"レベル{training.level}"
    gears = "ギアなし" if not training.gears else f"ギア{len(training.gears)}個"
    return f"{level}・{gears}"
