"""実APIでの探索の接続確認。`MLGG_LAB_LIVE_API_URL` を設定したときだけ走る。

    cd apps/api && EVALUATION_ENDPOINT_ENABLED=true PORT=3917 mise exec -- pnpm exec tsx src/main.ts
    cd tools && MLGG_LAB_LIVE_API_URL=http://localhost:3917 \
      uv run pytest tests/test_live_search_api.py

通常戦闘・戦術演習の形式別アダプターと共通の実行制御を、テスト用の接続実装（台本どおりの
提案・要求）で小さく通す。乱数・DB等の内部機構は段階2のテストが確かめる。総力戦は、起点の評価から
案の比較までを `total-war-lab` のコマンドで進める。
"""

import json
import os
from pathlib import Path

import pytest
import yaml
from typer.testing import CliRunner

from battle_lab.inputs import load_battle_match_file, resolve_battle_input
from battle_lab.search_space import BATTLE_SEARCH, battle_search_problem
from exercise_lab.inputs.exercise import resolve_exercise_input
from exercise_lab.search_space import EXERCISE_SEARCH, exercise_search_problem
from mlgg_lab_common.api.client import EvaluationHttpClient
from mlgg_lab_common.api.preview import request_formation_start_stats
from mlgg_lab_common.experiments.layout import create_search, open_search
from mlgg_lab_common.inputs.catalog import CatalogClient
from mlgg_lab_common.models import FormationSpec
from mlgg_lab_common.search import operations as ops
from mlgg_lab_common.search.candidate import Origin
from mlgg_lab_common.search.method import Allocation, Proposal, TrialRequest
from mlgg_lab_common.search.problem import AllyTraining, SearchExecution, SearchSpace
from mlgg_lab_common.search.runner import SearchStopReason, run_search
from mlgg_lab_common.testing import scripted_method
from total_war_lab.cli import app as total_war_app
from total_war_lab.opponents_file import load_opponents_file

LIVE_URL = os.environ.get("MLGG_LAB_LIVE_API_URL")
pytestmark = pytest.mark.skipif(LIVE_URL is None, reason="MLGG_LAB_LIVE_API_URL が無い")

TOOLS = Path(__file__).resolve().parents[1]


def battle_problem(method):
    resolved = resolve_battle_input(
        load_battle_match_file(TOOLS / "battle-lab/configs/match.example.yaml")
    )
    ally = resolved.match.ally_formation
    return battle_search_problem(
        resolved,
        space=SearchSpace(
            unitPool=[u.unit_definition_id for u in ally.units] + ["UNIT_KOTOHA_DAILY"],
            memoryPool=list(ally.memory_definition_ids),
        ),
        training=AllyTraining(),
        execution=SearchExecution(
            candidateSeed="live",
            battleSeed="live-search-1",
            budget={"maxSubmittedRuns": 40},
            api={"baseUrl": LIVE_URL, "maxRunsPerRequest": 3},
        ),
        method=method.binding(),
    )


def exercise_problem(method):
    resolved = resolve_exercise_input(TOOLS / "exercise-lab/tests/fixtures/match.yaml")
    ally = resolved.match.ally
    return exercise_search_problem(
        resolved,
        space=SearchSpace(
            unitPool=[u.unit_definition_id for u in ally.units],
            memoryPool=list(ally.memory_definition_ids),
        ),
        training=AllyTraining(),
        execution=SearchExecution(
            candidateSeed="live",
            battleSeed="live-search-1",
            budget={"maxSubmittedRuns": 40},
            api={"baseUrl": LIVE_URL, "maxRunsPerRequest": 3},
        ),
        method=method.binding(),
    )


@pytest.mark.parametrize(
    ("build", "adapter", "variant"),
    [
        (battle_problem, BATTLE_SEARCH, lambda c: ops.replace_unit(c, 2, "UNIT_KOTOHA_DAILY")),
        (exercise_problem, EXERCISE_SEARCH, lambda c: ops.swap_memories(c, 0, 5)),
    ],
)
def test_a_scripted_search_runs_end_to_end_against_the_api(tmp_path, build, adapter, variant):
    with CatalogClient(LIVE_URL) as client:
        catalog = client.fetch_catalog()
    start = build(scripted_method([], [])).starts[0]
    changed = variant(start)
    script = (
        [[Proposal(changed, Origin(kind="PROPOSED", operations=("variant",)))]],
        [
            Allocation(
                requests=(
                    TrialRequest(start.candidate_id, runs=2),
                    TrialRequest(changed.candidate_id, run_indices=(0, 7)),
                )
            ),
            Allocation(requests=(TrialRequest(changed.candidate_id, runs=2),)),
        ],
    )
    method = scripted_method(*script)
    directory, store = create_search(
        tmp_path, build(method), adapter, search_id="live", catalog=catalog
    )
    problem = store.load_problem()
    with store, problem.execution.api.http_client() as client:
        report = run_search(store, method, adapter, client, max_steps=1)
        assert report.stop_reason is SearchStopReason.STEP_LIMIT_REACHED

    resumed = scripted_method(*script)
    with open_search(directory) as reopened, problem.execution.api.http_client() as client:
        report = run_search(reopened, resumed, adapter, client)
        assert report.stop_reason is SearchStopReason.METHOD_FINISHED
        assert report.budget.used == 6

    view = resumed.allocator.views[-1]
    assert view.candidates[start.candidate_id].estimate["runIndices"] == [0, 1]
    assert view.candidates[changed.candidate_id].estimate["runIndices"] == [0, 1, 2, 7]
    # 同じ battleSeed・試行番号なので、起点と変更後の runIndex 0 は同じ乱数列で比べられる。
    observations = {
        (o.candidate_id, o.run_index): o.observation
        for entry in view.candidates.values()
        for o in entry.observations
    }
    assert all(o["runIndex"] == index for (_, index), o in observations.items())


def total_war_config(directory: Path) -> Path:
    # 手持ちデータを渡さないので、ギアの強化計算に要る学園レベルは探索が補う。
    def formation(*placed, memories=(), **trained):
        return {
            "units": [
                {"unitDefinitionId": unit_id, "position": {"column": column, "row": row}} | trained
                for unit_id, column, row in placed
            ],
            "memoryDefinitionIds": list(memories),
        }

    gear = {"stat": "ACTION_SPEED", "tier": "III", "grade": "A"}
    library = {
        "own-1": formation(
            ("UNIT_YURIA_WILDCARD", 0, "FRONT"), memories=["MEM_ABSOLUTE_ORDER"], gears=[gear]
        ),
        "own-2": formation(("UNIT_RAMI_SKYWING", 1, "REAR")),
        "fast": formation(("UNIT_LYDIA_SUMMER", 0, "FRONT"), ("UNIT_ROSIE_CAMPAIGN", 1, "REAR")),
        "lone": formation(("UNIT_KOTOHA_DAILY", 2, "FRONT"), gears=[gear]),
    }
    (directory / "formations").mkdir()
    for name, body in library.items():
        path = directory / "formations" / f"{name}.yaml"
        path.write_text(yaml.safe_dump(body), encoding="utf-8")
    config = {
        "opponents": [
            {
                "id": "fast",
                "weight": 2,
                "formations": [{"library": "fast"}, {"library": "lone"}],
                "academyLevels": {"unitTypes": {}, "attributes": {"SMART": 30}},
            },
            {"id": "lone", "formations": [{"library": "lone"}]},
        ],
        "starts": [{"id": "own", "formations": [{"library": "own-1"}, {"library": "own-2"}]}],
        "inputs": {"formationsDir": "formations"},
        "moves": {"reorderFormations": True},
        "trials": {
            "screeningRuns": 4,
            "finalists": 1,
            "confirmationRuns": 2,
            "confirmationSeed": "live-confirm",
        },
        "execution": {
            "candidateSeed": "live",
            "battleSeed": "live-search-1",
            "budget": {"maxSubmittedRuns": 100},
            "api": {"baseUrl": LIVE_URL, "maxRunsPerRequest": 5, "maxConcurrentRequests": 2},
        },
        "output": {"searchesDir": "searches"},
    }
    path = directory / "evaluation.yaml"
    path.write_text(yaml.safe_dump(config), encoding="utf-8")
    return path


def test_a_total_war_search_goes_from_the_start_to_the_comparison(tmp_path):
    def invoke(*args, payload=None):
        result = CliRunner().invoke(
            total_war_app,
            [str(arg) for arg in args],
            input=None if payload is None else json.dumps(payload),
        )
        assert result.exit_code == 0, (result.output, result.exception)
        return json.loads(result.stdout)

    created = invoke("search", "init", total_war_config(tmp_path), "--id", "live")
    directory = created["searchDir"]
    swap = {
        "parent": "own",
        "label": "swapped",
        "operations": [{"kind": "reorderFormations", "order": [2, 1]}],
    }
    invoke(
        "search", "try", directory, "-", "--baseline", "own", "--round-id", "t1",
        "--format", "json", payload=swap,
    )  # fmt: skip

    result = invoke("compare", directory, "--baseline", "own", "--format", "json")
    [row] = result["comparisons"]
    assert (result["baselineRuns"], row["pairedRuns"]) == (4, 4)
    assert 0 <= row["winRate"]["candidate"] <= 1
    budget = invoke("search", "status", directory)["budget"]
    # 2候補 × 4試行 × 相手2組 × 両陣営。
    assert budget["submitted"] == 32

    # 再生した結果が、保存した結果と一致する。最後の戦の残りは、保存した最終HPと合う。
    for side in ("ally", "enemy"):
        battle = invoke(
            "inspect", directory, "--candidate", "own", "--opponent", "fast", "--side", side,
            "--format", "json",
        )  # fmt: skip
        last = battle["bouts"][-1]
        for whose, name in (("OWN", "own"), ("OPPONENT", "opponent")):
            left = sum(
                unit["finalHp"]
                for unit in battle["units"]
                if (unit["side"], unit["formationNumber"]) == (whose, last[name])
            )
            assert last["remaining"][name]["hp"] == pytest.approx(left)

    assert invoke("search", "report", directory, "--baseline", "own")["status"] == "CREATED"
    exported = invoke(
        "search", "export-formation", directory, "swapped", "--as", "adopted",
        "--formations-dir", tmp_path / "formations",
    )  # fmt: skip
    assert [f["formationId"] for f in exported["formations"]] == ["adopted-1", "adopted-2"]


def test_an_opponent_seen_only_by_its_stats_fights_with_the_same_stats(tmp_path):
    """隠した育成を、画面に出る能力値だけから再現し、そのまま探索の相手にする。"""

    def gears(**counts):
        return [
            {"stat": stat, "tier": "III", "grade": grade}
            for stat, (grade, count) in counts.items()
            for _ in range(count)
        ]

    hidden = FormationSpec.model_validate(
        {
            "units": [
                {
                    "unitDefinitionId": "UNIT_KOTOHA_DAILY",
                    "position": {"column": 1, "row": "FRONT"},
                    "level": 370,
                    "gears": gears(ATTACK=("S", 3), ACTION_SPEED=("A", 3), CRITICAL_RATE=("B", 2)),
                },
                {
                    "unitDefinitionId": "UNIT_RAMI_SKYWING",
                    "position": {"column": 0, "row": "FRONT"},
                    "level": 370,
                    "gears": gears(MAXIMUM_HP=("A", 3), DEFENSE=("S", 2), ACTION_SPEED=("D", 1)),
                },
            ],
            "memoryDefinitionIds": ["MEM_ABSOLUTE_ORDER", "MEM_BRIEF_RESPITE"],
            "academyLevels": {
                "unitTypes": {"PHYSICAL": 120, "ENERGY": 113, "AGILE": 95},
                "attributes": {"SMART": 118, "SHY": 104, "CUTE": 99, "COMICAL": 87},
            },
        }
    )
    names = ("attack", "defense", "actionSpeed", "criticalRate")

    def shown(formation):
        with EvaluationHttpClient(LIVE_URL) as client:
            return [
                {"maximumHp": unit["maximumHp"]} | {n: unit["combatStats"][n] for n in names}
                for unit in request_formation_start_stats(client, formation)
            ]

    truth = shown(hidden)
    records, library = tmp_path / "records", tmp_path / "formations"
    records.mkdir()
    library.mkdir()
    placed = {"unitDefinitionId": "UNIT_YURIA_WILDCARD", "position": {"column": 1, "row": "FRONT"}}
    other = {"unitDefinitionId": "UNIT_OLGA_NADYA_BOND", "position": {"column": 1, "row": "FRONT"}}
    seen = [
        {
            "unitDefinitionId": unit.unit_definition_id,
            "position": unit.position.model_dump(),
            "stats": {
                name: round(value, 1) if name == "criticalRate" else int(value)
                for name, value in stats.items()
            },
        }
        for unit, stats in zip(hidden.units, truth, strict=True)
    ]
    match = {
        "date": "2027-01-05",
        "round": 1,
        "sides": [
            {"player": "me", "level": 370, "formations": [{"units": [placed]}]},
            {
                "player": "rival",
                "level": 370,
                "formations": [
                    {"units": seen, "memoryDefinitionIds": hidden.memory_definition_ids},
                    {"units": [other]},
                ],
            },
        ],
    }
    (records / "r1.yaml").write_text(yaml.safe_dump(match), encoding="utf-8")
    (library / "mine.yaml").write_text(yaml.safe_dump({"units": [placed]}), encoding="utf-8")
    config = tmp_path / "prediction.yaml"
    prediction = {
        "player": "rival",
        "recordsDir": "records",
        "formationsDir": "formations",
        "scenarios": [
            {"id": "same", "kind": "previous", "weight": 3},
            {"id": "moved", "kind": "reordered"},
        ],
        "searches": [{"id": "counter", "against": "me"}],
        "api": {"baseUrl": LIVE_URL},
        "output": {"predictionsDir": "predictions", "searchesDir": "searches"},
    }
    config.write_text(yaml.safe_dump(prediction), encoding="utf-8")

    def invoke(*args, payload=None):
        text = None if payload is None else json.dumps(payload)
        result = CliRunner().invoke(total_war_app, list(map(str, args)), input=text)
        assert result.exit_code == 0, (result.output, result.exception)
        return json.loads(result.stdout)

    made = invoke("opponent", "predict", config, "--id", "p")

    file = Path(made["opponentsFile"])
    [same, moved] = load_opponents_file(file).opponents
    for expected, found in zip(truth, shown(same.formations[0]), strict=True):
        for name in ("maximumHp", *names):
            assert found[name] == pytest.approx(expected[name], abs=1), name
        # 会心率と行動速度は、同じ合計のギアになる。
        assert found["criticalRate"] == pytest.approx(expected["criticalRate"], abs=0.1)
    assert not [w for w in made["warnings"] if "UNIT_KOTOHA_DAILY" in w or "UNIT_RAMI" in w]

    # 出撃順を変えた相手とも、そのまま戦わせられる。
    own = tmp_path / "own"
    own.mkdir()
    search = yaml.safe_load(total_war_config(own).read_text(encoding="utf-8"))
    search |= {"opponentsFile": str(file)}
    del search["opponents"]
    path = own / "against.yaml"
    path.write_text(yaml.safe_dump(search), encoding="utf-8")
    start = search["starts"][0]["id"]
    for setup, baseline, opponents in (
        (path, start, ["same", "moved-21"]),
        (made["searchConfigs"][0], "previous", ["me"]),
    ):
        directory = invoke("search", "init", setup)["searchDir"]
        invoke("search", "round", directory, "-", payload={
            "id": "r1", "candidateIds": [baseline], "runs": 2,
        })  # fmt: skip
        result = invoke("compare", directory, "--baseline", baseline, "--format", "json")
        assert [o["id"] for o in result["opponents"]] == opponents
    assert moved.id == "moved-21"


def test_a_pool_is_fought_and_a_new_formation_adds_only_its_own_battles(tmp_path):
    """総当たりの結果が、行の編成から見た勝率になっている。足した編成の分だけを評価する。"""
    library = tmp_path / "formations"
    library.mkdir()
    gear = {"stat": "ATTACK", "tier": "III", "grade": "S"}
    front = {"unitDefinitionId": "UNIT_YURIA_WILDCARD", "position": {"column": 0, "row": "FRONT"}}
    second = {"unitDefinitionId": "UNIT_OLGA_NADYA_BOND", "position": {"column": 1, "row": "FRONT"}}
    third = {"unitDefinitionId": "UNIT_KOTOHA_DAILY", "position": {"column": 2, "row": "FRONT"}}
    formations = {
        "one": [front],
        "two": [front, second],
        "three": [{**u, "gears": [gear] * 3} for u in (front, second, third)],
    }
    for name, units in formations.items():
        (library / f"{name}.yaml").write_text(yaml.safe_dump({"units": units}), encoding="utf-8")

    def setup(*names):
        path = tmp_path / "environment.yaml"
        document = {
            "id": "live",
            "formationsDir": "formations",
            "conditions": {"level": 400},
            "solo": {"runs": 2, "levelGaps": [100], "entries": [{"library": n} for n in names]},
            "seed": "live",
            "budget": {"maxSubmittedRuns": 200},
            "api": {"baseUrl": LIVE_URL},
            "output": {"environmentsDir": "environments"},
        }
        path.write_text(yaml.safe_dump(document), encoding="utf-8")
        return path

    def invoke(*args):
        result = CliRunner().invoke(total_war_app, ["environment", *map(str, args)])
        assert result.exit_code == 0, (result.output, result.exception)
        return result

    assert "全 20 戦" in invoke("run", setup("one", "three")).output
    path = setup("one", "two", "three")
    assert "評価済み 20 戦・残り 28 戦" in invoke("run", path).output
    document = json.loads(invoke("show", path, "--format", "json").stdout)

    even, higher = document["sections"]["solo"]["levelGaps"]
    # 1体は、ギアを付けた3体に勝てない。
    assert even["winRates"][0][2] == 0
    assert even["winRates"][2][0] == 1
    assert even["ranking"][0]["id"] == "three"
    # 格上の3体に、格下の1体は勝てない。
    assert higher["winRates"][0][2] == 0
