"""仮想アカウントの書き出し。

    <accountsDir>/<id>/
      player-data.json   育成。手持ちデータと同じ形式で、`inputs.playerData` に書ける
      account.json       所持の一覧（`space`。探索の設定の `space` と同じ形）と、作ったときの条件

作った後は変えないので、同じ id で中身の違うアカウントは書かない。
"""

from __future__ import annotations

import json
import shutil
import tempfile
from collections import Counter
from collections.abc import Iterable
from pathlib import Path
from typing import Any

from pydantic import BaseModel

from mlgg_lab_common.models import ConfigError

from .accounts import VirtualAccount, memory_kind, unit_kind

ACCOUNT = "account.json"
PLAYER_DATA = "player-data.json"


def write_accounts(root: Path, accounts: list[VirtualAccount]) -> list[Path]:
    """全部を書けると分かってから書く。"""
    wanted = [(root / account.spec.id, _files(account)) for account in accounts]
    for directory, files in wanted:
        if directory.exists() and _read(directory, files) != files:
            raise ConfigError(
                f"アカウント {directory.name} は {directory} に別の中身である（上書きしない）。"
                "別の id にする"
            )
    root.mkdir(parents=True, exist_ok=True)
    for directory, files in wanted:
        if not directory.exists():
            _write(directory, files)
    return [directory for directory, _ in wanted]


def summarize(account: VirtualAccount) -> dict[str, Any]:
    units, memories = account.units, account.memories
    ranks = Counter(unit.rank for unit in account.player_data.units.values())
    return {
        "id": account.spec.id,
        "profile": account.spec.profile,
        "gearPolicy": account.spec.gear_policy,
        "units": _owned(map(unit_kind, units), map(unit_kind, account.released_units)),
        "memories": _owned(map(memory_kind, memories), map(memory_kind, account.released_memories)),
        "attributes": dict(sorted(Counter(unit.attribute for unit in units).items())),
        "roles": dict(sorted(Counter(unit.role for unit in units).items())),
        "ranks": {str(rank): ranks[rank] for rank in sorted(ranks)},
        "trained": account.trained,
        "warnings": account.warnings(),
    }


def _owned(owned: Iterable[str], released: Iterable[str]) -> dict[str, dict[str, int]]:
    have, every = Counter(owned), Counter(released)
    return {"total": {"owned": have.total(), "of": every.total()}} | {
        kind: {"owned": have[kind], "of": every[kind]} for kind in sorted(every)
    }


def _files(account: VirtualAccount) -> dict[str, str]:
    document = {
        "schemaVersion": 1,
        "account": _json(account.spec),
        "catalogRevision": account.catalog_revision,
        "asOf": account.as_of.isoformat(),
        "space": {
            "unitPool": [unit.unit_definition_id for unit in account.units],
            "memoryPool": [memory.memory_definition_id for memory in account.memories],
        },
        "trained": account.trained,
        "profile": _json(account.profile),
        "gearPolicy": {role: _json(plan) for role, plan in account.policy.items()},
    }
    return {ACCOUNT: _dump(document), PLAYER_DATA: _dump(_json(account.player_data))}


def _json(value: BaseModel) -> dict[str, Any]:
    return value.model_dump(mode="json", by_alias=True, exclude_none=True)


def _dump(document: dict[str, Any]) -> str:
    return json.dumps(document, ensure_ascii=False, indent=2) + "\n"


def _read(directory: Path, names: Iterable[str]) -> dict[str, str]:
    paths = {name: directory / name for name in names}
    return {n: path.read_text(encoding="utf-8") for n, path in paths.items() if path.is_file()}


def _write(directory: Path, files: dict[str, str]) -> None:
    # 途中で止まっても、欠けたアカウントを残さない。
    temporary = Path(tempfile.mkdtemp(prefix=f".{directory.name}-", dir=directory.parent))
    try:
        for name, text in files.items():
            (temporary / name).write_text(text, encoding="utf-8")
        temporary.chmod(0o755)
        temporary.rename(directory)
    finally:
        shutil.rmtree(temporary, ignore_errors=True)
