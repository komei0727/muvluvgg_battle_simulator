"""育成まで入った相手の一覧のファイル。`opponent predict` が書き、探索が `opponentsFile` で読む。

相手の育成は対戦記録からの推定で、レベルやモジュールまで持つ。編成ライブラリはレベルやモジュールを
書けない決まりなので、別の形にする。推定の根拠（`prediction`）も一緒に残し、見えた値と区別できるように
する。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Literal

from pydantic import Field, ValidationError, model_validator

from mlgg_lab_common.models import ConfigError, Spec

from .search_space import FixedOpponent

SCHEMA_VERSION = 1


class ReproducedStats(Spec):
    """書き出した育成1つでの、見えたときと同じ編成・同じレベルでの能力値。"""

    # この育成で戦う相手。編成ライブラリにギアを書くと、相手ごとに育成が変わる。
    opponent_ids: list[str] = Field(alias="opponentIds")
    stats: dict[str, float]


class UnitBasis(Spec):
    """1体の育成の根拠。"""

    # 能力値を読んだ試合と編成。記録に能力値が無ければ None。
    source: str | None = None
    observed: dict[str, float] = Field(default_factory=dict)
    # 記録に能力値が無ければ空。
    reproduced: list[ReproducedStats] = Field(default_factory=list)
    # 見えた値が無く、ほかのユニットや仮定で補った能力。
    assumed: list[str] = Field(default_factory=list)


class ScenarioBasis(Spec):
    id: str
    kind: str
    opponent_ids: list[str] = Field(alias="opponentIds")


class PredictionBasis(Spec):
    player: str
    level: int | None = None
    # 予測に使った対戦記録。
    records: list[str]
    catalog_revision: str = Field(alias="catalogRevision")
    scenarios: list[ScenarioBasis]
    units: dict[str, UnitBasis]


class OpponentsFile(Spec):
    schema_version: Literal[1] = Field(default=SCHEMA_VERSION, alias="schemaVersion")
    opponents: list[FixedOpponent] = Field(min_length=1)
    warnings: list[str] = Field(default_factory=list)
    prediction: PredictionBasis | None = None

    @model_validator(mode="after")
    def check_ids(self) -> OpponentsFile:
        ids = [opponent.id for opponent in self.opponents]
        if len(set(ids)) < len(ids):
            raise ValueError(f"相手の id が重複している: {', '.join(ids)}")
        return self

    def dump(self) -> str:
        # 省いた項目と空のギア・学園レベルは意味が違うので、None だけを落とす。
        document = self.model_dump(mode="json", by_alias=True, exclude_none=True)
        return json.dumps(document, ensure_ascii=False, indent=2) + "\n"


def load_opponents_file(path: Path) -> OpponentsFile:
    try:
        return OpponentsFile.model_validate(json.loads(path.read_text(encoding="utf-8")))
    except (ValueError, ValidationError) as error:
        raise ConfigError(f"{path}: 相手の一覧として読めない: {error}") from error
