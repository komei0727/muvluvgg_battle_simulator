"""`search export-formation`: 候補を編成ライブラリへ書き出すコマンド。"""

from __future__ import annotations

from collections.abc import Callable
from contextlib import AbstractContextManager
from pathlib import Path
from typing import Annotated

import typer

from ..experiments.search_store import SqliteSearchStore
from ..inputs.library import formation_path
from ..interactive.export_formation import (
    check_formation_id,
    compare_with_existing,
    export_candidate,
    write_formations,
)
from ..models import ConfigError
from ..workspace import default_formations_dir
from .search_commands import SEARCH_ERRORS, Directory, abort, emit


def register_export_command(
    app: typer.Typer,
    open_search: Callable[[Path], AbstractContextManager[SqliteSearchStore]],
    *,
    command: str,
    contest: str,
) -> None:
    """`command` はラボのコマンド名、`contest` は編成に出撃順の付く形式の呼び名。"""

    @app.command("export-formation")
    def export_formation_command(
        directory: Directory,
        candidate: Annotated[str, typer.Argument(help="書き出す candidateId かラベル")],
        formation_id: Annotated[
            str,
            typer.Option(
                "--as",
                help="編成ID（ファイル名。探索の starts に書く名前）。"
                "編成に出撃順がある探索では番号を付け、編成ごとに <ID>-1.yaml から書く",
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
            with open_search(directory) as store:
                combined = store.load_problem().is_combined
                export = export_candidate(
                    store, candidate, formation_id, note, command=command, contest=contest
                )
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
