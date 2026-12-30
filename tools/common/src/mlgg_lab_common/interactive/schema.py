"""探索の設定と変更案の JSON Schema の、形式に依らない部分。"""

from __future__ import annotations

from typing import Any

from ..inputs.catalog import PLAYABLE, Catalog
from ..inputs.schema import finish_schema, memory_enum, unit_enum
from .profile import ChangeRules
from .propose import propose_requests


def apply_combined_settings_catalog(schema: dict[str, Any], catalog: Catalog) -> None:
    """編成を並べる形式の設定（`CombinedSettings`）の ID を、Catalog の実在するIDに絞る。

    差し替えを有効にしたときのプールの書き忘れは、`space` と `formationSpaces` のどちらに
    書いてもよいため、ローダーだけが落とす。
    """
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


def proposals_json_schema(
    catalog: Catalog, changes: ChangeRules, written: str, *, title: str
) -> dict[str, Any]:
    """`search propose`・`search try` などへ渡す変更案（1件か配列）。

    `written` は、その形式で変更後の編成を書く項目。使える操作とプールは探索ごとに違うため、
    Schemaでは絞らず、コマンドが判定する。
    """
    schema = propose_requests(changes).json_schema(by_alias=True)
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
