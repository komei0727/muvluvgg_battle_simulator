"""複合戦術演習の評価設定から試行計画を作る。

実行・保存・再開は戦術演習と同じ共通基盤を使い、ここは「評価設定のケース1件 → 解決済みの
複合戦術演習入力」だけを持つ。敵は固定編成のIDだけで指定するので、応答の敵の枠を照合する
ために、計画を作る時点の Catalog が要る。
"""

from __future__ import annotations

from pathlib import Path

from mlgg_lab_common.evaluation.config import (
    CaseSource,
    InputOptions,
    load_evaluation_config,
    plan_from_config,
)
from mlgg_lab_common.evaluation.models import EvaluationPlan
from mlgg_lab_common.inputs.catalog import Catalog
from mlgg_lab_common.models import ConfigError

from .inputs.combined import (
    ResolvedCombinedExerciseInput,
    load_combined_exercise_match_file,
    resolve_combined_exercise_input,
)

FORMAT = "COMBINED_EXERCISE"


def resolve_case(source: CaseSource, options: InputOptions) -> ResolvedCombinedExerciseInput:
    if options.catalog is None:
        raise ConfigError("複合戦術演習の計画には、固定編成を読むための Catalog が要る")
    if options.player_data_sides != ("ALLY",):
        raise ConfigError(
            "複合戦術演習の手持ちデータは味方にだけ当てる（敵は強化を持たない、R-CEX-01 #6）。"
            f"inputs.playerDataSides は [ALLY] にする（{list(options.player_data_sides)}）"
        )
    if source.kind != "MATCH_FILE":
        raise ConfigError(
            f"{source.path}: 複合戦術演習はUIのドラフトを読まない。"
            "match に対戦入力YAML（encounterId と allyFormations）を書く"
        )
    return resolve_combined_exercise_input(
        load_combined_exercise_match_file(source.path, formations_dir=options.formations_dir),
        catalog=options.catalog,
        player_data_path=options.player_data_path,
    )


def plan_combined_exercise_evaluation(
    config_path: Path, *, catalog: Catalog, evaluation_id: str | None = None
) -> EvaluationPlan:
    config = load_evaluation_config(config_path, expected_format=FORMAT)
    return plan_from_config(config, resolve_case, catalog=catalog, evaluation_id=evaluation_id)
