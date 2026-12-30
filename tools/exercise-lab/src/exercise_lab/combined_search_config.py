"""複合戦術演習の探索設定を読み、1〜3編成の並びを起点とする探索問題を確定する。

戦術演習の設定（`search_config`）との違い:

- 起点は `{id, formations}` で、`formations` は編成ライブラリの参照を出撃順に並べる。
- 範囲は全編成に共通の `space` と、編成番号ごとに上書きする `formationSpaces` に分ける。
  固定ユニット・固定メモリーはどの編成のものかが要るので、`formationSpaces` にだけ書ける。
- ギアは固定。同じユニットはどの編成でも同じギアで戦う（R-CEX-01 #3 の再登場は、付け替えの
  できない手持ちの1体）ため、起点の編成に書いたギアはユニットの育成条件へ写す。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from pathlib import Path
from typing import Annotated, Any

from pydantic import Field, field_validator, model_validator

from mlgg_lab_common.inputs.catalog import Catalog
from mlgg_lab_common.inputs.player_data import PlayerData
from mlgg_lab_common.inputs.resolution import load_player_data_input
from mlgg_lab_common.inputs.sources import load_formation_entry
from mlgg_lab_common.inputs.yaml_io import load_yaml_mapping
from mlgg_lab_common.interactive.settings import (
    CombinedMoves,
    ConfiguredSpace,
    FormationId,
    SearchSettings,
    check_start_label,
    config_path,
    overrides_setting,
    validate_config,
)
from mlgg_lab_common.models import FormationSpec, Gear, InputSource, Spec
from mlgg_lab_common.search.candidate import CombinedCandidate, candidate_from_formation
from mlgg_lab_common.search.constraints import problem_problems
from mlgg_lab_common.search.gears import gear_key
from mlgg_lab_common.search.problem import (
    AllyTraining,
    AppearanceLimits,
    MethodBinding,
    SearchProblem,
    SearchProblemError,
    SearchSpace,
)
from mlgg_lab_common.search.training import training_from_overrides, training_from_player_data

from .inputs.combined import (
    MAX_FORMATIONS,
    REPEAT_RULE,
    CombinedExerciseMatch,
    LoadedCombinedExerciseMatch,
    resolve_combined_exercise_input,
)
from .search_config import (
    ExerciseSearchConfig,
    ExerciseSearchPlan,
    SearchObjective,
    load_exercise_search_config,
    plan_exercise_search,
)
from .search_space import COMBINED_SEARCH, combined_fixed_conditions

# 起点の編成にギアを書いたユニット。候補の枠はギアを持たないので、手持ちデータにないギアで
# 戦わせていたことが後から分かるように残す（`search_export` が読む）。
WRITTEN_GEARS_SETTING = "writtenGearUnits"

# 9枠のうち、記録がこれ未満のユニットは「ギアの記録が少ない」と知らせる。
FEW_GEARS = 3

# 設定に書けない項目と、その理由。
_UNSUPPORTED = {
    "enemy": "敵は encounter の固定編成で決まる",
    "gear": "ギアは手持ちデータ（起点の編成に書いてあればそのギア）のまま固定する",
    "constraints": "statOrder・targeting は開始時点のプレビューが複合戦術演習に対応していない。"
    "使ってよいユニット・メモリーと固定指定は space・formationSpaces に、"
    "登場回数の上限は appearances に書く",
}


class LibraryReference(Spec):
    """編成ライブラリの参照。編成の中身は直接書けない。"""

    library: FormationId


class CombinedStart(Spec):
    id: str = Field(min_length=1)
    # 出撃順。
    formations: list[LibraryReference] = Field(min_length=1, max_length=MAX_FORMATIONS)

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
                f"メモリーは置けない（{REPEAT_RULE}）。別の編成への再登場は appearances で絞る"
            )
        return self


class FormationSpace(CombinedSpace):
    """1つの編成番号だけに掛ける範囲。書いた項目だけが、共通の `space` より優先する。"""

    formation_number: Annotated[int, Field(ge=1, le=MAX_FORMATIONS)] = Field(
        alias="formationNumber"
    )


class CombinedSearchConfig(SearchSettings):
    encounter: str = Field(min_length=1)
    moves: CombinedMoves = Field(default_factory=CombinedMoves)
    starts: list[CombinedStart] = Field(min_length=1)
    space: CombinedSpace = Field(default_factory=CombinedSpace)
    formation_spaces: list[FormationSpace] = Field(default_factory=list, alias="formationSpaces")
    # 省くと、別の編成への再登場を制限しない。
    appearances: AppearanceLimits | None = None
    objective: SearchObjective = Field(
        default_factory=lambda: SearchObjective(metric="EXPECTED_DAILY_BEST")
    )

    @model_validator(mode="before")
    @classmethod
    def check_unsupported(cls, value: Any) -> Any:
        found = [key for key in _UNSUPPORTED if isinstance(value, dict) and key in value]
        if found:
            raise ValueError(
                "複合戦術演習の探索では書けない: "
                + " / ".join(f"{key}（{_UNSUPPORTED[key]}）" for key in found)
            )
        return value

    @model_validator(mode="after")
    def check_formations(self) -> CombinedSearchConfig:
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


def load_search_config(path: Path) -> ExerciseSearchConfig | CombinedSearchConfig:
    """設定を読む。`encounter`（固定編成）を書いた設定が複合戦術演習である。"""
    raw = load_yaml_mapping(path)
    if "encounter" not in raw:
        return load_exercise_search_config(path)
    return validate_config(CombinedSearchConfig, raw, path)


def plan_search_config(
    path: Path, *, method: MethodBinding, catalog: Catalog
) -> ExerciseSearchPlan:
    """設定の形式に応じて探索問題を確定する。探索DBの作成や試行の送信は行わない。"""
    path = path.resolve()
    config = load_search_config(path)
    if isinstance(config, CombinedSearchConfig):
        return _plan_combined_search(path, config, method=method, catalog=catalog)
    return plan_exercise_search(path, method=method, catalog=catalog)


def _plan_combined_search(
    path: Path, config: CombinedSearchConfig, *, method: MethodBinding, catalog: Catalog
) -> ExerciseSearchPlan:
    base = path.parent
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
    if config.inputs.player_data is not None:
        loaded = load_player_data_input(config_path(base, config.inputs.player_data))
        training, warnings = training_from_player_data(
            space.unit_pool, loaded.data, overrides=config.training_overrides
        )
        sources.append(loaded.source.model_copy(update={"applies_to": "allyFormations"}))
    else:
        training, warnings = training_from_overrides(config.training_overrides)
    training, written_gear_units, gear_warnings = _with_written_gears(config, starts, training)
    if config.inputs.player_data is not None:
        gear_warnings.extend(_few_gears_warnings(training, loaded.data))

    # ここで解決するのは固定編成と由来だけ。学園レベルは `training` が持つので、学園レベルの
    # 無い編成としては受理されないギアを外して渡す。
    resolved = resolve_combined_exercise_input(
        LoadedCombinedExerciseMatch(
            match=CombinedExerciseMatch(
                encounterId=config.encounter,
                allyFormations=[_without_gears(formation) for formation in starts[0]],
            ),
            sources=sources,
        ),
        catalog=catalog,
    )
    resolved.provenance.warnings.extend([*warnings, *gear_warnings])

    settings = config.model_dump(
        mode="json", by_alias=True, include={"moves", "objective", "trials"}
    )
    settings["starts"] = [
        {"id": start.id, "formations": start.formation_ids()} for start in config.starts
    ]
    settings |= overrides_setting(config)
    settings[WRITTEN_GEARS_SETTING] = written_gear_units
    problem = SearchProblem(
        format=COMBINED_SEARCH.format,
        fixed=combined_fixed_conditions(resolved),
        training=training,
        space=space,
        formationSpaces=spaces,
        appearances=config.appearances,
        starts=[
            CombinedCandidate(formations=tuple(map(candidate_from_formation, formations)))
            for formations in starts
        ],
        execution=config.execution.model_copy(
            update={"api": config.execution.api.pinned_to(catalog)}
        ),
        method=method.model_copy(update={"settings": method.settings | settings}),
        provenance=resolved.provenance,
    )
    problems = problem_problems(problem, COMBINED_SEARCH) or COMBINED_SEARCH.catalog_problems(
        problem, catalog
    )
    if problems:
        raise SearchProblemError(problems)
    return ExerciseSearchPlan(problem, config_path(base, config.output.searches_dir))


def load_combined_starts(
    path: Path, config: CombinedSearchConfig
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
    config: CombinedSearchConfig, starts: Sequence[Sequence[FormationSpec]]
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


def _with_written_gears(
    config: CombinedSearchConfig, starts: Sequence[Sequence[FormationSpec]], training: AllyTraining
) -> tuple[AllyTraining, list[str], list[str]]:
    """起点の編成に書いたギアを、そのユニットの育成条件へ写す。

    候補がユニットを別の編成へ移しても同じギアで戦わせるため、枠ではなくユニットに付ける。
    ギアを書いていない編成のそのユニットも、書いてあるギアを使う。書いたギアどうしが違うときは、
    どちらを使うか決められないので受け付けない。戻り値は、育成条件・ギアを書いたユニット・注意。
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
    return training.model_copy(update={"units": units}), list(written), warnings


def _gear_counts(gears: Sequence[Gear] | None) -> Counter:
    return Counter(map(gear_key, gears or ()))


def _without_gears(formation: FormationSpec) -> FormationSpec:
    units = [unit.model_copy(update={"gears": None}) for unit in formation.units]
    return formation.model_copy(update={"units": units})


def _few_gears_warnings(training: AllyTraining, data: PlayerData) -> list[str]:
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
