"""複合戦術演習（`COMBINED_EXERCISE`）の対戦入力。

対戦条件は「味方の編成列（出撃順）と固定編成のID」で、`CombinedExerciseRequest` の対戦条件部分と
同じ形を持つ。敵の編成とターン数はリクエストで変えられない（R-CEX-01 #1・R-CEX-03 #1）ので、
入力でも書けない。

- 味方は1～3編成。各編成にはR-FRM-01／02／04をそのまま適用する（R-CEX-01 #1・#2）。
- 1編成内で同じ `unitDefinitionId`・同じメモリーIDを指定できない。**別の編成への再登場は
  許可する**（R-CEX-01 #3）。再登場の基礎値補正（R-CEX-02）はAPIが掛けるので、入力では表さない。
- 同じユニットを複数の編成に入れたら、育成とギアはどの編成でも同じでなければならない。手持ちの
  ユニットは1体で、編成ごとに付け替えて戦うことはできないためである。学園レベルは、そのユニットに
  効く系統だけを比べる（R-ENH-02 #5）。
- 編成プールは味方が `PLAYABLE` のみ（R-CEX-01 #5）。

評価APIの応答は敵の枠もユニットの集計を持つ。枠の照合に要る固定編成の中身は、解決するときに
Catalog から写し取って解決済み入力に残す——計画の保存後に Catalog を読み直さないためである。

ここの検証は事前検証であり、最終的な受理判定はAPIが行う。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Literal

from pydantic import Field, ValidationError

from mlgg_lab_common.inputs.catalog import (
    PLAYABLE,
    Catalog,
    CatalogUnit,
    formation_reference_errors,
)
from mlgg_lab_common.inputs.resolution import (
    apply_player_data_at,
    load_player_data_input,
    raise_if_invalid,
    repeated_entry_errors,
)
from mlgg_lab_common.inputs.sources import load_formation_entry
from mlgg_lab_common.inputs.yaml_io import load_yaml_mapping
from mlgg_lab_common.models import (
    ConfigError,
    FormationSpec,
    FormationUnitSpec,
    InputProvenance,
    InputSource,
    ParticipantSlot,
    Position,
    ResolvedInput,
    Spec,
    build_formation_request,
    participant_slots,
    revalidated,
    validate_formation,
)
from mlgg_lab_common.models.formation import MAX_FORMATION_UNITS

# R-CEX-01 #1
MAX_FORMATIONS = 3
COMBINED_POOL_RULE = "R-CEX-01 #5"
REPEAT_RULE = "R-CEX-01 #3"
ALLY_FIELD = "allyFormations"
_MATCH_FILE_KEYS = frozenset({ALLY_FIELD, "encounterId"})


class CombinedExerciseMatch(Spec):
    encounter_id: str = Field(alias="encounterId", min_length=1)
    ally_formations: list[FormationSpec] = Field(
        alias="allyFormations", min_length=1, max_length=MAX_FORMATIONS
    )


class EncounterUnit(Spec):
    """固定編成の1体。Catalog の `units` の並びのまま持つ（応答の `unitIndex` はその添字）。"""

    unit_definition_id: str = Field(alias="unitDefinitionId", min_length=1)
    position: Position
    boss: bool


class LoadedCombinedExerciseMatch(Spec):
    match: CombinedExerciseMatch
    sources: list[InputSource]


def load_combined_exercise_match_file(
    path: Path, *, formations_dir: Path | None = None
) -> LoadedCombinedExerciseMatch:
    """対戦入力ファイル（YAML）を読む。編成ライブラリの参照は `formations_dir` から展開する。"""
    raw = load_yaml_mapping(path)
    unknown = sorted(set(raw) - _MATCH_FILE_KEYS)
    if unknown:
        # 敵の編成やターン数のような、このモードで変えられない指定を黙って捨てない。
        raise ConfigError(f"{path}: 未知のキーがある: {', '.join(unknown)}")
    entries = raw.get(ALLY_FIELD)
    if not isinstance(entries, list):
        raise ConfigError(f"{path}: {ALLY_FIELD} は編成の配列（出撃順）でなければならない")
    sources = [InputSource(role="MATCH_FILE", path=str(path))]
    formations: list[FormationSpec] = []
    for index, entry in enumerate(entries):
        where = f"{ALLY_FIELD}[{index}]"
        loaded = load_formation_entry(entry, f"{path}: {where}", formations_dir=formations_dir)
        formations.append(loaded.formation)
        if loaded.source is not None:
            sources.append(loaded.source.model_copy(update={"applies_to": where}))
    try:
        match = CombinedExerciseMatch.model_validate(raw | {ALLY_FIELD: formations})
    except ValidationError as error:
        raise ConfigError(f"{path}: {error}") from error
    return LoadedCombinedExerciseMatch(match=match, sources=sources)


def repeat_errors(match: CombinedExerciseMatch) -> list[str]:
    """1編成内で重複したユニット・メモリーをすべて返す。"""
    errors: list[str] = []
    for index, formation in enumerate(match.ally_formations):
        errors.extend(
            repeated_entry_errors(
                formation, f"{ALLY_FIELD}[{index}]", unit_rule=REPEAT_RULE, memory_rule=REPEAT_RULE
            )
        )
    return errors


def training_differences(match: CombinedExerciseMatch, catalog: Catalog) -> list[str]:
    """編成をまたぐ同じユニットの、育成・ギアの食い違いをすべて返す。"""
    errors: list[str] = []
    first_seen: dict[str, tuple[int, Any]] = {}
    for index, formation in enumerate(match.ally_formations):
        for position, unit in enumerate(formation.units):
            definition = catalog.unit(unit.unit_definition_id)
            if definition is None:
                # 未知のユニットは参照の検査が伝える。
                continue
            training = _applied_training(formation, unit, definition)
            first, expected = first_seen.setdefault(unit.unit_definition_id, (index, training))
            # 1編成内の重複は、育成の違いではなく重複として伝える。
            if first != index and training != expected:
                errors.append(
                    f"{ALLY_FIELD}[{index}].units[{position}]: {unit.unit_definition_id} の育成・"
                    f"ギアが {ALLY_FIELD}[{first}] と違う。同じユニットはどの編成でも同じ育成と"
                    "ギアで戦う（編成に書いた gears などは手持ちデータより優先する）"
                )
    return errors


def _applied_training(
    formation: FormationSpec, unit: FormationUnitSpec, definition: CatalogUnit
) -> Any:
    """そのユニットに効く育成。省略と既定値を同じとみなし、ギアの並びは問わない。

    学園レベルは陣営ごとの指定だが、効くのは自身のタイプと属性の2系統だけである
    （R-ENH-02 #5）。ほかの系統の違いは、そのユニットの育成の違いではない。
    """
    request = build_formation_request(formation.model_copy(update={"units": [unit]}))
    if "enhancement" not in request:
        return None
    levels = request["enhancement"]["academyLevels"]
    enhancement = dict(request["units"][0].get("enhancement", {}))
    gears = enhancement.pop("gears", [])
    return (
        levels["unitTypes"].get(definition.unit_type),
        levels["attributes"].get(definition.attribute),
        enhancement,
        sorted((gear["stat"], gear["tier"], gear["grade"]) for gear in gears),
    )


def validate_combined_exercise_match(match: CombinedExerciseMatch, where: str) -> None:
    for index, formation in enumerate(match.ally_formations):
        validate_formation(formation, f"{where}: {ALLY_FIELD}[{index}]")
    raise_if_invalid([f"{where}: {error}" for error in repeat_errors(match)])


def validate_against_catalog(match: CombinedExerciseMatch, catalog: Catalog) -> list[str]:
    """固定編成・味方の全編成の参照と、同じユニットの育成をCatalogと突き合わせ、見つかった問題をすべて返す。"""
    errors: list[str] = []
    if catalog.encounter(match.encounter_id) is None:
        known = ", ".join(e.encounter_id for e in catalog.combined_exercise_encounters)
        errors.append(
            f"encounterId: 未知の固定編成 {match.encounter_id}"
            f"（Catalog にあるのは {known or 'なし'}）"
        )
    for index, formation in enumerate(match.ally_formations):
        errors.extend(
            formation_reference_errors(
                formation,
                f"{ALLY_FIELD}[{index}]",
                catalog,
                required_category=PLAYABLE,
                rule=COMBINED_POOL_RULE,
            )
        )
    return errors + training_differences(match, catalog)


class ResolvedCombinedExerciseInput(ResolvedInput):
    """解決済みの複合戦術演習入力。手持ちデータ適用後の編成列と、固定編成の中身を持つ。"""

    format: Literal["COMBINED_EXERCISE"] = "COMBINED_EXERCISE"
    match: CombinedExerciseMatch
    encounter_units: list[EncounterUnit] = Field(
        alias="encounterUnits", min_length=1, max_length=MAX_FORMATION_UNITS
    )

    def validate_match(self, where: str) -> None:
        validate_combined_exercise_match(self.match, f"{where}: match")

    def to_request(self) -> dict[str, Any]:
        """`CombinedExerciseRequest` の対戦条件部分（`options` を除く）。固定編成はIDだけを送る。"""
        return {
            "allyFormations": [build_formation_request(f) for f in self.match.ally_formations],
            "encounterId": self.match.encounter_id,
        }

    def participant_slots(self) -> list[ParticipantSlot]:
        encounter = FormationSpec(
            units=[
                FormationUnitSpec(unitDefinitionId=u.unit_definition_id, position=u.position)
                for u in self.encounter_units
            ]
        )
        return participant_slots(
            "ALLY", self.match.ally_formations, numbered=True
        ) + participant_slots("ENEMY", [encounter], numbered=True)


def resolve_combined_exercise_input(
    loaded: LoadedCombinedExerciseMatch,
    *,
    catalog: Catalog,
    player_data_path: Path | None = None,
) -> ResolvedCombinedExerciseInput:
    """読み込んだ対戦入力へ手持ちデータを当て、固定編成を写し取って解決済み入力にする。

    手持ちデータは味方の全編成へ同じものを当てる。敵は強化を持たない（R-CEX-01 #6）。
    """
    match = loaded.match
    sources = list(loaded.sources)
    warnings: list[str] = []
    if player_data_path is not None:
        player_data = load_player_data_input(player_data_path)
        formations: list[FormationSpec] = []
        for index, formation in enumerate(match.ally_formations):
            applied, formation_warnings = apply_player_data_at(
                formation, player_data.data, f"{ALLY_FIELD}[{index}]"
            )
            formations.append(applied)
            warnings.extend(formation_warnings)
        match = match.model_copy(update={"ally_formations": formations})
        sources.append(player_data.source.model_copy(update={"applies_to": ALLY_FIELD}))
    raise_if_invalid(validate_against_catalog(match, catalog))
    encounter = catalog.encounter(match.encounter_id)
    assert encounter is not None
    return revalidated(
        ResolvedCombinedExerciseInput(
            match=match,
            encounterUnits=[
                EncounterUnit(
                    unitDefinitionId=unit.unit_definition_id,
                    position=Position(column=unit.position.column, row=unit.position.row),
                    boss=unit.boss,
                )
                for unit in encounter.units
            ],
            provenance=InputProvenance(
                sources=sources, catalogRevision=catalog.catalog_revision, warnings=warnings
            ),
        )
    )
