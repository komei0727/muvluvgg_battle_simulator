"""編成ライブラリに書いたギアを、3つのラボの対戦入力が同じ優先順位で使う。"""

import json

import pytest

from battle_lab.inputs import load_battle_match_file, resolve_battle_input
from exercise_lab.inputs.exercise import load_exercise_match_file, resolve_exercise_config
from mlgg_lab_common.models import ConfigError
from total_war_lab.inputs import load_total_war_match_file, resolve_total_war_input

SPEED = {"stat": "ACTION_SPEED", "tier": "III", "grade": "A"}
OWNED = {"stat": "ATTACK", "tier": "III", "grade": "S"}
ENEMY = "{ unitDefinitionId: UNIT_E, position: { column: 1, row: FRONT } }"


def battle(path, library, player_data):
    path.write_text(
        "turnLimit: 5\nallyFormation: { library: team }\n"
        f"enemyFormation: {{ units: [{ENEMY}] }}\n"
    )
    loaded = load_battle_match_file(path, formations_dir=library)
    return resolve_battle_input(loaded, player_data_path=player_data).to_request()["allyFormation"]


def total_war(path, library, player_data):
    path.write_text(
        f"allyFormations: [{{ library: team }}]\nenemyFormations: [{{ units: [{ENEMY}] }}]\n"
    )
    loaded = load_total_war_match_file(path, formations_dir=library)
    resolved = resolve_total_war_input(loaded, player_data_path=player_data)
    return resolved.to_request()["allyFormations"][0]


def exercise(path, library, player_data):
    path.write_text(f"ally: {{ library: team }}\nenemy: {ENEMY}\n")
    config, sources = load_exercise_match_file(path, formations_dir=library)
    resolved = resolve_exercise_config(config, origin=sources, player_data_path=player_data)
    return resolved.to_request()["allyFormation"]


@pytest.fixture(params=[battle, total_war, exercise], ids=lambda lab: lab.__name__)
def resolve(request, tmp_path):
    units = [
        {"unitDefinitionId": f"UNIT_{name}", "position": {"column": column, "row": "FRONT"}} | gears
        for column, (name, gears) in enumerate(
            (("A", {"gears": [SPEED]}), ("B", {"gears": []}), ("C", {}))
        )
    ]
    (tmp_path / "team.yaml").write_text(json.dumps({"units": units}), encoding="utf-8")
    (tmp_path / "player-data.json").write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "academyLevels": {"unitTypes": {}, "attributes": {}},
                "units": {f"UNIT_{n}": {"level": 300, "gears": [OWNED]} for n in "ABC"},
            }
        ),
        encoding="utf-8",
    )
    return lambda player_data: request.param(
        tmp_path / "match.yaml", tmp_path, tmp_path / "player-data.json" if player_data else None
    )


def test_written_gears_win_over_player_data(resolve):
    sent = [unit["enhancement"] for unit in resolve(True)["units"]]

    assert sent == [{"level": 300, "gears": gears} for gears in ([SPEED], [], [OWNED])]


def test_gears_without_academy_levels_are_an_error_not_dropped(resolve):
    with pytest.raises(ConfigError, match=r"UNIT_A.*手持ちデータを渡す"):
        resolve(False)
