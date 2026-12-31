"""`exercise-lab` コマンド。育成情報・編成情報・Catalogの取り込みを補助し、
戦術演習・複合戦術演習を評価する。

    uv run exercise-lab import-draft local_storage/draft.json --out configs/formation.yaml
    uv run exercise-lab units --grep 純夏
    uv run exercise-lab evaluate exercise-lab/tests/fixtures/batch-evaluation.yaml
    uv run exercise-lab summarize data/evaluations/<evaluation-id>

評価コマンド（evaluate / resume / status / summarize / export）の通信・保存・再開・表示は
`mlgg_lab_common.cli` の共通部が持つ。

Catalogを引くコマンドの相手はローカルのdevサーバー（`apps/api/` で `mise run dev`）を
既定にする。アクセスキーを要する配備（本番）へは `--base-url` と `--access-key`
（または環境変数 `MLGG_LAB_ACCESS_KEY`）を渡す。
"""

from __future__ import annotations

import os
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Annotated, NoReturn

import typer
from rich.console import Console
from rich.markup import escape
from rich.table import Table

from mlgg_lab_common.cli import (
    CatalogFormat,
    LabCommands,
    register_evaluation_commands,
    register_lab_schema_command,
)
from mlgg_lab_common.cli.commands import AccessKeyOpt
from mlgg_lab_common.cli.table_output import print_unclipped
from mlgg_lab_common.inputs.catalog import (
    DEFAULT_BASE_URL,
    Catalog,
    CatalogClient,
    CatalogMemory,
    CatalogUnit,
    LabApiError,
    search_memories,
    search_units,
)
from mlgg_lab_common.inputs.draft import DraftError
from mlgg_lab_common.inputs.effect_texts import EffectTexts, named
from mlgg_lab_common.inputs.library import (
    FormationLibraryEntry,
    dump_formation_library_entry,
    list_formation_ids,
    load_formation_library_entry,
)
from mlgg_lab_common.inputs.player_data import (
    PlayerData,
    PlayerDataError,
    StoredUnitEnhancement,
    load_player_data,
    resolved_level,
)
from mlgg_lab_common.inputs.schema import FORMATION_LIBRARY_SCHEMA, SchemaFile, schema_name
from mlgg_lab_common.inputs.source_texts import SourceTextError
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.workspace import SCHEMA_DIR, default_formations_dir, default_schema_dir

from .analysis import ANALYZER
from .analysis_cli import compare, inspect
from .catalog_listing import described_conditions, pool_notes, unknown_value_errors
from .combined_analysis import ANALYZER as COMBINED_ANALYZER
from .combined_evaluation import FORMAT as COMBINED_FORMAT
from .combined_evaluation import plan_combined_exercise_evaluation
from .evaluation import FORMAT, plan_exercise_evaluation
from .inputs.exercise import dump_formation_config, load_exercise_draft
from .inputs.schema import (
    build_combined_match_json_schema,
    build_combined_proposals_json_schema,
    build_combined_search_json_schema,
    build_formation_json_schema,
    build_proposals_json_schema,
    build_search_json_schema,
)
from .search_cli import app as search_app
from .search_pool import PoolKind, SearchPool, load_search_pool

MATCH_SCHEMA = schema_name(FORMAT, "match")
SEARCH_SCHEMA = schema_name(FORMAT, "search")
SCHEMAS = (
    SchemaFile(name=MATCH_SCHEMA, label="編成定義YAML", build=build_formation_json_schema),
    SchemaFile(
        name=SEARCH_SCHEMA,
        label="探索の初期設定YAML（exercise-lab search）",
        build=build_search_json_schema,
    ),
    SchemaFile(
        name=schema_name(FORMAT, "proposals"),
        label="探索の変更案JSON（search try・propose など）",
        build=build_proposals_json_schema,
    ),
    SchemaFile(
        name=schema_name(COMBINED_FORMAT, "match"),
        label="複合戦術演習の対戦入力YAML",
        build=build_combined_match_json_schema,
    ),
    SchemaFile(
        name=schema_name(COMBINED_FORMAT, "search"),
        label="複合戦術演習の探索の初期設定YAML",
        build=build_combined_search_json_schema,
    ),
    SchemaFile(
        name=schema_name(COMBINED_FORMAT, "proposals"),
        label="複合戦術演習の探索の変更案JSON",
        build=build_combined_proposals_json_schema,
    ),
)

app = typer.Typer(
    add_completion=False,
    help="育成情報・編成情報・Catalogの取り込みと、戦術演習・複合戦術演習の評価・集計・出力",
)
console = Console()
error_console = Console(stderr=True)


@app.callback()
def main() -> None:
    """常にサブコマンド形式（`exercise-lab units ...`）を保つために置く。

    typerはコマンドが1つだけのときトップレベルへ畳み込み、`exercise-lab <引数>` になる。
    コマンドの増減で呼び出し方が変わると、それまでの手順・スクリプトが黙って壊れる。
    """


@app.command("import-draft")
def import_draft(
    draft_path: Annotated[
        Path,
        typer.Argument(help="localStorage `mlgg:last-draft:exercise` のJSON", exists=True),
    ],
    out: Annotated[
        Path | None, typer.Option("--out", "-o", help="出力先。省略時は標準出力")
    ] = None,
    library: Annotated[
        bool,
        typer.Option(
            "--library", help="編成ライブラリ形式（data/inputs/formations/<id>.yaml）で出す"
        ),
    ] = False,
    note: Annotated[
        str | None,
        typer.Option("--note", help="編成ライブラリの note（この編成を組んだ意図・狙い）"),
    ] = None,
) -> None:
    """UIで組んだ演習編成を編成定義YAMLへ変換する。IDの転記を不要にする入口。

    `--library` を付けると、敵を含まない編成ライブラリ1件分（`units` +
    `memoryDefinitionIds`）を出す。`tools/data/inputs/formations/<id>.yaml` として保存すれば、
    `exercise-lab formations` にファイル名（ID）で載る。
    """
    if note is not None and not library:
        _abort("--note には --library が要る（note は編成ライブラリだけが持つ項目）")
    try:
        config = load_exercise_draft(draft_path)
    except DraftError as error:
        _abort(str(error))
    if library:
        entry = FormationLibraryEntry(
            note=note,
            units=config.ally.units,
            memory_definition_ids=config.ally.memory_definition_ids,
        )
        document = _IMPORTED_LIBRARY_HEADER.format(
            source=draft_path.name,
            schema=_schema_path(out, FORMATION_LIBRARY_SCHEMA, recommended_depth=3),
        ) + dump_formation_library_entry(entry)
    else:
        document = _IMPORTED_HEADER.format(
            source=draft_path.name, schema=_schema_path(out, MATCH_SCHEMA, recommended_depth=2)
        ) + dump_formation_config(config)
    if out is None:
        # 標準出力へはヘッダーごと出す。リダイレクトしてもそのまま使える。
        print(document, end="")
        return
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(document, encoding="utf-8")
    if library:
        console.print(
            f"[bold]{out}[/] を書き出した（味方{len(config.ally.units)}体 /"
            f" メモリー{len(config.ally.memory_definition_ids)}件）。"
            f" tools/data/inputs/formations/ 配下へ置けば `exercise-lab formations` にIDで載る"
        )
        return
    console.print(
        f"[bold]{out}[/] を書き出した（味方{len(config.ally.units)}体 /"
        f" メモリー{len(config.ally.memory_definition_ids)}件 /"
        f" 敵 {config.enemy.unit_definition_id}）"
    )


# 生成物であることと、育成状態がここに無いことをファイル自身に持たせる。
# 後から開いた人が「レベルが書いていない＝レベル200で評価される」と誤読しないため。
_IMPORTED_HEADER = """\
# {source} から `exercise-lab import-draft` で生成した編成定義。
#
# 育成状態（レベル・ギア・学園レベル）は含まない。育成値は手持ちデータ
# （localStorage `mlgg:player-data`）が正本で、読み込む側が未指定の項目へ適用する。
#
# エディタ補完を効かせるには `exercise-lab schema` でSchemaを生成したうえで、次の行の
# 先頭の `#` を1つ削る。パスは tools/.schema/ をこのファイルからの相対で指す
# （ファイルを動かしたら合わせ直す）。
#
# `# yaml-language-server:` はコメントではなく有効なディレクティブなので、
# 最初から効かせておくと、まだ生成していないSchemaを指してエディタが赤くなる。
## yaml-language-server: $schema={schema}

"""

_IMPORTED_LIBRARY_HEADER = """\
# {source} から `exercise-lab import-draft --library` で生成した編成ライブラリの1件。
#
# `tools/data/inputs/formations/<id>.yaml` として保存する（ファイル名がそのままID）。
# 敵・育成状態（レベル・ギア・学園レベル）は含まない——敵に依らない編成の
# 中身だけを持つ。
#
# エディタ補完を効かせるには `exercise-lab schema` でSchemaを生成したうえで、次の行の
# 先頭の `#` を1つ削る。パスは tools/.schema/ をこのファイルからの相対で指す。
## yaml-language-server: $schema={schema}

"""


def _schema_path(out: Path | None, name: str, *, recommended_depth: int) -> str:
    """書き出すファイルから `tools/.schema/<name>` への相対パス。

    workspace は出力先から上へ探し、見つからなければ（workspace の外へ書き出すとき）
    実行ディレクトリから探す。出力先が分からない（標準出力）か、どちらからも
    見つからなければ、推奨の置き場所から数えた深さ（編成ライブラリは
    `data/inputs/formations/` で3、編成定義は `<lab>/configs/` で2）を前提にする。
    """
    if out is not None:
        directory = out.resolve().parent
        schema_dir = default_schema_dir(directory) or default_schema_dir()
        if schema_dir is not None:
            return Path(os.path.relpath(schema_dir / name, directory)).as_posix()
    return "/".join([".."] * recommended_depth + [SCHEMA_DIR.as_posix(), name])


RawDirOpt = Annotated[
    Path | None,
    typer.Option(
        "--raw-dir",
        help="原文（units/・memories/）の置き場所。既定はリポジトリ直下の raw/（ローカル専用）",
    ),
]
TextOpt = Annotated[
    str | None, typer.Option("--text", help="効果文の部分一致（raw/ の原文を読む）")
]
DetailOpt = Annotated[bool, typer.Option("--detail", help="表の後に、raw/ の原文を出す")]
PoolOpt = Annotated[
    Path | None,
    typer.Option(
        "--pool",
        help="探索の設定ファイル。その探索プールにあるものだけに絞る",
        exists=True,
        dir_okay=False,
    ),
]


@app.command()
def units(
    grep: Annotated[
        str | None, typer.Option("--grep", help="ID・表示名・キャラクター名の部分一致")
    ] = None,
    category: Annotated[
        str | None,
        typer.Option("--category", help="PLAYABLE / EXERCISE_ENEMY / COMBINED_EXERCISE_ENEMY"),
    ] = None,
    attribute: Annotated[
        str | None,
        typer.Option(
            "--attribute", help="属性（SHY / CUTE / AGGRESSIVE / SMART / COMICAL / CLEVER）"
        ),
    ] = None,
    unit_type: Annotated[
        str | None, typer.Option("--type", help="タイプ（PHYSICAL / ENERGY / AGILE）")
    ] = None,
    role: Annotated[
        str | None,
        typer.Option(
            "--role", help="ロール（PHYSICAL_ATTACKER / EN_ATTACKER / TANK / SUPPORT / CONTROL）"
        ),
    ] = None,
    aptitude: Annotated[
        str | None,
        typer.Option("--aptitude", help="配置適性（FRONT / BACK）。両方に置けるものも含む"),
    ] = None,
    text: TextOpt = None,
    pool: PoolOpt = None,
    owned: Annotated[bool, typer.Option("--owned", help="手持ちのユニットだけに絞る")] = False,
    player_data: Annotated[
        Path | None,
        typer.Option(
            "--player-data",
            help="localStorage `mlgg:player-data` のJSON。レベルとギアの数を列に出す",
            exists=True,
        ),
    ] = None,
    detail: DetailOpt = False,
    raw_dir: RawDirOpt = None,
    as_yaml: Annotated[bool, typer.Option("--yaml", help="編成YAMLへ貼れる形で出す")] = False,
    base_url: Annotated[str, typer.Option("--base-url")] = DEFAULT_BASE_URL,
    access_key: AccessKeyOpt = None,
) -> None:
    """Catalog のユニットを検索してIDを引く。条件を複数書いたら、すべてを満たすものを出す。"""
    _reject_detail_with_yaml(detail, as_yaml)
    data = _player_data(owned, player_data)
    texts = _effect_texts(raw_dir, "units") if text is not None or detail else None
    search_pool = _search_pool(pool, "unitPool")
    catalog = _fetch_catalog(base_url, access_key)
    errors = unknown_value_errors(
        catalog, attribute=attribute, unit_type=unit_type, role=role, aptitude=aptitude
    )
    if errors:
        _abort("\n".join(errors))
    found = search_units(
        catalog,
        query=grep,
        category=category,
        owned_ids=set(data.units) if owned and data is not None else None,
        attribute=attribute,
        unit_type=unit_type,
        role=role,
        aptitude=aptitude,
        pool_ids=None if search_pool is None else set(search_pool.ids),
    )
    notes: list[str] = []
    if pool is not None and search_pool is not None:
        notes += pool_notes(pool, search_pool, [u.unit_definition_id for u in catalog.units])
    if texts is not None:
        notes += texts.missing_note(found)
        if text is not None:
            found = texts.matching(found, text)
    if as_yaml or not found:
        _print_notes(error_console, notes)
    _reject_no_match(
        found,
        {
            "--grep": grep,
            "--category": category,
            "--attribute": attribute,
            "--type": unit_type,
            "--role": role,
            "--aptitude": aptitude,
            "--text": text,
            "--pool": pool,
            "--owned": owned,
        },
    )
    if as_yaml:
        console.print(_units_yaml(found), highlight=False)
        return
    _print_units(found, catalog.catalog_revision, data, search_pool)
    _print_notes(console, notes)
    if detail and texts is not None:
        _print_details(found, texts)


@app.command()
def memories(
    grep: Annotated[str | None, typer.Option("--grep", help="ID・表示名の部分一致")] = None,
    text: TextOpt = None,
    pool: PoolOpt = None,
    detail: DetailOpt = False,
    raw_dir: RawDirOpt = None,
    as_yaml: Annotated[bool, typer.Option("--yaml", help="編成YAMLへ貼れる形で出す")] = False,
    base_url: Annotated[str, typer.Option("--base-url")] = DEFAULT_BASE_URL,
    access_key: AccessKeyOpt = None,
) -> None:
    """Catalog のメモリーを検索してIDを引く。条件を複数書いたら、すべてを満たすものを出す。"""
    _reject_detail_with_yaml(detail, as_yaml)
    texts = _effect_texts(raw_dir, "memories") if text is not None or detail else None
    search_pool = _search_pool(pool, "memoryPool")
    catalog = _fetch_catalog(base_url, access_key)
    found = search_memories(
        catalog, query=grep, pool_ids=None if search_pool is None else set(search_pool.ids)
    )
    notes: list[str] = []
    if pool is not None and search_pool is not None:
        notes += pool_notes(pool, search_pool, [m.memory_definition_id for m in catalog.memories])
    if texts is not None:
        notes += texts.missing_note(found)
        if text is not None:
            found = texts.matching(found, text)
    if as_yaml or not found:
        _print_notes(error_console, notes)
    _reject_no_match(found, {"--grep": grep, "--text": text, "--pool": pool})
    if as_yaml:
        console.print("\n".join(f"- {memory.memory_definition_id}" for memory in found))
        return
    table = Table(title=f"memories ({len(found)}) / catalogRevision {catalog.catalog_revision}")
    _add_id_column(table, "memoryDefinitionId", [m.memory_definition_id for m in found])
    table.add_column("displayName")
    by_formation = search_pool is not None and search_pool.differs_by_formation
    if by_formation:
        table.add_column("formations")
    for memory in found:
        row = [memory.memory_definition_id, memory.display_name]
        if search_pool is not None and by_formation:
            row.append(search_pool.formations_of(memory.memory_definition_id))
        table.add_row(*row)
    print_unclipped(console, table)
    _print_notes(console, notes)
    if detail and texts is not None:
        _print_details(found, texts)


@app.command()
def formations(
    grep: Annotated[str | None, typer.Option("--grep", help="IDの部分一致")] = None,
    formations_dir: Annotated[
        Path | None,
        typer.Option(
            "--formations-dir",
            help="編成ライブラリのディレクトリ。既定は tools/data/inputs/formations/",
        ),
    ] = None,
) -> None:
    """編成ライブラリ（`tools/data/inputs/formations/`）に登録済みの編成IDを一覧する。

    Catalogへは問い合わせない（ローカルのファイル一覧だけで完結する）。
    """
    if formations_dir is None:
        formations_dir = default_formations_dir()
    if formations_dir is None:
        _abort("tools/ の uv workspace の外で実行している。--formations-dir で場所を指定する")
    ids = list_formation_ids(formations_dir)
    if grep:
        ids = [formation_id for formation_id in ids if grep in formation_id]
    _reject_no_match(ids, {"--grep": grep})
    table = Table(title=f"formations ({len(ids)}) / {formations_dir}")
    _add_id_column(table, "id", ids)
    table.add_column("units", justify="right")
    table.add_column("memories", justify="right")
    # ギアを書いてあるユニットの数。書いてある分は手持ちデータより優先する。
    table.add_column("gears", justify="right")
    table.add_column("note")
    for formation_id in ids:
        try:
            spec = load_formation_library_entry(formations_dir, formation_id)
        except ConfigError as error:
            _abort(str(error))
        table.add_row(
            formation_id,
            str(len(spec.units)),
            str(len(spec.memory_definition_ids)),
            str(sum(unit.gears is not None for unit in spec.units) or "-"),
            spec.note or "-",
        )
    print_unclipped(console, table)


def _fetch_catalog(base_url: str, access_key: str | None) -> Catalog:
    with CatalogClient(base_url, access_key=access_key) as client:
        try:
            return client.fetch_catalog()
        except LabApiError as error:
            _abort(str(error))


def _player_data(owned: bool, player_data: Path | None) -> PlayerData | None:
    if player_data is None:
        if owned:
            _abort("--owned には --player-data が要る（手持ちの一覧はそのファイルにしかない）")
        return None
    try:
        return load_player_data(player_data)
    except PlayerDataError as error:
        _abort(str(error))


def _effect_texts(raw_dir: Path | None, kind: str) -> EffectTexts:
    try:
        return EffectTexts.load(raw_dir, kind)
    except SourceTextError as error:
        _abort(str(error))


def _search_pool(path: Path | None, kind: PoolKind) -> SearchPool | None:
    if path is None:
        return None
    try:
        return load_search_pool(path, kind)
    except ConfigError as error:
        _abort(str(error))


def _reject_detail_with_yaml(detail: bool, as_yaml: bool) -> None:
    if detail and as_yaml:
        _abort("--detail と --yaml は一緒に使えない（原文を混ぜるとYAMLとして貼れない）")


def _reject_no_match(found: Sequence[object], conditions: Mapping[str, object]) -> None:
    # 空の表を出して「該当なし」を読み取らせない。検索の絞り込みすぎは打ち間違いと
    # 見分けがつかないので、条件を添えて失敗させる。
    if not found:
        _abort(f"該当するものが無い（{described_conditions(conditions)}）")


def _print_notes(target: Console, notes: Sequence[str]) -> None:
    for note in notes:
        target.print(f"※ {note}", markup=False, highlight=False, soft_wrap=True)


def _print_details(found: Sequence[CatalogUnit | CatalogMemory], texts: EffectTexts) -> None:
    for entry in found:
        text = texts.of(entry)
        if text is None:
            continue
        # 原文は書いてあるとおりに出す（角括弧を書式と読ませず、行も折り返さない）。
        console.print(
            f"\n== {named(entry)} ==\n{text.body}", markup=False, highlight=False, soft_wrap=True
        )


def _print_units(
    found: Sequence[CatalogUnit],
    catalog_revision: str,
    data: PlayerData | None,
    pool: SearchPool | None,
) -> None:
    table = Table(title=f"units ({len(found)}) / catalogRevision {catalog_revision}")
    _add_id_column(table, "unitDefinitionId", [unit.unit_definition_id for unit in found])
    for column in ("displayName", "category", "attribute", "type", "role", "aptitudes"):
        table.add_column(column)
    if data is not None:
        table.add_column("level", justify="right")
        table.add_column("gears", justify="right")
    by_formation = pool is not None and pool.differs_by_formation
    if by_formation:
        table.add_column("formations")
    for unit in found:
        row = [
            unit.unit_definition_id,
            unit.display_name,
            unit.category,
            unit.attribute,
            unit.unit_type,
            unit.role,
            "/".join(unit.position_aptitudes),
        ]
        if data is not None:
            stored = data.units.get(unit.unit_definition_id)
            # 記録が無いことと、ギアを1つも着けていないことは別の状態である。
            row += (
                ["-", "記録なし"]
                if stored is None
                else [
                    _owned_level(stored, data),
                    str(sum(gear is not None for gear in stored.gears)),
                ]
            )
        if pool is not None and by_formation:
            row.append(pool.formations_of(unit.unit_definition_id))
        table.add_row(*row)
    print_unclipped(console, table)


def _owned_level(stored: StoredUnitEnhancement, data: PlayerData) -> str:
    """実効レベルを出す。リンク由来の値には`*`を付ける。

    表の用途は編成YAMLへ書き写すIDと値を引くことなので、個別に入力した値と
    リンクで一括指定された値を見分けられないと、リンクを外したときに戻る値を
    取り違える。
    """
    level = resolved_level(stored, data)
    return f"{level}*" if level != stored.level else str(level)


def _add_id_column(table: Table, header: str, values: Sequence[str]) -> None:
    """ID列は必ず1行へ収める。

    IDはこの表を出す目的そのもので、省略記号で切れても折り返されてもコピーできない。
    最長のIDぶんの幅を先に確保し、幅が足りないときは表示名の側を削らせる。
    """
    table.add_column(
        header, no_wrap=True, min_width=max((len(value) for value in values), default=len(header))
    )


# 貼り付けたときに枠が重複しないよう、前衛→後衛・column昇順で別々の枠を割り当てる。
# 6件を超えたら一巡させる（そこまで貼るなら手で直すことになる）。
_PLACEHOLDER_POSITIONS = [(row, column) for row in ("FRONT", "REAR") for column in (0, 1, 2)]


def _units_yaml(found: Sequence[CatalogUnit]) -> str:
    lines = ["# position は仮置き。実際の配置へ直す（結果に影響する）。"]
    for index, unit in enumerate(found):
        row, column = _PLACEHOLDER_POSITIONS[index % len(_PLACEHOLDER_POSITIONS)]
        lines.append(f"- unitDefinitionId: {unit.unit_definition_id}")
        lines.append(f"  position: {{ column: {column}, row: {row} }}")
    return "\n".join(lines)


def _abort(message: str) -> NoReturn:
    # 利用者の入力やパスを含むので、角括弧を書式と読ませず、途中で折り返さない。
    error_console.print(f"[red]error[/]: {escape(message)}", soft_wrap=True)
    raise typer.Exit(code=1)


LAB = LabCommands(
    name="exercise-lab",
    format=FORMAT,
    planner=plan_exercise_evaluation,
    analyzer=ANALYZER,
    catalog_formats=(
        CatalogFormat(
            format=COMBINED_FORMAT,
            planner=plan_combined_exercise_evaluation,
            analyzer=COMBINED_ANALYZER,
        ),
    ),
    schemas=SCHEMAS,
)
register_evaluation_commands(app, LAB)
register_lab_schema_command(app, LAB)
app.add_typer(search_app, name="search")
app.command()(compare)
app.command()(inspect)


if __name__ == "__main__":
    app()
