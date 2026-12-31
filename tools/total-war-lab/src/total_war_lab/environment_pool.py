"""編成プールへ条件を当て、総当たりに要る対戦を並べる。"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field
from functools import cached_property
from itertools import combinations, permutations
from pathlib import Path
from typing import Any

from mlgg_lab_common.evaluation.identity import canonical_json, match_fingerprint
from mlgg_lab_common.inputs.catalog import PLAYABLE, Catalog, formation_reference_errors
from mlgg_lab_common.inputs.resolution import raise_if_invalid
from mlgg_lab_common.inputs.sources import load_formation_entry
from mlgg_lab_common.interactive.settings import config_path
from mlgg_lab_common.models import (
    SIDES,
    ConfigError,
    FormationSpec,
    InputProvenance,
    InputSource,
    Side,
    revalidated,
)

from .environment_config import ORDERS_OF_A_TEAM, Combine, Conditions, EnvironmentConfig
from .inputs import (
    MAX_FORMATIONS,
    TOTAL_WAR_POOL_RULE,
    ResolvedTotalWarInput,
    TotalWarMatch,
    build_total_war_request,
    validate_total_war_match,
)
from .search_space import FORMAT

# 作戦の名前で、出撃順に並べた編成の間に置く。
_NEXT = " > "


@dataclass(frozen=True)
class Entry:
    """表の1行。1編成か、出撃順に並べた編成。"""

    id: str
    # レベルを当てる前。
    formations: tuple[FormationSpec, ...]
    sources: tuple[InputSource, ...]

    def unit_ids(self) -> list[str]:
        return [u.unit_definition_id for f in self.formations for u in f.units]


@dataclass(frozen=True)
class Battle:
    """1組の対戦の片方の向き。行の編成が `side` につく。"""

    row: int
    column: int
    side: Side
    fingerprint: str


def trained(entry: Entry, conditions: Conditions, gap: int = 0) -> list[FormationSpec]:
    """条件を当てた編成。"""
    return [
        formation.model_copy(
            update={
                "units": [
                    unit.model_copy(update={"level": conditions.level + gap})
                    for unit in formation.units
                ],
                "academy_levels": conditions.academy_levels,
            }
        )
        for formation in entry.formations
    ]


def sent_formations(entry: Entry, conditions: Conditions, gap: int = 0) -> list[Any]:
    """条件を当てた編成の、送信内容での形。同じ編成かどうかも、これで比べる。"""
    own = trained(entry, conditions, gap)
    match = TotalWarMatch(allyFormations=own, enemyFormations=own)
    return build_total_war_request(match)["allyFormations"]


@dataclass(frozen=True)
class Section:
    """1つの総当たり（1編成どうし・作戦どうし）。"""

    name: str
    entries: tuple[Entry, ...]
    conditions: Conditions
    runs: int
    # 同格（0）が先頭。
    gaps: tuple[int, ...]
    _requests: dict[tuple[int, int], list[Any]] = field(default_factory=dict, compare=False)

    def pairs(self, gap: int) -> Iterator[tuple[int, int]]:
        """同格では入れ替えた組が同じ対戦になり、同じ編成どうしは五分なので評価しない。"""
        count = range(len(self.entries))
        if gap == 0:
            yield from combinations(count, 2)
        else:
            yield from ((row, column) for row in count for column in count)

    def battles(self, gap: int) -> Iterator[Battle]:
        for row, column in self.pairs(gap):
            for side in SIDES:
                own, other = self._request(row, 0), self._request(column, gap)
                ally, enemy = (own, other) if side == "ALLY" else (other, own)
                request = {"allyFormations": ally, "enemyFormations": enemy}
                yield Battle(row, column, side, match_fingerprint(FORMAT, request))

    def trained(self, index: int, gap: int) -> list[FormationSpec]:
        return trained(self.entries[index], self.conditions, gap)

    def _request(self, index: int, gap: int) -> list[Any]:
        """この編成の、送信内容での形。組ごとに作り直すと、組の数だけ同じ変換を繰り返す。"""
        if (index, gap) not in self._requests:
            self._requests[index, gap] = sent_formations(self.entries[index], self.conditions, gap)
        return self._requests[index, gap]

    def input_of(self, gap: int, battle: Battle) -> ResolvedTotalWarInput:
        own, other = self.trained(battle.row, 0), self.trained(battle.column, gap)
        ally, enemy = (own, other) if battle.side == "ALLY" else (other, own)
        sources = [*self.entries[battle.row].sources, *self.entries[battle.column].sources]
        return revalidated(
            ResolvedTotalWarInput(
                match=TotalWarMatch(allyFormations=ally, enemyFormations=enemy),
                provenance=InputProvenance(sources=sources),
            )
        )


class Pool:
    """設定と編成ライブラリから読んだ編成。"""

    def __init__(self, path: Path, config: EnvironmentConfig) -> None:
        self._path = path.resolve()
        self.config = config
        self._library = config_path(self._path.parent, config.formations_dir)
        self.directory = config_path(self._path.parent, config.output.environments_dir) / config.id

    @cached_property
    def solo(self) -> Section | None:
        section = self.config.solo
        if section is None:
            return None
        entries = [self._entry(e.library, [e.library]) for e in section.entries]
        return self._section("solo", entries, section.runs, section.level_gaps)

    @cached_property
    def written_teams(self) -> list[Entry]:
        teams = self.config.teams
        if teams is None:
            return []
        entries = [
            self._entry(team.id, [reference.library for reference in team.formations])
            for team in teams.entries
        ]
        if teams.combine is not None:
            self._check_names(entries)
        return entries

    def teams(self, ranked: Sequence[Entry]) -> Section | None:
        """`ranked` は1編成の順位の高い順。`combine` を書いていなければ使わない。"""
        section = self.config.teams
        if section is None:
            return None
        entries = list(self.written_teams)
        if section.combine is not None:
            known = {self._contents(entry) for entry in entries}
            made = combine(ranked, section.combine)
            entries.extend(entry for entry in made if self._contents(entry) not in known)
        return self._section("teams", entries, section.runs, section.level_gaps)

    def warnings(self) -> list[str]:
        """条件がそろわない編成。"""
        entries = [*([] if self.solo is None else self.solo.entries), *self.written_teams]
        bare = list(dict.fromkeys(e.id for e in entries if any(not u.gears for u in _units(e))))
        found = []
        if bare and any(u.gears for e in entries for u in _units(e)):
            found.append(
                f"ギアの無いユニットがいる編成: {'・'.join(bare)}。"
                "ギアのある編成と比べると不利になる"
            )
        for entry in self.written_teams:
            ids = entry.unit_ids()
            if again := list(dict.fromkeys(uid for uid in ids if ids.count(uid) > 1)):
                found.append(
                    f"{entry.id}: {'・'.join(again)} が2回以上出撃する。"
                    "2回目からは基礎値が大きく下がる（R-TWR-02）"
                )
        return found

    def check_catalog(self, catalog: Catalog) -> None:
        entries = [*([] if self.solo is None else self.solo.entries), *self.written_teams]
        errors = [
            error
            for entry in entries
            for number, formation in enumerate(entry.formations, start=1)
            for error in formation_reference_errors(
                formation,
                f"{entry.id} の編成{number}",
                catalog,
                required_category=PLAYABLE,
                rule=TOTAL_WAR_POOL_RULE,
            )
        ]
        raise_if_invalid(list(dict.fromkeys(errors)))

    def _entry(self, entry_id: str, libraries: Sequence[str]) -> Entry:
        formations, sources = [], []
        memories = self.config.conditions.memory_definition_ids
        for number, library in enumerate(libraries, start=1):
            where = f"{entry_id} の編成{number}"
            loaded = load_formation_entry(
                {"library": library}, f"{self._path}: {where}", formations_dir=self._library
            )
            assert loaded.source is not None
            # 手持ちデータは当てないので、ギアを書いていないユニットはギアなしになる。
            units = [
                u if u.gears is not None else u.model_copy(update={"gears": []})
                for u in loaded.formation.units
            ]
            changed = {"units": units}
            if memories is not None:
                changed["memory_definition_ids"] = list(memories)
            formations.append(loaded.formation.model_copy(update=changed))
            sources.append(loaded.source.model_copy(update={"applies_to": where}))
        return Entry(entry_id, tuple(formations), tuple(sources))

    def _check_names(self, written: Sequence[Entry]) -> None:
        """`combine` の作戦と同じ形の名前を、中身の違う作戦が使っていないか。

        実際に作られるかは1編成の結果で決まる。評価を終えてから止まらないように、先に断る。
        """
        assert self.solo is not None
        solo = {entry.id: entry for entry in self.solo.entries}
        for entry in written:
            names = entry.id.split(_NEXT)
            if len(names) != MAX_FORMATIONS or not solo.keys() >= set(names):
                continue
            built = _joined([solo[name] for name in names])
            if self._contents(entry) != self._contents(built):
                raise ConfigError(
                    f"{self._path}: teams.entries の {entry.id} は、combine が作る作戦の名前と"
                    "同じ形で、中身が違う。別の id にする"
                )

    def _contents(self, entry: Entry) -> str:
        return canonical_json(sent_formations(entry, self.config.conditions))

    def _section(
        self, name: str, entries: Sequence[Entry], runs: int, gaps: Sequence[int]
    ) -> Section:
        section = Section(name, tuple(entries), self.config.conditions, runs, (0, *gaps))
        # 表は id で行を見分ける。
        for entry_id, count in Counter(entry.id for entry in entries).items():
            if count > 1:
                raise ConfigError(
                    f"{self._path}: {entry_id} という ID の作戦が{count}つある。編成の名前を変える"
                )
        seen: dict[str, str] = {}
        for index, entry in enumerate(entries):
            own = section.trained(index, 0)
            match = TotalWarMatch(allyFormations=own, enemyFormations=own)
            validate_total_war_match(match, f"{self._path}: {entry.id}")
            key = self._contents(entry)
            if key in seen:
                raise ConfigError(
                    f"{self._path}: {seen[key]} と {entry.id} は、この条件では同じ編成になる"
                )
            seen[key] = entry.id
        return section


def _units(entry: Entry) -> list[Any]:
    return [unit for formation in entry.formations for unit in formation.units]


def _joined(order: Sequence[Entry]) -> Entry:
    """1編成ずつの編成を、出撃順につないだ作戦。"""
    return Entry(
        _NEXT.join(entry.id for entry in order),
        tuple(f for entry in order for f in entry.formations),
        tuple(s for entry in order for s in entry.sources),
    )


class NoTeamsError(ConfigError):
    """1編成の結果の上位から、作戦を1つも作れない。"""


def combine(ranked: Sequence[Entry], settings: Combine) -> list[Entry]:
    """順位の合計が小さい組み合わせから、すべての出撃順を並べる。"""
    pool = list(enumerate(ranked[: settings.top], start=1))
    sets = [
        chosen
        for chosen in combinations(pool, MAX_FORMATIONS)
        if len(units := [u for _, entry in chosen for u in entry.unit_ids()]) == len(set(units))
    ]
    if not sets:
        raise NoTeamsError(
            f"1編成の上位 {len(pool)} 本には、同じユニットを使わない{MAX_FORMATIONS}編成の"
            "組み合わせが無い。teams.combine.top を増やすか、solo.entries に編成を足す"
        )
    sets.sort(key=lambda chosen: sum(rank for rank, _ in chosen))
    return [
        _joined([entry for _, entry in order])
        for chosen in sets[: settings.max_teams // ORDERS_OF_A_TEAM]
        for order in permutations(chosen)
    ]
