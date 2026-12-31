"""編成を並べる形式（複合戦術演習・総力戦）の、起点・範囲・育成条件の設定とその読み方。

- 起点は `{id, formations}` で、`formations` は編成ライブラリの参照を出撃順に並べる。
- 範囲は全編成に共通の `space` と、編成番号ごとに上書きする `formationSpaces` に分ける。
  固定ユニット・固定メモリーはどの編成のものかが要るので、`formationSpaces` にだけ書ける。
- ギアは固定。同じユニットはどの編成でも同じギアで戦う（再登場は、付け替えのできない手持ちの
  1体）ため、起点の編成に書いたギアはユニットの育成条件へ写す。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any

from pydantic import Field, field_validator, model_validator

from ..inputs.player_data import PlayerData
from ..inputs.resolution import load_player_data_input
from ..inputs.sources import load_formation_entry
from ..models import AcademyLevels, FormationSpec, Gear, InputSource, Spec
from ..search.candidate import (
    MAX_COMBINED_FORMATIONS,
    CombinedCandidate,
    candidate_from_formation,
)
from ..search.gears import gear_key
from ..search.problem import AllyTraining, AppearanceLimits, SearchProblemError, SearchSpace
from ..search.training import training_from_overrides, training_from_player_data
from .settings import (
    CombinedMoves,
    ConfiguredSpace,
    FormationId,
    SearchSettings,
    check_start_label,
    config_path,
    overrides_setting,
)

# 起点の編成にギアを書いたユニット。候補の枠はギアを持たないので、手持ちデータにないギアで
# 戦わせていたことが後から分かるように残す（`search_export` が読む）。
WRITTEN_GEARS_SETTING = "writtenGearUnits"

# 9枠のうち、記録がこれ未満のユニットは「ギアの記録が少ない」と知らせる。
FEW_GEARS = 3


class LibraryReference(Spec):
    """編成ライブラリの参照。編成の中身は直接書けない。"""

    library: FormationId


class CombinedStart(Spec):
    id: str = Field(min_length=1)
    # 出撃順。
    formations: list[LibraryReference] = Field(min_length=1, max_length=MAX_COMBINED_FORMATIONS)

    @field_validator("id")
    @classmethod
    def check_id_is_a_label(cls, value: str) -> str:
        return check_start_label(value, "起点の id")

    def formation_ids(self) -> list[str]:
        return [reference.library for reference in self.formations]


class CombinedSpace(ConfiguredSpace):
    @model_validator(mode="after")
    def check_repeats(self) -> CombinedSpace:
        if self.allow_duplicate_units or self.allow_duplicate_memories:
            raise ValueError(
                "allowDuplicateUnits・allowDuplicateMemories は書けない。1編成内に同じユニット・"
                "メモリーは置けない（R-CEX-01 #3・R-TWR-01 #3・#4）。別の編成への再登場は"
                " appearances で絞る"
            )
        return self


class FormationSpace(CombinedSpace):
    """1つの編成番号だけに掛ける範囲。書いた項目だけが、共通の `space` より優先する。"""

    formation_number: Annotated[int, Field(ge=1, le=MAX_COMBINED_FORMATIONS)] = Field(
        alias="formationNumber"
    )


class CombinedSettings(SearchSettings):
    moves: CombinedMoves = Field(default_factory=CombinedMoves)
    starts: list[CombinedStart] = Field(min_length=1)
    space: CombinedSpace = Field(default_factory=CombinedSpace)
    formation_spaces: list[FormationSpace] = Field(default_factory=list, alias="formationSpaces")
    # 省くと、別の編成への再登場を制限しない。
    appearances: AppearanceLimits | None = None

    @model_validator(mode="after")
    def check_formations(self) -> CombinedSettings:
        numbers = [space.formation_number for space in self.formation_spaces]
        for label, values in (
            ("starts: 起点の id", [start.id for start in self.starts]),
            ("formationSpaces: formationNumber", numbers),
        ):
            repeated = [str(v) for v, count in Counter(values).items() if count > 1]
            if repeated:
                raise ValueError(f"{label} が重複している: {', '.join(repeated)}")
        if self.space.fixed_units or self.space.fixed_memories:
            raise ValueError(
                "space.fixedUnits・fixedMemories は書けない。どの編成のものかが分かるよう"
                " formationSpaces に書く"
            )
        count = self.formation_count
        beyond = [number for number in numbers if number > count]
        if beyond:
            raise ValueError(
                f"formationSpaces: 編成 {', '.join(map(str, beyond))} がどの起点にも無い"
                f"（起点の編成は最大 {count}）"
            )
        spaces = [self.space, *self.formation_spaces]
        if self.moves.replace_units and not any(space.unit_pool for space in spaces):
            raise ValueError(
                "moves.replaceUnits を有効にするには space か formationSpaces の unitPool が要る"
            )
        if self.moves.replace_memories and not any(space.memory_pool for space in spaces):
            raise ValueError(
                "moves.replaceMemories を有効にするには space か formationSpaces の"
                " memoryPool が要る"
            )
        return self

    @property
    def formation_count(self) -> int:
        """候補に許す編成の数。起点のうち最も多いもの。"""
        return max(len(start.formations) for start in self.starts)


@dataclass(frozen=True)
class CombinedPlan:
    """設定から確定した、自分の側の起点・範囲・育成条件。"""

    starts: list[list[FormationSpec]]
    spaces: list[SearchSpace]
    # 全編成のプールの和。
    space: SearchSpace
    training: AllyTraining
    sources: list[InputSource]
    warnings: list[str]
    written_gear_units: list[str]

    def candidates(self) -> list[CombinedCandidate]:
        return [
            CombinedCandidate(formations=tuple(map(candidate_from_formation, formations)))
            for formations in self.starts
        ]


def plan_combined_settings(
    path: Path,
    config: CombinedSettings,
    *,
    applies_to: str,
    academy_levels: AcademyLevels | None = None,
    starts: list[list[FormationSpec]] | None = None,
) -> CombinedPlan:
    """起点・範囲・育成条件を確定する。`applies_to` は、手持ちデータを当てる先の名前。

    `academy_levels` を渡すと、手持ちデータの学園レベルより優先する。`starts` を渡すと、
    `config.starts` の編成として使い、編成ライブラリは読まない。
    """
    base = path.parent
    sources: list[InputSource] = []
    if starts is None:
        starts, sources = load_combined_starts(path, config)
    spaces = formation_spaces(config, starts)
    space = SearchSpace(
        unitPool=list(dict.fromkeys(uid for s in spaces for uid in s.unit_pool)),
        memoryPool=list(dict.fromkeys(mid for s in spaces for mid in s.memory_pool)),
    )
    outside = [uid for uid in config.training_overrides if uid not in space.unit_pool]
    if outside:
        raise SearchProblemError(
            [f"trainingOverrides: {uid} が使用可能プールに無い" for uid in outside]
        )
    data = None
    if config.inputs.player_data is not None:
        loaded = load_player_data_input(config_path(base, config.inputs.player_data))
        data = loaded.data
        training, warnings = training_from_player_data(
            space.unit_pool,
            data,
            academy_levels=academy_levels,
            overrides=config.training_overrides,
        )
        sources.append(loaded.source.model_copy(update={"applies_to": applies_to}))
    else:
        training, warnings = training_from_overrides(
            config.training_overrides, academy_levels=academy_levels
        )
    training, written_gear_units, gear_warnings = with_written_gears(config, starts, training)
    if data is not None:
        gear_warnings.extend(few_gears_warnings(training, data))
    return CombinedPlan(
        starts, spaces, space, training, sources, [*warnings, *gear_warnings], written_gear_units
    )


def saved_starts(config: CombinedSettings) -> dict[str, Any]:
    """探索DBに残す、起点の名前と編成ID・育成の上書き。"""
    return {
        "starts": [{"id": s.id, "formations": s.formation_ids()} for s in config.starts]
    } | overrides_setting(config)


def load_combined_starts(
    path: Path, config: CombinedSettings
) -> tuple[list[list[FormationSpec]], list[InputSource]]:
    library = config_path(path.parent, config.inputs.formations_dir)
    starts, sources = [], []
    for start in config.starts:
        formations = []
        for number, formation_id in enumerate(start.formation_ids(), start=1):
            where = f"起点 {start.id} の編成{number}"
            loaded = load_formation_entry(
                {"library": formation_id}, f"{path}: {where}", formations_dir=library
            )
            assert loaded.source is not None
            formations.append(loaded.formation)
            sources.append(loaded.source.model_copy(update={"applies_to": where}))
        starts.append(formations)
    return starts, sources


def formation_spaces(
    config: CombinedSettings, starts: Sequence[Sequence[FormationSpec]]
) -> list[SearchSpace]:
    """編成番号順の、共通の範囲と編成ごとの範囲を重ねた範囲。

    どちらにもプールを書かなければ、全起点の全編成にあるIDを使う。
    """
    formations = [formation for start in starts for formation in start]
    defaults = {
        "unitPool": list(dict.fromkeys(u.unit_definition_id for f in formations for u in f.units)),
        "memoryPool": list(dict.fromkeys(m for f in formations for m in f.memory_definition_ids)),
    }
    common = config.space.model_dump(by_alias=True, exclude_unset=True)
    own = {
        space.formation_number: space.model_dump(
            by_alias=True, exclude_unset=True, exclude={"formation_number"}
        )
        for space in config.formation_spaces
    }
    return [
        SearchSpace.model_validate(defaults | common | own.get(number, {}))
        for number in range(1, config.formation_count + 1)
    ]


def with_written_gears(
    config: CombinedSettings, starts: Sequence[Sequence[FormationSpec]], training: AllyTraining
) -> tuple[AllyTraining, list[str], list[str]]:
    """起点の編成に書いたギアを、そのユニットの育成条件へ写す。

    候補がユニットを別の編成へ移しても同じギアで戦わせるため、枠ではなくユニットに付ける。
    ギアを書いていない編成のそのユニットも、書いてあるギアを使う。書いたギアどうしが違うときは、
    どちらを使うか決められないので受け付けない。学園レベルがどこにも無ければ、ギアの強化計算に要る
    ので全系統1を補う。戻り値は、育成条件・ギアを書いたユニット・注意。
    """
    written: dict[str, tuple[str, list[Gear]]] = {}
    problems = []
    for start, formations in zip(config.starts, starts, strict=True):
        for number, formation in enumerate(formations, start=1):
            where = f"起点 {start.id} の編成{number}"
            for unit in formation.units:
                if unit.gears is None:
                    continue
                uid = unit.unit_definition_id
                first, gears = written.setdefault(uid, (where, unit.gears))
                if _gear_counts(unit.gears) != _gear_counts(gears):
                    problems.append(
                        f"{where}: {uid} に書いたギアが{first}と違う。ギアは探索全体で固定なので、"
                        "同じユニットに書くギアはどの起点のどの編成でも同じにする"
                    )
    if problems:
        raise SearchProblemError(problems)

    units, warnings = dict(training.units), []
    for uid, (_, gears) in written.items():
        trained = training.for_unit(uid)
        if _gear_counts(gears) != _gear_counts(trained.gears):
            units[uid] = trained.model_copy(update={"gears": gears})
            warnings.append(
                f"{uid} は手持ちデータではなく起点の編成に書いたギアで評価する"
                "（ギアを書いていない編成や、ほかの編成へ入れたときも同じ）"
            )
    levels = training.academy_levels
    if levels is None and any(unit.is_specified for unit in units.values()):
        levels = AcademyLevels()
        warnings.append(
            "手持ちデータが無いため、起点の編成に書いたギアの強化計算は学園レベルを全系統1として行う"
            "（ギアの無いユニットにも強化計算が掛かる）"
        )
    return (
        training.model_copy(update={"units": units, "academy_levels": levels}),
        list(written),
        warnings,
    )


def _gear_counts(gears: Sequence[Gear] | None) -> Counter:
    return Counter(map(gear_key, gears or ()))


def few_gears_warnings(training: AllyTraining, data: PlayerData) -> list[str]:
    """ギアの少ない育成済みユニットを、1行にまとめて知らせる。

    ギアは探索で変えられないので、付け替え前のユニットは本来より低く評価される。手持ちデータに
    無いユニットには別の注意が出るので、ここには含めない。
    """
    few = [
        f"{uid}（{len(unit.gears)}個）"
        for uid, unit in training.units.items()
        if uid in data.units and len(unit.gears) < FEW_GEARS
    ]
    return [f"ギアの記録が少ないユニットは低く評価される: {'・'.join(few)}"] if few else []
