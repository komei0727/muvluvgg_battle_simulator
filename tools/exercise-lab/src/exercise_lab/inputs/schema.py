"""演習・複合戦術演習の対戦入力・探索設定・探索の変更案の JSON Schema を Catalog から生成する。

部品（実IDのenum・学園レベルのキー・強化指定の組み合わせ）は
`mlgg_lab_common.inputs.schema` が持ち、ここは演習の形（味方 + 敵1体）へ当てはめる。

`R-TEX-11` #1（味方は `PLAYABLE`、敵は `EXERCISE_ENEMY`）は、味方枠と敵枠へ別々の
enum を入れることで型として表現する——実行してAPIの422を待たずにエディタ上で分かる。

味方の配置重複はJSON Schemaで表せないため、Schemaは通しローダーの `ConfigError` で
落ちる。この非対称は `tests/test_schema.py` の
`test_duplicate_ally_positions_are_a_documented_gap` で固定してある。
"""

from __future__ import annotations

from typing import Any

from mlgg_lab_common.inputs.catalog import EXERCISE_ENEMY, PLAYABLE, Catalog
from mlgg_lab_common.inputs.schema import (
    apply_formation_catalog,
    finish_schema,
    formation_entry,
    memory_enum,
    require_academy_levels_for_unit_enhancement,
    restrict_academy_level_keys,
    unit_enum,
)
from mlgg_lab_common.interactive.propose import propose_requests

from ..combined_search_config import CombinedSearchConfig
from ..search_config import ExerciseSearchConfig
from ..search_space import EXERCISE_CHANGES
from .combined import CombinedExerciseMatch
from .exercise import FormationConfig


def build_formation_json_schema(catalog: Catalog) -> dict[str, Any]:
    schema: dict[str, Any] = FormationConfig.model_json_schema(by_alias=True)
    definitions = schema["$defs"]

    definitions["FormationUnitSpec"]["properties"]["unitDefinitionId"] = unit_enum(
        catalog, PLAYABLE
    )
    definitions["EnemySpec"]["properties"]["unitDefinitionId"] = unit_enum(catalog, EXERCISE_ENEMY)
    definitions["FormationSpec"]["properties"]["memoryDefinitionIds"]["items"] = memory_enum(
        catalog
    )
    restrict_academy_level_keys(definitions["AcademyLevels"])
    require_academy_levels_for_unit_enhancement(definitions["FormationSpec"])

    return finish_schema(schema, catalog, title="exercise-lab formation")


def build_combined_match_json_schema(catalog: Catalog) -> dict[str, Any]:
    """複合戦術演習の対戦入力（`encounterId` + `allyFormations`）。

    1編成内のメモリーの重複（R-CEX-01 #3）は `uniqueItems` で表す。ユニットの重複と、編成を
    またぐ育成・ギアの食い違いはJSON Schemaで表せないため、ローダーだけが落とす。
    """
    schema: dict[str, Any] = CombinedExerciseMatch.model_json_schema(by_alias=True)
    definitions = schema["$defs"]
    apply_formation_catalog(definitions, catalog, PLAYABLE)
    definitions["FormationSpec"]["properties"]["memoryDefinitionIds"]["uniqueItems"] = True
    formations = schema["properties"]["allyFormations"]
    formations["items"] = formation_entry(formations["items"])
    schema["properties"]["encounterId"] = _encounter_enum(catalog)
    return finish_schema(schema, catalog, title="exercise-lab combined exercise match")


def _encounter_enum(catalog: Catalog) -> dict[str, Any]:
    encounters = sorted(catalog.combined_exercise_encounters, key=lambda e: e.encounter_id)
    return {
        "type": "string",
        "description": "Catalog の固定編成。",
        "enum": [e.encounter_id for e in encounters],
        "markdownEnumDescriptions": [e.display_name for e in encounters],
    }


def build_combined_search_json_schema(catalog: Catalog) -> dict[str, Any]:
    """複合戦術演習の探索設定。

    差し替えを有効にしたときのプールの書き忘れは、`space` と `formationSpaces` のどちらに
    書いてもよいため、ローダーだけが落とす。
    """
    schema = CombinedSearchConfig.model_json_schema(by_alias=True)
    definitions = schema["$defs"]
    units, memories = unit_enum(catalog, PLAYABLE), memory_enum(catalog)
    for name in ("CombinedSpace", "FormationSpace"):
        space = definitions[name]["properties"]
        space["unitPool"]["items"] = units
        space["memoryPool"]["items"] = memories
    definitions["FixedUnit"]["properties"]["unitDefinitionId"] = units
    definitions["FixedMemory"]["properties"]["memoryDefinitionId"] = memories
    definitions["AppearanceLimits"]["properties"]["units"]["propertyNames"] = units
    schema["properties"]["trainingOverrides"]["propertyNames"] = units
    schema["properties"]["encounter"] = _encounter_enum(catalog)
    return finish_schema(schema, catalog, title="exercise-lab combined exercise search")


def build_search_json_schema(catalog: Catalog) -> dict[str, Any]:
    schema = ExerciseSearchConfig.model_json_schema(by_alias=True)
    definitions = schema["$defs"]
    units = unit_enum(catalog, PLAYABLE)
    memories = memory_enum(catalog)
    space = definitions["ConfiguredSpace"]["properties"]
    space["unitPool"]["items"] = units
    space["memoryPool"]["items"] = memories
    definitions["EnemySpec"]["properties"]["unitDefinitionId"] = unit_enum(catalog, EXERCISE_ENEMY)
    definitions["FixedUnit"]["properties"]["unitDefinitionId"] = units
    definitions["FixedMemory"]["properties"]["memoryDefinitionId"] = memories
    definitions["GearPolicy"]["properties"]["adjustableUnitIds"]["anyOf"][0]["items"] = units
    schema["properties"]["trainingOverrides"]["propertyNames"] = units
    schema["allOf"] = [
        {
            "if": {
                "required": ["moves"],
                "properties": {
                    "moves": {"required": [move], "properties": {move: {"const": True}}}
                },
            },
            "then": {
                "required": ["space"],
                "properties": {
                    "space": {"required": [pool], "properties": {pool: {"minItems": 1}}}
                },
            },
        }
        for move, pool in (("replaceUnits", "unitPool"), ("replaceMemories", "memoryPool"))
    ]
    return finish_schema(schema, catalog, title="exercise-lab evaluation setup")


def build_proposals_json_schema(catalog: Catalog) -> dict[str, Any]:
    return _proposals_schema(catalog, "formation", title="exercise-lab exercise proposals")


def build_combined_proposals_json_schema(catalog: Catalog) -> dict[str, Any]:
    return _proposals_schema(catalog, "formations", title="exercise-lab combined proposals")


def _proposals_schema(catalog: Catalog, written: str, *, title: str) -> dict[str, Any]:
    """`search propose`・`search try` などへ渡す変更案（1件か配列）。

    `written` は、その形式で変更後の編成を書く項目。使える操作とプールは探索ごとに違うため、
    Schemaでは絞らず、コマンドが判定する。
    """
    schema = propose_requests(EXERCISE_CHANGES).json_schema(by_alias=True)
    definitions = schema["$defs"]
    units, memories = unit_enum(catalog, PLAYABLE), memory_enum(catalog)
    definitions["CandidateUnit"]["properties"]["unitDefinitionId"] = units
    definitions["ReplaceUnit"]["properties"]["unitId"] = units
    definitions["ReplaceMemory"]["properties"]["memoryId"] = memories
    for definition in definitions.values():
        properties = definition.get("properties", {})
        if "memoryDefinitionIds" in properties:
            properties["memoryDefinitionIds"]["items"] = memories
        if "kind" in properties:
            # 操作の種類は `kind` で選ぶので、既定値があっても省けない。
            definition["required"] = ["kind", *definition.get("required", [])]
    request = definitions["ProposeRequest"]
    properties = request["properties"]
    # `null` は書けなくし、書いた項目の有無だけで、どちらで書いたかが決まるようにする。
    shapes = {way: properties[way]["anyOf"][0] for way in ("operations", written)}
    for way in ("operations", "formation", "formations"):
        del properties[way]
    properties |= shapes
    request["oneOf"] = [{"required": ["operations"]}, {"required": [written]}]
    return finish_schema(schema, catalog, title=title)
