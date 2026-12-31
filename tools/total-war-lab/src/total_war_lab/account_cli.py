"""仮想アカウントを作るCLI。"""

from __future__ import annotations

from pathlib import Path
from typing import Annotated

import typer

from mlgg_lab_common.cli.commands import TargetOpt
from mlgg_lab_common.cli.search_commands import SEARCH_ERRORS, AccessKey, abort, emit
from mlgg_lab_common.interactive.settings import config_path
from mlgg_lab_common.models import ConfigError

from .account_config import load_accounts_config
from .account_files import summarize, write_accounts
from .accounts import generate_accounts

app = typer.Typer(help="仮想の所持・育成を持つアカウントを作る")


# コマンドが1つだけだと、typer は名前（`generate`）を省いた形にしてしまう。
@app.callback()
def account() -> None:
    """仮想の所持・育成を持つアカウントを作る"""


@app.command()
def generate(
    config: Annotated[Path, typer.Argument(help="仮想アカウントの設定 YAML")],
    only: Annotated[
        list[str] | None, typer.Option("--only", help="このidのアカウントだけを作る（複数可）")
    ] = None,
    dry_run: Annotated[
        bool, typer.Option("--dry-run", help="結果の概要だけを出し、ファイルを書かない")
    ] = False,
    access_key: AccessKey = None,
    target: TargetOpt = None,
) -> None:
    """設定と乱数の種から、所持の一覧と育成を作る。同じ設定とCatalogなら、同じ結果になる。"""
    try:
        settings = load_accounts_config(config)
        if only:
            if unknown := set(only) - {account.id for account in settings.accounts}:
                raise ConfigError(f"--only: accounts に無い: {', '.join(sorted(unknown))}")
            chosen = [account for account in settings.accounts if account.id in only]
            settings = settings.model_copy(update={"accounts": chosen})
        catalog = settings.api.fetch_catalog(access_key=access_key, target=target)
        accounts = generate_accounts(settings, catalog)
        found = [summarize(account) for account in accounts]
        if not dry_run:
            root = config_path(config.parent, settings.output.accounts_dir)
            for summary, directory in zip(found, write_accounts(root, accounts), strict=True):
                summary["accountDir"] = str(directory)
    except SEARCH_ERRORS as error:
        abort(error)
    emit(
        {
            "catalogRevision": catalog.catalog_revision,
            "asOf": accounts[0].as_of.isoformat(),
            "accounts": found,
        }
    )
