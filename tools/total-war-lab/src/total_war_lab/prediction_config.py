"""相手の次の編成を予測する設定。"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from pathlib import Path
from typing import Annotated, Literal

from pydantic import Field, StrictInt, ValidationError, model_validator

from mlgg_lab_common.evaluation.models import ExecutionSettings
from mlgg_lab_common.inputs.yaml_io import load_yaml_mapping
from mlgg_lab_common.interactive.combined_settings import LibraryReference
from mlgg_lab_common.models import ConfigError, Spec
from mlgg_lab_common.search.training import TrainingOverride

from .inputs import MAX_FORMATIONS
from .opponent_training import Assumptions
from .records import Level
from .search_config import Opponent

# ファイル名と、探索の相手の id に使う。
Name = Annotated[str, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]*$")]


class _Scenario(Spec):
    id: Name
    # 当たりやすさ。1つの項目が複数の並びになるときは、並びの数で等分する。
    weight: float = Field(default=1, gt=0, allow_inf_nan=False)


class PreviousScenario(_Scenario):
    """前に見た編成と同じ。"""

    kind: Literal["previous"]
    # 省くと、この参加者のいちばん新しい記録。
    record: str | None = None


class ReorderedScenario(_Scenario):
    """前に見た編成の、出撃順だけを変えたもの。"""

    kind: Literal["reordered"]
    record: str | None = None
    # 前の編成の番号を、新しい出撃順に並べる。省くと、前と違うすべての並び。
    orders: list[list[StrictInt]] | None = Field(default=None, min_length=1)


class FormationsScenario(_Scenario):
    """編成ライブラリに書いた編成。こちらへの対策、所持の範囲での最善、代表的な編成に使う。"""

    kind: Literal["formations"]
    # 出撃順。
    formations: list[LibraryReference] = Field(min_length=1, max_length=MAX_FORMATIONS)


Scenario = Annotated[
    PreviousScenario | ReorderedScenario | FormationsScenario, Field(discriminator="kind")
]


class CounterSearch(Spec):
    """相手の側に立った探索。前に見た編成を起点に、戦う相手への勝率を上げる編成を探す。"""

    id: Name
    # この参加者のいちばん新しい編成と戦わせる（例: 自分の前回の編成）。
    against: str | None = None
    # `against` の育成。省くと、対戦記録の能力値から推定する。
    player_data: str | None = Field(default=None, alias="playerData", min_length=1)
    # `against` の代わりに、代表的な編成と戦わせる。
    opponents: list[Opponent] = Field(default_factory=list)

    @model_validator(mode="after")
    def check_opponent(self) -> CounterSearch:
        if (self.against is None) == (not self.opponents):
            raise ValueError("against か opponents の、どちらか1つを書く")
        if self.player_data is not None and self.against is None:
            raise ValueError("playerData は against と一緒に書く（opponents は相手ごとに書く）")
        return self


class ExtraPool(Spec):
    """記録には無いが、持っていそうなユニットとメモリー。相手の側の探索で使ってよいものに足す。"""

    units: list[str] = Field(default_factory=list)
    memories: list[str] = Field(default_factory=list)


class PredictionOutput(Spec):
    predictions_dir: str = Field(
        default="../../data/predictions", alias="predictionsDir", min_length=1
    )
    # 書き出す探索の設定の `output.searchesDir`。
    searches_dir: str = Field(default="../../data/searches", alias="searchesDir", min_length=1)


class PredictionConfig(Spec):
    player: str = Field(min_length=1)
    # 次の対戦で予測するレベル。省くと、最後の記録のレベル。
    level: Level | None = None
    records_dir: str = Field(
        default="../../data/inputs/total-war-records", alias="recordsDir", min_length=1
    )
    formations_dir: str = Field(
        default="../../data/inputs/formations", alias="formationsDir", min_length=1
    )
    scenarios: list[Scenario] = Field(min_length=1)
    assumptions: Assumptions = Field(default_factory=Assumptions)
    # ユニットごとの育成。書いた項目だけが、推定した値より優先する。
    training: dict[str, TrainingOverride] = Field(default_factory=dict)
    pool: ExtraPool = Field(default_factory=ExtraPool)
    searches: list[CounterSearch] = Field(default_factory=list)
    api: ExecutionSettings = Field(default_factory=ExecutionSettings)
    output: PredictionOutput = Field(default_factory=PredictionOutput)

    @model_validator(mode="after")
    def check_ids(self) -> PredictionConfig:
        groups: tuple[tuple[str, Sequence[_Scenario | CounterSearch]], ...] = (
            ("scenarios", self.scenarios),
            ("searches", self.searches),
        )
        for name, entries in groups:
            counts = Counter(entry.id for entry in entries)
            if repeated := [found for found, count in counts.items() if count > 1]:
                raise ValueError(f"{name}: id が重複している: {', '.join(repeated)}")
        return self


def load_prediction_config(path: Path) -> PredictionConfig:
    try:
        return PredictionConfig.model_validate(load_yaml_mapping(path))
    except ValidationError as error:
        raise ConfigError(f"{path}: {error}") from error
