"""候補をギアの変更ごと編成ライブラリの1件にする（`search export-formation`）。

育成状態の正本は手持ちデータなので、書くギアは手持ちデータから再現できないものだけにする:
候補で変えたユニットと、探索の設定（`trainingOverrides`）でギアを補ったユニット。レベル・
ランク・モジュール・学園レベルは書かない。
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from pydantic import TypeAdapter, ValidationError

from mlgg_lab_common.experiments.search_store import SqliteSearchStore, check_label
from mlgg_lab_common.inputs.library import (
    FormationLibraryEntry,
    dump_formation_library_entry,
    formation_path,
    load_formation_library_entry,
)
from mlgg_lab_common.models import ConfigError, FormationUnitSpec
from mlgg_lab_common.search.candidate import Candidate, effective_gears
from mlgg_lab_common.search.gear_ledger import gear_moves
from mlgg_lab_common.search.problem import SearchProblem

from .search_config import FormationId
from .search_labels import labels_by_candidate, resolve_candidates
from .search_round import saved_candidates

_HEADER = """\
# `exercise-lab search export-formation` で書き出した編成ライブラリの1件。
# 出どころ: 探索 {search_id} の候補 {candidate_id}{labels}
#
# gears を書いたユニットは、手持ちデータのギアの代わりにこのギアを使う。書いていない
# ユニットのギアと、全員のレベル・ランク・モジュール・学園レベルは手持ちデータに従う。
"""
_TRAINING_LABELS = {"level": "レベル", "rank": "ランク", "module": "モジュール"}


@dataclass(frozen=True)
class FormationExport:
    candidate_id: str
    labels: list[str]
    entry: FormationLibraryEntry
    # ファイルの中身（出どころのコメントを含む）。
    document: str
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


def export_formation(store: SqliteSearchStore, reference: str, note: str | None) -> FormationExport:
    """登録済みの候補から編成ライブラリの1件を作る。ファイルは書かない。"""
    problem = store.load_problem()
    [cid] = resolve_candidates(store, [reference])
    candidate = saved_candidates(store)[cid]
    labels = labels_by_candidate(store).get(cid, [])
    overrides: Mapping[str, Mapping[str, Any]] = problem.method.settings.get(
        "trainingOverrides", {}
    )
    units = [
        FormationUnitSpec(
            unitDefinitionId=unit.unit_definition_id,
            position=unit.position,
            gears=effective_gears(problem, unit)
            if unit.gears is not None or "gears" in overrides.get(unit.unit_definition_id, {})
            else None,
        )
        for unit in candidate.units
    ]
    entry = FormationLibraryEntry(
        note=note, units=units, memoryDefinitionIds=list(candidate.memory_definition_ids)
    )
    header = _HEADER.format(
        search_id=store.search_id(),
        candidate_id=cid,
        labels=f"（{'・'.join(labels)}）" if labels else "",
    )
    return FormationExport(
        candidate_id=cid,
        labels=labels,
        entry=entry,
        document=f"{header}\n{dump_formation_library_entry(entry)}",
        notes=_notes(problem, candidate, overrides),
    )


def _notes(
    problem: SearchProblem, candidate: Candidate, overrides: Mapping[str, Mapping[str, Any]]
) -> list[str]:
    """編成には残らず、次の探索でも設定し直す必要があるもの。"""
    notes = []
    members = list(dict.fromkeys(candidate.unit_ids()))
    for unit_id in members:
        filled = [
            label for key, label in _TRAINING_LABELS.items() if key in overrides.get(unit_id, {})
        ]
        if filled:
            notes.append(
                f"{unit_id} の{'・'.join(filled)}は探索の設定（trainingOverrides）で補っていた。"
                "編成には書かないので、次の探索でも同じ上書きが要る"
            )
    # 補ったギアは手持ちの記録に無いことがある。編成の外のユニットから移した分も含む。
    supplied = {uid for uid, written in overrides.items() if written.get("gears")}
    worn = {unit.unit_definition_id for unit in candidate.units if effective_gears(problem, unit)}
    sources = {move.source for move in gear_moves(problem, candidate) or []}
    if used := sorted(supplied & (worn | sources)):
        notes.append(
            f"探索の設定（trainingOverrides）で補ったギア（{'・'.join(used)}）を使っている。"
            "手持ちデータに無いギアなら、次の探索でも同じ上書きか gear.inventory: UNLIMITED が要る"
        )
    return notes


def compare_with_existing(formations_dir: Path, formation_id: str, export: FormationExport) -> bool:
    """同じ内容のファイルが既にあるか。違う内容のファイルがあればエラーにする。

    出どころのコメントは内容に数えない。
    """
    path = formation_path(formations_dir, formation_id)
    if not path.exists():
        return False
    existing = load_formation_library_entry(formations_dir, formation_id)
    if existing == export.entry:
        return True
    same_formation = existing.model_copy(update={"note": None}) == export.entry.model_copy(
        update={"note": None}
    )
    what = "note だけの違う" if same_formation else "内容の違う"
    raise ConfigError(f"{path}: {what}同じIDの編成がある（上書きしない。--as で別のIDにする）")


def write_formation(
    formations_dir: Path, formation_id: str, export: FormationExport
) -> Literal["WRITTEN", "ALREADY_REGISTERED"]:
    if compare_with_existing(formations_dir, formation_id, export):
        return "ALREADY_REGISTERED"
    formations_dir.mkdir(parents=True, exist_ok=True)
    # `x`: 確かめた後に別の手段で置かれたファイルも上書きしない。
    with formation_path(formations_dir, formation_id).open("x", encoding="utf-8") as file:
        file.write(export.document)
    return "WRITTEN"


def gear_unit_ids(units: Sequence[FormationUnitSpec]) -> list[str]:
    return [unit.unit_definition_id for unit in units if unit.gears is not None]
