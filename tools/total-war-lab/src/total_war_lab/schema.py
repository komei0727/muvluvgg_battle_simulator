"""総力戦の入力と設定の JSON Schema を作る。

部品は `mlgg_lab_common.inputs.schema` が持ち、ここは総力戦の形（両陣営1～3編成の
出撃順の列）へ当てはめる。各編成はインラインか編成ライブラリの参照
（`{ library: <id> }`）で、両陣営とも `PLAYABLE`（R-TWR-01 #6）。規定ターン数は
15で固定なので項目を持たない（R-TWR-01 #5）。

編成内のメモリーの重複（R-TWR-01 #4）は `uniqueItems` で表す。ユニットの重複（#3）と
配置重複は、要素の一部についての一意性でJSON Schemaでは表せないため、ローダーだけが落とす。
"""

from __future__ import annotations

from typing import Any

from mlgg_lab_common.inputs.catalog import PLAYABLE, Catalog
from mlgg_lab_common.inputs.schema import (
    apply_formation_catalog,
    finish_schema,
    formation_entry,
    memory_enum,
    restrict_academy_level_keys,
    schema_name,
    unit_enum,
)
from mlgg_lab_common.interactive.schema import (
    apply_combined_settings_catalog,
    proposals_json_schema,
)

from .account_config import AccountsConfig
from .environment_config import EnvironmentConfig
from .evaluation import FORMAT
from .inputs import TotalWarMatch
from .league_config import LeagueConfig
from .league_review import LeagueReview
from .prediction_config import PredictionConfig
from .records import MatchFile
from .search_config import TotalWarSearchConfig
from .search_space import TOTAL_WAR_CHANGES

MATCH_SCHEMA = schema_name(FORMAT, "match")
SEARCH_SCHEMA = schema_name(FORMAT, "search")
PROPOSALS_SCHEMA = schema_name(FORMAT, "proposals")
RECORD_SCHEMA = schema_name(FORMAT, "record")
PREDICTION_SCHEMA = schema_name(FORMAT, "prediction")
ENVIRONMENT_SCHEMA = schema_name(FORMAT, "environment")
ACCOUNTS_SCHEMA = schema_name(FORMAT, "accounts")
LEAGUE_SCHEMA = schema_name(FORMAT, "league")
LEAGUE_REVIEW_SCHEMA = schema_name(FORMAT, "league-review")


def build_total_war_match_json_schema(catalog: Catalog) -> dict[str, Any]:
    schema: dict[str, Any] = TotalWarMatch.model_json_schema(by_alias=True)
    apply_formation_catalog(schema["$defs"], catalog, PLAYABLE)
    # 1編成内のメモリー重複（R-TWR-01 #4）。文字列の配列なので `uniqueItems` で表せる。
    # `FormationSpec` の定義は各編成の要素なので、別の編成への再登場は妨げない。
    schema["$defs"]["FormationSpec"]["properties"]["memoryDefinitionIds"]["uniqueItems"] = True
    properties = schema["properties"]
    for field in ("allyFormations", "enemyFormations"):
        properties[field]["items"] = formation_entry(properties[field]["items"])
    return finish_schema(schema, catalog, title="total-war-lab match")


def build_total_war_search_json_schema(catalog: Catalog) -> dict[str, Any]:
    schema = TotalWarSearchConfig.model_json_schema(by_alias=True)
    apply_combined_settings_catalog(schema, catalog)
    restrict_academy_level_keys(schema["$defs"]["AcademyLevels"])
    return finish_schema(schema, catalog, title="total-war-lab search")


def build_total_war_proposals_json_schema(catalog: Catalog) -> dict[str, Any]:
    return proposals_json_schema(
        catalog, TOTAL_WAR_CHANGES, "formations", title="total-war-lab proposals"
    )


def build_total_war_record_json_schema(catalog: Catalog) -> dict[str, Any]:
    schema = MatchFile.model_json_schema(by_alias=True)
    definitions = schema["$defs"]
    unit = definitions["RecordedUnit"]["properties"]
    unit["unitDefinitionId"] = unit_enum(catalog, PLAYABLE)
    memories = definitions["RecordedFormation"]["properties"]["memoryDefinitionIds"]
    memories |= {"items": memory_enum(catalog), "uniqueItems": True}
    return finish_schema(schema, catalog, title="total-war-lab record")


def build_total_war_prediction_json_schema(catalog: Catalog) -> dict[str, Any]:
    schema = PredictionConfig.model_json_schema(by_alias=True)
    definitions = schema["$defs"]
    units, memories = unit_enum(catalog, PLAYABLE), memory_enum(catalog)
    pool = definitions["ExtraPool"]["properties"]
    pool["units"]["items"], pool["memories"]["items"] = units, memories
    schema["properties"]["training"]["propertyNames"] = units
    restrict_academy_level_keys(definitions["AcademyLevels"])
    return finish_schema(schema, catalog, title="total-war-lab prediction")


def build_total_war_environment_json_schema(catalog: Catalog) -> dict[str, Any]:
    schema = EnvironmentConfig.model_json_schema(by_alias=True)
    definitions = schema["$defs"]
    memories = definitions["Conditions"]["properties"]["memoryDefinitionIds"]
    written = next(option for option in memories["anyOf"] if option.get("type") == "array")
    written |= {"items": memory_enum(catalog), "uniqueItems": True}
    restrict_academy_level_keys(definitions["AcademyLevels"])
    return finish_schema(schema, catalog, title="total-war-lab environment")


def build_total_war_accounts_json_schema(catalog: Catalog) -> dict[str, Any]:
    schema = AccountsConfig.model_json_schema(by_alias=True)
    definitions = schema["$defs"]
    favorites = definitions["Favorites"]["properties"]
    favorites["units"]["items"] = unit_enum(catalog, PLAYABLE)
    favorites["memories"]["items"] = memory_enum(catalog)
    restrict_academy_level_keys(definitions["AcademyLevels"])
    return finish_schema(schema, catalog, title="total-war-lab accounts")


def build_total_war_league_json_schema(catalog: Catalog) -> dict[str, Any]:
    schema = LeagueConfig.model_json_schema(by_alias=True)
    return finish_schema(schema, catalog, title="total-war-lab league")


def build_total_war_league_review_json_schema(catalog: Catalog) -> dict[str, Any]:
    schema = LeagueReview.model_json_schema(by_alias=True)
    return finish_schema(schema, catalog, title="total-war-lab league review")
