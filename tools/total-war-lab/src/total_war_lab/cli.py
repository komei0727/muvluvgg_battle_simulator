"""`total-war-lab` コマンド。総力戦の評価（evaluate / resume / status / summarize / export）、
編成の探索（search）と比較（compare）、入力YAML用の JSON Schema の生成（schema）。

    uv run total-war-lab evaluate total-war-lab/configs/evaluation.example.yaml
    uv run total-war-lab summarize data/evaluations/<evaluation-id>
    uv run total-war-lab search init data/analysis/<date>/evaluation.yaml --id <id>

通信・保存・再開・表示は `mlgg_lab_common.cli` の共通部が持つ。
"""

from __future__ import annotations

from mlgg_lab_common.cli import LabCommands, build_lab_app
from mlgg_lab_common.inputs.schema import SchemaFile

from .analysis import ANALYZER
from .evaluation import FORMAT, plan_total_war_evaluation
from .schema import (
    MATCH_SCHEMA,
    PROPOSALS_SCHEMA,
    SEARCH_SCHEMA,
    build_total_war_match_json_schema,
    build_total_war_proposals_json_schema,
    build_total_war_search_json_schema,
)
from .search_cli import app as search_app
from .search_cli import compare, inspect

LAB = LabCommands(
    name="total-war-lab",
    format=FORMAT,
    planner=plan_total_war_evaluation,
    analyzer=ANALYZER,
    schemas=(
        SchemaFile(
            name=MATCH_SCHEMA, label="総力戦の対戦入力YAML", build=build_total_war_match_json_schema
        ),
        SchemaFile(
            name=SEARCH_SCHEMA,
            label="総力戦の探索の初期設定YAML",
            build=build_total_war_search_json_schema,
        ),
        SchemaFile(
            name=PROPOSALS_SCHEMA,
            label="総力戦の探索の変更案JSON",
            build=build_total_war_proposals_json_schema,
        ),
    ),
)
app = build_lab_app(LAB, help="総力戦の評価（実行・再開・集計・出力）と、編成の探索・比較をする")
app.add_typer(search_app, name="search")
app.command()(compare)
app.command()(inspect)

if __name__ == "__main__":
    app()
