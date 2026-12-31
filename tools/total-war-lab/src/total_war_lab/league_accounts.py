"""対戦の参加者に割り当てる仮想アカウント。

アカウントは、探索の設定のうち自分の所持・育成・起点だけを置き換える。相手・試行の数・予算は
全員で同じままにする。

起点は、案の形（編成の数・体数・メモリーの数）の手本として要る。設定に書いた起点は、その
アカウントが持たないユニットを使っているかもしれないので、持っているものから機械的に作る。強さは
考えない。
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from mlgg_lab_common.inputs.catalog import Catalog
from mlgg_lab_common.interactive.settings import config_path
from mlgg_lab_common.models import ConfigError, FormationSpec
from mlgg_lab_common.models.formation import FormationUnitSpec, Position
from mlgg_lab_common.search.problem import SearchSpace

from .account_files import SavedAccount, load_account
from .inputs import MAX_FORMATIONS
from .league_config import LeagueConfig
from .search_config import OwnSide

# 前衛を左から、次に後衛を左から。
_BOARD = [Position(column=column, row=row) for row in ("FRONT", "REAR") for column in range(3)]
# Catalog の位置適性の名前。
_APTITUDES = {"FRONT": "FRONT", "REAR": "BACK"}


def assigned_accounts(base: Path, config: LeagueConfig) -> dict[tuple[str, str], SavedAccount]:
    """（回, 参加者）ごとのアカウント。割り当ての無い組は入らない。"""
    root = config_path(base, config.accounts_dir)
    loaded: dict[str, SavedAccount] = {}
    found = {}
    for item in config.rounds:
        for seat in config.participants:
            name = item.accounts.get(seat.id, item.account)
            if name is None:
                continue
            if name not in loaded:
                loaded[name] = load_account(root / name)
            found[item.id, seat.id] = loaded[name]
    return found


def own_side(account: SavedAccount, catalog: Catalog, space: SearchSpace) -> OwnSide:
    """`space` は探索の設定の範囲。体数・配置・メモリーの数の決まりは、起点も守る。"""
    return OwnSide(
        name=f"アカウント {account.id}",
        unit_pool=account.unit_pool,
        memory_pool=account.memory_pool,
        player_data=account.player_data_path,
        start=starting_formations(account, catalog, space),
    )


def starting_formations(
    account: SavedAccount, catalog: Catalog, space: SearchSpace
) -> list[FormationSpec]:
    """育てたユニットから順に、再登場なしで組む。"""
    if not account.unit_pool:
        raise ConfigError(f"アカウント {account.id}: ユニットを1体も持っていない")
    places = space.allowed_positions or _BOARD
    units = list(dict.fromkeys([*account.trained, *account.unit_pool]))
    size = min(space.max_units, len(places), len(units))
    count = min(MAX_FORMATIONS, len(units) // size)
    memories = _memories(account, catalog)[: space.max_memories]
    return [
        FormationSpec(
            # 育てた順に1体ずつ配る。順に切ると、後の編成ほど育っていないユニットになる。
            units=_placed(units[number : count * size : count], catalog, places),
            memoryDefinitionIds=memories,
        )
        for number in range(count)
    ]


def _memories(account: SavedAccount, catalog: Catalog) -> list[str]:
    """有償のものから。無償のものより効果が高いことが多い。"""
    paid = {
        memory.memory_definition_id
        for memory in catalog.memories
        if memory.acquisition is not None and memory.acquisition.paid
    }
    return sorted(account.memory_pool, key=lambda found: found not in paid)


def _placed(
    units: Sequence[str], catalog: Catalog, places: Sequence[Position]
) -> list[FormationUnitSpec]:
    """適性のある場所の少ないユニットから置く。合う場所が残っていなければ、空いた場所に置く。"""
    free = list(places)
    fits = {uid: _fitting(uid, catalog, places) for uid in units}
    placed = {}
    for uid in sorted(units, key=lambda uid: len(fits[uid])):
        position = next((found for found in free if found in fits[uid]), free[0])
        free.remove(position)
        placed[uid] = position
    return [FormationUnitSpec(unitDefinitionId=uid, position=placed[uid]) for uid in units]


def _fitting(uid: str, catalog: Catalog, places: Sequence[Position]) -> list[Position]:
    # Catalog に無いユニットは、探索の条件を確定するときに断る。
    unit = catalog.unit(uid)
    aptitudes = [] if unit is None else unit.position_aptitudes
    return [place for place in places if _APTITUDES[place.row] in aptitudes]
