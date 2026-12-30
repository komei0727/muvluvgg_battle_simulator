"""`search report`: 探索ディレクトリの `notes.md` の結果の節を書き直すコマンド。"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from contextlib import AbstractContextManager
from pathlib import Path
from typing import Annotated, Any

import typer

from ..experiments.search_store import SqliteSearchStore
from ..interactive.execute import status_payload
from ..interactive.labels import resolve_candidates
from ..interactive.notes_file import NOTES_FILE, write_section
from .search_commands import SEARCH_ERRORS, Directory, abort, emit

# 引数は、探索・`search status` の中身・基準の candidateId・比較の表に出す候補の数。
RenderSection = Callable[[SqliteSearchStore, Mapping[str, Any], str, int], str]


def register_report_command(
    app: typer.Typer,
    open_snapshot: Callable[[Path], AbstractContextManager[SqliteSearchStore]],
    render: RenderSection,
) -> None:
    """`open_snapshot` は探索の写しを開く（実行中の探索のファイルを変えない）。"""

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
            with open_snapshot(directory) as store:
                [baseline_id] = resolve_candidates(store, [baseline])
                section = render(store, status_payload(store), baseline_id, top)
            if dry_run:
                typer.echo(section, nl=False)
                return
            path = directory / NOTES_FILE
            status = write_section(path, section, title=f"探索 {directory.resolve().name}")
            emit({"path": str(path), "status": status})
        except SEARCH_ERRORS as error:
            abort(error)
