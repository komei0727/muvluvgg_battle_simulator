"""対戦記録のテストで共有する、記録1件と書き出し。"""

import copy
from pathlib import Path

import yaml

FRONT, REAR = {"column": 0, "row": "FRONT"}, {"column": 0, "row": "REAR"}


def seen(uid, position=FRONT, **extra):
    return {"unitDefinitionId": uid, "position": position} | extra


def lineup(*units, memories=()):
    return {"units": list(units), "memoryDefinitionIds": list(memories)}


RECORD = {
    "date": "2027-01-05",
    "round": 1,
    "sides": [
        {
            "player": "me",
            "level": 300,
            "formations": [lineup(seen("UNIT_A"), memories=["MEM_X"])],
        },
        {
            "player": "rival",
            "level": 260,
            "formations": [
                lineup(seen("UNIT_E"), seen("UNIT_F", REAR), memories=["MEM_Y"]),
                lineup(seen("UNIT_E")),
            ],
        },
    ],
    "winner": "rival",
}


def record(**changes):
    return copy.deepcopy(RECORD) | changes


def write_records(directory: Path, **records) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    for name, body in records.items():
        text = yaml.safe_dump(body, allow_unicode=True, sort_keys=False)
        (directory / f"{name}.yaml").write_text(text, encoding="utf-8")
    return directory
