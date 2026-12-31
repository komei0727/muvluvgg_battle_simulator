"""編成プールの総当たりで環境を分析するCLI。"""

from __future__ import annotations

from enum import StrEnum
from pathlib import Path
from typing import Annotated, Any

import typer
from rich.console import Console

from mlgg_lab_common.cli.commands import (
    EXIT_INTERRUPTED,
    TargetOpt,
    exit_code_for,
    progress_line,
)
from mlgg_lab_common.cli.search_commands import SEARCH_ERRORS, AccessKey, abort, emit
from mlgg_lab_common.evaluation.runner import EvaluationBusyError, RequestProgress, StopReason

from .environment_config import load_environment_config
from .environment_pool import Pool
from .environment_run import EnvironmentRun, SectionPlan, plan_of, sections_of
from .environment_store import EnvironmentStore
from .environment_tables import SECTIONS, print_environment, render_markdown

app = typer.Typer(help="編成プールの総当たりで、相性・有力な編成・苦手な相手を調べる")

Config = Annotated[Path, typer.Argument(help="総当たりの設定 YAML")]


class EnvironmentFormat(StrEnum):
    TABLE = "table"
    MARKDOWN = "markdown"
    JSON = "json"


@app.command("run")
def run_command(
    config: Config,
    dry_run: Annotated[
        bool, typer.Option("--dry-run", help="要る戦闘の数だけを出す。APIは呼ばない")
    ] = False,
    new_version: Annotated[
        bool,
        typer.Option(
            "--new-version", help="Catalog・エンジンの版が変わったとき、新しい版で評価し直す"
        ),
    ] = False,
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """設定に書いた対戦のうち、まだ結果の無いものだけを評価する。止まったら同じコマンドで続ける。"""
    console = Console(stderr=True)

    def show_section(plan: SectionPlan) -> None:
        console.print(_plan_line(plan), markup=False)

    def show_progress(progress: RequestProgress) -> None:
        console.print(progress_line(progress), markup=False)

    try:
        settings = load_environment_config(config)
        pool = Pool(config, settings)
        for warning in pool.warnings():
            console.print(f"注意: {warning}", markup=False)
        if dry_run:
            stored = EnvironmentStore(pool.directory).read(settings.seed)
            outcomes = stored.of(stored.latest)
            sections, waiting = sections_of(pool, outcomes)
            for section, _ in sections:
                show_section(plan_of(section, outcomes))
            if waiting is not None:
                console.print(waiting, markup=False)
            return
        catalog = settings.api.fetch_catalog(access_key=access_key, target=target)
        pool.check_catalog(catalog)
        with settings.api.http_client(access_key=access_key, target=target) as transport:
            outcome = EnvironmentRun(
                pool,
                catalog,
                transport,
                new_version=new_version,
                target=target,
                on_section=show_section,
                on_progress=show_progress,
            ).run()
    except KeyboardInterrupt:
        console.print("中断した。結果は残っている。同じコマンドで続きから進む", markup=False)
        raise typer.Exit(EXIT_INTERRUPTED) from None
    except (*SEARCH_ERRORS, EvaluationBusyError) as error:
        abort(error)
    if outcome.stop_reason is StopReason.COMPLETED:
        console.print("すべての組の結果がそろった。environment show で表を出す", markup=False)
        return
    console.print(
        f"停止理由: {outcome.stop_reason.value}"
        + (f"（{outcome.detail}）" if outcome.detail else "")
        + "。結果は残っている。"
        + (
            "版の違う結果は混ぜられない。全部の組を評価し直すなら --new-version を付ける"
            if outcome.stop_reason is StopReason.ENVIRONMENT_MISMATCH
            else "同じコマンドで続きから進む"
        ),
        markup=False,
    )
    raise typer.Exit(exit_code_for(outcome.stop_reason))


@app.command("show")
def show_command(
    config: Config,
    show: Annotated[
        EnvironmentFormat, typer.Option("--format", help="table / markdown / json")
    ] = EnvironmentFormat.TABLE,
) -> None:
    """相性表・有力な編成・苦手な相手・レベル差ごとの変化を出す。APIは呼ばない。"""
    try:
        document = environment_document(config)
    except SEARCH_ERRORS as error:
        abort(error)
    if show is EnvironmentFormat.JSON:
        emit(document)
    elif show is EnvironmentFormat.MARKDOWN:
        typer.echo(render_markdown(document))
    else:
        print_environment(document, Console())


def environment_document(config: Path) -> dict[str, Any]:
    settings = load_environment_config(config)
    pool = Pool(config, settings)
    stored = EnvironmentStore(pool.directory).read(settings.seed)
    version = stored.latest
    sections, waiting = sections_of(pool, stored.of(version))
    notes = [f"注意: {warning}" for warning in pool.warnings()]
    if waiting is not None:
        notes.append(waiting)
    return {
        "id": settings.id,
        "seed": settings.seed,
        "conditions": settings.conditions.model_dump(mode="json", by_alias=True, exclude_none=True),
        "version": None
        if version is None
        else {
            "catalogRevision": version.catalog_revision,
            "engineRevision": version.engine_revision,
        },
        "sections": {section.name: report for section, report in sections},
        "notes": notes,
    }


def _plan_line(plan: SectionPlan) -> str:
    return (
        f"{SECTIONS[plan.name]}: {plan.entries} 件、全 {plan.battles} 戦のうち"
        f"評価済み {plan.battles - plan.missing} 戦・残り {plan.missing} 戦"
    )
