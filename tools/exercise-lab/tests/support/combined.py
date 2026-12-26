"""複合戦術演習のテストで共有する固定編成・Catalog・対戦入力。"""

from mlgg_lab_common.inputs.catalog import Catalog

ENCOUNTER_ID = "ENC_TEST"
ENEMIES = ["UNIT_ESCORT", "UNIT_BOSS"]

CATALOG_BODY = {
    "catalogRevision": "cat-1",
    "units": [
        {
            "unitDefinitionId": uid,
            "displayName": uid,
            "category": category,
            "unitType": "PHYSICAL",
            "attribute": "SHY",
        }
        for uid, category in (
            ("UNIT_A", "PLAYABLE"),
            ("UNIT_B", "PLAYABLE"),
            ("UNIT_C", "PLAYABLE"),
            ("UNIT_D", "PLAYABLE"),
            ("UNIT_E", "PLAYABLE"),
            ("UNIT_F", "PLAYABLE"),
            ("UNIT_TEX", "EXERCISE_ENEMY"),
            ("UNIT_ESCORT", "COMBINED_EXERCISE_ENEMY"),
            ("UNIT_BOSS", "COMBINED_EXERCISE_ENEMY"),
        )
    ],
    "memories": [
        {"memoryDefinitionId": "MEM_X", "displayName": "X"},
        {"memoryDefinitionId": "MEM_Y", "displayName": "Y"},
        {"memoryDefinitionId": "MEM_Z", "displayName": "Z"},
    ],
    "combinedExerciseEncounters": [
        {
            "encounterId": ENCOUNTER_ID,
            "displayName": "テスト開催",
            "active": True,
            "units": [
                {
                    "unitDefinitionId": "UNIT_ESCORT",
                    "position": {"column": 0, "row": "FRONT"},
                    "boss": False,
                },
                {
                    "unitDefinitionId": "UNIT_BOSS",
                    "position": {"column": 1, "row": "FRONT"},
                    "boss": True,
                },
            ],
        }
    ],
}


def catalog() -> Catalog:
    return Catalog.model_validate(CATALOG_BODY)
