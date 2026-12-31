"""予測のテストで共有する、対戦記録と予測の設定。"""

import json
from pathlib import Path

import yaml
from total_war_records import REAR, lineup, record, seen, write_records
from total_war_search import FORMATIONS, URL, run
from total_war_stats import gear, shown

E = {"level": 260, "gears": [gear("ATTACK"), gear("ACTION_SPEED")]}
FIRST = lineup(
    seen("UNIT_E", stats=shown(seen("UNIT_E"), E, memories=["MEM_Y"])), memories=["MEM_Y"]
)
SECOND, THIRD = lineup(seen("UNIT_F", REAR)), lineup(seen("UNIT_B"))


def rival_record(*formations, **changes):
    body = record(**changes)
    body["sides"][1]["formations"] = list(formations)
    return body


MATCH = rival_record(FIRST, SECOND, THIRD)
CONFIG = {
    "player": "rival",
    "recordsDir": "records",
    "formationsDir": "formations",
    "scenarios": [
        {"id": "same", "kind": "previous", "weight": 3},
        {"id": "moved", "kind": "reordered", "weight": 2},
    ],
    "api": {"baseUrl": URL, "retryBackoffSeconds": 0},
    "output": {"predictionsDir": "predictions", "searchesDir": "searches"},
}


def write_prediction(tmp_path, records=None, **changes) -> Path:
    write_records(tmp_path / "records", **({"r1": MATCH} if records is None else records))
    library = tmp_path / "formations"
    library.mkdir(exist_ok=True)
    for name, body in FORMATIONS.items():
        (library / f"{name}.yaml").write_text(yaml.safe_dump(body), encoding="utf-8")
    path = tmp_path / "prediction.yaml"
    path.write_text(yaml.safe_dump(CONFIG | changes, allow_unicode=True), encoding="utf-8")
    return path


def predict(tmp_path, *flags, records=None, code=0, **changes):
    path = write_prediction(tmp_path, records, **changes)
    result = run("opponent", "predict", path, "--id", "p1", *flags)
    assert result.exit_code == code, (result.output, result.exception)
    return json.loads(result.stdout) if code == 0 else result.stderr
