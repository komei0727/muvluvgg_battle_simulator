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
from mlgg_lab_common.experiments.layout import create_search, open_search
from mlgg_lab_common.inputs.catalog import CatalogClient
from mlgg_lab_common.search import operations as ops
from mlgg_lab_common.search.candidate import Origin
from mlgg_lab_common.search.method import Allocation, Proposal, TrialRequest
from mlgg_lab_common.search.problem import AllyTraining, SearchExecution, SearchSpace
from mlgg_lab_common.search.runner import SearchStopReason, run_search
from mlgg_lab_common.testing import scripted_method
from total_war_lab.cli import app as total_war_app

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
