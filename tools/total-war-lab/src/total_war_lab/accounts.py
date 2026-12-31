"""設定と乱数の種から、仮想のアカウント（所持と育成）を作る。

乱数は「種・何を決めるか・対象のID」ごとに1つずつ引く。順に引くと、Catalogにユニットが1体
増えただけで、ほかの全員の結果が変わってしまう。種が同じなら、割合を上げたアカウントは、元の
アカウントが持つものを全部持つ。
"""

from __future__ import annotations

import random
from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import date
from math import floor

from mlgg_lab_common.inputs.catalog import PLAYABLE, Catalog, CatalogMemory, CatalogUnit
from mlgg_lab_common.inputs.player_data import (
    SUPPORTED_SCHEMA_VERSION,
    PlayerData,
    StoredLevelLink,
    StoredUnitEnhancement,
)
from mlgg_lab_common.models import AcademyLevels, ConfigError, Gear
from mlgg_lab_common.models.formation import (
    ATTRIBUTES,
    DEFAULT_ACADEMY_LEVEL,
    MAX_FORMATION_UNITS,
    MAX_GEARS,
    UNIT_TYPES,
)

from .account_config import (
    MAX_RANK,
    ROLES,
    AccountsConfig,
    AccountSpec,
    GearPolicy,
    MemoryKinds,
    Profile,
    Ranks,
    Rates,
    UnitKinds,
)
from .inputs import MAX_FORMATIONS

# 恒常でも出現率がとても低く、限定と同じように扱う属性。
RARE_ATTRIBUTES = ("COMICAL", "CLEVER")
# 1キャラクターの親愛度の上限。チームの親愛度は、メンバーの合計で数える。
MAX_AFFECTION = 10
# 再登場なしで3編成を組める数。
ENOUGH_UNITS = MAX_FORMATION_UNITS * MAX_FORMATIONS


@dataclass(frozen=True)
class VirtualAccount:
    spec: AccountSpec
    profile: Profile
    policy: GearPolicy
    as_of: date
    catalog_revision: str
    player_data: PlayerData
    units: list[CatalogUnit]
    memories: list[CatalogMemory]
    # 優先して育てたユニット。
    trained: list[str]
    # 基準日までに実装されたもの。
    released_units: list[CatalogUnit]
    released_memories: list[CatalogMemory]

    def warnings(self) -> list[str]:
        if len(self.units) >= ENOUGH_UNITS:
            return []
        return [
            f"ユニットが {len(self.units)}体しか無い。{ENOUGH_UNITS}体より少ないと、"
            "再登場なしでは5体の編成を3つ組めない"
        ]


def generate_accounts(config: AccountsConfig, catalog: Catalog) -> list[VirtualAccount]:
    units = [unit for unit in catalog.units if unit.category == PLAYABLE]
    _check_catalog(config, units, catalog.memories)
    dates = [found.acquisition.released_on for found in (*units, *catalog.memories)]
    first, as_of = min(dates), config.as_of or max(dates)
    if as_of < first:
        raise ConfigError(f"asOf {as_of} は、最も早い実装日 {first} より前")
    released = Release(first, as_of)
    return [
        _generate(
            config,
            account,
            released,
            catalog.catalog_revision,
            released.only(units),
            released.only(catalog.memories),
        )
        for account in config.accounts
    ]


@dataclass(frozen=True)
class Release:
    first: date
    as_of: date

    def only[Item: (CatalogUnit, CatalogMemory)](self, items: Iterable[Item]) -> list[Item]:
        return [item for item in items if item.acquisition.released_on <= self.as_of]

    def value(self, rates: Rates | Ranks, released_on: date, favorite: bool) -> float:
        if favorite and rates.favorite is not None:
            return rates.favorite
        span = (self.as_of - self.first).days
        position = (released_on - self.first).days / span if span else 0.0
        return rates.early + (rates.late - rates.early) * position


def unit_kind(unit: CatalogUnit) -> str:
    kind = unit.acquisition.kind.lower()
    return "limited" if kind == "standard" and unit.attribute in RARE_ATTRIBUTES else kind


def memory_kind(memory: CatalogMemory) -> str:
    return "paid" if memory.acquisition.paid else memory.acquisition.kind.lower()


def _check_catalog(
    config: AccountsConfig, units: list[CatalogUnit], memories: list[CatalogMemory]
) -> None:
    released = {unit.unit_definition_id: unit.acquisition for unit in units} | {
        memory.memory_definition_id: memory.acquisition for memory in memories
    }
    if not released:
        raise ConfigError("Catalog にユニットもメモリーも無い")
    if unlabelled := sorted(uid for uid, acquisition in released.items() if acquisition is None):
        raise ConfigError(
            f"Catalog に入手区分の無いものが {len(unlabelled)}件ある: {', '.join(unlabelled[:5])}。"
            "入手区分を返す版のAPIに接続する"
        )
    if unknown := [
        f"{unit.unit_definition_id}（{unit.acquisition.kind}・{unit.role}）"
        for unit in units
        if unit_kind(unit) not in UnitKinds.model_fields or unit.role not in ROLES
    ] + [
        f"{memory.memory_definition_id}（{memory.acquisition.kind}）"
        for memory in memories
        if memory_kind(memory) not in MemoryKinds.model_fields
    ]:
        raise ConfigError(f"割合や方針を書けない入手区分か役割: {', '.join(unknown)}")
    known = (
        (config.favorites.units, {unit.unit_definition_id for unit in units}),
        (config.favorites.memories, {memory.memory_definition_id for memory in memories}),
    )
    if unknown := [found for written, ids in known for found in written if found not in ids]:
        raise ConfigError(f"favorites: Catalog に無い: {', '.join(unknown)}")


def _generate(
    config: AccountsConfig,
    account: AccountSpec,
    released: Release,
    revision: str,
    units: list[CatalogUnit],
    memories: list[CatalogMemory],
) -> VirtualAccount:
    profile = config.profiles[account.profile]
    policy = config.gear_policies[account.gear_policy]
    favorite_units, favorite_memories = set(config.favorites.units), set(config.favorites.memories)

    def draw(*keys: object) -> float:
        # 文字列の種は、Pythonの版や実行のたびに変わる `hash` を通らない。
        return random.Random("\n".join(map(str, (account.seed, *keys)))).random()

    owned: list[CatalogUnit] = []
    ranks: dict[str, int] = {}
    for unit in units:
        uid, day = unit.unit_definition_id, unit.acquisition.released_on
        rates = getattr(profile.units, unit_kind(unit))
        favorite = uid in favorite_units
        if draw("unit", uid) < released.value(rates.own, day, favorite):
            owned.append(unit)
            mean = released.value(rates.rank, day, favorite)
            shift = (2 * draw("rank", uid) - 1) * profile.rank_spread
            ranks[uid] = min(MAX_RANK, max(0, floor(mean + shift + 0.5)))
    kept = [
        memory
        for memory in memories
        if _unlockable(memory, owned)
        and draw("memory", memory.memory_definition_id)
        < released.value(
            getattr(profile.memories, memory_kind(memory)),
            memory.acquisition.released_on,
            memory.memory_definition_id in favorite_memories,
        )
    ]
    trained = _trained(
        owned,
        policy,
        profile.gears.trained,
        lambda uid: (uid not in favorite_units, -ranks[uid], draw("trained", uid)),
    )
    level = account.level_link or config.level_link
    player_data = PlayerData(
        schemaVersion=SUPPORTED_SCHEMA_VERSION,
        academyLevels=_every_level(account.academy_levels or config.academy_levels),
        levelLink=StoredLevelLink(enabled=True, level=level),
        units={
            unit.unit_definition_id: StoredUnitEnhancement(
                level=level,
                rank=ranks[unit.unit_definition_id],
                gears=_gears(unit, profile, policy, unit.unit_definition_id in trained, draw),
            )
            for unit in owned
        },
    )
    return VirtualAccount(
        spec=account,
        profile=profile,
        policy=policy,
        as_of=released.as_of,
        catalog_revision=revision,
        player_data=player_data,
        units=owned,
        memories=kept,
        trained=trained,
        released_units=units,
        released_memories=memories,
    )


def _unlockable(memory: CatalogMemory, owned: list[CatalogUnit]) -> bool:
    needed = memory.acquisition.required_affection
    if needed is None:
        return True
    if needed.unit_definition_id is not None:
        return any(unit.unit_definition_id == needed.unit_definition_id for unit in owned)
    members = {u.character_name for u in owned if needed.affiliation_id in u.affiliations}
    return len(members) * MAX_AFFECTION >= needed.level


def _trained(
    owned: list[CatalogUnit], policy: GearPolicy, count: int, order: Callable[[str], tuple]
) -> list[str]:
    """優先して育てるユニット。枠を1つずつ、`share` に対してまだ少ない役割へ渡す。"""
    waiting = {
        role: sorted((u.unit_definition_id for u in owned if u.role == role), key=order)
        for role in ROLES
        if policy[role].share
    }
    chosen: list[str] = []
    taken: Counter[str] = Counter()
    while len(chosen) < count and (open_roles := [role for role in waiting if waiting[role]]):
        role = max(open_roles, key=lambda role: policy[role].share / (taken[role] + 1))
        chosen.append(waiting[role].pop(0))
        taken[role] += 1
    return chosen


def _every_level(levels: AcademyLevels) -> AcademyLevels:
    """省いた系統を既定の1で埋める。UIは、系統の欠けた手持ちデータを丸ごと断る。"""
    return AcademyLevels(
        unitTypes={key: levels.unit_types.get(key, DEFAULT_ACADEMY_LEVEL) for key in UNIT_TYPES},
        attributes={key: levels.attributes.get(key, DEFAULT_ACADEMY_LEVEL) for key in ATTRIBUTES},
    )


def _gears(
    unit: CatalogUnit,
    profile: Profile,
    policy: GearPolicy,
    trained: bool,
    draw: Callable[..., float],
) -> list[Gear | None]:
    """9枠ぶん。空き枠は `None` にする（UIは、枠の数が違う手持ちデータを丸ごと断る）。"""
    wanted = [stat for stat, count in policy[unit.role].gears.items() for _ in range(count)]
    slots = profile.gears.slots if trained else profile.gears.other_slots
    found: list[Gear | None] = []
    for number, stat in enumerate(wanted[:slots]):
        # 1.0未満の乱数を重みの合計に掛けるので、必ずどれかに当たる。丸めの分だけ最後が受ける。
        left = draw("gear", unit.unit_definition_id, number) * sum(
            quality.weight for quality in profile.gears.quality
        )
        for quality in profile.gears.quality:
            left -= quality.weight
            if left < 0:
                break
        found.append(Gear(stat=stat, tier=quality.tier, grade=quality.grade))
    return found + [None] * (MAX_GEARS - len(found))
