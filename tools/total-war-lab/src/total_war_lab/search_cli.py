"""総力戦の対話型探索を操作するCLI。コマンドの本体は `mlgg_lab_common.cli.search_commands`。"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from enum import StrEnum
from pathlib import Path
from typing import Annotated

import typer

from mlgg_lab_common.cli.search_commands import (
    SEARCH_ERRORS,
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
from mlgg_lab_common.interactive.labels import ensure_start_labels, resolve_candidates
from mlgg_lab_common.models import ConfigError

from .search_comparison import compare_phase, print_comparison
from .search_config import load_search_config, plan_search_config
from .search_objective import WIN_RATE_DIFFERENCE
from .search_profile import TOTAL_WAR_PROFILE
from .search_space import FORMAT


class KindOption(StrEnum):
    ORDER = "order"
    PLACEMENT = "placement"
    UNIT = "unit"
    MEMORY = "memory"


@contextmanager
def open_total_war_search(directory: Path) -> Iterator[SqliteSearchStore]:
    with open_search(directory) as store:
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
        difference=WIN_RATE_DIFFERENCE,
        print_comparison=print_comparison,
    ),
)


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
