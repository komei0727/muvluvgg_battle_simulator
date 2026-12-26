"""探索結果の比較・詳細再生コマンド。"""

from __future__ import annotations

from enum import StrEnum
from typing import Annotated

import typer

from mlgg_lab_common.api.contracts import MAX_RUN_INDEX
from mlgg_lab_common.cli.commands import TargetOpt
from mlgg_lab_common.models import ConfigError

from .compare_table import compare_rows, empty_candidate_count, print_table, render_markdown
from .inputs.combined import MAX_FORMATIONS
from .inspect_views import build_view, print_view
from .inspect_views import render_markdown as render_view_markdown
from .search_cli import (
    SEARCH_ERRORS,
    AccessKey,
    Directory,
    PhaseOption,
    abort,
    emit,
    open_exercise_search,
)
from .search_comparison import compare_phase
from .search_formation_table import print_formation_table, render_formation_markdown
from .search_inspect import inspect_trials
from .search_labels import resolve_candidates


class CompareFormat(StrEnum):
    TABLE = "table"
    MARKDOWN = "markdown"
    JSON = "json"


class InspectView(StrEnum):
    OPENING_ORDER = "opening-order"
    DAMAGE_BY_UNIT = "damage-by-unit"
    DAMAGE_BY_SKILL = "damage-by-skill"
    EFFECTS = "effects"
    CRITICAL = "critical"
    SKILL_USES = "skill-uses"


def compare(
    directory: Directory,
    baseline: Annotated[str, typer.Option(help="基準の candidateId かラベル")],
    candidate: Annotated[
        list[str] | None, typer.Option(help="比較先の candidateId かラベル。繰り返し指定可")
    ] = None,
    phase: Annotated[PhaseOption, typer.Option()] = PhaseOption.SCREENING,
    output_format: Annotated[
        CompareFormat | None,
        typer.Option("--format", help="table（既定）・markdown（notes.md 向け）・json"),
    ] = None,
    as_json: Annotated[bool, typer.Option("--json", help="--format json の別名")] = False,
) -> None:
    """同じ seed・試行番号で完了した試行を比較する。"""
    try:
        if as_json and output_format not in (None, CompareFormat.JSON):
            raise ConfigError("--json は --format json の別名。ほかの --format とは併用できない")
        chosen = CompareFormat.JSON if as_json else (output_format or CompareFormat.TABLE)
        with open_exercise_search(directory, combined=True) as store:
            baseline_id, *candidate_ids = resolve_candidates(store, [baseline, *(candidate or [])])
            comparison = compare_phase(store, baseline_id, candidate_ids, phase.value)
        result = comparison.result
        if chosen is CompareFormat.JSON:
            emit(result)
            return
        # 比較先を省くと探索の全候補が並び、この段階で試行の無い候補が大半を占める。
        # 指定された候補は、試行が無いことを確かめられるよう省かない。
        omit_empty = not candidate
        rows = compare_rows(
            result, comparison.baseline_summary, comparison.labels, omit_empty=omit_empty
        )
        warnings = [*comparison.warnings, *comparison.phase_warnings]
        omitted = empty_candidate_count(result) if omit_empty else 0
        if chosen is CompareFormat.MARKDOWN:
            typer.echo(render_markdown(rows, result, warnings=warnings, omitted=omitted))
            if comparison.combined and (
                text := render_formation_markdown(rows, result, comparison.baseline_summary)
            ):
                typer.echo(f"\n{text}")
        else:
            print_table(rows, result, warnings=warnings, omitted=omitted)
            if comparison.combined:
                print_formation_table(rows, result, comparison.baseline_summary)
    except SEARCH_ERRORS as error:
        abort(error)


def inspect(
    directory: Directory,
    candidate: Annotated[str, typer.Option(help="詳細再生する candidateId かラベル")],
    run_index: Annotated[
        list[int], typer.Option(min=0, max=MAX_RUN_INDEX, help="試行番号。繰り返し指定可")
    ],
    baseline: Annotated[
        str | None, typer.Option(help="同じ試行番号で再生する基準の candidateId かラベル")
    ] = None,
    phase: Annotated[PhaseOption, typer.Option()] = PhaseOption.SCREENING,
    evaluation_id: Annotated[str | None, typer.Option(help="試行参照の evaluationId")] = None,
    formation: Annotated[
        int | None,
        typer.Option(
            min=1, max=MAX_FORMATIONS, help="複合戦術演習で、この編成が出撃している間だけを要約する"
        ),
    ] = None,
    unit: Annotated[
        list[str] | None,
        typer.Option(
            help="抜粋するユニット定義ID。複合戦術演習では UNIT_A@2 のように編成も選べる。"
            "繰り返し指定可"
        ),
    ] = None,
    effect: Annotated[
        list[str] | None, typer.Option(help="抜粋する効果定義ID。繰り返し指定可")
    ] = None,
    event_limit: Annotated[int, typer.Option(min=0, help="種別ごとのイベント抜粋上限")] = 12,
    view: Annotated[
        InspectView | None,
        typer.Option(help="表で出す見方。省くと要約全体をJSONで返す"),
    ] = None,
    output_format: Annotated[
        CompareFormat | None,
        typer.Option("--format", help="--view の出力: table（既定）・markdown・json"),
    ] = None,
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """試行を詳細再生し、スコア・行動順・対象・効果の要約をJSONで返す（--view で表）。"""
    try:
        if view is None and output_format is not None:
            raise ConfigError("--format は --view と一緒に指定する")
        with open_exercise_search(directory, combined=True) as store:
            candidate_id, *baseline_ids = resolve_candidates(
                store, [candidate, *([] if baseline is None else [baseline])]
            )
            result = inspect_trials(
                store,
                candidate_id,
                run_index,
                phase,
                baseline_ids[0] if baseline_ids else None,
                evaluation_id,
                unit or [],
                effect or [],
                event_limit,
                access_key,
                include_views=view is not None,
                target=target,
                formation=formation,
            )
        notes = result.pop("notes")
        if view is None:
            for note in notes:
                typer.echo(f"注意: {note['message']}", err=True)
            emit(result)
            return
        result["notes"] = notes
        built = build_view(result, view.value)
        built["candidateId"] = candidate_id
        built["baselineId"] = baseline_ids[0] if baseline_ids else None
        chosen = output_format or CompareFormat.TABLE
        if chosen is CompareFormat.JSON:
            emit(built)
        elif chosen is CompareFormat.MARKDOWN:
            typer.echo(render_view_markdown(built))
        else:
            print_view(built)
    except SEARCH_ERRORS as error:
        abort(error)
