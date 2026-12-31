"""立案AI同士の対戦（league）の設定。

所持・育成・公開する情報（予想する相手と起点）・試行数の上限は、回ごとの探索の設定
（`search init` に渡すものと同じ YAML）が決める。ここには、誰が何を手引きにして立案し、何回戦うかを
書く。
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from pathlib import Path

from pydantic import Field, ValidationError, model_validator

from mlgg_lab_common.api.contracts import MAX_RUN_INDEX
from mlgg_lab_common.inputs.yaml_io import load_yaml_mapping
from mlgg_lab_common.models import ConfigError, Spec

from .environment_config import EnvironmentId


class Participant(Spec):
    id: EnvironmentId
    # 知識（`knowledge.md`）と作戦（`strategies/<名前>.md`）のディレクトリ。
    # 省くと、手引きなしで立案する。
    guide: str | None = Field(default=None, min_length=1)
    # 使う作戦。省くと、作戦を決めずに立案する。
    strategy: EnvironmentId | None = None
    # 立案するAIの呼び名。結果の表に写すだけで、動作には使わない。
    planner: str | None = Field(default=None, min_length=1)

    @model_validator(mode="after")
    def check_strategy(self) -> Participant:
        if self.strategy is not None and self.guide is None:
            raise ValueError(f"{self.id}: strategy を書くなら、作戦の置き場所の guide も書く")
        return self


class LeagueRound(Spec):
    id: EnvironmentId
    # この回の条件にする、総力戦の探索の設定。同じものを何回使ってもよい。
    search: str = Field(min_length=1)


class Scoring(Spec):
    # 対戦1組・陣営1つあたりの試行の数。
    runs: int = Field(ge=2, le=MAX_RUN_INDEX + 1)


class LeagueOutput(Spec):
    leagues_dir: str = Field(default="../../data/leagues", alias="leaguesDir", min_length=1)


class LeagueConfig(Spec):
    id: EnvironmentId
    participants: list[Participant] = Field(min_length=2)
    rounds: list[LeagueRound] = Field(min_length=1)
    scoring: Scoring
    output: LeagueOutput = Field(default_factory=LeagueOutput)

    @model_validator(mode="after")
    def check_ids(self) -> LeagueConfig:
        _reject_repeated("participants", [found.id for found in self.participants])
        _reject_repeated("rounds", [found.id for found in self.rounds])
        return self


def _reject_repeated(where: str, ids: Sequence[str]) -> None:
    # ディレクトリの名前に使う。大文字と小文字を区別しないファイルシステムでは、同じ場所になる。
    counts = Counter(found.casefold() for found in ids)
    if repeated := [found for found in ids if counts[found.casefold()] > 1]:
        raise ValueError(f"{where}: 同じものがある: {', '.join(repeated)}")


def load_league_config(path: Path) -> LeagueConfig:
    try:
        return LeagueConfig.model_validate(load_yaml_mapping(path))
    except ValidationError as error:
        raise ConfigError(f"{path}: {error}") from error
