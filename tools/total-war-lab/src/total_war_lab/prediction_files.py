"""予測をディレクトリへ書き出す。

    <predictionsDir>/<id>/
      opponents.json                相手の一覧。探索の `opponentsFile` に書く
      player-data.json              推定した育成（相手の側の探索で使う）
      formations/previous-1.yaml    前に見た編成（相手の側の探索の起点）
      searches/<id>.yaml            相手の側に立った探索の設定
      searches/<id>-opponents.json  その探索の相手

後で実際の編成と比べるので、同じ id の予測は上書きしない。
"""

from __future__ import annotations

import json
import os
import shutil
import tempfile
from pathlib import Path
from typing import Any

from mlgg_lab_common.inputs.library import FormationLibraryEntry, dump_formation_library_entry
from mlgg_lab_common.inputs.player_data import (
    PlayerData,
    StoredModuleOverride,
    StoredModuleStatOverride,
    StoredUnitEnhancement,
)
from mlgg_lab_common.inputs.yaml_io import dump_yaml
from mlgg_lab_common.interactive.settings import config_path
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.models.formation import DEFAULT_UNIT_LEVEL, ModuleStatOverride
from mlgg_lab_common.search.problem import UnitTraining

from .opponent_training import TrainingEstimate
from .prediction import Prediction

OPPONENTS = "opponents.json"
_START = "previous"


def write_prediction(prediction: Prediction, prediction_id: str) -> Path:
    config = prediction.config
    root = config_path(prediction.base, config.output.predictions_dir)
    target = root / prediction_id
    if target.exists():
        raise ConfigError(f"予測 {prediction_id} は {target} にある（上書きしない）")
    root.mkdir(parents=True, exist_ok=True)
    # 途中で止まっても、欠けた予測を残さない。
    temporary = Path(tempfile.mkdtemp(prefix=f".{prediction_id}-", dir=root))
    try:
        for name, text in _files(prediction, target).items():
            path = temporary / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
        temporary.chmod(0o755)
        temporary.rename(target)
    finally:
        shutil.rmtree(temporary, ignore_errors=True)
    return target


def search_config_paths(prediction: Prediction, target: Path) -> list[Path]:
    return [target / "searches" / f"{found.search.id}.yaml" for found in prediction.searches]


def _files(prediction: Prediction, target: Path) -> dict[str, str]:
    files = {OPPONENTS: prediction.document.dump()}
    if not prediction.searches:
        return files
    files["player-data.json"] = _player_data(prediction.training)
    names = []
    for number, formation in enumerate(prediction.previous, start=1):
        names.append(f"{_START}-{number}")
        files[f"formations/{names[-1]}.yaml"] = dump_formation_library_entry(
            FormationLibraryEntry(
                note=f"{prediction.config.player} の前の編成{number}",
                units=formation.units,
                memoryDefinitionIds=formation.memory_definition_ids,
            )
        )
    searches_dir = config_path(prediction.base, prediction.config.output.searches_dir)
    relative = os.path.relpath(searches_dir, target / "searches")
    for found in prediction.searches:
        name = found.search.id
        files[f"searches/{name}-opponents.json"] = found.opponents.dump()
        document = _search_config(prediction, name, names, relative)
        files[f"searches/{name}.yaml"] = _HEADER + dump_yaml(document)
    return files


_HEADER = """\
# 相手の側に立った探索。勝率は「相手から見た勝率」になる。
# 選んだ案は search export-formation で編成ライブラリへ書き、予測の設定の scenarios に
# kind: formations として足し、別の --id で予測を作り直す（作成済みの予測には入らない）。
# 範囲と試行数は、始める前にここで調整する。
"""


def _search_config(
    prediction: Prediction, search_id: str, starts: list[str], searches_dir: str
) -> dict[str, Any]:
    return {
        "opponentsFile": f"{search_id}-opponents.json",
        "starts": [{"id": _START, "formations": [{"library": name} for name in starts]}],
        "inputs": {"formationsDir": "../formations", "playerData": "../player-data.json"},
        "moves": {
            "replaceUnits": True,
            "moveUnits": True,
            # 使えるメモリーが1つも分からなければ、入れ替えようがない。
            "replaceMemories": bool(prediction.memory_pool),
            "reorderMemories": True,
            "reorderFormations": True,
        },
        "space": {"unitPool": prediction.unit_pool, "memoryPool": prediction.memory_pool},
        "trials": {
            "screeningRuns": 32,
            "finalists": 3,
            "confirmationRuns": 96,
            "confirmationSeed": f"{search_id}-confirmation",
        },
        "execution": {
            "candidateSeed": f"{search_id}-candidates",
            "battleSeed": f"{search_id}-screening",
            "budget": {"maxSubmittedRuns": 10000},
            "api": prediction.config.api.model_dump(mode="json", by_alias=True, exclude_none=True),
        },
        "output": {"searchesDir": searches_dir},
    }


def _player_data(training: TrainingEstimate) -> str:
    data = PlayerData(
        schemaVersion=1,
        academyLevels=training.academy_levels,
        units={uid: _stored(found.training) for uid, found in training.units.items()},
    )
    return json.dumps(data.model_dump(mode="json", by_alias=True, exclude_none=True), indent=2)


def _stored(training: UnitTraining) -> StoredUnitEnhancement:
    module = training.module
    rank = {} if training.rank is None else {"rank": training.rank}
    return StoredUnitEnhancement(
        level=training.level or DEFAULT_UNIT_LEVEL,
        gears=list(training.gears or ()),
        module=StoredModuleOverride()
        if module is None
        else StoredModuleOverride(
            hp=_stat(module.hp), attack=_stat(module.attack), defense=_stat(module.defense)
        ),
        **rank,
    )


def _stat(stat: ModuleStatOverride | None) -> StoredModuleStatOverride:
    """手持ちデータは、割合をパーセントで、書いていない項目を空文字で持つ。"""
    if stat is None:
        return StoredModuleStatOverride()
    return StoredModuleStatOverride(
        fixed="" if stat.fixed is None else stat.fixed,
        ratio="" if stat.ratio is None else stat.ratio * 100,
    )
