"""総力戦の対話型探索を操作するCLI。コマンドの本体は `mlgg_lab_common.cli.search_commands`。"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from enum import StrEnum
from pathlib import Path
from typing import Annotated

import typer

from mlgg_lab_common.api.contracts import MAX_RUN_INDEX
from mlgg_lab_common.cli.commands import TargetOpt
from mlgg_lab_common.cli.export_command import register_export_command
from mlgg_lab_common.cli.report_command import register_report_command
from mlgg_lab_common.cli.search_commands import (
    SEARCH_ERRORS,
    AccessKey,
    Directory,
    PhaseOption,
    SearchLab,
    ShowFormat,
    abort,
    emit,
    register_search_commands,
)
from mlgg_lab_common.experiments.layout import open_search
from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.interactive.labels import (
    candidate_name,
    ensure_start_labels,
    labels_by_candidate,
    resolve_candidates,
)
from mlgg_lab_common.models import ConfigError

from .search_comparison import compare_phase, print_comparison
from .search_config import load_search_config, plan_search_config
from .search_inspect import inspect_battle
from .search_inspect_table import print_battle
from .search_objective import WIN_RATE_TABLE
from .search_profile import TOTAL_WAR_PROFILE
from .search_report import render_section
from .search_space import FORMAT


class KindOption(StrEnum):
    ORDER = "order"
    PLACEMENT = "placement"
    UNIT = "unit"
    MEMORY = "memory"


class SideOption(StrEnum):
    ALLY = "ally"
    ENEMY = "enemy"


class ResultOption(StrEnum):
    WIN = "win"
    LOSE = "lose"
    DRAW = "draw"


@contextmanager
def open_total_war_search(
    directory: Path, *, snapshot: bool = False
) -> Iterator[SqliteSearchStore]:
    with open_search(directory, snapshot=snapshot) as store:
        if store.load_problem().format != FORMAT:
            raise ConfigError(f"{directory}: 総力戦の探索ディレクトリが必要")
        ensure_start_labels(store)
        yield store


app = typer.Typer(help="対話型の総力戦の探索を作成・実行・再開する")
register_search_commands(
    app,
    SearchLab(
        profile=TOTAL_WAR_PROFILE,
        open=open_total_war_search,
        plan=lambda path, method, catalog: plan_search_config(path, method=method, catalog=catalog),
        connection=lambda path: load_search_config(path).execution.api,
        kinds=KindOption,
        change_settings="moves",
        table=WIN_RATE_TABLE,
        print_comparison=print_comparison,
    ),
)
register_report_command(
    app, lambda directory: open_total_war_search(directory, snapshot=True), render_section
)
register_export_command(app, open_total_war_search, command="total-war-lab", contest="総力戦")


def compare(
    directory: Directory,
    baseline: Annotated[str, typer.Option(help="基準の candidateId かラベル")],
    candidate: Annotated[
        list[str] | None,
        typer.Option(help="比較先の candidateId かラベル。繰り返し指定可。省くと全候補"),
    ] = None,
    phase: Annotated[PhaseOption, typer.Option()] = PhaseOption.SCREENING,
    output_format: Annotated[ShowFormat, typer.Option("--format")] = ShowFormat.TABLE,
) -> None:
    """相手・陣営・試行番号をそろえて、勝率の差を比べる。APIは呼ばない。"""
    try:
        with open_total_war_search(directory) as store:
            baseline_id, *candidate_ids = resolve_candidates(store, [baseline, *(candidate or [])])
            comparison = compare_phase(store, baseline_id, candidate_ids, phase.value)
        if output_format is ShowFormat.JSON:
            emit(comparison.result)
        else:
            print_comparison(comparison)
    except SEARCH_ERRORS as error:
        abort(error)


def inspect(
    directory: Directory,
    candidate: Annotated[str, typer.Option(help="詳しく見る candidateId かラベル")],
    opponent: Annotated[
        str | None, typer.Option(help="相手の id。省くと、この案が最も苦手な相手")
    ] = None,
    side: Annotated[
        SideOption | None, typer.Option(help="自分がついた陣営。省くと両方から選ぶ")
    ] = None,
    result: Annotated[ResultOption | None, typer.Option(help="この結果の試合だけから選ぶ")] = None,
    run_index: Annotated[
        int | None,
        typer.Option(
            min=0,
            max=MAX_RUN_INDEX,
            help="この試行番号の試合を再生する。省くと、いちばん多い流れの試合を選ぶ",
        ),
    ] = None,
    phase: Annotated[PhaseOption, typer.Option()] = PhaseOption.SCREENING,
    output_format: Annotated[ShowFormat, typer.Option("--format")] = ShowFormat.TABLE,
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """代表的な試合を再生し、どの編成がどこで倒れ、何が残ったかを出す。"""
    try:
        with open_total_war_search(directory) as store:
            [candidate_id] = resolve_candidates(store, [candidate])
            found = inspect_battle(
                store,
                candidate_id,
                phase=phase.value,
                opponent=opponent,
                side=None if side is None else side.name,
                result=None if result is None else result.name,
                run_index=run_index,
                access_key=access_key,
                target=target,
            )
            name = candidate_name(candidate_id, labels_by_candidate(store))
        if output_format is ShowFormat.JSON:
            emit(found)
        else:
            print_battle(found, name)
    except SEARCH_ERRORS as error:
        abort(error)
