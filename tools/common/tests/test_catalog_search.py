"""Catalogの検索（ID・表示名・キャラクター名の部分一致、カテゴリ・手持ちの絞り込み）。"""

from datetime import date

import pytest

from mlgg_lab_common.inputs.catalog import Catalog, search_memories, search_units

CATALOG_BODY = {
    "schemaVersion": 1,
    "catalogRevision": "2026-08-16.3",
    "units": [
        {
            "unitDefinitionId": "UNIT_KOTOHA_REBEL",
            "displayName": "【世界への反逆者】コトハ",
            "characterName": "コトハ",
            "category": "PLAYABLE",
            "role": "PHYSICAL_ATTACKER",
            "positionAptitudes": ["FRONT"],
        },
        {
            "unitDefinitionId": "UNIT_SHOUKA_BEACH",
            "displayName": "【渚の小花】ショウカ",
            "characterName": "ショウカ",
            "category": "PLAYABLE",
            "role": "SUPPORT",
            "positionAptitudes": ["BACK"],
        },
        {
            "unitDefinitionId": "UNIT_AOI_GUARDIAN_TEX",
            "displayName": "【守護者】アオイ",
            "characterName": "アオイ",
            "category": "EXERCISE_ENEMY",
            "role": "TANK",
            "positionAptitudes": ["FRONT"],
            "exerciseActive": True,
        },
    ],
    "memories": [
        {"memoryDefinitionId": "MEM_HEART_COLOR", "displayName": "心の色"},
        {"memoryDefinitionId": "MEM_ABSOLUTE_ORDER", "displayName": "絶対命令行使権！"},
    ],
    "gearEffects": [],
}

CATALOG = Catalog.model_validate(CATALOG_BODY)


def test_units_are_searched_by_display_name_character_name_and_id():
    assert [unit.unit_definition_id for unit in search_units(CATALOG, query="反逆")] == [
        "UNIT_KOTOHA_REBEL"
    ]
    assert [unit.unit_definition_id for unit in search_units(CATALOG, query="ショウカ")] == [
        "UNIT_SHOUKA_BEACH"
    ]
    assert [unit.unit_definition_id for unit in search_units(CATALOG, query="GUARDIAN")] == [
        "UNIT_AOI_GUARDIAN_TEX"
    ]


def test_unit_search_ignores_case_for_ids():
    assert [unit.unit_definition_id for unit in search_units(CATALOG, query="kotoha")] == [
        "UNIT_KOTOHA_REBEL"
    ]


def test_units_can_be_limited_to_a_category():
    found = search_units(CATALOG, category="EXERCISE_ENEMY")

    assert [unit.unit_definition_id for unit in found] == ["UNIT_AOI_GUARDIAN_TEX"]


def test_units_can_be_limited_to_the_owned_roster():
    found = search_units(CATALOG, owned_ids={"UNIT_KOTOHA_REBEL"})

    assert [unit.unit_definition_id for unit in found] == ["UNIT_KOTOHA_REBEL"]


def test_unit_results_are_sorted_by_id():
    assert [unit.unit_definition_id for unit in search_units(CATALOG)] == [
        "UNIT_AOI_GUARDIAN_TEX",
        "UNIT_KOTOHA_REBEL",
        "UNIT_SHOUKA_BEACH",
    ]


def test_memories_are_searched_by_display_name_and_id():
    assert [memory.memory_definition_id for memory in search_memories(CATALOG, query="心")] == [
        "MEM_HEART_COLOR"
    ]
    assert [memory.memory_definition_id for memory in search_memories(CATALOG, query="ORDER")] == [
        "MEM_ABSOLUTE_ORDER"
    ]


TRAITS = Catalog.model_validate(
    {
        "catalogRevision": "r",
        "memories": [{"memoryDefinitionId": m, "displayName": m} for m in ("MEM_A", "MEM_B")],
        "units": [
            {
                "unitDefinitionId": uid,
                "displayName": uid,
                "category": "PLAYABLE",
                "attribute": attribute,
                "unitType": unit_type,
                "role": role,
                "positionAptitudes": aptitudes,
            }
            for uid, attribute, unit_type, role, aptitudes in (
                ("UNIT_A", "SHY", "ENERGY", "SUPPORT", ["FRONT", "BACK"]),
                ("UNIT_B", "SHY", "AGILE", "SUPPORT", ["FRONT"]),
                ("UNIT_C", "CUTE", "ENERGY", "TANK", ["BACK"]),
            )
        ],
    }
)


@pytest.mark.parametrize(
    ("conditions", "expected"),
    [
        ({"attribute": "SHY"}, ["UNIT_A", "UNIT_B"]),
        ({"attribute": "shy"}, ["UNIT_A", "UNIT_B"]),
        ({"unit_type": "ENERGY"}, ["UNIT_A", "UNIT_C"]),
        ({"role": "TANK"}, ["UNIT_C"]),
        ({"aptitude": "BACK"}, ["UNIT_A", "UNIT_C"]),
        ({"pool_ids": {"UNIT_B", "UNIT_C"}}, ["UNIT_B", "UNIT_C"]),
        ({"attribute": "SHY", "role": "SUPPORT", "aptitude": "BACK"}, ["UNIT_A"]),
        ({"attribute": "SHY", "pool_ids": {"UNIT_C"}}, []),
        ({"owned_ids": {"UNIT_A", "UNIT_B"}, "pool_ids": {"UNIT_B", "UNIT_C"}}, ["UNIT_B"]),
    ],
)
def test_units_must_meet_every_condition(conditions, expected):
    found = search_units(TRAITS, **conditions)

    assert [unit.unit_definition_id for unit in found] == expected


def test_memories_are_narrowed_to_the_pool():
    found = search_memories(TRAITS, pool_ids={"MEM_B"})

    assert [memory.memory_definition_id for memory in found] == ["MEM_B"]


def test_acquisition_labels_are_read_and_stay_empty_when_the_api_has_none():
    body = {
        **CATALOG_BODY,
        "units": [
            {
                **CATALOG_BODY["units"][0],
                "affiliations": ["AFF_A"],
                "acquisition": {"releasedOn": "2026-03-17", "kind": "STANDARD"},
            },
            CATALOG_BODY["units"][1],
        ],
        "memories": [
            {
                **CATALOG_BODY["memories"][0],
                "acquisition": {
                    "releasedOn": "2026-06-11",
                    "kind": "LIMITED",
                    "paid": True,
                    "requiredAffection": {"affiliationId": "AFF_A", "level": 45},
                },
            },
            CATALOG_BODY["memories"][1],
        ],
    }
    catalog = Catalog.model_validate(body)
    unit, unlabelled_unit = catalog.units
    memory, unlabelled_memory = catalog.memories
    assert unit.affiliations == ["AFF_A"]
    assert unit.acquisition is not None
    assert unit.acquisition.released_on == date(2026, 3, 17)
    assert unit.acquisition.kind == "STANDARD"
    assert memory.acquisition is not None
    assert memory.acquisition.paid is True
    assert memory.acquisition.required_affection is not None
    assert memory.acquisition.required_affection.affiliation_id == "AFF_A"
    assert memory.acquisition.required_affection.unit_definition_id is None
    assert memory.acquisition.required_affection.level == 45
    # 古いAPIは返さない。無いことを、恒常や無償と取り違えない。
    assert unlabelled_unit.acquisition is None
    assert unlabelled_unit.affiliations == []
    assert unlabelled_memory.acquisition is None
