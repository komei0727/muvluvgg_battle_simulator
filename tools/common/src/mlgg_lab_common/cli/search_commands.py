"""探索コマンドの共通部。

`search` の `init`・`candidates`・`propose`・`plan`・`round`・`try`・`resume`・`status`・`label` を
持つ。

ラボは形式ごとに違う部分（`SearchLab`）だけを渡す。形式に固有のコマンドは、同じ `app` へラボが
足す。
"""

# コマンドの引数の型はラボの選択肢（`SearchLab.kinds`）から作るので、注釈を文字列にしない。

import json
import re
import sys
from collections.abc import Callable
from contextlib import AbstractContextManager
from dataclasses import dataclass
from enum import StrEnum
from itertools import islice
from pathlib import Path
from typing import Annotated, Any, NoReturn, Protocol

import typer
from pydantic import ValidationError

from ..api.client import EvaluationTransport
from ..api.contracts import MAX_RUN_INDEX
from ..api.preview import PreviewApiError
from ..evaluation.models import ApiConnection
from ..evaluation.plan import PlanError
from ..experiments.layout import create_search
from ..experiments.search_store import SearchBusyError, SearchStorageError, SqliteSearchStore
from ..inputs.catalog import Catalog, LabApiError
from ..inputs.player_data import PlayerDataError
from ..interactive.execute import RoundOptions, execute_round, resolve_round, status_payload
from ..interactive.labels import ensure_start_labels, labels_by_candidate, resolve_candidates
from ..interactive.plan import PlanSettings, plan_search
from ..interactive.profile import SearchProfile
from ..interactive.propose import ProposeRequest, parse_propose_requests, propose
from ..interactive.rounds import (
    ROUND_ID_PATTERN,
    RejectionSummary,
    RoundInput,
    enumerate_candidates,
    interactive_method,
    parse_round,
    saved_candidates,
)
from ..interactive.try_candidates import TrySettings, try_candidates
from ..models import ConfigError
from ..search.candidate import CombinedCandidate, SearchCandidate, dump_candidate, effective_gears
from ..search.method import IncompatibleMethodError
from ..search.operations import OperationError
from ..search.problem import MethodBinding, SearchProblem, SearchProblemError
from .commands import ACCESS_KEY_ENV, TargetOpt
from .search_plan_table import SearchTableFormat, print_search_plan
from .search_try_table import print_try

AccessKey = Annotated[str | None, typer.Option("--access-key", envvar=ACCESS_KEY_ENV)]
Directory = Annotated[Path, typer.Argument(help="search init が返した searchDir")]
RequestCap = Annotated[
    int,
    typer.Option(min=1, help="HTTPリクエストあたりの試行数上限。保存済みAPI上限も適用"),
]
RequestLimit = Annotated[int | None, typer.Option(min=1, help="この実行で送信するリクエスト数上限")]
ShortOption = Annotated[
    bool, typer.Option("--short", help="比較を1案1行の表に縮める（総力戦の探索だけ）")
]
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
    PlayerDataError,
)


class ShowFormat(StrEnum):
    TABLE = "table"
    JSON = "json"


class PhaseOption(StrEnum):
    SCREENING = "screening"
    CONFIRMATION = "confirmation"


class SearchPlan(Protocol):
    @property
    def problem(self) -> SearchProblem: ...
    @property
    def searches_dir(self) -> Path: ...


def _nothing_to_check(problem: SearchProblem, transport: EvaluationTransport) -> list[str]:
    return []


def _listing_allowed(problem: SearchProblem) -> None:
    return None


@dataclass(frozen=True)
class SearchLab:
    """探索コマンドのうち、ラボごとに違う部分。"""

    profile: SearchProfile
    # 探索を開き、終わったら閉じる。ラボの扱わない形式の探索は開かない。
    open: Callable[[Path], AbstractContextManager[SqliteSearchStore]]
    # 設定から探索問題を確定する。
    plan: Callable[[Path, MethodBinding, Catalog], SearchPlan]
    # 設定に書いた評価APIの接続先。
    connection: Callable[[Path], ApiConnection]
    # `candidates --kind` で列挙できる変更の種類。
    kinds: type[StrEnum]
    # 変更を有効にする設定の項目。案を1つも作れなかった理由に書く。
    change_settings: str
    table: SearchTableFormat
    # `SearchProfile.compare` の結果を表にする。
    print_comparison: Callable[[Any], None]
    # 同じ結果を1案1行に縮めた表。持たないラボでは `--short` を断る。
    print_short: Callable[[Any], None] | None = None
    # 作る前に API へ聞いて確かめること。戻り値は探索に残す注意。
    check_new: Callable[[SearchProblem, EvaluationTransport], list[str]] = _nothing_to_check
    # 変更案の列挙に対応しない探索なら `ConfigError`。
    check_listing: Callable[[SearchProblem], None] = _listing_allowed


def emit(payload: dict) -> None:
    typer.echo(json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False))


def abort(error: Exception) -> NoReturn:
    typer.echo(str(error), err=True)
    raise typer.Exit(1)


def check_short(
    short: bool, output_format: ShowFormat, print_short: Callable[[Any], None] | None
) -> None:
    """`--short` を使えない組み合わせなら、試行を送る前に断る。"""
    if not short:
        return
    if output_format is ShowFormat.JSON:
        raise ConfigError("--short は表の縮め方なので、--format json と一緒に使えない")
    if print_short is None:
        raise ConfigError("--short は総力戦の探索だけで使える")


def register_search_commands(app: typer.Typer, lab: SearchLab) -> None:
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
            settings = lab.connection(config)
            catalog = settings.fetch_catalog(access_key=access_key, target=target)
            plan = lab.plan(config, interactive_method(lab.profile).binding(), catalog)
            with settings.reading_transport(access_key=access_key, target=target) as transport:
                plan.problem.provenance.warnings.extend(lab.check_new(plan.problem, transport))
            _, store = create_search(
                plan.searches_dir,
                plan.problem,
                lab.profile.adapter(plan.problem),
                search_id=search_id,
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
        kind: Annotated[lab.kinds | None, typer.Option(help="列挙する変更の種類")] = None,
        limit: Annotated[int, typer.Option(min=1)] = 50,
        offset: Annotated[int, typer.Option(min=0)] = 0,
    ) -> None:
        """登録済みの候補、または起点から作れる変更候補をJSONで返す。"""
        try:
            with lab.open(directory) as store:
                if (parent is None) != (kind is None):
                    raise ConfigError("--parent と --kind は両方指定する")
                registered = saved_candidates(store)
                problem = store.load_problem()
                if parent is None or kind is None:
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
                lab.check_listing(problem)
                [parent_id] = resolve_candidates(store, [parent])
                rejected = RejectionSummary()
                # 弾いた理由の内訳は全件を見ないと決まらないので、最後まで列挙する。
                valid = list(
                    enumerate_candidates(
                        problem,
                        lab.profile.adapter(problem),
                        lab.profile.changes,
                        registered[parent_id],
                        kind.value,
                        rejected,
                    )
                )
                emit(
                    {
                        "candidates": valid[offset : offset + limit],
                        "offset": offset,
                        "nextOffset": offset + limit if len(valid) > offset + limit else None,
                        "total": len(valid),
                        "rejected": rejected.dump(),
                        "notJudgedConstraints": [
                            result.dump()
                            for result in lab.profile.unjudged(
                                problem,
                                "開始時点のプレビューが要るため、ここでは絞っていない"
                                "（search propose で判定する）",
                            )
                        ],
                    }
                )
                if not valid and rejected.count:
                    top = "、".join(
                        f"{row['reason']}（{row['count']}件）"
                        for row in rejected.dump()["reasons"][:3]
                    )
                    print(f"0件。主な理由: {top}", file=sys.stderr)
                elif not valid:
                    # 弾いた案も無いのは、変更そのものを作れなかったとき（設定で無効・対象が無い）。
                    print(
                        f"0件。--kind {kind.value} の変更を1つも作れなかった"
                        f"（{lab.change_settings} の設定で無効か、親の候補に変えられる対象が無い）",
                        file=sys.stderr,
                    )
        except SEARCH_ERRORS as error:
            abort(error)

    @app.command()
    def status(
        directory: Directory,
        trials: Annotated[
            bool, typer.Option(help="候補ごとの要求済み・完了済み試行番号を含める")
        ] = False,
    ) -> None:
        """探索の候補・完了試行・送信予算・再開対象をJSONで返す。"""
        try:
            with lab.open(directory) as store:
                emit(status_payload(store, include_trials=trials))
        except SEARCH_ERRORS as error:
            abort(error)

    @app.command("round")
    def round_command(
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
                help="一次試行を8試行・16試行・runs試行に分けて送り、--baseline を下回ると"
                "分かった案（差の99%区間が0より下）を途中で落とす",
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
            command = parse_round(lab.profile.changes, raw)
            _execute(
                lab,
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
            typer.Option(
                min=1, max=MAX_RUN_INDEX + 1, help="1案の試行数。省くと trials.screeningRuns"
            ),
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
                requests = _read_proposals(lab, proposals)
            with lab.open(directory) as store:
                result = plan_search(
                    store,
                    lab.profile,
                    candidate or [],
                    requests,
                    PlanSettings(count, runs, finalists, confirmation_runs),
                )
            if output_format is ShowFormat.JSON:
                emit(result)
            else:
                print_search_plan(result, lab.table)
            if not result["fits"]:
                raise typer.Exit(1)
        except SEARCH_ERRORS as error:
            abort(error)

    @app.command("try")
    def try_command(
        directory: Directory,
        baseline: Annotated[str, typer.Option(help="比べる基準の candidateId かラベル")],
        round_id: Annotated[
            str, typer.Option(help="ラウンドの ID。中断した後の再実行でも同じにする")
        ],
        request: Annotated[
            str | None,
            typer.Argument(
                help="search propose と同じ形の変更案のJSONファイル。- は標準入力。"
                "--candidate だけで試すなら省く"
            ),
        ] = None,
        candidate: Annotated[
            list[str] | None,
            typer.Option(help="一緒に試す登録済みの candidateId かラベル。繰り返し指定可"),
        ] = None,
        runs: Annotated[
            int | None,
            typer.Option(
                min=1, max=MAX_RUN_INDEX + 1, help="1案の試行数。省くと trials.screeningRuns"
            ),
        ] = None,
        until_separated: Annotated[
            bool,
            typer.Option(
                "--until-separated",
                help="search round と同じく、基準を下回ると分かった案を途中で落とす",
            ),
        ] = False,
        skip_rejected: Annotated[
            bool, typer.Option("--skip-rejected", help="違反のある案を除いて進む")
        ] = False,
        dry_run: Annotated[
            bool, typer.Option("--dry-run", help="検証と見積もりまでを出し、何も保存しない")
        ] = False,
        finalists: Annotated[
            int | None, typer.Option(min=1, help="確認へ残す候補の数。省くと trials.finalists")
        ] = None,
        confirmation_runs: Annotated[
            int | None,
            typer.Option(
                min=1, max=MAX_RUN_INDEX + 1, help="確認の試行数。省くと trials.confirmationRuns"
            ),
        ] = None,
        max_runs_per_request: RequestCap = 80,
        max_requests: RequestLimit = None,
        short: ShortOption = False,
        output_format: Annotated[ShowFormat, typer.Option("--format")] = ShowFormat.TABLE,
        access_key: AccessKey = None,
        target: TargetOpt = None,
    ) -> None:
        """変更案の検証・見積もり・登録・一次試行・基準との比較を続けて行う。"""
        try:
            check_short(short, output_format, lab.print_short)
            if not re.fullmatch(ROUND_ID_PATTERN, round_id):
                raise ConfigError("--round-id は英数字で始まり、英数字・ピリオド・_・- で指定する")
            requests = [] if request is None else _read_proposals(lab, request)
            with lab.open(directory) as store:
                outcome = try_candidates(
                    store,
                    lab.profile,
                    requests,
                    TrySettings(
                        baseline=baseline,
                        candidates=candidate or (),
                        round_id=round_id,
                        plan=PlanSettings(0, runs, finalists, confirmation_runs),
                        until_separated=until_separated,
                        skip_rejected=skip_rejected,
                        dry_run=dry_run,
                    ),
                    RoundOptions(access_key, target, max_runs_per_request, max_requests),
                )
            if output_format is ShowFormat.JSON:
                emit(outcome.payload)
            else:
                print_comparison = lab.print_short if short else lab.print_comparison
                print_try(outcome, lab.table, print_comparison)
            if outcome.exit_code:
                raise typer.Exit(outcome.exit_code)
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
                lab,
                directory,
                access_key,
                max_runs_per_request,
                max_requests,
                close_partial=close_partial,
                target=target,
            )
        except SEARCH_ERRORS as error:
            abort(error)

    @app.command("propose")
    def propose_command(
        directory: Directory,
        request: Annotated[
            str, typer.Argument(help="変更案のJSONファイル（1件か配列）。- は標準入力")
        ],
        dry_run: Annotated[
            bool, typer.Option("--dry-run", help="検証と差分だけ返し、登録しない")
        ] = False,
        access_key: AccessKey = None,
        target: TargetOpt = None,
    ) -> None:
        """変更案を候補にする。違反・親との差分・評価済みかを返し、試行は送らない。"""
        try:
            requests = _read_proposals(lab, request)
            with lab.open(directory) as store:
                problem = store.load_problem()
                settings = problem.execution.api
                with settings.reading_transport(access_key=access_key, target=target) as transport:
                    judge = lab.profile.judge(problem, store, transport)
                    results = propose(store, lab.profile, requests, judge, dry_run=dry_run)
            emit({"dryRun": dry_run, "proposals": results})
            if any(entry["status"] == "REJECTED" for entry in results):
                raise typer.Exit(1)
        except SEARCH_ERRORS as error:
            abort(error)

    @app.command("label")
    def label_command(
        directory: Directory,
        candidate: Annotated[str, typer.Argument(help="ラベルを付ける candidateId かラベル")],
        label: Annotated[
            str, typer.Argument(help="付けるラベル。別の候補に付いていれば付け替える")
        ],
    ) -> None:
        """候補にラベルを付ける（付け替える）。"""
        try:
            with lab.open(directory) as store:
                [cid] = resolve_candidates(store, [candidate])
                store.set_label(label, cid)
                emit(
                    {"label": label, "candidateId": cid, "labels": labels_by_candidate(store)[cid]}
                )
        except SEARCH_ERRORS as error:
            abort(error)


def _effective_gears(problem: SearchProblem, candidate: SearchCandidate) -> list:
    """枠ごとの実際に送るギア。編成を並べる形式では、それを編成ごとに並べる。"""
    if isinstance(candidate, CombinedCandidate):
        return [_effective_gears(problem, formation) for formation in candidate.formations]
    return [
        [gear.model_dump(mode="json") for gear in effective_gears(problem, unit)]
        for unit in candidate.units
    ]


def _read_proposals(lab: SearchLab, path: str) -> list[ProposeRequest]:
    raw = sys.stdin.read() if path == "-" else Path(path).read_text(encoding="utf-8")
    return parse_propose_requests(lab.profile.changes, raw)


def _execute(
    lab: SearchLab,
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
    with lab.open(directory) as store:
        outcome = execute_round(
            store,
            lab.profile,
            None if command is None else resolve_round(store, command),
            RoundOptions(access_key, target, max_runs_per_request, max_requests),
            close_partial=close_partial,
            dry_run=dry_run,
            until_separated_from=until_separated_from,
        )
        emit(outcome.payload)
        if outcome.exit_code:
            raise typer.Exit(outcome.exit_code)
