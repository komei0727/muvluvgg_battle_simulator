"""戦術演習の対話型探索を操作するCLI。"""

from __future__ import annotations

import hashlib
import json
import re
import sys
from collections import defaultdict
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from enum import StrEnum
from itertools import islice
from pathlib import Path
from typing import Annotated, NoReturn, get_args

import typer
from pydantic import ValidationError

from mlgg_lab_common.api.client import EvaluationTransport, HttpExchange
from mlgg_lab_common.api.contracts import MAX_RUN_INDEX
from mlgg_lab_common.api.preview import PreviewApiError
from mlgg_lab_common.api.retry import RetryingTransport
from mlgg_lab_common.cli.commands import ACCESS_KEY_ENV, TargetOpt
from mlgg_lab_common.evaluation.identity import canonical_json
from mlgg_lab_common.evaluation.plan import PlanError
from mlgg_lab_common.experiments.layout import create_search, open_search
from mlgg_lab_common.experiments.search_store import (
    SearchBusyError,
    SearchStorageError,
    SqliteSearchStore,
    check_label,
)
from mlgg_lab_common.inputs.catalog import LabApiError
from mlgg_lab_common.inputs.library import formation_path
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.models.formation import GearStat
from mlgg_lab_common.search.candidate import (
    CombinedCandidate,
    SearchCandidate,
    dump_candidate,
    effective_gears,
)
from mlgg_lab_common.search.method import IncompatibleMethodError
from mlgg_lab_common.search.operations import OperationError
from mlgg_lab_common.search.problem import SearchProblem, SearchProblemError
from mlgg_lab_common.search.runner import (
    RunAssignment,
    SearchReport,
    SearchStopReason,
    run_search,
)
from mlgg_lab_common.workspace import default_formations_dir

from .combined_search_config import load_search_config, plan_search_config
from .notes_file import NOTES_FILE, write_section
from .notes_section import render_section
from .search_constraint_judge import (
    ConstraintJudge,
    check_stat_constraints,
    round_constraint_problems,
    round_error,
)
from .search_constraint_models import saved_stat_constraints
from .search_constraints import unjudged_results
from .search_export import (
    check_formation_id,
    compare_with_existing,
    export_candidate,
    write_formations,
)
from .search_labels import (
    ensure_start_labels,
    labels_by_candidate,
    resolve_candidates,
    start_label_problems,
)
from .search_plan import PlanSettings, plan_search
from .search_plan_table import print_search_plan
from .search_propose import parse_propose_requests, propose
from .search_round import (
    RejectionSummary,
    RoundInput,
    confirmation_reserve,
    enumerate_candidates,
    interactive_method,
    round_proposals,
    saved_candidates,
)
from .search_show import show_candidates
from .search_show_table import print_show_tables
from .search_space import adapter_for
from .search_starts import start_ids
from .search_target_rate import target_rates
from .search_target_rate_table import print_target_rates
from .search_until_separated import (
    UntilSeparated,
    check_id,
    separated_ids,
    stopped_candidates,
)

app = typer.Typer(help="対話型の戦術演習探索を作成・実行・再開する")
AccessKey = Annotated[str | None, typer.Option("--access-key", envvar=ACCESS_KEY_ENV)]
Directory = Annotated[Path, typer.Argument(help="search init が返した searchDir")]
RequestCap = Annotated[
    int,
    typer.Option(min=1, help="HTTPリクエストあたりの試行数上限。保存済みAPI上限も適用"),
]
RequestLimit = Annotated[int | None, typer.Option(min=1, help="この実行で送信するリクエスト数上限")]
SEARCH_ERRORS = (
    OSError,
    ConfigError,
    ValidationError,
    SearchProblemError,
    PlanError,
    LabApiError,
    SearchStorageError,
    SearchBusyError,
    IncompatibleMethodError,
    OperationError,
    PreviewApiError,
)


_COMBINED_UNSUPPORTED = (
    "このコマンドは複合戦術演習の探索に対応していない（使えるのは search init・candidates・"
    "propose・plan・combine・round・resume・status・label・report・export-formation と"
    " compare・inspect）"
)


class KindOption(StrEnum):
    MEMORY = "memory"
    PLACEMENT = "placement"
    GEAR = "gear"
    UNIT = "unit"


class ShowFormat(StrEnum):
    TABLE = "table"
    JSON = "json"


GearStatOption = StrEnum("GearStatOption", {stat: stat for stat in get_args(GearStat)})


class PhaseOption(StrEnum):
    SCREENING = "screening"
    CONFIRMATION = "confirmation"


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


def emit(payload: dict) -> None:
    typer.echo(json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False))


def abort(error: Exception) -> NoReturn:
    typer.echo(str(error), err=True)
    raise typer.Exit(1)


@app.command()
def init(
    config: Annotated[Path, typer.Argument(help="探索条件を記した evaluation.yaml")],
    search_id: Annotated[str | None, typer.Option("--id")] = None,
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """設定と編成ライブラリを解決して探索を作成する。"""
    try:
        if search_id is not None and not re.fullmatch(
            r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", search_id
        ):
            raise ConfigError("--id は英数字で始まり、英数字・ピリオド・_・- で指定する")
        settings = load_search_config(config).execution.api
        catalog = settings.fetch_catalog(access_key=access_key, target=target)
        plan = plan_search_config(config, method=interactive_method().binding(), catalog=catalog)
        with settings.reading_transport(access_key=access_key, target=target) as transport:
            plan.problem.provenance.warnings.extend(check_stat_constraints(plan.problem, transport))
        _, store = create_search(
            plan.searches_dir, plan.problem, adapter_for(plan.problem), search_id=search_id
        )
        with store:
            ensure_start_labels(store)
            emit(status_payload(store))
    except SEARCH_ERRORS as error:
        abort(error)


@app.command()
def candidates(
    directory: Directory,
    parent: Annotated[str | None, typer.Option(help="変更元の candidateId かラベル")] = None,
    kind: Annotated[KindOption | None, typer.Option(help="列挙する変更の種類")] = None,
    limit: Annotated[int, typer.Option(min=1)] = 50,
    offset: Annotated[int, typer.Option(min=0)] = 0,
) -> None:
    """登録済みの候補、または起点から作れる変更候補をJSONで返す。"""
    try:
        with open_exercise_search(directory, combined=True) as store:
            if (parent is None) != (kind is None):
                raise ConfigError("--parent と --kind は両方指定する")
            registered = saved_candidates(store)
            problem = store.load_problem()
            if parent is not None and problem.is_combined:
                raise ConfigError(
                    "複合戦術演習の探索は変更案の列挙（--parent）に対応していない"
                    "（出撃順は search combine --formation-orders all で並べる）"
                )
            if parent is None:
                labels = labels_by_candidate(store)
                entries = (
                    {
                        "candidateId": cid,
                        "labels": labels.get(cid, []),
                        "candidate": dump_candidate(candidate),
                        "effectiveGears": _effective_gears(problem, candidate),
                    }
                    for cid, candidate in registered.items()
                )
                page = list(islice(entries, offset, offset + limit + 1))
                emit(
                    {
                        "candidates": page[:limit],
                        "offset": offset,
                        "nextOffset": offset + limit if len(page) > limit else None,
                    }
                )
                return
            [parent_id] = resolve_candidates(store, [parent])
            rejected = RejectionSummary()
            # 弾いた理由の内訳は全件を見ないと決まらないので、最後まで列挙する。
            valid = list(enumerate_candidates(problem, registered[parent_id], kind, rejected))
            emit(
                {
                    "candidates": valid[offset : offset + limit],
                    "offset": offset,
                    "nextOffset": offset + limit if len(valid) > offset + limit else None,
                    "total": len(valid),
                    "rejected": rejected.dump(),
                    "notJudgedConstraints": [
                        result.dump()
                        for result in unjudged_results(
                            saved_stat_constraints(problem),
                            "開始時点のプレビューが要るため、ここでは絞っていない"
                            "（search propose で判定する）",
                        )
                    ],
                }
            )
            if not valid and rejected.count:
                top = "、".join(
                    f"{row['reason']}（{row['count']}件）" for row in rejected.dump()["reasons"][:3]
                )
                print(f"0件。主な理由: {top}", file=sys.stderr)
            elif not valid:
                # 弾いた案も無いのは、変更そのものを作れなかったとき（設定で無効・対象が無い）。
                print(
                    f"0件。--kind {kind.value} の変更を1つも作れなかった"
                    "（moves・gear の設定で無効か、親の候補に変えられる対象が無い）",
                    file=sys.stderr,
                )
    except SEARCH_ERRORS as error:
        abort(error)


def _effective_gears(problem: SearchProblem, candidate: SearchCandidate) -> list:
    """枠ごとの実際に送るギア。複合戦術演習では、それを編成ごとに並べる。"""
    if isinstance(candidate, CombinedCandidate):
        return [_effective_gears(problem, formation) for formation in candidate.formations]
    return [
        [gear.model_dump(mode="json") for gear in effective_gears(problem, unit)]
        for unit in candidate.units
    ]


@app.command()
def status(
    directory: Directory,
    trials: Annotated[
        bool, typer.Option(help="候補ごとの要求済み・完了済み試行番号を含める")
    ] = False,
) -> None:
    """探索の候補・完了試行・送信予算・再開対象をJSONで返す。"""
    try:
        with open_exercise_search(directory, combined=True) as store:
            emit(status_payload(store, include_trials=trials))
    except SEARCH_ERRORS as error:
        abort(error)


@app.command("round")
def execute_round(
    directory: Directory,
    request: Annotated[str, typer.Argument(help="ラウンド指示のJSONファイル。- は標準入力")],
    max_runs_per_request: RequestCap = 80,
    max_requests: RequestLimit = None,
    dry_run: Annotated[
        bool,
        typer.Option("--dry-run", help="候補ごとに再利用する試行と送る試行を返し、送信しない"),
    ] = False,
    until_separated: Annotated[
        bool,
        typer.Option(
            "--until-separated",
            help="一次試行を8戦・16戦・runs戦に分けて送り、--baseline を下回ると分かった案"
            "（差の99%区間が0より下）を途中で落とす",
        ),
    ] = False,
    baseline: Annotated[
        str | None,
        typer.Option(help="--until-separated で比べる起点の candidateId かラベル"),
    ] = None,
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """候補と試行条件を受け取り、1ラウンドを実行する。評価済みの試行は再利用する。"""
    try:
        if until_separated and baseline is None:
            raise ConfigError("--until-separated には、比べる起点を --baseline で指定する")
        if baseline is not None and not until_separated:
            raise ConfigError("--baseline は --until-separated と一緒に指定する")
        raw = sys.stdin.read() if request == "-" else Path(request).read_text(encoding="utf-8")
        command = RoundInput.model_validate_json(raw)
        _execute(
            directory,
            access_key,
            max_runs_per_request,
            max_requests,
            command,
            dry_run=dry_run,
            until_separated_from=baseline,
            target=target,
        )
    except SEARCH_ERRORS as error:
        abort(error)


@app.command("plan")
def plan_command(
    directory: Directory,
    candidate: Annotated[
        list[str] | None, typer.Option(help="登録済みの candidateId かラベル。繰り返し指定可")
    ] = None,
    proposals: Annotated[
        str | None,
        typer.Option(help="search propose へ渡す前の変更案のJSONファイル。- は標準入力"),
    ] = None,
    count: Annotated[
        int, typer.Option(min=0, max=10_000, help="まだ中身の無い案の数。ほかの指定に足す")
    ] = 0,
    runs: Annotated[
        int | None,
        typer.Option(min=1, max=MAX_RUN_INDEX + 1, help="1案の試行数。省くと trials.screeningRuns"),
    ] = None,
    finalists: Annotated[
        int | None, typer.Option(min=1, help="確認へ残す候補の数。省くと trials.finalists")
    ] = None,
    confirmation_runs: Annotated[
        int | None,
        typer.Option(
            min=1, max=MAX_RUN_INDEX + 1, help="確認の試行数。省くと trials.confirmationRuns"
        ),
    ] = None,
    output_format: Annotated[ShowFormat, typer.Option("--format")] = ShowFormat.TABLE,
) -> None:
    """一次試行と確認試行で送る数・予算の残り・足りないときに減らす数を見積もる。APIは呼ばない。"""
    try:
        requests = []
        if proposals is not None:
            raw = (
                sys.stdin.read()
                if proposals == "-"
                else Path(proposals).read_text(encoding="utf-8")
            )
            requests = parse_propose_requests(raw)
        with open_exercise_search(directory, combined=True) as store:
            result = plan_search(
                store,
                candidate or [],
                requests,
                PlanSettings(count, runs, finalists, confirmation_runs),
            )
        if output_format is ShowFormat.JSON:
            emit(result)
        else:
            print_search_plan(result)
        if not result["fits"]:
            raise typer.Exit(1)
    except SEARCH_ERRORS as error:
        abort(error)


@app.command()
def resume(
    directory: Directory,
    max_runs_per_request: RequestCap = 80,
    max_requests: RequestLimit = None,
    close_partial: Annotated[
        bool, typer.Option(help="送信せず完了済みの試行でラウンドを閉じる")
    ] = False,
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """開いているラウンドの未完了試行を再開する。"""
    try:
        _execute(
            directory,
            access_key,
            max_runs_per_request,
            max_requests,
            close_partial=close_partial,
            target=target,
        )
    except SEARCH_ERRORS as error:
        abort(error)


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


@app.command("propose")
def propose_command(
    directory: Directory,
    request: Annotated[str, typer.Argument(help="変更案のJSONファイル（1件か配列）。- は標準入力")],
    dry_run: Annotated[
        bool, typer.Option("--dry-run", help="検証と差分だけ返し、登録しない")
    ] = False,
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """変更案を候補にする。違反・親との差分・評価済みかを返し、試行は送らない。"""
    try:
        raw = sys.stdin.read() if request == "-" else Path(request).read_text(encoding="utf-8")
        requests = parse_propose_requests(raw)
        with open_exercise_search(directory, combined=True) as store:
            problem = store.load_problem()
            settings = problem.execution.api
            with settings.reading_transport(access_key=access_key, target=target) as transport:
                judge = ConstraintJudge(problem, store, transport)
                results = propose(store, requests, judge, dry_run=dry_run)
        emit({"dryRun": dry_run, "proposals": results})
        if any(entry["status"] == "REJECTED" for entry in results):
            raise typer.Exit(1)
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
        raw = sys.stdin.read() if request == "-" else Path(request).read_text(encoding="utf-8")
        requests = parse_propose_requests(raw)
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


@app.command("label")
def label_command(
    directory: Directory,
    candidate: Annotated[str, typer.Argument(help="ラベルを付ける candidateId かラベル")],
    label: Annotated[str, typer.Argument(help="付けるラベル。別の候補に付いていれば付け替える")],
) -> None:
    """候補にラベルを付ける（付け替える）。"""
    try:
        with open_exercise_search(directory, combined=True) as store:
            [cid] = resolve_candidates(store, [candidate])
            store.set_label(label, cid)
            emit({"label": label, "candidateId": cid, "labels": labels_by_candidate(store)[cid]})
    except SEARCH_ERRORS as error:
        abort(error)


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


class _CountingTransport(EvaluationTransport):
    """送った要求を数える。1つのコマンドで何ラウンド送っても、上限を通しで守るため。"""

    def __init__(self, transport: EvaluationTransport) -> None:
        self._transport = transport
        self.requests = 0

    def post_json(self, path: str, payload: dict) -> HttpExchange:
        self.requests += 1
        return self._transport.post_json(path, payload)


def _execute(
    directory: Path,
    access_key: str | None,
    max_runs_per_request: int,
    max_requests: int | None,
    command: RoundInput | None = None,
    *,
    close_partial: bool = False,
    dry_run: bool = False,
    until_separated_from: str | None = None,
    target: str | None = None,
) -> None:
    with open_exercise_search(directory, combined=True) as store:
        digest = ""
        separated = None
        if command is not None:
            # ラベルは付け替えられるので、解決した候補IDで指示を同定する。
            command = _resolve_round(store, command)
            digest = hashlib.sha256(
                canonical_json(command.model_dump(mode="json", by_alias=True)).encode()
            ).hexdigest()
            if until_separated_from is None:
                # 時点のラウンドは元の指示 ID を持たないので、探索基盤の照合では見つからない。
                check_id(command.id, digest, separated_ids(store))
            else:
                separated = UntilSeparated(store, command, until_separated_from)
        settings = store.load_problem().execution.api
        try:
            with settings.http_client(access_key=access_key, target=target) as client:
                transport = _CountingTransport(client)

                def submit(
                    round_: RoundInput | None, round_digest: str, *, only_estimate: bool = dry_run
                ) -> SearchReport:
                    return run_search(
                        store,
                        interactive_method(store, round_),
                        adapter_for(store.load_problem()),
                        transport,
                        max_steps=0 if round_ is None else 1,
                        submission=None if round_ is None else (round_.id, round_digest),
                        max_runs_per_request=max_runs_per_request,
                        max_requests=None
                        if max_requests is None
                        else max_requests - transport.requests,
                        close_open_round=close_partial,
                        dry_run=only_estimate,
                        target=target,
                    )

                if command is not None and not (separated is not None and separated.started):
                    _check_round_constraints(
                        store, command, RetryingTransport(client, settings.retry_policy)
                    )
                report: SearchReport | None
                if separated is None:
                    report = submit(command, digest)
                elif dry_run:
                    # 落ちる案は送ってみるまで分からないので、上限まで送る場合の数を返す。
                    report = (
                        None
                        if separated.finished
                        else submit(separated.round_for(separated.limit), separated.digest)
                    )
                else:
                    report = separated.run(
                        submit, lambda round_, key: submit(round_, key, only_estimate=True)
                    )
        except KeyboardInterrupt:
            payload = status_payload(store)
            payload["execution"] = {"stopReason": "INTERRUPTED"}
            emit(payload)
            raise typer.Exit(130) from None
        payload = status_payload(store)
        stop_reason = SearchStopReason.ALREADY_COMPLETE if report is None else report.stop_reason
        execution = payload["execution"] = {
            "stopReason": stop_reason,
            "evaluationStopReason": None if report is None else report.evaluation_stop_reason,
            "detail": "起点のほかの候補がすべて途中で落ちたので終えた"
            if report is None or (separated is not None and separated.finished)
            else report.detail,
        }
        if separated is None:
            assert report is not None
            execution["roundsClosed"] = report.rounds_closed
        if report is not None and report.assignments and (separated is None or dry_run):
            execution.update(
                _assignment_payload(store, report.assignments, None if dry_run else command)
            )
        if separated is not None:
            if not dry_run:
                execution.update(_separated_payload(store, separated))
            execution["untilSeparated"] = separated.summary()
        if dry_run:
            payload = {"dryRun": True, **payload}
        if command is not None:
            execution["roundId"] = command.id
        else:
            assert report is not None
            attempted = payload["rounds"][-1] if report.rounds_closed else payload["openRound"]
            if attempted is not None:
                execution["roundId"] = attempted["roundId"]
        emit(payload)
        if stop_reason is SearchStopReason.INVALID_REQUEST:
            raise typer.Exit(1)
        if stop_reason not in (
            SearchStopReason.STEP_LIMIT_REACHED,
            SearchStopReason.ALREADY_COMPLETE,
            SearchStopReason.DRY_RUN,
        ):
            raise typer.Exit(2 if payload["openRound"] is not None else 1)


def _check_round_constraints(
    store: SqliteSearchStore, command: RoundInput, transport: EvaluationTransport
) -> None:
    """違反する候補が1つでもあれば、送る前に止める。"""
    if any(r.submission_id == command.id or r.status == "OPEN" for r in store.rounds()):
        # 送信済みの指示の再送と、開いているラウンドの扱いは探索基盤が決める。
        return
    problem = store.load_problem()
    registered = saved_candidates(store)
    candidates = {cid: registered[cid] for cid in command.candidate_ids if cid in registered}
    for proposal in round_proposals(store, command):
        candidates[proposal.candidate.candidate_id] = proposal.candidate
    problems = round_constraint_problems(
        problem, ConstraintJudge(problem, store, transport), candidates.values()
    )
    if problems:
        raise ConfigError(round_error(problems, labels_by_candidate(store)))


def _assignment_payload(
    store: SqliteSearchStore,
    assignments: tuple[RunAssignment, ...],
    command: RoundInput | None,
) -> dict:
    """候補ごとの再利用・送信予定と、（実行したなら）実際に送った・完了した試行数。

    送信予定（`planned*`）は割り当て時の番号で、送信の上限や予算で止まれば送らない分を含む。
    実績（`sentRuns`）は評価実行の送信履歴から数え、再送も含む（送信予算と同じ数え方）。
    dry-run では実績を返さない。
    """
    rows = [
        {
            "candidateId": item.candidate_id,
            "reusedRuns": len(item.reused),
            "reusedRunIndices": list(item.reused),
            "plannedRuns": len(item.sent),
            "plannedRunIndices": list(item.sent),
        }
        for item in assignments
    ]
    payload: dict = {"candidates": rows, "plannedRuns": sum(len(i.sent) for i in assignments)}
    if command is None:
        return payload
    sent, completed = _run_counts(store, [command.id])
    for row in rows:
        row["sentRuns"] = sent[row["candidateId"]]
        row["completedRuns"] = completed[row["candidateId"]]
    payload["sentRuns"] = sum(sent.values())
    return payload


def _separated_payload(store: SqliteSearchStore, separated: UntilSeparated) -> dict:
    """途中で落とす指示の、全時点を合わせた候補ごとの実績。前の実行で送ったぶんも含む。"""
    sent, completed = _run_counts(store, separated.round_ids)
    return {
        "candidates": [
            {"candidateId": cid, "sentRuns": sent[cid], "completedRuns": completed[cid]}
            for cid in separated.candidate_ids
        ],
        "sentRuns": sum(sent.values()),
    }


def _run_counts(
    store: SqliteSearchStore, round_ids: Sequence[str]
) -> tuple[dict[str, int], dict[str, int]]:
    """指示のラウンドで、候補ごとに送った試行数（再送を含む）と完了した試行数。"""
    sent: dict[str, int] = defaultdict(int)
    completed: dict[str, int] = defaultdict(int)
    requests = store.requests()
    for round_ in store.rounds():
        if round_.submission_id not in round_ids:
            continue
        cases = {
            request.case_id: request.candidate_id
            for request in requests
            if request.round_number == round_.round_number
        }
        with store.open_evaluation(round_.evaluation_id) as repo:
            for case_id, count in repo.submitted_runs_by_case().items():
                sent[cases[case_id]] += count
            for result in repo.results():
                completed[cases[result.case_id]] += 1
    return sent, completed


def _resolve_round(store: SqliteSearchStore, command: RoundInput) -> RoundInput:
    parents = resolve_candidates(store, [change.parent_id for change in command.proposals])
    return command.model_copy(
        update={
            "candidate_ids": resolve_candidates(store, command.candidate_ids),
            "proposals": [
                change.model_copy(update={"parent_id": parent_id})
                for change, parent_id in zip(command.proposals, parents, strict=True)
            ],
        }
    )


def _initial_candidates(problem: SearchProblem) -> list[dict]:
    names = start_ids(problem)
    if not names:
        return [
            {"candidateId": cid}
            for cid in dict.fromkeys(start.candidate_id for start in problem.starts)
        ]
    rows = [
        {"formationId": name, "candidateId": start.candidate_id}
        for name, start in zip(names, problem.starts, strict=True)
    ]
    if not problem.is_combined:
        return rows
    return [
        {
            "startId": row["formationId"],
            "formationIds": saved["formations"],
            "candidateId": row["candidateId"],
        }
        for row, saved in zip(rows, problem.method.settings["starts"], strict=True)
    ]


def status_payload(store: SqliteSearchStore, *, include_trials: bool = False) -> dict:
    problem = store.load_problem()
    rounds = []
    saved_rounds = store.rounds()
    requests = defaultdict(list)
    for request in store.requests():
        requests[request.round_number].append(request)
    submitted = confirmation_submitted = 0
    for round_ in saved_rounds:
        with store.open_evaluation(round_.evaluation_id) as repo:
            plan = repo.load_plan()
            with repo.read_transaction():
                counters = repo.counters()
                sessions = repo.sessions()
                completed = defaultdict(list)
                if include_trials and round_.status == "OPEN":
                    for result in repo.results():
                        completed[result.case_id].append(result.run_index)
            if sessions:
                last_reason = sessions[-1].stop_reason
                if last_reason is None:
                    last_reason = "RUNNING" if repo.is_running() else "INTERRUPTED"
            else:
                last_reason = None
        rows = []
        for request in requests[round_.round_number]:
            row = {
                "candidateId": request.candidate_id,
                "caseId": request.case_id,
                "plannedRuns": len(request.run_indices),
            }
            if include_trials:
                row.update(
                    {
                        "runIndices": request.run_indices,
                        "completedRunIndices": (
                            request.completed
                            if request.completed is not None
                            else sorted(completed[request.case_id])
                        ),
                    }
                )
            rows.append(row)
        rounds.append(
            {
                "roundNumber": round_.round_number,
                "roundId": round_.submission_id,
                "evaluationId": round_.evaluation_id,
                "status": round_.status,
                "seed": plan.seed,
                "plannedRuns": counters.planned_runs,
                "completedRuns": counters.completed_trials,
                "submittedRuns": counters.submitted_runs,
                "requests": rows,
                "evaluationStopReason": round_.evaluation_stop_reason or last_reason,
            }
        )
        submitted += counters.submitted_runs
        if plan.seed == problem.method.settings.get("trials", {}).get("confirmationSeed"):
            confirmation_submitted += counters.submitted_runs
    total = problem.execution.budget.max_submitted_runs
    starts = list(dict.fromkeys(candidate.candidate_id for candidate in problem.starts))
    reserve = confirmation_reserve(problem, len(starts), confirmation_submitted)
    return {
        "searchId": store.search_id(),
        "searchDir": str(store.directory.resolve()),
        "initialCandidates": _initial_candidates(problem),
        "candidateCount": len(saved_candidates(store)),
        "rejectedProposals": [
            {"step": item.step, "candidateId": item.candidate_id, "problems": item.problems}
            for item in [p for p in store.proposals() if not p.accepted][-10:]
        ],
        "budget": {
            "total": total,
            "submitted": submitted,
            "remaining": max(0, total - submitted),
            "reservedForConfirmation": reserve,
            "availableForScreening": max(0, total - submitted - reserve),
        },
        "rounds": rounds,
        # `search round --until-separated` が途中で落とした候補。
        "stoppedCandidates": stopped_candidates(store),
        "openRound": next((row for row in rounds if row["status"] == "OPEN"), None),
        "warnings": [*problem.provenance.warnings, *start_label_problems(store)],
    }
