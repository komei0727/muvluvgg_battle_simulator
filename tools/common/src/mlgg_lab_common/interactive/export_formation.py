"""候補をギアの変更ごと編成ライブラリの1件にする（`search export-formation`）。

出撃順に並べた編成の候補は編成ごとに1件ずつにし、note に出撃順と組のIDを残す。

育成状態の正本は手持ちデータなので、書くギアは手持ちデータから再現できないものだけにする:
候補で変えたユニットと、探索の設定（`trainingOverrides`）でギアを補ったユニット、
出撃順に並べる形式で起点の編成にギアを書いたユニット（登場するすべての編成に書く）。レベル・
ランク・モジュール・学園レベルは書かない。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from pydantic import TypeAdapter, ValidationError

from ..experiments.search_store import SqliteSearchStore, check_label
from ..inputs.library import (
    FormationLibraryEntry,
    dump_formation_library_entry,
    formation_path,
    load_formation_library_entry,
)
from ..models import ConfigError, FormationUnitSpec
from ..search.candidate import (
    Candidate,
    CandidateUnit,
    CombinedCandidate,
    effective_gears,
)
from ..search.problem import SearchProblem
from .combined_settings import WRITTEN_GEARS_SETTING
from .labels import labels_by_candidate, resolve_candidates
from .rounds import saved_candidates
from .settings import FormationId

_HEADER = """\
# `{command} search export-formation` で書き出した編成ライブラリの1件。
# 出どころ: {source}
#
# gears を書いたユニットは、手持ちデータのギアの代わりにこのギアを使う。書いていない
# ユニットのギアと、全員のレベル・ランク・モジュール・学園レベルは手持ちデータに従う。
"""
_TRAINING_LABELS = {"level": "レベル", "rank": "ランク", "module": "モジュール"}


@dataclass(frozen=True)
class FormationFile:
    """編成ライブラリの1件。"""

    formation_id: str
    entry: FormationLibraryEntry
    # ファイルの中身（出どころのコメントを含む）。
    document: str

    def gear_unit_ids(self) -> list[str]:
        return [unit.unit_definition_id for unit in self.entry.units if unit.gears is not None]


@dataclass(frozen=True)
class CandidateExport:
    candidate_id: str
    labels: list[str]
    # 編成が複数なら出撃順。
    files: list[FormationFile]
    notes: list[str]


def check_formation_id(formation_id: str) -> None:
    """次の探索の `starts` に書けるIDか（ファイル名と、起点の候補のラベルになる）。"""
    try:
        TypeAdapter(FormationId).validate_python(formation_id)
    except ValidationError as error:
        raise ConfigError(
            f"--as {formation_id!r} は編成IDにできない（/ と \\ は使えない）"
        ) from error
    check_label(formation_id)


def export_candidate(
    store: SqliteSearchStore,
    reference: str,
    formation_id: str,
    note: str | None,
    *,
    command: str,
    contest: str,
) -> CandidateExport:
    """登録済みの候補から編成ライブラリの中身を作る。ファイルは書かない。

    出撃順に並べた編成の候補は編成ごとに分け、`formation_id` に出撃順の番号を付けたIDにする。
    `command` は書き出したラボのコマンド、`contest` は出撃順の付いた形式の呼び名（note に書く）。
    """
    problem = store.load_problem()
    [cid] = resolve_candidates(store, [reference])
    candidate = saved_candidates(store)[cid]
    labels = labels_by_candidate(store).get(cid, [])
    source = f"探索 {store.search_id()} の候補 {cid}" + (
        f"（{'・'.join(labels)}）" if labels else ""
    )
    formations: Sequence[Candidate]
    notes: list[str | None]
    if isinstance(candidate, CombinedCandidate):
        formations = candidate.formations
        ids = [f"{formation_id}-{number}" for number in range(1, len(formations) + 1)]
        placed = [
            f"{contest}の出撃順 {number}/{len(ids)}: {' → '.join(ids)}"
            for number in range(1, len(ids) + 1)
        ]
        notes = placed if note is None else [f"{note}（{place}）" for place in placed]
        sources = [f"{source}の編成{number}" for number in range(1, len(ids) + 1)]
    else:
        formations, ids, notes, sources = [candidate], [formation_id], [note], [source]
    return CandidateExport(
        candidate_id=cid,
        labels=labels,
        files=[
            _formation_file(problem, formation, command, *names)
            for formation, *names in zip(formations, ids, notes, sources, strict=True)
        ],
        notes=_notes(formations, _overrides(problem)),
    )


def _formation_file(
    problem: SearchProblem,
    formation: Candidate,
    command: str,
    formation_id: str,
    note: str | None,
    source: str,
) -> FormationFile:
    entry = FormationLibraryEntry(
        note=note,
        units=[
            FormationUnitSpec(
                unitDefinitionId=unit.unit_definition_id,
                position=unit.position,
                gears=effective_gears(problem, unit) if _needs_gears(problem, unit) else None,
            )
            for unit in formation.units
        ],
        memoryDefinitionIds=list(formation.memory_definition_ids),
    )
    document = (
        f"{_HEADER.format(command=command, source=source)}\n{dump_formation_library_entry(entry)}"
    )
    return FormationFile(formation_id, entry, document)


def _overrides(problem: SearchProblem) -> Mapping[str, Mapping[str, Any]]:
    return problem.method.settings.get("trainingOverrides", {})


def _needs_gears(problem: SearchProblem, unit: CandidateUnit) -> bool:
    """手持ちデータのギアでは、候補を再現できないか。"""
    uid = unit.unit_definition_id
    if unit.gears is not None or "gears" in _overrides(problem).get(uid, {}):
        return True
    if not problem.is_combined:
        return False
    # 記録の無い探索では、起点に書いたギアかどうかを確かめられないので全員に書く。
    written = problem.method.settings.get(WRITTEN_GEARS_SETTING)
    return written is None or uid in written


def _notes(
    formations: Sequence[Candidate], overrides: Mapping[str, Mapping[str, Any]]
) -> list[str]:
    """編成には残らず、次の探索でも設定し直す必要があるもの。"""
    notes = []
    members = list(dict.fromkeys(uid for f in formations for uid in f.unit_ids()))
    for unit_id in members:
        filled = [
            label for key, label in _TRAINING_LABELS.items() if key in overrides.get(unit_id, {})
        ]
        if filled:
            notes.append(
                f"{unit_id} の{'・'.join(filled)}は探索の設定（trainingOverrides）で補っていた。"
                "編成には書かないので、次の探索でも同じ上書きが要る"
            )
    return notes


def compare_with_existing(formations_dir: Path, file: FormationFile) -> bool:
    """同じ内容のファイルが既にあるか。違う内容のファイルがあればエラーにする。

    出どころのコメントは内容に数えない。
    """
    path = formation_path(formations_dir, file.formation_id)
    if not path.exists():
        return False
    existing = load_formation_library_entry(formations_dir, file.formation_id)
    if existing == file.entry:
        return True
    same_formation = existing.model_copy(update={"note": None}) == file.entry.model_copy(
        update={"note": None}
    )
    what = "note だけの違う" if same_formation else "内容の違う"
    raise ConfigError(f"{path}: {what}同じIDの編成がある（上書きしない。--as で別のIDにする）")


def write_formations(
    formations_dir: Path, files: Sequence[FormationFile]
) -> list[Literal["WRITTEN", "ALREADY_REGISTERED"]]:
    # 一部だけ書いて止まらないよう、1つ目を書く前に全部を確かめる。
    registered = [compare_with_existing(formations_dir, file) for file in files]
    formations_dir.mkdir(parents=True, exist_ok=True)
    for file, exists in zip(files, registered, strict=True):
        if not exists:
            # `x`: 確かめた後に別の手段で置かれたファイルも上書きしない。
            path = formation_path(formations_dir, file.formation_id)
            with path.open("x", encoding="utf-8") as out:
                out.write(file.document)
    return ["ALREADY_REGISTERED" if exists else "WRITTEN" for exists in registered]
