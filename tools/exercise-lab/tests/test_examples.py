"""リポジトリに置いた公開サンプルは、個人ファイル（`configs/formations/` 等）なしで読める。"""

from pathlib import Path

from exercise_lab.inputs.exercise import load_formation_config
from mlgg_lab_common.models import build_formation_request

CONFIGS = Path(__file__).resolve().parents[1] / "configs"
FIXTURES = Path(__file__).resolve().parent / "fixtures"


def test_the_match_fixture_is_loadable():
    config = load_formation_config(FIXTURES / "match.yaml")

    ally = build_formation_request(config.ally)
    assert len(ally["units"]) == 5
    assert len(ally["memoryDefinitionIds"]) == 6
    assert config.enemy.unit_definition_id.endswith("_TEX")


def test_the_config_templates_are_the_search_settings_and_the_combined_exercise():
    assert sorted(path.name for path in CONFIGS.glob("*.example.yaml")) == [
        "combined-exercise-evaluation.example.yaml",
        "combined-exercise-match.example.yaml",
        "combined-exercise-search.example.yaml",
        "evaluation.example.yaml",
    ]
