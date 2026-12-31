"""相手の次の編成を予測し、実際の編成と比べるCLI。"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Annotated

import typer
from rich.console import Console
from rich.table import Table

from mlgg_lab_common.cli.commands import TargetOpt
from mlgg_lab_common.cli.search_commands import SEARCH_ERRORS, AccessKey, ShowFormat, abort, emit
from mlgg_lab_common.cli.table_output import print_unclipped
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.workspace import default_total_war_predictions_dir

from .prediction import predict
from .prediction_check import RATES, check_prediction, history, write_result
from .prediction_config import load_prediction_config
from .prediction_files import OPPONENTS, search_config_paths, write_prediction
from .record_cli import Format, RecordsDir, resolve_records_dir
from .records import load_records

app = typer.Typer(help="対戦記録から相手の次の編成を予測し、後で実際の編成と比べる")


@app.command("predict")
def predict_command(
    config: Annotated[Path, typer.Argument(help="予測の設定 YAML")],
    prediction_id: Annotated[str, typer.Option("--id", help="予測の名前（ディレクトリ名）")],
    dry_run: Annotated[
        bool, typer.Option("--dry-run", help="結果の概要だけを出し、ファイルを書かない")
    ] = False,
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """重み付きの相手の一覧を作り、探索の opponentsFile に書けるファイルにする。"""
    try:
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", prediction_id):
            raise ConfigError("--id は英数字で始まり、英数字・ピリオド・_・- で指定する")
        settings = load_prediction_config(config).api
        catalog = settings.fetch_catalog(access_key=access_key, target=target)
        with settings.reading_transport(access_key=access_key, target=target) as transport:
            found = predict(config, catalog, transport)
        summary = {
            "player": found.config.player,
            "opponents": [
                {
                    "id": opponent.id,
                    "weight": opponent.weight,
                    "formations": [
                        [unit.unit_definition_id for unit in formation.units]
                        for formation in opponent.formations
                    ],
                }
                for opponent in found.document.opponents
            ],
            "warnings": found.document.warnings,
        }
        if not dry_run:
            directory = write_prediction(found, prediction_id)
            # 相手の側の探索では、予測した編成に入らないユニットも使う。
            if found.searches:
                summary["searchWarnings"] = found.training.all_warnings()
            summary |= {
                "predictionDir": str(directory),
                "opponentsFile": str(directory / OPPONENTS),
                "searchConfigs": [str(path) for path in search_config_paths(found, directory)],
            }
        emit(summary)
    except SEARCH_ERRORS as error:
        abort(error)


@app.command("check")
def check_command(
    directory: Annotated[Path, typer.Argument(help="opponent predict が返した predictionDir")],
    record: Annotated[str, typer.Option(help="実際の編成が分かった対戦記録")],
    records_dir: RecordsDir = None,
) -> None:
    """予測と実際の編成を比べ、当たった割合を result.json に残す。APIは呼ばない。"""
    try:
        records = load_records(resolve_records_dir(records_dir))
        result = check_prediction(directory, records, record)
        write_result(directory, result)
    except SEARCH_ERRORS as error:
        abort(error)
    emit(result)


@app.command("history")
def history_command(
    predictions_dir: Annotated[
        Path | None, typer.Option(help="予測のディレクトリ。既定は tools/data/predictions/")
    ] = None,
    show: Format = ShowFormat.TABLE,
) -> None:
    """これまでの予測の当たった割合と平均を出す。予測の重みを決め直すのに使う。APIは呼ばない。"""
    try:
        root = predictions_dir or default_total_war_predictions_dir()
        if root is None:
            raise ConfigError(
                "tools/ の uv workspace の外で実行している。--predictions-dir で場所を指定する"
            )
        found = history(root)
    except SEARCH_ERRORS as error:
        abort(error)
    if show is ShowFormat.JSON:
        emit(found)
        return
    table = Table("予測", "相手", "対戦記録", *RATES.values())

    def rates(values: dict[str, float] | None) -> list[str]:
        return ["—" if values is None else f"{values[name]:.0%}" for name in RATES]

    for entry in found["predictions"]:
        table.add_row(
            entry["id"], entry["player"], entry["record"] or "まだ", *rates(entry["overall"])
        )
    if found["average"] is not None:
        table.add_section()
        table.add_row("平均", "", "", *rates(found["average"]))
        for kind in found["byKind"]:
            table.add_row(f"  {kind['kind']}（{kind['count']}件）", "", "", *rates(kind))
    print_unclipped(Console(), table)
