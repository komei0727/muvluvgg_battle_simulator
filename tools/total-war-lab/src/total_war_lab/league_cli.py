"""立案AI同士を同じ条件で対戦させ、手順と知識を見直すCLI。"""

from __future__ import annotations

from enum import StrEnum
from pathlib import Path
from typing import Annotated

import typer
from rich.console import Console

from mlgg_lab_common.api.contracts import MAX_RUN_INDEX
from mlgg_lab_common.cli.commands import (
    EXIT_INTERRUPTED,
    TargetOpt,
    exit_code_for,
    progress_line,
)
from mlgg_lab_common.cli.search_commands import (
    SEARCH_ERRORS,
    AccessKey,
    ShowFormat,
    abort,
    emit,
)
from mlgg_lab_common.evaluation.runner import EvaluationBusyError, RequestProgress, StopReason
from mlgg_lab_common.interactive.settings import config_path
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.workspace import default_total_war_leagues_dir

from .grids import print_grid
from .league_config import load_league_config
from .league_report import compare_participants, league_report
from .league_review import history, load_review, review_document, write_review
from .league_scoring import Scoring
from .league_store import League, create_league
from .league_tables import comparison_grid, history_grid, print_league, render_league
from .search_cli import ResultOption, SideOption, TimelineOption, TurnsOption, asked_turns
from .search_config import load_search_config
from .search_inspect import PlayedBattles, inspect_trials
from .search_inspect_table import print_battle

app = typer.Typer(help="立案AI同士を同じ条件で対戦させ、立案の手順と知識を見直す")


class ReportFormat(StrEnum):
    TABLE = "table"
    MARKDOWN = "markdown"
    JSON = "json"


LeagueDir = Annotated[Path, typer.Argument(help="league init が返した leagueDir")]


@app.command("init")
def init_command(
    config: Annotated[Path, typer.Argument(help="対戦の設定 YAML")],
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """条件を確定し、回と参加者ごとに探索を1つずつ作る。違ってよいのは所持・育成だけ。"""
    try:
        settings = load_league_config(config)
        # 接続先はどの回も同じでなければならず、違えば作る前に断る。
        search = load_search_config(config_path(config.resolve().parent, settings.rounds[0].search))
        catalog = search.execution.api.fetch_catalog(access_key=access_key, target=target)
        emit(create_league(config, settings, catalog).status())
    except SEARCH_ERRORS as error:
        abort(error)


@app.command("status")
def status_command(directory: LeagueDir) -> None:
    """探索の場所・手引き・使った戦闘の数・提出の有無をJSONで返す。案の中身は出さない。"""
    try:
        emit(League(directory).status())
    except SEARCH_ERRORS as error:
        abort(error)


@app.command("submit")
def submit_command(
    directory: LeagueDir,
    round_id: Annotated[str, typer.Option("--round", help="回の id")],
    participant: Annotated[str, typer.Option(help="参加者の id")],
    candidate: Annotated[str, typer.Option(help="出す案の candidateId かラベル")],
    reason: Annotated[
        str | None,
        typer.Option(help="案のねらいと、頼った知識。採点が終わるまでどのコマンドも出さない"),
    ] = None,
    replace: Annotated[
        bool, typer.Option("--replace", help="提出済みの案を差し替える。採点を始めるまで")
    ] = False,
) -> None:
    """自分の探索から案を1つ提出する。提出した案の中身は、ほかの参加者に見えないように出さない。"""
    try:
        league = League(directory)
        found = league.submit(round_id, participant, candidate, reason=reason, replace=replace)
        emit(
            {
                "round": found.round,
                "participant": found.participant,
                "submittedBattles": found.submitted_battles,
                "budget": league.round(round_id).budget,
                "waiting": league.waiting(),
            }
        )
    except SEARCH_ERRORS as error:
        abort(error)


@app.command("score")
def score_command(
    directory: LeagueDir,
    dry_run: Annotated[
        bool, typer.Option("--dry-run", help="要る戦闘の数だけを出す。APIは呼ばない")
    ] = False,
    new_scoring: Annotated[
        bool,
        typer.Option(
            "--new-scoring",
            help="版が変わったか、送信数の上限で止まったとき、新しい seed で採点し直す",
        ),
    ] = False,
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """全員の案を、立案に使っていない seed で総当たりさせる。止まったら同じコマンドで続ける。"""
    console = Console(stderr=True)

    def show_progress(progress: RequestProgress) -> None:
        console.print(progress_line(progress), markup=False)

    try:
        league = League(directory)
        scoring = Scoring(league)
        if dry_run:
            console.print(f"採点に {scoring.needed()} 戦が要る", markup=False)
            return
        settings = scoring.settings()
        if scoring.latest is None or new_scoring:
            catalog = settings.fetch_catalog(access_key=access_key, target=target)
            planned = league.record.catalog_revision
            if catalog.catalog_revision != planned and not new_scoring:
                raise ConfigError(
                    f"立案のときと Catalog の版が違う（{planned} → {catalog.catalog_revision}）。"
                    "このまま採点するなら --new-scoring を付ける"
                )
            scoring.start(catalog)
        with settings.http_client(access_key=access_key, target=target) as transport:
            reason, detail = scoring.run(transport, target=target, on_progress=show_progress)
    except KeyboardInterrupt:
        console.print("中断した。結果は残っている。同じコマンドで続きから進む", markup=False)
        raise typer.Exit(EXIT_INTERRUPTED) from None
    except (*SEARCH_ERRORS, EvaluationBusyError) as error:
        abort(error)
    if reason is StopReason.COMPLETED:
        console.print("採点が終わった。league show で結果を出す", markup=False)
        return
    again = reason in (StopReason.ENVIRONMENT_MISMATCH, StopReason.BUDGET_EXHAUSTED)
    console.print(
        f"停止理由: {reason.value}"
        + (f"（{detail}）" if detail else "")
        + (
            "。--new-scoring を付けて採点し直す"
            if again
            else "。結果は残っている。同じコマンドで続きから進む"
        ),
        markup=False,
    )
    raise typer.Exit(exit_code_for(reason))


@app.command("show")
def show_command(
    directory: LeagueDir,
    output_format: Annotated[
        ReportFormat, typer.Option("--format", help="table / markdown / json")
    ] = ReportFormat.TABLE,
) -> None:
    """順位・作戦ごとの成績・対戦表・負け越した対戦・案のねらいを出す。APIは呼ばない。"""
    try:
        document = league_report(Scoring(League(directory)).scores())
    except SEARCH_ERRORS as error:
        abort(error)
    if output_format is ReportFormat.JSON:
        emit(document)
    elif output_format is ReportFormat.MARKDOWN:
        typer.echo(render_league(document))
    else:
        print_league(document, Console())


@app.command("compare")
def compare_command(
    directory: LeagueDir,
    before: Annotated[str, typer.Option(help="変更前の手順で立案した参加者の id")],
    after: Annotated[str, typer.Option(help="変更後の手順で立案した参加者の id")],
    output_format: Annotated[ShowFormat, typer.Option("--format")] = ShowFormat.TABLE,
) -> None:
    """同じ条件で立案した2人の成績の差を出す。手引きを変えて良くなったかを判定する。"""
    try:
        found = compare_participants(Scoring(League(directory)).scores(), before, after)
    except SEARCH_ERRORS as error:
        abort(error)
    if output_format is ShowFormat.JSON:
        emit(found)
    else:
        print_grid(Console(), comparison_grid(found))


@app.command("inspect")
def inspect_command(
    directory: LeagueDir,
    round_id: Annotated[str, typer.Option("--round", help="回の id")],
    participant: Annotated[str, typer.Option(help="詳しく見る参加者の id")],
    opponent: Annotated[
        str | None, typer.Option(help="相手の参加者の id。省くと、最も苦手な相手")
    ] = None,
    side: Annotated[
        SideOption | None, typer.Option(help="自分がついた陣営。省くと両方から選ぶ")
    ] = None,
    result: Annotated[ResultOption | None, typer.Option(help="この結果の試合だけから選ぶ")] = None,
    run_index: Annotated[
        int | None,
        typer.Option(min=0, max=MAX_RUN_INDEX, help="この試行番号の試合を再生する"),
    ] = None,
    timeline: TimelineOption = False,
    turns: TurnsOption = None,
    output_format: Annotated[ShowFormat, typer.Option("--format")] = ShowFormat.TABLE,
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """採点の代表的な試合を再生し、どの編成がどこで倒れ、何が残ったかを出す。"""
    try:
        shown = asked_turns(timeline, turns)
        league = League(directory)
        league.seat(participant)
        scores = Scoring(league).scores()
        played = scores.round(round_id)
        found = {"round": round_id, "participant": participant, "phase": "scoring"}
        found |= inspect_trials(
            PlayedBattles(
                f"{round_id} の {participant} には",
                played.objective(participant),
                played.matchups(participant),
                played.trials[participant],
                scores.directory,
            ),
            opponent=opponent,
            side=None if side is None else side.name,
            result=None if result is None else result.name,
            run_index=run_index,
            timeline=shown,
            access_key=access_key,
            target=target,
        )
    except SEARCH_ERRORS as error:
        abort(error)
    if output_format is ShowFormat.JSON:
        emit(found)
    else:
        print_battle(found, participant)


@app.command("review")
def review_command(
    directory: LeagueDir,
    review: Annotated[Path, typer.Argument(help="項目ごとの検証と更新案を書いた YAML")],
) -> None:
    """検証と更新案に、根拠の対戦の勝率を添えて記録する。知識のファイルは書き換えない。"""
    try:
        league = League(directory)
        document = review_document(Scoring(league).scores(), load_review(review))
        path = write_review(league.directory, document)
    except SEARCH_ERRORS as error:
        abort(error)
    emit(document)
    typer.echo(f"更新案: {path}。利用者が承認するまで、知識へ反映しない", err=True)


@app.command("history")
def history_command(
    leagues_dir: Annotated[
        Path | None, typer.Option(help="対戦の置き場所。既定は tools/data/leagues/")
    ] = None,
    guide: Annotated[
        Path | None,
        typer.Option(help="今の手引き。書くと、まだ確かめていない項目も調べる"),
    ] = None,
    output_format: Annotated[ShowFormat, typer.Option("--format")] = ShowFormat.TABLE,
) -> None:
    """全部の対戦の検証を、知識の項目ごとに集める。外れた項目を見つける。"""
    try:
        root = leagues_dir or default_total_war_leagues_dir()
        if root is None:
            raise ConfigError(
                "tools/ の uv workspace の外で実行している。--leagues-dir で場所を指定する"
            )
        found = history(root, guide)
    except SEARCH_ERRORS as error:
        abort(error)
    if output_format is ShowFormat.JSON:
        emit(found)
    elif found["items"]:
        print_grid(Console(), history_grid(found))
    else:
        typer.echo("検証の記録は無い。league review で残す")
