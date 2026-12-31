"""`total-war-lab` コマンド。総力戦の評価（evaluate / resume / status / summarize / export）、
編成の探索（search）と比較（compare）、
対戦記録（record）と相手の予測（opponent）、編成プールの総当たり（environment）、
仮想アカウントの作成（account）、立案AI同士の対戦（league）、
入力YAML用の JSON Schema の生成（schema）。

    uv run total-war-lab evaluate total-war-lab/configs/evaluation.example.yaml
    uv run total-war-lab summarize data/evaluations/<evaluation-id>
    uv run total-war-lab search init data/analysis/<date>/evaluation.yaml --id <id>

通信・保存・再開・表示は `mlgg_lab_common.cli` の共通部が持つ。
"""

from __future__ import annotations

from mlgg_lab_common.cli import LabCommands, build_lab_app
from mlgg_lab_common.inputs.schema import SchemaFile

from .account_cli import app as account_app
from .analysis import ANALYZER
from .environment_cli import app as environment_app
from .evaluation import FORMAT, plan_total_war_evaluation
from .league_cli import app as league_app
from .opponent_cli import app as opponent_app
from .record_cli import app as record_app
from .schema import (
    ACCOUNTS_SCHEMA,
    ENVIRONMENT_SCHEMA,
    LEAGUE_REVIEW_SCHEMA,
    LEAGUE_SCHEMA,
    MATCH_SCHEMA,
    PREDICTION_SCHEMA,
    PROPOSALS_SCHEMA,
    RECORD_SCHEMA,
    SEARCH_SCHEMA,
    build_total_war_accounts_json_schema,
    build_total_war_environment_json_schema,
    build_total_war_league_json_schema,
    build_total_war_league_review_json_schema,
    build_total_war_match_json_schema,
    build_total_war_prediction_json_schema,
    build_total_war_proposals_json_schema,
    build_total_war_record_json_schema,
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
        SchemaFile(
            name=RECORD_SCHEMA,
            label="総力戦の対戦記録YAML",
            build=build_total_war_record_json_schema,
        ),
        SchemaFile(
            name=PREDICTION_SCHEMA,
            label="相手の次の編成の予測の設定YAML",
            build=build_total_war_prediction_json_schema,
        ),
        SchemaFile(
            name=ENVIRONMENT_SCHEMA,
            label="編成プールの総当たりの設定YAML",
            build=build_total_war_environment_json_schema,
        ),
        SchemaFile(
            name=ACCOUNTS_SCHEMA,
            label="仮想アカウントの設定YAML",
            build=build_total_war_accounts_json_schema,
        ),
        SchemaFile(
            name=LEAGUE_SCHEMA,
            label="立案AI同士の対戦の設定YAML",
            build=build_total_war_league_json_schema,
        ),
        SchemaFile(
            name=LEAGUE_REVIEW_SCHEMA,
            label="立案AI同士の対戦から分かったことを書くYAML",
            build=build_total_war_league_review_json_schema,
        ),
    ),
)
app = build_lab_app(
    LAB,
    help="総力戦の評価（実行・再開・集計・出力）、編成の探索・比較、相手の予測、環境の分析、"
    "仮想アカウントの作成、立案AI同士の対戦をする",
)
app.add_typer(search_app, name="search")
app.add_typer(record_app, name="record")
app.add_typer(opponent_app, name="opponent")
app.add_typer(environment_app, name="environment")
app.add_typer(account_app, name="account")
app.add_typer(league_app, name="league")
app.command()(compare)
app.command()(inspect)

if __name__ == "__main__":
    app()
