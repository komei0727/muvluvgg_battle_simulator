"""対話型探索の共通部。どのラボのものでもない見本の形式を差し込み、共通部だけで動くことを確かめる。

見本は、勝率を目的にして `UNIT_BANNED` を制約で弾き、共通の操作に無い変更 `rotateUnits` を持つ
通常戦闘の探索。
"""

import json
from dataclasses import dataclass
from typing import Annotated, Literal

import httpx
import pytest
import respx
from pydantic import Field, StrictBool, StrictInt, ValidationError

from mlgg_lab_common.experiments.layout import create_search
from mlgg_lab_common.interactive.execute import (
    RoundOptions,
    execute_round,
    resolve_round,
    status_payload,
)
from mlgg_lab_common.interactive.labels import ensure_start_labels
from mlgg_lab_common.interactive.plan import PlanSettings, plan_search
from mlgg_lab_common.interactive.profile import Difference
from mlgg_lab_common.interactive.propose import ProposeRequest, parse_propose_requests, propose
from mlgg_lab_common.interactive.rounds import (
    FormationChanges,
    Operation,
    RoundInput,
    check_allowed,
    enumerate_candidates,
    interactive_method,
    parse_round,
    saved_candidates,
)
from mlgg_lab_common.interactive.settings import SearchMoves
from mlgg_lab_common.interactive.trials import INTERVAL_95, paired_bootstrap, trials_by_index
from mlgg_lab_common.interactive.try_candidates import TrySettings, try_candidates
from mlgg_lab_common.models import ConfigError, Spec
from mlgg_lab_common.search.constraints import ConstraintResult
from mlgg_lab_common.search.method import IncompatibleMethodError
from mlgg_lab_common.search.problem import ComponentDescriptor, SearchProblem
from mlgg_lab_common.testing import FakeBattleSearchAdapter, FakeEvaluationServer

URL = "http://lab.test"
OPTIONS = RoundOptions(access_key=None, target=None, max_runs_per_request=120, max_requests=None)
# 2枠目のユニットごとの、勝つ試行番号。
WINS = {
    "UNIT_A": lambda i: False,
    "UNIT_B": lambda i: i % 2 == 0,
    "UNIT_GOOD": lambda i: True,
    "UNIT_BAD": lambda i: False,
}


class WinRate:
    ranked_by = "winRate"
    minimum_runs = 1

    def describe(self):
        return {"metric": "WIN_RATE"}

    def estimate(self, observations):
        return {"sampleCount": len(observations), "winRate": rate(observations)}

    def difference(self, before, after, bounds):
        deltas = [won(b) - won(a) for a, b in zip(before, after, strict=True)]
        interval = None
        if len(deltas) > 1:
            [interval] = paired_bootstrap(
                len(deltas), [lambda sample: sum(deltas[i] for i in sample) / len(sample)], bounds
            )
        return Difference(sum(deltas) / len(deltas), interval)


def won(observation):
    return observation["outcome"] == "ALLY_WIN"


def rate(observations):
    return sum(map(won, observations)) / len(observations)


class BannedUnitJudge:
    def results(self, candidate):
        found = "UNIT_BANNED" in candidate.unit_ids()
        return [
            ConstraintResult(
                "no-banned", "SAMPLE", "VIOLATED" if found else "SATISFIED", "入れない",
                message="UNIT_BANNED がいる",
            )
        ]  # fmt: skip


class RotateUnits(Spec):
    """配置を残したまま、ユニットを後ろの枠へ `steps` ずつずらす。"""

    kind: Literal["rotateUnits"] = "rotateUnits"
    steps: StrictInt


class SampleMoves(SearchMoves):
    rotate_units: StrictBool = Field(default=False, alias="rotateUnits")


class SampleChanges(FormationChanges):
    operation = Annotated[Operation | RotateUnits, Field(discriminator="kind")]

    def __init__(self):
        super().__init__(lambda problem: SampleMoves)

    def apply_one(self, problem, moves, candidate, change):
        if not isinstance(change, RotateUnits):
            return super().apply_one(problem, moves, candidate, change)
        check_allowed(moves.rotate_units, change.kind)
        ids = candidate.unit_ids()
        units = tuple(
            unit.model_copy(update={"unit_definition_id": ids[(slot - change.steps) % len(ids)]})
            for slot, unit in enumerate(candidate.units)
        )
        return candidate.model_copy(update={"units": units})

    def choices(self, problem, parent, kind):
        if kind == "rotation":
            yield from (RotateUnits(steps=steps) for steps in range(1, len(parent.units)))
        else:
            yield from super().choices(problem, parent, kind)


@dataclass(frozen=True)
class WinRateComparison:
    result: dict


class SampleProfile:
    unjudged_note = "見本の制約は判定していない"
    changes = SampleChanges()

    def __init__(self, component_id="sample.interactive"):
        self.component = ComponentDescriptor(componentId=component_id, version="1")

    def adapter(self, problem):
        return FakeBattleSearchAdapter()

    def objective(self, problem):
        return WinRate()

    def judge(self, problem, store, transport):
        return BannedUnitJudge()

    def unjudged(self, problem, reason):
        return [
            ConstraintResult("no-banned", "SAMPLE", "NOT_JUDGED", "入れない", message=reason),
        ]

    def compare(self, store, baseline_id, candidate_ids, phase):
        seed = store.load_problem().execution.battle_seed
        trials = trials_by_index(store, seed, {baseline_id, *candidate_ids})
        return WinRateComparison(
            {
                cid: rate([trial.result.observation for trial in trials[cid].values()])
                for cid in (baseline_id, *candidate_ids)
            }
        )


PROFILE = SampleProfile()


class WinServer(FakeEvaluationServer):
    def _observe(self, path, seed, case, match, run_index):
        run = super()._observe(path, seed, case, match, run_index)
        second = match["allyFormation"]["units"][1]["unitDefinitionId"]
        return run | {"outcome": "ALLY_WIN" if WINS[second](run_index) else "ALLY_LOSE"}

    def sent(self):
        return sum(len(case["runIndices"]) for r in self.requests for case in r["cases"])


@pytest.fixture
def server():
    fake = WinServer()

    def answer(request):
        exchange = fake.post_json(request.url.path, json.loads(request.content))
        return httpx.Response(exchange.status or 200, content=exchange.body)

    with respx.mock:
        respx.post(url__startswith=URL).mock(side_effect=answer)
        yield fake


def problem(profile=PROFILE, budget=400, moves=None):
    def unit(unit_id, column):
        return {"unitDefinitionId": unit_id, "position": {"column": column, "row": "FRONT"}}

    settings = {
        "starts": ["team"],
        "moves": moves or {"replaceUnits": True, "rotateUnits": True},
        "trials": {
            "screeningRuns": 32,
            "finalists": 1,
            "confirmationRuns": 8,
            "confirmationSeed": "confirm-1",
        },
    }
    return SearchProblem.model_validate(
        {
            "format": "BATTLE",
            "fixed": {"enemyFormation": {"units": [unit("UNIT_E", 1)]}, "turnLimit": 5},
            "training": {"units": {}},
            "space": {
                "unitPool": ["UNIT_A", "UNIT_B", "UNIT_GOOD", "UNIT_BAD", "UNIT_BANNED"],
                "memoryPool": [],
            },
            "starts": [{"units": [unit("UNIT_A", 0), unit("UNIT_B", 1)]}],
            "execution": {
                "candidateSeed": "gen-1",
                "battleSeed": "battle-1",
                "budget": {"maxSubmittedRuns": budget},
                "api": {"baseUrl": URL, "retryBackoffSeconds": 0},
            },
            "method": interactive_method(profile).binding(settings).model_dump(by_alias=True),
        }
    )


@pytest.fixture
def make_store(tmp_path):
    stores = []

    def make(**fields):
        _, created = create_search(tmp_path, problem(**fields), FakeBattleSearchAdapter())
        stores.append(created)
        ensure_start_labels(created)
        return created

    yield make
    for created in stores:
        created.close()


@pytest.fixture
def store(make_store):
    return make_store()


def change(label, unit_id):
    operation = {"kind": "replaceUnit", "index": 1, "unitId": unit_id}
    return ProposeRequest.model_validate(
        {"parent": "team", "label": label, "operations": [operation]}
    )


def register(store, *requests):
    return propose(store, PROFILE, requests, BannedUnitJudge(), dry_run=False)


def command(store, *labels, **fields):
    ids = [store.labels()[label] for label in labels]
    return RoundInput.model_validate({"id": "r1", "candidateIds": ids, **fields})


def test_a_round_runs_with_the_plugged_in_objective(store, server):
    [good] = register(store, change("good", "UNIT_GOOD"))

    outcome = execute_round(store, PROFILE, command(store, "team", "good", runs=8), OPTIONS)

    assert outcome.exit_code == 0
    assert (good["status"], server.sent()) == ("REGISTERED", 16)
    team = store.labels()["team"]
    compared = PROFILE.compare(store, team, [good["candidateId"]], "screening").result
    assert compared == {team: 0.5, good["candidateId"]: 1.0}
    assert outcome.payload["budget"]["submitted"] == 16


def test_an_interrupted_round_resumes_only_the_missing_trials(store, server):
    register(store, change("good", "UNIT_GOOD"))
    server.complete_limit = 5
    limited = RoundOptions(None, None, max_runs_per_request=120, max_requests=1)

    stopped = execute_round(store, PROFILE, command(store, "team", "good", runs=8), limited)
    server.complete_limit = None
    resumed = execute_round(store, PROFILE, None, OPTIONS)

    assert (stopped.exit_code, resumed.exit_code) == (2, 0)
    assert [r["completedRuns"] for r in resumed.payload["rounds"]] == [16]
    assert server.sent() == 16 + 11


def test_the_plugged_in_judge_keeps_a_candidate_from_being_registered(store, server):
    [banned] = register(store, change("banned", "UNIT_BANNED"))

    assert banned["status"] == "REJECTED"
    assert "UNIT_BANNED がいる" in banned["problems"][0]
    assert "banned" not in store.labels()


def test_the_plugged_in_judge_stops_a_round_before_sending(store, server):
    team = store.labels()["team"]
    proposal = {
        "parentId": team,
        "operations": [{"kind": "replaceUnit", "index": 1, "unitId": "UNIT_BANNED"}],
    }

    with pytest.raises(ConfigError, match="UNIT_BANNED がいる"):
        execute_round(store, PROFILE, command(store, "team", proposals=[proposal], runs=8), OPTIONS)

    assert server.requests == []


def test_a_candidate_worse_in_the_objective_is_dropped_early(store, server):
    register(store, change("good", "UNIT_GOOD"), change("bad", "UNIT_BAD"))

    outcome = execute_round(
        store,
        PROFILE,
        command(store, "team", "good", "bad", runs=32),
        OPTIONS,
        until_separated_from="team",
    )

    [dropped] = outcome.payload["stoppedCandidates"]
    assert (dropped["labels"], dropped["metric"]) == (["bad"], "winRate")
    assert server.sent() == 32 + 32 + dropped["runs"]


def test_try_goes_from_the_proposal_to_the_comparison_of_the_profile(store, server):
    settings = TrySettings(
        baseline="team", candidates=[], round_id="t1", plan=PlanSettings(runs=16)
    )

    outcome = try_candidates(store, PROFILE, [change("good", "UNIT_GOOD")], settings, OPTIONS)

    labels = store.labels()
    assert (outcome.payload["status"], outcome.exit_code) == ("COMPLETED", 0)
    assert outcome.payload["comparison"] == {labels["team"]: 0.5, labels["good"]: 1.0}


def test_the_plan_reads_the_spread_of_the_plugged_in_objective(store, server):
    register(store, change("good", "UNIT_GOOD"))
    execute_round(store, PROFILE, command(store, "team", "good", runs=32), OPTIONS)

    plan = plan_search(store, PROFILE, ["good"], [change("bad", "UNIT_BAD")], PlanSettings(runs=32))

    found = plan["detectableDifference"]
    assert (found["metric"], found["candidates"]) == ("WIN_RATE", 1)
    trials = trials_by_index(store, "battle-1", set(store.labels().values()))
    team, good = (
        [trials[store.labels()[name]][i].result.observation for i in range(32)]
        for name in ("team", "good")
    )
    low, high = WinRate().difference(team, good, INTERVAL_95).interval
    assert found["screening"] == {"runs": 32, "halfWidth": pytest.approx((high - low) / 2)}
    assert plan["notes"] == ["見本の制約は判定していない"]


def test_candidates_are_listed_through_the_given_adapter(store):
    saved = store.load_problem()

    found = enumerate_candidates(
        saved, FakeBattleSearchAdapter(), PROFILE.changes, saved.starts[0], "unit"
    )

    # 1枠目・2枠目のどちらかを、編成にいない3体のどれかへ替える。
    assert len(list(found)) == 2 * 3


def unit_ids(store, cid):
    return saved_candidates(store)[cid].unit_ids()


def rotation(**fields):
    """共通の操作の後に、見本に固有の操作を当てる案。"""
    return fields | {
        "operations": [
            {"kind": "replaceUnit", "index": 0, "unitId": "UNIT_GOOD"},
            {"kind": "rotateUnits", "steps": 1},
        ]
    }


def round_with_rotation():
    proposals = [rotation(parentId="team")]
    return json.dumps({"id": "r1", "candidateIds": ["team"], "runs": 8, "proposals": proposals})


def test_a_change_only_this_format_has_is_registered_with_the_shared_ones(store):
    requests = parse_propose_requests(
        PROFILE.changes, json.dumps(rotation(parent="team", label="rotated"))
    )

    [rotated] = register(store, *requests)

    assert rotated["status"] == "REGISTERED"
    assert unit_ids(store, rotated["candidateId"]) == ["UNIT_B", "UNIT_GOOD"]
    [origin] = [p.origin for p in store.proposals() if p.candidate_id == rotated["candidateId"]]
    assert origin.operations == ("replaceUnit", "rotateUnits")
    assert origin.note["changes"][1] == {"kind": "rotateUnits", "steps": 1}


def test_a_change_only_this_format_has_runs_in_a_round_and_is_resumed(store, server):
    command = resolve_round(store, parse_round(PROFILE.changes, round_with_rotation()))
    server.complete_limit = 5
    limited = RoundOptions(None, None, max_runs_per_request=120, max_requests=1)

    stopped = execute_round(store, PROFILE, command, limited)
    server.complete_limit = None
    # 同じ指示として照合できなければ、続きにならない。
    resumed = execute_round(store, PROFILE, command, OPTIONS)

    assert (stopped.exit_code, resumed.exit_code) == (2, 0)
    assert server.sent() == 16 + 11
    [rotated] = set(saved_candidates(store)) - {store.labels()["team"]}
    assert unit_ids(store, rotated) == ["UNIT_B", "UNIT_GOOD"]


def test_a_change_only_this_format_has_follows_the_moves_of_the_search(make_store):
    store = make_store(moves={"replaceUnits": True})
    requests = parse_propose_requests(PROFILE.changes, json.dumps(rotation(parent="team")))

    [refused] = register(store, *requests)

    assert (refused["status"], refused["problems"]) == (
        "REJECTED",
        ["rotateUnits は初期設定で無効"],
    )


def test_a_change_across_formations_is_refused_for_a_single_formation(store):
    operations = [{"kind": "swapFormations", "formationNumbers": [1, 2]}]
    raw = json.dumps({"parent": "team", "operations": operations})

    [refused] = register(store, *parse_propose_requests(PROFILE.changes, raw))

    assert (refused["status"], refused["problems"]) == (
        "REJECTED",
        ["swapFormations: 編成を並べる探索（複合戦術演習・総力戦）でだけ使える操作"],
    )


def test_a_change_only_this_format_has_is_listed(store):
    saved = store.load_problem()

    [found] = enumerate_candidates(
        saved, FakeBattleSearchAdapter(), PROFILE.changes, saved.starts[0], "rotation"
    )

    assert found["proposal"]["operations"] == [{"kind": "rotateUnits", "steps": 1}]
    assert [unit["unitDefinitionId"] for unit in found["candidate"]["units"]] == [
        "UNIT_B",
        "UNIT_A",
    ]


def test_a_format_accepts_only_its_own_kinds_of_changes():
    shared = FormationChanges(lambda problem: SearchMoves)

    with pytest.raises(ValidationError, match="rotateUnits"):
        parse_propose_requests(shared, json.dumps(rotation(parent="team")))
    with pytest.raises(ValidationError, match="rotateUnits"):
        parse_round(shared, round_with_rotation())


def test_a_search_opens_only_with_the_component_it_was_made_with(store, server):
    other = SampleProfile("other.interactive")

    with pytest.raises(IncompatibleMethodError, match=r"sample\.interactive"):
        execute_round(store, other, command(store, "team", runs=2), OPTIONS)

    assert server.requests == []
    assert status_payload(store)["rounds"] == []


def test_the_paired_interval_is_reproducible_and_spans_the_mean_difference():
    deltas = [0, 1] * 16

    def mean_delta(sample):
        return sum(deltas[i] for i in sample) / len(sample)

    [low, high], [same_low, same_high] = paired_bootstrap(32, [mean_delta, mean_delta], INTERVAL_95)

    assert low < 0.5 < high
    assert (same_low, same_high) == (low, high)
    assert paired_bootstrap(32, [mean_delta], INTERVAL_95) == [[low, high]]
