"""総力戦の探索設定の読み込みと、探索問題の確定。"""

import copy

import pytest
import yaml
from total_war_search import CATALOG, CONFIG, REAR, SPEED, unit, write_config

from mlgg_lab_common.interactive.rounds import interactive_method
from mlgg_lab_common.models import ConfigError
from mlgg_lab_common.search.adapter import build_trial_input
from mlgg_lab_common.search.candidate import materialize
from mlgg_lab_common.search.problem import SearchProblemError, dump_problem, load_problem
from total_war_lab.search_config import load_search_config, plan_search_config
from total_war_lab.search_profile import TOTAL_WAR_PROFILE
from total_war_lab.search_space import TOTAL_WAR_SEARCH


def plan(tmp_path, **changes):
    return plan_search_config(
        write_config(tmp_path, **changes),
        method=interactive_method(TOTAL_WAR_PROFILE).binding(),
        catalog=CATALOG,
    ).problem


def opponents(**changes):
    first, second = copy.deepcopy(CONFIG["opponents"])
    return [first | changes, second]


def test_every_opponent_is_met_on_both_sides(tmp_path):
    problem = plan(tmp_path)

    assert problem.format == "TOTAL_WAR"
    assert [(m.opponent_id, m.side) for m in problem.trial_matchups] == [
        ("rival", "ALLY"),
        ("rival", "ENEMY"),
        ("weak", "ALLY"),
        ("weak", "ENEMY"),
    ]
    assert load_problem(dump_problem(problem)) == problem
    assert problem.method.settings["objective"] == {"metric": "WIN_RATE", "drawValue": 0.5}


def test_each_side_uses_its_own_player_data_and_academy_levels(tmp_path):
    problem = plan(tmp_path)
    own = materialize(problem, problem.starts[0])
    requests = {
        (m.opponent_id, m.side): build_trial_input(TOTAL_WAR_SEARCH, problem, own, m).to_request()
        for m in problem.trial_matchups
    }

    ally, enemy = (
        requests["rival", "ALLY"][key][0] for key in ("allyFormations", "enemyFormations")
    )
    assert ally["units"][0]["enhancement"]["level"] == 300
    assert ally["enhancement"]["academyLevels"]["attributes"]["SHY"] == 40
    assert enemy["units"][0]["enhancement"]["level"] == 260
    assert enemy["enhancement"]["academyLevels"]["attributes"]["SHY"] == 10
    # 陣営を入れ替えても、それぞれの育成は変わらない。
    swapped = requests["rival", "ENEMY"]
    assert swapped["enemyFormations"] == requests["rival", "ALLY"]["allyFormations"]
    assert swapped["allyFormations"] == requests["rival", "ALLY"]["enemyFormations"]
    # 育成の指定が無い相手は、APIの既定値のまま。何で評価するかを注意に残す。
    assert "enhancement" not in requests["weak", "ALLY"]["enemyFormations"][0]
    assert any("相手 weak: 手持ちデータの指定が無い" in w for w in problem.provenance.warnings)
    assert any("相手 rival の編成2: UNIT_F" in w for w in problem.provenance.warnings)


def test_written_academy_levels_win_over_the_player_data(tmp_path):
    levels = {"unitTypes": {}, "attributes": {"SMART": 7}}
    problem = plan(
        tmp_path,
        inputs=CONFIG["inputs"] | {"academyLevels": levels},
        opponents=opponents(academyLevels=levels | {"attributes": {"SMART": 9}}),
    )

    assert problem.training.academy_levels.attributes == {"SMART": 7}
    formation = problem.fixed["opponents"][0]["formations"][0]
    assert formation["academyLevels"]["attributes"] == {"SMART": 9}


def test_own_academy_levels_work_without_player_data(tmp_path):
    levels = {"unitTypes": {}, "attributes": {"SHY": 20}}
    problem = plan(tmp_path, inputs={"formationsDir": "formations", "academyLevels": levels})

    assert problem.training.academy_levels.attributes == {"SHY": 20}


@pytest.mark.parametrize(
    ("changes", "message"),
    [
        ({"opponents": []}, "opponents"),
        ({"opponents": [CONFIG["opponents"][0]] * 2}, "相手の id が重複している: rival"),
        ({"opponents": opponents(weight=0)}, "weight"),
        ({"opponents": opponents(formations=[{"library": "weak"}] * 4)}, "formations"),
        ({"objective": {"drawValue": 1.5}}, "drawValue"),
        ({"objective": {"metric": "MEAN_SCORE"}}, "metric"),
        ({"gear": {"mode": "ADJUSTABLE"}}, "総力戦の探索では書けない: gear"),
        ({"constraints": {}}, "総力戦の探索では書けない: constraints"),
    ],
)
def test_settings_that_cannot_be_used_are_refused(tmp_path, changes, message):
    with pytest.raises(ConfigError, match=message):
        load_search_config(write_config(tmp_path, **changes))


def test_an_opponent_outside_the_catalog_is_refused(tmp_path):
    catalog = CATALOG.model_copy(
        update={"units": [u for u in CATALOG.units if u.unit_definition_id != "UNIT_F"]}
    )

    with pytest.raises(SearchProblemError, match=r"相手 rival の編成2.*UNIT_F"):
        plan_search_config(
            write_config(tmp_path),
            method=interactive_method(TOTAL_WAR_PROFILE).binding(),
            catalog=catalog,
        )


def test_an_opponent_formation_cannot_repeat_a_unit(tmp_path):
    path = write_config(tmp_path)
    repeated = {"units": [unit("UNIT_F"), unit("UNIT_F", REAR)], "memoryDefinitionIds": []}
    (tmp_path / "formations/weak.yaml").write_text(yaml.safe_dump(repeated), encoding="utf-8")

    with pytest.raises(SearchProblemError, match=r"相手 weak の編成1.*UNIT_F"):
        plan_search_config(
            path, method=interactive_method(TOTAL_WAR_PROFILE).binding(), catalog=CATALOG
        )


def rewrite(tmp_path, **formations):
    """`write_config` の後に、編成ライブラリの1ユニット編成をギア付きで書き直す。"""
    for name, (uid, gears) in formations.items():
        body = {"units": [unit(uid, gears=gears)], "memoryDefinitionIds": []}
        path = tmp_path / f"formations/{name}.yaml"
        path.write_text(yaml.safe_dump(body), encoding="utf-8")


def plan_without_training(tmp_path, **formations):
    """手持ちデータも学園レベルも書かない設定で、ギアだけを編成に書く。"""
    path = write_config(
        tmp_path,
        inputs={"formationsDir": "formations"},
        opponents=[
            {"id": "rival", "formations": [{"library": "rival"}, {"library": "weak"}]},
            {"id": "weak", "formations": [{"library": "weak"}]},
        ],
    )
    rewrite(tmp_path, **formations)
    return plan_search_config(
        path, method=interactive_method(TOTAL_WAR_PROFILE).binding(), catalog=CATALOG
    ).problem


def requests_of(problem):
    own = materialize(problem, problem.starts[0])
    return {
        m.opponent_id: build_trial_input(TOTAL_WAR_SEARCH, problem, own, m).to_request()
        for m in problem.trial_matchups
        if m.side == "ALLY"
    }


def test_gears_written_for_an_opponent_work_without_player_data(tmp_path):
    problem = plan_without_training(tmp_path, rival=("UNIT_E", [SPEED]))
    requests = requests_of(problem)

    geared, other = requests["rival"]["enemyFormations"]
    assert geared["units"][0]["enhancement"]["gears"] == [SPEED]
    # 強化計算はギアの無いユニットの能力も変えるので、同じ相手の全編成でそろえる。
    assert set(geared["enhancement"]["academyLevels"]["attributes"].values()) == {1}
    assert other["enhancement"] == geared["enhancement"]
    # ギアを書いていない相手と自分には、強化計算を掛けない。
    assert "enhancement" not in requests["weak"]["enemyFormations"][0]
    assert "enhancement" not in requests["rival"]["allyFormations"][0]
    [rival] = [w for w in problem.provenance.warnings if w.startswith("相手 rival")]
    [weak] = [w for w in problem.provenance.warnings if w.startswith("相手 weak")]
    assert "学園レベルは全系統1" in rival
    assert "強化計算をせずに" in weak


def test_an_empty_gear_list_is_the_same_as_writing_none(tmp_path):
    plain = tmp_path / "plain"
    empty = tmp_path / "empty"
    for directory in (plain, empty):
        directory.mkdir()

    problem = plan_without_training(
        empty, rival=("UNIT_E", []), weak=("UNIT_F", []), first=("UNIT_A", [])
    )

    written = plan_without_training(
        plain, rival=("UNIT_E", None), weak=("UNIT_F", None), first=("UNIT_A", None)
    )
    assert requests_of(problem) == requests_of(written)
    assert "enhancement" not in requests_of(problem)["rival"]["enemyFormations"][0]


def test_own_written_gears_work_without_player_data(tmp_path):
    problem = plan_without_training(tmp_path, first=("UNIT_A", [SPEED]))

    ally = requests_of(problem)["rival"]["allyFormations"]
    assert ally[0]["units"][0]["enhancement"]["gears"] == [SPEED]
    assert all("academyLevels" in formation["enhancement"] for formation in ally)
    assert any("学園レベルを全系統1" in w for w in problem.provenance.warnings)


def test_written_academy_levels_are_kept_for_written_gears(tmp_path):
    levels = {"unitTypes": {}, "attributes": {"SHY": 20}}
    path = write_config(
        tmp_path,
        inputs={"formationsDir": "formations", "academyLevels": levels},
        opponents=[{"id": "rival", "formations": [{"library": "rival"}], "academyLevels": levels}],
    )
    rewrite(tmp_path, rival=("UNIT_E", [SPEED]), first=("UNIT_A", [SPEED]))
    problem = plan_search_config(
        path, method=interactive_method(TOTAL_WAR_PROFILE).binding(), catalog=CATALOG
    ).problem

    assert problem.training.academy_levels.attributes == {"SHY": 20}
    assert problem.fixed["opponents"][0]["formations"][0]["academyLevels"]["attributes"] == {
        "SHY": 20
    }
    assert not any("全系統1" in warning for warning in problem.provenance.warnings)
