"""総力戦の対戦記録を確かめ、一覧にするCLI。"""

from __future__ import annotations

from pathlib import Path
from typing import Annotated

import typer
from rich.console import Console
from rich.table import Table

from mlgg_lab_common.cli.search_commands import SEARCH_ERRORS, ShowFormat, abort, emit
from mlgg_lab_common.cli.table_output import print_unclipped
from mlgg_lab_common.inputs.catalog import DEFAULT_BASE_URL, CatalogClient
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.workspace import default_total_war_records_dir

from .records import (
    DRAW,
    STAT_LABELS,
    catalog_errors,
    load_record,
    load_records,
    player_view,
    record_paths,
    records_of,
)

app = typer.Typer(help="総力戦の対戦記録を確かめ、一覧にする")

RecordsDir = Annotated[
    Path | None,
    typer.Option(help="対戦記録のディレクトリ。既定は tools/data/inputs/total-war-records/"),
]
Format = Annotated[ShowFormat, typer.Option("--format", help="表示形式")]


def resolve_records_dir(given: Path | None) -> Path:
    found = given or default_total_war_records_dir()
    if found is None:
        raise ConfigError(
            "tools/ の uv workspace の外で実行している。--records-dir で場所を指定する"
        )
    return found


@app.command("list")
def list_command(
    records_dir: RecordsDir = None,
    player: Annotated[str | None, typer.Option(help="この参加者の試合だけ")] = None,
    show: Format = ShowFormat.TABLE,
) -> None:
    """試合を古い順に並べる。APIは呼ばない。"""
    try:
        records = load_records(resolve_records_dir(records_dir))
        if player is not None:
            records = records_of(records, player)
    except SEARCH_ERRORS as error:
        abort(error)
    rows = [
        {
            "id": record.id,
            "date": record.date.isoformat(),
            "round": record.round,
            "players": record.players(),
            "winner": record.winner,
        }
        for record in records
    ]
    if show is ShowFormat.JSON:
        emit({"records": rows})
        return
    table = Table("記録", "日付", "回戦", "対戦", "勝者")
    for record in records:
        winner = {None: "不明", DRAW: "引き分け"}.get(record.winner, record.winner)
        table.add_row(
            record.id,
            record.date.isoformat(),
            str(record.round),
            " 対 ".join(record.players()),
            winner,
        )
    print_unclipped(Console(), table)


@app.command("check")
def check_command(
    records_dir: RecordsDir = None,
    base_url: Annotated[str, typer.Option(help="IDを照合する Catalog の取得先")] = DEFAULT_BASE_URL,
) -> None:
    """全部の記録の形と、ユニット・メモリーのIDを確かめ、見つけた問題をすべて出す。"""
    records, problems = [], []
    try:
        for path in record_paths(resolve_records_dir(records_dir)):
            try:
                records.append(load_record(path))
            except ConfigError as error:
                problems.append(str(error))
        with CatalogClient(base_url) as client:
            catalog = client.fetch_catalog()
    except SEARCH_ERRORS as error:
        abort(error)
    broken = [errors for record in records if (errors := catalog_errors(record, catalog))]
    problems.extend(problem for errors in broken for problem in errors)
    typer.echo(f"{len(records) - len(broken)}件の対戦記録に問題は無い")
    for problem in problems:
        typer.echo(problem, err=True)
    if problems:
        raise typer.Exit(1)


@app.command("player")
def player_command(
    player: Annotated[str, typer.Argument(help="記録に書いた参加者の名前")],
    records_dir: RecordsDir = None,
    show: Format = ShowFormat.TABLE,
) -> None:
    """使ったことのあるユニットとメモリー、最後に見た能力値を出す。APIは呼ばない。"""
    try:
        found = player_view(load_records(resolve_records_dir(records_dir)), player)
    except SEARCH_ERRORS as error:
        abort(error)
    if show is ShowFormat.JSON:
        emit(found)
        return
    console = Console()
    table = Table("ユニット", "使った試合", "レベル", *STAT_LABELS.values())
    for unit in found["units"]:
        stats = unit["stats"] or {}
        table.add_row(
            unit["unitDefinitionId"],
            "・".join(unit["records"]),
            "不明" if unit["level"] is None else str(unit["level"]),
            *(f"{stats[key]:,.10g}" if key in stats else "不明" for key in STAT_LABELS),
        )
    print_unclipped(console, table)
    for memory in found["memories"]:
        console.print(
            f"{memory['memoryDefinitionId']}（{'・'.join(memory['records'])}）", soft_wrap=True
        )
    console.print("ここに無いユニット・メモリーは、所持しているか分からない。", soft_wrap=True)
