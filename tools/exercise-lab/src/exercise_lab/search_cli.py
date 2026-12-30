"""戦術演習の対話型探索を操作するCLI。"""

from __future__ import annotations

import json
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from enum import StrEnum
from functools import partial
from pathlib import Path
from typing import Annotated, get_args

import typer

from mlgg_lab_common.api.contracts import MAX_RUN_INDEX
from mlgg_lab_common.cli.commands import TargetOpt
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
from mlgg_lab_common.experiments.search_store import (
    SqliteSearchStore,
    check_label,
)
from mlgg_lab_common.inputs.library import formation_path
from mlgg_lab_common.interactive.execute import (
    status_payload,
)
from mlgg_lab_common.interactive.labels import (
    ensure_start_labels,
    resolve_candidates,
)
from mlgg_lab_common.interactive.propose import ProposeRequest, parse_propose_requests
from mlgg_lab_common.interactive.rounds import (
    saved_candidates,
)
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.models.formation import GearStat
from mlgg_lab_common.search.problem import SearchProblem
from mlgg_lab_common.workspace import default_formations_dir

from .combined_search_config import load_search_config, plan_search_config
from .notes_file import NOTES_FILE, write_section
from .notes_section import render_section
from .search_comparison import print_comparison
from .search_constraint_judge import (
    ConstraintJudge,
    check_stat_constraints,
)
from .search_export import (
    check_formation_id,
    compare_with_existing,
    export_candidate,
    write_formations,
)
from .search_objective import SCORE_DIFFERENCE
from .search_profile import EXERCISE_PROFILE
from .search_show import show_candidates
from .search_show_table import print_show_tables
from .search_space import EXERCISE_CHANGES, adapter_for
from .search_target_rate import target_rates
from .search_target_rate_table import print_target_rates

app = typer.Typer(help="対話型の戦術演習探索を作成・実行・再開する")
_COMBINED_UNSUPPORTED = (
    "このコマンドは複合戦術演習の探索に対応していない（使えるのは search init・candidates・"
    "propose・plan・try・combine・round・resume・status・label・report・export-formation と"
    " compare・inspect）"
)


class KindOption(StrEnum):
    MEMORY = "memory"
    PLACEMENT = "placement"
    GEAR = "gear"
    UNIT = "unit"


GearStatOption = StrEnum("GearStatOption", {stat: stat for stat in get_args(GearStat)})


@contextmanager
def open_exercise_search(
    directory: Path, *, snapshot: bool = False, combined: bool = False
) -> Iterator[SqliteSearchStore]:
    """演習の探索を開く。`snapshot` なら写しを開き、探索のファイルを変えない。

    `combined` を渡さないコマンドは候補が1編成であることを前提にしているので、複合戦術演習の
    探索を開かない（黙って1編成目だけを見ない）。
    """
    with open_search(directory, snapshot=snapshot) as store:
        problem = store.load_problem()
        if problem.is_combined and not combined:
            raise ConfigError(f"{directory}: {_COMBINED_UNSUPPORTED}")
        if problem.format != adapter_for(problem).format:
            raise ConfigError(f"{directory}: 戦術演習か複合戦術演習の探索ディレクトリが必要")
        ensure_start_labels(store)
        yield store


def _check_listing(problem: SearchProblem) -> None:
    if problem.is_combined:
        raise ConfigError(
            "複合戦術演習の探索は変更案の列挙（--parent）に対応していない"
            "（出撃順は search combine --formation-orders all で並べる）"
        )


register_search_commands(
    app,
    SearchLab(
        profile=EXERCISE_PROFILE,
        open=partial(open_exercise_search, combined=True),
        plan=lambda path, method, catalog: plan_search_config(path, method=method, catalog=catalog),
        connection=lambda path: load_search_config(path).execution.api,
        kinds=KindOption,
        change_settings="moves・gear",
        difference=SCORE_DIFFERENCE,
        print_comparison=print_comparison,
        check_new=check_stat_constraints,
        check_listing=_check_listing,
    ),
)


def _read_proposals(path: str) -> list[ProposeRequest]:
    raw = sys.stdin.read() if path == "-" else Path(path).read_text(encoding="utf-8")
    return parse_propose_requests(EXERCISE_CHANGES, raw)


@app.command()
def show(
    directory: Directory,
    candidate: Annotated[
        list[str], typer.Argument(help="表示する candidateId かラベル。複数指定可")
    ],
    run_index: Annotated[
        int, typer.Option(min=0, max=MAX_RUN_INDEX, help="乱数を合わせる試行番号")
    ] = 0,
    output_format: Annotated[ShowFormat, typer.Option("--format")] = ShowFormat.TABLE,
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """候補を戦闘させずに、実効ギア・はじめの行動順・能力値順の付与先を表示する。"""
    try:
        with open_exercise_search(directory) as store:
            settings = store.load_problem().execution.api
            catalog = settings.fetch_catalog(access_key=access_key, target=target)
            names = {unit.unit_definition_id: unit.display_name for unit in catalog.units}
            with settings.reading_transport(access_key=access_key, target=target) as transport:
                result = show_candidates(
                    store, resolve_candidates(store, candidate), run_index, transport, names
                )
        if output_format is ShowFormat.JSON:
            emit(result)
        else:
            print_show_tables(result)
    except SEARCH_ERRORS as error:
        abort(error)


@app.command("target-rate")
def target_rate_command(
    directory: Directory,
    candidate: Annotated[
        list[str], typer.Option(help="数える candidateId かラベル。繰り返し指定可")
    ],
    phase: Annotated[PhaseOption, typer.Option()] = PhaseOption.SCREENING,
    runs: Annotated[
        int, typer.Option(min=1, help="候補ごとに数える試行の数。番号の小さい順に使う")
    ] = 8,
    binding: Annotated[
        list[str] | None,
        typer.Option(
            metavar="ID[:TGT]",
            help="制約に書いていない、能力値で対象を選ぶ指定も数える。スキルIDかメモリーIDに、"
            "必要なら指定IDを付ける。繰り返し指定可",
        ),
    ] = None,
    output_format: Annotated[ShowFormat, typer.Option("--format")] = ShowFormat.TABLE,
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """完了した試行を詳細再生し、狙った相手が戦闘中に選ばれた割合を数える。試行の予算は使わない。"""
    try:
        with open_exercise_search(directory) as store:
            result = target_rates(
                store,
                resolve_candidates(store, candidate),
                phase.value,
                runs,
                binding or [],
                access_key,
                target,
            )
        if output_format is ShowFormat.JSON:
            emit(result)
        else:
            print_target_rates(result)
    except SEARCH_ERRORS as error:
        abort(error)


@app.command("stat-plans")
def stat_plans_command(
    directory: Directory,
    parent: Annotated[str, typer.Option(help="ギアを変える元の candidateId かラベル")],
    stat: Annotated[
        list[GearStatOption] | None,
        typer.Option(help="ギアを動かす能力。省くと必須の制約に出てくる能力すべて。複数指定可"),
    ] = None,
    removable: Annotated[
        list[str] | None,
        typer.Option(
            metavar="UNIT=STAT:III-A,...",
            help="枠が足りないときに外してよい、ほかの能力のギア。書いた順に外す。複数指定可",
        ),
    ] = None,
    max_edits: Annotated[
        int | None, typer.Option(min=1, help="変えるギアの数の上限。省くと上限なし")
    ] = None,
    limit: Annotated[int, typer.Option(min=1, help="出す案の数の上限")] = 10,
    label_prefix: Annotated[
        str, typer.Option(help="案のラベルの前半。<prefix>-1 から連番で付ける")
    ] = "plan",
    proposals_out: Annotated[
        Path | None, typer.Option(help="search propose へ渡せる形の案を書き出すファイル")
    ] = None,
    time_limit: Annotated[float, typer.Option(min=0, help="調べる時間の上限（秒）")] = 60.0,
    output_format: Annotated[ShowFormat, typer.Option("--format")] = ShowFormat.TABLE,
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """行動順・付与先の必須の制約を満たすギア案を、変更の少ない順に出す。試行は送らない。"""
    # 整数計画のソルバーの読み込みは重いので、このコマンドを使うときだけ読む。
    from .search_stat_plans import StatPlanSettings, proposals, stat_plans
    from .search_stat_plans_table import print_stat_plans

    try:
        check_label(f"{label_prefix}-1")
        with open_exercise_search(directory) as store:
            problem = store.load_problem()
            [parent_id] = resolve_candidates(store, [parent])
            settings = problem.execution.api
            catalog = settings.fetch_catalog(access_key=access_key, target=target)
            with settings.reading_transport(access_key=access_key, target=target) as transport:
                result = stat_plans(
                    problem,
                    saved_candidates(store)[parent_id],
                    parent,
                    store.labels(),
                    ConstraintJudge(problem, store, transport),
                    transport,
                    catalog,
                    StatPlanSettings(
                        stats=[item.value for item in stat or ()],
                        removable=removable or (),
                        max_edits=max_edits,
                        limit=limit,
                        label_prefix=label_prefix,
                        time_limit=time_limit,
                    ),
                )
        if proposals_out is not None:
            _write_proposals(proposals_out, proposals(result))
        if output_format is ShowFormat.JSON:
            emit(result)
        else:
            print_stat_plans(result)
        if not result["plans"] and not result["parent"]["satisfied"]:
            raise typer.Exit(1)
    except SEARCH_ERRORS as error:
        abort(error)


@app.command("repair")
def repair_command(
    directory: Directory,
    request: Annotated[
        str, typer.Argument(help="search propose と同じ形の変更案のJSONファイル。- は標準入力")
    ],
    removable: Annotated[
        list[str] | None,
        typer.Option(
            metavar="UNIT=STAT:III-A,...",
            help="枠が足りないときに外してよい、ほかの能力のギア。書いた順に外す。複数指定可",
        ),
    ] = None,
    max_edits: Annotated[
        int | None, typer.Option(min=1, help="1案あたりの、直すために変えるギアの数の上限")
    ] = None,
    proposals_out: Annotated[
        Path | None, typer.Option(help="使える案を search propose へ渡せる形で書き出すファイル")
    ] = None,
    time_limit: Annotated[
        float, typer.Option(min=0, help="1案あたりの調べる時間の上限（秒）")
    ] = 60.0,
    output_format: Annotated[ShowFormat, typer.Option("--format")] = ShowFormat.TABLE,
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """行動順・付与先の制約が崩れた変更案を、ギアの最少の変更で直す。登録しない。"""
    # 整数計画のソルバーの読み込みは重いので、このコマンドを使うときだけ読む。
    from .search_repair import repair, repaired_proposals
    from .search_repair_table import print_repairs
    from .search_stat_plans import StatPlanSettings

    try:
        requests = _read_proposals(request)
        with open_exercise_search(directory) as store:
            problem = store.load_problem()
            settings = problem.execution.api
            catalog = settings.fetch_catalog(access_key=access_key, target=target)
            with settings.reading_transport(access_key=access_key, target=target) as transport:
                result = repair(
                    store,
                    requests,
                    ConstraintJudge(problem, store, transport),
                    transport,
                    catalog,
                    StatPlanSettings(
                        removable=removable or (), max_edits=max_edits, time_limit=time_limit
                    ),
                )
        if proposals_out is not None:
            _write_proposals(proposals_out, repaired_proposals(result))
        if output_format is ShowFormat.JSON:
            emit(result)
        else:
            print_repairs(result)
        if any(row["status"] == "UNREPAIRABLE" for row in result["proposals"]):
            raise typer.Exit(1)
    except SEARCH_ERRORS as error:
        abort(error)


@app.command("combine")
def combine_command(
    directory: Directory,
    base: Annotated[str, typer.Option(help="変更を比べる元の candidateId かラベル")],
    axis: Annotated[
        list[str] | None,
        typer.Option(
            metavar="A,B,...",
            help="1つの軸の candidateId かラベルを , で区切る。軸の数だけ繰り返す。"
            "--base の候補を書くと、その軸を変えない組も作る",
        ),
    ] = None,
    formation_orders: Annotated[
        str | None,
        typer.Option(
            metavar="all|321,213,...",
            help="複合戦術演習で掛け合わせる出撃順。all は全通り、並びは --base の編成番号で書く。"
            "これだけを指定して出撃順だけを並べてもよい",
        ),
    ] = None,
    removable: Annotated[
        list[str] | None,
        typer.Option(
            metavar="UNIT=STAT:III-A,...",
            help="枠が足りないときに外してよい、ほかの能力のギア。書いた順に外す。複数指定可",
        ),
    ] = None,
    max_edits: Annotated[
        int | None, typer.Option(min=1, help="1組あたりの、直すために変えるギアの数の上限")
    ] = None,
    limit: Annotated[int, typer.Option(min=1, help="組の数の上限。超えたら作らずに止める")] = 100,
    label_prefix: Annotated[
        str, typer.Option(help="元のラベルをつないだ名前を使えない組のラベル（<prefix>-1 から）")
    ] = "combine",
    proposals_out: Annotated[
        Path | None,
        typer.Option(help="新しく使える組を search propose へ渡せる形で書き出すファイル"),
    ] = None,
    time_limit: Annotated[
        float, typer.Option(min=0, help="1組あたりの調べる時間の上限（秒）")
    ] = 60.0,
    output_format: Annotated[ShowFormat, typer.Option("--format")] = ShowFormat.TABLE,
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """別の軸で良かった変更を組み合わせた案を作り、崩れた制約はギアの最少の変更で直す。登録しない。"""
    # 整数計画のソルバーの読み込みは重いので、このコマンドを使うときだけ読む。
    from .search_combine import combine, combined_proposals, has_unusable, read_axes
    from .search_combine_table import print_combinations
    from .search_stat_plans import StatPlanSettings

    try:
        with open_exercise_search(directory, combined=True) as store:
            axes = read_axes(
                store,
                base,
                axis or [],
                limit=limit,
                label_prefix=label_prefix,
                formation_orders=formation_orders,
            )
            problem = store.load_problem()
            settings = problem.execution.api
            catalog = settings.fetch_catalog(access_key=access_key, target=target)
            with settings.reading_transport(access_key=access_key, target=target) as transport:
                result = combine(
                    store,
                    axes,
                    ConstraintJudge(problem, store, transport),
                    transport,
                    catalog,
                    StatPlanSettings(
                        removable=removable or (),
                        max_edits=max_edits,
                        label_prefix=label_prefix,
                        time_limit=time_limit,
                    ),
                )
        if proposals_out is not None:
            _write_proposals(proposals_out, combined_proposals(result))
        if output_format is ShowFormat.JSON:
            emit(result)
        else:
            print_combinations(result)
        if has_unusable(result):
            raise typer.Exit(1)
    except SEARCH_ERRORS as error:
        abort(error)


def _write_proposals(path: Path, proposals: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(proposals, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


@app.command("export-formation")
def export_formation_command(
    directory: Directory,
    candidate: Annotated[str, typer.Argument(help="書き出す candidateId かラベル")],
    formation_id: Annotated[
        str,
        typer.Option(
            "--as",
            help="編成ID（ファイル名。探索の starts に書く名前）。複合戦術演習では出撃順の番号を"
            "付け、編成ごとに <ID>-1.yaml から書く",
        ),
    ],
    note: Annotated[
        str | None, typer.Option(help="編成ライブラリの note（この編成を組んだ意図・狙い）")
    ] = None,
    formations_dir: Annotated[
        Path | None,
        typer.Option(help="編成ライブラリのディレクトリ。既定は tools/data/inputs/formations/"),
    ] = None,
    dry_run: Annotated[
        bool, typer.Option("--dry-run", help="ファイルの中身を標準出力へ出し、書かない")
    ] = False,
) -> None:
    """候補をギアの変更ごと編成ライブラリへ書き、次の探索の起点にできるようにする。APIは呼ばない。"""
    try:
        check_formation_id(formation_id)
        library = formations_dir or default_formations_dir()
        if library is None:
            raise ConfigError(
                "tools/ の uv workspace の外で実行している。--formations-dir で場所を指定する"
            )
        with open_exercise_search(directory, combined=True) as store:
            combined = store.load_problem().is_combined
            export = export_candidate(store, candidate, formation_id, note)
        if dry_run:
            for file in export.files:
                if combined:
                    typer.echo(f"---\n# {file.formation_id}.yaml")
                typer.echo(file.document, nl=False)
            for message in export.notes:
                typer.echo(f"注意: {message}", err=True)
            for file in export.files:
                if compare_with_existing(library, file):
                    typer.echo(f"{file.formation_id} は同じ内容で登録済み", err=True)
            return
        written = [
            {
                "formationId": file.formation_id,
                "path": str(formation_path(library, file.formation_id).resolve()),
                "status": status,
                "gearUnitIds": file.gear_unit_ids(),
            }
            for file, status in zip(
                export.files, write_formations(library, export.files), strict=True
            )
        ]
        source = {"candidateId": export.candidate_id, "labels": export.labels}
        if combined:
            references = [{"library": file.formation_id} for file in export.files]
            emit(
                source
                | {
                    "formations": [
                        {"formationNumber": number} | item
                        for number, item in enumerate(written, start=1)
                    ],
                    # 次の探索の `starts` へそのまま写せる形。
                    "start": {"id": formation_id, "formations": references},
                    "notes": export.notes,
                }
            )
            return
        [item] = written
        gear_unit_ids = item.pop("gearUnitIds")
        emit(item | source | {"gearUnitIds": gear_unit_ids, "notes": export.notes})
    except SEARCH_ERRORS as error:
        abort(error)


@app.command("report")
def report_command(
    directory: Directory,
    baseline: Annotated[str, typer.Option(help="比べる基準の candidateId かラベル")],
    top: Annotated[
        int,
        typer.Option(
            min=1, help="比較の表に出す候補の数（基準と、確認試行をした候補は別に必ず出す）"
        ),
    ] = 20,
    dry_run: Annotated[
        bool, typer.Option("--dry-run", help="結果の節を標準出力へ出し、notes.md を書かない")
    ] = False,
) -> None:
    """notes.md の結果の節を探索DBから書き直す。探索は変えず、APIも呼ばない。"""
    try:
        with open_exercise_search(directory, snapshot=True, combined=True) as store:
            [baseline_id] = resolve_candidates(store, [baseline])
            section = render_section(store, status_payload(store), baseline_id, top)
        if dry_run:
            typer.echo(section, nl=False)
            return
        path = directory / NOTES_FILE
        status = write_section(path, section, title=f"探索 {directory.resolve().name}")
        emit({"path": str(path), "status": status})
    except SEARCH_ERRORS as error:
        abort(error)
