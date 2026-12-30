"""対戦記録から、相手の次の編成を重み付きの一覧にする。"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from itertools import permutations
from pathlib import Path

from mlgg_lab_common.api.client import EvaluationTransport
from mlgg_lab_common.inputs.catalog import PLAYABLE, Catalog, memory_errors, unit_errors
from mlgg_lab_common.inputs.resolution import load_player_data_input, raise_if_invalid
from mlgg_lab_common.inputs.sources import load_formation_entry
from mlgg_lab_common.interactive.settings import config_path
from mlgg_lab_common.models import ConfigError, FormationSpec
from mlgg_lab_common.search.problem import UnitTraining
from mlgg_lab_common.search.training import training_from_player_data

from .inputs import TOTAL_WAR_POOL_RULE
from .opponent_training import Assumptions, TrainingEstimate, UnitEstimate, estimate_training
from .opponents_file import (
    OpponentsFile,
    PredictionBasis,
    ReproducedStats,
    ScenarioBasis,
    UnitBasis,
)
from .prediction_config import (
    CounterSearch,
    FormationsScenario,
    PredictionConfig,
    PreviousScenario,
    ReorderedScenario,
    load_prediction_config,
)
from .records import MatchRecord, catalog_errors, load_records, records_of, sightings
from .search_config import load_opponents
from .search_space import FixedOpponent


@dataclass(frozen=True)
class SearchInputs:
    """相手の側に立った探索1つの入力。"""

    search: CounterSearch
    opponents: OpponentsFile


@dataclass(frozen=True)
class Prediction:
    config: PredictionConfig
    # 設定のパスの基準。
    base: Path
    document: OpponentsFile
    # 相手の側の探索の起点（前に見た編成）と、使ってよいユニット・メモリー。
    previous: list[FormationSpec]
    unit_pool: list[str]
    memory_pool: list[str]
    training: TrainingEstimate
    searches: list[SearchInputs]


@dataclass(frozen=True)
class _Lineup:
    opponent_id: str
    weight: float
    formations: list[FormationSpec]


def predict(path: Path, catalog: Catalog, transport: EvaluationTransport) -> Prediction:
    """設定から予測を作る。ファイルは書かない。"""
    path = path.resolve()
    config = load_prediction_config(path)
    reader = _Reader(path, config)
    by_scenario = [(scenario, reader.lineups(scenario)) for scenario in config.scenarios]
    lineups = [lineup for _, found in by_scenario for lineup in found]
    previous = reader.previous() if config.searches else []
    seen = sightings(reader.records, config.player)
    # 予測した編成に入るユニット。見えただけのユニットは、相手の側の探索でだけ使う。
    predicted = [formation for line in lineups for formation in line.formations]
    used = _distinct(unit.unit_definition_id for f in predicted for unit in f.units)
    unit_pool = _distinct([*seen, *config.pool.units])
    unit_ids = _distinct([*used, *unit_pool])
    own_formations = [f for record in reader.own for f in record.side(config.player).formations]
    memory_pool = _distinct(
        [*(m for f in own_formations for m in f.memory_definition_ids), *config.pool.memories]
    )
    _check_catalog(reader.records, lineups, unit_ids, memory_pool, catalog)
    training = estimate_training(
        reader.records,
        config.player,
        unit_ids,
        catalog,
        transport,
        assumptions=config.assumptions,
        level=config.level,
        overrides=config.training,
    )
    warnings = []
    if not reader.own:
        warnings.append(
            f"{config.player} の対戦記録が無いので、書いた編成と仮定の育成だけで予測する"
        )
    opponents = [
        FixedOpponent(
            id=line.opponent_id,
            weight=line.weight,
            formations=[trained(formation, training) for formation in line.formations],
        )
        for line in lineups
    ]
    in_use = _trainings_in_use(opponents, training)
    for uid in used:
        warnings.extend(training.warnings.get(uid, ()))
        for found in in_use[uid]:
            written = None
            if found.training != training.units[uid].training:
                written = f"{'・'.join(found.opponent_ids)} の編成に書いたギア"
                warnings.append(f"{uid}: {written}を、推定より優先して使う")
            warnings.extend(training.mismatches(uid, found.reproduced, written))
    document = OpponentsFile(
        opponents=opponents,
        warnings=warnings,
        prediction=PredictionBasis(
            player=config.player,
            level=config.level,
            records=[record.id for record in reader.own],
            catalogRevision=catalog.catalog_revision,
            scenarios=[
                ScenarioBasis(
                    id=scenario.id,
                    kind=scenario.kind,
                    opponentIds=[line.opponent_id for line in found],
                )
                for scenario, found in by_scenario
            ],
            units={uid: _basis(training.units[uid], in_use[uid]) for uid in used},
        ),
    )
    return Prediction(
        config=config,
        base=path.parent,
        document=document,
        previous=previous,
        unit_pool=unit_pool,
        memory_pool=memory_pool,
        training=training,
        searches=[reader.search(search, catalog, transport) for search in config.searches],
    )


def _distinct(ids: Iterable[str]) -> list[str]:
    return list(dict.fromkeys(ids))


def trained(formation: FormationSpec, training: TrainingEstimate) -> FormationSpec:
    """推定した育成を当てる。編成ライブラリに書いたギアは、推定より優先する。"""
    units = []
    for unit in formation.units:
        estimated = training.units[unit.unit_definition_id].training
        update = {
            name: value
            for name in type(estimated).model_fields
            if getattr(unit, name) is None and (value := getattr(estimated, name)) is not None
        }
        units.append(unit.model_copy(update=update))
    return formation.model_copy(update={"units": units, "academy_levels": training.academy_levels})


@dataclass
class _TrainingInUse:
    """相手の一覧に入った育成1つ。"""

    training: UnitTraining
    opponent_ids: list[str]
    reproduced: dict[str, float]


def _trainings_in_use(
    opponents: Sequence[FixedOpponent], training: TrainingEstimate
) -> dict[str, list[_TrainingInUse]]:
    """ユニットごとの、実際に書き出す育成と、その育成での能力値。"""
    found: dict[str, list[_TrainingInUse]] = {}
    for opponent in opponents:
        for unit in (unit for formation in opponent.formations for unit in formation.units):
            uid = unit.unit_definition_id
            used = UnitTraining(**{name: getattr(unit, name) for name in UnitTraining.model_fields})
            known = found.setdefault(uid, [])
            same = next((one for one in known if one.training == used), None)
            if same is None:
                estimate = training.units[uid]
                stats = (
                    estimate.reproduced
                    if used == estimate.training
                    else training.reproduce({uid: used}).get(uid, {})
                )
                known.append(_TrainingInUse(used, [opponent.id], stats))
            elif opponent.id not in same.opponent_ids:
                same.opponent_ids.append(opponent.id)
    return found


def _basis(estimate: UnitEstimate, in_use: Sequence[_TrainingInUse]) -> UnitBasis:
    return UnitBasis(
        source=estimate.source,
        observed=estimate.observed,
        reproduced=[
            ReproducedStats(
                opponentIds=found.opponent_ids,
                stats={stat: round(value, 3) for stat, value in found.reproduced.items()},
            )
            for found in in_use
            if found.reproduced
        ],
        assumed=list(estimate.assumed),
    )


class _Reader:
    """設定が指す対戦記録と編成ライブラリから、編成の並びを読む。"""

    def __init__(self, path: Path, config: PredictionConfig) -> None:
        self._path = path
        self._config = config
        self._directory = config_path(path.parent, config.records_dir)
        # 1回戦の前は、記録そのものがまだ無い。
        self.records = load_records(self._directory) if self._directory.is_dir() else []
        self.own = records_of(self.records, config.player)
        self._library = config_path(path.parent, config.formations_dir)

    def previous(self, record_id: str | None = None) -> list[FormationSpec]:
        return self._latest(self._config.player, record_id).side(self._config.player).specs()

    def _latest(self, player: str, record_id: str | None = None) -> MatchRecord:
        found = [
            record
            for record in records_of(self.records, player)
            if record_id is None or record.id == record_id
        ]
        if not found:
            which = "対戦記録" if record_id is None else f"対戦記録 {record_id}"
            raise ConfigError(f"{player} の{which}が {self._directory} に無い")
        return found[-1]

    def lineups(
        self, scenario: PreviousScenario | ReorderedScenario | FormationsScenario
    ) -> list[_Lineup]:
        if isinstance(scenario, PreviousScenario):
            return [_Lineup(scenario.id, scenario.weight, self.previous(scenario.record))]
        if isinstance(scenario, FormationsScenario):
            formations = [
                load_formation_entry(
                    {"library": reference.library},
                    f"{self._path}: {scenario.id} の編成{number}",
                    formations_dir=self._library,
                ).formation
                for number, reference in enumerate(scenario.formations, start=1)
            ]
            return [_Lineup(scenario.id, scenario.weight, formations)]
        before = self.previous(scenario.record)
        orders = _orders(scenario, len(before))
        return [
            _Lineup(
                f"{scenario.id}-{''.join(map(str, order))}",
                scenario.weight / len(orders),
                [before[number - 1] for number in order],
            )
            for order in orders
        ]

    def search(
        self, search: CounterSearch, catalog: Catalog, transport: EvaluationTransport
    ) -> SearchInputs:
        if search.against is None:
            opponents, _, warnings = load_opponents(self._path, search.opponents, self._library)
            return SearchInputs(search, OpponentsFile(opponents=opponents, warnings=warnings))
        player = search.against
        formations = self._latest(player).side(player).specs()
        unit_ids = [u.unit_definition_id for f in formations for u in f.units]
        if search.player_data is None:
            training = estimate_training(
                self.records, player, unit_ids, catalog, transport, assumptions=Assumptions()
            )
        else:
            data = load_player_data_input(config_path(self._path.parent, search.player_data)).data
            known, warnings = training_from_player_data(unit_ids, data)
            training = TrainingEstimate(
                data.academy_levels,
                {uid: UnitEstimate(found) for uid, found in known.units.items()},
                {player: warnings},
            )
        opponent = FixedOpponent(
            id=player, formations=[trained(formation, training) for formation in formations]
        )
        return SearchInputs(
            search, OpponentsFile(opponents=[opponent], warnings=training.all_warnings())
        )


def _orders(scenario: ReorderedScenario, count: int) -> Sequence[tuple[int, ...]]:
    same = tuple(range(1, count + 1))
    every = [order for order in permutations(same) if order != same]
    if not every:
        raise ConfigError(f"{scenario.id}: 前の編成が1つなので、並べ替えられない")
    if scenario.orders is None:
        return every
    chosen = [tuple(order) for order in scenario.orders]
    for order in chosen:
        if order not in every:
            raise ConfigError(
                f"{scenario.id}: orders の {list(order)} は、1〜{count} の並べ替えでない"
            )
    if len(set(chosen)) < len(chosen):
        raise ConfigError(f"{scenario.id}: orders に同じ並びがある")
    return chosen


def _check_catalog(
    records: Sequence[MatchRecord],
    lineups: Sequence[_Lineup],
    unit_ids: Sequence[str],
    memory_pool: Sequence[str],
    catalog: Catalog,
) -> None:
    memories = [
        *memory_pool,
        *(m for line in lineups for f in line.formations for m in f.memory_definition_ids),
    ]
    errors = [error for record in records for error in catalog_errors(record, catalog)]
    errors.extend(
        error
        for uid in unit_ids
        for error in unit_errors(uid, "予測", PLAYABLE, catalog, rule=TOTAL_WAR_POOL_RULE)
    )
    errors.extend(memory_errors(_distinct(memories), "予測", catalog))
    raise_if_invalid(_distinct(errors))
