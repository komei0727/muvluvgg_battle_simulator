"""総力戦の対話型探索を操作するCLI。コマンドの本体は `mlgg_lab_common.cli.search_commands`。"""

from __future__ import annotations

import json
import sys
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
    ShortOption,
    ShowFormat,
    abort,
    check_short,
    emit,
    register_search_commands,
)
from mlgg_lab_common.experiments.layout import open_search
from mlgg_lab_common.experiments.search_store import SqliteSearchStore
from mlgg_lab_common.inputs.effect_texts import EffectTexts
from mlgg_lab_common.inputs.source_texts import SourceTextError
from mlgg_lab_common.interactive.labels import (
    candidate_name,
    ensure_start_labels,
    labels_by_candidate,
    resolve_candidates,
)
from mlgg_lab_common.interactive.rounds import saved_candidates
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.search.candidate import CombinedCandidate

from .search_answer import import_answer
from .search_brief import BriefRequest, write_brief
from .search_comparison import compare_phase, print_comparison
from .search_config import load_search_config, plan_search_config
from .search_inspect import inspect_battle
from .search_inspect_table import print_battle
from .search_objective import WIN_RATE_TABLE
from .search_profile import TOTAL_WAR_PROFILE
from .search_report import render_section
from .search_short_table import print_short_comparison
from .search_space import FORMAT
from .search_timeline import Turns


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


TimelineOption = Annotated[
    bool, typer.Option("--timeline", help="行動順・スキル・PS・ダメージの流れも出す")
]
TurnsOption = Annotated[
    str | None,
    typer.Option(help="流れを出すターン。2 か 1-3 の形で、--timeline も兼ねる。0 は戦闘開始時"),
]


def asked_turns(timeline: bool, turns: str | None) -> Turns | None:
    """流れを出すターン。頼まれていなければ `None`。"""
    if turns is not None:
        return Turns.parse(turns)
    return Turns() if timeline else None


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
        print_short=print_short_comparison,
    ),
)


@app.command("brief")
def brief_command(
    directory: Directory,
    parent: Annotated[
        str, typer.Option(help="案の親にする candidateId かラベル。編成の数と体数・件数を合わせる")
    ],
    output: Annotated[Path, typer.Option(help="依頼文を書き出す Markdown のファイル")],
    count: Annotated[int, typer.Option(min=1, help="頼む案の数")] = 3,
    strategy: Annotated[
        list[Path] | None, typer.Option(help="入れる作戦の Markdown。繰り返し指定可")
    ] = None,
    knowledge: Annotated[Path | None, typer.Option(help="入れる知識の Markdown")] = None,
    include_start: Annotated[
        bool, typer.Option("--include-start", help="親の編成を見せる")
    ] = False,
    include_opponents: Annotated[
        bool,
        typer.Option(
            "--include-opponents",
            help="予想した相手の編成を見せる。ほかの参加者の情報なので、渡してよい相手にだけ使う",
        ),
    ] = False,
    effects: Annotated[
        bool, typer.Option("--effects/--no-effects", help="スキルとメモリーの説明を載せる")
    ] = True,
    raw_dir: Annotated[
        Path | None, typer.Option(help="説明の原文（raw/）の場所。省くとリポジトリ直下")
    ] = None,
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """コマンドを動かせないAIへ渡す、立案の依頼文を書き出す。相手の id は書かない。"""
    try:
        texts = _effect_texts(raw_dir) if effects else None
        with open_total_war_search(directory) as store:
            [parent_id] = resolve_candidates(store, [parent])
            problem = store.load_problem()
            candidate = saved_candidates(store)[parent_id]
        assert isinstance(candidate, CombinedCandidate)
        settings = problem.execution.api
        catalog = settings.fetch_catalog(access_key=access_key, target=target)
        # 違う版の効果や能力値で案を作らせると、評価と食い違う。
        settings.pinned_to(catalog)
        with settings.reading_transport(access_key=access_key, target=target) as transport:
            brief = write_brief(
                problem,
                candidate,
                BriefRequest(
                    count=count,
                    include_start=include_start,
                    include_opponents=include_opponents,
                    strategies=strategy or (),
                    knowledge=knowledge,
                ),
                catalog,
                texts,
                transport,
            )
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(brief.text, encoding="utf-8")
        emit(
            {
                "brief": str(output),
                "characters": len(brief.text),
                "includes": brief.includes,
                "warnings": brief.warnings,
            }
        )
    except SEARCH_ERRORS as error:
        abort(error)


@app.command("import")
def import_command(
    directory: Directory,
    answer: Annotated[
        str, typer.Argument(help="AIの返答を貼り付けたテキストファイル。- は標準入力")
    ],
    parent: Annotated[str, typer.Option(help="search brief に渡したのと同じ candidateId かラベル")],
    proposals_out: Annotated[
        Path, typer.Option(help="誤りの無い案を書き出す JSON。search try に渡せる")
    ],
    label_prefix: Annotated[
        str, typer.Option(help="案のラベルの頭に付ける文字。複数のAIの案を見分けるときに使う")
    ] = "",
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """AIの返答にある案を調べ、変更案のファイルにする。登録も試行の送信もしない。"""
    try:
        text = sys.stdin.read() if answer == "-" else Path(answer).read_text(encoding="utf-8")
        with open_total_war_search(directory) as store:
            settings = store.load_problem().execution.api
            catalog = settings.fetch_catalog(access_key=access_key, target=target)
            found = import_answer(store, catalog, text, parent, label_prefix=label_prefix)
        proposals_out.parent.mkdir(parents=True, exist_ok=True)
        document = json.dumps(found.proposals, ensure_ascii=False, indent=2)
        proposals_out.write_text(document + "\n", encoding="utf-8")
        emit({"plans": found.plans, "proposals": str(proposals_out)})
        if any(plan["status"] == "REJECTED" for plan in found.plans):
            raise typer.Exit(1)
    except SEARCH_ERRORS as error:
        abort(error)


def _effect_texts(raw_dir: Path | None) -> dict[str, EffectTexts]:
    try:
        return {kind: EffectTexts.load(raw_dir, kind) for kind in ("units", "memories")}
    except SourceTextError as error:
        raise ConfigError(f"{error}。説明を載せないなら --no-effects を付ける") from error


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
    short: ShortOption = False,
    output_format: Annotated[ShowFormat, typer.Option("--format")] = ShowFormat.TABLE,
) -> None:
    """相手・陣営・試行番号をそろえて、勝率の差を比べる。APIは呼ばない。"""
    try:
        check_short(short, output_format, print_short_comparison)
        with open_total_war_search(directory) as store:
            baseline_id, *candidate_ids = resolve_candidates(store, [baseline, *(candidate or [])])
            comparison = compare_phase(store, baseline_id, candidate_ids, phase.value)
        if output_format is ShowFormat.JSON:
            emit(comparison.result)
        elif short:
            print_short_comparison(comparison)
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
    timeline: TimelineOption = False,
    turns: TurnsOption = None,
    phase: Annotated[PhaseOption, typer.Option()] = PhaseOption.SCREENING,
    output_format: Annotated[ShowFormat, typer.Option("--format")] = ShowFormat.TABLE,
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """代表的な試合を再生し、どの編成がどこで倒れ、何が残ったかを出す。"""
    try:
        shown = asked_turns(timeline, turns)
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
                timeline=shown,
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
